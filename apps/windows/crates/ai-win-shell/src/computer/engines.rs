use super::{browser, chrome};
use ai_win_chrome_host::identity::BrowserIdentity;
use serde_json::Value;
use std::{io, net::SocketAddr, sync::Arc};
use tokio::sync::oneshot;

/// Shared peer-engine handles constructed explicitly during computer registration.
#[derive(Clone)]
pub(super) struct ComputerHandles {
    pub chrome: Arc<chrome::Channel>,
    pub browser: Option<Arc<browser::Owner>>,
}

impl ComputerHandles {
    pub(super) fn selected_worker(&self) -> Option<&dyn SelectedWorkerProvider> {
        self.browser
            .as_deref()
            .map(|owner| owner as &dyn SelectedWorkerProvider)
    }

    pub(super) fn addon_available(&self) -> bool {
        self.browser
            .as_deref()
            .is_some_and(SelectedWorkerProvider::available)
    }
}

/// Breaks the `browser -> chrome` peer edge for TOFU-pinned browser publisher verification.
pub(super) trait BrowserPublisherTrust: Send + Sync {
    fn pin_browser_publisher(&self, browser: &BrowserIdentity) -> io::Result<()>;
    fn publisher_current(&self, browser: &BrowserIdentity) -> bool;
}

/// Active selected-tab CDP worker session verified against its loopback peer PID.
pub(super) trait SelectedWorkerSession: Send {
    fn owns(&self, client: SocketAddr, server: SocketAddr) -> bool;
}

/// Running selected-tab CDP worker session paired with its one-shot command response.
pub(super) type StartedSelectedWorker = (
    Box<dyn SelectedWorkerSession>,
    oneshot::Receiver<io::Result<Value>>,
);

/// Attested selected-tab worker ready to start one loopback CDP exchange.
pub(super) trait PreparedSelectedWorker: Send {
    fn start(
        self: Box<Self>,
        url: &str,
        command: &Value,
        stopped: &dyn Fn() -> bool,
    ) -> io::Result<StartedSelectedWorker>;
}

/// Breaks the `chrome -> browser` peer edge for selected-tab worker availability and launch.
pub(super) trait SelectedWorkerProvider: Send + Sync {
    fn available(&self) -> bool;
    fn prepare(&self) -> Result<Box<dyn PreparedSelectedWorker>, String>;
}

pub(super) fn guid() -> String {
    // SAFETY: CoCreateGuid needs no apartment or pointers.
    let value = unsafe { windows::Win32::System::Com::CoCreateGuid() }
        .expect("the system GUID generator is available");
    format!("{value:?}").to_ascii_lowercase()
}
