/* WPS owns this page; only selection metadata is sent to the local Atd service. */
(function () {
  'use strict';
  // WPS loads this file directly. Keep named catch bindings for older add-in engines.
  var base = new URL('.', document.currentScript.src).href;
  var revision = document.querySelector('meta[name="atd-selection-revision"]').content;
  var instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  var sequence = 0;
  var active = false;
  var stream = null;
  var current = null;
  var handleExpiry = null;
  var request = null;
  var handlers = {};
  var events = [
    'SheetSelectionChange',
    'SheetBeforeDoubleClick',
    'SheetChange',
    'SheetActivate',
    'SheetDeactivate',
    'WindowActivate',
    'WindowDeactivate',
    'WorkbookBeforeClose',
  ];

  function caption(win) {
    var value = win.Caption;
    if (typeof value !== 'string' || value.length > 512) throw new Error('window-unavailable');
    return value;
  }

  function windowHandle(win) {
    try {
      // ET exposes a Long. Some hosts already present the same bits as an unsigned number.
      var raw = win.Hwnd;
      if (Number.isInteger(raw) && raw !== 0 && raw >= -0x80000000 && raw <= 0xffffffff)
        return raw >>> 0;
    } catch (error) {
      void error;
      // This property is optional on older WPS hosts.
    }
  }

  function matchesSource(event, source, win) {
    return (
      caption(win) === event.windowTitle &&
      windowHandle(win) === event.windowHandle &&
      current === source &&
      source.kind === event.kind
    );
  }

  function fresh(event, since) {
    var age = Date.now() - event.occurredAt;
    return event.occurredAt >= since && age >= 0 && age <= 2000;
  }

  function clearEvidence(event) {
    event.kind = 'clear';
    event.hasContent = false;
    delete event.windowHandle;
  }

  function publish(kind) {
    if (!active) return;
    clearTimeout(handleExpiry);
    var event = {
      instance: instance,
      sequence: ++sequence,
      occurredAt: Date.now(),
      kind: kind,
      windowTitle: '',
      hasContent: false,
    };
    if (current) clearEvidence(current);
    current = event;
    try {
      var win = Application.ActiveWindow;
      event.windowTitle = caption(win);
      var handle = kind === 'cells' ? windowHandle(win) : undefined;
      if (handle !== undefined && current === event) {
        event.windowHandle = handle;
        // The shell accepts cell evidence for two seconds after the gesture.
        handleExpiry = setTimeout(function () {
          clearEvidence(event);
        }, 2000);
      }
    } catch (error) {
      void error;
      clearEvidence(event);
    }
  }

  function sampleCells(event, source, since) {
    if (!fresh(event, since)) return false;
    if (!matchesSource(event, source, Application.ActiveWindow) || !fresh(event, since))
      return false;
    var selection = Application.Selection;
    // Intersect avoids scanning unused rows/columns. CountA never materializes cell values.
    var populated = Application.Intersect(selection, selection.Worksheet.UsedRange);
    if (!matchesSource(event, source, Application.ActiveWindow) || !fresh(event, since))
      return false;
    if (populated != null) {
      event.hasContent = Application.WorksheetFunction.CountA(populated) > 0;
    }
    var observed = Application.ActiveWindow;
    if (!matchesSource(event, source, observed)) return false;
    if (event.windowHandle === undefined) return true;
    // A getter can activate another window and return its old receiver's HWND.
    var confirmed = Application.ActiveWindow;
    if (!matchesSource(event, source, confirmed)) return false;
    // When WPS reused its wrapper, a replacement during the confirmation also vetoes the
    // sample. Hosts that allocate a fresh wrapper rely on the independently read handles.
    return observed !== confirmed || Application.ActiveWindow === confirmed;
  }

  function snapshot(control) {
    if (!active || !current) return;
    if (request) request.abort();
    var source = current;
    var event = Object.assign({}, source);
    var matched = false;
    if (event.kind === 'cells') {
      try {
        matched = sampleCells(event, source, control.since);
      } catch (error) {
        void error;
        // A closed window or rejected range query cannot prove a selection.
      }
    }
    if (!active) return;
    var xhr = new XMLHttpRequest();
    request = xhr;
    xhr.open('POST', base + 'selection', true);
    xhr.timeout = 120;
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onabort = function () {
      clearEvidence(event);
      clearEvidence(source);
    };
    xhr.onloadend = function () {
      if (request === xhr) request = null;
    };
    if (
      event.kind === 'cells' &&
      (!matched || current !== source || source.kind !== 'cells' || !fresh(event, control.since))
    ) {
      clearEvidence(event);
      clearEvidence(source);
    }
    xhr.send(JSON.stringify({ requestId: control.requestId, event: event }));
  }

  function enable(enabled) {
    if (active === enabled) return;
    active = enabled;
    clearTimeout(handleExpiry);
    if (current) clearEvidence(current);
    current = null;
    if (request) {
      request.abort();
      request = null;
    }
    if (!active) {
      events.forEach(function (name) {
        try {
          Application.ApiEvent.RemoveApiEventListener(name);
        } catch (error) {
          void error;
        }
      });
      handlers = {};
      return;
    }
    events.forEach(function (name) {
      handlers[name] = function () {
        publish(
          name === 'SheetSelectionChange'
            ? 'cells'
            : name === 'WindowActivate' || name === 'SheetActivate'
              ? 'context'
              : 'clear',
        );
      };
      Application.ApiEvent.AddApiEventListener(name, handlers[name]);
    });
    publish('context');
  }

  window.OnAtdSelectionLoad = function () {
    enable(false);
    if (stream) stream.close();
    stream = new EventSource(
      base + 'control?instance=' + encodeURIComponent(instance) + '&revision=' + revision,
    );
    stream.onmessage = function (message) {
      try {
        var control = JSON.parse(message.data);
        enable(control.enabled === true);
        if (control.disconnect) stream.close();
        else if (control.requestId) snapshot(control);
      } catch (error) {
        void error;
        enable(false);
      }
    };
    // EventSource reconnects transport only; no selection polling or API calls while detached.
    stream.onerror = function () {
      enable(false);
    };
    return true;
  };
  window.addEventListener('unload', function () {
    enable(false);
    if (stream) stream.close();
  });
})();
