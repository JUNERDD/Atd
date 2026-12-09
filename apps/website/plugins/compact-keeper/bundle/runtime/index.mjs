/**
 * Compact Keeper runtime: zero-dependency ESM plugin for Atd.
 *
 * - `compact.before` (policy hook, 2000-char limit): builds a structured compaction preservation
 *   checklist from user settings so manual `/compact` runs never drop goals, modified files,
 *   verification outcomes, or ruled-out approaches.
 * - `showCompactRules` (`/compact-rules`): reports active sections and instruction character count.
 */

const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const INSTRUCTIONS_LIMIT = 2000;

const SECTIONS = [
  {
    setting: 'keepTaskContract',
    labelKey: 'section.contract',
    directive:
      '- Task contract: preserve the user’s exact goal, explicit constraints, scope boundaries, preferences, and every confirmed decision closely enough that intent is never lost.',
  },
  {
    setting: 'keepModifiedFiles',
    labelKey: 'section.files',
    directive:
      '- Work state & files: list every file created, modified, or deleted with a one-line summary of what changed, the current active step, remaining todos, and any open blocker.',
  },
  {
    setting: 'keepVerification',
    labelKey: 'section.verification',
    directive:
      '- Verification evidence: preserve exact build, lint, test, and run commands already executed along with their latest pass/fail outcomes and exact file:line locations of unresolved errors.',
  },
  {
    setting: 'keepRuledOut',
    labelKey: 'section.ruledOut',
    directive:
      '- Ruled-out approaches: list hypotheses or designs already tried and abandoned, with the concrete reason each failed or was rejected, so they are not retried.',
  },
  {
    setting: 'dropRecoverable',
    labelKey: 'section.drop',
    directive:
      '- Drop recoverable bulk: omit verbatim file dumps, long tool outputs, and raw search listings; keep concise file:line anchors and symbol names instead.',
  },
];

function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function buildInstructions(atd) {
  const activeLabels = [];
  const lines = [];
  for (const section of SECTIONS) {
    if (atd.settings.get(section.setting) !== false) {
      activeLabels.push(atd.t(section.labelKey));
      lines.push(section.directive);
    }
  }
  const rawNote = atd.settings.get('customNote');
  const note = typeof rawNote === 'string' ? rawNote.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
  if (note) {
    activeLabels.push(atd.t('section.custom'));
    lines.push(`- Project-specific note: ${note}`);
  }
  if (lines.length === 0) return { instructions: null, activeLabels };
  const body = [
    'Preserve the following structure when summarizing this conversation:',
    ...lines,
  ].join('\n');
  return { instructions: clip(body, INSTRUCTIONS_LIMIT), activeLabels };
}

export default definePlugin({
  hooks: {
    'compact.before'(_payload, atd) {
      const { instructions } = buildInstructions(atd);
      return instructions ? { instructions } : null;
    },
  },

  commands: {
    async showCompactRules(_input, atd) {
      const { instructions, activeLabels } = buildInstructions(atd);
      try {
        if (!instructions) {
          await atd.notifications.show({
            title: atd.t('notice.emptyTitle'),
            body: atd.t('notice.emptyBody'),
            tag: 'compact-keeper-rules',
          });
          return;
        }
        await atd.notifications.show({
          title: atd.t('notice.activeTitle', { count: activeLabels.length }),
          body: clip(
            atd.t('notice.activeBody', {
              sections: activeLabels.join(atd.t('list.separator')),
              chars: instructions.length,
              limit: INSTRUCTIONS_LIMIT,
            }),
            1900,
          ),
          tag: 'compact-keeper-rules',
        });
      } catch (error) {
        atd.log.warn('Could not show Compact Keeper notification:', error);
      }
    },
  },
});
