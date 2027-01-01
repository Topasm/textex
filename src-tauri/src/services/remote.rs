//! SSH projects: connects to a host from the user's SSH configuration,
//! installs the matching headless server, and forwards project commands to it.
//!
//! Authentication is left entirely to the system `ssh`. TextEx never asks for,
//! reads, or stores a password or key.

use std::{
    collections::{HashMap, HashSet},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, RwLock,
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{mpsc, oneshot, watch, Mutex as AsyncMutex},
    time::timeout,
};

use crate::{
    error::{AppError, AppResult},
    remote_protocol::{self, Reply, ReplyPayload, Request, PREAMBLE},
};

const REMOTE_SCHEME: &str = "ssh://";
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const START_TIMEOUT: Duration = Duration::from_secs(45);
/// Keeps a dead network from starting one SSH process per queued command.
const RECONNECT_COOLDOWN: Duration = Duration::from_secs(2);
/// Waits between automatic attempts; the last one repeats.
const RECONNECT_DELAYS: [Duration; 4] = [
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(20),
    Duration::from_secs(30),
];
pub const REMOTE_STATUS_EVENT: &str = "remote-status";
/// Bounded, because a shared SSH master process can keep the pipe open.
const STDERR_DRAIN_TIMEOUT: Duration = Duration::from_secs(1);
const MAX_PREAMBLE_NOISE_BYTES: usize = 64 * 1024;
const MAX_STDERR_BYTES: usize = 4 * 1024;
const MAX_PROBE_BYTES: u64 = 64 * 1024;
const MAX_SSH_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_SSH_INCLUDE_DEPTH: usize = 8;

/// A failure that is either ours or a serialized `AppError` from the host.
#[derive(Debug)]
pub enum RemoteError {
    Local(AppError),
    Host(Value),
}

impl From<AppError> for RemoteError {
    fn from(error: AppError) -> Self {
        Self::Local(error)
    }
}

impl Serialize for RemoteError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Local(error) => error.serialize(serializer),
            Self::Host(value) => value.serialize(serializer),
        }
    }
}

pub type RemoteResult<T> = Result<T, RemoteError>;

#[derive(Debug)]
pub enum RemoteOutput {
    Json(Value),
    Raw(Vec<u8>),
}

#[derive(Debug, Deserialize, Serialize)]
pub struct RemoteDirectoryListing {
    pub path: String,
    pub parent: Option<String>,
    pub directories: Vec<String>,
    pub truncated: bool,
}

#[derive(Default)]
pub struct RemoteState {
    /// Serializes connecting so that a double click starts one SSH process.
    opening: AsyncMutex<()>,
    active: RwLock<Option<Arc<RemoteSession>>>,
    /// The folder picker's connection, adopted when its project is opened.
    browsing: Mutex<Option<(String, Arc<Connection>)>>,
}

pub struct RemoteSession {
    pub host: String,
    pub root: String,
    connection: AsyncMutex<ConnectionSlot>,
    watch: Mutex<Option<(Value, Channel<Value>)>>,
}

struct ConnectionSlot {
    current: Option<Arc<Connection>>,
    last_failure: Option<(Instant, String)>,
    closed: bool,
}

struct Connection {
    next_id: AtomicU64,
    /// `None` once the connection ended. Dropping it closes the server's
    /// stdin, which makes the server stop its work and exit.
    outgoing: Mutex<Option<mpsc::UnboundedSender<Vec<u8>>>>,
    pending: Mutex<HashMap<u64, Pending>>,
    stderr: Arc<Mutex<Vec<u8>>>,
    /// Its sender lives in the reader task, so it closes with the connection.
    ended: watch::Receiver<()>,
}

/// Shown in the status bar while an SSH project is open.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum RemoteStatus {
    Connected,
    Reconnecting,
    /// Automatic attempts stopped because the host refused the login.
    Disconnected,
}

struct Pending {
    reply: Option<oneshot::Sender<RemoteResult<RemoteOutput>>>,
    events: Option<Channel<Value>>,
    /// Directory watches keep streaming after their request was answered.
    persistent: bool,
}

fn remote_error(detail: impl Into<String>) -> AppError {
    AppError::Remote(detail.into())
}

fn locked<T>(mutex: &Mutex<T>) -> AppResult<MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| AppError::StatePoisoned)
}

/// Splits `ssh://host/absolute/path`. The path is used verbatim, not decoded.
pub fn parse_project(project: &str) -> Option<(&str, &str)> {
    let rest = project.strip_prefix(REMOTE_SCHEME)?;
    let slash = rest.find('/')?;
    (slash > 0).then(|| rest.split_at(slash))
}

pub fn is_remote_project(project: &str) -> bool {
    project.starts_with(REMOTE_SCHEME)
}

pub fn project_identity(host: &str, root: &str) -> String {
    format!("{REMOTE_SCHEME}{host}{root}")
}

impl RemoteState {
    pub fn active(&self) -> AppResult<Option<Arc<RemoteSession>>> {
        Ok(self
            .active
            .read()
            .map_err(|_| AppError::StatePoisoned)?
            .clone())
    }

    /// Ends the open SSH project, if any.
    pub fn close(&self) -> AppResult<()> {
        let previous = self
            .active
            .write()
            .map_err(|_| AppError::StatePoisoned)?
            .take();
        if let Some(session) = previous {
            tauri::async_runtime::spawn(async move { session.close().await });
        }
        Ok(())
    }

    pub async fn list_directories(
        &self,
        app: &AppHandle,
        host: &str,
        path: Option<&str>,
        needs_tectonic: bool,
    ) -> RemoteResult<RemoteDirectoryListing> {
        ensure_configured_host(host).await?;
        let connection = {
            let _opening = self.opening.lock().await;
            let existing = locked(&self.browsing)?
                .as_ref()
                .filter(|(open_host, connection)| open_host == host && connection.is_open())
                .map(|(_, connection)| Arc::clone(connection));
            match existing {
                Some(connection) => connection,
                None => {
                    let connection = Connection::open(app, host, needs_tectonic).await?;
                    *locked(&self.browsing)? = Some((host.to_owned(), Arc::clone(&connection)));
                    connection
                }
            }
        };
        let output = connection
            .request(
                "remote_list_directories",
                json!({ "path": path }),
                &[],
                None,
            )
            .await?;
        let RemoteOutput::Json(listing) = output else {
            return Err(remote_error("unexpected directory listing").into());
        };
        serde_json::from_value(listing).map_err(|error| remote_error(error.to_string()).into())
    }

    /// Opens an SSH project and makes it the active one. The previous project
    /// stays active when connecting fails.
    pub async fn activate(
        &self,
        app: &AppHandle,
        host: &str,
        path: &str,
        needs_tectonic: bool,
    ) -> RemoteResult<String> {
        ensure_configured_host(host).await?;
        let _opening = self.opening.lock().await;
        let browsing = locked(&self.browsing)?.take();
        let connection = match browsing {
            Some((open_host, connection)) if open_host == host && connection.is_open() => {
                connection
            }
            _ => Connection::open(app, host, needs_tectonic).await?,
        };
        let root = activate_on_host(&connection, path).await?;
        let ended = connection.ended.clone();
        let session = Arc::new(RemoteSession {
            host: host.to_owned(),
            root: root.clone(),
            connection: AsyncMutex::new(ConnectionSlot {
                current: Some(connection),
                last_failure: None,
                closed: false,
            }),
            watch: Mutex::new(None),
        });
        self.close()?;
        *self.active.write().map_err(|_| AppError::StatePoisoned)? = Some(Arc::clone(&session));
        session.keep_connected(app, &ended);
        Ok(root)
    }
}

async fn activate_on_host(connection: &Arc<Connection>, path: &str) -> RemoteResult<String> {
    match connection
        .request(
            "activate_project",
            json!({ "projectPath": path }),
            &[],
            None,
        )
        .await?
    {
        RemoteOutput::Json(Value::String(root)) => Ok(root),
        _ => Err(remote_error("the host returned an invalid project root").into()),
    }
}

impl RemoteSession {
    async fn close(&self) {
        let mut slot = self.connection.lock().await;
        slot.closed = true;
        slot.current = None;
    }

    /// Reconnects in the background, so that changes made on the host show up
    /// again after a network change or sleep without any user action.
    fn keep_connected(self: &Arc<Self>, app: &AppHandle, ended: &watch::Receiver<()>) {
        let (session, app, mut ended) = (Arc::downgrade(self), app.clone(), ended.clone());
        tauri::async_runtime::spawn(async move {
            while ended.changed().await.is_ok() {}
            let mut delays = RECONNECT_DELAYS.iter();
            let mut delay = RECONNECT_COOLDOWN;
            loop {
                // A closed project drops its last strong handle.
                let Some(session) = session.upgrade() else {
                    return;
                };
                if session.connection.lock().await.closed {
                    return;
                }
                emit_status(&app, RemoteStatus::Reconnecting);
                // Success reports itself and starts watching the new connection.
                match session.connection(&app).await {
                    Ok(_) => return,
                    Err(error) if login_refused(&error) => {
                        emit_status(&app, RemoteStatus::Disconnected);
                        return;
                    }
                    Err(_) => {}
                }
                drop(session);
                delay = delays.next().copied().unwrap_or(delay);
                tokio::time::sleep(delay).await;
            }
        });
    }

    /// Returns the live connection, re-establishing a dropped one first.
    async fn connection(self: &Arc<Self>, app: &AppHandle) -> RemoteResult<Arc<Connection>> {
        let mut slot = self.connection.lock().await;
        if slot.closed {
            return Err(AppError::ProjectNotOpen.into());
        }
        if let Some(connection) = slot.current.as_ref().filter(|current| current.is_open()) {
            return Ok(Arc::clone(connection));
        }
        if let Some((failed_at, detail)) = &slot.last_failure {
            if failed_at.elapsed() < RECONNECT_COOLDOWN {
                return Err(remote_error(detail.clone()).into());
            }
        }
        slot.current = None;
        match self.reconnect(app).await {
            Ok(connection) => {
                slot.last_failure = None;
                slot.current = Some(Arc::clone(&connection));
                emit_status(app, RemoteStatus::Connected);
                self.keep_connected(app, &connection.ended);
                Ok(connection)
            }
            Err(error) => {
                if let RemoteError::Local(AppError::Remote(detail)) = &error {
                    slot.last_failure = Some((Instant::now(), detail.clone()));
                }
                Err(error)
            }
        }
    }

    async fn reconnect(&self, app: &AppHandle) -> RemoteResult<Arc<Connection>> {
        let connection = Connection::open(app, &self.host, false).await?;
        let root = activate_on_host(&connection, &self.root).await?;
        if root != self.root {
            return Err(remote_error(format!("the project moved to {root}")).into());
        }
        let watch = locked(&self.watch)?.clone();
        if let Some((args, events)) = watch {
            // A host that cannot watch this folder can still edit it.
            let _ = connection
                .request("watch_directory", args, &[], Some(events.clone()))
                .await;
            // Changes made while disconnected were not observed.
            let _ = events.send(json!({
                "type": "rename",
                "filename": "",
                "indexInvalidated": true,
            }));
        }
        Ok(connection)
    }

    /// Runs one command on the host. A command whose connection drops is not
    /// repeated, because the host may already have performed it.
    pub async fn request(
        self: &Arc<Self>,
        app: &AppHandle,
        command: &str,
        args: Value,
        body: &[u8],
        events: Option<Channel<Value>>,
    ) -> RemoteResult<RemoteOutput> {
        let connection = self.connection(app).await?;
        match command {
            "watch_directory" => {
                if let Some(events) = &events {
                    *locked(&self.watch)? = Some((args.clone(), events.clone()));
                }
            }
            "unwatch_directory" => *locked(&self.watch)? = None,
            _ => {}
        }
        connection.request(command, args, body, events).await
    }
}

fn emit_status(app: &AppHandle, status: RemoteStatus) {
    let _ = app.emit_to("main", REMOTE_STATUS_EVENT, status);
}

/// Repeating a refused login cannot succeed and may get the address banned.
fn login_refused(error: &RemoteError) -> bool {
    matches!(error, RemoteError::Local(AppError::Remote(detail))
        if detail.contains("Permission denied")
            || detail.contains("Too many authentication failures")
            || detail.contains("Host key verification failed"))
}

impl Connection {
    async fn open(app: &AppHandle, host: &str, needs_tectonic: bool) -> AppResult<Arc<Self>> {
        let server = ensure_server(app, host, needs_tectonic).await?;
        let script = format!("exec \"$HOME/.textex-server/{server}/textex-remote-server\"");
        Self::start(ssh_command(host, &script)).await
    }

    async fn start(mut command: Command) -> AppResult<Arc<Self>> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(ssh_start_error)?;
        let (Some(mut stdin), Some(mut stdout), Some(stderr_pipe)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(remote_error("SSH pipes were not created"));
        };
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let collector =
            tauri::async_runtime::spawn(collect_stderr(stderr_pipe, Arc::clone(&stderr)));

        match timeout(START_TIMEOUT, skip_to_preamble(&mut stdout)).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                // Let SSH print why it gave up before reading its message.
                let _ = timeout(Duration::from_secs(2), child.wait()).await;
                let _ = timeout(STDERR_DRAIN_TIMEOUT, collector).await;
                return Err(remote_error(failure_detail(
                    &stderr,
                    &format!("the remote server did not start: {error}"),
                )));
            }
            Err(_) => {
                return Err(remote_error(failure_detail(
                    &stderr,
                    "the remote server did not start in time",
                )))
            }
        }

        let (running, ended) = watch::channel(());
        let (outgoing, mut frames) = mpsc::unbounded_channel::<Vec<u8>>();
        let connection = Arc::new(Self {
            next_id: AtomicU64::new(1),
            outgoing: Mutex::new(Some(outgoing)),
            pending: Mutex::new(HashMap::new()),
            stderr,
            ended,
        });
        tauri::async_runtime::spawn(async move {
            while let Some(frame) = frames.recv().await {
                if remote_protocol::write_frame(&mut stdin, &frame)
                    .await
                    .is_err()
                {
                    return;
                }
            }
        });
        // Weak, so that dropping the last session handle closes the process.
        let reader = Arc::downgrade(&connection);
        tauri::async_runtime::spawn(async move {
            while let Ok(Some((reply, body))) = remote_protocol::read_frame(&mut stdout).await {
                let (Some(connection), Ok(reply)) =
                    (reader.upgrade(), serde_json::from_slice::<Reply>(&reply))
                else {
                    break;
                };
                connection.receive(reply, body);
            }
            finish_child(child).await;
            let _ = timeout(STDERR_DRAIN_TIMEOUT, collector).await;
            if let Some(connection) = reader.upgrade() {
                connection.disconnect();
            }
            drop(running);
        });
        Ok(connection)
    }

    fn is_open(&self) -> bool {
        self.outgoing
            .lock()
            .is_ok_and(|outgoing| outgoing.as_ref().is_some_and(|sender| !sender.is_closed()))
    }

    async fn request(
        &self,
        command: &str,
        args: Value,
        body: &[u8],
        events: Option<Channel<Value>>,
    ) -> RemoteResult<RemoteOutput> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let frame = remote_protocol::encode(
            &Request {
                id,
                command: command.to_owned(),
                args,
            },
            body,
        )
        .map_err(|error| remote_error(error.to_string()))?;
        let (reply, response) = oneshot::channel();
        let persistent = command == "watch_directory";
        {
            let mut pending = locked(&self.pending)?;
            if persistent || command == "unwatch_directory" {
                pending.retain(|_, entry| !entry.persistent);
            }
            pending.insert(
                id,
                Pending {
                    reply: Some(reply),
                    events,
                    persistent,
                },
            );
        }
        let sent = locked(&self.outgoing)?
            .as_ref()
            .is_some_and(|sender| sender.send(frame).is_ok());
        if !sent {
            locked(&self.pending)?.remove(&id);
            return Err(self.disconnected_error().into());
        }
        match response.await {
            Ok(result) => result,
            Err(_) => Err(self.disconnected_error().into()),
        }
    }

    fn receive(&self, reply: Reply, body: Vec<u8>) {
        let Ok(mut pending) = self.pending.lock() else {
            return;
        };
        let result = match reply.payload {
            ReplyPayload::Event(event) => {
                let events = pending
                    .get(&reply.id)
                    .and_then(|entry| entry.events.clone());
                drop(pending);
                if let Some(events) = events {
                    let _ = events.send(event);
                }
                return;
            }
            ReplyPayload::Ok(value) => Ok(RemoteOutput::Json(value)),
            ReplyPayload::Raw(()) => Ok(RemoteOutput::Raw(body)),
            ReplyPayload::Err(error) => Err(RemoteError::Host(error)),
        };
        let keep = result.is_ok() && pending.get(&reply.id).is_some_and(|entry| entry.persistent);
        let sender = if keep {
            pending
                .get_mut(&reply.id)
                .and_then(|entry| entry.reply.take())
        } else {
            pending.remove(&reply.id).and_then(|entry| entry.reply)
        };
        drop(pending);
        if let Some(sender) = sender {
            let _ = sender.send(result);
        }
    }

    /// Fails every waiting request by dropping its reply sender.
    fn disconnect(&self) {
        if let Ok(mut outgoing) = self.outgoing.lock() {
            outgoing.take();
        }
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
    }

    fn disconnected_error(&self) -> AppError {
        remote_error(failure_detail(
            &self.stderr,
            "the SSH connection was lost; TextEx reconnects on the next action",
        ))
    }
}

async fn finish_child(mut child: Child) {
    if timeout(Duration::from_secs(5), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
}

async fn collect_stderr(mut pipe: impl AsyncRead + Unpin, stderr: Arc<Mutex<Vec<u8>>>) {
    let mut buffer = [0_u8; 1024];
    while let Ok(length @ 1..) = pipe.read(&mut buffer).await {
        let Ok(mut collected) = stderr.lock() else {
            return;
        };
        collected.extend_from_slice(&buffer[..length]);
        let excess = collected.len().saturating_sub(MAX_STDERR_BYTES);
        collected.drain(..excess);
    }
}

fn failure_detail(stderr: &Mutex<Vec<u8>>, fallback: &str) -> String {
    let message = stderr
        .lock()
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_owned())
        .unwrap_or_default();
    if message.is_empty() {
        fallback.to_owned()
    } else {
        message
    }
}

/// Discards login messages printed before the server announces itself.
async fn skip_to_preamble(stdout: &mut (impl AsyncRead + Unpin)) -> io::Result<()> {
    let mut received = Vec::new();
    while !received.ends_with(PREAMBLE) {
        if received.len() >= MAX_PREAMBLE_NOISE_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unexpected output from the login shell",
            ));
        }
        received.push(stdout.read_u8().await?);
    }
    Ok(())
}

/// Runs `script` with the host's POSIX shell, whatever the login shell is.
/// Scripts are fixed text and must not contain single quotes.
fn ssh_command(host: &str, script: &str) -> Command {
    debug_assert!(!script.contains('\''));
    let mut command = Command::new("ssh");
    command
        // There is no terminal to answer a password or host-key prompt.
        .args(["-T", "-o", "BatchMode=yes"])
        .args(["-o", "ConnectTimeout=15"])
        .args(["-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3"])
        // Port forwards meant for interactive logins could fail or collide.
        .args(["-o", "ClearAllForwardings=yes"])
        .arg("--")
        .arg(host)
        .arg(format!("sh -c '{script}'"));
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn ssh_start_error(error: io::Error) -> AppError {
    if error.kind() == io::ErrorKind::NotFound {
        remote_error("the ssh program was not found on this computer")
    } else {
        remote_error(format!("could not start ssh: {error}"))
    }
}

/// Runs a short script on the host and returns its standard output.
async fn run_script(host: &str, script: &str, input: &[u8], limit: Duration) -> AppResult<String> {
    let mut child = ssh_command(host, script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(ssh_start_error)?;
    let (Some(mut stdin), Some(stdout), Some(stderr_pipe)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err(remote_error("SSH pipes were not created"));
    };
    let stderr = Arc::new(Mutex::new(Vec::new()));
    let collected = Arc::clone(&stderr);
    let run = async {
        let mut output = Vec::new();
        let mut stdout = stdout.take(MAX_PROBE_BYTES);
        let (_, _, read) = tokio::join!(
            async {
                // A refused upload is reported through the exit status.
                let _ = stdin.write_all(input).await;
                drop(stdin);
            },
            collect_stderr(stderr_pipe, collected),
            stdout.read_to_end(&mut output),
        );
        read?;
        io::Result::Ok((child.wait().await?, output))
    };
    let (status, output) = timeout(limit, run)
        .await
        .map_err(|_| remote_error(format!("{host} did not respond in time")))?
        .map_err(|error| remote_error(error.to_string()))?;
    if !status.success() {
        return Err(remote_error(failure_detail(
            &stderr,
            &format!("the command on {host} failed ({status})"),
        )));
    }
    Ok(String::from_utf8_lossy(&output).into_owned())
}

#[derive(Debug, Eq, PartialEq)]
struct HostProbe {
    os: String,
    arch: String,
    has_tectonic: bool,
    installed: HashSet<String>,
}

const TECTONIC_DIRECTORY: &str = "tectonic-0.17.0";

struct TectonicDownload {
    url: &'static str,
    sha256: &'static str,
}

/// The same upstream release the desktop sidecar is pinned to.
fn tectonic_download(arch: &str) -> Option<TectonicDownload> {
    match arch {
        "x86_64" => Some(TectonicDownload {
            url: "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-musl.tar.gz",
            sha256: "8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7",
        }),
        "aarch64" => Some(TectonicDownload {
            url: "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-aarch64-unknown-linux-musl.tar.gz",
            sha256: "b10954a95404f3ab2328d2fa59a5ebab8e657f893fab096f98be8db7c0c979b8",
        }),
        _ => None,
    }
}

fn parse_probe(output: &str) -> Option<HostProbe> {
    let mut probe = None;
    let mut installed = HashSet::new();
    for line in output.lines() {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        match fields.as_slice() {
            ["TEXTEX-PROBE", os, arch, tectonic] => {
                let arch = match *arch {
                    "amd64" => "x86_64",
                    "arm64" => "aarch64",
                    arch => arch,
                };
                probe = Some((
                    (*os).to_owned(),
                    arch.to_owned(),
                    *tectonic == "tectonic=yes",
                ));
            }
            ["TEXTEX-SERVER", version] => {
                installed.insert((*version).to_owned());
            }
            _ => {}
        }
    }
    probe.map(|(os, arch, has_tectonic)| HostProbe {
        os,
        arch,
        has_tectonic,
        installed,
    })
}

/// Installs what the host is missing and returns the server's directory name.
async fn ensure_server(app: &AppHandle, host: &str, needs_tectonic: bool) -> AppResult<String> {
    let script = format!(
        "d=$HOME/.textex-server; t=no; \
         if [ -x \"$d/{TECTONIC_DIRECTORY}/tectonic\" ] || command -v tectonic >/dev/null 2>&1; then t=yes; fi; \
         echo; echo \"TEXTEX-PROBE $(uname -s) $(uname -m) tectonic=$t\"; \
         for s in \"$d\"/server-*/textex-remote-server; do \
         if [ -x \"$s\" ]; then s=${{s%/*}}; echo \"TEXTEX-SERVER ${{s##*/}}\"; fi; done"
    );
    let output = run_script(host, &script, &[], PROBE_TIMEOUT).await?;
    let probe =
        parse_probe(&output).ok_or_else(|| remote_error("the host did not answer the check"))?;
    if probe.os != "Linux" || !matches!(probe.arch.as_str(), "x86_64" | "aarch64") {
        return Err(remote_error(format!(
            "{} {} hosts are not supported yet; use a 64-bit Linux host",
            probe.os, probe.arch
        )));
    }

    let server = tokio::fs::read(server_binary_path(app, &probe.arch)?)
        .await
        .map_err(|error| remote_error(format!("could not read the bundled server: {error}")))?;
    // Named by content, so an updated app never talks to an older server and
    // two app versions can use the same host.
    let directory = format!("server-{}", &hex_digest(&server)[..16]);
    if !probe.installed.contains(&directory) {
        let length = server.len();
        let script = format!(
            "set -e; umask 077; d=$HOME/.textex-server/{directory}; mkdir -p \"$d\"; \
             t=$d/upload.$$; trap \"rm -f \\\"$t\\\"\" EXIT; cat > \"$t\"; \
             [ \"$(wc -c < \"$t\")\" -eq {length} ]; chmod 700 \"$t\"; \
             mv -f \"$t\" \"$d/textex-remote-server\""
        );
        run_script(host, &script, &server, INSTALL_TIMEOUT).await?;
    }
    if needs_tectonic && !probe.has_tectonic {
        // Editing works without a compiler, and compiling reports its absence.
        if let Err(error) = install_tectonic(host, &probe.arch).await {
            eprintln!("TextEx could not install Tectonic on the SSH host: {error}");
        }
    }
    Ok(directory)
}

async fn install_tectonic(host: &str, arch: &str) -> AppResult<()> {
    let download = tectonic_download(arch)
        .ok_or_else(|| remote_error(format!("Tectonic is not available for {arch}")))?;
    let failed = |error: reqwest::Error| remote_error(format!("Tectonic download: {error}"));
    let archive = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .build()
        .map_err(failed)?
        .get(download.url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?
        .bytes()
        .await
        .map_err(failed)?;
    if hex_digest(&archive) != download.sha256 {
        return Err(remote_error("the Tectonic download failed verification"));
    }
    let length = archive.len();
    let script = format!(
        "set -e; umask 077; d=$HOME/.textex-server/{TECTONIC_DIRECTORY}; t=$d/upload.$$; \
         mkdir -p \"$t\"; trap \"rm -rf \\\"$t\\\"\" EXIT; cat > \"$t/a.tar.gz\"; \
         [ \"$(wc -c < \"$t/a.tar.gz\")\" -eq {length} ]; \
         tar -xzf \"$t/a.tar.gz\" -C \"$t\" tectonic; chmod 700 \"$t/tectonic\"; \
         mv -f \"$t/tectonic\" \"$d/tectonic\""
    );
    run_script(host, &script, &archive, INSTALL_TIMEOUT).await?;
    Ok(())
}

fn server_binary_path(app: &AppHandle, arch: &str) -> AppResult<PathBuf> {
    let name = format!("textex-remote-server-{arch}-linux");
    let mut candidates = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("remote-server").join(&name));
    }
    if cfg!(debug_assertions) {
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../resources/remote-server")
                .join(&name),
        );
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| {
            remote_error(format!(
                "this TextEx build does not include the server for {arch} Linux hosts"
            ))
        })
}

fn hex_digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Only hosts the user configured can be contacted, so neither the renderer
/// nor a stored project path can direct `ssh` at an arbitrary destination.
async fn ensure_configured_host(host: &str) -> AppResult<()> {
    if list_hosts().await?.iter().any(|known| known == host) {
        Ok(())
    } else {
        Err(remote_error(format!(
            "{host} is not a host in your SSH configuration (~/.ssh/config)"
        )))
    }
}

pub async fn list_hosts() -> AppResult<Vec<String>> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .ok_or_else(|| AppError::RuntimePath("home directory is unknown".to_owned()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let ssh = home.join(".ssh");
        let mut hosts = Vec::new();
        collect_hosts(&home, &ssh, &ssh.join("config"), 0, &mut hosts);
        hosts
    })
    .await
    .map_err(|error| AppError::Worker(error.to_string()))
}

fn collect_hosts(home: &Path, ssh: &Path, config: &Path, depth: usize, hosts: &mut Vec<String>) {
    if depth > MAX_SSH_INCLUDE_DEPTH
        || !std::fs::metadata(config)
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() <= MAX_SSH_CONFIG_BYTES)
    {
        return;
    }
    let Ok(bytes) = std::fs::read(config) else {
        return;
    };
    for line in String::from_utf8_lossy(&bytes).lines() {
        let line = line.trim();
        let Some(end) = line.find(|c: char| c.is_whitespace() || c == '=') else {
            continue;
        };
        let (keyword, values) = line.split_at(end);
        let values = values
            .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
            .split_whitespace()
            .map(|value| value.trim_matches('"'));
        if keyword.eq_ignore_ascii_case("host") {
            for host in values.take_while(|value| !value.starts_with('#')) {
                if is_concrete_host(host) && !hosts.iter().any(|known| known == host) {
                    hosts.push(host.to_owned());
                }
            }
        } else if keyword.eq_ignore_ascii_case("include") {
            for pattern in values.take_while(|value| !value.starts_with('#')) {
                for included in included_files(home, ssh, pattern) {
                    collect_hosts(home, ssh, &included, depth + 1, hosts);
                }
            }
        }
    }
}

/// Excludes patterns and anything `ssh` or a shell could treat specially.
fn is_concrete_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 255
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | ':'))
}

/// Resolves an `Include`, with wildcards supported in the file name.
fn included_files(home: &Path, ssh: &Path, pattern: &str) -> Vec<PathBuf> {
    let path = match pattern.strip_prefix("~/") {
        Some(relative) => home.join(relative),
        // Relative includes of a user configuration start in ~/.ssh.
        None => ssh.join(pattern),
    };
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return Vec::new();
    };
    if !name.contains(['*', '?']) {
        return vec![path];
    }
    let expression = regex::escape(name).replace(r"\*", ".*").replace(r"\?", ".");
    let (Ok(expression), Some(Ok(entries))) = (
        regex::Regex::new(&format!("^{expression}$")),
        path.parent().map(std::fs::read_dir),
    ) else {
        return Vec::new();
    };
    let mut files = entries
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| !name.starts_with('.') && expression.is_match(name))
        })
        .map(|entry| entry.path())
        .collect::<Vec<_>>();
    files.sort();
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_identity_round_trips() {
        let identity = project_identity("lab", "/home/me/내 논문");
        assert_eq!(parse_project(&identity), Some(("lab", "/home/me/내 논문")));
        assert_eq!(parse_project("ssh:///home/me"), None);
        assert_eq!(parse_project("ssh://lab"), None);
        assert_eq!(parse_project("/home/me"), None);
    }

    #[test]
    fn hosts_come_from_concrete_entries_and_includes() {
        let home = tempfile::tempdir().unwrap();
        let ssh = home.path().join(".ssh");
        std::fs::create_dir_all(ssh.join("conf.d")).unwrap();
        std::fs::write(
            ssh.join("config"),
            "Include conf.d/*.conf\nInclude config\n# Host commented\nHost lab *.example.com !x\n  HostName 10.0.0.1\nhost=gpu # note\nHost -oProxyCommand=x a;b\nMatch host z\n",
        )
        .unwrap();
        std::fs::write(ssh.join("conf.d/a.conf"), "Host included\nHost lab\n").unwrap();
        std::fs::write(ssh.join("conf.d/b.txt"), "Host ignored\n").unwrap();

        let mut hosts = Vec::new();
        collect_hosts(home.path(), &ssh, &ssh.join("config"), 0, &mut hosts);
        assert_eq!(hosts, ["included", "lab", "gpu"]);
    }

    #[test]
    fn probe_is_read_past_login_messages() {
        let probe = parse_probe(
            "Welcome to lab\n\nTEXTEX-PROBE Linux arm64 tectonic=no\nTEXTEX-SERVER server-ab\n",
        )
        .unwrap();
        assert_eq!(probe.arch, "aarch64");
        assert!(!probe.has_tectonic);
        assert!(probe.installed.contains("server-ab"));
        assert_eq!(parse_probe("Welcome\n"), None);
    }

    #[test]
    fn host_errors_reach_the_renderer_unchanged() {
        let payload = json!({ "code": "outsideProject", "message": "x", "data": { "path": "/" } });
        assert_eq!(
            serde_json::to_value(RemoteError::Host(payload.clone())).unwrap(),
            payload
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_lost_connection_fails_waiting_requests() {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            "printf 'motd\\n\\nTEXTEX-REMOTE-PROTOCOL 1\\n'; head -c 1 >/dev/null; echo gone >&2",
        ]);
        let connection = Connection::start(command).await.unwrap();
        let error = timeout(
            Duration::from_secs(10),
            connection.request("read_file", json!({}), &[], None),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert!(matches!(error, RemoteError::Local(AppError::Remote(detail)) if detail == "gone"));
        assert!(!connection.is_open());
        assert!(connection.ended.clone().changed().await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_login_reports_the_ssh_message() {
        let mut command = Command::new("sh");
        command.args(["-c", "echo 'Permission denied (publickey).' >&2; exit 255"]);
        let error = Connection::start(command).await.err().unwrap();
        assert!(matches!(error, AppError::Remote(detail) if detail.contains("publickey")));
        assert!(login_refused(
            &remote_error("Permission denied (publickey).").into()
        ));
        assert!(!login_refused(&remote_error("Connection timed out").into()));
    }
}
