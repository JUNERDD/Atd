use super::{authorization::Shell, lifecycle::Grant};
use crate::{
    guard::{Operation, RequestCancel, Revocation, Stop},
    uia::{Apartment, Uia},
};
use ai_win_driver_kit::{DriverRefusalCode as Code, *};
use std::time::{Duration, Instant};
use windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow;

type Result<T> = std::result::Result<T, DriverFailure>;

pub(super) struct Engine {
    uia: Option<Uia>,
    _apartment: Option<Apartment>,
    shell: Option<Shell>,
    grant: Option<Grant>,
    grant_failure: Option<DriverFailure>,
    hello: DriverHello,
    cancellation: Revocation,
}

impl Engine {
    pub(super) fn new(generation: u64, cancellation: Revocation, shell: Option<Shell>) -> Self {
        let authorized = shell.is_some();
        let desktop = authorized && crate::screen_state::check().is_ok();
        let apartment = desktop.then(Apartment::initialize).flatten();
        let uia = apartment.as_ref().and_then(|_| Uia::new());
        // SAFETY: GetDesktopWindow only queries the window server. The returned HWND is never
        // treated as an authorized target.
        let window_queries = uia.as_ref().is_some_and(|uia| uia.desktop.is_some())
            && !unsafe { GetDesktopWindow() }.is_invalid();
        let grant = shell
            .as_ref()
            .map(|shell| Grant::from_shell(shell, &cancellation))
            .transpose();
        let (grant, grant_failure) = match grant {
            Ok(grant) => (grant.flatten(), None),
            Err(error) => (None, Some(error)),
        };
        let capabilities = [
            (
                "accessibility",
                uia.is_some(),
                "UI Automation is unavailable",
            ),
            (
                "windowServerQueries",
                window_queries,
                "Windows window server is unavailable",
            ),
            (
                "windowEvents",
                false,
                "Windows does not provide background target-only input",
            ),
            (
                "keyScope",
                false,
                "Windows does not provide a target-local key scope",
            ),
            (
                "occlusionKeepAlive",
                false,
                "Keeping target windows active is unavailable",
            ),
            (
                "offSpaceCapture",
                false,
                "Capture requires the selected active desktop window",
            ),
        ]
        .into_iter()
        .map(|(name, available, detail)| DriverCapability {
            name: name.into(),
            available,
            detail: (!available).then(|| {
                if authorized {
                    detail
                } else {
                    "The Atd shell connection could not be verified"
                }
                .into()
            }),
        })
        .collect();
        Self {
            uia,
            _apartment: apartment,
            grant,
            grant_failure,
            shell,
            hello: DriverHello {
                protocol_version: PROTOCOL_VERSION,
                generation,
                attributed_bundle_id: None,
                capabilities,
            },
            cancellation,
        }
    }

    pub(super) fn hello(&self) -> DriverHello {
        self.hello.clone()
    }

    pub(super) fn handle(
        &mut self,
        request: DriverRequest,
        received: Instant,
        request_cancel: &RequestCancel,
    ) -> Result<DriverResult> {
        let shell = self.shell.as_ref().ok_or_else(Shell::refusal)?;
        shell.check()?;
        let target = request
            .target()
            .ok_or_else(|| DriverFailure::new(Code::BadRequest, "Expected a target request"))?;
        if let DriverRequest::Release(_) = request {
            if self.grant.as_ref().map(Grant::wire) != Some(target) {
                return Err(DriverFailure::new(
                    Code::TargetGone,
                    "The requested grant does not exist",
                ));
            }
            self.grant = None;
            if let Some(uia) = &mut self.uia {
                uia.snapshot.clear();
            }
            return Ok(DriverResult::Release(DriverAck { ok: true }));
        }

        let grant = self.grant.as_ref().ok_or_else(|| {
            self.grant_failure.clone().unwrap_or_else(|| {
                DriverFailure::new(
                    Code::CapabilityUnavailable,
                    "There is no authorized target grant",
                )
            })
        })?;
        let uia = self.uia.as_mut().ok_or_else(|| {
            DriverFailure::new(
                Code::CapabilityUnavailable,
                "Windows UI Automation is unavailable",
            )
        })?;
        let foreground = grant.foreground;
        let duration = match &request {
            DriverRequest::Perform(r)
                if !r.deadline_milliseconds.is_finite() || r.deadline_milliseconds <= 0.0 =>
            {
                return Err(DriverFailure::new(
                    Code::BadRequest,
                    "The perform deadline must be positive and finite",
                ));
            }
            DriverRequest::Perform(r) => {
                Duration::from_secs_f64(r.deadline_milliseconds.min(5_000.0) / 1000.0)
            }
            _ => Duration::from_secs(6),
        };
        let deadline = grant.expires.monotonic.min(received + duration);
        let target = grant.checked_target(target, &self.cancellation)?;
        let desktop = uia.desktop.clone();
        let operation = Operation {
            target,
            shell,
            cancellation: &self.cancellation,
            request_cancel,
            desktop: desktop.as_ref(),
            expires: grant.expires,
            deadline,
        };
        operation.check()?;

        match request {
            DriverRequest::Probe(_) => {
                let placement = uia.placement(target.hwnd);
                let mut routes = vec![
                    DriverRoute::AxAction,
                    DriverRoute::AxText,
                    DriverRoute::AxScroll,
                ];
                if foreground && placement.on_active_space && placement.space_known == Some(true) {
                    routes.extend([DriverRoute::Pointer, DriverRoute::Keys, DriverRoute::Text]);
                }
                operation.check()?;
                Ok(DriverResult::Probe(DriverProbeResult {
                    toolkit: DriverToolkit::Unknown,
                    placement,
                    web_accessibility: false,
                    routes,
                }))
            }
            DriverRequest::Prepare(request) => Ok(DriverResult::Prepare(DriverPrepareResult {
                web_accessibility: request
                    .enable_web_accessibility
                    .then_some(DriverWebAccessibilityOutcome::Refused),
                occlusion_keep_alive: request
                    .occlusion_keep_alive
                    .then_some(DriverKeepAliveOutcome::Unavailable),
            })),
            DriverRequest::Snapshot(request) => Ok(DriverResult::Snapshot(uia.snapshot(
                &operation,
                self.hello.generation,
                request.max_elements.unwrap_or(600),
                request.max_depth.unwrap_or(24),
            )?)),
            DriverRequest::Perform(request) => {
                perform(uia, &operation, request, foreground, received)
            }
            DriverRequest::Capture(request) => Ok(DriverResult::Capture(crate::capture::window(
                uia,
                &operation,
                request.max_long_edge,
            )?)),
            _ => Err(DriverFailure::new(
                Code::BadRequest,
                "Unexpected target operation",
            )),
        }
    }
}

fn perform(
    uia: &Uia,
    operation: &Operation<'_>,
    request: DriverPerformRequest,
    foreground: bool,
    started: Instant,
) -> Result<DriverResult> {
    let route = match request.primitive {
        DriverPrimitive::AxAction { .. } | DriverPrimitive::AxFocus { .. } => DriverRoute::AxAction,
        DriverPrimitive::AxSetValue { .. } | DriverPrimitive::AxInsertText { .. } => {
            DriverRoute::AxText
        }
        DriverPrimitive::AxMenu { .. } => DriverRoute::AxMenu,
        DriverPrimitive::AxScroll { .. } => DriverRoute::AxScroll,
        DriverPrimitive::Pointer { .. } => DriverRoute::Pointer,
        DriverPrimitive::Scroll { .. } => DriverRoute::Scroll,
        DriverPrimitive::Keys { .. } => DriverRoute::Keys,
        DriverPrimitive::Text { .. } => DriverRoute::Text,
        DriverPrimitive::Drag { .. } => DriverRoute::Drag,
    };
    if !request.route_allow.contains(&route) {
        return Err(DriverFailure::new(
            Code::NoRoute,
            "The requested action route is unauthorized",
        ));
    }

    let (dispatched, frontmost, key_scope, background_disturbed) = match route {
        DriverRoute::AxAction
        | DriverRoute::AxText
        | DriverRoute::AxMenu
        | DriverRoute::AxScroll => {
            let before = crate::input::foreground();
            let result = uia.perform(operation, &request.primitive);
            let after = crate::input::foreground();
            let changed = before.0 != after.0;
            if changed && result.is_err() {
                operation.cancellation.stop(Stop::ForegroundChanged);
            }
            let dispatched = result?;
            let foreground =
                crate::input::report_foreground(before, after, operation.target.hwnd, false);
            if changed && before.1 == after.1 && !foreground.target_raised {
                operation.cancellation.stop(Stop::ForegroundChanged);
                return Err(DriverFailure::new(
                    Code::Cancelled,
                    "The foreground window changed during background UI Automation",
                )
                .dispatched(dispatched));
            }
            (dispatched, Some(foreground), None, changed)
        }
        _ if !foreground => {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "Additional attended foreground consent is required",
            ));
        }
        _ if request.user_typed_within_guard => {
            return Err(DriverFailure::new(
                Code::UserTyping,
                "The user is currently interacting with the device",
            ));
        }
        DriverRoute::Scroll => {
            return Err(DriverFailure::new(
                Code::NoRoute,
                "Foreground wheel input is unavailable",
            ));
        }
        DriverRoute::Drag => {
            return Err(DriverFailure::new(
                Code::DragAndDrop,
                "Windows drag may hand input to a different window",
            ));
        }
        _ => {
            let (dispatched, frontmost, restoration) =
                crate::input::perform(uia, operation, &request.primitive)?;
            (dispatched, Some(frontmost), restoration, false)
        }
    };
    if !matches!(
        route,
        DriverRoute::Pointer | DriverRoute::Text | DriverRoute::Keys
    ) {
        operation
            .check()
            .map_err(|error| error.dispatched(dispatched))?;
    }
    if background_disturbed {
        operation.cancellation.stop(Stop::ForegroundChanged);
    }
    Ok(DriverResult::Perform(DriverPerformResult {
        receipt: DriverReceipt {
            route,
            dispatched,
            key_scope,
            frontmost,
            elapsed_milliseconds: Some(started.elapsed().as_secs_f64() * 1000.0),
        },
    }))
}
