use super::{mf_writer::TICKS_PER_SECOND, wasapi_audio::RATE};
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Clock {
    elapsed: Duration,
    started: Option<Instant>,
}

impl Clock {
    pub fn resume(&mut self, now: Instant) {
        self.started.get_or_insert(now);
    }

    pub fn pause(&mut self, now: Instant) {
        if let Some(started) = self.started.take() {
            self.elapsed += now.saturating_duration_since(started);
        }
    }

    pub fn timeline(&self, now: Instant) -> Duration {
        self.elapsed
            + self.started.map_or(Duration::ZERO, |started| {
                now.saturating_duration_since(started)
            })
    }
}

pub(super) fn ticks(duration: Duration) -> i64 {
    (duration.as_nanos() / 100) as i64
}

pub(super) fn audio_ticks(frames: usize) -> i64 {
    i64::try_from(frames as u128 * TICKS_PER_SECOND as u128 / u128::from(RATE)).unwrap_or(i64::MAX)
}

#[derive(Default)]
pub(super) struct AudioTimeline {
    next: usize,
}

impl AudioTimeline {
    /// A new live device stream buffers samples from this segment only. Any unfilled span
    /// before it remains a timestamp gap rather than being populated with freshly mixed audio.
    pub fn begin_segment(&mut self, time: Duration) {
        let frames = (time.as_nanos() * u128::from(RATE)).div_ceil(1_000_000_000);
        self.next = self.next.max(usize::try_from(frames).unwrap_or(usize::MAX));
    }

    pub fn block(&self, until: i64, frames: usize) -> Option<(i64, i64)> {
        let start = audio_ticks(self.next);
        let end = audio_ticks(self.next.checked_add(frames)?);
        (end <= until).then_some((start, end - start))
    }

    pub fn skip_before(&mut self, until: i64, window_frames: usize) -> Option<i64> {
        let floor = frame_at(until).saturating_sub(window_frames);
        if floor <= self.next {
            return None;
        }
        let gap = audio_ticks(self.next);
        self.next = floor;
        Some(gap)
    }

    pub fn available(&self, until: i64, limit: usize) -> usize {
        frame_at(until).saturating_sub(self.next).min(limit)
    }

    pub fn wall_time(&self, segment_wall: Instant, segment_time: Duration) -> Option<Instant> {
        let sample_ns = self.next as u128 * 1_000_000_000 / u128::from(RATE);
        let within_segment = sample_ns.checked_sub(segment_time.as_nanos())?;
        segment_wall.checked_add(Duration::from_nanos(u64::try_from(within_segment).ok()?))
    }

    pub fn wrote(&mut self, frames: usize) {
        self.next += frames;
    }
}

fn frame_at(until: i64) -> usize {
    let ticks = u128::try_from(until).unwrap_or(0);
    usize::try_from(ticks * u128::from(RATE) / TICKS_PER_SECOND as u128).unwrap_or(usize::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_bounded_pause_flush_never_dates_new_audio_before_the_resumed_video() {
        let start = Instant::now();
        let millis = Duration::from_millis;
        let mut clock = Clock::default();
        let mut audio = AudioTimeline::default();
        let frames = RATE as usize / 100;
        clock.resume(start);
        audio.begin_segment(clock.timeline(start));
        for _ in 0..6 {
            audio.wrote(frames);
        }
        assert_eq!(
            audio.block(ticks(millis(100)), frames).unwrap().0,
            ticks(millis(60))
        );
        clock.pause(start + millis(1_200));
        for _ in 0..16 {
            audio.wrote(frames);
        }
        assert_eq!(
            audio.block(ticks(millis(1_200)), frames).unwrap().0,
            ticks(millis(220))
        );

        let resumed = start + millis(4_200);
        clock.resume(resumed);
        let segment = clock.timeline(resumed);
        assert_eq!(segment, millis(1_200));
        audio.begin_segment(segment);
        let video_resume = ticks(segment);
        assert!(
            audio.block(video_resume, frames).is_none(),
            "a complete new block has not arrived"
        );
        let (pts, duration) = audio
            .block(ticks(clock.timeline(resumed + millis(100))), frames)
            .unwrap();
        assert!(pts >= video_resume);
        assert_eq!(duration, ticks(millis(10)));
        audio.wrote(frames);
        assert_eq!(
            audio.block(ticks(millis(1_300)), frames).unwrap().0,
            pts + duration
        );
    }

    #[test]
    fn a_sub_tick_resume_is_clipped_to_the_next_pcm_frame() {
        let wall = Instant::now();
        let at = Duration::from_millis(1_200) + Duration::from_nanos(1);
        let mut audio = AudioTimeline::default();
        audio.begin_segment(at);
        let sample = audio.wall_time(wall, at).unwrap();
        assert!(sample >= wall);
        assert!(sample - wall <= Duration::from_micros(21));
    }

    #[test]
    fn excludes_pause_and_repeated_state_changes() {
        let start = Instant::now();
        let mut clock = Clock::default();
        clock.resume(start);
        clock.resume(start + Duration::from_secs(1));
        clock.pause(start + Duration::from_secs(2));
        clock.pause(start + Duration::from_secs(20));
        assert_eq!(
            clock.timeline(start + Duration::from_secs(20)),
            Duration::from_secs(2)
        );
        clock.resume(start + Duration::from_secs(27));
        assert_eq!(
            ticks(clock.timeline(start + Duration::from_secs(30))),
            5 * TICKS_PER_SECOND
        );
        assert_eq!(audio_ticks(48_000), TICKS_PER_SECOND);
    }
}
