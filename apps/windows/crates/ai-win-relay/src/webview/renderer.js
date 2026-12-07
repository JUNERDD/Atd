(() => {
  if (window !== window.top || location.origin !== 'ai-app://renderer') {
    // Native dispatch is separately limited to the top-level WebMessageReceived event.
    // Remove the convenient script surface from embedded frames where the runtime permits it.
    if (window.chrome?.webview) {
      try {
        Object.defineProperty(window.chrome, 'webview', { value: undefined });
      } catch {}
    }
    return;
  }
  Object.defineProperty(window, '__atdPlatform', {
    value: 'win32',
    writable: false,
    configurable: false,
  });

  const webview = window.chrome.webview;
  const acknowledge = webview.postMessage.bind(webview);
  // Normal title-bar clicks keep the panel non-activating. The shell independently binds
  // this focused-editor request to a just-forwarded native mouse press from the same window.
  const editorSelector = [
    'textarea:not([disabled]):not([readonly])',
    'input:not([disabled]):not([readonly]):is([type="text"],[type="search"],[type="email"],[type="password"],[type="url"],[type="tel"],[type="number"],:not([type]))',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="textbox"]',
  ].join(',');
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (
        event.isTrusted &&
        event.button === 0 &&
        event.composedPath().some((node) => node instanceof Element && node.matches(editorSelector))
      ) {
        acknowledge({ type: '__atdNativeFocusIntent' });
      }
    },
    { capture: true },
  );

  webview.addEventListener('message', ({ data }) => {
    if (data?.type !== '__atdDelivery') return;
    try {
      window.aiNative?.deliver(data.message);
    } finally {
      acknowledge({ type: '__atdAck', serial: data.serial, generation: data.generation });
    }
  });
})();
