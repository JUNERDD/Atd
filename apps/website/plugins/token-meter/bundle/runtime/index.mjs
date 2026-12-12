/**
 * Token Meter runtime: zero-dependency ESM plugin for Atd.
 *
 * - Observe hooks (`turn.end`, `run.end`, `model.select`) track daily token usage, tool calls,
 *   and per-model splits without adding latency to any run.
 * - Reconciles live per-turn increments against final `run.end.usage` per `runId` so totals stay
 *   accurate without double-counting while still updating the menu bar turn-by-turn.
 * - Exposes a host view (`meter`), menu bar status item (`usage-meter`), and `/reset-meter`.
 */

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const STATE_KEY = 'daily-usage';
const VIEW_NAME = 'meter';
const OPEN_COMMAND = 'open-meter';
const SYMBOL = 'chart.bar';
const MAX_ACTIVE_RUNS = 40;
const MAX_MODELS = 32;

const EMPTY_USAGE = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

function todayKey() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function safeInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return EMPTY_USAGE();
  return {
    input: safeInt(raw.input),
    output: safeInt(raw.output),
    cacheRead: safeInt(raw.cacheRead),
    cacheWrite: safeInt(raw.cacheWrite),
  };
}

function addUsage(target, delta) {
  target.input += delta.input;
  target.output += delta.output;
  target.cacheRead += delta.cacheRead;
  target.cacheWrite += delta.cacheWrite;
}

function subtractUsage(finalUsage, seenUsage) {
  return {
    input: Math.max(0, finalUsage.input - seenUsage.input),
    output: Math.max(0, finalUsage.output - seenUsage.output),
    cacheRead: Math.max(0, finalUsage.cacheRead - seenUsage.cacheRead),
    cacheWrite: Math.max(0, finalUsage.cacheWrite - seenUsage.cacheWrite),
  };
}

function blankState(day = todayKey()) {
  return {
    version: 1,
    day,
    totals: EMPTY_USAGE(),
    runs: 0,
    turns: 0,
    toolCalls: 0,
    durationMs: 0,
    activeModel: '',
    alertedAtThreshold: 0,
    models: {},
    inFlight: {},
  };
}

function readState(atd) {
  const day = todayKey();
  const stored = atd.storage.kv.get(STATE_KEY);
  if (!stored || typeof stored !== 'object' || stored.version !== 1 || stored.day !== day) {
    return blankState(day);
  }
  return {
    version: 1,
    day,
    totals: normalizeUsage(stored.totals),
    runs: safeInt(stored.runs),
    turns: safeInt(stored.turns),
    toolCalls: safeInt(stored.toolCalls),
    durationMs: safeInt(stored.durationMs),
    activeModel: typeof stored.activeModel === 'string' ? stored.activeModel : '',
    alertedAtThreshold: safeInt(stored.alertedAtThreshold),
    models: stored.models && typeof stored.models === 'object' ? { ...stored.models } : {},
    inFlight: stored.inFlight && typeof stored.inFlight === 'object' ? { ...stored.inFlight } : {},
  };
}

function writeState(atd, state) {
  // Trim stale in-flight entries so KV payload stays compact.
  const keys = Object.keys(state.inFlight);
  if (keys.length > MAX_ACTIVE_RUNS) {
    for (const stale of keys.slice(0, keys.length - MAX_ACTIVE_RUNS)) {
      delete state.inFlight[stale];
    }
  }
  atd.storage.kv.set(STATE_KEY, state);
}

function readConfig(atd) {
  const rawThreshold = Number(atd.settings.get('alertThresholdTokens'));
  const threshold =
    Number.isInteger(rawThreshold) && rawThreshold >= 0 && rawThreshold <= 100_000_000
      ? rawThreshold
      : 500_000;
  return {
    threshold,
    includeCache: atd.settings.get('includeCacheTokens') !== false,
    showInMenuBar: atd.settings.get('showInMenuBar') !== false,
  };
}

function headlineCount(usage, includeCache) {
  const base = usage.input + usage.output;
  return includeCache ? base + usage.cacheRead + usage.cacheWrite : base;
}

function shortDecimal(value) {
  return String(value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value));
}

function compactCount(count, atd) {
  if (String(atd.language ?? '').startsWith('zh')) {
    if (count < 10_000) return String(count);
    if (count < 99_995_000) return `${shortDecimal(count / 10_000)} 万`;
    return `${shortDecimal(count / 100_000_000)} 亿`;
  }
  if (count < 1000) return String(count);
  if (count < 999_500) return `${shortDecimal(count / 1000)}k`;
  return `${shortDecimal(count / 1_000_000)}M`;
}

function ensureModelBucket(state, modelName) {
  const key = modelName || 'unknown';
  if (!state.models[key]) {
    if (Object.keys(state.models).length >= MAX_MODELS) return null;
    state.models[key] = { ...EMPTY_USAGE(), turns: 0, runs: 0 };
  }
  return state.models[key];
}

async function syncStatus(atd, state) {
  const config = readConfig(atd);
  const total = headlineCount(state.totals, config.includeCache);
  const text = config.showInMenuBar && total > 0 ? compactCount(total, atd) : '';
  try {
    await atd.status.set({
      ...(text ? { text: text.slice(0, 64) } : {}),
      symbol: SYMBOL,
      command: OPEN_COMMAND,
    });
  } catch (error) {
    atd.log.warn('Could not update Token Meter status item:', error);
  }
}

async function maybeAlertThreshold(atd, state) {
  const { threshold, includeCache } = readConfig(atd);
  if (threshold <= 0) return;
  const current = headlineCount(state.totals, includeCache);
  if (current < threshold || state.alertedAtThreshold === threshold) return;
  state.alertedAtThreshold = threshold;
  writeState(atd, state);
  try {
    await atd.notifications.show({
      title: atd.t('alert.title'),
      body: atd.t('alert.body', {
        threshold: compactCount(threshold, atd),
        current: compactCount(current, atd),
        runs: Math.max(1, state.runs),
      }),
      tag: 'token-meter-threshold',
    });
  } catch (error) {
    atd.log.warn('Could not show Token Meter threshold alert:', error);
  }
}

function summaryText(atd, state) {
  const { includeCache } = readConfig(atd);
  const total = headlineCount(state.totals, includeCache);
  const lines = [
    `Token Meter (${state.day})`,
    `Total: ${total.toLocaleString('en-US')} tokens (${state.runs} runs, ${state.turns} turns, ${state.toolCalls} tool calls)`,
    `Input: ${state.totals.input.toLocaleString('en-US')} | Output: ${state.totals.output.toLocaleString('en-US')} | Cache Read: ${state.totals.cacheRead.toLocaleString('en-US')} | Cache Write: ${state.totals.cacheWrite.toLocaleString('en-US')}`,
  ];
  for (const [model, bucket] of Object.entries(state.models)) {
    const mTotal = headlineCount(bucket, includeCache);
    lines.push(`- ${model}: ${mTotal.toLocaleString('en-US')} tokens (${bucket.turns} turns)`);
  }
  return lines.join('\n');
}

function buildView(atd) {
  const state = readState(atd);
  const config = readConfig(atd);
  const total = headlineCount(state.totals, config.includeCache);
  const title = atd.t('view.title');
  const globalActions = [
    { kind: 'copy', title: atd.t('action.copySummary'), text: summaryText(atd, state) },
    { kind: 'event', id: 'reset', title: atd.t('action.reset'), destructive: true },
  ];

  if (total === 0 && state.turns === 0 && state.runs === 0) {
    return {
      kind: 'tree',
      tree: {
        title,
        node: {
          type: 'empty',
          title: atd.t('empty.title'),
          description: atd.t('empty.desc'),
        },
      },
    };
  }

  const overviewItems = [
    {
      id: 'total',
      title: atd.t('row.total.title'),
      subtitle: atd.t('row.total.sub', {
        runs: state.runs,
        turns: state.turns,
        tools: state.toolCalls,
      }),
      accessories: [{ text: compactCount(total, atd) }],
      actions: globalActions,
    },
    {
      id: 'breakdown',
      title: atd.t('row.breakdown.title'),
      subtitle: atd.t('row.breakdown.sub', {
        input: compactCount(state.totals.input, atd),
        output: compactCount(state.totals.output, atd),
        cacheRead: compactCount(state.totals.cacheRead, atd),
        cacheWrite: compactCount(state.totals.cacheWrite, atd),
      }),
    },
  ];
  if (state.activeModel) {
    overviewItems.push({
      id: 'active-model',
      title: atd.t('row.activeModel.title'),
      subtitle: atd.t('row.activeModel.sub'),
      accessories: [{ text: state.activeModel.slice(0, 48) }],
    });
  }

  const modelItems = Object.entries(state.models)
    .map(([model, bucket]) => ({
      model,
      bucket,
      total: headlineCount(bucket, config.includeCache),
    }))
    .filter((entry) => entry.total > 0 || entry.bucket.turns > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 12)
    .map(({ model, bucket, total: modelTotal }) => {
      const cacheSum = bucket.cacheRead + bucket.cacheWrite;
      return {
        id: `model:${model}`,
        title: model === 'unknown' ? atd.t('model.unknown') : model,
        subtitle: atd.t('row.model.sub', {
          input: compactCount(bucket.input, atd),
          output: compactCount(bucket.output, atd),
          cache: compactCount(cacheSum, atd),
          turns: safeInt(bucket.turns),
        }),
        accessories: [{ text: compactCount(modelTotal, atd) }],
      };
    });

  const budgetItem =
    config.threshold > 0
      ? {
          id: 'budget',
          title: atd.t('row.budget.title'),
          subtitle: atd.t('row.budget.progress', {
            percent: Math.min(999, Math.round((total / config.threshold) * 100)),
            threshold: compactCount(config.threshold, atd),
          }),
          accessories: [{ text: compactCount(config.threshold, atd) }],
        }
      : {
          id: 'budget',
          title: atd.t('row.budget.title'),
          subtitle: atd.t('row.budget.off'),
        };

  const sections = [
    { id: 'overview', title: atd.t('section.overview', { day: state.day }), items: overviewItems },
    ...(modelItems.length > 0
      ? [{ id: 'models', title: atd.t('section.models'), items: modelItems }]
      : []),
    { id: 'budget', title: atd.t('section.budget'), items: [budgetItem] },
  ];

  return {
    kind: 'tree',
    tree: {
      title,
      node: { type: 'list', sections },
      actions: globalActions,
    },
  };
}

async function performReset(atd) {
  const current = readState(atd);
  const fresh = blankState(todayKey());
  fresh.activeModel = current.activeModel;
  writeState(atd, fresh);
  await syncStatus(atd, fresh);
  try {
    atd.views.refresh(VIEW_NAME);
  } catch (error) {
    atd.log.warn('Could not refresh Token Meter view:', error);
  }
}

export default definePlugin({
  onStart(atd) {
    void atd.settings
      .ready()
      .then(() => syncStatus(atd, readState(atd)))
      .catch((error) => atd.log.warn('Token Meter startup sync failed:', error));
    atd.onEvent((event) => {
      if (event?.kind === 'settings' || event?.kind === 'language') {
        void syncStatus(atd, readState(atd));
        try {
          atd.views.refresh(VIEW_NAME);
        } catch {
          // View may not be open.
        }
      }
    });
  },

  hooks: {
    async 'turn.end'(payload, atd) {
      const state = readState(atd);
      const usage = normalizeUsage(payload?.usage);
      const runId = typeof payload?.run?.runId === 'string' ? payload.run.runId : '';
      const model = typeof payload?.run?.model === 'string' ? payload.run.model : state.activeModel;
      if (model) state.activeModel = model;
      state.turns += 1;
      state.toolCalls += safeInt(payload?.toolCalls);
      addUsage(state.totals, usage);
      const bucket = ensureModelBucket(state, model);
      if (bucket) {
        addUsage(bucket, usage);
        bucket.turns = safeInt(bucket.turns) + 1;
      }
      if (runId) {
        const seen = normalizeUsage(state.inFlight[runId]);
        addUsage(seen, usage);
        state.inFlight[runId] = seen;
      }
      writeState(atd, state);
      await syncStatus(atd, state);
      await maybeAlertThreshold(atd, state);
      try {
        atd.views.refresh(VIEW_NAME);
      } catch {
        // Ignore if no view copy is open.
      }
    },

    async 'run.end'(payload, atd) {
      const state = readState(atd);
      const runId = typeof payload?.run?.runId === 'string' ? payload.run.runId : '';
      const model = typeof payload?.run?.model === 'string' ? payload.run.model : state.activeModel;
      if (model) state.activeModel = model;
      const finalUsage = normalizeUsage(payload?.usage);
      const seen = runId ? normalizeUsage(state.inFlight[runId]) : EMPTY_USAGE();
      const remainder = subtractUsage(finalUsage, seen);
      if (runId) delete state.inFlight[runId];
      state.runs += 1;
      state.durationMs += safeInt(payload?.durationMs);
      addUsage(state.totals, remainder);
      const bucket = ensureModelBucket(state, model);
      if (bucket) {
        addUsage(bucket, remainder);
        bucket.runs = safeInt(bucket.runs) + 1;
      }
      writeState(atd, state);
      await syncStatus(atd, state);
      await maybeAlertThreshold(atd, state);
      try {
        atd.views.refresh(VIEW_NAME);
      } catch {
        // Ignore if no view copy is open.
      }
    },

    async 'model.select'(payload, atd) {
      const model = typeof payload?.model === 'string' ? payload.model : '';
      if (!model) return;
      const state = readState(atd);
      state.activeModel = model;
      ensureModelBucket(state, model);
      writeState(atd, state);
      try {
        atd.views.refresh(VIEW_NAME);
      } catch {
        // Ignore if no view copy is open.
      }
    },
  },

  commands: {
    async resetMeter(_input, atd) {
      await performReset(atd);
      try {
        await atd.views.open(VIEW_NAME);
      } catch (error) {
        atd.log.warn('Could not open Token Meter view:', error);
      }
      try {
        await atd.notifications.show({
          title: atd.t('notice.resetTitle'),
          body: atd.t('notice.resetBody'),
          tag: 'token-meter-reset',
        });
      } catch (error) {
        atd.log.warn('Could not show Token Meter reset notification:', error);
      }
    },
  },

  views: {
    async meter(request, atd) {
      if (request?.event?.type === 'action' && request.event.action === 'reset') {
        await performReset(atd);
        return {
          ...buildView(atd),
          toast: { title: atd.t('toast.reset') },
        };
      }
      return buildView(atd);
    },
  },
});
