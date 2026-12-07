import { statSync } from 'node:fs';
import path from 'node:path';

/** On Windows a service operator can select Git Bash by its absolute executable path. */
function selectedGitBash(): string | undefined {
  const file = process.env.AI_AGENT_GIT_BASH?.trim();
  if (process.platform !== 'win32' || !file) return undefined;
  if (
    !path.isAbsolute(file) ||
    path.basename(file).toLowerCase() !== 'bash.exe' ||
    !statSync(file, { throwIfNoEntry: false })?.isFile()
  )
    throw new Error(
      'AI_AGENT_GIT_BASH must name an installed Git Bash executable by absolute path.',
    );
  return file;
}

export const gitBash = selectedGitBash();
export const usesPowerShell = process.platform === 'win32' && !gitBash;
