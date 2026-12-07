use super::super::monitor::{Live, pointer::Mark};
use ai_win_driver_kit::{
    DriverRect,
    computer::{admission::Envelope, validation::now_rfc3339 as now},
};
use ai_win_relay::control_inbox::ComputerRequest;
use serde_json::{Value, json};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use windows::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromWindow},
};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
pub(super) struct Progress<'a> {
    pub request: &'a ComputerRequest,
    pub board: &'a Live,
    pub wake: &'a dyn Fn(),
    pub env: &'a Envelope,
    pub action: &'a Value,
    pub generation: u64,
}
impl Progress<'_> {
    pub fn update(&self, phase: &str, hwnd: usize, step: &Value, rect: Option<DriverRect>) {
        let mut geom = json!({"kind":"unavailable"});
        if let Some(r) = rect {
            // SAFETY: this HWND belongs to the same selected window as the UIA observation.
            let display = unsafe { MonitorFromWindow(HWND(hwnd as *mut _), MONITOR_DEFAULTTONULL) };
            if !display.is_invalid() {
                geom = json!({"kind":"screen","displayId":display.0 as usize,"rect":r});
            }
        }
        let label = step["kind"].as_str();
        let expires = (OffsetDateTime::now_utc() + time::Duration::seconds(1))
            .format(&Rfc3339)
            .unwrap_or_else(|_| now());
        let mut event = json!({"taskId":self.env.task_id,"runId":self.env.run_id,"operationId":self.env.operation_id,
            "actionId":self.action["actionId"],"hostGeneration":self.generation,"seq":SEQUENCE.fetch_add(1,Ordering::Relaxed),
            "phase":phase,"validUntil":expires,"geometry":geom});
        if let Some(label) = label {
            event["label"] = json!(label);
        }
        self.request.progress(event);
        if let Ok(mut b) = self.board.lock()
            && b.visible
            && b.task == self.env.task_id
        {
            b.mark = rect.zip(label).map(|(rect, label)| Mark {
                rect,
                label: label.to_owned(),
                direction: step["direction"].as_str().map(str::to_owned),
                until: Instant::now() + Duration::from_millis(900),
            });
        }
        (self.wake)();
    }
}
