use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use windows::{
    Foundation::Metadata::ApiInformation,
    Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind},
    Security::Authorization::AppCapabilityAccess::{AppCapability, AppCapabilityAccessStatus},
    Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE,
    core::HSTRING,
};
use windows_future::AsyncStatus;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture::picker) enum Consent {
    Allowed,
    Ask,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces::capture::picker) enum Unavailable {
    Unsupported,
    MissingDeclaration,
    UserDenied,
    SystemDenied,
    Unverified,
    PromptNotConfirmed,
    Cancelled,
}

pub(super) fn exposure() -> Result<Consent, Unavailable> {
    check(&capability()?)
}

fn capability() -> Result<AppCapability, Unavailable> {
    if !ApiInformation::IsMethodPresent(
        &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureAccess"),
        &HSTRING::from("RequestAccessAsync"),
    )
    .map_err(|_| Unavailable::Unverified)?
        || !ApiInformation::IsEnumNamedValuePresent(
            &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureAccessKind"),
            &HSTRING::from("Programmatic"),
        )
        .map_err(|_| Unavailable::Unverified)?
    {
        return Err(Unavailable::Unsupported);
    }
    AppCapability::Create(&HSTRING::from("graphicsCaptureProgrammatic")).map_err(|error| {
        if error.code() == APPMODEL_ERROR_NO_PACKAGE.to_hresult() {
            Unavailable::MissingDeclaration
        } else {
            Unavailable::Unverified
        }
    })
}

pub(super) fn check(capability: &AppCapability) -> Result<Consent, Unavailable> {
    status(capability.CheckAccess().ok())
}

fn status(value: Option<AppCapabilityAccessStatus>) -> Result<Consent, Unavailable> {
    match value {
        Some(AppCapabilityAccessStatus::Allowed) => Ok(Consent::Allowed),
        Some(AppCapabilityAccessStatus::UserPromptRequired) => Ok(Consent::Ask),
        Some(AppCapabilityAccessStatus::NotDeclaredByApp) => Err(Unavailable::MissingDeclaration),
        Some(AppCapabilityAccessStatus::DeniedByUser) => Err(Unavailable::UserDenied),
        Some(AppCapabilityAccessStatus::DeniedBySystem) => Err(Unavailable::SystemDenied),
        _ => Err(Unavailable::Unverified),
    }
}

fn should_request(
    confirmed: Consent,
    checked: Result<Consent, Unavailable>,
) -> Result<bool, Unavailable> {
    match (confirmed, checked?) {
        (_, Consent::Allowed) => Ok(false),
        (Consent::Ask, Consent::Ask) => Ok(true),
        (Consent::Allowed, Consent::Ask) => Err(Unavailable::PromptNotConfirmed),
    }
}

pub(super) fn authorize(
    confirmed: Consent,
    live: &AtomicBool,
    current: &impl Fn() -> bool,
) -> Result<AppCapability, Unavailable> {
    let capability = capability()?;
    if !current() {
        return Err(Unavailable::Cancelled);
    }
    if should_request(confirmed, check(&capability))? {
        request_programmatic(live)?;
    }
    require_allowed(&capability)?;
    Ok(capability)
}

pub(super) fn require_allowed(capability: &AppCapability) -> Result<(), Unavailable> {
    match check(capability)? {
        Consent::Allowed => Ok(()),
        Consent::Ask => Err(Unavailable::PromptNotConfirmed),
    }
}

fn request_programmatic(live: &AtomicBool) -> Result<(), Unavailable> {
    if !live.load(Ordering::Acquire) {
        return Err(Unavailable::Cancelled);
    }
    let request =
        GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Programmatic)
            .map_err(|_| Unavailable::Unverified)?;
    let deadline = Instant::now() + Duration::from_secs(45);
    while live.load(Ordering::Acquire) && Instant::now() < deadline {
        match request.Status() {
            Ok(AsyncStatus::Started) => thread::sleep(Duration::from_millis(20)),
            Ok(AsyncStatus::Canceled) => return Err(Unavailable::Cancelled),
            Ok(AsyncStatus::Completed) => {
                return match status(request.GetResults().ok())? {
                    Consent::Allowed => Ok(()),
                    Consent::Ask => Err(Unavailable::Unverified),
                };
            }
            _ => return Err(Unavailable::Unverified),
        }
    }
    let _ = request.Cancel();
    if live.load(Ordering::Acquire) {
        Err(Unavailable::Unverified)
    } else {
        Err(Unavailable::Cancelled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_statuses_keep_missing_manifest_denials_and_unknown_distinct() {
        for (raw, expected) in [
            (
                Some(AppCapabilityAccessStatus::Allowed),
                Ok(Consent::Allowed),
            ),
            (
                Some(AppCapabilityAccessStatus::UserPromptRequired),
                Ok(Consent::Ask),
            ),
            (
                Some(AppCapabilityAccessStatus::NotDeclaredByApp),
                Err(Unavailable::MissingDeclaration),
            ),
            (
                Some(AppCapabilityAccessStatus::DeniedByUser),
                Err(Unavailable::UserDenied),
            ),
            (
                Some(AppCapabilityAccessStatus::DeniedBySystem),
                Err(Unavailable::SystemDenied),
            ),
            (
                Some(AppCapabilityAccessStatus(99)),
                Err(Unavailable::Unverified),
            ),
            (None, Err(Unavailable::Unverified)),
        ] {
            assert_eq!(status(raw), expected);
        }
    }

    #[test]
    fn only_an_explicitly_confirmed_prompt_with_fresh_permission_can_request() {
        assert_eq!(should_request(Consent::Ask, Ok(Consent::Ask)), Ok(true));
        assert_eq!(
            should_request(Consent::Ask, Ok(Consent::Allowed)),
            Ok(false)
        );
        assert_eq!(
            should_request(Consent::Allowed, Ok(Consent::Allowed)),
            Ok(false)
        );
        assert_eq!(
            should_request(Consent::Allowed, Ok(Consent::Ask)),
            Err(Unavailable::PromptNotConfirmed)
        );
        for denied in [
            Unavailable::Unsupported,
            Unavailable::MissingDeclaration,
            Unavailable::UserDenied,
            Unavailable::SystemDenied,
            Unavailable::Unverified,
        ] {
            for confirmed in [Consent::Ask, Consent::Allowed] {
                assert_eq!(should_request(confirmed, Err(denied)), Err(denied));
            }
        }
    }
}
