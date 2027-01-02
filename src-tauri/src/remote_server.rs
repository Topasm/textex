//! Dispatches framed client requests to the shared project services.

use std::{
    io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use tokio::{io::AsyncWriteExt, time::timeout};

use crate::{
    error::{AppError, AppResult},
    host::{AppHandle, Channel, Manager},
    models::{LatexEngine, SubmissionCheckRequest, SuccessResult},
    remote_protocol::{self, Lane, MessageReader, Reply, ReplyPayload, Request, PREAMBLE},
    services::{
        compiler,
        filesystem::{self, FileSaveState},
        git,
        history::{self, HistoryState},
        project_data::{self, ProjectDataState},
        project_index::ProjectIndexState,
        project_search::{self, ProjectSearchState},
        project_session,
        recovery::{self, RecoveryState},
        references::{self, ReferenceIndexState},
        submission_check,
        synctex::{self, SyncTexState},
        watcher::{self, DirectoryWatcherState},
    },
    state::AppState,
};

/// Pinned Tectonic installed by the client next to the versioned server.
const TECTONIC_DIRECTORY: &str = "tectonic-0.17.0";
const LOGIN_ENVIRONMENT_TIMEOUT: Duration = Duration::from_secs(10);
/// Lets a cancelled compiler be killed and reaped before the process exits.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
/// Larger replies let small ones, such as the result of a save, go first.
const MAX_URGENT_REPLY_BYTES: usize = 64 * 1024;
const MAX_LISTED_DIRECTORIES: usize = 2_000;

struct Server {
    app: AppHandle,
    home: PathBuf,
    state: AppState,
    save: FileSaveState,
    history: HistoryState,
    recovery: RecoveryState,
    index: ProjectIndexState,
    project_data: ProjectDataState,
    references: ReferenceIndexState,
    search: ProjectSearchState,
    synctex: SyncTexState,
    watcher: DirectoryWatcherState,
}

#[derive(Clone)]
struct ReplySender(remote_protocol::MessageSender);

enum Output {
    Json(Value),
    Raw(Vec<u8>),
}

struct Arguments(Value);

pub fn run() -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    // SSH runs commands in a non-login shell, where TeX Live and Git installed
    // through the user's profile are not on PATH yet.
    if let Some(path) = runtime.block_on(login_shell_path()) {
        // No other task has been started, so nothing reads the environment.
        std::env::set_var("PATH", path);
    }
    // Credentials must come from the host's own agent or helper: a prompt
    // could never be answered here and would stall Git until its timeout.
    std::env::set_var("GIT_TERMINAL_PROMPT", "0");
    let result = runtime.block_on(serve());
    runtime.shutdown_timeout(Duration::from_millis(200));
    result
}

async fn login_shell_path() -> Option<String> {
    let shell = std::env::var_os("SHELL")?;
    let output = timeout(
        LOGIN_ENVIRONMENT_TIMEOUT,
        tokio::process::Command::new(shell)
            .args(["-l", "-c", "env"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    parse_environment_path(&String::from_utf8_lossy(&output.stdout))
}

fn parse_environment_path(environment: &str) -> Option<String> {
    environment
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("PATH="))
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
}

async fn serve() -> io::Result<()> {
    let server = Arc::new(Server::new()?);
    let (sender, replies) = remote_protocol::message_queue();
    let sender = ReplySender(sender);
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        stdout.write_all(PREAMBLE).await?;
        stdout.flush().await?;
        replies.run(&mut stdout).await
    });

    let mut requests = MessageReader::new(tokio::io::stdin());
    let result = loop {
        match requests.next().await {
            Ok(Some((request, body))) => match serde_json::from_slice::<Request>(&request) {
                Ok(request) => {
                    let server = Arc::clone(&server);
                    let sender = sender.clone();
                    tokio::spawn(async move { server.answer(request, body, sender).await });
                }
                Err(error) => break Err(error.into()),
            },
            Ok(None) => break Ok(()),
            Err(error) => break Err(error),
        }
        if writer.is_finished() {
            break Ok(());
        }
    };

    let _ = timeout(SHUTDOWN_GRACE, async {
        let _ = project_session::deactivate(&server.state, &server.watcher, &server.index).await;
        // Compilers run in their own process group, so wait for their owner
        // task to release the server instead of orphaning them.
        while Arc::strong_count(&server) > 1 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    result
}

impl ReplySender {
    fn send(&self, id: u64, payload: ReplyPayload, body: &[u8]) -> io::Result<()> {
        let reply = remote_protocol::encode(&Reply { id, payload }, body)?;
        let lane = if reply.len() > MAX_URGENT_REPLY_BYTES {
            Lane::Bulk
        } else {
            Lane::Urgent
        };
        self.0.send(reply, lane)
    }

    /// One lane for all events keeps them in order. Progress of a request must
    /// arrive before its reply. A file change must not arrive before the older
    /// content of that file, or the client would miss it.
    fn channel<T: Serialize>(&self, id: u64, lane: Lane) -> Channel<T> {
        let sender = self.0.clone();
        Channel::new(move |event| {
            let payload = ReplyPayload::Event(event);
            sender.send(remote_protocol::encode(&Reply { id, payload }, b"")?, lane)
        })
    }
}

impl Arguments {
    fn take<T: DeserializeOwned>(&mut self, name: &str) -> AppResult<T> {
        let value = self.0.get_mut(name).map(Value::take).unwrap_or(Value::Null);
        serde_json::from_value(value)
            .map_err(|error| AppError::Remote(format!("invalid remote argument {name}: {error}")))
    }
}

fn json_output(value: impl Serialize) -> AppResult<Output> {
    serde_json::to_value(value)
        .map(Output::Json)
        .map_err(|error| AppError::Remote(error.to_string()))
}

impl Server {
    fn new() -> io::Result<Self> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|home| home.is_absolute())
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "HOME is not set"))?;
        let executable = std::env::current_exe()?;
        let resources = executable
            .parent()
            .and_then(Path::parent)
            .unwrap_or(&home)
            .join(TECTONIC_DIRECTORY);
        Ok(Self {
            app: AppHandle::new(home.clone(), resources),
            home,
            state: AppState::default(),
            save: FileSaveState::default(),
            history: HistoryState::default(),
            recovery: RecoveryState::default(),
            index: ProjectIndexState::default(),
            project_data: ProjectDataState::default(),
            references: ReferenceIndexState::default(),
            search: ProjectSearchState::default(),
            synctex: SyncTexState::default(),
            watcher: DirectoryWatcherState::default(),
        })
    }

    async fn answer(&self, request: Request, body: Vec<u8>, sender: ReplySender) {
        let id = request.id;
        let result = self
            .dispatch(id, &request.command, Arguments(request.args), body, &sender)
            .await;
        let sent = match result {
            Ok(Output::Json(value)) => sender.send(id, ReplyPayload::Ok(value), b""),
            Ok(Output::Raw(bytes)) => sender.send(id, ReplyPayload::Raw(()), &bytes),
            Err(error) => sender.send(id, error_payload(&error), b""),
        };
        if let Err(error) = sent {
            let error = AppError::Remote(error.to_string());
            let _ = sender.send(id, error_payload(&error), b"");
        }
    }

    async fn dispatch(
        &self,
        id: u64,
        command: &str,
        mut args: Arguments,
        body: Vec<u8>,
        sender: &ReplySender,
    ) -> AppResult<Output> {
        let state = &self.state;
        match command {
            "remote_list_directories" => {
                let path: Option<String> = args.take("path")?;
                json_output(list_directories(&self.home, path).await?)
            }
            // The SSH login is the authorization here: unlike a renderer path
            // on the desktop, the request can reach only what that user can.
            "activate_project" => {
                let path: String = args.take("projectPath")?;
                let canonical = filesystem::canonical_project_directory(&path).await?;
                let display = filesystem::path_to_string(&canonical)?;
                project_session::activate(state, &self.watcher, &self.index, canonical).await?;
                json_output(display)
            }
            "deactivate_project" => {
                project_session::deactivate(state, &self.watcher, &self.index).await?;
                json_output(SuccessResult::ok())
            }
            "watch_directory" => {
                let path: String = args.take("dirPath")?;
                watcher::watch_directory(
                    state,
                    &self.watcher,
                    &self.index,
                    &path,
                    sender.channel(id, Lane::Bulk),
                )
                .await?;
                json_output(SuccessResult::ok())
            }
            "unwatch_directory" => {
                self.watcher.clear()?;
                self.index.clear_event_channel()?;
                json_output(SuccessResult::ok())
            }

            "read_directory" => {
                let path: String = args.take("dirPath")?;
                json_output(filesystem::read_directory(state, &path).await?)
            }
            "read_file" => {
                let path: String = args.take("filePath")?;
                json_output(filesystem::read_file(state, &path).await?)
            }
            "save_file" => {
                let path: String = args.take("filePath")?;
                let content = args.take("content")?;
                json_output(
                    filesystem::save_file(state, &self.save, &self.history, &path, content).await?,
                )
            }
            "save_file_batch" => {
                let files = args.take("files")?;
                json_output(
                    filesystem::save_file_batch(state, &self.save, &self.history, files).await?,
                )
            }
            "write_file_binary" => {
                let path: String = args.take("filePath")?;
                json_output(filesystem::write_file_binary(state, &path, body).await?)
            }
            "create_file" => {
                let path: String = args.take("filePath")?;
                json_output(filesystem::create_file(state, &path).await?)
            }
            "create_directory" => {
                let path: String = args.take("dirPath")?;
                json_output(filesystem::create_directory(state, &path).await?)
            }
            "copy_file" => {
                let (source, dest): (String, String) = (args.take("source")?, args.take("dest")?);
                json_output(filesystem::copy_file(state, &source, &dest).await?)
            }
            "rename_path" => {
                let (source, destination): (String, String) =
                    (args.take("source")?, args.take("destination")?);
                json_output(filesystem::rename_path(state, &source, &destination).await?)
            }
            "delete_path" => {
                let path: String = args.take("path")?;
                json_output(filesystem::delete_path(state, &path).await?)
            }
            "read_file_base64" => {
                let path: String = args.take("filePath")?;
                json_output(filesystem::read_file_base64(state, &path).await?)
            }
            "read_compiled_pdf" => {
                let path: String = args.take("filePath")?;
                filesystem::read_compiled_pdf(&self.app, state, &path)
                    .await
                    .map(Output::Raw)
            }

            "git_is_repo" | "git_init" | "git_status" | "git_remote_status" | "git_fetch"
            | "git_pull" | "git_push" | "git_stage" | "git_unstage" | "git_commit"
            | "git_file_log" => self.dispatch_git(command, args).await,

            "get_history_list" => {
                let path: String = args.take("filePath")?;
                let _operation = state.lock_project_operation().await;
                json_output(history::list(state, &self.history, &path).await?)
            }
            "load_history_snapshot" => {
                let path: String = args.take("filePath")?;
                let snapshot: String = args.take("snapshotPath")?;
                let _operation = state.lock_project_operation().await;
                json_output(history::load(state, &self.history, &path, &snapshot).await?)
            }

            "save_recovery_snapshot"
            | "list_recovery_snapshots"
            | "load_recovery_snapshot"
            | "discard_recovery_snapshot"
            | "clear_recovery_snapshot" => self.dispatch_recovery(command, args).await,

            "get_project_index" => {
                let cache = self.app.path().app_cache_dir().ok();
                json_output(
                    self.index
                        .snapshot_with_cache(state, cache.as_deref())
                        .await?,
                )
            }
            "search_project" => {
                let request = args.take("request")?;
                let cache = self.app.path().app_cache_dir().ok();
                json_output(
                    project_search::search(
                        state,
                        &self.index,
                        &self.search,
                        cache.as_deref(),
                        request,
                    )
                    .await?,
                )
            }
            "parse_bib_file" => {
                let path: String = args.take("filePath")?;
                let _operation = state.lock_project_operation().await;
                json_output(references::parse_bib_file(state, &path).await?)
            }
            "find_bib_in_project" | "scan_labels" | "scan_citations" => {
                let root: String = args.take("projectRoot")?;
                let index =
                    references::active_project_index(state, &self.index, &self.references, &root)
                        .await?;
                match command {
                    "find_bib_in_project" => json_output(index.bib_entries),
                    "scan_labels" => json_output(index.labels),
                    _ => json_output(index.citations),
                }
            }
            "load_citation_groups" => {
                let root: String = args.take("projectRoot")?;
                let _operation = state.lock_project_operation().await;
                json_output(
                    project_data::load_citation_groups(&self.app, state, &self.project_data, &root)
                        .await?,
                )
            }
            "save_citation_groups" => {
                let root: String = args.take("projectRoot")?;
                let groups = args.take("groups")?;
                let _operation = state.lock_project_operation().await;
                project_data::save_citation_groups(state, &self.project_data, &root, groups)
                    .await?;
                json_output(SuccessResult::ok())
            }

            "compile_latex" => {
                let engine: LatexEngine = args.take("latexEngine")?;
                let request = args.take("request")?;
                let response = compiler::compile_latex(
                    &self.app,
                    state,
                    engine,
                    request,
                    sender.channel(id, Lane::Urgent),
                )
                .await?;
                self.synctex
                    .register_build_output(&response.compiled_file_path, &response.pdf_path)
                    .await;
                json_output(response)
            }
            "cancel_compile_latex" => {
                json_output(compiler::cancel_compile(state, args.take("requestId")?)?)
            }
            "synctex_forward" => {
                let file: String = args.take("texFile")?;
                json_output(
                    synctex::forward(state, &self.synctex, &file, args.take("line")?).await?,
                )
            }
            "synctex_inverse" => {
                let file: String = args.take("texFile")?;
                let (page, x, y) = (args.take("page")?, args.take("x")?, args.take("y")?);
                json_output(synctex::inverse(state, &self.synctex, &file, page, x, y).await?)
            }
            "synctex_build_line_map" => {
                let file: String = args.take("texFile")?;
                json_output(synctex::line_map(state, &self.synctex, &file).await?)
            }
            "run_submission_check" => {
                let request: SubmissionCheckRequest = args.take("request")?;
                let _operation = state.lock_project_operation().await;
                let root = state.project_root()?;
                let selected =
                    compiler::validate_project_tex_file(state, &request.root_file).await?;
                let file = compiler::resolve_magic_root(state, &selected).await?;
                let result = tokio::task::spawn_blocking(move || {
                    submission_check::run(&root, &file.to_string_lossy())
                })
                .await
                .map_err(|error| AppError::SubmissionCheck(error.to_string()))??;
                json_output(result)
            }
            _ => Err(AppError::RemoteUnsupported),
        }
    }

    async fn dispatch_git(&self, command: &str, mut args: Arguments) -> AppResult<Output> {
        let state = &self.state;
        let root: String = args.take("workDir")?;
        let _operation = state.lock_project_operation().await;
        match command {
            "git_is_repo" => json_output(git::is_repository(state, &root).await?),
            "git_init" => json_output(git::init_repository(state, &root).await?),
            "git_status" => json_output(git::status(state, &root).await?),
            "git_remote_status" => json_output(git::remote_status(state, &root).await?),
            "git_fetch" => json_output(git::fetch(state, &root).await?),
            "git_pull" => json_output(git::pull(state, &root).await?),
            "git_push" => json_output(git::push(state, &root).await?),
            "git_commit" => {
                let message: String = args.take("message")?;
                json_output(git::commit(state, &root, &message).await?)
            }
            _ => {
                let file: String = args.take("filePath")?;
                match command {
                    "git_stage" => json_output(git::stage(state, &root, &file).await?),
                    "git_unstage" => json_output(git::unstage(state, &root, &file).await?),
                    _ => json_output(git::file_log(state, &root, &file).await?),
                }
            }
        }
    }

    async fn dispatch_recovery(&self, command: &str, mut args: Arguments) -> AppResult<Output> {
        let (state, recovery) = (&self.state, &self.recovery);
        let root = recovery::recovery_root(&self.app)?;
        let _operation = state.lock_project_operation().await;
        match command {
            "save_recovery_snapshot" => {
                let file: String = args.take("filePath")?;
                let content = args.take("content")?;
                json_output(recovery::save_snapshot(state, recovery, &root, &file, content).await?)
            }
            "list_recovery_snapshots" => json_output(recovery::list(state, recovery, &root).await?),
            "load_recovery_snapshot" => {
                let snapshot: String = args.take("id")?;
                json_output(recovery::load(state, recovery, &root, &snapshot).await?)
            }
            "discard_recovery_snapshot" => {
                let snapshot: String = args.take("id")?;
                json_output(recovery::discard(state, recovery, &root, &snapshot).await?)
            }
            _ => {
                let file: String = args.take("filePath")?;
                json_output(recovery::clear_file(state, recovery, &root, &file).await?)
            }
        }
    }
}

fn error_payload(error: &AppError) -> ReplyPayload {
    ReplyPayload::Err(serde_json::to_value(error).unwrap_or_else(
        |_| json!({ "code": error.code(), "message": error.to_string(), "data": null }),
    ))
}

/// Lists folder names for the remote folder picker, starting at the home
/// directory. Nothing is opened until the user activates a project.
async fn list_directories(home: &Path, path: Option<String>) -> AppResult<Value> {
    let requested = match path.as_deref().map(str::trim) {
        None | Some("" | "~") => home.to_path_buf(),
        Some(path) => match path.strip_prefix("~/") {
            Some(relative) => home.join(relative),
            None => PathBuf::from(path),
        },
    };
    let directory =
        filesystem::canonical_project_directory(&filesystem::path_to_string(&requested)?).await?;
    let display = filesystem::path_to_string(&directory)?;
    let failed = |source| AppError::io("list remote directory", display.clone(), source);

    let mut entries = tokio::fs::read_dir(&directory).await.map_err(failed)?;
    let mut names = Vec::new();
    while let Some(entry) = entries.next_entry().await.map_err(failed)? {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        // Follow symlinks: shared storage is often linked into the home folder.
        if tokio::fs::metadata(entry.path())
            .await
            .is_ok_and(|metadata| metadata.is_dir())
        {
            names.push(name);
        }
    }
    names.sort_by_key(|name| name.to_lowercase());
    let truncated = names.len() > MAX_LISTED_DIRECTORIES;
    names.truncate(MAX_LISTED_DIRECTORIES);
    Ok(json!({
        "path": display,
        "parent": directory.parent().map(filesystem::path_to_string).transpose()?,
        "directories": names,
        "truncated": truncated,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_path_ignores_profile_output() {
        assert_eq!(
            parse_environment_path("Welcome!\nSHELL=/bin/bash\nPATH=/opt/texlive/bin:/bin\nX=1\n"),
            Some("/opt/texlive/bin:/bin".to_owned())
        );
        assert_eq!(parse_environment_path("PATH=\n"), None);
    }

    #[tokio::test]
    async fn directory_listing_expands_home_and_hides_files() {
        let home = tempfile::tempdir().unwrap();
        for name in ["b paper", "A", ".hidden"] {
            std::fs::create_dir(home.path().join(name)).unwrap();
        }
        std::fs::write(home.path().join("main.tex"), "").unwrap();

        let root = list_directories(home.path(), None).await.unwrap();
        assert_eq!(root["directories"], json!(["A", "b paper"]));
        let child = list_directories(home.path(), Some("~/b paper".to_owned()))
            .await
            .unwrap();
        assert_eq!(child["parent"], root["path"]);
        assert!(list_directories(home.path(), Some("~/missing".to_owned()))
            .await
            .is_err());
    }
}
