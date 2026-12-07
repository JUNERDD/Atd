use std::{
    fmt,
    sync::{Arc, OnceLock},
};

use ai_win_core::relay::dev_rules::LoopbackOrigin;
#[cfg(any(windows, test))]
use ai_win_core::relay::route_manifest::RouteMatcher;
use reqwest::header::HeaderValue;
#[cfg(any(windows, test))]
use reqwest::{Client, redirect::Policy};
#[cfg(any(windows, test))]
use tokio::sync::Mutex;
use tokio::{
    runtime::{Builder, Handle, Runtime},
    sync::watch,
};

#[derive(Clone)]
pub struct Endpoint {
    origin: LoopbackOrigin,
    token: String,
    service_id: String,
    epoch: u64,
    owner_check: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
}

impl PartialEq for Endpoint {
    fn eq(&self, other: &Self) -> bool {
        self.origin == other.origin
            && self.service_id == other.service_id
            && self.epoch == other.epoch
            && self.token == other.token
    }
}

impl Eq for Endpoint {}

impl fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Endpoint")
            .field("origin", &self.origin)
            .field("service_id", &self.service_id)
            .field("epoch", &self.epoch)
            .finish_non_exhaustive()
    }
}

impl Endpoint {
    /// Lifecycle supplies an endpoint verified against the service's process and status.
    pub fn new(url: &str, token: &str, service_id: &str, epoch: u64) -> Result<Self, String> {
        let origin = LoopbackOrigin::parse(url).ok_or("Expected a loopback HTTP origin.")?;
        if token.is_empty()
            || !token.bytes().all(|byte| byte.is_ascii_graphic())
            || service_id.is_empty()
            || HeaderValue::from_str(service_id).is_err()
        {
            return Err("Invalid agent service identity.".into());
        }
        Ok(Self {
            origin,
            token: token.to_owned(),
            service_id: service_id.to_owned(),
            epoch,
            owner_check: None,
        })
    }

    /// A native owner can recheck loopback process identity immediately before using credentials.
    pub fn with_owner_check(mut self, check: Arc<dyn Fn() -> bool + Send + Sync>) -> Self {
        self.owner_check = Some(check);
        self
    }

    pub fn owner_is_current(&self) -> bool {
        self.owner_check.as_ref().is_none_or(|check| check())
    }

    pub fn base_url(&self) -> &str {
        self.origin.http()
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn service_id(&self) -> &str {
        &self.service_id
    }

    pub(crate) fn socket_url(&self) -> String {
        format!("{}/v1/stream", self.origin.websocket())
    }

    #[cfg(any(windows, test))]
    pub(crate) fn owns_response(&self, response: &reqwest::Response) -> bool {
        let headers = response.headers();
        headers
            .get("x-service-id")
            .is_some_and(|id| id == self.service_id.as_str())
            && headers
                .get("x-protocol-version")
                .is_some_and(|version| version == "1")
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum ServiceUnavailable {
    #[default]
    Starting,
    StartFailed,
    StoppedTooOften,
    NotRunning,
}

#[cfg(any(windows, test))]
impl ServiceUnavailable {
    pub(crate) fn descriptor(self) -> (&'static str, &'static str, u16) {
        match self {
            Self::Starting => ("service_starting", "The agent service is starting.", 1013),
            Self::StartFailed => (
                "service_start_failed",
                "The agent service failed to start.",
                1011,
            ),
            Self::StoppedTooOften => (
                "service_stopped_too_often",
                "The agent service stopped repeatedly and paused automatic restarts.",
                1011,
            ),
            Self::NotRunning => (
                "service_not_running",
                "The agent service is not running.",
                1011,
            ),
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct ServiceConnection {
    pub endpoint: Option<Endpoint>,
    pub unavailable: ServiceUnavailable,
}

#[derive(Debug)]
pub struct RelayState {
    connection: watch::Sender<ServiceConnection>,
    pub(crate) runtime: Handle,
    #[cfg(any(windows, test))]
    pub(crate) client: Client,
    #[cfg(any(windows, test))]
    pub(crate) manifest: Mutex<Option<(Endpoint, Arc<RouteMatcher>)>>,
}

impl RelayState {
    pub fn new() -> Result<Arc<Self>, String> {
        // The executor lives for the process, so dropping a task that holds the last RelayState
        // cannot shut down Tokio from inside one of its own workers.
        static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
        let runtime = RUNTIME
            .get_or_init(|| {
                Builder::new_multi_thread()
                    .worker_threads(2)
                    .thread_name("atd-relay")
                    .enable_all()
                    .build()
                    .map_err(|error| error.to_string())
            })
            .as_ref()
            .map_err(Clone::clone)?;
        #[cfg(any(windows, test))]
        let client = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .resolve_to_addrs(
                "localhost",
                &[
                    ([127, 0, 0, 1], 0).into(),
                    (std::net::Ipv6Addr::LOCALHOST, 0).into(),
                ],
            )
            .http1_only()
            .connect_timeout(std::time::Duration::from_secs(5))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Arc::new(Self {
            connection: watch::channel(ServiceConnection::default()).0,
            runtime: runtime.handle().clone(),
            #[cfg(any(windows, test))]
            client,
            #[cfg(any(windows, test))]
            manifest: Mutex::new(None),
        }))
    }

    pub fn spawn_blocking(&self, task: impl FnOnce() + Send + 'static) {
        self.runtime.spawn_blocking(task);
    }

    pub fn set_endpoint(&self, endpoint: Option<Endpoint>) {
        self.connection.send_if_modified(|current| {
            if current.endpoint == endpoint {
                return false;
            }
            current.endpoint = endpoint;
            true
        });
    }

    pub fn set_unavailable(&self, unavailable: ServiceUnavailable) {
        self.connection.send_if_modified(|current| {
            if current.endpoint.is_none() && current.unavailable == unavailable {
                return false;
            }
            *current = ServiceConnection {
                endpoint: None,
                unavailable,
            };
            true
        });
    }

    pub fn endpoint(&self) -> Option<Endpoint> {
        self.connection.borrow().endpoint.clone()
    }

    #[cfg(any(windows, test))]
    pub(crate) fn unavailable(&self) -> ServiceUnavailable {
        self.connection.borrow().unavailable
    }

    pub(crate) fn endpoints(&self) -> watch::Receiver<ServiceConnection> {
        self.connection.subscribe()
    }
}
