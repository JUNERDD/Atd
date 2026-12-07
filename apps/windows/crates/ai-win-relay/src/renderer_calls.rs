//! One-shot provider completions. Only the shell thread owns the corresponding WebView replies.

use serde_json::Value;
use std::{
    fmt,
    sync::{Arc, Weak},
};
use tokio::sync::oneshot::{self, Receiver, Sender, error::TryRecvError};

const MAX_PENDING: usize = 64;
type CallResult = Result<Value, String>;
type Wake = Arc<dyn Fn() + Send + Sync>;

#[cfg(any(windows, test))]
#[derive(Debug)]
pub(crate) struct ReplyDocument(Option<Arc<()>>);

#[cfg(any(windows, test))]
impl Default for ReplyDocument {
    fn default() -> Self {
        Self(Some(Arc::new(())))
    }
}

#[cfg(any(windows, test))]
impl ReplyDocument {
    pub(crate) fn lifetime(&self) -> Weak<()> {
        self.0.as_ref().map(Arc::downgrade).unwrap_or_default()
    }

    pub(crate) fn is_open(&self) -> bool {
        self.0.is_some()
    }

    pub(crate) fn unload(&mut self) {
        if let Some(document) = &mut self.0 {
            *document = Arc::new(());
        }
    }

    pub(crate) fn close(&mut self) -> bool {
        self.0.take().is_some()
    }
}

/// A worker can observe document expiry without keeping a window or COM interface alive.
pub struct RendererCall {
    document: Weak<()>,
    sender: Option<Sender<CallResult>>,
    wake: Wake,
}

impl fmt::Debug for RendererCall {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RendererCall")
            .field("active", &self.is_active())
            .finish()
    }
}

impl RendererCall {
    pub fn is_active(&self) -> bool {
        self.document.strong_count() > 0
            && self
                .sender
                .as_ref()
                .is_some_and(|sender| !sender.is_closed())
    }

    pub fn complete(mut self, result: Result<Value, String>) {
        self.send(result);
    }

    fn send(&mut self, result: CallResult) {
        if let Some(sender) = self.sender.take()
            && self.document.strong_count() > 0
            && sender.send(result).is_ok()
        {
            (self.wake)();
        }
    }
}

impl Drop for RendererCall {
    fn drop(&mut self) {
        if self.is_active() {
            self.send(Err("The native operation ended without a response.".into()));
        }
    }
}

#[derive(Debug)]
struct Pending<R> {
    document: Weak<()>,
    receiver: Receiver<CallResult>,
    reply: R,
}

/// Contains the original STA responders. Each worker has exactly one slot, including when the
/// shell is busy in a system dialog. Document expiry releases capacity before the next admission.
pub struct RendererCalls<R> {
    pending: Vec<Pending<R>>,
    closed: bool,
    wake: Wake,
}

impl<R> fmt::Debug for RendererCalls<R> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RendererCalls")
            .field("pending", &self.pending.len())
            .field("closed", &self.closed)
            .finish()
    }
}

impl<R> RendererCalls<R> {
    pub fn new(wake: Wake) -> Self {
        Self {
            pending: Vec::new(),
            closed: false,
            wake,
        }
    }

    pub fn begin(
        &mut self,
        document: Weak<()>,
        reply: R,
    ) -> Result<RendererCall, (R, &'static str)> {
        self.pending.retain(|call| call.document.strong_count() > 0);
        if self.closed || document.strong_count() == 0 {
            return Err((reply, "This renderer call is no longer active."));
        }
        if self.pending.len() >= MAX_PENDING {
            return Err((reply, "The Windows shell is busy. Try again shortly."));
        }
        let (sender, receiver) = oneshot::channel();
        self.pending.push(Pending {
            document: document.clone(),
            receiver,
            reply,
        });
        Ok(RendererCall {
            document,
            sender: Some(sender),
            wake: self.wake.clone(),
        })
    }

    pub fn drain(&mut self) -> Vec<(R, CallResult)> {
        let mut ready = Vec::new();
        let mut index = 0;
        while index < self.pending.len() {
            let call = &mut self.pending[index];
            if call.document.strong_count() == 0 {
                self.pending.swap_remove(index);
                continue;
            }
            match call.receiver.try_recv() {
                Ok(result) => ready.push((self.pending.swap_remove(index).reply, result)),
                Err(TryRecvError::Empty) => index += 1,
                Err(TryRecvError::Closed) => {
                    self.pending.swap_remove(index);
                }
            }
        }
        ready
    }

    pub fn close(&mut self) {
        self.closed = true;
        self.pending.clear();
    }
}

#[cfg(test)]
mod tests;
