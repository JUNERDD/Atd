import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const editor = new URL('../', import.meta.url);
const shellSource = new URL('../../', editor);
const repository = fileURLToPath(new URL('../../../../../', shellSource));
const testModules = {
  recognition: new URL('recognition.rs', editor),
  sensitive: new URL('sensitive.rs', editor),
  text_intent: new URL('text_intent.rs', editor),
  history: new URL('history.rs', editor),
  raster: new URL('raster.rs', editor),
  render: new URL('render.rs', editor),
  review: new URL('review.rs', editor),
  countdown: new URL('recording/countdown.rs', shellSource),
  activation_wait: new URL('recording/activation_wait.rs', shellSource),
  release_model: new URL('../../ai-win-core/src/hotkeys/release_model.rs', shellSource),
};
function moduleFromShell(name, path) {
  return `#[path = ${JSON.stringify(fileURLToPath(new URL(path, shellSource)))}] mod ${name};`;
}

const declarations = Object.entries(testModules)
  .map(([name, url]) => `#[path = ${JSON.stringify(fileURLToPath(url))}] mod ${name};`)
  .join('\n');

// These same production modules also run under Cargo on Windows. The temporary crate supplies
// the plain image/word DTOs and rejects any attempt to invoke native text rendering.
const source = `
mod capabilities {
    pub mod surfaces {
        mod selection {
            ${moduleFromShell('edit_position', 'selection/write_target/position.rs')}
        }
        mod recording {
            mod mf_writer { pub(super) const TICKS_PER_SECOND: i64 = 10_000_000; }
            mod wasapi_audio { pub(super) const RATE: u32 = 48_000; }
            ${moduleFromShell('clock', 'recording/clock.rs')}
            ${moduleFromShell('endpoint_permit', 'recording/endpoint_permit.rs')}
        }
        ${moduleFromShell('clipboard_version', 'selection/clipboard_version.rs')}
        ${moduleFromShell('bounded_io', 'selection/promised_drop/bounded_io.rs')}
        ${moduleFromShell('tray_model', 'tray/model.rs')}
        ${moduleFromShell('invocation', 'notifications/invocation.rs')}
        ${moduleFromShell('first_paint', 'app/module_windows/capture_delivery/first_paint.rs')}
        ${moduleFromShell('media_range', 'app/module_windows/overlays/media/range.rs')}
        pub mod capture {
            mod attachment {
                ${moduleFromShell('format', 'capture/attachment/format.rs')}
            }
            // Windows also builds this module's native auto-scroll integration under Cargo.
            #[cfg(not(windows))]
            ${moduleFromShell('long_screenshot', 'capture/long_screenshot/mod.rs')}
            mod picker {
                ${moduleFromShell('area', 'capture/picker/area.rs')}
                mod elements {
                    const CHANGED: &str = "The selected foreground window changed.";
                    const UNSUPPORTED: &str = "Windows cannot verify controls on this capture source.";
                    ${moduleFromShell('evidence', 'capture/picker/elements/evidence.rs')}
                }
            }
            pub mod texture {
                pub struct Pixels {
                    pub width: u32,
                    pub height: u32,
                    pub bgra: Vec<u8>,
                }
            }
            pub mod ocr {
                pub struct Word {
                    pub text: String,
                    pub x: f32,
                    pub y: f32,
                    pub width: f32,
                    pub height: f32,
                }
            }
            mod editor {
                mod text {
                    use super::super::texture::Pixels;
                    use super::history::{Point, Region, Style};

                    #[derive(Clone, Copy)]
                    pub(super) enum Font { Ui }

                    pub(super) fn draw(
                        _: &mut Pixels, _: Point, _: &str, _: Style,
                    ) -> Result<(), String> {
                        panic!("native point text is outside the portable fixtures")
                    }

                    pub(super) fn draw_in(
                        _: &mut Pixels, _: Region, _: &str, _: Style,
                    ) -> Result<(), String> {
                        panic!("native region text is outside the portable fixtures")
                    }
                }
                ${declarations}
            }
        }
    }
}
`;

const temp = mkdtempSync(join(tmpdir(), 'atd-windows-m5-pure-tests-'));
try {
  const runner = join(temp, 'runner.rs');
  const binary = join(temp, process.platform === 'win32' ? 'm5-tests.exe' : 'm5-tests');
  writeFileSync(runner, source);
  const compile = spawnSync('rustc', ['--edition', '2024', '--test', runner, '-o', binary], {
    cwd: repository,
    stdio: 'inherit',
  });
  if (compile.error) throw compile.error;
  process.exitCode = compile.status ?? 1;
  if (compile.status === 0) {
    const tests = spawnSync(binary, [], { cwd: repository, stdio: 'inherit' });
    if (tests.error) throw tests.error;
    process.exitCode = tests.status ?? 1;
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
