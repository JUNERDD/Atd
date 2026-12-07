use std::collections::VecDeque;

const MAX_ACTIONS: usize = 32;

#[derive(Debug)]
pub struct WindowActions<T>(VecDeque<T>);

impl<T> Default for WindowActions<T> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<T> WindowActions<T> {
    pub fn push_from<V>(&mut self, value: V, make_action: impl FnOnce(V) -> T) -> Result<(), V> {
        if self.0.len() >= MAX_ACTIONS {
            return Err(value);
        }
        self.0.push_back(make_action(value));
        Ok(())
    }

    pub fn pop(&mut self) -> Option<T> {
        self.0.pop_front()
    }

    pub fn retain(&mut self, keep: impl FnMut(&T) -> bool) {
        self.0.retain(keep);
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum WindowSignal {
    Ready,
    Failed(String),
}

/// One readiness notification per live document and the first fatal error for the window.
/// These signals do not consume ordinary action space.
#[derive(Debug, Default)]
pub struct WindowSignals {
    generation: Option<u64>,
    ready: bool,
    failure: Option<String>,
}

impl WindowSignals {
    pub fn signal_ready(&mut self, generation: u64) -> bool {
        if self.generation == Some(generation) {
            return false;
        }
        self.generation = Some(generation);
        self.ready = true;
        true
    }

    pub fn signal_failure(&mut self, error: String) -> bool {
        if self.failure.is_some() {
            return false;
        }
        self.failure = Some(error);
        true
    }

    pub fn take(&mut self, generation: u64, live: bool) -> Option<WindowSignal> {
        if !live {
            *self = Self::default();
            return None;
        }
        if let Some(error) = self.failure.take() {
            self.navigated();
            return Some(WindowSignal::Failed(error));
        }
        if self.generation != Some(generation) {
            self.navigated();
            return None;
        }
        std::mem::take(&mut self.ready).then_some(WindowSignal::Ready)
    }

    pub fn navigated(&mut self) {
        self.generation = None;
        self.ready = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readiness_bypasses_full_actions_and_retransmits_once_per_document() {
        let mut actions = WindowActions::default();
        for i in 0..MAX_ACTIONS {
            assert_eq!(actions.push_from(i, |i| i), Ok(()));
        }
        assert_eq!(actions.push_from(MAX_ACTIONS, |i| i), Err(MAX_ACTIONS));

        let mut first = WindowSignals::default();
        let mut second = WindowSignals::default();
        assert!(first.signal_ready(1));
        assert!(second.signal_ready(1));
        assert!(!first.signal_ready(1));
        assert_eq!(first.take(1, true), Some(WindowSignal::Ready));
        assert_eq!(second.take(1, true), Some(WindowSignal::Ready));
        assert!(!first.signal_ready(1));
        assert_eq!(first.take(1, true), None);
        assert_eq!(actions.pop(), Some(0));
        assert_eq!(actions.push_from(MAX_ACTIONS, |i| i), Ok(()));
    }

    #[test]
    fn navigation_and_close_discard_old_ready_without_touching_the_next_window() {
        let mut ready = WindowSignals::default();
        assert!(ready.signal_ready(1));
        assert_eq!(ready.take(2, true), None);
        assert!(ready.signal_ready(2));
        ready.navigated();
        assert_eq!(ready.take(3, true), None);
        assert!(ready.signal_ready(3));
        assert_eq!(ready.take(3, false), None);

        let mut replacement = WindowSignals::default();
        assert!(replacement.signal_ready(1));
        assert_eq!(replacement.take(1, true), Some(WindowSignal::Ready));
    }

    #[test]
    fn fatal_failure_bypasses_saturation_and_wins_over_readiness() {
        let mut actions = WindowActions::default();
        for i in 0..MAX_ACTIONS {
            actions.push_from(i, |i| i).unwrap();
        }
        assert!(actions.push_from(MAX_ACTIONS, |i| i).is_err());
        let mut window = WindowSignals::default();
        assert!(window.signal_ready(4));
        assert!(window.signal_failure("WebView2 attachment failed".into()));
        assert!(!window.signal_failure("Repeated failure".into()));
        window.navigated();
        assert!(window.signal_ready(5));
        assert_eq!(
            window.take(5, true),
            Some(WindowSignal::Failed("WebView2 attachment failed".into()))
        );
        assert_eq!(window.take(5, true), None);
        assert_eq!(actions.pop(), Some(0));

        assert!(window.signal_failure("WebView2 environment failed".into()));
        assert_eq!(window.take(5, false), None);
        assert_eq!(window.take(5, true), None);
    }
}
