use super::{
    commands::Commands,
    pcm::{BLOCK_FRAMES, CHANNELS, Packet, Queue, Source},
    wasapi_audio::{Options, State},
};
use crate::capabilities::arbiter::Lease;
use std::{
    cell::Cell,
    sync::{Arc, atomic::AtomicBool},
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Driver {
    generation: Cell<u64>,
    queue: Queue,
}

impl Driver {
    pub fn open(
        options: Options,
        _: Option<Lease>,
        _: Arc<AtomicBool>,
        _: Arc<Commands>,
    ) -> Result<Option<Self>, ()> {
        Ok(options.any().then(Self::default))
    }

    pub fn begin(&self, _: u64, allowed: &impl Fn() -> bool) -> Result<Option<State>, ()> {
        if !allowed() {
            return Ok(None);
        }
        let origin = Instant::now();
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        self.queue.begin(generation);
        let marker = generation as i16 * 1111;
        for index in 0..20 {
            self.queue.push(
                generation,
                Source::Microphone,
                Packet {
                    start: origin + Duration::from_millis(index * 10),
                    device_frame: index * BLOCK_FRAMES as u64,
                    pcm: (0..BLOCK_FRAMES * CHANNELS)
                        .flat_map(|_| marker.to_le_bytes())
                        .collect(),
                },
            );
        }
        Ok(Some(State::default()))
    }

    pub fn generation(&self) -> u64 {
        self.generation.get()
    }

    pub fn state(&self) -> Result<State, ()> {
        Ok(State::default())
    }

    pub fn pause(&self) {}

    pub fn render(&self, generation: u64, start: Instant, frames: usize, output: &mut Vec<u8>) {
        self.queue.render(generation, start, frames, output);
    }
}
