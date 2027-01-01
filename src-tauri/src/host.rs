//! The small slice of the application host that shared services depend on.
//!
//! The desktop app runs them inside Tauri. The remote project server runs the
//! same services on an SSH host where no webview or GTK exists, so it supplies
//! equivalents backed by plain Tokio and the user's XDG directories.

#[cfg(feature = "desktop")]
pub use tauri::{async_runtime, ipc::Channel, AppHandle, Manager};

#[cfg(not(feature = "desktop"))]
pub use headless::{async_runtime, AppHandle, Channel, Manager};

#[cfg(not(feature = "desktop"))]
mod headless {
    use std::{io, marker::PhantomData, path::PathBuf, sync::Arc};

    use serde::Serialize;
    use serde_json::Value;

    pub mod async_runtime {
        pub use tokio::task::{spawn, spawn_blocking, JoinHandle};

        #[cfg(test)]
        pub fn block_on<F: std::future::Future>(future: F) -> F::Output {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("build test runtime")
                .block_on(future)
        }
    }

    type EventSink = dyn Fn(Value) -> io::Result<()> + Send + Sync;

    /// Streams typed events back to the client request that created it.
    pub struct Channel<T> {
        sink: Arc<EventSink>,
        event: PhantomData<fn(T)>,
    }

    impl<T> Clone for Channel<T> {
        fn clone(&self) -> Self {
            Self {
                sink: Arc::clone(&self.sink),
                event: PhantomData,
            }
        }
    }

    impl<T: Serialize> Channel<T> {
        pub fn new(sink: impl Fn(Value) -> io::Result<()> + Send + Sync + 'static) -> Self {
            Self {
                sink: Arc::new(sink),
                event: PhantomData,
            }
        }

        pub fn send(&self, event: T) -> io::Result<()> {
            (self.sink)(serde_json::to_value(event)?)
        }
    }

    #[derive(Clone)]
    pub struct AppHandle {
        paths: PathResolver,
    }

    #[derive(Clone)]
    pub struct PathResolver {
        cache: PathBuf,
        config: PathBuf,
        data: PathBuf,
        resources: PathBuf,
    }

    impl AppHandle {
        /// `resources` holds the optional Tectonic executable and offline seed.
        pub fn new(home: PathBuf, resources: PathBuf) -> Self {
            let directory = |variable: &str, fallback: &str| {
                std::env::var_os(variable)
                    .map(PathBuf::from)
                    .filter(|path| path.is_absolute())
                    .unwrap_or_else(|| home.join(fallback))
                    .join("textex-remote")
            };
            Self {
                paths: PathResolver {
                    cache: directory("XDG_CACHE_HOME", ".cache"),
                    config: directory("XDG_CONFIG_HOME", ".config"),
                    data: directory("XDG_DATA_HOME", ".local/share"),
                    resources,
                },
            }
        }
    }

    pub trait Manager {
        fn path(&self) -> &PathResolver;
    }

    impl Manager for AppHandle {
        fn path(&self) -> &PathResolver {
            &self.paths
        }
    }

    // Fallible to match Tauri's resolver, which the shared services call.
    impl PathResolver {
        pub fn app_cache_dir(&self) -> io::Result<PathBuf> {
            Ok(self.cache.clone())
        }

        pub fn app_config_dir(&self) -> io::Result<PathBuf> {
            Ok(self.config.clone())
        }

        pub fn app_data_dir(&self) -> io::Result<PathBuf> {
            Ok(self.data.clone())
        }

        pub fn app_local_data_dir(&self) -> io::Result<PathBuf> {
            Ok(self.data.clone())
        }

        pub fn resource_dir(&self) -> io::Result<PathBuf> {
            Ok(self.resources.clone())
        }
    }
}
