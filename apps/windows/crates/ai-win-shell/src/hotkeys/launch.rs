use super::{
    Hotkeys,
    gating::{self, LaunchContext, LaunchPlan},
    keyboard_handoff::foreground,
    release_wait::Ready,
    worker::Worker,
};
use ai_win_core::{
    bridge::generated::native::{PANEL_SHORTCUT_ID, RECORD_SHORTCUT_ID, SCREENSHOT_SHORTCUT_ID},
    capabilities::{
        arbiter::{DeviceResource, Lease},
        surfaces::{DocumentToken, RendererSurface::Panel},
    },
};
use serde_json::json;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    time::{Duration, Instant},
};

const SELECTION_LIMIT: Duration = Duration::from_millis(800);

pub(super) struct Pending {
    panel: DocumentToken,
    action: Ready,
    completion: Receiver<()>,
    cancelled: Arc<AtomicBool>,
    deadline: Instant,
    _input: Lease,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

impl Hotkeys {
    pub(super) fn fire(&self, worker: &Worker, action: Ready) {
        let Some(panel) = self
            .windows
            .document(Panel)
            .filter(|&token| self.panel.get() == Some(token))
        else {
            return;
        };
        let Ok(input) = self.devices.claim(&[DeviceResource::ForegroundInput]) else {
            return;
        };
        if !action.fresh() || !worker.current(&action) {
            return;
        }
        let panel_has_keyboard = self.panel_has_keyboard();
        let selection_wanted = self.selection_wanted.get();
        let desktop_authorized = action.desktop_authorized();
        let needs_target = gating::requires_target_authorization(&action.id)
            || (action.id == PANEL_SHORTCUT_ID && !panel_has_keyboard && selection_wanted);
        let target_authorized = desktop_authorized && needs_target && action.authorized();
        match gating::plan_fire(
            &action.id,
            LaunchContext {
                desktop_authorized,
                target_authorized,
                panel_has_keyboard,
                selection_wanted,
            },
        ) {
            LaunchPlan::Block => return,
            LaunchPlan::Dispatch => {}
            LaunchPlan::ClearSelectionAndDispatch => {
                super::super::selection::clear_summon(panel);
            }
            LaunchPlan::PrepareSelection => {
                super::super::selection::clear_summon(panel);
                let current = worker.watch(&action);
                let cancelled = Arc::new(AtomicBool::new(false));
                let watching = cancelled.clone();
                let deadline = Instant::now() + SELECTION_LIMIT;
                let valid = move || {
                    !watching.load(Ordering::Acquire) && Instant::now() < deadline && current()
                };
                if let Some(completion) = super::super::selection::prepare_summon(
                    panel,
                    action.hwnd(),
                    selection_wanted,
                    valid,
                ) {
                    self.pending.replace(Some(Pending {
                        panel,
                        action,
                        completion,
                        cancelled,
                        deadline,
                        _input: input,
                    }));
                    return;
                }
            }
        }
        self.dispatch(worker, panel, &action);
    }

    pub(super) fn finish_selection(&self, worker: &Worker) {
        let Some(pending) = self.pending.borrow_mut().take() else {
            return;
        };
        if self.windows.document(Panel) != Some(pending.panel)
            || self.panel.get() != Some(pending.panel)
            || !worker.current(&pending.action)
        {
            super::super::selection::clear_summon(pending.panel);
            return;
        }
        match pending.completion.try_recv() {
            Ok(()) => {}
            Err(TryRecvError::Empty) if Instant::now() < pending.deadline => {
                self.pending.replace(Some(pending));
                return;
            }
            Err(_) => super::super::selection::clear_summon(pending.panel),
        }
        self.dispatch(worker, pending.panel, &pending.action);
    }

    fn dispatch(&self, worker: &Worker, panel: DocumentToken, action: &Ready) {
        let desktop_authorized = action.desktop_authorized();
        let target_authorized = desktop_authorized
            && gating::requires_target_authorization(&action.id)
            && action.authorized();
        if !gating::can_dispatch(&action.id, desktop_authorized, target_authorized)
            || !worker.current(action)
        {
            return;
        }
        match action.id.as_str() {
            PANEL_SHORTCUT_ID => {
                if self.panel_has_keyboard() {
                    let _ = self.windows.hide(Panel);
                } else {
                    let _ = self.windows.show(Panel, true);
                }
            }
            SCREENSHOT_SHORTCUT_ID if self.screenshot => {
                let _ =
                    self.windows
                        .send(panel, "shortcut.screenshot", json!({"mode":"screenshot"}));
            }
            RECORD_SHORTCUT_ID if self.recording_available => {
                if action.accelerator().is_some_and(|binding| {
                    super::super::recording::request_shortcut_stop(panel, binding)
                }) {
                    return;
                }
                let _ = self
                    .windows
                    .send(panel, "shortcut.screenshot", json!({"mode":"record"}));
            }
            SCREENSHOT_SHORTCUT_ID | RECORD_SHORTCUT_ID => {}
            _ => {
                let mut payload = json!({"id": action.id});
                if let Some(target) = super::super::selection::write_target(panel) {
                    payload["target"] = target;
                }
                let _ = self.windows.send(panel, "shortcut.command", payload);
            }
        }
    }

    fn panel_has_keyboard(&self) -> bool {
        self.windows
            .owner(Panel)
            .is_ok_and(|owner| owner.visible && foreground() == owner.hwnd.0 as usize)
    }
}
