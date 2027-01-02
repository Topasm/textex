//! Commands for SSH projects, and the router that sends ordinary project
//! commands to the host while such a project is open.

use std::{path::PathBuf, str::FromStr, sync::Arc};

use serde_json::{json, Value};
use tauri::{
    ipc::{Channel, Invoke, InvokeBody, InvokeResponseBody, JavaScriptChannelId},
    AppHandle, Manager, State, Wry,
};

use crate::{
    error::{AppError, AppResult},
    models::LatexEngine,
    services::{
        export,
        project_index::ProjectIndexState,
        project_session,
        remote::{
            self, RemoteDirectoryListing, RemoteOutput, RemoteResult, RemoteSession, RemoteState,
        },
        settings::{self, SettingsState},
        watcher::DirectoryWatcherState,
    },
    state::AppState,
};

/// Project commands the host runs unchanged.
const FORWARDED: &[&str] = &[
    "cancel_compile_latex",
    "clear_recovery_snapshot",
    "compile_latex",
    "copy_file",
    "create_directory",
    "create_file",
    "delete_path",
    "discard_recovery_snapshot",
    "find_bib_in_project",
    "get_history_list",
    "get_project_index",
    "git_commit",
    "git_fetch",
    "git_file_log",
    "git_init",
    "git_is_repo",
    "git_pull",
    "git_push",
    "git_remote_status",
    "git_stage",
    "git_status",
    "git_unstage",
    "list_recovery_snapshots",
    "load_citation_groups",
    "load_history_snapshot",
    "load_recovery_snapshot",
    "parse_bib_file",
    "read_compiled_pdf",
    "read_directory",
    "read_file",
    "read_file_base64",
    "rename_path",
    "run_submission_check",
    "save_citation_groups",
    "save_file",
    "save_file_batch",
    "save_recovery_snapshot",
    "scan_citations",
    "scan_labels",
    "search_project",
    "synctex_build_line_map",
    "synctex_forward",
    "synctex_inverse",
    "unwatch_directory",
    "watch_directory",
    "write_file_binary",
];

/// Features that read or write the project through this computer's disk.
/// Without this list they would claim that no project is open.
const UNAVAILABLE: &[&str] = &[
    "ai_open_claude_terminal",
    "ai_open_codex_terminal",
    "ai_plan_zotero",
    "ai_research_chat",
    "export_document",
    "export_overleaf_zip",
    "open_project_terminal",
    "research_add_online",
    "research_chat_session_clear",
    "research_chat_session_load",
    "research_chat_session_save",
    "research_load_config",
    "research_profile_load",
    "research_profile_save",
    "research_save_config",
    "research_source_clone",
    "research_source_fetch",
    "research_source_index",
    "save_file_as",
    "zotero_add_to_project",
    "zotero_apply_mutation_plan",
    "zotero_sync_collection",
];

#[derive(Debug, Eq, PartialEq)]
enum Route {
    Local,
    Forward,
    Unavailable,
    Activate,
    Deactivate,
    ActiveProject,
    AddRecent,
    ExportPdf,
}

/// Decides where a command runs. Everything that does not touch the project,
/// such as settings and updates, stays on this computer.
fn route(command: &str, remote_is_open: bool, opens_remote: bool) -> Route {
    match command {
        "activate_project" if opens_remote => Route::Activate,
        // Opening a local project also ends the SSH project.
        "activate_project" | "deactivate_project" if remote_is_open => Route::Deactivate,
        _ if !remote_is_open => Route::Local,
        "get_active_project" => Route::ActiveProject,
        "add_recent_project" => Route::AddRecent,
        "export_pdf" => Route::ExportPdf,
        command if FORWARDED.contains(&command) => Route::Forward,
        command if UNAVAILABLE.contains(&command) => Route::Unavailable,
        _ => Route::Local,
    }
}

/// Wraps the generated Tauri handler. The capability check already happened,
/// so routing changes only where a permitted command runs.
pub fn routed(
    local: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let app = invoke.message.webview_ref().app_handle().clone();
        // Captured now, so a request can never reach a project opened later.
        let session = match app.state::<RemoteState>().active() {
            Ok(session) => session,
            Err(error) => {
                invoke.resolver.reject(error);
                return true;
            }
        };
        let opens_remote = json_argument(invoke.message.payload(), "projectPath")
            .is_some_and(remote::is_remote_project);
        let route = route(invoke.message.command(), session.is_some(), opens_remote);
        match (route, session) {
            (Route::Activate, _) => activate(app, invoke),
            (Route::Deactivate, _) => {
                if let Err(error) = app.state::<RemoteState>().close() {
                    invoke.resolver.reject(error);
                    return true;
                }
                return local(invoke);
            }
            (Route::ActiveProject, Some(session)) => invoke.resolver.resolve(session.root.clone()),
            (Route::AddRecent, Some(session)) => {
                respond(invoke, async move {
                    let settings = settings::add_remote_recent_project(
                        app.state::<SettingsState>().inner(),
                        &settings::settings_path(&app)?,
                        &remote::project_identity(&session.host, &session.root),
                    )
                    .await?;
                    Ok(RemoteOutput::Json(json!(settings)))
                });
            }
            (Route::ExportPdf, Some(session)) => export_pdf(app, session, invoke),
            (Route::Forward, Some(session)) => forward(app, session, invoke),
            (Route::Unavailable, _) => invoke.resolver.reject(AppError::RemoteUnsupported),
            _ => return local(invoke),
        }
        true
    }
}

fn json_argument<'a>(payload: &'a InvokeBody, name: &str) -> Option<&'a str> {
    match payload {
        InvokeBody::Json(value) => value.get(name)?.as_str(),
        InvokeBody::Raw(_) => None,
    }
}

fn activate(app: AppHandle, invoke: Invoke<Wry>) {
    let project = json_argument(invoke.message.payload(), "projectPath")
        .unwrap_or_default()
        .to_owned();
    respond(invoke, async move {
        let (host, path) = remote::parse_project(&project)
            .ok_or_else(|| AppError::InvalidPath(project.clone()))?;
        let needs_tectonic = latex_engine(&app).await? == LatexEngine::Tectonic;
        let root = app
            .state::<RemoteState>()
            .activate(&app, host, path, needs_tectonic)
            .await?;
        // Native authority over the previous local project ends here.
        project_session::deactivate(
            app.state::<AppState>().inner(),
            app.state::<DirectoryWatcherState>().inner(),
            app.state::<ProjectIndexState>().inner(),
        )
        .await?;
        Ok(RemoteOutput::Json(Value::String(root)))
    });
}

fn forward(app: AppHandle, session: Arc<RemoteSession>, invoke: Invoke<Wry>) {
    let command = invoke.message.command().to_owned();
    let (mut args, body) = match invoke.message.payload() {
        InvokeBody::Json(args) if command != "write_file_binary" => (args.clone(), Vec::new()),
        payload => {
            let path = super::filesystem::binary_file_path(invoke.message.headers());
            let body = super::filesystem::binary_body(payload);
            match path.and_then(|path| Ok((json!({ "filePath": path }), body?))) {
                Ok(request) => request,
                Err(error) => return invoke.resolver.reject(error),
            }
        }
    };
    let events = match take_event_channel(&mut args, &invoke) {
        Ok(events) => events,
        Err(error) => return invoke.resolver.reject(error),
    };
    respond(invoke, async move {
        if command == "compile_latex" {
            // The engine is this user's setting; the host has no settings.
            args["latexEngine"] = json!(latex_engine(&app).await?);
        }
        session.request(&app, &command, args, &body, events).await
    });
}

fn take_event_channel(args: &mut Value, invoke: &Invoke<Wry>) -> AppResult<Option<Channel<Value>>> {
    let Some(channel) = args.as_object_mut().and_then(|args| args.remove("onEvent")) else {
        return Ok(None);
    };
    channel
        .as_str()
        .and_then(|id| JavaScriptChannelId::from_str(id).ok())
        .map(|id| Some(id.channel_on(invoke.message.webview())))
        .ok_or_else(|| AppError::Remote("invalid event channel".to_owned()))
}

fn export_pdf(app: AppHandle, session: Arc<RemoteSession>, invoke: Invoke<Wry>) {
    let path = json_argument(invoke.message.payload(), "pdfPath")
        .unwrap_or_default()
        .to_owned();
    let open_folder = match invoke.message.payload() {
        InvokeBody::Json(args) => args.get("openFolder") == Some(&Value::Bool(true)),
        InvokeBody::Raw(_) => false,
    };
    respond(invoke, async move {
        let output = session
            .request(
                &app,
                "read_compiled_pdf",
                json!({ "filePath": path }),
                &[],
                None,
            )
            .await?;
        let RemoteOutput::Raw(bytes) = output else {
            return Err(AppError::Remote("the host returned no PDF".to_owned()).into());
        };
        let result = export::save_remote_pdf(&app, &path, &bytes, open_folder).await?;
        Ok(RemoteOutput::Json(json!(result)))
    });
}

fn respond(
    invoke: Invoke<Wry>,
    task: impl std::future::Future<Output = RemoteResult<RemoteOutput>> + Send + 'static,
) {
    let resolver = invoke.resolver;
    tauri::async_runtime::spawn(async move {
        match task.await {
            Ok(RemoteOutput::Json(value)) => resolver.resolve(value),
            Ok(RemoteOutput::Raw(bytes)) => {
                resolver.resolve(tauri::ipc::Response::new(InvokeResponseBody::Raw(bytes)))
            }
            Err(error) => resolver.reject(error),
        }
    });
}

async fn latex_engine(app: &AppHandle) -> AppResult<LatexEngine> {
    let path: PathBuf = settings::settings_path(app)?;
    Ok(settings::load_settings_with_legacy_import(
        app.state::<SettingsState>().inner(),
        &path,
        &settings::legacy_settings_paths(&path),
    )
    .await?
    .latex_engine)
}

/// Lists the hosts configured in the user's SSH configuration.
#[tauri::command]
pub async fn remote_list_hosts() -> AppResult<Vec<String>> {
    remote::list_hosts().await
}

/// Connects to a configured host and lists the folders in `path`, or in the
/// home directory when it is omitted. Installs the remote server if needed.
#[tauri::command]
pub async fn remote_list_directories(
    app: AppHandle,
    remote_state: State<'_, RemoteState>,
    host: String,
    path: Option<String>,
) -> RemoteResult<RemoteDirectoryListing> {
    let needs_tectonic = latex_engine(&app).await? == LatexEngine::Tectonic;
    remote_state
        .list_directories(&app, &host, path.as_deref(), needs_tectonic)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_projects_are_never_routed() {
        for command in FORWARDED.iter().chain(UNAVAILABLE) {
            assert_eq!(route(command, false, false), Route::Local);
        }
        assert_eq!(route("activate_project", false, false), Route::Local);
        assert_eq!(route("deactivate_project", false, false), Route::Local);
    }

    #[test]
    fn remote_projects_split_project_and_application_commands() {
        assert_eq!(route("save_file", true, false), Route::Forward);
        assert_eq!(route("load_settings", true, false), Route::Local);
        assert_eq!(
            route("export_overleaf_zip", true, false),
            Route::Unavailable
        );
        assert_eq!(route("activate_project", true, true), Route::Activate);
        assert_eq!(route("activate_project", true, false), Route::Deactivate);
    }

    /// Every forwarded command must exist in the server's dispatcher.
    #[test]
    fn the_server_implements_every_forwarded_command() {
        let server = include_str!("../remote_server.rs");
        for command in FORWARDED {
            assert!(
                server.contains(&format!("\"{command}\"")),
                "{command} is not implemented by the remote server"
            );
        }
    }
}
