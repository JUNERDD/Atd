// WPS COM is synthetic. The add-in JS, authenticated loopback transport and Rust parser are real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const workspace = process.cwd();
const agent = path.join(workspace, 'apps/agent-service');
const root = path.join(agent, 'addons/wps-selection');
const parser = path.join(workspace, 'apps/windows/crates/ai-win-shell/src/selection/wps_sample.rs');
const { WpsSelectionTransport } = await import(
  pathToFileURL(path.join(agent, 'dist/wps-selection/transport.js'))
);

async function sampleWire(scratch) {
  const transport = await WpsSelectionTransport.open(path.join(scratch, 'service'), {
    index: path.join(root, 'index.html'),
    script: path.join(root, 'main.js'),
    ribbon: path.join(root, 'ribbon.xml'),
  });
  const abort = new AbortController();
  const handlers = new Map();
  const window = { addEventListener() {} };
  const controls = {};
  let post = Promise.resolve();
  const original = { Caption: 'Fixture workbook', Hwnd: -2147483601 };
  const app = {
    ActiveWindow: original,
    Selection: { Worksheet: { UsedRange: {} } },
    Intersect: () => ({}),
    WorksheetFunction: { CountA: () => 1 },
    ApiEvent: {
      AddApiEventListener: (name, handler) => handlers.set(name, handler),
      RemoveApiEventListener: (name) => handlers.delete(name),
    },
  };
  try {
    const options = { signal: AbortSignal.timeout(3000) };
    const html = await (await fetch(transport.url + 'index.html', options)).text();
    const script = await (await fetch(transport.url + 'main.js', options)).text();
    const revision = /atd-selection-revision" content="([a-f0-9]{64})"/.exec(html)?.[1];
    assert.ok(revision);
    runInNewContext(
      script,
      {
        Application: app,
        Date,
        Math,
        Number,
        URL,
        window,
        setTimeout,
        clearTimeout,
        document: {
          currentScript: { src: transport.url + 'main.js' },
          querySelector: () => ({ content: revision }),
        },
        EventSource: class {
          constructor(url) {
            controls.url = url;
            return controls;
          }
        },
        XMLHttpRequest: class {
          open(method, url) {
            assert.equal(method, 'POST');
            this.url = url;
          }
          setRequestHeader() {}
          abort() {}
          send(body) {
            post = fetch(this.url, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body,
              signal: AbortSignal.timeout(3000),
            }).then(async (res) => {
              assert.equal(res.status, 204);
              await res.arrayBuffer();
              this.onloadend?.();
            });
          }
        },
      },
      { timeout: 1000 },
    );
    assert.equal(window.OnAtdSelectionLoad(), true);
    const response = await fetch(controls.url, {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
    });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    let frames = '';
    const decoder = new TextDecoder();
    const exposeControl = async () => {
      while (!frames.includes('\n\n')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        frames += decoder.decode(chunk.value, { stream: true });
      }
      const separator = frames.indexOf('\n\n');
      const frame = frames.slice(0, separator).trim();
      frames = frames.slice(separator + 2);
      assert.ok(frame.startsWith('data: '));
      controls.onmessage({ data: frame.slice('data: '.length) });
    };
    await exposeControl();
    const since = Date.now() - 10;
    handlers.get('SheetSelectionChange')();
    const request = async () => {
      const pending = transport.snapshot(since);
      await exposeControl();
      const event = await pending;
      await post;
      assert.ok(event);
      return {
        installed: true,
        connected: transport.connected,
        sampled: true,
        error: null,
        ...event,
      };
    };
    const first = await request();
    const second = await request();
    assert.equal(first.event.windowHandle, 0x8000002f);
    assert.equal(second.event.hasContent, true);
    assert.notEqual(first.requestId, second.requestId);
    app.ActiveWindow = { Caption: original.Caption, Hwnd: 77 };
    const switched = await request();
    assert.equal(switched.event.windowHandle, undefined);
    assert.equal(switched.event.hasContent, false);
    return { since, now: Date.now(), first, second, switched };
  } finally {
    abort.abort();
    await transport.close();
  }
}

function cargo(scratch, command) {
  const manifest = path.join(scratch, 'Cargo.toml');
  const result = spawnSync('cargo', [...command, '--offline', '--manifest-path', manifest], {
    stdio: 'inherit',
    timeout: 60000,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: path.join(scratch, 'target'),
      CARGO_BUILD_BUILD_DIR: path.join(scratch, 'build'),
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
}

test(
  'the real WPS wire is admitted by the Rust window-bound consumer',
  { timeout: 90000 },
  async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), 'atd-wps-composite-'));
    try {
      await writeFile(path.join(scratch, 'wps.json'), JSON.stringify(await sampleWire(scratch)));
      await writeFile(
        path.join(scratch, 'Cargo.toml'),
        [
          '[package]',
          'name = "wps-wire-fixture"',
          'version = "0.0.0"',
          'edition = "2024"',
          '[dev-dependencies]',
          'serde_json = "=1.0.154"',
          '[lib]',
          'path = "fixture.rs"',
          '[workspace]',
          '',
        ].join('\n'),
      );
      const rustPath = JSON.stringify(parser.replaceAll('\\', '/'));
      await writeFile(
        path.join(scratch, 'fixture.rs'),
        `
#![cfg(test)]
#[path = ${rustPath}] mod wps_sample;
#[test]
fn rust_revalidates_the_real_addin_samples() {
    let payload: serde_json::Value = serde_json::from_str(include_str!("wps.json")).unwrap();
    let since = payload["since"].as_u64().unwrap();
    let now = payload["now"].as_u64().unwrap();
    let first = wps_sample::parse_sample(&payload["first"], 0x8000002f, since, now).unwrap();
    let second = wps_sample::parse_sample(&payload["second"], 0x8000002f, since, now).unwrap();
    assert!(first.has_content() && first.unchanged(&second));
    assert!(first.remaining_ms(now) > 0);
    assert!(wps_sample::parse_sample(&payload["first"], 77, since, now).is_none());
    assert!(wps_sample::parse_sample(&payload["switched"], 0x8000002f, since, now).is_none());
    assert!(wps_sample::parse_sample(&payload["first"], 0x8000002f, since, now + 2001).is_none());
}
`,
      );
      cargo(scratch, ['generate-lockfile']);
      cargo(scratch, ['test', '--locked']);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
