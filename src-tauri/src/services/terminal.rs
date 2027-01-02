//! The shell behind the terminal panel.
//!
//! The renderer decides only when a terminal opens, its size and what is typed
//! into it. The program, the folder and the SSH host always come from native
//! project state, so this is not a general process launcher.

use std::{
    io::{Read, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Arc, Condvar, Mutex, MutexGuard,
    },
    thread,
    time::Duration,
};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

use crate::error::{AppError, AppResult};

const READ_CHUNK_BYTES: usize = 32 * 1024;
/// Output the renderer has not drawn yet. Reading stops here, which makes a
/// program that prints without end wait instead of filling memory.
const MAX_PENDING_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_INPUT_BYTES: usize = 1024 * 1024;
const MAX_CELLS: u16 = 1000;
/// How long the last output may take to arrive after the shell has ended.
const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

/// Where the shell runs.
#[derive(Debug, Eq, PartialEq)]
pub enum TerminalTarget {
    Local(PathBuf),
    Ssh { host: String, root: String },
}

pub enum TerminalEvent {
    Output(Vec<u8>),
    Exit(u32),
}

/// The application has one terminal, so opening another ends the previous one.
#[derive(Clone, Default)]
pub struct TerminalState {
    current: Arc<Mutex<Option<Session>>>,
    next_id: Arc<AtomicU32>,
}

struct Session {
    id: u32,
    /// Taken when the shell ends: Windows reports the end of the output only
    /// after the pseudo console is closed.
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    flow: Arc<OutputFlow>,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.killer.kill();
        self.flow.close();
    }
}

#[derive(Default)]
struct OutputFlow {
    /// Bytes sent but not drawn, or `None` once nobody reads them.
    pending: Mutex<Option<usize>>,
    drained: Condvar,
}

impl OutputFlow {
    fn open() -> Self {
        Self {
            pending: Mutex::new(Some(0)),
            drained: Condvar::new(),
        }
    }

    /// Waits for room and counts `bytes` as sent. False when the output ended.
    fn reserve(&self, bytes: usize) -> bool {
        let Ok(guard) = self.pending.lock() else {
            return false;
        };
        let Ok(mut guard) = self.drained.wait_while(guard, |pending| {
            pending.is_some_and(|pending| pending >= MAX_PENDING_OUTPUT_BYTES)
        }) else {
            return false;
        };
        match guard.as_mut() {
            Some(pending) => {
                *pending += bytes;
                true
            }
            None => false,
        }
    }

    fn acknowledge(&self, bytes: usize) {
        if let Ok(mut pending) = self.pending.lock() {
            *pending = pending.map(|pending| pending.saturating_sub(bytes));
        }
        self.drained.notify_all();
    }

    fn close(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            *pending = None;
        }
        self.drained.notify_all();
    }
}

fn terminal_error(error: impl std::fmt::Display) -> AppError {
    AppError::SystemTerminal(error.to_string())
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, MAX_CELLS),
        rows: rows.clamp(1, MAX_CELLS),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

fn shell_command(target: &TerminalTarget) -> AppResult<CommandBuilder> {
    let mut command = match target {
        TerminalTarget::Local(root) => {
            // A missing folder would silently start the shell in the home folder.
            if !root.is_dir() {
                return Err(AppError::InvalidPath(root.to_string_lossy().into_owned()));
            }
            #[cfg(windows)]
            let mut command = CommandBuilder::new("powershell.exe");
            #[cfg(not(windows))]
            let mut command = CommandBuilder::new_default_prog();
            command.cwd(root);
            command
        }
        TerminalTarget::Ssh { host, root } => {
            // A login of its own: it can ask for a password, and a program
            // running in it does not depend on the project connection.
            let mut command = CommandBuilder::new("ssh");
            command.args(["-t", "--", host.as_str()]);
            command.arg(format!("cd {} && exec \"$SHELL\" -l", shell_quote(root)));
            command
        }
    };
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "TextEx");
    // Applications started from the macOS Dock have no locale, and without one
    // the shell cannot show text that is not ASCII.
    #[cfg(target_os = "macos")]
    if ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .all(|name| std::env::var_os(name).is_none())
    {
        command.env("LC_CTYPE", "UTF-8");
    }
    Ok(command)
}

impl TerminalState {
    fn lock(&self) -> AppResult<MutexGuard<'_, Option<Session>>> {
        self.current.lock().map_err(|_| AppError::StatePoisoned)
    }

    /// Starts a shell and returns its id. Blocks while the program starts.
    pub fn open(
        &self,
        target: &TerminalTarget,
        cols: u16,
        rows: u16,
        on_event: impl Fn(TerminalEvent) + Send + Sync + 'static,
    ) -> AppResult<u32> {
        let command = shell_command(target)?;
        let pair = native_pty_system()
            .openpty(pty_size(cols, rows))
            .map_err(terminal_error)?;
        let mut reader = pair.master.try_clone_reader().map_err(terminal_error)?;
        let writer = pair.master.take_writer().map_err(terminal_error)?;
        let mut child = pair.slave.spawn_command(command).map_err(terminal_error)?;
        // Only the shell may hold the other end, or its output never ends.
        drop(pair.slave);

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let flow = Arc::new(OutputFlow::open());
        let previous = self.lock()?.replace(Session {
            id,
            master: Some(pair.master),
            writer: Arc::new(Mutex::new(writer)),
            killer: child.clone_killer(),
            flow: Arc::clone(&flow),
        });
        drop(previous);

        let on_event = Arc::new(on_event);
        let (drained, wait_drained) = mpsc::channel::<()>();
        let output = Arc::clone(&on_event);
        thread::spawn(move || {
            let _drained = drained;
            let mut buffer = vec![0; READ_CHUNK_BYTES];
            loop {
                match reader.read(&mut buffer) {
                    Ok(read) if read > 0 && flow.reserve(read) => {
                        output(TerminalEvent::Output(buffer[..read].to_vec()));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    _ => break,
                }
            }
        });

        let state = self.clone();
        thread::spawn(move || {
            let code = child.wait().map_or(1, |status| status.exit_code());
            let master = state.lock().ok().and_then(|mut current| {
                current
                    .as_mut()
                    .filter(|session| session.id == id)
                    .and_then(|session| session.master.take())
            });
            drop(master);
            // A background job can keep the terminal open after its shell.
            let _ = wait_drained.recv_timeout(DRAIN_TIMEOUT);
            let _ = state.close(id);
            on_event(TerminalEvent::Exit(code));
        });
        Ok(id)
    }

    /// Sends typed text. Blocks while the program does not read its input.
    pub fn write(&self, id: u32, data: &str) -> AppResult<()> {
        if data.len() > MAX_INPUT_BYTES {
            return Err(terminal_error("the pasted text is too large"));
        }
        let writer = match self.lock()?.as_ref() {
            Some(session) if session.id == id => Arc::clone(&session.writer),
            // The shell ended while the text was on its way.
            _ => return Ok(()),
        };
        let mut writer = writer.lock().map_err(|_| AppError::StatePoisoned)?;
        writer
            .write_all(data.as_bytes())
            .and_then(|()| writer.flush())
            .map_err(terminal_error)
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> AppResult<()> {
        match self.lock()?.as_ref() {
            Some(Session {
                id: current,
                master: Some(master),
                ..
            }) if *current == id => master.resize(pty_size(cols, rows)).map_err(terminal_error),
            _ => Ok(()),
        }
    }

    /// Reports output as drawn, which lets more of it through.
    pub fn acknowledge(&self, id: u32, bytes: usize) -> AppResult<()> {
        if let Some(session) = self.lock()?.as_ref().filter(|session| session.id == id) {
            session.flow.acknowledge(bytes);
        }
        Ok(())
    }

    pub fn close(&self, id: u32) -> AppResult<()> {
        let session = {
            let mut current = self.lock()?;
            if current.as_ref().is_some_and(|session| session.id == id) {
                current.take()
            } else {
                None
            }
        };
        drop(session);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_terminals_quote_the_folder_and_cannot_add_options() {
        let command = shell_command(&TerminalTarget::Ssh {
            host: "-oProxyCommand=touch x".to_owned(),
            root: "/data/it's $(touch x)".to_owned(),
        })
        .unwrap();
        let args: Vec<_> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_str().unwrap())
            .collect();
        assert_eq!(
            args,
            [
                "ssh",
                "-t",
                "--",
                "-oProxyCommand=touch x",
                r#"cd '/data/it'\''s $(touch x)' && exec "$SHELL" -l"#
            ]
        );
    }

    #[test]
    fn a_missing_folder_is_an_error() {
        let missing = tempfile::tempdir().unwrap().path().join("gone");
        assert!(matches!(
            shell_command(&TerminalTarget::Local(missing)),
            Err(AppError::InvalidPath(_))
        ));
    }

    #[test]
    fn output_waits_until_it_is_drawn() {
        let flow = Arc::new(OutputFlow::open());
        assert!(flow.reserve(MAX_PENDING_OUTPUT_BYTES));
        let (sent, received) = mpsc::channel();
        let waiting = Arc::clone(&flow);
        thread::spawn(move || sent.send(waiting.reserve(1)));
        assert!(received.recv_timeout(Duration::from_millis(50)).is_err());
        flow.acknowledge(MAX_PENDING_OUTPUT_BYTES);
        assert!(received.recv_timeout(Duration::from_secs(5)).unwrap());
        flow.close();
        assert!(!flow.reserve(1));
    }

    #[cfg(unix)]
    mod shell {
        use super::*;
        use std::time::Instant;

        fn open(state: &TerminalState, root: PathBuf) -> (u32, mpsc::Receiver<TerminalEvent>) {
            let (sender, events) = mpsc::channel();
            let id = state
                .open(&TerminalTarget::Local(root), 90, 20, move |event| {
                    let _ = sender.send(event);
                })
                .unwrap();
            (id, events)
        }

        fn read_until(events: &mpsc::Receiver<TerminalEvent>, expected: &str) -> String {
            let deadline = Instant::now() + Duration::from_secs(20);
            let mut text = String::new();
            while !text.contains(expected) {
                let left = deadline.saturating_duration_since(Instant::now());
                match events.recv_timeout(left) {
                    Ok(TerminalEvent::Output(bytes)) => {
                        text.push_str(&String::from_utf8_lossy(&bytes))
                    }
                    _ => panic!("the terminal ended or went quiet: {text}"),
                }
            }
            text
        }

        fn read_exit(events: &mpsc::Receiver<TerminalEvent>) -> u32 {
            loop {
                if let TerminalEvent::Exit(code) =
                    events.recv_timeout(Duration::from_secs(20)).unwrap()
                {
                    return code;
                }
            }
        }

        #[test]
        fn runs_in_the_project_folder_resizes_and_reports_the_exit_code() {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path().canonicalize().unwrap();
            let state = TerminalState::default();
            let (id, events) = open(&state, root.clone());

            state.write(id, "echo \"<$PWD>\"; stty size\n").unwrap();
            read_until(&events, &format!("<{}>", root.display()));
            read_until(&events, "20 90");
            state.resize(id, 120, 30).unwrap();
            state.write(id, "stty size\n").unwrap();
            read_until(&events, "30 120");

            state.write(id, "exit 7\n").unwrap();
            assert_eq!(read_exit(&events), 7);
            assert!(state.lock().unwrap().is_none());
        }

        #[test]
        fn opening_another_terminal_ends_the_first() {
            let folder = tempfile::tempdir().unwrap();
            let state = TerminalState::default();
            let (first, first_events) = open(&state, folder.path().to_owned());
            let (second, second_events) = open(&state, folder.path().to_owned());
            read_exit(&first_events);

            // The late end of the first must not close the second.
            state.close(first).unwrap();
            state.write(second, "echo al''ive\n").unwrap();
            read_until(&second_events, "alive");
            state.close(second).unwrap();
            read_exit(&second_events);
        }
    }
}
