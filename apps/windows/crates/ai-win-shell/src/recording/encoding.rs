use super::{
    super::capture::texture::Device,
    audio_driver::Driver as AudioDriver,
    clock::{AudioTimeline, ticks},
    frames,
    keyframes::Keyframes,
    mf_writer::{FPS, TICKS_PER_SECOND, Writer},
    pcm::BLOCK_FRAMES,
    worker::{Control, Failure, Segment, State, audio_error, screen_error},
};
use std::time::{Duration, Instant};

const VIDEO_TICK: i64 = TICKS_PER_SECOND / FPS as i64;
const AUDIO_BLOCK_LIMIT: usize = 16;

struct AudioOrigin {
    wall: Instant,
    timeline: Duration,
    generation: u64,
}

pub(super) struct Encoding {
    pub writer: Writer,
    width: u32,
    height: u32,
    frame: Option<Vec<u8>>,
    needs_frame: bool,
    keyframes: Keyframes,
    pub video_time: i64,
    floor: i64,
    audio: AudioTimeline,
    audio_origin: Option<AudioOrigin>,
    pcm: Vec<u8>,
}

impl Encoding {
    pub fn new(writer: Writer, width: u32, height: u32) -> Self {
        Self {
            writer,
            width,
            height,
            frame: None,
            needs_frame: true,
            keyframes: Keyframes::default(),
            video_time: 0,
            floor: 0,
            audio: AudioTimeline::default(),
            audio_origin: None,
            pcm: Vec::new(),
        }
    }

    pub fn begin_segment(&mut self, wall: Instant, at: Duration, audio: Option<&AudioDriver>) {
        self.needs_frame = true;
        self.floor = self.video_time.max(ticks(at));
        self.audio
            .begin_segment(at.max(Duration::from_nanos(self.floor as u64 * 100)));
        self.audio_origin = audio.map(|audio| AudioOrigin {
            wall,
            timeline: at,
            generation: audio.generation(),
        });
    }

    pub fn step(
        &mut self,
        segment: &mut Segment,
        device: &Device,
        audio: Option<&AudioDriver>,
        elapsed: Duration,
        control: &Control,
    ) -> Result<bool, Failure> {
        control.require_capture()?;
        if !control.running(segment.epoch) {
            return Ok(self.frame.is_some());
        }
        if let Some(audio) = audio {
            control.status(State::Recording(audio.state().map_err(audio_error)?));
        }
        control.require_capture()?;
        let to = ticks(elapsed);
        if self.video_time <= to || self.needs_frame {
            let new_frame = segment
                .frames
                .read(device)
                .map_err(screen_error)?
                .map(|frame| frames::fit(frame, self.width, self.height));
            let Some(frame) = new_frame
                .as_ref()
                .or_else(|| self.frame.as_ref().filter(|_| !self.needs_frame))
            else {
                return Ok(false);
            };
            let pts = self
                .video_time
                .max(self.floor)
                .max(to.saturating_sub(VIDEO_TICK));
            control.require_capture()?;
            if !control.running(segment.epoch) {
                return Ok(self.frame.is_some());
            }
            self.writer
                .video(frame, pts, VIDEO_TICK)
                .map_err(|_| Failure::Encoder)?;
            self.video_time = pts + VIDEO_TICK;
            self.keyframes.encoded(pts, self.width, self.height, frame);
            if let Some(frame) = new_frame {
                self.frame = Some(frame);
                self.needs_frame = false;
            }
        }
        if let Some(audio) = audio {
            // Keep a short capture lead so both event-driven inputs can deliver their packets.
            self.write_audio(
                audio,
                to - ticks(Duration::from_millis(40)),
                Some(segment.epoch),
                control,
            )?;
        }
        Ok(self.frame.is_some())
    }
    /// A stop can arrive while the sink still owns the last write. Preserve the
    /// active duration without obtaining any additional frames after the user's stop.
    pub fn finish_video(&mut self, elapsed: Duration, control: &Control) -> Result<(), Failure> {
        let end = ticks(elapsed);
        if end <= self.video_time || control.command() == super::worker::CANCEL {
            return Ok(());
        }
        let Some(frame) = &self.frame else {
            return Ok(());
        };
        let start = self.video_time.max(end.saturating_sub(VIDEO_TICK));
        control.require_capture()?;
        self.writer
            .video(frame, start, end - start)
            .map_err(|_| Failure::Encoder)?;
        self.video_time = end;
        Ok(())
    }

    pub fn finish(self, control: &Control) -> Result<Vec<tempfile::TempPath>, Failure> {
        let Self {
            writer,
            width,
            height,
            frame,
            keyframes,
            ..
        } = self;
        writer.finish().map_err(|_| Failure::Encoder)?;
        Ok(keyframes.stage(width, height, frame, || {
            control.capture_permitted() && control.command() != super::worker::CANCEL
        }))
    }

    /// Flush only samples already received for the ending segment. No new capture takes place
    /// while pausing or finalizing, and resumed audio starts on its own side of the pause.
    pub fn flush_audio(
        &mut self,
        audio: Option<&AudioDriver>,
        elapsed: Duration,
        control: &Control,
    ) -> Result<(), Failure> {
        control.require_capture()?;
        if let Some(audio) = audio {
            self.write_audio(audio, ticks(elapsed).min(self.video_time), None, control)?;
        }
        Ok(())
    }

    fn write_audio(
        &mut self,
        audio: &AudioDriver,
        until: i64,
        epoch: Option<u64>,
        control: &Control,
    ) -> Result<(), Failure> {
        let permitted = || {
            epoch.map_or_else(
                || control.command() != super::worker::CANCEL,
                |id| control.running(id),
            )
        };
        if !permitted() {
            return Ok(());
        }
        let Some(origin) = &self.audio_origin else {
            return Ok(());
        };
        if let Some(gap) = self
            .audio
            .skip_before(until, AUDIO_BLOCK_LIMIT * BLOCK_FRAMES)
        {
            control.require_capture()?;
            if !permitted() {
                return Ok(());
            }
            self.writer.audio_gap(gap).map_err(|_| Failure::Encoder)?;
        }
        for _ in 0..AUDIO_BLOCK_LIMIT {
            control.require_capture()?;
            let frames = self.audio.available(until, BLOCK_FRAMES);
            if frames == 0 || (epoch.is_some() && frames < BLOCK_FRAMES) || !permitted() {
                break;
            }
            let Some((start, duration)) = self.audio.block(until, frames) else {
                break;
            };
            let Some(wall) = self.audio.wall_time(origin.wall, origin.timeline) else {
                break;
            };
            audio.render(origin.generation, wall, frames, &mut self.pcm);
            control.require_capture()?;
            if !permitted() {
                break;
            }
            self.writer
                .audio(&self.pcm, start, duration)
                .map_err(|_| Failure::Encoder)?;
            self.audio.wrote(frames);
        }
        Ok(())
    }
}
