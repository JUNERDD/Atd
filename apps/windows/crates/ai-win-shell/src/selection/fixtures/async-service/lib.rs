//! Synthetic OS and control transport for the selection service's actual scheduler and worker.
//! No external window, native clipboard, socket or persistent state is opened.
extern crate self as ai_win_relay;
extern crate self as windows;

use std::sync::{Arc, Mutex, mpsc};

#[cfg(not(windows))]
pub use native_types as Win32;
#[cfg(windows)]
pub use native_windows::{Win32, core};
#[cfg(not(windows))]
pub mod native_types {
    pub use foundation as Foundation;
    pub mod foundation {
        #[derive(Clone, Copy, PartialEq, Eq)]
        pub struct HWND(pub *mut std::ffi::c_void);
    }
}

pub struct RelayState {
    provider: mpsc::Sender<ProviderCall>,
    reads: Arc<std::sync::atomic::AtomicUsize>,
}
pub struct ProviderCall {
    phase: &'static str,
    finish: mpsc::SyncSender<()>,
}
impl RelayState {
    fn block(&self, phase: &'static str) {
        let (finish, wait) = mpsc::sync_channel(1);
        self.provider.send(ProviderCall { phase, finish }).unwrap();
        wait.recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
    }
}

pub mod capabilities {
    pub mod shell_modules {
        use serde_json::Value;
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc::Sender,
        };
        #[derive(Clone)]
        pub struct Invocation(pub Arc<AtomicBool>);
        impl Invocation {
            pub fn is_active(&self) -> bool {
                self.0.load(Ordering::Acquire)
            }
        }
        pub struct ServiceOperation(pub Invocation, pub Sender<Result<Value, String>>);
        impl ServiceOperation {
            pub fn invocation(&self) -> &Invocation {
                &self.0
            }
            pub fn is_active(&self) -> bool {
                self.0.is_active()
            }
            pub fn complete(self, result: Result<Value, String>) {
                self.1.send(result).unwrap();
            }
        }
    }
    pub mod surfaces {
        pub mod hotkeys {
            pub fn input_watch() -> Option<impl Fn() -> bool + Send + Sync> {
                Some(|| true)
            }
        }
        pub mod selection;
    }
}

type Dialog = Arc<dyn Fn() -> bool + Send + Sync>;
static DIALOG: Mutex<Option<Dialog>> = Mutex::new(None);
