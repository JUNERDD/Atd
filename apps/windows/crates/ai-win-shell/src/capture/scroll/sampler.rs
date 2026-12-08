use crate::capture::{
    long_screenshot::{Progress, Stitch},
    texture::Pixels,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::SyncSender,
    },
    time::Duration,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Status {
    Starting,
    Scrolling,
    Changed,
    Full,
}

pub(super) fn accepts_review(status: Status, action: Option<usize>) -> bool {
    action == Some(1) && status != Status::Starting
}

pub(super) fn run_loop(
    active: &AtomicBool,
    finish: &AtomicBool,
    events: &SyncSender<Status>,
    mut is_interactive: impl FnMut() -> bool,
    mut elapsed: impl FnMut() -> Duration,
    mut next_frame: impl FnMut() -> Result<Option<Pixels>, String>,
    mut sleep: impl FnMut(Duration),
) -> Result<Pixels, String> {
    let mut image: Option<Stitch> = None;
    let mut full = false;
    let mut last = Status::Starting;
    while active.load(Ordering::Acquire) && is_interactive() && elapsed() < Duration::from_secs(600)
    {
        if image.is_some() && finish.load(Ordering::Acquire) {
            break;
        }
        if image.is_none() && elapsed() > Duration::from_secs(4) {
            return Err("The source did not provide a frame.".into());
        }
        if !full && let Some(frame) = next_frame()? {
            let status = if let Some(stitch) = &mut image {
                match stitch.push_cancellable(frame, || !active.load(Ordering::Acquire))? {
                    Progress::Still | Progress::Grew => Status::Scrolling,
                    Progress::Unmatched => Status::Changed,
                    Progress::Limit => {
                        full = true;
                        Status::Full
                    }
                }
            } else {
                image = Some(Stitch::new_cancellable(frame, || {
                    !active.load(Ordering::Acquire)
                })?);
                Status::Scrolling
            };
            if status != last && events.try_send(status).is_ok() {
                last = status;
            }
        }
        if image.is_some() && finish.load(Ordering::Acquire) {
            break;
        }
        sleep(Duration::from_millis(180));
    }
    if !finish.load(Ordering::Acquire) || !active.load(Ordering::Acquire) || !is_interactive() {
        return Err("Scrolling capture cancelled.".into());
    }
    image
        .map(Stitch::finish)
        .ok_or_else(|| "No scrolling frame is ready.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, sync::mpsc};

    fn sample_frame(start: u16) -> Pixels {
        let width = 24u32;
        let height = 80u32;
        let bgra = (start..start + height as u16)
            .flat_map(|row| {
                (0..width).flat_map(move |x| [row as u8, (row >> 8) as u8, x as u8, 255])
            })
            .collect();
        Pixels {
            width,
            height,
            bgra,
        }
    }

    #[test]
    fn review_action_is_ignored_while_starting_and_accepted_once_a_frame_is_ready() {
        assert!(!accepts_review(Status::Starting, Some(1)));
        assert!(accepts_review(Status::Scrolling, Some(1)));
        assert!(accepts_review(Status::Changed, Some(1)));
        assert!(accepts_review(Status::Full, Some(1)));
        assert!(!accepts_review(Status::Scrolling, None));
        assert!(!accepts_review(Status::Scrolling, Some(0)));
        assert!(!accepts_review(Status::Scrolling, Some(2)));
    }

    #[test]
    fn early_finish_before_first_frame_waits_for_one_frame_instead_of_aborting() {
        let active = AtomicBool::new(true);
        let finish = AtomicBool::new(true);
        let (tx, rx) = mpsc::sync_channel(3);
        let elapsed = Cell::new(Duration::ZERO);
        let mut polls = 0usize;
        let expected = sample_frame(10);
        let result = run_loop(
            &active,
            &finish,
            &tx,
            || true,
            || elapsed.get(),
            || {
                polls += 1;
                if polls == 1 {
                    Ok(None)
                } else {
                    Ok(Some(sample_frame(10)))
                }
            },
            |step| elapsed.set(elapsed.get() + step),
        )
        .expect("early finish must capture the first frame rather than failing with no frame");
        assert_eq!(polls, 2);
        assert_eq!(result.width, expected.width);
        assert_eq!(result.height, expected.height);
        assert_eq!(result.bgra, expected.bgra);
        assert_eq!(rx.try_recv().ok(), Some(Status::Scrolling));
    }

    #[test]
    fn early_finish_still_times_out_or_cancels_when_no_frame_arrives() {
        let active = AtomicBool::new(true);
        let finish = AtomicBool::new(true);
        let (tx, _rx) = mpsc::sync_channel(3);
        let elapsed = Cell::new(Duration::ZERO);
        let timeout = run_loop(
            &active,
            &finish,
            &tx,
            || true,
            || elapsed.get(),
            || Ok(None),
            |step| elapsed.set(elapsed.get() + step),
        );
        assert_eq!(
            timeout.err().as_deref(),
            Some("The source did not provide a frame.")
        );

        let cancelled_active = AtomicBool::new(false);
        let cancelled = run_loop(
            &cancelled_active,
            &finish,
            &tx,
            || true,
            || Duration::ZERO,
            || Ok(None),
            |_| {},
        );
        assert_eq!(
            cancelled.err().as_deref(),
            Some("Scrolling capture cancelled.")
        );
    }
}
