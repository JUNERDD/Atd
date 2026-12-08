export default function bootUserApp(origin, installDragRegions) {
  if (window !== window.top || location.origin !== origin) return;

  const webview = window.chrome.webview;
  const send = webview.postMessage.bind(webview);
  const listen = window.addEventListener.bind(window);
  const resolvePromise = Promise.resolve.bind(Promise);
  const rejectPromise = Promise.reject.bind(Promise);
  const PendingPromise = Promise;
  const NativeError = Error;
  const pending = new Map();
  const get = pending.get.bind(pending);
  const set = pending.set.bind(pending);
  const remove = pending.delete.bind(pending);
  let nextId = 0;
  const app = Object.freeze({
    postMessage(message) {
      if (message?.type === 'post') {
        try {
          send({ type: '__atdAppRequest', message });
          return resolvePromise();
        } catch (error) {
          return rejectPromise(error);
        }
      }
      if (message?.type !== 'call') return rejectPromise(new NativeError('Invalid request.'));
      return new PendingPromise((resolve, reject) => {
        const id = ++nextId;
        set(id, { resolve, reject });
        try {
          send({ type: '__atdAppRequest', __atdReplyId: id, message });
        } catch (error) {
          remove(id);
          reject(error);
        }
      });
    },
  });
  const handlers = Object.freeze({ atdApp: app });
  Object.defineProperty(window, 'webkit', {
    value: Object.freeze({ messageHandlers: handlers }),
    configurable: false,
    writable: false,
  });

  const internal = (event, payload) => send({ type: '__atdAppInternal', event, payload });
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  const readStyle = window.getComputedStyle.bind(window);
  const applyNative = Reflect.apply;
  const setStyle = Reflect.get(CSSStyleDeclaration.prototype, 'setProperty');
  const removeStyle = Reflect.get(CSSStyleDeclaration.prototype, 'removeProperty');
  const keys = Object.keys;
  const permittedToken = /^--[a-z0-9-]{1,100}$/;
  const permittedColor = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
  const oldTokens = new Set();
  let wroteScheme = false;
  let currentTheme;
  let currentState;
  let lastScheme;

  const apply = () => {
    const root = document.documentElement;
    if (!root) return;
    if (currentTheme) {
      const { theme, lang, scheme: suppliedColorScheme, tokens } = currentTheme;
      if (lang === 'en' || lang === 'zh-CN') root.lang = lang;
      if (theme === 'dark' || theme === 'light') root.dataset.theme = theme;
      if (suppliedColorScheme === 'dark' || suppliedColorScheme === 'light') {
        root.style.colorScheme = suppliedColorScheme;
        wroteScheme = true;
      } else if (wroteScheme) {
        applyNative(removeStyle, root.style, ['color-scheme']);
        wroteScheme = false;
      }
      for (const token of oldTokens) applyNative(removeStyle, root.style, [token]);
      oldTokens.clear();
      if (tokens && typeof tokens === 'object') {
        for (const name of keys(tokens)) {
          const token = name.startsWith('--') ? name : `--${name}`;
          if (permittedToken.test(token) && permittedColor.test(tokens[name])) {
            applyNative(setStyle, root.style, [token, tokens[name]]);
            oldTokens.add(token);
          }
        }
      }
    }
    if (currentState) {
      root.dataset.windowActive = String(currentState.active === true);
      root.dataset.reducedTransparency = String(currentState.reduceTransparency === true);
    }
  };
  const reportScheme = () => {
    const root = document.documentElement;
    if (!root || document.readyState === 'loading') return;
    const offered = readStyle(root).colorScheme.split(' ');
    const dark = offered.includes('dark') && (!offered.includes('light') || scheme.matches);
    const next = dark ? 'dark' : 'light';
    if (next !== lastScheme) {
      lastScheme = next;
      internal('colorScheme', next);
    }
  };
  scheme.addEventListener('change', reportScheme);
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return;
    observer.disconnect();
    new MutationObserver(reportScheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    apply();
  });
  observer.observe(document, { childList: true });
  listen('DOMContentLoaded', reportScheme);
  listen('load', reportScheme);
  listen('pageshow', () => {
    lastScheme = undefined;
    reportScheme();
  });

  const ElementType = Element;
  const LabelType = HTMLLabelElement;
  const matches = Reflect.get(Element.prototype, 'matches');
  const composedPath = Reflect.get(Event.prototype, 'composedPath');
  const mouseButton = Reflect.getOwnPropertyDescriptor(MouseEvent.prototype, 'button')?.get;
  const labelControl = Reflect.getOwnPropertyDescriptor(HTMLLabelElement.prototype, 'control')?.get;
  const editorSelector = [
    'textarea:not([disabled]):not([readonly])',
    'input:not([disabled]):not([readonly]):not([type="button" i],[type="checkbox" i],[type="color" i],[type="file" i],[type="hidden" i],[type="image" i],[type="radio" i],[type="range" i],[type="reset" i],[type="submit" i])',
    '[contenteditable]:not([contenteditable="false" i])',
    ':is([role="textbox"],[role="searchbox"],[role="spinbutton"]):not([aria-disabled="true" i]):not([aria-readonly="true" i])',
  ].join(',');
  const isEditor = (node) => {
    if (!(node instanceof ElementType)) return false;
    if (applyNative(matches, node, [editorSelector])) return true;
    if (node instanceof LabelType && labelControl) {
      const control = applyNative(labelControl, node, []);
      return control instanceof ElementType && applyNative(matches, control, [editorSelector]);
    }
    return false;
  };
  listen(
    'pointerdown',
    (event) => {
      if (
        event.isTrusted &&
        (mouseButton ? applyNative(mouseButton, event, []) : event.button) === 0 &&
        applyNative(composedPath, event, []).some(isEditor)
      ) {
        internal('keyboardIntent', null);
      }
    },
    { capture: true },
  );

  const safeText = (value, limit) => {
    try {
      return String(value ?? '').slice(0, limit);
    } catch {
      return '';
    }
  };
  listen('error', (event) => {
    internal('errorCapture', {
      kind: 'error',
      message: safeText(event.message, 1024),
      filename: safeText(event.filename, 1024),
      line: event.lineno ?? 0,
    });
  });
  listen('unhandledrejection', (event) => {
    internal('errorCapture', { kind: 'rejection', message: safeText(event.reason, 1024) });
  });

  webview.addEventListener('message', ({ data }) => {
    if (data?.type !== '__atdDelivery') return;
    const message = data.message;
    try {
      if (message?.type === '__atdAppReply') {
        const waiting = get(message.__atdReplyId);
        if (waiting) {
          remove(message.__atdReplyId);
          if (message.error === undefined) waiting.resolve(message.value);
          else waiting.reject(new NativeError(message.error));
        }
      }
      if (message?.event === 'atdApp.theme') {
        currentTheme = message.payload;
        apply();
        reportScheme();
      }
      if (message?.event === 'atdApp.windowState') {
        currentState = message.payload;
        apply();
      }
    } finally {
      send({ type: '__atdAck', serial: data.serial, generation: data.generation });
    }
  });

  internal('ready', null);
  installDragRegions(internal, listen, readStyle);
}
