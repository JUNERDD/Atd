//! Timestamped 48 kHz stereo PCM, kept separately for each selected endpoint.
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};

pub(super) const RATE: u32 = 48_000;
pub(super) const CHANNELS: usize = 2;
pub(super) const FRAME_BYTES: usize = CHANNELS * size_of::<i16>();
pub(super) const BLOCK_FRAMES: usize = RATE as usize / 100;
pub(super) const MAX_PACKET_FRAMES: usize = RATE as usize / 4;
const PER_SOURCE_LIMIT: usize = 20;

#[derive(Clone, Copy)]
pub(super) enum Source {
    Microphone = 0,
    System = 1,
}

pub(super) struct Packet {
    pub start: Instant,
    pub device_frame: u64,
    pub pcm: Vec<u8>,
}

impl Packet {
    fn frames(&self) -> usize {
        self.pcm.len() / FRAME_BYTES
    }
}

#[derive(Default)]
pub(super) struct Queue(Mutex<Buffers>);

#[derive(Default)]
struct Buffers {
    generation: u64,
    sources: [VecDeque<Packet>; 2],
}

impl Queue {
    pub fn begin(&self, generation: u64) {
        let mut buffers = self.0.lock().expect("Recording PCM queue");
        buffers.generation = generation;
        for source in &mut buffers.sources {
            source.clear();
        }
    }

    pub fn push(&self, generation: u64, source: Source, packet: Packet) {
        if packet.pcm.is_empty()
            || !packet.pcm.len().is_multiple_of(FRAME_BYTES)
            || packet.frames() > MAX_PACKET_FRAMES
        {
            return;
        }
        let mut buffers = self.0.lock().expect("Recording PCM queue");
        if buffers.generation != generation {
            return;
        }
        let source = &mut buffers.sources[source as usize];
        let key = (packet.start, packet.device_frame);
        let index = source.partition_point(|p| (p.start, p.device_frame) < key);
        if source
            .get(index)
            .is_some_and(|p| (p.start, p.device_frame) == key)
        {
            return;
        }
        source.insert(index, packet);
        if source.len() > PER_SOURCE_LIMIT {
            source.pop_front();
        }
    }

    pub fn render(&self, generation: u64, start: Instant, frames: usize, output: &mut Vec<u8>) {
        debug_assert!(frames <= BLOCK_FRAMES);
        output.clear();
        output.resize(frames * FRAME_BYTES, 0);
        let buffers = self.0.lock().expect("Recording PCM queue");
        if buffers.generation != generation {
            return;
        }
        for source in &buffers.sources {
            let mut occupied = [false; BLOCK_FRAMES];
            for packet in source {
                mix(
                    source_offset(start, packet.start),
                    packet,
                    output,
                    &mut occupied[..frames],
                );
            }
        }
    }
}

fn source_offset(block: Instant, packet: Instant) -> isize {
    let signed = |span: Duration| {
        let rounded = (span.as_nanos() * u128::from(RATE) + 500_000_000) / 1_000_000_000;
        isize::try_from(rounded).unwrap_or(isize::MAX)
    };
    match packet.checked_duration_since(block) {
        Some(span) => signed(span),
        None => -signed(block.duration_since(packet)),
    }
}

fn mix(offset: isize, packet: &Packet, out: &mut [u8], occupied: &mut [bool]) {
    let start = offset.max(0) as usize;
    let finish = offset.saturating_add(packet.frames() as isize).max(0) as usize;
    let end = finish.min(occupied.len());
    if start >= end {
        return;
    }
    let first_packet_frame = start as isize - offset;
    for (index, flag) in occupied[start..end].iter_mut().enumerate() {
        if *flag {
            continue;
        }
        *flag = true;
        let input = (index + first_packet_frame as usize) * FRAME_BYTES;
        let output = (start + index) * FRAME_BYTES;
        for channel in 0..CHANNELS {
            let read = input + channel * 2;
            let write = output + channel * 2;
            let sample = i16::from_le_bytes([packet.pcm[read], packet.pcm[read + 1]]);
            let mixed = i16::from_le_bytes([out[write], out[write + 1]]).saturating_add(sample);
            out[write..write + 2].copy_from_slice(&mixed.to_le_bytes());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(at: Instant, position: u64, count: usize, value: i16) -> Packet {
        Packet {
            start: at,
            device_frame: position,
            pcm: (0..count * CHANNELS)
                .flat_map(|_| value.to_le_bytes())
                .collect(),
        }
    }

    fn sample(bytes: &[u8], frame: usize) -> i16 {
        let offset = frame * FRAME_BYTES;
        i16::from_le_bytes([bytes[offset], bytes[offset + 1]])
    }

    #[test]
    fn offset_devices_mix_only_their_shared_sampling_interval() {
        let origin = Instant::now();
        let audio = Queue::default();
        audio.begin(1);
        audio.push(
            1,
            Source::System,
            packet(origin + Duration::from_millis(5), 4_400, 480, 100),
        );
        audio.push(1, Source::Microphone, packet(origin, 18_000, 480, 50));

        let mut bytes = Vec::new();
        audio.render(1, origin, 480, &mut bytes);
        assert_eq!(sample(&bytes, 239), 50);
        assert_eq!(sample(&bytes, 240), 150);
        audio.render(1, origin + Duration::from_millis(10), 480, &mut bytes);
        assert_eq!(sample(&bytes, 239), 100);
        assert_eq!(sample(&bytes, 240), 0);
    }

    #[test]
    fn queue_pressure_preserves_recent_pcm_and_old_segments_cannot_refill_it() {
        let origin = Instant::now();
        let audio = Queue::default();
        audio.begin(1);
        for index in 0..121 {
            audio.push(
                1,
                Source::Microphone,
                packet(
                    origin + Duration::from_millis(index * 10),
                    index * 480,
                    480,
                    index as i16,
                ),
            );
        }

        let mut bytes = Vec::new();
        audio.render(1, origin + Duration::from_millis(200), 480, &mut bytes);
        assert_eq!(sample(&bytes, 0), 0);
        audio.render(1, origin + Duration::from_millis(1_200), 480, &mut bytes);
        assert_eq!(sample(&bytes, 0), 120);

        audio.begin(2);
        audio.push(
            1,
            Source::Microphone,
            packet(origin + Duration::from_millis(1_210), 0, 480, 121),
        );
        audio.render(2, origin + Duration::from_millis(1_210), 480, &mut bytes);
        assert_eq!(sample(&bytes, 0), 0);
    }

    #[test]
    fn out_of_order_and_overlapping_packets_are_clipped_without_double_mixing() {
        let origin = Instant::now();
        let audio = Queue::default();
        audio.begin(7);
        audio.push(
            7,
            Source::System,
            packet(origin + Duration::from_millis(5), 240, 480, 100),
        );
        audio.push(7, Source::System, packet(origin, 0, 288, 90));
        audio.push(7, Source::System, packet(origin, 0, 288, 321));

        let mut bytes = Vec::new();
        audio.render(7, origin, 480, &mut bytes);
        assert_eq!(sample(&bytes, 0), 90);
        assert_eq!(sample(&bytes, 240), 90);
        assert_eq!(sample(&bytes, 288), 100);
    }
}
