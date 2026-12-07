use super::{ComputerHandles, Worker, desktop, native::Target};
use ai_win_driver_kit::{
    DriverCaptureResult,
    computer::{
        admission::Envelope,
        read_capture::{Current, ReadScope},
        screen_context::{
            ContextRuntime, NativeWindowTarget, collect_screen_context,
            window_frame as kit_window_frame,
        },
        validation::{Reply, error, now_rfc3339},
    },
};
use serde_json::Value;
use std::time::Instant;

pub(super) use ai_win_driver_kit::computer::screen_context::BrowserSource;

impl NativeWindowTarget for Target {
    fn task_id(&self) -> &str {
        &self.task
    }

    fn run_id(&self) -> &str {
        &self.run
    }

    fn label(&self) -> &Value {
        &self.binding["label"]
    }

    fn observed(&self) -> bool {
        self.observed
    }

    fn expires(&self) -> Instant {
        self.expires
    }

    fn live(&self) -> bool {
        Target::live(self)
    }

    fn capture(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverCaptureResult, Value> {
        Target::capture(self, stop)
    }
}

struct ShellContextRuntime<'a> {
    handles: &'a ComputerHandles,
    env: Option<&'a Envelope>,
}

impl ContextRuntime for ShellContextRuntime<'_> {
    fn now(&self) -> String {
        now_rfc3339()
    }

    fn desktop_interactive(&self) -> bool {
        desktop::interactive()
    }

    fn preview_jpeg(&self, base64: &str) -> Option<(u32, u32, String)> {
        super::super::imaging::preview_jpeg(base64).ok()
    }

    fn chrome_context_observation(
        &self,
        op: &Value,
        _task_id: &str,
        _run_id: &str,
        stop: &dyn Fn() -> bool,
        scope: &ReadScope,
    ) -> Result<(Value, Current), Value> {
        let env = self.env.ok_or_else(|| {
            error(
                "targetUnavailable",
                "The selected Chrome context envelope is unavailable.",
            )
        })?;
        self.handles.chrome.context_observation(
            op,
            env,
            stop,
            scope,
            self.handles.selected_worker(),
        )
    }
}

pub(super) fn window_frame(
    target: &mut Target,
    id: &str,
    scope: &ReadScope,
    handles: &ComputerHandles,
    stop: &dyn Fn() -> bool,
) -> Value {
    let runtime = ShellContextRuntime { handles, env: None };
    kit_window_frame(target, id, scope, &runtime, stop)
}

impl Worker {
    pub(super) fn context(
        &mut self,
        op: &Value,
        env: &Envelope,
        stop: &dyn Fn() -> bool,
        scopes: &mut super::visual_delivery::Sources,
    ) -> Reply {
        let runtime = ShellContextRuntime {
            handles: &self.handles,
            env: Some(env),
        };
        collect_screen_context(
            &mut self.sharing,
            &mut self.targets,
            &self.browsers,
            &runtime,
            op,
            &env.task_id,
            &env.run_id,
            stop,
            scopes,
        )
    }
}
