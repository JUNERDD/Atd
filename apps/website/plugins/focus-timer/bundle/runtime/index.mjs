const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const STATE_KEY = 'focus-session';

function readDurations(atd) {
  const focusRaw = Number(atd.settings.get('focusMinutes') ?? 25);
  const breakRaw = Number(atd.settings.get('breakMinutes') ?? 5);
  return {
    focusMinutes:
      Number.isFinite(focusRaw) && focusRaw >= 5 && focusRaw <= 120 ? Math.round(focusRaw) : 25,
    breakMinutes:
      Number.isFinite(breakRaw) && breakRaw >= 1 && breakRaw <= 60 ? Math.round(breakRaw) : 5,
  };
}

function readState(atd) {
  const stored = atd.storage.kv.get(STATE_KEY);
  if (stored && typeof stored === 'object') {
    return {
      active: Boolean(stored.active),
      endsAt: typeof stored.endsAt === 'number' ? stored.endsAt : 0,
      focusMinutes: typeof stored.focusMinutes === 'number' ? stored.focusMinutes : 25,
      completed: typeof stored.completed === 'number' ? stored.completed : 0,
    };
  }
  return { active: false, endsAt: 0, focusMinutes: 25, completed: 0 };
}

function formatClock(timestamp) {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

async function syncStatus(atd, state) {
  if (!state.active) {
    await atd.status.set({ symbol: 'timer', command: 'show-focus' });
    return;
  }
  const remaining = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 60000));
  await atd.status.set({
    text: `${remaining}m`,
    symbol: 'timer',
    command: 'show-focus',
  });
}

async function reconcileSession(atd, notify) {
  const state = readState(atd);
  if (!state.active || Date.now() < state.endsAt) {
    await syncStatus(atd, state);
    return state;
  }
  const next = {
    active: false,
    endsAt: 0,
    focusMinutes: state.focusMinutes,
    completed: state.completed + 1,
  };
  atd.storage.kv.set(STATE_KEY, next);
  await syncStatus(atd, next);
  atd.views.refresh('focus-status');
  if (notify) {
    const { breakMinutes } = readDurations(atd);
    await atd.notifications.show({
      title: atd.t('notice.complete.title'),
      body: atd.t('notice.complete.body', { breakMinutes }),
      tag: 'focus-timer',
    });
  }
  return next;
}

async function startNewSession(atd) {
  const { focusMinutes } = readDurations(atd);
  const current = readState(atd);
  const endsAt = Date.now() + focusMinutes * 60000;
  const next = {
    active: true,
    endsAt,
    focusMinutes,
    completed: current.completed,
  };
  atd.storage.kv.set(STATE_KEY, next);
  await syncStatus(atd, next);
  atd.views.refresh('focus-status');
  await atd.notifications.show({
    title: atd.t('notice.started.title', { minutes: focusMinutes }),
    body: atd.t('notice.started.body', { until: formatClock(endsAt) }),
    tag: 'focus-timer',
  });
  return next;
}

async function stopActiveSession(atd) {
  const current = readState(atd);
  const next = {
    active: false,
    endsAt: 0,
    focusMinutes: current.focusMinutes,
    completed: current.completed,
  };
  atd.storage.kv.set(STATE_KEY, next);
  await syncStatus(atd, next);
  atd.views.refresh('focus-status');
  await atd.notifications.show({
    title: atd.t('notice.stopped'),
    tag: 'focus-timer',
  });
  return next;
}

function statusTree(state, atd) {
  const { focusMinutes, breakMinutes } = readDurations(atd);
  const remaining = state.active ? Math.max(0, Math.ceil((state.endsAt - Date.now()) / 60000)) : 0;
  const markdown = state.active
    ? atd.t('view.body.active', { remaining, until: formatClock(state.endsAt) })
    : atd.t('view.body.idle', { focusMinutes });
  return {
    kind: 'tree',
    tree: {
      title: atd.t('view.status.title'),
      node: {
        type: 'detail',
        markdown,
        metadata: [
          {
            label: atd.t('view.meta.state'),
            text: state.active ? atd.t('view.state.running') : atd.t('view.state.idle'),
          },
          { label: atd.t('view.meta.focus'), text: `${focusMinutes} min` },
          { label: atd.t('view.meta.break'), text: `${breakMinutes} min` },
          { label: atd.t('view.meta.completed'), text: String(state.completed) },
        ],
        actions: state.active
          ? [{ kind: 'event', id: 'stop', title: atd.t('cmd.stop.title'), destructive: true }]
          : [{ kind: 'event', id: 'start', title: atd.t('cmd.start.title') }],
      },
    },
  };
}

export default definePlugin({
  commands: {
    async startFocus(_input, atd) {
      await startNewSession(atd);
    },
    async stopFocus(_input, atd) {
      await stopActiveSession(atd);
    },
  },
  triggers: {
    async checkSession(_input, atd) {
      await reconcileSession(atd, true);
    },
  },
  views: {
    async 'focus-status'(request, atd) {
      const event = request?.event;
      if (event?.type === 'action' && event.action === 'start') {
        const next = await startNewSession(atd);
        return statusTree(next, atd);
      }
      if (event?.type === 'action' && event.action === 'stop') {
        const next = await stopActiveSession(atd);
        return statusTree(next, atd);
      }
      const state = await reconcileSession(atd, false);
      return statusTree(state, atd);
    },
  },
});
