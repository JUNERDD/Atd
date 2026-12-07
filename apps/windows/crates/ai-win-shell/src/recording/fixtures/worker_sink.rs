use crate::platform::{Event, Media, media};
use std::{path::Path, sync::Arc, time::Duration};

pub const FPS: u32 = 30;
pub const TICKS_PER_SECOND: i64 = 10_000_000;

pub struct Writer(Arc<Media>);

impl Writer {
    pub fn open(_: &Path, _: u32, _: u32, _: bool) -> Result<Self, ()> {
        Ok(Self(media()))
    }

    pub fn video(&self, pixels: &[u8], pts: i64, duration: i64) -> Result<(), ()> {
        self.0
            .events
            .send(Event::Video {
                source: pixels[0],
                pts,
                duration,
            })
            .map_err(|_| ())?;
        let gate = self.0.first_gate.lock().unwrap().take();
        if let Some(gate) = gate {
            gate.recv_timeout(Duration::from_secs(6)).map_err(|_| ())?;
        }
        Ok(())
    }

    pub fn audio(&self, samples: &[u8], pts: i64, duration: i64) -> Result<(), ()> {
        let mut markers = [false, false];
        for bytes in samples.chunks_exact(2) {
            match i16::from_le_bytes([bytes[0], bytes[1]]) {
                1111 => markers[0] = true,
                2222 => markers[1] = true,
                _ => {}
            }
        }
        self.0
            .events
            .send(Event::Audio {
                pts,
                duration,
                markers,
            })
            .map_err(|_| ())
    }

    pub fn audio_gap(&self, _: i64) -> Result<(), ()> {
        Ok(())
    }

    pub fn finish(self) -> Result<(), ()> {
        Ok(())
    }
}
