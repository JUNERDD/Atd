#[cfg(any(windows, test))]
mod api_relay;
#[cfg(any(windows, test))]
mod assets;
mod control_frames;
pub use control_frames::busy_response;
pub mod control_inbox;
pub mod control_stream;
mod endpoint;
#[cfg(any(windows, test))]
mod frame_permits;
#[cfg(any(windows, test))]
mod navigation_health;
pub mod renderer_calls;
#[cfg(any(windows, test))]
mod request_gate;
#[cfg(any(windows, test))]
mod response;
pub mod service_operations;
mod service_socket;
mod user_app_page;
#[cfg(any(windows, test))]
mod view_scheme;
#[cfg(any(windows, test))]
mod virtual_socket;

pub use ai_win_core::relay::dev_rules::LoopbackOrigin;
#[cfg(windows)]
pub use assets::RendererSource;
pub use endpoint::{Endpoint, RelayState, ServiceUnavailable};
#[cfg(windows)]
pub use request_gate::UserAppContent;
pub use user_app_page::user_app_theme_payload;

#[cfg(test)]
mod pipeline_tests;

#[cfg(windows)]
pub mod environment;
#[cfg(windows)]
mod webview;
#[cfg(windows)]
pub use webview::{
    RendererCallbacks, RendererSession, Responder, UserAppCallbacks, UserAppSession,
};
