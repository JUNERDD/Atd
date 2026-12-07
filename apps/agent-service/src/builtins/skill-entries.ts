import { BUILTIN_SKILL_HISTORY, type BuiltinSkillName } from './skill-history.js';

/**
 * Product skill version manifest, imported by `builtins/manifest.ts`.
 *
 * Released version fingerprints and historical changelog notes live in `builtins/skill-history.ts`
 * (see `builtins/manifest.ts` for the upgrade and fingerprint rules).
 */
export interface BuiltinSkillEntry {
  id: string;
  kind: 'skill';
  name: BuiltinSkillName;
  version: number;
  history: readonly string[];
}

function skill(name: BuiltinSkillName, version: number): BuiltinSkillEntry {
  return {
    id: `skill:${name}`,
    kind: 'skill',
    name,
    version,
    history: BUILTIN_SKILL_HISTORY[name],
  };
}

/** Product skills, installed as whole directories into `<atdHome>/skills/<name>`. */
export const BUILTIN_SKILL_ENTRIES: readonly BuiltinSkillEntry[] = [
  skill('create-skill', 9),
  skill('create-subagent', 8),
  skill('create-mcp', 6),
  skill('plan-mode', 2),
  skill('grill-me', 1),
  skill('create-memory', 4),
  skill('create-command', 16),
  skill('create-automation', 8),
  skill('create-app', 7),
  skill('computer-use', 42),
  skill('generative-ui', 3),
  skill('file-loader', 5),
  skill('create-plugin', 3),
];
