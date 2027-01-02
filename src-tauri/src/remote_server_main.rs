//! `textex-remote-server`: runs TextEx's project services on an SSH host.
//!
//! The desktop app uploads this executable and talks to it over the stdin and
//! stdout of an `ssh` process. It opens no port and exits with the connection.
//! It is a separate crate root because the host has no webview to link against.

// Shared service modules expose items only the desktop commands use.
#![allow(dead_code)]

mod error;
mod host;
mod models;
mod remote_protocol;
mod remote_server;
mod services {
    pub mod compiler;
    pub mod filesystem;
    pub mod git;
    pub mod history;
    pub mod project_data;
    pub mod project_index;
    pub mod project_search;
    pub mod project_session;
    pub mod recovery;
    pub mod references;
    pub mod submission_check;
    pub mod synctex;
    pub mod tectonic_cache;
    pub mod watcher;
}
mod state;

fn main() -> std::process::ExitCode {
    match remote_server::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("TextEx remote server: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
