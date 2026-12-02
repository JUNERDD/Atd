/**
 * Orders the app service after the one-time move of user apps into plugins (plugin-system T7,
 * C38 §5). The migrator settles a data directory's gate once every app has been migrated, has
 * failed (it stays a legacy app until the next start) or needed nothing, and it settles even when
 * the plugin host could not be created. The app service waits for the gate before it lists legacy
 * apps, so no app is served from both places.
 */
const gates = new Map<string, PromiseWithResolvers<void>>();

function gate(dataDir: string): PromiseWithResolvers<void> {
  let entry = gates.get(dataDir);
  if (!entry) {
    entry = Promise.withResolvers<void>();
    gates.set(dataDir, entry);
  }
  return entry;
}

/** Resolves once the migration for `dataDir` settled; it never rejects. */
export function appsMigrationSettled(dataDir: string): Promise<void> {
  return gate(dataDir).promise;
}

/** Called by the migrator exactly when its pass for `dataDir` ends, whatever the outcome. */
export function settleAppsMigration(dataDir: string): void {
  gate(dataDir).resolve();
}

/**
 * Forgets `dataDir`'s settled gate when its service stops, so a later start in the same process
 * waits for its own pass instead of the one already settled.
 */
export function releaseAppsMigrationGate(dataDir: string): void {
  gates.delete(dataDir);
}
