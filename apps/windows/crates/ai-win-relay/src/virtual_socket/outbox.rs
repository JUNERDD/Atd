use std::time::Instant;

use ai_win_core::bridge::{
    backlog::FrameBacklog,
    outbox::{Action, BridgeOutbox},
};
use serde_json::Value;

use super::{STREAM_BEHIND_CODE, STREAM_BEHIND_REASON, VirtualSocketPipe};

const TERMINAL_QUEUE_OVERFLOW: &str = "The renderer socket queue cannot deliver a terminal frame.";

impl VirtualSocketPipe {
    pub(crate) fn post_outbox_reply(
        &mut self,
        outbox: &mut BridgeOutbox,
        frame: Value,
    ) -> Result<Action, &'static str> {
        match outbox.post_frame(frame) {
            Ok(action) => Ok(action),
            Err(terminal) => {
                self.close_slow_sockets(outbox)?;
                let _ = outbox
                    .post_terminal_frame(terminal)
                    .map_err(|_| TERMINAL_QUEUE_OVERFLOW)?;
                // The synchronous bridge callback cannot flush itself.
                Ok(Action::Flush)
            }
        }
    }

    pub(crate) fn pump_outbox(
        &mut self,
        outbox: &mut BridgeOutbox,
        backlog: &mut FrameBacklog,
        now: Instant,
    ) -> Result<(), &'static str> {
        if !self.forward(|frame| outbox.post_frame(frame).is_ok())
            || backlog.exceeded(outbox.outstanding_frame_bytes(), now)
        {
            *backlog = FrameBacklog::default();
            self.close_slow_sockets(outbox)?;
        }
        Ok(())
    }

    fn close_slow_sockets(&mut self, outbox: &mut BridgeOutbox) -> Result<(), &'static str> {
        outbox.drop_pending_socket_data();
        for close in self.close_all(STREAM_BEHIND_CODE, STREAM_BEHIND_REASON) {
            let _ = outbox
                .post_terminal_frame(close)
                .map_err(|_| TERMINAL_QUEUE_OVERFLOW)?;
        }
        Ok(())
    }
}
