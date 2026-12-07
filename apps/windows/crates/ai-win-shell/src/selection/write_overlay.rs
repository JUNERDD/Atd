use super::{
    PROVIDER,
    worker::Gate,
    write_reply::{Completion, OverlayResult, complete},
    write_target::Mode,
    writeback::WriteRequest,
};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
use std::sync::{
    Arc,
    mpsc::{Receiver, sync_channel},
};

pub(in crate::capabilities::surfaces) fn write_availability(
    panel: DocumentToken,
    target: &str,
) -> Option<(String, bool)> {
    let provider = PROVIDER.with_borrow(|provider| provider.upgrade())?;
    let offer = provider.current_offer(panel, Some(target))?;
    Some((offer.app, offer.replaces))
}

pub(in crate::capabilities::surfaces) fn write_from_overlay(
    panel: DocumentToken,
    target: &str,
    replace: bool,
    text: String,
    still_live: impl Fn() -> bool + Send + Sync + 'static,
) -> Option<Receiver<OverlayResult>> {
    let provider = PROVIDER.with_borrow(|provider| provider.upgrade())?;
    let offer = provider.current_offer(panel, Some(target))?;
    let mode = match (replace, offer.replaces) {
        (true, true) => Mode::Selection,
        (true, false) => return None,
        (false, true) => Mode::After,
        (false, false) => Mode::Cursor,
    };
    let gate: Gate = Arc::new(still_live);
    if !gate() {
        return None;
    }
    let owner = provider.windows.owner(Panel).ok()?.hwnd;
    let (sent, receive) = sync_channel(1);
    let reply = Completion::Overlay { gate, sent }.register();
    let request = WriteRequest {
        panel,
        owner,
        mode,
        text: &text,
        typing: provider.permission.typing_default(panel),
        exact_offer: Some(target),
    };
    if let Err(error) = provider.prepare_write(request, reply.clone()) {
        complete(&reply, Err(error));
    }
    Some(receive)
}
