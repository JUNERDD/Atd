use super::{Failure, worker::Gate};
use crate::capabilities::shell_modules::RendererCall;
use serde_json::json;
use std::sync::{Arc, Mutex, mpsc::SyncSender};

pub(super) type Reply = Arc<Mutex<Option<Completion>>>;
pub(super) type OverlayResult = Result<(), &'static str>;

pub(super) enum Completion {
    Renderer(RendererCall),
    Overlay {
        gate: Gate,
        sent: SyncSender<OverlayResult>,
    },
}

impl Completion {
    pub(super) fn register(self) -> Reply {
        Arc::new(Mutex::new(Some(self)))
    }

    fn authorized(&self) -> bool {
        match self {
            Self::Renderer(reply) => reply.is_active(),
            Self::Overlay { gate, .. } => gate(),
        }
    }
}

pub(super) fn active(reply: &Reply) -> bool {
    reply
        .lock()
        .ok()
        .and_then(|reply| reply.as_ref().map(Completion::authorized))
        .unwrap_or(false)
}

pub(super) fn complete(reply: &Reply, outcome: Result<(), Failure>) {
    let Some(reply) = reply.lock().ok().and_then(|mut reply| reply.take()) else {
        return;
    };
    let result = outcome.map_err(|failure| match failure {
        Failure::Protected => "secureInput",
        Failure::TargetChanged => "targetChanged",
        Failure::NoSelection => "noSelection",
        Failure::Interrupted => "interrupted",
        _ => "failed",
    });
    match reply {
        Completion::Renderer(reply) => reply.complete(Ok(match result {
            Ok(()) => json!({"ok":true}),
            Err(reason) => json!({"ok":false,"reason":reason}),
        })),
        Completion::Overlay { gate, sent } if gate() => {
            let _ = sent.send(result);
        }
        Completion::Overlay { .. } => {}
    }
}
