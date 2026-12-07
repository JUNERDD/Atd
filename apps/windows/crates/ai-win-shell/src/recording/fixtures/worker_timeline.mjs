import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const recording = new URL('../', import.meta.url);
const include = (name, relative = name + '.rs', visibility = '') =>
  `#[path = ${JSON.stringify(fileURLToPath(new URL(relative, recording)))}] ${visibility} mod ${name};`;

// Construct a harness around the actual Worker::start/run. Only the OS entry points,
// endpoints, source frames, storage, and media sink have synthetic implementations.
const source = `
extern crate self as windows;
extern crate self as tempfile;
extern crate self as ai_win_core;
${include('platform', 'fixtures/worker_platform.rs')}
pub use platform::{Builder, Graphics, TempPath, Win32};
mod lifecycle { pub mod sleep_guard {
    pub struct PowerRequestGuard;
    impl PowerRequestGuard {
        pub fn acquire(_: &str, _: bool) -> Result<Self, ()> { Ok(Self) }
    }
}}
mod hotkeys { #[derive(Clone, Copy, Debug, Eq, PartialEq)] pub struct Accelerator; }
mod localization {
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum Locale { English, SimplifiedChinese }
}
mod app { pub mod module_windows { pub mod overlays {
    pub struct Button { pub label: String, pub dismiss: bool, pub primary: bool }
    pub struct Card {
        pub identity: String,
        pub title: String,
        pub body: String,
        pub buttons: Vec<Button>,
        pub compact: bool,
    }
}}}
mod capabilities {
    ${include('arbiter', '../../../ai-win-core/src/capabilities/arbiter.rs', 'pub')}
    mod surfaces {
        mod capture { pub mod texture { pub use crate::platform::Device; } }
        mod hotkeys {
            pub mod keyboard_handoff { pub fn on_input_desktop() -> bool { true } }
            pub mod recording_key { pub fn label(_: crate::hotkeys::Accelerator) -> Option<String> { None } }
        }
        mod recording {
            ${include('clock')}
            ${include('commands')}
            ${include('controls')}
            ${include('encoding')}
            ${include('pcm')}
            ${include('overlays')}
            ${include('worker')}
            ${include('worker_apartment')}
            ${include('frames', 'fixtures/worker_frames.rs')}
            ${include('audio_driver', 'fixtures/worker_audio.rs')}
            ${include('mf_writer', 'fixtures/worker_sink.rs')}
            ${include('worker_tests', 'fixtures/worker_timeline.rs')}
            mod wasapi_audio {
                pub(super) use super::pcm::RATE;

                #[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
                pub struct Options { pub microphone: bool, pub system: bool }
                impl Options { pub fn any(self) -> bool { self.microphone || self.system } }

                #[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
                pub struct State { pub microphone: bool, pub system: bool, pub includes_atd: bool }
            }
            mod worker_errors {
                pub(super) fn audio_error(_: ()) -> super::worker::Failure {
                    super::worker::Failure::AudioUnavailable
                }
                pub(super) fn screen_error(_: ()) -> super::worker::Failure {
                    super::worker::Failure::SourceLost
                }
            }
            mod keyframes {
                #[derive(Default)]
                pub struct Keyframes;
                impl Keyframes {
                    pub fn encoded(&mut self, _: i64, _: u32, _: u32, _: &[u8]) {}
                    pub fn stage(
                        self, _: u32, _: u32, _: Option<Vec<u8>>, _: impl Fn() -> bool,
                    ) -> Vec<crate::TempPath> {
                        vec![]
                    }
                }
            }
        }
    }
}
`;

const directory = mkdtempSync(join(tmpdir(), 'atd-worker-timeline-'));
try {
  const runner = join(directory, 'worker.rs');
  const binary = join(directory, process.platform === 'win32' ? 'worker.exe' : 'worker');
  writeFileSync(runner, source);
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
