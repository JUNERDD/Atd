use super::{
    clock::ticks,
    wasapi_audio::Options,
    worker::{State, Worker},
};
use crate::{
    Graphics::Capture::GraphicsCaptureItem,
    capabilities::arbiter::{DeviceArbiter, DeviceResource},
    platform::{Event, Media},
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};

const WAIT: Duration = Duration::from_secs(5);

struct Fixture {
    worker: Worker,
    media: Arc<Media>,
    events: Receiver<Event>,
    release: Option<Sender<()>>,
}

impl Fixture {
    fn start(block_first_video: bool) -> Self {
        let (events, receive) = mpsc::channel();
        let (release, gate) = mpsc::channel();
        let media = Arc::new(Media {
            events,
            first_gate: Mutex::new(block_first_video.then_some(gate)),
            sources: AtomicU8::new(0),
        });
        let resources = DeviceArbiter::default();
        let worker = Worker::start(
            GraphicsCaptureItem(media.clone()),
            Options {
                microphone: true,
                system: false,
            },
            resources.claim(&[DeviceResource::ScreenCapture]).unwrap(),
            Some(resources.claim(&[DeviceResource::Microphone]).unwrap()),
            Arc::new(|| {}),
            Arc::new(AtomicBool::new(true)),
        )
        .unwrap();
        Self {
            worker,
            media,
            events: receive,
            release: Some(release),
        }
    }

    fn first_frame(&self) -> Instant {
        assert!(matches!(
            self.events.recv_timeout(WAIT).unwrap(),
            Event::Video {
                source: 1,
                pts: 0,
                ..
            }
        ));
        assert!(self.worker.did_start());
        Instant::now()
    }

    fn release_sink(&mut self) {
        self.release.take().unwrap().send(()).unwrap();
    }

    fn next_matching(&self, matches: impl Fn(&Event) -> bool) -> Event {
        let deadline = Instant::now() + WAIT;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let event = self.events.recv_timeout(remaining).unwrap();
            if matches(&event) {
                return event;
            }
        }
    }

    fn next_picture(&self, next_source: u8) -> i64 {
        let Event::Video { pts, .. } = self.next_matching(
            |event| matches!(event, Event::Video { source, .. } if *source == next_source),
        ) else {
            unreachable!()
        };
        pts
    }

    fn wait_for_pause(&self) {
        let deadline = Instant::now() + WAIT;
        while self.worker.state() != State::Paused {
            assert!(
                Instant::now() < deadline,
                "The worker did not acknowledge the pause"
            );
            thread::sleep(Duration::from_millis(2));
        }
    }

    fn finish(&self) -> Vec<Event> {
        let output = self
            .worker
            .outcome
            .recv_timeout(WAIT)
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(output.keyframes.is_empty());
        assert_eq!(
            std::path::Path::new("synthetic-recording.mp4"),
            &*output.video
        );
        self.events.try_iter().collect()
    }
}

fn delay_until(at: Instant) {
    loop {
        let remaining = at.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return;
        }
        thread::sleep(remaining);
    }
}

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

#[test]
fn busy_sink_reopens_at_the_accepted_resume_time_and_pcm_stays_in_its_own_epoch() {
    let mut run = Fixture::start(true);
    let start = run.first_frame();
    delay_until(start + ms(105));
    let pause = Instant::now();
    run.worker.pause(true);
    delay_until(pause + ms(100));
    let resume = Instant::now();
    run.worker.pause(false);
    delay_until(resume + ms(1_101));
    let released = Instant::now();
    run.release_sink();

    let expected = ticks(pause.duration_since(start) + released.duration_since(resume));
    let next = run.next_picture(2);
    assert!(
        next >= expected - ticks(ms(40)),
        "new frame at {next} instead of {expected}"
    );
    assert!(
        next < expected + ticks(ms(120)),
        "new frame at {next} instead of {expected}"
    );
    let Event::Audio { pts, markers, .. } =
        run.next_matching(|event| matches!(event, Event::Audio { markers, .. } if markers[1]))
    else {
        unreachable!()
    };
    assert!(
        !markers[0],
        "old samples must not enter the resumed segment"
    );
    assert!(pts >= next);
    run.worker.stop();
    run.finish();
}

#[test]
fn acknowledged_pause_stops_the_clock_and_normal_resume_continues_from_that_position() {
    let run = Fixture::start(false);
    let start = run.first_frame();
    delay_until(start + ms(90));
    let paused = Instant::now();
    run.worker.pause(true);
    run.wait_for_pause();
    delay_until(paused + ms(300));
    run.worker.pause(false);

    let expected = ticks(paused.duration_since(start));
    let pts = run.next_picture(2);
    assert!(
        pts >= expected - ticks(ms(30)),
        "second segment starts early at {pts}"
    );
    assert!(
        pts < expected + ticks(ms(130)),
        "pause wall time entered PTS {pts}"
    );
    run.worker.stop();
    run.finish();
}

#[test]
fn stop_while_sink_is_blocked_preserves_total_active_duration_and_does_not_reopen() {
    let mut run = Fixture::start(true);
    let start = run.first_frame();
    delay_until(start + ms(55));
    let paused = Instant::now();
    run.worker.pause(true);
    run.worker.pause(true);
    delay_until(paused + ms(70));
    let resumed = Instant::now();
    run.worker.pause(false);
    delay_until(resumed + ms(113));
    let stopped = Instant::now();
    run.worker.stop();
    assert_eq!(run.worker.state(), State::Finishing);
    run.worker.pause(false);
    delay_until(stopped + ms(70));
    run.release_sink();

    let events = run.finish();
    let end = events
        .iter()
        .filter_map(|event| {
            if let Event::Video {
                source,
                pts,
                duration,
            } = event
            {
                assert_eq!(*source, 1, "a stop never opens or samples a new source");
                Some(pts + duration)
            } else {
                None
            }
        })
        .max()
        .expect("a delayed stop retains the terminal video timestamp");
    let expected = ticks(paused.duration_since(start) + stopped.duration_since(resumed));
    assert!(
        (end - expected).abs() < ticks(ms(45)),
        "video end: {end}, expected {expected}"
    );
    assert_eq!(run.media.sources.load(Ordering::Relaxed), 1);

    for event in events {
        if let Event::Audio {
            pts,
            duration,
            markers,
        } = event
        {
            assert!(!markers[1]);
            assert!(pts + duration <= ticks(paused.duration_since(start) + ms(6)));
        }
    }
}
