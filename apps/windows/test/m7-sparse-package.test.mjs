import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  developmentPublisher,
  explorerClass,
  manifest,
  microsoftPublisher,
  releaseToast,
  stageSparseAssets,
  widgetClass,
} from '../packaging/sparse-msix/manifest.mjs';

const source = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const shell = '../crates/ai-win-shell';
const options = { arch: 'x64', version: '42.1.0.0' };
const profiles = {
  debug: developmentPublisher,
  release: 'CN=Atd & Partners, O="Release Fixture"',
};

for (const [profile, publisher] of Object.entries(profiles)) {
  test(`${profile} sparse identity matches the three PE consumers and capture capability namespaces`, async () => {
    const base = await manifest({ ...options, profile, publisher });
    const pe = await source('../packaging/sparse-msix/pe-identity.rs');
    assert.equal(developmentPublisher, 'CN=Atd Windows Local Development');
    assert.ok(pe.includes(developmentPublisher));
    assert.match(
      base,
      new RegExp(`<Identity Name="com\\.junerdd\\.ai${profile === 'debug' ? '\\.dev' : ''}"`),
    );
    assert.match(base, /MinVersion="10.0.19044.0"/);
    assert.doesNotMatch(base, /FileExplorerContextMenus>/);
    assert.doesNotMatch(base, /com.microsoft.windows.widgets/);
    if (profile === 'release')
      assert.match(base, /CN=Atd &amp; Partners, O=&quot;Release Fixture&quot;/);
    for (const [crate, id, executable] of [
      ['ai-win-shell', 'Atd', 'Atd.exe'],
      ['ai-win-driver', 'ComputerDriver', 'atd-computer-driver.exe'],
      ['ai-win-sandbox-helper', 'SandboxHelper', 'atd-sandbox-helper.exe'],
    ]) {
      assert.match(
        base,
        new RegExp(`<Application Id="${id}" Executable="${executable.replace('.', '\\.')}([^"])*"`),
      );
      assert.match(
        await source(`../crates/${crate}/build.rs`),
        new RegExp(`pe_identity::attributes\\("${id}"\\)`),
      );
    }
    assert.match(base, /<uap6:Capability Name="graphicsCapture"\s*\/>/);
    assert.match(base, /<uap11:Capability Name="graphicsCaptureProgrammatic"\s*\/>/);
    assert.match(base, /<uap11:Capability Name="graphicsCaptureWithoutBorder"\s*\/>/);
    assert.match(await source(`${shell}/Atd.manifest`), /PerMonitorV2/);
  });

  test(`${profile} Explorer CLSID and Toast registrations match their actual handlers`, async () => {
    const document = await manifest({ ...options, profile, publisher, explorer: true });
    const explorerFactory = await source('../crates/ai-win-explorer-ext/src/factory.rs');
    assert.ok(explorerFactory.includes(explorerClass[profile].toLowerCase().replaceAll('-', '_')));
    assert.match(document, /MinVersion="10.0.22621.0"/);
    assert.match(document, /xmlns:desktop10="[^"]+\/desktop\/windows10\/10"/);
    for (const type of ['\\*', 'Directory']) {
      assert.match(
        document,
        new RegExp(
          `<desktop10:ItemType Type="${type}"><desktop10:Verb[^>]+Clsid="${explorerClass[profile]}"`,
        ),
      );
    }
    assert.match(
      document,
      new RegExp(`<com:Class Id="${explorerClass[profile]}" Path="atd_explorer_ext\\.dll"`),
    );
    const toastOwner = await source(`${shell}/src/notifications/identity.rs`);
    assert.ok(toastOwner.includes(releaseToast.toLowerCase().replaceAll('-', '_')));
    if (profile === 'debug') {
      assert.doesNotMatch(document, /toastNotificationActivation/i);
      assert.ok(!document.includes(releaseToast));
      assert.match(toastOwner, /if cfg!\(debug_assertions\)\s*\{\s*return None;/);
    } else {
      assert.match(document, new RegExp(`ToastActivatorCLSID="${releaseToast}"`));
      assert.match(
        document,
        new RegExp(
          `<com:ExeServer Executable="Atd.exe" Arguments="-Embedding"[^>]*>\\s*<com:Class Id="${releaseToast}"`,
        ),
      );
    }
  });
}

test('Board registration is explicit and binds the real feature-gated COM class', async () => {
  const request = {
    ...options,
    profile: 'debug',
    publisher: developmentPublisher,
    widgets: true,
    explorer: true,
  };
  await assert.rejects(manifest(request), /Windows App SDK framework/);
  const xml = await manifest({
    ...request,
    widgetDependency: {
      name: 'Microsoft.WindowsAppRuntime.2',
      publisher: microsoftPublisher,
      version: '2.0.0.0',
      arch: 'x64',
    },
  });
  assert.match(xml, /com.microsoft.windows.widgets/);
  assert.match(xml, /Arguments="--widget-board"/);
  assert.match(xml, new RegExp(`ClassId="${widgetClass.debug}"`));
  assert.match(xml, /Screenshot Path="Assets\\WidgetPreview.png"/);
  const factory = await source(`${shell}/src/widgets/board_provider/factory.rs`);
  assert.ok(factory.includes(widgetClass.debug.toLowerCase().replaceAll('-', '_')));
  assert.match(factory, /CoRegisterClassObject\(&CLASS/);
  assert.match(await source(`${shell}/Cargo.toml`), /win11-widgets-board = \[\]/);
});

test('Explorer selection and power keep their real capability and lifecycle owners', async () => {
  const registration = await source(`${shell}/src/lifecycle/explorer_sparse.rs`);
  assert.doesNotMatch(registration, /UniversalApiContract|IsApiContractPresent/);
  assert.match(registration, /AddPackageByUriAsync/);
  assert.match(registration, /CoCreateInstance::<_, IExplorerCommand>/);
  assert.match(registration, /EffectiveExternalPath/);
  assert.match(registration, /manifest::installed_kind/);
  assert.match(registration, /explorer_policy::confirm/);
  const recording = await source(`${shell}/src/recording/worker.rs`);
  assert.match(recording, /PowerRequestGuard::acquire\("Atd screen recording", true\)/);
  assert.match(recording, /active\.take\(\)/);
  assert.match(recording, /drop\(active\)/);
  const lifecycle = await source(`${shell}/src/lifecycle/system_activity.rs`);
  assert.match(lifecycle, /"\/v1\/status"/);
  assert.match(lifecycle, /status\["activeRuns"\]/);
  assert.match(lifecycle, /PowerRequestGuard::acquire\("Atd active tasks", true\)/);
  assert.match(lifecycle, /self\.sleep_request\.borrow_mut\(\)\.take\(\)/);
  assert.match(lifecycle, /"\/v1\/system-activity"/);
});

test('staged Atd layout carries the manifest images and omits the preview for default packages', async (t) => {
  const layout = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-m7-assets-'));
  t.after(() => rm(layout, { recursive: true, force: true }));
  const icon = new URL(
    '../../../packages/ui/src/assets/brands/atd/app-icon-dev.png',
    import.meta.url,
  );
  const pickerImage = path.join(layout, 'canonical-picker-fixture.png');
  const preview = await readFile(
    new URL('../../../packages/ui/src/assets/brands/atd/symbol-dev.png', import.meta.url),
  );
  await writeFile(pickerImage, preview);
  await stageSparseAssets({ layout, icon, widgets: true, pickerImage });
  assert.deepEqual(await readFile(path.join(layout, 'Assets', 'Logo.png')), await readFile(icon));
  assert.deepEqual(await readFile(path.join(layout, 'Assets', 'WidgetPreview.png')), preview);
  await stageSparseAssets({ layout, icon, widgets: false });
  await assert.rejects(readFile(path.join(layout, 'Assets', 'WidgetPreview.png')), {
    code: 'ENOENT',
  });
  await assert.rejects(
    stageSparseAssets({ layout, icon, widgets: true }),
    /canonical Widgets Board/,
  );
});
