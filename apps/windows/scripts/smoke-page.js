// Runs in the top-level document served by smoke.mjs through the development asset relay.
void (async () => {
  const passed = [];
  let checking = 'bootstrap';
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const timeout = (promise, name) => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(name)), 10000);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  async function check(name, probe) {
    checking = name;
    if (!(await timeout(probe(), name))) throw new Error(name);
    passed.push(name);
  }

  const calls = new Map();
  const frames = new Map();
  const post = (method, params) =>
    window.chrome.webview.postMessage({ type: 'post', method, params });
  let next = 0;
  function call(method) {
    const id = ++next;
    const response = new Promise((resolve, reject) => calls.set(id, { resolve, reject }));
    window.chrome.webview.postMessage({ type: 'call', id, method, params: {} });
    return response;
  }
  function socketFrame(socketId, kind) {
    return new Promise((resolve) => frames.set(socketId + ':' + kind, resolve));
  }
  function open(socketId) {
    const opened = socketFrame(socketId, 'open');
    post('socket.open', { socketId, path: '/v1/stream' });
    return opened;
  }
  function send(socketId, value) {
    post('socket.send', { socketId, data: JSON.stringify(value) });
  }
  function frameMessage(frame, tag) {
    const waiting = new Promise((resolve) => {
      const onMessage = (event) => {
        if (event.source === frame.contentWindow && event.data === tag) {
          window.removeEventListener('message', onMessage);
          resolve(event.origin);
        }
      };
      window.addEventListener('message', onMessage);
    });
    return timeout(waiting, tag);
  }
  async function child(uri, tag) {
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts allow-forms';
    const ready = frameMessage(frame, tag);
    frame.src = uri;
    document.body.appendChild(frame);
    if ((await ready) !== 'null') throw new Error('Unexpected embedded origin');
    return frame;
  }

  try {
    await check('platform', async () => {
      const signal = Object.getOwnPropertyDescriptor(window, '__atdPlatform');
      return signal?.value === 'win32' && !signal.writable && !signal.configurable;
    });
    window.aiNative = {
      deliver(message) {
        const pending = calls.get(message.id);
        if (pending) {
          if (message.type === 'result') pending.resolve(message.value);
          else if (message.type === 'error') pending.reject(new Error(message.message));
          calls.delete(message.id);
        }
        if (message.event === 'socket.frames') {
          for (const frame of message.payload.frames) {
            const key = frame.socketId + ':' + frame.kind;
            frames.get(key)?.(frame);
            frames.delete(key);
          }
        }
      },
    };
    post('bridge.ready', {});
    await check('bridge', async () => typeof (await call('app.state')).pinned === 'boolean');
    await check('diagnostics', async () => {
      const report = await call('diagnostics.shellReport');
      const readiness = [
        ['webview2'],
        ['microphone', 'system-microphone'],
        ['uipi'],
        ['ocr_languages', 'system-language'],
        ['startup', 'system-startup'],
        ['uia'],
        ['capture'],
      ];
      return (
        readiness.every(([key, section]) => {
          const matches = report.checks.filter(({ id }) => id === 'windows.' + key);
          if (matches.length !== 1) return false;
          const [item] = matches;
          const offersSettings =
            key === 'startup' ||
            (key === 'microphone' && item.status !== 'pass') ||
            (key === 'ocr_languages' && item.reasonCode === 'language_pack_missing');
          if (offersSettings) {
            const { action, remediationCode, settingsSection } = item.remediation ?? {};
            if (
              action !== 'open_settings_section' ||
              remediationCode !== 'open_windows_settings' ||
              settingsSection !== section
            )
              return false;
          } else if ('remediation' in item) return false;
          if (key === 'startup') {
            const metrics = item.metrics.filter((metric) => metric.key === 'enabled');
            if (item.status === 'pass') {
              if (metrics.length !== 1 || !['true', 'false'].includes(metrics[0].value))
                return false;
            } else if (metrics.length > 0) return false;
          }
          return (
            ['pass', 'warn', 'fail', 'skipped'].includes(item.status) &&
            typeof item.reasonCode === 'string' &&
            Array.isArray(item.metrics)
          );
        }) && report.checks.some(({ id, status }) => id === 'windows.webview2' && status === 'pass')
      );
    });

    await check('service', async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const response = await fetch('/v1/smoke');
        if (response.status !== 503)
          return (
            response.ok &&
            (await response.json()).received === true &&
            !response.headers.has('authorization')
          );
        await delay(150);
      }
      return false;
    });
    await check(
      'unmarked-write',
      async () => (await fetch('/v1/smoke', { method: 'POST' })).status === 403,
    );
    await check('marked-write', async () => {
      const response = await fetch('/v1/smoke', {
        method: 'POST',
        headers: { 'x-ai-relay': '1' },
      });
      return response.ok && (await response.json()).received === true;
    });
    for (const code of [404, 409, 413]) {
      await check('http-' + code, async () => {
        const response = await fetch('/v1/smoke/' + code);
        return (
          response.status === code &&
          response.headers.get('x-content-type-options') === 'nosniff' &&
          response.headers.get('content-security-policy') === "sandbox; default-src 'none'" &&
          response.headers.get('content-type')?.includes('application/json') &&
          (await response.json()).status === code
        );
      });
    }
    await check('view', async () => {
      const view = await child('ai-view://view/fixture/fixture', 'view-ready');
      view.remove();
      return true;
    });

    await check('plugin-navigation', async () => {
      const plugin = (id) => 'ai-view://plugin/' + id + '/0123456789abcdef/window';
      const original = await child(plugin('fixture-a'), 'fixture-a');
      // Changing a live plugin frame's src must retain the original document. The same target
      // must work on a fresh frame. The upstream fixture counts which documents were served.
      original.src = plugin('fixture-b');
      const fresh = await child(plugin('fixture-b'), 'fixture-b');
      const answered = frameMessage(original, 'fixture-a-alive');
      original.contentWindow.postMessage('check-document', '*');
      const origin = await answered;
      const observations = await (await fetch('/fixture-observations')).json();
      original.remove();
      fresh.remove();
      return origin === 'null' && observations.a === 1 && observations.b === 1;
    });

    const id = 'smoke-stream';
    await check('socket-subscribe', async () => {
      await open(id);
      const incoming = socketFrame(id, 'message');
      send(id, { type: 'subscribe', epoch: 0, seq: 0, taskIds: ['fixture'] });
      const summary = JSON.parse((await incoming).data);
      return summary.type === 'summaries' && summary.epoch === 1 && summary.seq === 0;
    });
    await check('socket-policy', async () => {
      const closed = socketFrame(id, 'close');
      send(id, { type: 'unsupported-fixture-operation' });
      return (await closed).code === 1008;
    });
    await check('endpoint-close', async () => {
      await open('smoke-restart');
      const stopped = socketFrame('smoke-restart', 'close');
      await fetch('/fixture-disconnect');
      return (await stopped).code === 1012;
    });
    await check('service-unavailable', async () => {
      const closed = socketFrame('after-stop', 'close');
      post('socket.open', { socketId: 'after-stop', path: '/v1/stream' });
      const frame = await closed;
      return frame.code === 1011 && frame.reason.startsWith('service_not_running:');
    });
    await fetch('/smoke-report/' + passed.join(','));
  } catch {
    await fetch('/smoke-failed/' + checking);
  }
})();
