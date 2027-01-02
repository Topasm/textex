use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, Weak,
    },
    time::Duration,
};

use notify::{event::ModifyKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::{sync::mpsc, time::sleep};

use crate::{
    error::{AppError, AppResult},
    host::{async_runtime::JoinHandle, Channel},
    models::{DirectoryChangeEvent, DirectoryChangeType},
    services::{
        filesystem,
        project_index::{is_excluded_directory, should_index, ProjectIndexState},
    },
    state::AppState,
};

const WATCH_BATCH_WINDOW: Duration = Duration::from_millis(100);
const WATCH_EVENT_QUEUE_CAPACITY: usize = 1_024;
const WATCH_BATCH_PATH_CAPACITY: usize = 4_096;
/// inotify watches single directories, so a recursive watch there would also
/// register every directory of an environment such as `.venv` and use up the
/// user's watch limit. FSEvents and Windows watch a whole tree at once.
const WATCHES_EACH_DIRECTORY: bool = cfg!(target_os = "linux");

type SharedWatcher = Arc<Mutex<RecommendedWatcher>>;

#[derive(Default)]
pub struct DirectoryWatcherState {
    active: Mutex<Option<ActiveDirectoryWatcher>>,
}

struct ActiveDirectoryWatcher {
    _watcher: SharedWatcher,
    worker: JoinHandle<()>,
}

impl DirectoryWatcherState {
    pub fn clear(&self) -> AppResult<bool> {
        Ok(self.lock()?.take().is_some())
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Option<ActiveDirectoryWatcher>>> {
        self.active.lock().map_err(|_| AppError::StatePoisoned)
    }
}

impl Drop for ActiveDirectoryWatcher {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

pub async fn watch_directory(
    project_state: &AppState,
    watcher_state: &DirectoryWatcherState,
    index_state: &ProjectIndexState,
    dir_path: &str,
    on_event: Channel<DirectoryChangeEvent>,
) -> AppResult<()> {
    let root = filesystem::resolve_project_directory(project_state, dir_path).await?;
    let (_, project_epoch, epoch_tracker) = project_state.project_root_epoch()?;
    ensure_project_activation(project_state, &root, project_epoch)?;
    let (sender, receiver) = mpsc::channel(WATCH_EVENT_QUEUE_CAPACITY);
    let overflowed = Arc::new(AtomicBool::new(false));
    let queue_overflowed = Arc::clone(&overflowed);
    let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // Reads are never reported, and must not crowd out the changes.
        if event.as_ref().is_ok_and(|event| event.kind.is_access()) {
            return;
        }
        if let Err(mpsc::error::TrySendError::Full(_)) = sender.try_send(event) {
            queue_overflowed.store(true, Ordering::Release);
        }
    })
    .map_err(|error| AppError::Watcher(error.to_string()))?;
    let watcher = Arc::new(Mutex::new(watcher));
    add_watches(&watcher, &root, vec![root.clone()]).await?;
    let worker = crate::host::async_runtime::spawn(forward_events(
        receiver,
        Arc::downgrade(&watcher),
        root.clone(),
        project_epoch,
        epoch_tracker,
        index_state.clone(),
        on_event.clone(),
        overflowed,
    ));
    let installed = ActiveDirectoryWatcher {
        _watcher: watcher,
        worker,
    };

    // Installing the watcher is the commit point. Keep the watcher-state lock
    // across the final project epoch check and index-channel registration so
    // a concurrent close either invalidates this installation or removes it
    // immediately after the lock is released.
    let mut active = watcher_state.lock()?;
    ensure_project_activation(project_state, &root, project_epoch)?;
    *active = Some(installed);
    if let Err(error) = index_state.set_event_channel(&root, on_event) {
        *active = None;
        return Err(error);
    }
    if let Err(error) = ensure_project_activation(project_state, &root, project_epoch) {
        *active = None;
        let _ = index_state.clear_event_channel();
        return Err(error);
    }
    Ok(())
}

fn ensure_project_activation(
    project_state: &AppState,
    root: &Path,
    project_epoch: u64,
) -> AppResult<()> {
    let matches = project_state
        .project_root_epoch()
        .is_ok_and(|(active_root, active_epoch, _)| {
            active_epoch == project_epoch && filesystem::paths_equal(root, &active_root)
        });
    if matches {
        Ok(())
    } else {
        Err(AppError::Watcher(
            "active project changed while the watcher was starting".to_owned(),
        ))
    }
}

/// Watches the given directories and everything below them.
async fn add_watches(
    watcher: &SharedWatcher,
    root: &Path,
    directories: Vec<PathBuf>,
) -> AppResult<()> {
    let watcher = Arc::clone(watcher);
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut watcher = watcher.lock().map_err(|_| AppError::StatePoisoned)?;
        for directory in directories {
            watch_tree(&mut *watcher, &root, directory)
                .map_err(|error| AppError::Watcher(error.to_string()))?;
        }
        Ok(())
    })
    .await
    .map_err(|error| AppError::Watcher(error.to_string()))?
}

fn watch_tree(watcher: &mut impl Watcher, root: &Path, start: PathBuf) -> notify::Result<()> {
    if !WATCHES_EACH_DIRECTORY {
        return watcher.watch(&start, RecursiveMode::Recursive);
    }
    let mut pending = vec![start];
    while let Some(directory) = pending.pop() {
        // Watching before listing reports anything created in between.
        if let Err(error) = watcher.watch(&directory, RecursiveMode::NonRecursive) {
            if directory == root || matches!(error.kind, notify::ErrorKind::MaxFilesWatch) {
                return Err(error);
            }
            // Deleted meanwhile, or not readable by this user.
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        pending.extend(
            entries
                .flatten()
                // Like the project index, this does not follow symbolic links.
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .map(|entry| entry.path())
                .filter(|path| path.strip_prefix(root).is_ok_and(should_index)),
        );
    }
    Ok(())
}

/// Directories that were created or moved here and are not watched yet.
fn new_directories(root: &Path, pending: &HashMap<String, DirectoryChangeEvent>) -> Vec<PathBuf> {
    pending
        .values()
        .filter(|event| event.event_type == DirectoryChangeType::Rename)
        .filter(|event| should_index(Path::new(&event.filename)))
        .map(|event| root.join(&event.filename))
        .filter(|path| std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir()))
        .collect()
}

#[allow(clippy::too_many_arguments)]
async fn forward_events(
    mut receiver: mpsc::Receiver<notify::Result<Event>>,
    watcher: Weak<Mutex<RecommendedWatcher>>,
    root: PathBuf,
    project_epoch: u64,
    epoch_tracker: Arc<AtomicU64>,
    index_state: ProjectIndexState,
    on_event: Channel<DirectoryChangeEvent>,
    overflowed: Arc<AtomicBool>,
) {
    while let Some(first) = receiver.recv().await {
        if epoch_tracker.load(Ordering::Acquire) != project_epoch {
            return;
        }
        let mut pending = HashMap::new();
        let mut batch_overflowed =
            overflowed.swap(false, Ordering::AcqRel) || collect_event(&root, first, &mut pending);
        let batch_window = sleep(WATCH_BATCH_WINDOW);
        tokio::pin!(batch_window);

        loop {
            tokio::select! {
                event = receiver.recv() => {
                    let Some(event) = event else {
                        break;
                    };
                    if !batch_overflowed {
                        batch_overflowed = collect_event(&root, event, &mut pending);
                    }
                    batch_overflowed |= overflowed.swap(false, Ordering::AcqRel);
                }
                _ = &mut batch_window => break,
            }
        }

        batch_overflowed |= overflowed.swap(false, Ordering::AcqRel);
        if WATCHES_EACH_DIRECTORY {
            // Before the index reads them, so that it sees every older file.
            let unwatched = if batch_overflowed {
                vec![root.clone()]
            } else {
                new_directories(&root, &pending)
            };
            if !unwatched.is_empty() {
                let Some(watcher) = watcher.upgrade() else {
                    return;
                };
                if let Err(error) = add_watches(&watcher, &root, unwatched).await {
                    eprintln!("TextEx could not watch new directories: {error}");
                }
            }
        }
        if batch_overflowed {
            if let Err(error) = index_state
                .invalidate_after_pending_build(&root, project_epoch, &epoch_tracker)
                .await
            {
                eprintln!("TextEx project-index overflow invalidation failed: {error}");
            }
            if epoch_tracker.load(Ordering::Acquire) != project_epoch {
                return;
            }
            let _ = on_event.send(index_invalidation_event());
            continue;
        }

        for mut event in pending.into_values() {
            if epoch_tracker.load(Ordering::Acquire) != project_epoch {
                return;
            }
            match index_state
                .apply_change(&root, project_epoch, &epoch_tracker, &event)
                .await
            {
                Ok(delta) => event.index_delta = delta,
                Err(error) => {
                    eprintln!("TextEx project-index delta failed; scheduling resync: {error}");
                    let _ = index_state.invalidate(&root, project_epoch);
                    event.index_invalidated = true;
                }
            }
            if epoch_tracker.load(Ordering::Acquire) != project_epoch {
                return;
            }
            // A closed renderer channel must not keep or crash the watcher.
            let _ = on_event.send(event);
        }
    }
}

fn collect_event(
    root: &Path,
    event: notify::Result<Event>,
    pending: &mut HashMap<String, DirectoryChangeEvent>,
) -> bool {
    let Ok(event) = event else {
        // A backend error can mean the OS queue lost events. Force an
        // authoritative rescan instead of preserving a potentially stale
        // project index.
        return true;
    };
    if event.need_rescan() {
        return true;
    }
    let Some(event_type) = renderer_event_type(&event.kind) else {
        return false;
    };

    for path in event.paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        if relative.as_os_str().is_empty() || should_ignore(relative) {
            continue;
        }
        let Some(filename) = relative.to_str().map(str::to_owned) else {
            continue;
        };
        if pending.len() >= WATCH_BATCH_PATH_CAPACITY && !pending.contains_key(&filename) {
            return true;
        }
        pending
            .entry(filename.clone())
            // A later write must not hide that the path was created or moved.
            .and_modify(|pending| {
                if event_type == DirectoryChangeType::Rename {
                    pending.event_type = event_type;
                }
            })
            .or_insert(DirectoryChangeEvent {
                event_type,
                filename,
                index_delta: None,
                index_invalidated: false,
            });
    }
    false
}

fn index_invalidation_event() -> DirectoryChangeEvent {
    DirectoryChangeEvent {
        event_type: DirectoryChangeType::Rename,
        filename: String::new(),
        index_delta: None,
        index_invalidated: true,
    }
}

fn renderer_event_type(kind: &EventKind) -> Option<DirectoryChangeType> {
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) => {
            Some(DirectoryChangeType::Rename)
        }
        EventKind::Modify(_) | EventKind::Any | EventKind::Other => {
            Some(DirectoryChangeType::Change)
        }
        EventKind::Access(_) => None,
    }
}

/// Hidden files such as `.latexmkrc` are reported, but not the contents of
/// hidden or excluded directories.
fn should_ignore(path: &Path) -> bool {
    path.parent().is_some_and(|parent| !should_index(parent))
        || path.file_name().is_some_and(is_excluded_directory)
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, path::Path};

    use notify::{
        event::{AccessKind, CreateKind, DataChange, ModifyKind, RemoveKind},
        Error, Event, EventKind,
    };

    use crate::models::DirectoryChangeType;

    use crate::state::AppState;

    use super::{
        collect_event, ensure_project_activation, index_invalidation_event, new_directories,
        renderer_event_type, should_ignore,
    };

    #[test]
    fn maps_native_events_to_the_existing_renderer_contract() {
        assert_eq!(
            renderer_event_type(&EventKind::Create(CreateKind::File)),
            Some(DirectoryChangeType::Rename)
        );
        assert_eq!(
            renderer_event_type(&EventKind::Remove(RemoveKind::File)),
            Some(DirectoryChangeType::Rename)
        );
        assert_eq!(
            renderer_event_type(&EventKind::Modify(ModifyKind::Data(DataChange::Content))),
            Some(DirectoryChangeType::Change)
        );
        assert_eq!(
            renderer_event_type(&EventKind::Access(AccessKind::Read)),
            None
        );
    }

    #[test]
    fn ignores_noisy_directories_by_path_component() {
        assert!(should_ignore(Path::new(".git/index")));
        assert!(should_ignore(Path::new("chapters/node_modules/cache")));
        assert!(!should_ignore(Path::new("chapters/node_modules-notes.tex")));
        assert!(!should_ignore(Path::new("main.tex")));
        assert!(should_ignore(Path::new(".git")));
        assert!(should_ignore(Path::new(".venv/lib/site.py")));
        assert!(!should_ignore(Path::new("chapters/.latexmkrc")));
    }

    #[test]
    fn rejects_a_watcher_after_the_project_epoch_changes() {
        let state = AppState::default();
        let first_root = Path::new("/project-a").to_path_buf();
        state
            .set_project_root(first_root.clone())
            .expect("activate first project");
        let (_, first_epoch, _) = state.project_root_epoch().expect("first activation");
        assert!(ensure_project_activation(&state, &first_root, first_epoch).is_ok());

        state
            .set_project_root(Path::new("/project-b").to_path_buf())
            .expect("activate second project");
        assert!(ensure_project_activation(&state, &first_root, first_epoch).is_err());
    }

    #[test]
    fn watcher_overflow_requests_an_authoritative_index_reload() {
        let event = index_invalidation_event();
        assert_eq!(event.event_type, DirectoryChangeType::Rename);
        assert!(event.filename.is_empty());
        assert!(event.index_delta.is_none());
        assert!(event.index_invalidated);
    }

    #[test]
    fn watcher_backend_errors_request_an_authoritative_rescan() {
        assert!(collect_event(
            Path::new("/project"),
            Err(Error::generic("watch queue overflow")),
            &mut HashMap::new(),
        ));
    }

    #[test]
    fn a_created_path_stays_created_when_it_is_written_in_the_same_batch() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::create_dir_all(root.join("runs")).unwrap();
        std::fs::create_dir_all(root.join(".venv")).unwrap();
        let mut pending = HashMap::new();
        for name in ["runs", ".venv"] {
            for kind in [
                EventKind::Create(CreateKind::Folder),
                EventKind::Modify(ModifyKind::Any),
            ] {
                let event = Event::new(kind).add_path(root.join(name));
                assert!(!collect_event(root, Ok(event), &mut pending));
            }
        }
        assert_eq!(pending["runs"].event_type, DirectoryChangeType::Rename);
        assert_eq!(new_directories(root, &pending), [root.join("runs")]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn watches_project_directories_but_not_environments_or_links() {
        use std::path::PathBuf;

        use notify::{Config, EventHandler, RecursiveMode, Watcher, WatcherKind};

        struct Recorder(Vec<PathBuf>);
        impl Watcher for Recorder {
            fn new<F: EventHandler>(_: F, _: Config) -> notify::Result<Self> {
                Ok(Self(Vec::new()))
            }
            fn watch(&mut self, path: &Path, mode: RecursiveMode) -> notify::Result<()> {
                assert_eq!(mode, RecursiveMode::NonRecursive);
                self.0.push(path.to_path_buf());
                Ok(())
            }
            fn unwatch(&mut self, _: &Path) -> notify::Result<()> {
                Ok(())
            }
            fn kind() -> WatcherKind {
                WatcherKind::NullWatcher
            }
        }

        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        for path in ["runs/a", ".venv/lib", "node_modules/x", "code/__pycache__"] {
            std::fs::create_dir_all(root.join(path)).unwrap();
        }
        std::fs::write(root.join("main.tex"), "").unwrap();
        std::os::unix::fs::symlink(root.join("runs"), root.join("latest")).unwrap();
        let mut recorder = Recorder(Vec::new());
        super::watch_tree(&mut recorder, root, root.to_path_buf()).unwrap();
        recorder.0.sort();
        let expected = ["", "code", "runs", "runs/a"].map(|path| root.join(path));
        assert_eq!(recorder.0, expected);
    }
}
