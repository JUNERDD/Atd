use std::sync::atomic::{AtomicBool, Ordering};

/// Each background producer shares the STA wake signal. Coalescing prevents a slow UI turn from
/// filling the Win32 message queue. The fallback timer also clears the gate after modal loops.
#[derive(Debug, Default)]
pub struct WakeGate(AtomicBool);

impl WakeGate {
    pub fn request(&self, signal: impl FnOnce() -> bool) {
        if !self.0.swap(true, Ordering::AcqRel) && !signal() {
            self.begin_turn();
        }
    }

    pub fn begin_turn(&self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread};

    #[test]
    fn a_background_producer_posts_one_message_per_sta_turn() {
        let wake = WakeGate::default();
        let (post, queue) = mpsc::channel();
        thread::scope(|scope| {
            scope
                .spawn(|| {
                    for _ in 0..1000 {
                        wake.request(|| post.send(()).is_ok());
                    }
                })
                .join()
                .unwrap();
        });
        assert_eq!(queue.try_iter().count(), 1);
        wake.begin_turn();
        wake.request(|| post.send(()).is_ok());
        assert_eq!(queue.try_iter().count(), 1);
    }

    #[test]
    fn a_failed_post_does_not_prevent_the_next_wake() {
        let wake = WakeGate::default();
        wake.request(|| false);
        let mut signalled = false;
        wake.request(|| {
            signalled = true;
            true
        });
        assert!(signalled);
    }
}
