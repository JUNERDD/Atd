import path from 'node:path';

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const WRITERS = new Set(['write', 'edit']);

function parsePaths(setting) {
  if (typeof setting !== 'string') return [];
  return setting
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function protectedBy(file, entries) {
  const target = `/${path.posix.normalize(file.replaceAll('\\', '/')).replace(/^\/+/, '')}`;
  return entries.find((entry) =>
    entry.endsWith('/') ? target.includes(`/${entry}`) : target.endsWith(`/${entry}`),
  );
}

function readProtectedPaths(atd) {
  const configured = atd.settings.get('paths');
  return parsePaths(typeof configured === 'string' ? configured : '.env, secrets/');
}

export default definePlugin({
  hooks: {
    'tool.before'(call, atd) {
      const file = call?.input?.path;
      if (!WRITERS.has(call?.tool) || typeof file !== 'string') return null;
      const entry = protectedBy(file, readProtectedPaths(atd));
      if (entry === undefined) return null;
      return {
        decision: atd.settings.get('onWrite') === 'block' ? 'block' : 'ask',
        reason: `${file} is protected (${entry}).`,
      };
    },
    'prompt.compose'(_payload, atd) {
      const paths = readProtectedPaths(atd);
      if (paths.length === 0) return null;
      return {
        section:
          'The user protects these paths. Do not create, change or delete ' +
          `them, and say so when a task would need to: ${paths.join(', ')}.`,
      };
    },
  },
  commands: {
    async showProtected(_input, atd) {
      const paths = readProtectedPaths(atd);
      await atd.notifications.show({
        title: atd.t('notice.title'),
        body: paths.length > 0 ? paths.join(', ') : atd.t('notice.empty'),
        tag: 'protected-paths',
      });
    },
  },
});
