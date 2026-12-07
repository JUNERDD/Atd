use super::{
    clock::{Clock, audio_ticks, ticks},
    encoding::Encoding,
    pcm::{BLOCK_FRAMES, CHANNELS, FRAME_BYTES, Packet, Source},
};
use crate::capture::texture::Device;
use std::time::{Duration, Instant};

pub(super) mod wasapi_audio {
    pub(in crate::recording) use super::super::pcm::RATE;
}

pub(super) mod frames {
    use crate::capture::texture::Device;
    pub fn fit(pixels: Vec<u8>, _: u32, _: u32) -> Vec<u8> {
        pixels
    }
    pub struct Frames;
    impl Frames {
        pub fn read(&self, _: &Device) -> Result<Option<Vec<u8>>, ()> {
            Ok(Some(vec![0, 10, 20, 255]))
        }
    }
}

pub(super) mod audio_driver {
    use super::super::pcm::Queue;
    use std::{cell::Cell, time::Instant};
    #[derive(Default)]
    pub struct Driver {
        pub queue: Queue,
        pub active: Cell<u64>,
    }
    impl Driver {
        pub fn state(&self) -> Result<(), ()> {
            Ok(())
        }
        pub fn generation(&self) -> u64 {
            self.active.get()
        }
        pub fn render(&self, generation: u64, at: Instant, frames: usize, bytes: &mut Vec<u8>) {
            self.queue.render(generation, at, frames, bytes);
        }
    }
}

pub(super) mod worker {
    pub(in crate::recording) use super::super::commands::CANCEL;
    #[allow(dead_code)]
    pub enum Failure {
        Encoder,
    }
    pub enum State {
        Recording(()),
    }
    pub struct Control;
    impl Control {
        pub fn status(&self, _: State) {}
        pub fn capture_permitted(&self) -> bool {
            true
        }
        pub fn require_capture(&self) -> Result<(), Failure> {
            Ok(())
        }
        pub fn running(&self, _: u64) -> bool {
            true
        }
        pub fn command(&self) -> u8 {
            0
        }
    }
    pub struct Segment {
        pub frames: super::frames::Frames,
        pub epoch: u64,
    }
    pub fn audio_error(_: ()) -> Failure {
        Failure::Encoder
    }
    pub fn screen_error(_: ()) -> Failure {
        Failure::Encoder
    }
}

pub(super) mod keyframes {
    #[derive(Default)]
    pub struct Keyframes(bool);
    impl Keyframes {
        pub fn encoded(&mut self, _: i64, _: u32, _: u32, _: &[u8]) {
            self.0 = true;
        }
        pub fn stage(
            self,
            _: u32,
            _: u32,
            _: Option<Vec<u8>>,
            _: impl Fn() -> bool,
        ) -> Vec<tempfile::TempPath> {
            let _ = self.0;
            vec![]
        }
    }
}

pub(super) mod mf_writer {
    use std::{cell::RefCell, rc::Rc};
    pub(in crate::recording) const TICKS_PER_SECOND: i64 = 10_000_000;
    pub(in crate::recording) const FPS: u32 = 30;
    pub enum Event {
        Gap(i64),
        Audio {
            start: i64,
            duration: i64,
            bytes: Vec<u8>,
        },
        Video {
            start: i64,
            duration: i64,
        },
    }
    #[derive(Default)]
    pub struct Writer(pub Rc<RefCell<Vec<Event>>>);
    impl Writer {
        pub fn video(&self, _: &[u8], start: i64, duration: i64) -> Result<(), ()> {
            self.0.borrow_mut().push(Event::Video { start, duration });
            Ok(())
        }
        pub fn audio(&self, bytes: &[u8], start: i64, duration: i64) -> Result<(), ()> {
            self.0.borrow_mut().push(Event::Audio {
                start,
                duration,
                bytes: bytes.to_vec(),
            });
            Ok(())
        }
        pub fn audio_gap(&self, at: i64) -> Result<(), ()> {
            self.0.borrow_mut().push(Event::Gap(at));
            Ok(())
        }
        pub fn finish(self) -> Result<(), ()> {
            Ok(())
        }
    }
}

use self::{
    audio_driver::Driver,
    frames::Frames,
    mf_writer::{Event, Writer},
    worker::{Control, Segment},
};

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

fn offer(
    src: Source,
    driver: &Driver,
    generation: u64,
    start: Instant,
    device_frame: u64,
    value: i16,
) {
    let pcm = (0..BLOCK_FRAMES * CHANNELS)
        .flat_map(|_| value.to_le_bytes())
        .collect();
    driver.queue.push(
        generation,
        src,
        Packet {
            start,
            device_frame,
            pcm,
        },
    );
}

fn step(enc: &mut Encoding, clock: &Clock, drv: &Driver, seg: &mut Segment, when: Instant) {
    assert!(matches!(
        enc.step(seg, &Device, Some(drv), clock.timeline(when), &Control),
        Ok(true)
    ));
}

fn earliest_sample(events: &[Event], value: i16) -> Option<i64> {
    events.iter().find_map(|event| match event {
        Event::Audio { start, bytes, .. } => bytes
            .as_chunks::<FRAME_BYTES>()
            .0
            .iter()
            .position(|frame| i16::from_le_bytes([frame[0], frame[1]]) == value)
            .map(|offset| start + audio_ticks(offset)),
        _ => None,
    })
}

#[test]
fn encoder_uses_actual_dual_endpoint_times_after_a_1100ms_same_segment_stall() {
    let start = Instant::now();
    let audio = Driver::default();
    audio.active.set(1);
    audio.queue.begin(1);
    let writer = Writer::default();
    let events = writer.0.clone();
    let mut enc = Encoding::new(writer, 2, 2);
    let mut clock = Clock::default();
    clock.resume(start);
    enc.begin_segment(start, clock.timeline(start), Some(&audio));
    let seg = &mut Segment {
        frames: Frames,
        epoch: 1,
    };

    step(&mut enc, &clock, &audio, seg, start);
    for t in (0..100).step_by(10) {
        offer(Source::Microphone, &audio, 1, start + ms(t), t * 48, 200);
    }
    step(&mut enc, &clock, &audio, seg, start + ms(100));

    let captured = |t| {
        let mic = if t == 1_210 { 20_000 } else { 200 };
        let sys = if t == 1_210 { 1_000 } else { 0 };
        offer(Source::Microphone, &audio, 1, start + ms(t), t * 48, mic);
        offer(
            Source::System,
            &audio,
            1,
            start + ms(t + 5),
            7_000 + t * 48,
            sys,
        );
    };

    for t in (100..1_200).step_by(10) {
        captured(t);
    }
    let before_stall = events.borrow().len();
    step(&mut enc, &clock, &audio, seg, start + ms(1_200));
    let after_stall = events.borrow().len();
    for t in (1_200..1_250).step_by(10) {
        captured(t);
    }
    step(&mut enc, &clock, &audio, seg, start + ms(1_250));
    for t in (1_250..1_270).step_by(10) {
        captured(t);
    }
    step(&mut enc, &clock, &audio, seg, start + ms(1_273));
    assert!(enc.finish(&Control).is_ok());

    let events = events.borrow();
    let catchup = &events[before_stall..after_stall];
    assert!(
        catchup
            .iter()
            .any(|e| matches!(e, Event::Gap(at) if *at == ticks(ms(60))))
    );
    assert!(catchup.iter().any(
        |e| matches!(e, Event::Video { start, duration } if *start + *duration == ticks(ms(1_200)))
    ));
    assert!(
        catchup
            .iter()
            .filter(|e| matches!(e, Event::Audio { .. }))
            .count()
            <= 16
    );
    for (value, expected) in [(20_000, 1_210), (21_000, 1_215), (1_200, 1_220)] {
        let seen = earliest_sample(&events, value).expect("The real endpoint sample must survive");
        assert!((seen - ticks(ms(expected))).abs() <= audio_ticks(1));
    }
    let mut prior_end = 0;
    for event in events.iter() {
        if let Event::Audio {
            start, duration, ..
        } = event
        {
            assert!(
                *start >= prior_end,
                "PCM samples cannot overlap or run backward"
            );
            prior_end = *start + *duration;
        }
    }
}

#[test]
fn encoder_clips_preroll_and_stop_and_keeps_resumed_sound_out_of_the_previous_segment() {
    let origin = Instant::now();
    let resumed = origin + ms(4_200);
    let audio = Driver::default();
    audio.active.set(1);
    audio.queue.begin(1);
    offer(Source::Microphone, &audio, 1, origin - ms(10), 0, 700);
    offer(Source::Microphone, &audio, 1, origin, 480, 100);
    let writer = Writer::default();
    let events = writer.0.clone();
    let mut enc = Encoding::new(writer, 2, 2);
    let mut clock = Clock::default();
    clock.resume(origin);
    enc.begin_segment(origin, clock.timeline(origin), Some(&audio));
    let mut seg = Segment {
        frames: Frames,
        epoch: 1,
    };
    for offset in [0, 100, 1_200] {
        step(&mut enc, &clock, &audio, &mut seg, origin + ms(offset));
    }
    clock.pause(origin + ms(1_200));
    assert!(
        enc.flush_audio(Some(&audio), clock.timeline(origin + ms(1_200)), &Control)
            .is_ok()
    );

    let before_resume = events.borrow().len();
    clock.resume(resumed);
    audio.active.set(2);
    audio.queue.begin(2);
    offer(Source::Microphone, &audio, 1, resumed, 0, 888);
    offer(Source::Microphone, &audio, 2, resumed + ms(10), 9_600, 300);
    offer(Source::System, &audio, 2, resumed + ms(15), 0, 700);
    offer(Source::System, &audio, 2, resumed + ms(70), 64_000, 999);
    enc.begin_segment(resumed, clock.timeline(resumed), Some(&audio));
    step(&mut enc, &clock, &audio, &mut seg, resumed);
    step(&mut enc, &clock, &audio, &mut seg, resumed + ms(55));
    assert!(
        enc.flush_audio(Some(&audio), clock.timeline(resumed + ms(58)), &Control)
            .is_ok()
    );

    let events = events.borrow();
    assert!(earliest_sample(&events[..before_resume], 700).is_none());
    assert!(earliest_sample(&events, 888).is_none());
    assert!(earliest_sample(&events, 999).is_none());
    assert_eq!(earliest_sample(&events, 300), Some(ticks(ms(1_210))));
    assert_eq!(earliest_sample(&events, 1_000), Some(ticks(ms(1_215))));
    assert!(events[before_resume..].iter().all(|event| match event {
        Event::Audio {
            start, duration, ..
        } => *start >= ticks(ms(1_200)) && *start + *duration <= ticks(ms(1_258)),
        _ => true,
    }));
}
