use super::{
    super::{capture::texture::Device, hotkeys::keyboard_handoff::on_input_desktop},
    clock::{audio_ticks, ticks},
    frames,
    mf_writer::{FPS, TICKS_PER_SECOND, Writer},
    wasapi_audio::{Audio, RATE},
    worker::{Control, Failure, RUN, Segment, State, audio_error, screen_error},
};
use std::time::Duration;

const AUDIO_BLOCK: usize = RATE as usize / 100;
const VIDEO_TICK: i64 = TICKS_PER_SECOND / FPS as i64;

pub(super) struct Encoding {
    pub writer: Writer,
    width: u32,
    height: u32,
    pub frame: Option<Vec<u8>>,
    pub video_time: i64,
    audio_frames: usize,
    pcm: Vec<u8>,
}

impl Encoding {
    pub fn new(writer: Writer, width: u32, height: u32) -> Self {
        Self {
            writer,
            width,
            height,
            frame: None,
            video_time: 0,
            audio_frames: 0,
            pcm: Vec::new(),
        }
    }

    pub fn step(
        &mut self,
        segment: &mut Segment,
        device: &Device,
        selected: &super::frames::Selected,
        elapsed: Duration,
        control: &Control,
    ) -> Result<bool, Failure> {
        if let Some(audio) = segment.audio.as_mut() {
            control.status(State::Recording(
                audio
                    .collect(&|| {
                        control.command() == RUN && !selected.closed() && on_input_desktop()
                    })
                    .map_err(audio_error)?,
            ));
        }
        let to = ticks(elapsed);
        if self.video_time <= to || self.frame.is_none() {
            if let Some(frame) = segment.frames.read(device).map_err(screen_error)? {
                self.frame = Some(frames::fit(frame, self.width, self.height));
            }
            let Some(frame) = self.frame.as_ref() else {
                return Ok(false);
            };
            let pts = self.video_time.max(to.saturating_sub(VIDEO_TICK));
            self.writer
                .video(frame, pts, VIDEO_TICK)
                .map_err(|_| Failure::Encoder)?;
            self.video_time = pts + VIDEO_TICK;
        }
        if let Some(audio) = segment.audio.as_mut() {
            // Keep a short capture lead so both event-driven inputs can deliver their packets.
            self.write_audio(audio, to - ticks(Duration::from_millis(40)))?;
        }
        Ok(self.frame.is_some())
    }
    /// Flush only samples already received for the ending segment. No new capture takes place
    /// while pausing or finalizing, and resumed audio starts on its own side of the pause.
    pub fn flush_audio(&mut self, segment: &mut Segment, elapsed: Duration) -> Result<(), Failure> {
        if let Some(audio) = segment.audio.as_mut() {
            self.write_audio(audio, ticks(elapsed))?;
        }
        Ok(())
    }

    fn write_audio(&mut self, audio: &mut Audio, until: i64) -> Result<(), Failure> {
        for _ in 0..16 {
            let start = audio_ticks(self.audio_frames);
            let end = audio_ticks(self.audio_frames + AUDIO_BLOCK);
            if end > until {
                break;
            }
            audio.mix(AUDIO_BLOCK, &mut self.pcm);
            self.writer
                .audio(&self.pcm, start, end - start)
                .map_err(|_| Failure::Encoder)?;
            self.audio_frames += AUDIO_BLOCK;
        }
        Ok(())
    }
}
