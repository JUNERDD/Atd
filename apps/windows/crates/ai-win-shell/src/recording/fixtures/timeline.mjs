import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = new URL('../', import.meta.url);
const include = (name, relative = name + '.rs') =>
  `#[path = ${JSON.stringify(fileURLToPath(new URL(relative, source)))}] mod ${name};`;

// Only device/COM and writer I/O are replaced. Encoding, Clock, Commands, and the
// timestamped PCM queue are compiled directly from their production Rust modules.
const fixture = `
extern crate self as tempfile;
pub struct TempPath;
mod surfaces {
    pub mod capture { pub mod texture { pub struct Device; } }
    mod recording {
        ${include('clock')}
        ${include('commands')}
        ${include('encoding')}
        ${include('pcm')}
        ${include('timeline_tests', 'fixtures/timeline.rs')}
        mod wasapi_audio { pub(super) use super::pcm::RATE; }
        mod frames {
            pub fn fit(pixels: Vec<u8>, _: u32, _: u32) -> Vec<u8> { pixels }
            pub struct Frames;
            impl Frames {
                pub fn read(&self, _: &super::super::capture::texture::Device) -> Result<Option<Vec<u8>>, ()> {
                    Ok(Some(vec![0, 10, 20, 255]))
                }
            }
        }
        mod audio_driver {
            use super::pcm::Queue;
            use std::{cell::Cell, time::Instant};
            #[derive(Default)]
            pub struct Driver {
                pub queue: Queue,
                pub active: Cell<u64>,
            }
            impl Driver {
                pub fn state(&self) -> Result<(), ()> { Ok(()) }
                pub fn generation(&self) -> u64 { self.active.get() }
                pub fn render(&self, generation: u64, at: Instant, frames: usize, bytes: &mut Vec<u8>) {
                    self.queue.render(generation, at, frames, bytes);
                }
            }
        }
        mod worker {
            pub(super) use super::commands::CANCEL;
            pub enum Failure { Encoder }
            pub enum State { Recording(()) }
            pub struct Control;
            impl Control {
                pub fn status(&self, _: State) {}
                pub fn capture_permitted(&self) -> bool { true }
                pub fn require_capture(&self) -> Result<(), Failure> { Ok(()) }
                pub fn running(&self, _: u64) -> bool { true }
                pub fn command(&self) -> u8 { 0 }
            }
            pub struct Segment {
                pub frames: super::frames::Frames,
                pub epoch: u64,
            }
            pub fn audio_error(_: ()) -> Failure { Failure::Encoder }
            pub fn screen_error(_: ()) -> Failure { Failure::Encoder }
        }
        mod keyframes {
            #[derive(Default)]
            pub struct Keyframes;
            impl Keyframes {
                pub fn encoded(&mut self, _: i64, _: u32, _: u32, _: &[u8]) {}
                pub fn stage(self, _: u32, _: u32, _: Option<Vec<u8>>, _: impl Fn() -> bool) -> Vec<crate::TempPath> {
                    vec![]
                }
            }
        }
        mod mf_writer {
            use std::{cell::RefCell, rc::Rc};
            pub(super) const TICKS_PER_SECOND: i64 = 10_000_000;
            pub(super) const FPS: u32 = 30;
            pub enum Event {
                Gap(i64),
                Audio { start: i64, duration: i64, bytes: Vec<u8> },
                Video { start: i64, duration: i64 },
            }
            #[derive(Default)]
            pub struct Writer(pub Rc<RefCell<Vec<Event>>>);
            impl Writer {
                pub fn video(&self, _: &[u8], start: i64, duration: i64) -> Result<(), ()> {
                    self.0.borrow_mut().push(Event::Video { start, duration });
                    Ok(())
                }
                pub fn audio(&self, bytes: &[u8], start: i64, duration: i64) -> Result<(), ()> {
                    self.0.borrow_mut().push(Event::Audio { start, duration, bytes: bytes.to_vec() });
                    Ok(())
                }
                pub fn audio_gap(&self, at: i64) -> Result<(), ()> {
                    self.0.borrow_mut().push(Event::Gap(at));
                    Ok(())
                }
                pub fn finish(self) -> Result<(), ()> { Ok(()) }
            }
        }
    }
}
`;

const directory = mkdtempSync(join(tmpdir(), 'atd-recording-timeline-'));
try {
  const runner = join(directory, 'timeline.rs');
  const binary = join(directory, process.platform === 'win32' ? 'timeline.exe' : 'timeline');
  writeFileSync(runner, fixture);
  const compiled = spawnSync('rustc', ['--edition', '2024', '--test', runner, '-o', binary], {
    stdio: 'inherit',
  });
  if (compiled.error) throw compiled.error;
  process.exitCode = compiled.status ?? 1;
  if (compiled.status === 0) {
    const result = spawnSync(binary, [], { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
