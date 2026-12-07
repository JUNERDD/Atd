import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { verifyChromeExtension } from '../../../../scripts/packaging/verify-app/chrome-extension-check.mjs';
import { bootstrap, productFiles } from '../../packaging/release/identity.mjs';
import { checkPackageIdentity } from './identity.mjs';
import { native } from './native.mjs';
import { filesIn, hashFile, nodePath, servicePath } from './paths.mjs';
import { requireArchitecture } from './pe.mjs';
import { checkSignatures } from './signatures.mjs';

const extension = {
  release: 'lcjihbdaipfphmofnhlocknjpnocbjbf',
  debug: 'eolengaocpdgjapbjdfpfcokjpgjaedi',
};

const present = async (file) => (await stat(file, { throwIfNoEntry: false }))?.isFile();
const buildInfoPath = path.join(servicePath, 'build-info.json');

function checkDriver(layout, env) {
  const driver = path.join(layout, 'atd-computer-driver.exe');
  const body = Buffer.from(
    JSON.stringify({
      id: 1,
      request: { type: 'hello', payload: { clientProtocolVersion: 2 } },
    }),
  );
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(body.length);
  const out = native(driver, [], env, { input: Buffer.concat([prefix, body]), encoding: 'buffer' });
  const frames = [];
  for (let offset = 0; offset < out.stdout.length;) {
    assert.ok(offset + 4 <= out.stdout.length, 'Incomplete driver frame');
    const length = out.stdout.readUInt32BE(offset);
    assert.ok(
      length > 0 && offset + 4 + length <= out.stdout.length,
      'Invalid driver frame length',
    );
    frames.push(JSON.parse(out.stdout.subarray(offset + 4, offset + 4 + length).toString('utf8')));
    offset += 4 + length;
  }
  const [event, response] = frames;
  assert.equal(frames.length, 2, 'Driver must emit readiness and exactly one response');
  assert.equal(event.kind, 'event');
  assert.equal(event.event.type, 'ready');
  assert.equal(event.event.payload.protocolVersion, 2);
  assert.equal(response.kind, 'response');
  assert.equal(response.response.id, 1);
  assert.deepEqual(response.response.result, { type: 'hello', payload: event.event.payload });
  console.log('Computer driver emitted protocol v2 readiness and answered hello (exit 0).');
}

async function checkCompanions({ layout, flavor, env }) {
  const launcher = path.join(layout, 'bin', 'atd.exe');
  const cli = native(launcher, ['plugin', '--version', '--json'], env);
  const build = JSON.parse(cli.stdout);
  const { buildId } = JSON.parse(await readFile(path.join(layout, buildInfoPath), 'utf8'));
  assert.equal(build.build, flavor === 'release' ? buildId : 'development');
  assert.match(build.hostApi, /^\d+\.\d+\.\d+$/);
  console.log(`atd.exe plugin --version --json: ${cli.stdout.trim()} (exit 0).`);
  checkDriver(layout, env);

  // Native Messaging's no-listener case must run in a disposable account where Atd is stopped.
  const chromeHost = path.join(layout, 'atd-chrome-host.exe');
  const noArgs = native(chromeHost, [], env, { exit: 64 });
  assert.match(noArgs.stderr, /expected the caller origin/);
  const origin = `chrome-extension://${extension[flavor]}/`;
  const noListener = native(chromeHost, [origin], env, { exit: 69 });
  assert.match(noListener.stderr, /Atd is not listening/);
  console.log(
    `Chrome host (64): ${noArgs.stderr.trim()}\nChrome host (69): ${noListener.stderr.trim()}`,
  );
}

async function checkWebView(layout) {
  if (await present(path.join(layout, 'WebView2Loader.dll'))) {
    console.log('WebView2Loader.dll is present.');
    return;
  }
  // MSVC's static WebView2 loader carries the UTF-16 DLL name it loads from the runtime.
  const pe = await readFile(path.join(layout, 'Atd.exe'));
  if (!pe.includes(Buffer.from('EmbeddedBrowserWebView.dll', 'utf16le')))
    throw new Error('Atd.exe has no WebView2 static loader markers or companion DLL.');
  console.log('Atd.exe contains the MSVC static WebView2 loader.');
}

export async function verifyApp({
  layout,
  arch,
  flavor,
  env,
  temp,
  base,
  explorer,
  widgets,
  signer,
  installer,
}) {
  const required =
    flavor === 'release'
      ? productFiles
      : productFiles.filter((name) => name !== 'atd-install-integration.exe');
  const product = required.map((name) => path.join(layout, name));
  for (const file of product) await requireArchitecture(file, arch);
  const localBrowser = path.join(layout, bootstrap);
  const bundledBootstrap = await present(localBrowser);
  if (signer && flavor === 'release' && !bundledBootstrap)
    throw new Error('The production layout lacks the Microsoft WebView2 bootstrapper.');
  const images = await filesIn(layout, (name) => /\.(exe|dll|node)$/i.test(name));
  for (const file of images) {
    // Microsoft's Evergreen bootstrapper is x86 on both Windows architectures.
    if (path.relative(file, localBrowser) === '') await requireArchitecture(file, 'x86', arch);
    else await requireArchitecture(file, arch);
  }
  let signerSubject;
  if (signer) {
    const pinnedNode = path.join(layout, nodePath);
    const vendor = [pinnedNode, ...(bundledBootstrap ? [localBrowser] : [])];
    const generated = ['Squirrel.exe', 'Atd_ExecutionStub.exe'].map((file) =>
      path.join(layout, file),
    );
    for (const file of generated) if (await present(file)) product.push(file);
    const signingSet = [
      ...product,
      base,
      ...(explorer ? [explorer] : []),
      ...(installer ? [installer] : []),
    ];
    const other = images.filter((file) => !vendor.includes(file) && !product.includes(file));
    signerSubject = await checkSignatures({
      product: signingSet,
      vendor,
      other,
      signer,
      flavor,
      env,
    });
    if (bundledBootstrap) {
      const leaf = await hashFile(localBrowser);
      const integration = await readFile(path.join(layout, 'atd-install-integration.exe'));
      if (!integration.includes(Buffer.from(leaf)))
        throw new Error(
          'The install integration binary does not pin the final WebView2 bootstrapper.',
        );
    }
  }
  await checkPackageIdentity({
    layout,
    arch,
    flavor,
    env,
    temp,
    base,
    explorer,
    widgets,
    signerSubject,
  });
  if (flavor === 'release') {
    if (!(await present(path.join(layout, 'resources', 'renderer', 'index.html'))))
      throw new Error('The packaged renderer index is missing.');
    await verifyChromeExtension({
      resources: path.join(layout, 'resources'),
      info: { AtdChromeExtensionID: extension.release },
      infoFile: 'atd-chrome-host.exe release origin',
    });
  }
  await checkWebView(layout);
  await checkCompanions({ layout, flavor, env });
}
