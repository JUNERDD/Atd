use super::{
    super::capture::texture::Device,
    audio_driver::Driver,
    clock::{Clock, audio_ticks, ticks},
    encoding::Encoding,
    frames::Frames,
    mf_writer::{Event, Writer},
    pcm::{BLOCK_FRAMES, CHANNELS, FRAME_BYTES, Packet, Source},
    worker::{Control, Segment},
};
use std::time::{Duration, Instant};

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

fn offer(
    source: Source,
    driver: &Driver,
    generation: u64,
    start: Instant,
    device_frame: u64,
    value: i16,
) {
    driver.queue.push(
        generation,
        source,
        Packet {
            start,
            device_frame,
            pcm: (0..BLOCK_FRAMES * CHANNELS)
                .flat_map(|_| value.to_le_bytes())
                .collect(),
        },
    );
}

fn step(
    encoding: &mut Encoding,
    clock: &Clock,
    driver: &Driver,
    segment: &mut Segment,
    when: Instant,
) {
    assert!(matches!(
        encoding.step(
            segment,
            &Device,
            Some(driver),
            clock.timeline(when),
            &Control
        ),
        Ok(true)
    ));
}

fn earliest_sample(events: &[Event], value: i16) -> Option<i64> {
    events.iter().find_map(|event| match event {
        Event::Audio { start, bytes, .. } => bytes
            .chunks_exact(FRAME_BYTES)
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
    let mut encoding = Encoding::new(writer, 2, 2);
    let mut clock = Clock::default();
    clock.resume(start);
    encoding.begin_segment(start, clock.timeline(start), Some(&audio));
    let segment = &mut Segment {
        frames: Frames,
        epoch: 1,
    };

    step(&mut encoding, &clock, &audio, segment, start);
    for time in (0..100).step_by(10) {
        offer(
            Source::Microphone,
            &audio,
            1,
            start + ms(time),
            time * 48,
            200,
        );
    }
    step(&mut encoding, &clock, &audio, segment, start + ms(100));

    let captured = |time| {
        let microphone = if time == 1_210 { 20_000 } else { 200 };
        let system = if time == 1_210 { 1_000 } else { 0 };
        offer(
            Source::Microphone,
            &audio,
            1,
            start + ms(time),
            time * 48,
            microphone,
        );
        offer(
            Source::System,
            &audio,
            1,
            start + ms(time + 5),
            7_000 + time * 48,
            system,
        );
    };

    for time in (100..1_200).step_by(10) {
        captured(time);
    }
    let before_stall = events.borrow().len();
    step(&mut encoding, &clock, &audio, segment, start + ms(1_200));
    let after_stall = events.borrow().len();
    for time in (1_200..1_250).step_by(10) {
        captured(time);
    }
    step(&mut encoding, &clock, &audio, segment, start + ms(1_250));
    for time in (1_250..1_270).step_by(10) {
        captured(time);
    }
    step(&mut encoding, &clock, &audio, segment, start + ms(1_273));
    assert!(encoding.finish(&Control).is_ok());

    let events = events.borrow();
    let catchup = &events[before_stall..after_stall];
    assert!(
        catchup
            .iter()
            .any(|event| matches!(event, Event::Gap(at) if *at == ticks(ms(60))))
    );
    assert!(
        catchup
            .iter()
            .any(|event| matches!(event, Event::Video { start, duration }
        if *start + *duration == ticks(ms(1_200))))
    );
    assert!(
        catchup
            .iter()
            .filter(|event| matches!(event, Event::Audio { .. }))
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
    let mut encoding = Encoding::new(writer, 2, 2);
    let mut clock = Clock::default();
    clock.resume(origin);
    encoding.begin_segment(origin, clock.timeline(origin), Some(&audio));
    let mut segment = Segment {
        frames: Frames,
        epoch: 1,
    };
    step(&mut encoding, &clock, &audio, &mut segment, origin);
    step(
        &mut encoding,
        &clock,
        &audio,
        &mut segment,
        origin + ms(100),
    );
    step(
        &mut encoding,
        &clock,
        &audio,
        &mut segment,
        origin + ms(1_200),
    );
    clock.pause(origin + ms(1_200));
    assert!(
        encoding
            .flush_audio(Some(&audio), clock.timeline(origin + ms(1_200)), &Control)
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
    encoding.begin_segment(resumed, clock.timeline(resumed), Some(&audio));
    step(&mut encoding, &clock, &audio, &mut segment, resumed);
    step(
        &mut encoding,
        &clock,
        &audio,
        &mut segment,
        resumed + ms(55),
    );
    assert!(
        encoding
            .flush_audio(Some(&audio), clock.timeline(resumed + ms(58)), &Control)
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
