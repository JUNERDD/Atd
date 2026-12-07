use super::{
    super::capture::texture::Device,
    audio_driver::{BLOCK_FRAMES, Driver as AudioDriver},
    clock::{AudioTimeline, ticks},
    frames,
    keyframes::Keyframes,
    mf_writer::{FPS, TICKS_PER_SECOND, Writer},
    worker::{Control, Failure, Segment, State, audio_error, screen_error},
};
use std::time::Duration;

const VIDEO_TICK: i64 = TICKS_PER_SECOND / FPS as i64;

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
            pcm: Vec::new(),
        }
    }

    pub fn begin_segment(&mut self, at: Duration) {
        self.needs_frame = true;
        self.floor = self.video_time.max(ticks(at));
        self.audio.begin_segment(at);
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
        if let Some(audio) = audio {
            control.status(State::Recording(audio.state().map_err(audio_error)?));
        }
        control.require_capture()?;
        let to = ticks(elapsed);
        if self.video_time <= to || self.needs_frame {
            if let Some(frame) = segment.frames.read(device).map_err(screen_error)? {
                self.frame = Some(frames::fit(frame, self.width, self.height));
                self.needs_frame = false;
            }
            let Some(frame) = self.frame.as_ref().filter(|_| !self.needs_frame) else {
                return Ok(false);
            };
            let pts = self
                .video_time
                .max(self.floor)
                .max(to.saturating_sub(VIDEO_TICK));
            control.require_capture()?;
            self.writer
                .video(frame, pts, VIDEO_TICK)
                .map_err(|_| Failure::Encoder)?;
            self.video_time = pts + VIDEO_TICK;
            self.keyframes.encoded(pts, self.width, self.height, frame);
        }
        if let Some(audio) = audio {
            // Keep a short capture lead so both event-driven inputs can deliver their packets.
            self.write_audio(audio, to - ticks(Duration::from_millis(40)), control)?;
        }
        Ok(self.frame.is_some())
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
            self.write_audio(audio, ticks(elapsed), control)?;
        }
        Ok(())
    }

    fn write_audio(
        &mut self,
        audio: &AudioDriver,
        until: i64,
        control: &Control,
    ) -> Result<(), Failure> {
        for _ in 0..16 {
            control.require_capture()?;
            let Some((start, duration)) = self.audio.block(until, BLOCK_FRAMES) else {
                break;
            };
            audio.mix(&mut self.pcm);
            control.require_capture()?;
            self.writer
                .audio(&self.pcm, start, duration)
                .map_err(|_| Failure::Encoder)?;
            self.audio.wrote(BLOCK_FRAMES);
        }
        Ok(())
    }
}
