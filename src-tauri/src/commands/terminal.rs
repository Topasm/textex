use tauri::{
    async_runtime::spawn_blocking,
    ipc::{Channel, InvokeResponseBody},
    State,
};

use crate::{
    error::{AppError, AppResult},
    services::{
        remote::RemoteState,
        terminal::{TerminalEvent, TerminalState, TerminalTarget},
    },
    state::AppState,
};

fn worker_error(error: tauri::Error) -> AppError {
    AppError::SystemTerminal(error.to_string())
}

/// Opens a shell in the project that is open, on its SSH host if it has one.
#[tauri::command]
pub async fn terminal_open(
    cols: u16,
    rows: u16,
    on_event: Channel<InvokeResponseBody>,
    app_state: State<'_, AppState>,
    remote: State<'_, RemoteState>,
    terminal: State<'_, TerminalState>,
) -> AppResult<u32> {
    let _project_operation = app_state.lock_project_operation().await;
    let target = match remote.active()? {
        Some(session) => TerminalTarget::Ssh {
            host: session.host.clone(),
            root: session.root.clone(),
        },
        None => TerminalTarget::Local(app_state.project_root()?),
    };
    let terminal = terminal.inner().clone();
    spawn_blocking(move || {
        terminal.open(&target, cols, rows, move |event| {
            // Output stays raw bytes: a chunk may end inside a character.
            let _ = on_event.send(match event {
                TerminalEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
                TerminalEvent::Exit(code) => InvokeResponseBody::Json(code.to_string()),
            });
        })
    })
    .await
    .map_err(worker_error)?
}

#[tauri::command]
pub async fn terminal_write(
    id: u32,
    data: String,
    terminal: State<'_, TerminalState>,
) -> AppResult<()> {
    let terminal = terminal.inner().clone();
    spawn_blocking(move || terminal.write(id, &data))
        .await
        .map_err(worker_error)?
}

#[tauri::command]
pub async fn terminal_resize(
    id: u32,
    cols: u16,
    rows: u16,
    terminal: State<'_, TerminalState>,
) -> AppResult<()> {
    terminal.resize(id, cols, rows)
}

#[tauri::command]
pub async fn terminal_acknowledge(
    id: u32,
    bytes: usize,
    terminal: State<'_, TerminalState>,
) -> AppResult<()> {
    terminal.acknowledge(id, bytes)
}

#[tauri::command]
pub async fn terminal_close(id: u32, terminal: State<'_, TerminalState>) -> AppResult<()> {
    terminal.close(id)
}
