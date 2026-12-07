use super::{
    Failure, SERVICE_TEXT_LIMIT, State, selection_text,
    target::{Target, foreground},
    worker::{self, Action, Answer, Gate},
};
use crate::capabilities::shell_modules::Invocation;
use ai_win_core::{
    capabilities::{
        arbiter::DeviceResource, registry::needs_visible_panel, surfaces::RendererSurface::Panel,
    },
    localization::Locale,
};
use serde_json::Value;
use std::{sync::Arc, time::Instant};
use windows::{
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
        },
    },
    core::HSTRING,
};

impl State {
    pub(super) fn live_read(
        &self,
        owner: HWND,
        consumer: &Value,
        invocation: &Invocation,
    ) -> Result<String, Failure> {
        let consent = Consent::for_caller(consumer).ok_or(Failure::Declined)?;
        let panel = self
            .windows
            .owner(Panel)
            .map_err(|_| Failure::Unavailable)?;
        if owner != panel.hwnd
            || !invocation.is_active()
            || (!panel.visible && needs_visible_panel(consumer, "selection.read"))
        {
            return Err(Failure::Declined);
        }
        let _lease = self
            .devices
            .claim(&[DeviceResource::ForegroundInput])
            .map_err(|_| Failure::Busy)?;
        let document = self.windows.document(Panel);
        let control = invocation.clone();
        let gate: Gate = Arc::new(move || control.is_active());
        let target = Target::capture(foreground())?;
        let (target, reservation, budget) = match consent {
            Consent::Task => (target, None, worker::TIMEOUT),
            Consent::Prompt(who) => {
                let started = Instant::now();
                let answer = self
                    .worker
                    .submit(target, Action::Probe, gate.clone())?
                    .wait()?;
                let elapsed = started.elapsed();
                let Answer::Reserved(reservation) = answer else {
                    return Err(Failure::Unavailable);
                };
                let _dialog_lease = self
                    .devices
                    .claim(&[DeviceResource::Dialog])
                    .map_err(|_| Failure::Busy)?;
                // The control host owns the only cancellation Watch throughout this invocation.
                // Keep its same owner as the message-box parent, including when the panel is hidden.
                let app = target.identity.app_name().ok_or(Failure::Unavailable)?;
                if !approved(|| gate(), || self.confirm(owner, who, &app))
                    || self.windows.document(Panel) != document
                    || self
                        .windows
                        .owner(Panel)
                        .map_or(true, |panel| panel.hwnd != owner)
                {
                    return Err(Failure::Declined);
                }
                let target = target.identity.restore(owner)?;
                (
                    target,
                    Some(reservation),
                    worker::TIMEOUT.saturating_sub(elapsed),
                )
            }
        };
        // The current host operation returns synchronously. The dedicated MTA is bounded;
        // dispatching application messages from this wait could re-enter the host.
        let text = self
            .worker
            .submit_until(
                target,
                Action::Read {
                    reservation,
                    limit: SERVICE_TEXT_LIMIT,
                },
                gate,
                budget,
            )?
            .wait()
            .and_then(selection_text)?;
        let panel = self
            .windows
            .owner(Panel)
            .map_err(|_| Failure::Unavailable)?;
        if !invocation.is_active()
            || panel.hwnd != owner
            || self.windows.document(Panel) != document
            || (!panel.visible && needs_visible_panel(consumer, "selection.read"))
        {
            return Err(Failure::Interrupted);
        }
        Ok(text)
    }

    fn confirm(&self, owner: HWND, requester: &str, source: &str) -> bool {
        let (title, body) = if self.windows.locale() == Locale::SimplifiedChinese {
            (
                "读取选中的文本？",
                format!("{requester} 请求读取 {source} 中选中的文本。"),
            )
        } else {
            (
                "Read the selected text?",
                format!("{requester} wants to read the text selected in {source}."),
            )
        };
        // SAFETY: This is the existing control Watch's shell-owned HWND and the local strings
        // live for the entire modal call. Foreground the consent dialog itself, not its panel.
        unsafe {
            MessageBoxW(
                Some(owner),
                &HSTRING::from(body),
                &HSTRING::from(title),
                MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND,
            ) == IDYES
        }
    }
}

fn approved(active: impl Fn() -> bool, prompt: impl FnOnce() -> bool) -> bool {
    active() && prompt() && active()
}

#[derive(Debug, PartialEq, Eq)]
enum Consent<'a> {
    Task,
    Prompt(&'a str),
}

impl<'a> Consent<'a> {
    fn for_caller(consumer: &'a Value) -> Option<Self> {
        let id =
            |field: &str| {
                consumer[field].as_str().filter(|text| {
                    !text.is_empty() && text.len() <= 128 && text.chars().all(|unit| {
                        !unit.is_control()
                            && !matches!(unit, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
                })
            };
        match consumer["kind"].as_str()? {
            // The authenticated task broker requires per-invocation sensitive-read consent.
            "task" if id("taskId").is_some() && id("runId").is_some() => Some(Self::Task),
            "renderer" => Some(Self::Prompt("Atd")),
            "plugin-surface" if id("surfaceId").is_some() => id("pluginId").map(Self::Prompt),
            "plugin-runtime" => id("pluginId").map(Self::Prompt),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Consent, approved, needs_visible_panel};
    use serde_json::json;
    use std::cell::Cell;

    #[test]
    fn only_authenticated_task_shape_can_reuse_broker_consent() {
        assert_eq!(
            Consent::for_caller(&json!({"kind":"task","taskId":"task","runId":"run"})),
            Some(Consent::Task)
        );
        assert!(Consent::for_caller(&json!({"kind":"task","taskId":"task"})).is_none());
        assert!(Consent::for_caller(&json!({"kind":"unknown"})).is_none());
        assert_eq!(
            Consent::for_caller(&json!({"kind":"renderer"})),
            Some(Consent::Prompt("Atd"))
        );
        assert_eq!(
            Consent::for_caller(&json!({"kind":"plugin-runtime","pluginId":"example"})),
            Some(Consent::Prompt("example"))
        );
        assert_eq!(
            Consent::for_caller(
                &json!({"kind":"plugin-surface","pluginId":"example","surfaceId":"here"})
            ),
            Some(Consent::Prompt("example"))
        );
        assert!(
            Consent::for_caller(&json!({"kind":"plugin-runtime","pluginId":"mask\u{202e}name"}))
                .is_none()
        );
        assert!(
            Consent::for_caller(&json!({"kind":"plugin-surface","pluginId":"example"})).is_none()
        );
    }
    #[test]
    fn only_task_selection_requires_visible_panel_and_cancellation_wins_over_native_yes() {
        assert!(needs_visible_panel(
            &json!({"kind":"task"}),
            "selection.read"
        ));
        for kind in ["renderer", "plugin-runtime", "plugin-surface"] {
            assert!(!needs_visible_panel(
                &json!({"kind":kind}),
                "selection.read"
            ));
        }
        let active = Cell::new(true);
        assert!(approved(|| active.get(), || true));
        assert!(!approved(|| active.get(), || false));
        assert!(!approved(
            || active.get(),
            || {
                active.set(false);
                true
            }
        ));
        assert!(!approved(
            || active.get(),
            || panic!("revoked invocation opened a dialog")
        ));
    }
}
