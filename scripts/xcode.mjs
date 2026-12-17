// Shared by the developer preflight and hosted Swift checks.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const baselineXcode = readFileSync(
  new URL('../.xcode-version', import.meta.url),
  'utf8',
).trim();
export const compatibilityXcode = '27.3';
// Remove once GitHub's xcode-27 image ships the target version.
export const hostedFallbackXcode = '27.2';

/** Resolve one installed Xcode for this job without changing the runner's system default. */
function selectForCI(lane) {
  if (!['baseline', 'compatibility'].includes(lane)) {
    throw new Error('Expected baseline or compatibility.');
  }
  const requested = lane === 'baseline' ? baselineXcode : compatibilityXcode;
  const developerDir = (version) => `/Applications/Xcode_${version}.app/Contents/Developer`;
  let version = requested;
  if (
    lane === 'compatibility' &&
    !existsSync(developerDir(requested)) &&
    process.env.ALLOW_XCODE_FALLBACK === 'true'
  ) {
    version = hostedFallbackXcode;
  }
  if (!/^\d+\.\d+(\.\d+)?$/.test(version) || !existsSync(developerDir(version))) {
    throw new Error(`Xcode ${version} is missing on this runner (requested ${requested}).`);
  }
  const env = { ...process.env, DEVELOPER_DIR: developerDir(version) };
  const actual = execFileSync('xcodebuild', ['-version'], { env, encoding: 'utf8' });
  if (actual.split('\n')[0] !== `Xcode ${version}`)
    throw new Error(`Expected Xcode ${version}, got ${actual}`);
  console.log(actual);
  execFileSync('swift', ['--version'], { env, stdio: 'inherit' });
  appendFileSync(process.env.GITHUB_ENV, `DEVELOPER_DIR=${env.DEVELOPER_DIR}\n`);
  const summary =
    version === requested
      ? `Selected Xcode ${version}.`
      : `Xcode ${requested} unavailable. Running with Xcode ${version}. This run does not verify ${requested}.`;
  if (version !== requested) console.log(`::warning::${summary}`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) selectForCI(process.argv[2]);
