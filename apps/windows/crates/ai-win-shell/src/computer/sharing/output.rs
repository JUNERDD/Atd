use super::{Sharing, Watch, delivery, desktop, ended, now};
use serde_json::{Value, json};
use std::{sync::Arc, time::Instant};

impl Sharing {
    pub(super) fn shared_cursors(&self) -> Vec<Value> {
        delivery::cursors(
            self.sources
                .iter()
                .filter(|(_, source)| !source.closed())
                .map(|(id, _)| id.as_str()),
        )
    }

    pub(super) fn selection_ack(&self) -> Value {
        let sources: Vec<_> = self
            .sources
            .iter()
            .filter(|(_, source)| !source.closed())
            .map(|(id, source)| delivery::selection_status(id, &source.label, now()))
            .collect();
        if sources.is_empty() {
            ended("disconnected")
        } else {
            json!({"kind":"screenShare","state":"sharing","sources":sources})
        }
    }

    pub fn frame_guard(&self, frames: &[Value]) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
        let watch = self.privacy.as_ref().filter(|_| self.lease.is_some());
        delivery::guard(
            frames,
            self.expires,
            watch.map(Watch::guard),
            |id, sequence| {
                let source = self.sources.get(id)?;
                source
                    .matches_frame(sequence, watch?.generation())
                    .then(|| source.lifetime())
            },
        )
    }

    pub fn validate_delivery(&mut self, frames: &mut [Value]) {
        if !frames
            .iter()
            .any(|frame| delivery::shared_frame(frame).is_some())
        {
            return;
        }
        let denied = self.capture_block();
        let watch = self.privacy.as_ref().filter(|watch| watch.unchanged());
        for frame in frames {
            let Some(id) = delivery::shared_frame(frame) else {
                continue;
            };
            let source = self.sources.get(id).filter(|source| !source.closed());
            let reason = denied
                .or_else(|| source.is_none().then_some("disconnected"))
                .or_else(|| {
                    let current = source
                        .zip(frame["sequence"].as_u64())
                        .zip(watch)
                        .is_some_and(|((source, sequence), watch)| {
                            watch.unchanged() && source.matches_frame(sequence, watch.generation())
                        });
                    (!current).then_some("starting")
                });
            if let Some(reason) = reason {
                delivery::redact(frame, now(), reason);
            }
        }
        if denied.is_some() {
            self.clear();
        } else {
            if watch.is_none() {
                for source in self.sources.values_mut() {
                    source.discard_frame();
                }
            }
            self.maintain();
        }
    }

    pub(super) fn capture_block(&self) -> Option<&'static str> {
        if self.lease.is_none() || Instant::now() >= self.expires {
            Some("disconnected")
        } else if !desktop::interactive() {
            Some("locked")
        } else if !desktop::capture_allowed() {
            Some("permission")
        } else if Instant::now() >= self.expires {
            Some("disconnected")
        } else {
            None
        }
    }
}
