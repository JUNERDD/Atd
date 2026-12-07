use super::*;
use serde::Deserialize;
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::{CloseHandle, FILETIME},
    System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Input {
    pub submit_index: usize,
    pub placeholder: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Click {
    generation: u64,
    index: usize,
    text: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FocusIntent {
    generation: u64,
    focus: bool,
}

#[derive(Default)]
pub(super) struct Focus {
    click: Cell<Option<Instant>>,
    previous: Cell<Option<(HWND, u32, u32, u64)>>,
}

impl Focus {
    pub(super) fn pressed(&self) {
        self.click.set(Some(Instant::now()));
    }

    fn recent(&self) -> bool {
        self.click
            .take()
            .is_some_and(|t| t.elapsed() < Duration::from_secs(1))
    }
    fn begin(&self, overlay: &Overlay) {
        if !self.recent() || self.previous.get().is_some() {
            return;
        }
        // SAFETY: The foreign HWND is only observed and saved for a conditional restore.
        // The only window whose styles or focus we change here is the visible overlay.
        unsafe {
            let previous = GetForegroundWindow();
            if previous.is_invalid() || previous == overlay.hwnd {
                return;
            }
            let mut pid = 0;
            let thread = GetWindowThreadProcessId(previous, Some(&mut pid));
            if thread == 0 || pid == 0 {
                return;
            }
            let Some(created) = process_stamp(pid) else {
                return;
            };
            let style = GetWindowLongPtrW(overlay.hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(
                overlay.hwnd,
                GWL_EXSTYLE,
                style & !(WS_EX_NOACTIVATE.0 as isize),
            );
            self.previous.set(Some((previous, pid, thread, created)));
            if SetForegroundWindow(overlay.hwnd).as_bool() {
                if let Some(c) = overlay.composition.borrow().as_ref() {
                    c.focus();
                }
            } else {
                self.restore(overlay.hwnd);
            }
        }
    }

    pub(super) fn restore(&self, overlay: HWND) {
        let Some((previous, pid, thread, created)) = self.previous.take() else {
            return;
        };
        // SAFETY: Restore only our own style, and hand focus back only when our overlay
        // still has it and the previous HWND belongs to the original process and UI thread.
        unsafe {
            let style = GetWindowLongPtrW(overlay, GWL_EXSTYLE);
            SetWindowLongPtrW(overlay, GWL_EXSTYLE, style | WS_EX_NOACTIVATE.0 as isize);
            let mut current = 0;
            if GetForegroundWindow() == overlay
                && GetWindowThreadProcessId(previous, Some(&mut current)) == thread
                && current == pid
                && process_stamp(pid) == Some(created)
            {
                let _ = SetForegroundWindow(previous);
            }
        }
    }
}

fn process_stamp(pid: u32) -> Option<u64> {
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: Query the identified process and release the query-only handle on every path.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user);
        let _ = CloseHandle(process);
        result.ok()?;
    }
    Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

pub(super) struct ActionCancellation {
    generation: u64,
    indices: [usize; 2],
    cancel: Box<dyn FnOnce()>,
}

impl Overlay {
    pub(crate) fn cancel_on_action(&self, indices: [usize; 2], cancel: impl FnOnce() + 'static) {
        self.cancel_action.replace(Some(ActionCancellation {
            generation: self.generation.get(),
            indices,
            cancel: Box::new(cancel),
        }));
    }

    pub(crate) fn clear_action_cancellation(&self) {
        self.cancel_action.take();
    }
    pub(super) fn message(&self, raw: &str) {
        if !self.loaded.get()
            && serde_json::from_str::<Value>(raw).ok() == Some(json!({"ready":true}))
        {
            self.loaded.set(true);
            if self.publish().is_err() {
                self.failed.set(true);
                self.hide();
            }
            return;
        }
        if let Ok(value) = serde_json::from_str::<Value>(raw)
            && value.as_object().is_some_and(|v| v.len() == 1)
            && value["painted"].as_u64() == Some(self.generation.get())
            && self.visible.get()
        {
            self.painted.set(Some(self.generation.get()));
            if let Ok(app) = self.windows.app() {
                (app.wake)();
            }
            return;
        }
        if self.visible.get()
            && self.media.borrow().is_some()
            && serde_json::from_str::<Value>(raw).ok()
                == Some(json!({"mediaFailed":self.generation.get()}))
        {
            self.failed.set(true);
            self.hide();
            return;
        }
        if !self.ready() {
            return;
        }
        let payload = self.payload.borrow();
        let Some(card) = payload.as_ref() else {
            return;
        };
        if let Ok(intent) = serde_json::from_str::<Value>(raw)
            && intent == json!({"kind":"edgeDrag","generation":self.generation.get()})
            && card["identity"] == "mini-panel"
            && card["edgeSide"].is_string()
            && self.focus.recent()
        {
            drop(payload);
            self.begin_edge_drag();
            return;
        }
        if let Ok(intent) = serde_json::from_str::<FocusIntent>(raw) {
            if intent.generation == self.generation.get() && !card["input"].is_null() {
                if intent.focus {
                    self.focus.begin(self);
                } else {
                    self.focus.restore(self.hwnd);
                }
            }
            return;
        }
        let Ok(click) = serde_json::from_str::<Click>(raw) else {
            return;
        };
        let submission = card["input"]["submitIndex"].as_u64() == Some(click.index as u64)
            || card["draftActions"].as_array().is_some_and(|indices| {
                indices
                    .iter()
                    .any(|i| i.as_u64() == Some(click.index as u64))
            });
        if click.generation != self.generation.get()
            || self.action.borrow().is_some()
            || card["buttons"].get(click.index).is_none()
            || submission != click.text.is_some()
            || click
                .text
                .as_ref()
                .is_some_and(|t| t.encode_utf16().count() > 4096)
        {
            return;
        }
        let cancels = self.cancel_action.borrow().as_ref().is_some_and(|entry| {
            entry.generation == click.generation && entry.indices.contains(&click.index)
        });
        if cancels && let Some(entry) = self.cancel_action.take() {
            (entry.cancel)();
        }
        self.action.replace(Some((click.index, click.text)));
        self.focus.restore(self.hwnd);
        if let Ok(app) = self.windows.app() {
            (app.wake)();
        }
    }
}
