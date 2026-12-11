import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { packPluginBundle } from '../../apps/website/plugins-pack.ts';
import { isPluginName } from '../../packages/plugin-kit/dist/index.js';
import { createPluginInstaller } from '../../packages/plugin-kit/dist/node.js';

const run = promisify(execFile);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const digest = (value) => createHash('sha512').update(value).digest('hex');

export const git = async (cwd, ...args) => (await run('git', args, { cwd })).stdout.trim();

function checkedSource(submission) {
  const { id, repository, commit, subdir = '', version, license } = submission;
  if (!isPluginName(id) || !/^[a-f0-9]{40}$/.test(commit) || !version || !license) {
    throw new Error('A submission requires a valid plugin id, version, full commit and license.');
  }
  if (
    !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(repository) ||
    subdir.split('/').some((part) => part === '..' || part === '.') ||
    path.isAbsolute(subdir)
  ) {
    throw new Error('A submission requires a GitHub repository and a relative plugin directory.');
  }
  return { repository, commit, subdir };
}

/** Produces the exact archive and review record for approval, with no author code execution. */
export async function prepareSubmission(submission, outDir, { localSource, previous } = {}) {
  const source = checkedSource(submission);
  const work = await mkdtemp(path.join(tmpdir(), 'atd-plugin-submission-'));
  try {
    await git(work, 'init', '--quiet');
    await git(
      work,
      'fetch',
      '--quiet',
      '--depth=1',
      localSource ?? source.repository,
      source.commit,
    );
    await git(work, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
    if ((await git(work, 'rev-parse', 'HEAD')) !== source.commit)
      throw new Error('Unexpected Git commit.');
    const bundle = await realpath(path.join(work, source.subdir));
    const root = await realpath(work);
    if (bundle !== root && !bundle.startsWith(root + path.sep))
      throw new Error('Plugin directory escapes its repository.');

    // Keep the review profile outside the directory being copied when the plugin is at repo root.
    const reviewRoot = await mkdtemp(path.join(tmpdir(), 'atd-submission-review-'));
    try {
      const reviewer = createPluginInstaller({
        root: reviewRoot,
        hostApiVersion: '1.0.0',
        secrets: {
          get: async () => undefined,
          set: async () => {},
          delete: async () => {},
        },
      });
      const preview = await reviewer.preview({ kind: 'local', path: bundle });
      const { id, version } = submission;
      if (
        preview.plugin.manifest.name !== id ||
        preview.plugin.manifest.version !== version ||
        preview.plugin.diagnostics.some((item) => item.severity === 'error')
      ) {
        throw new Error(`The pinned source is not a valid ${id}@${version} bundle.`);
      }
      const installed = await reviewer.install(preview.previewId);
      const packed = packPluginBundle(id, reviewer.revisionDir(id, installed.revision));
      if (packed.bytes > 50 * 1024 * 1024) throw new Error('Plugin archive exceeds 50 MiB.');
      const { source: _localPath, ...review } = preview.review;
      if (review.runtime) review.runtime = { ...review.runtime, trustedEligible: false };
      const proposal = {
        source,
        maintainer: submission.maintainer,
        license: submission.license,
        entry: {
          id,
          version,
          updated: submission.updated,
          tarball: packed.tarballPath,
          integrity: packed.integrity,
          bytes: packed.bytes,
          engines: { atd: preview.plugin.atd?.engines?.atd ?? '*' },
          layer: submission.layer,
          category: submission.category,
          title: submission.title,
          tagline: submission.summary,
          summary: submission.summary,
          icon: null,
          setupKind: submission.setupKind,
          featured: false,
        },
        review,
        diagnostics: preview.plugin.diagnostics,
        previousScope: previous?.review ?? null,
      };
      const reviewJson = json(proposal);
      await mkdir(outDir, { recursive: true });
      await writeFile(path.join(outDir, 'package.tgz'), packed.data, { flag: 'wx' });
      await writeFile(path.join(outDir, 'review.json'), reviewJson, { flag: 'wx' });
      await writeFile(path.join(outDir, 'submission.json'), json(submission), { flag: 'wx' });
      return { directory: outDir, id, version, reviewSha512: digest(reviewJson) };
    } finally {
      await rm(reviewRoot, { recursive: true, force: true });
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Assembles a complete active snapshot using only approved reviews and their original bytes. */
export async function assembleApproved(approvals, targetsDir, generatedAt) {
  const plugins = [];
  const seen = new Set();
  for (const approval of approvals) {
    const review = await readFile(path.join(approval.directory, 'review.json'));
    if (digest(review) !== approval.reviewSha512) throw new Error('The approved review changed.');
    const { entry } = JSON.parse(review.toString('utf8'));
    if (
      entry.id !== approval.id ||
      entry.version !== approval.version ||
      seen.has(entry.id) ||
      !/^\/plugins\/packages\/[a-z0-9.-]+-[a-f0-9]{16}\.tgz$/.test(entry.tarball)
    ) {
      throw new Error('Invalid catalog approval.');
    }
    const archive = await readFile(path.join(approval.directory, 'package.tgz'));
    if (
      `sha512-${Buffer.from(digest(archive), 'hex').toString('base64')}` !== entry.integrity ||
      archive.byteLength !== entry.bytes
    )
      throw new Error('The approved plugin archive changed.');
    const target = path.join(targetsDir, entry.tarball.slice(1));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, archive, { flag: 'wx' });
    seen.add(entry.id);
    plugins.push(entry);
  }
  await mkdir(targetsDir, { recursive: true });
  await writeFile(
    path.join(targetsDir, 'catalog.json'),
    json({ version: 1, generatedAt, plugins }),
    { flag: 'wx' },
  );
}
