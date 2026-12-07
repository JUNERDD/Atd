use std::time::{Duration, Instant};

/// Browser callbacks record work; the owning UI apartment consumes it on its next normal turn.
#[derive(Debug, Default)]
pub(crate) struct NavigationHealth {
    accepted: Option<u64>,
    reload: bool,
    last_reload: Option<Instant>,
    fatal: Option<String>,
    opening: Option<Opening>,
}

#[derive(Debug)]
enum Opening {
    Waiting,
    Loaded,
    Failed(String),
}

impl NavigationHealth {
    pub fn track_opening(&mut self) {
        self.opening = Some(Opening::Waiting);
    }

    pub fn take_open_result(&mut self) -> Option<Result<(), String>> {
        match self.opening.take()? {
            Opening::Waiting => {
                self.opening = Some(Opening::Waiting);
                None
            }
            Opening::Loaded => Some(Ok(())),
            Opening::Failed(reason) => Some(Err(reason)),
        }
    }

    pub fn accepted(&mut self, id: u64) {
        self.accepted = Some(id);
        if matches!(self.opening, Some(Opening::Loaded)) {
            self.opening = Some(Opening::Waiting);
        }
    }

    pub fn completed(&mut self, id: u64, success: bool, cancelled: bool) {
        if self.accepted != Some(id) {
            return;
        }
        self.accepted = None;
        if success {
            if matches!(self.opening, Some(Opening::Waiting)) {
                self.opening = Some(Opening::Loaded);
            }
        } else if !cancelled {
            self.fail("WebView2 could not load the requested document.".into());
        } else if matches!(self.opening, Some(Opening::Waiting)) {
            self.opening = Some(Opening::Failed(
                "The document navigation was canceled.".into(),
            ));
        }
    }

    pub fn process_failed(&mut self, renderer: bool, now: Instant) {
        self.accepted = None;
        if matches!(self.opening, Some(Opening::Loaded)) {
            self.opening = Some(Opening::Waiting);
        }
        if renderer
            && !self.reload
            && self
                .last_reload
                .is_none_or(|t| now.duration_since(t) >= Duration::from_secs(5))
        {
            self.reload = true;
        } else {
            self.fail(
                if renderer {
                    "The WebView2 renderer stopped repeatedly."
                } else {
                    "The WebView2 browser stopped."
                }
                .into(),
            );
        }
    }

    pub fn fail(&mut self, reason: String) {
        self.fail_opening(&reason);
        self.fatal.get_or_insert(reason);
        self.reload = false;
    }

    pub fn fail_opening(&mut self, reason: &str) -> bool {
        match &self.opening {
            Some(Opening::Waiting | Opening::Loaded) => {
                self.opening = Some(Opening::Failed(reason.to_owned()));
                true
            }
            Some(Opening::Failed(_)) => true,
            None => false,
        }
    }

    pub fn take(&mut self, now: Instant) -> Result<bool, String> {
        if let Some(reason) = self.fatal.take() {
            return Err(reason);
        }
        let reload = std::mem::take(&mut self.reload);
        if reload {
            self.last_reload = Some(now);
        }
        Ok(reload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_current_admitted_navigation_can_fail_the_window() {
        let now = Instant::now();
        let mut health = NavigationHealth::default();
        health.accepted(1);
        health.accepted(2);
        health.completed(3, false, false);
        health.completed(1, false, false);
        health.completed(2, false, true);
        assert_eq!(health.take(now), Ok(false));
        health.accepted(4);
        health.completed(4, false, false);
        assert!(health.take(now).is_err());
    }

    #[test]
    fn an_open_uses_only_the_current_admitted_document_and_settles_once() {
        let mut health = NavigationHealth::default();
        health.track_opening();
        health.completed(0, true, false);
        assert_eq!(health.take_open_result(), None);
        health.accepted(1);
        health.completed(1, true, false);
        health.accepted(2);
        health.completed(1, false, true);
        assert_eq!(health.take_open_result(), None);
        health.completed(2, true, false);
        assert_eq!(health.take_open_result(), Some(Ok(())));
        assert_eq!(health.take_open_result(), None);
    }

    #[test]
    fn async_start_failure_and_canceled_navigation_reject_the_open() {
        let mut health = NavigationHealth::default();
        health.track_opening();
        health.fail("Cannot register the document script.".into());
        assert_eq!(
            health.take_open_result(),
            Some(Err("Cannot register the document script.".into()))
        );
        assert_eq!(health.take_open_result(), None);

        let mut health = NavigationHealth::default();
        health.track_opening();
        health.accepted(1);
        health.completed(1, false, true);
        assert_eq!(
            health.take_open_result(),
            Some(Err("The document navigation was canceled.".into()))
        );
    }

    #[test]
    fn a_renderer_recovery_cannot_report_the_crashed_document_open() {
        let now = Instant::now();
        let mut health = NavigationHealth::default();
        health.track_opening();
        health.accepted(1);
        health.completed(1, true, false);
        health.process_failed(true, now);
        assert_eq!(health.take_open_result(), None);
        assert_eq!(health.take(now), Ok(true));

        health.accepted(2);
        health.completed(2, true, false);
        health.process_failed(true, now + Duration::from_secs(1));
        assert_eq!(
            health.take_open_result(),
            Some(Err("The WebView2 renderer stopped repeatedly.".into()))
        );
    }

    #[test]
    fn browser_exit_and_a_repeated_renderer_crash_reach_the_host() {
        let now = Instant::now();
        let mut health = NavigationHealth::default();
        health.process_failed(true, now);
        assert_eq!(health.take(now), Ok(true));
        health.process_failed(true, now + Duration::from_secs(1));
        assert!(health.take(now).is_err());
        health.process_failed(false, now + Duration::from_secs(7));
        assert!(health.take(now).is_err());
    }
}
