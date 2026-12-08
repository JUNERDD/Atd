import assert from 'node:assert/strict';

export function createWindowsSurfaceMediaScenarios(base, appearance) {
  async function verifyVideoRetention({ page, post }) {
    await post({
      ...base,
      identity: 'result-lightbox',
      generation: 4,
      media: { kind: 'video', zoomPercent: 100 },
      buttons: [{ label: 'Close', dismiss: true }],
    });
    await page.locator('video').evaluate(async (video) => {
      const canvas = document.createElement('canvas');
      const painter = canvas.getContext('2d');
      const stream = canvas.captureStream(24);
      const timer = setInterval(() => {
        painter.fillStyle = '#395acb';
        painter.fillRect(0, 0, canvas.width, canvas.height);
      }, 30);
      video.removeAttribute('src');
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      window.overlayFixtureVideo = { video, stream, timer };
    });
    await page.waitForFunction(() => window.overlayFixtureVideo.video.currentTime > 0);
    await post(appearance(4, true, true));
    await page.setViewportSize({ width: 360, height: 265 });
    assert(
      await page.locator('video').evaluate((node) => {
        const { video, stream, timer } = window.overlayFixtureVideo;
        const retained =
          node === video && node.srcObject === stream && !node.paused && node.currentTime > 0;
        clearInterval(timer);
        stream.getTracks().forEach((track) => track.stop());
        return retained;
      }),
    );
  }

  async function verifyDelayedImageMedia({ page, origin, post }) {
    await page.setViewportSize({ width: 460, height: 280 });
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      return canvas.toDataURL().split(',')[1];
    });
    const resource = `${origin}/media`;
    for (const [generation, valid] of [
      [14, true],
      [15, false],
    ]) {
      await page.reload();
      await page.waitForFunction(() => window.chrome.webview.events.some((event) => event.ready));
      const { promise: request, resolve: resolveRequest, reject } = Promise.withResolvers();
      const deadline = setTimeout(() => reject(new Error(`Missing media for ${generation}`)), 5000);
      await page.route(resource, resolveRequest);
      await post({
        ...base,
        identity: `delayed-image-${generation}`,
        generation,
        media: { kind: 'image', zoomPercent: 100 },
        buttons: [{ label: 'Close', dismiss: true }],
      });
      const route = await request;
      clearTimeout(deadline);
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      const painted = () =>
        page.evaluate(
          (id) => window.chrome.webview.events.some((e) => e.painted === id),
          generation,
        );
      assert.equal(await painted(), false);
      await route.fulfill({
        contentType: 'image/png',
        body: valid ? Buffer.from(png, 'base64') : Buffer.from('invalid'),
      });
      await page.waitForFunction(
        ({ id, key }) => window.chrome.webview.events.some((event) => event[key] === id),
        { id: generation, key: valid ? 'painted' : 'mediaFailed' },
      );
      assert.equal(await painted(), valid);
      await page.unroute(resource);
    }
  }

  return { verifyVideoRetention, verifyDelayedImageMedia };
}
