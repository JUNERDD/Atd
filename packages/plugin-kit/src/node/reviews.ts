import type { ResidentGrant } from '../model/records.js';
import type { ReviewedScope } from '../model/review.js';
import { checkEngine, engineMismatchMessage } from '../resolve/engine.js';
import { currentScope, reviewRecord } from '../resolve/review.js';
import type { InstallerContext } from './lifecycle.js';

/** The revision or permissions the user reviewed are no longer the installed ones. */
export class PluginReviewConflictError extends Error {
  constructor(
    readonly pluginId: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginReviewConflictError';
  }
}

/** The plugin's `engines.atd` range does not accept the host API version. */
export class PluginEngineError extends Error {
  constructor(
    readonly pluginId: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginEngineError';
  }
}

/** What the user saw when they accepted: the revision and its permissions hash. */
export interface ReviewedRevision {
  revision: string;
  permissionsHash: string;
}

/**
 * Records the installed revision's scope as reviewed, so all of it may run. `reviewed` must name
 * the installed revision and hash, so a review shown before an update or renormalization cannot
 * accept what replaced it.
 */
export function acceptPluginReview(
  context: InstallerContext,
  pluginId: string,
  reviewed: ReviewedRevision,
): Promise<ReviewedScope> {
  const { store, clock } = context;
  return context.mutex.run(async () => {
    const record = (await store.readRegistry()).plugins.find((plugin) => plugin.id === pluginId);
    if (record === undefined) throw new Error(`The plugin "${pluginId}" is not installed.`);
    if (
      record.revision !== reviewed.revision ||
      record.fingerprint.permissionsHash !== reviewed.permissionsHash
    ) {
      throw new PluginReviewConflictError(
        pluginId,
        `The plugin "${pluginId}" changed since it was reviewed; review it again.`,
      );
    }
    const scope = reviewRecord(
      record.revision,
      currentScope(record.plugin, record.fingerprint),
      clock.now().toISOString(),
    );
    await store.updateState((state) => {
      state.reviews[pluginId] = scope;
    });
    return scope;
  });
}

/** Throws `PluginEngineError` when an installed plugin's engine range rejects the host. */
export async function assertEnableable(context: InstallerContext, pluginId: string): Promise<void> {
  const record = (await context.store.readRegistry()).plugins.find(
    (plugin) => plugin.id === pluginId,
  );
  const engine =
    record === undefined ? undefined : checkEngine(record.plugin, context.hostApiVersion);
  if (engine !== undefined && !engine.compatible) {
    throw new PluginEngineError(pluginId, engineMismatchMessage(engine, context.hostApiVersion));
  }
}

/**
 * Records the user's answer to the installed runtime's `resident: true` request (C12) for its
 * current permissions hash; a later revision with another hash is not covered.
 */
export function setResidentGrant(
  context: InstallerContext,
  pluginId: string,
  granted: boolean,
): Promise<ResidentGrant> {
  const { store } = context;
  return context.mutex.run(async () => {
    const record = (await store.readRegistry()).plugins.find((plugin) => plugin.id === pluginId);
    if (record === undefined) throw new Error(`The plugin "${pluginId}" is not installed.`);
    if (granted && record.plugin.atd?.runtime?.resident !== true) {
      throw new Error(`The plugin "${pluginId}" does not ask to keep running.`);
    }
    const grant = { granted, permissionsHash: record.fingerprint.permissionsHash };
    await store.updateState((state) => {
      state.resident = { ...state.resident, [pluginId]: grant };
    });
    return grant;
  });
}
