use crate::capture::texture::Pixels;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub(in crate::capture) enum TextIntent {
    Run {
        id: u64,
        pixels: Pixels,
        selection: String,
        selection_bounds: [u32; 4],
    },
    Cancel {
        id: u64,
    },
}

#[derive(Clone, Copy)]
pub(in crate::capture) enum TextStatus {
    Running,
    Done,
    Copied,
    Failed,
    Cancelled,
}

#[derive(Default)]
pub(super) struct TextSession {
    pending: Option<TextIntent>,
    current: Option<(u64, TextStatus)>,
}

impl TextSession {
    pub fn queue(&mut self, pixels: &Pixels, selection: &str, selection_bounds: [u32; 4]) {
        if self.busy() || self.pending.is_some() {
            return;
        }
        let id = NEXT_ID
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
            .expect("Editor generation");
        self.pending = Some(TextIntent::Run {
            id,
            pixels: Pixels {
                width: pixels.width,
                height: pixels.height,
                bgra: pixels.bgra.clone(),
            },
            selection: selection.to_owned(),
            selection_bounds,
        });
        self.current = Some((id, TextStatus::Running));
    }

    pub fn take(&mut self) -> Option<TextIntent> {
        self.pending.take()
    }

    pub fn busy(&self) -> bool {
        matches!(self.current, Some((_, TextStatus::Running)))
    }

    pub fn current(&self, id: u64) -> bool {
        self.current.is_some_and(|(active, _)| active == id)
    }

    pub fn applied(&mut self, id: u64) {
        if self.current(id) {
            self.current.take();
        }
    }

    pub fn status(&mut self, id: u64, status: TextStatus) -> bool {
        if !self.current(id) {
            return false;
        }
        self.current = match status {
            TextStatus::Copied | TextStatus::Failed | TextStatus::Cancelled => None,
            _ => Some((id, status)),
        };
        true
    }

    pub fn cancel(&mut self) {
        if let Some((id, _)) = self.current.take() {
            match self.pending.take() {
                Some(TextIntent::Run { .. }) => {}
                _ => self.pending = Some(TextIntent::Cancel { id }),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_results_never_apply_to_a_later_selection_or_snapshot() {
        let image = Pixels {
            width: 1,
            height: 1,
            bgra: vec![55, 4, 1, 255],
        };
        let mut session = TextSession::default();
        session.queue(&image, "BC", [100, 200, 300, 400]);
        let Some(TextIntent::Run {
            id,
            pixels,
            selection,
            selection_bounds,
        }) = session.take()
        else {
            panic!("chosen text and exact image");
        };
        assert_eq!(pixels.bgra, image.bgra);
        assert_eq!(selection, "BC");
        assert_eq!(selection_bounds, [100, 200, 300, 400]);
        session.cancel();
        assert!(!session.status(id, TextStatus::Done));
        assert!(
            matches!(session.take(), Some(TextIntent::Cancel { id: previous }) if previous == id)
        );
        session.queue(&image, "D", [200, 200, 230, 400]);
        assert!(matches!(session.take(), Some(TextIntent::Run { id: next, .. }) if next > id));
        assert!(!session.current(id));
    }

    #[test]
    fn copied_status_completes_session_so_follow_up_cancel_is_ignored() {
        let image = Pixels {
            width: 1,
            height: 1,
            bgra: vec![55, 4, 1, 255],
        };
        let mut session = TextSession::default();
        session.queue(&image, "BC", [100, 200, 300, 400]);
        let Some(TextIntent::Run { id, .. }) = session.take() else {
            panic!("expected queued run intent");
        };
        assert!(session.status(id, TextStatus::Done));
        assert!(session.current(id));
        assert!(session.status(id, TextStatus::Copied));
        assert!(!session.current(id));
        assert!(!session.status(id, TextStatus::Cancelled));
    }
}
