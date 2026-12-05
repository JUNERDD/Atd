/*
 * Plugin surface runtime, inlined at the start of the <head> of every embedded plugin document
 * (plugins/surfaces/assemble.ts), before the plugin's own scripts. It defines `window.atd` and
 * talks to the renderer page that frames it over postMessage (JSON-RPC 2.0). Method names, limits
 * and payload shapes mirror packages/agent-contracts/src/plugin-surface-protocol.ts and
 * view-protocol.ts, their source of truth; a document cannot import them, so change them together.
 * The SDK's `PluginSurfaceAtd` type (packages/app-kit) documents this API for plugin authors.
 * The host names the plugin, the surface and the task a message goes to; nothing here can.
 */
(() => {
  'use strict';

  const PROTOCOL_VERSION = '2026-01-26'; // VIEW_PROTOCOL_VERSION
  const Method = {
    initialize: 'ui/initialize',
    initialized: 'ui/notifications/initialized',
    hostContextChanged: 'ui/notifications/host-context-changed',
    error: 'atd/notifications/error',
    data: 'atd/plugin/data',
    subscribe: 'atd/plugin/subscribe',
    invoke: 'atd/plugin/invoke',
    send: 'atd/plugin/send',
    resize: 'atd/plugin/resize',
    openLink: 'atd/plugin/open-link',
    close: 'atd/plugin/close',
    message: 'atd/plugin/message',
  };
  const CHANNELS_MAX = 16; // PLUGIN_SURFACE_CHANNELS_MAX
  const CHANNEL = /^[A-Za-z0-9_.:-]{1,64}$/; // AppEventChannelSchema
  const MESSAGE_MAX = 10_000; // VIEW_MESSAGE_MAX
  const ERROR_TEXT_MAX = 2000;
  const ERROR_REPORTS_MAX = 5;
  const HANDSHAKE_TIMEOUT_MS = 15_000;
  const LOCALE = /^[a-z]{2,8}(-[a-z0-9]{1,8}){0,3}$/i;

  const root = document.documentElement;
  const host = window.parent;
  const pending = new Map();
  const outbox = [];
  const dataListeners = new Set();
  const channels = new Map(); // channel -> { seq, data, listeners: Set }
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  let isReady = false;
  let identity = null;
  let capabilities = { openLinks: false, message: false };
  let data = null;
  let dataSeq = -1;
  let nextId = 1;
  let errorReports = 0;
  let reportedHeight = -1;
  let theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  let locale = root.lang || 'en';
  let tokens = {};

  root.dataset.platform = 'macos';
  root.dataset.surface = document.currentScript?.dataset.atdSurface ?? '';

  function applyContext(context) {
    const previous = `${theme} ${locale} ${JSON.stringify(tokens)}`;
    if (context?.theme === 'light' || context?.theme === 'dark') theme = context.theme;
    if (typeof context?.locale === 'string' && LOCALE.test(context.locale)) locale = context.locale;
    if (context?.tokens && typeof context.tokens === 'object') {
      for (const name of Object.keys(tokens)) {
        if (!(name in context.tokens)) root.style.removeProperty(`--${name}`);
      }
      tokens = { ...context.tokens };
      for (const [name, value] of Object.entries(tokens)) {
        root.style.setProperty(`--${name}`, String(value));
      }
    }
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.lang = locale;
    if (`${theme} ${locale} ${JSON.stringify(tokens)}` !== previous) {
      dispatchEvent(new CustomEvent('atd:context', { detail: { theme, locale, tokens } }));
    }
  }

  // First paint: the frame URL's query seeds the theme and language before the body is parsed.
  const query = new URLSearchParams(location.search);
  applyContext({ theme: query.get('theme'), locale: query.get('lang') });

  // Until the handshake completes, everything but the initialize request waits in the outbox.
  function post(message) {
    if (!isReady && message.method !== Method.initialize) outbox.push(message);
    else host.postMessage({ jsonrpc: '2.0', ...message }, '*');
  }

  function request(method, params, timeoutMs) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? 0
          : setTimeout(() => {
              pending.delete(id);
              reject(new Error(`The host did not answer ${method} in time.`));
            }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      post({ id, method, params });
    });
  }

  // A refused request rejects with the service's code and, when the user can act, its remedy.
  function failure(error) {
    const failed = new Error(String(error?.message ?? 'Refused.'));
    if (typeof error?.data?.code === 'string') failed.code = error.data.code;
    if (error?.data?.remedy !== undefined) failed.remedy = error.data.remedy;
    return failed;
  }

  addEventListener('message', ({ source, data: message }) => {
    if (source !== host || message?.jsonrpc !== '2.0') return;
    if (message.method === Method.data) receiveData(message.params);
    if (message.method === Method.hostContextChanged) applyContext(message.params);
    const entry = message.method === undefined && pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(failure(message.error));
    else entry.resolve(message.result);
  });

  function initialize(result) {
    applyContext(result?.hostContext);
    capabilities = { ...capabilities, ...result?.hostCapabilities };
    const atd = result?.atd ?? {};
    identity = Object.freeze({
      pluginId: atd.pluginId,
      surface: atd.surface,
      type: atd.type,
      revision: atd.revision,
      context: atd.context ?? {},
    });
    if (typeof atd.type === 'string') root.dataset.surface = atd.type;
    receiveData({ channel: null, data: atd.data, seq: atd.seq });
    isReady = true;
    post({ method: Method.initialized });
    outbox.splice(0).forEach(post);
    resolveReady();
    dataListeners.forEach((listener) => deliver(listener, data));
    queueMicrotask(measure); // after the first onData callbacks have rendered
  }

  function receiveData(params) {
    if (!Number.isInteger(params?.seq)) return;
    if (params.channel === null) {
      if (params.seq <= dataSeq) return;
      dataSeq = params.seq;
      data = params.data ?? null;
      if (isReady) dataListeners.forEach((listener) => deliver(listener, data));
      return;
    }
    const channel = channels.get(params.channel);
    if (!channel || params.seq <= channel.seq) return;
    channel.seq = params.seq;
    channel.data = params.data ?? null;
    channel.listeners.forEach((listener) => deliver(listener, channel.data));
  }

  // One microtask per callback, so a callback that throws cannot stop the others.
  function deliver(listener, value) {
    queueMicrotask(guard(() => listener(value)));
  }

  function onData(callback) {
    if (typeof callback !== 'function') throw new TypeError('atd.onData expects a function.');
    dataListeners.add(callback);
    if (isReady) deliver(callback, data);
    return () => void dataListeners.delete(callback);
  }

  // Follows a channel the plugin's runtime publishes to (`atd.events.publish`): the callback gets
  // its last value once the host has one, then every newer one.
  function subscribe(channel, callback) {
    if (!CHANNEL.test(String(channel))) throw new TypeError(`"${channel}" is not a channel name.`);
    if (typeof callback !== 'function') throw new TypeError('atd.subscribe expects a function.');
    let entry = channels.get(channel);
    if (!entry) {
      if (channels.size >= CHANNELS_MAX)
        throw new RangeError(`A surface follows at most ${CHANNELS_MAX} channels.`);
      entry = { seq: -1, data: null, listeners: new Set() };
      channels.set(channel, entry);
      announceChannels();
    }
    entry.listeners.add(callback);
    if (entry.seq >= 0) deliver(callback, entry.data);
    return () => {
      entry.listeners.delete(callback);
      if (entry.listeners.size || channels.get(channel) !== entry) return;
      channels.delete(channel);
      announceChannels();
    };
  }

  function announceChannels() {
    post({ method: Method.subscribe, params: { channels: [...channels.keys()] } });
  }

  const invoke = (op, input) =>
    request(Method.invoke, { target: { kind: 'capability', op: String(op) }, input }).then(
      (result) => result?.value,
    );
  const call = (name, input) =>
    request(Method.invoke, { target: { kind: 'api', name: String(name) }, input }).then(
      (result) => result?.value,
    );

  function send(value) {
    post({ method: Method.send, params: { data: value ?? null } });
  }

  async function message(text) {
    if (!capabilities.message) throw new Error('This surface cannot send messages to the agent.');
    const value = String(text ?? '').trim();
    if (!value) throw new Error('There is nothing to send.');
    if (value.length > MESSAGE_MAX) throw new Error('The message is too long to send.');
    await request(Method.message, { text: value });
  }

  async function openLink(url) {
    const target = URL.parse(String(url));
    if (target?.protocol !== 'http:' && target?.protocol !== 'https:')
      throw new Error('Only http and https links can be opened.');
    await request(Method.openLink, { url: target.href });
  }

  const close = () => request(Method.close, {}).then(() => undefined);

  // Content height, measured with html sized to its content, as generative views measure it; the
  // host clamps it to what the surface's place allows. It is reported once after `initialized`
  // (the host keeps a default height until then) and again whenever it changes.
  function measure() {
    if (!isReady || document.readyState === 'loading') return;
    const saved = root.style.height;
    root.style.height = 'max-content';
    const height = Math.ceil(root.getBoundingClientRect().height);
    root.style.height = saved;
    if (height === reportedHeight) return;
    reportedHeight = height;
    post({ method: Method.resize, params: { height } });
  }

  const resizes = new ResizeObserver(() => measure());
  resizes.observe(root);
  document.addEventListener('DOMContentLoaded', () => {
    resizes.observe(document.body);
    measure();
  });
  addEventListener('load', measure);
  void document.fonts?.ready.then(measure);

  function reportError(text) {
    if (errorReports >= ERROR_REPORTS_MAX) return;
    errorReports += 1;
    post({ method: Method.error, params: { message: String(text).slice(0, ERROR_TEXT_MAX) } });
  }

  function guard(callback) {
    return (...args) => {
      try {
        callback(...args);
      } catch (error) {
        console.error(error);
        reportError(error?.message ?? error);
      }
    };
  }

  addEventListener('error', (event) => reportError(event.message || event.error));
  addEventListener('unhandledrejection', ({ reason }) => reportError(reason?.message ?? reason));

  // A link would navigate the frame away from the document; web links open in the browser.
  document.addEventListener(
    'click',
    guard((event) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const link = event.target.closest('a[href]');
      const href = link?.getAttribute('href') ?? '#';
      if (href.startsWith('#') || link.hasAttribute('download')) return;
      const url = URL.parse(href, document.baseURI);
      if (url?.protocol === 'javascript:') return;
      event.preventDefault();
      if (capabilities.openLinks && (url?.protocol === 'http:' || url?.protocol === 'https:'))
        request(Method.openLink, { url: url.href }).catch(() => {});
    }),
  );

  const api = { ready, onData, subscribe, invoke, call, send, message, openLink, close };
  const identityField = (name) => ({ get: () => identity?.[name], enumerable: true });
  Object.defineProperties(api, {
    pluginId: identityField('pluginId'),
    surface: identityField('surface'),
    type: identityField('type'),
    revision: identityField('revision'),
    context: identityField('context'),
    data: { get: () => (isReady ? data : null), enumerable: true },
    theme: { get: () => theme, enumerable: true },
    locale: { get: () => locale, enumerable: true },
    tokens: { get: () => ({ ...tokens }), enumerable: true },
    canMessage: { get: () => capabilities.message === true, enumerable: true },
  });
  window.atd = Object.freeze(api);

  const handshake = request(
    Method.initialize,
    { protocolVersion: PROTOCOL_VERSION },
    HANDSHAKE_TIMEOUT_MS,
  );
  handshake.then(guard(initialize), (error) => console.warn(`atd: ${error.message}`));
})();
