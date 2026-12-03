import { realpath } from 'node:fs/promises';
import type { InstalledPlugin } from '@atd/plugin-kit';
import type {
  PluginDevPushAnswer,
  PluginDevPushRefusal,
  PluginDevReport,
} from '@atd/agent-contracts';
import type { ShellPresenter } from '../../capabilities/shell-present.js';
import { ConflictError } from '../../errors.js';
import type { Logger } from '../../logging.js';
import { buildProject, checkProject } from '../authoring/project-build.js';
import { authoringWorkDir, sweepStaleBuilds } from '../authoring/results.js';
import type { PluginDevelopmentMode } from '../development.js';
import { isLocal } from '../development-state.js';
import { PluginHost } from '../host.js';
import { checkedPreview } from '../routes.js';

/**
 * `atd plugin push` in the service: build the project, then hand the bundle in `.atd/build` to the
 * user's own flows. A plugin already installed from that folder reinstalls as development mode
 * does, and nothing more: an off plugin stays off, and a revision that asks for more than the user
 * reviewed runs only the reviewed scope while Atd opens its page. A plugin not installed yet is a
 * preview whose install review Atd opens; the user installs and turns it on there. A name another
 * source or folder holds is refused. Nothing here installs, enables, accepts a review, grants or
 * trusts.
 */

export interface PushDeps {
  dataDir: string;
  log: Logger;
  development: PluginDevelopmentMode;
  presenter: Pick<ShellPresenter, 'open'>;
}

/** `check` or `build` with the service's toolchain, in its authoring scratch folder. */
export async function runInService(
  command: 'check' | 'build',
  project: string,
  dataDir: string,
): Promise<PluginDevReport> {
  await sweepStaleBuilds(dataDir);
  const run = command === 'check' ? checkProject : buildProject;
  return run(project, { ran: 'service', workRoot: authoringWorkDir(dataDir) });
}

/** Why a plugin installed as `current` keeps a push of `folder` from reaching the user. */
function refusal(
  current: InstalledPlugin,
  folder: string,
  build: PluginDevReport,
): PluginDevPushRefusal | undefined {
  const id = current.id;
  if (!isLocal(current))
    return {
      reason: 'name-conflict',
      pluginId: id,
      message: `A plugin named "${id}" is already installed from ${current.source.kind}. The user removes it in Settings, or rename this plugin.`,
      build,
    };
  if (current.source.path === folder) return undefined;
  return {
    reason: 'other-folder',
    pluginId: id,
    message: `"${id}" is already installed from the folder ${current.source.path}. The user removes that copy in Settings, or rename this plugin.`,
    build,
  };
}

export async function pushProject(project: string, deps: PushDeps): Promise<PluginDevPushAnswer> {
  const build = await runInService('build', project, deps.dataDir);
  if (!build.ok || build.output === undefined || build.pluginId === undefined) return build;
  const pluginId = build.pluginId;
  const folder = await realpath(build.output);
  const host = await PluginHost.for(deps.dataDir, deps.log);
  const current = (await host.installer.list()).find((plugin) => plugin.id === pluginId);

  const refused = current && refusal(current, folder, build);
  if (refused) return refused;
  if (!current) {
    const preview = await checkedPreview(host.installer.preview({ kind: 'local', path: folder }));
    const { shown } = await deps.presenter.open({
      kind: 'pluginReview',
      previewId: preview.previewId,
    });
    return { state: 'review-requested', pluginId, previewId: preview.previewId, shown, build };
  }

  void deps.development.reinstall(pluginId);
  await deps.development.idle(pluginId);
  const failure = deps.development.failure(pluginId);
  if (failure) return { state: 'reinstall-failed', pluginId, failure, build };
  const plugin = (await host.view()).catalog.plugins.find((entry) => entry.id === pluginId);
  if (!plugin?.revision)
    throw new ConflictError(`The plugin "${pluginId}" was removed while it reinstalled.`);
  const { revision, enabled } = plugin;
  if (plugin.review?.state === 'needs-review') {
    const { shown } = await deps.presenter.open({ kind: 'plugin', pluginId });
    return { state: 'needs-review', pluginId, revision, enabled, shown, build };
  }
  // An off plugin the push brought nothing new to waits for the user to turn it on; a new
  // revision is an update either way, and `enabled` says whether it runs.
  return enabled || revision !== current.revision
    ? { state: 'updated', pluginId, revision, enabled, build }
    : { state: 'installed-disabled', pluginId, revision, enabled: false, build };
}
