import assert from 'node:assert/strict';
import { installMemoryKeyring } from '../../apps/agent-service/test/memory-keyring.ts';
import { startTestService } from '../../apps/agent-service/test/service-harness.ts';

export async function verifyServiceCatalog({ rootFile, url, mirrorUrl, setRelease, versions }) {
  installMemoryKeyring();
  process.env.ATD_PLUGIN_CATALOG_TUF_ROOT = rootFile;
  process.env.ATD_PLUGIN_CATALOG_TUF_URL = url;
  process.env.ATD_PLUGIN_CATALOG_TUF_MIRROR_URL = mirrorUrl;
  await setRelease(0);
  const harness = await startTestService();
  async function call(pathname, body) {
    const response = await harness.call(
      pathname,
      body === undefined
        ? {}
        : {
            method: 'POST',
            body: JSON.stringify(body),
          },
    );
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text);
  }
  try {
    const plugins = '/v1/plugins';
    const listed = await call(`${plugins}/catalog`);
    assert.deepEqual(
      listed.plugins.map(({ id }) => id),
      ['safe-commands', 'superpowers'],
    );
    for (const { id, integrity } of listed.plugins) {
      const item = await call(`${plugins}/preview`, { source: { kind: 'catalog', id } });
      assert.equal(item.resolved.integrity, integrity);
      await call(`${plugins}/install`, { previewId: item.previewId });
    }
    await setRelease(1);
    for (const [id, version] of [
      ['safe-commands', '1.0.1'],
      ['superpowers', versions[1][0]],
    ]) {
      const item = await call(`${plugins}/${id}/update/preview`, {});
      assert.equal(item.resolved.version, version);
      await call(`${plugins}/install`, { previewId: item.previewId });
    }
    const pending = await call(`${plugins}/preview`, {
      source: { kind: 'catalog', id: 'superpowers' },
    });
    await setRelease(2);
    const denied = await harness.call(`${plugins}/install`, {
      method: 'POST',
      body: JSON.stringify({ previewId: pending.previewId }),
    });
    assert.equal(denied.status, 400);
    assert.match(await denied.text(), /was not found/);
    assert.deepEqual(
      (await call(`${plugins}/catalog`)).plugins.map(({ id }) => id),
      ['safe-commands'],
    );
    await setRelease(3);
    assert.deepEqual((await call(`${plugins}/catalog`)).plugins, []);
    assert.equal((await call(`${plugins}/superpowers`)).plugin.version, versions[1][0]);
    console.log('Verified listing, install, update and withdrawal via the agent-service HTTP API');
  } finally {
    await harness.stop();
  }
}
