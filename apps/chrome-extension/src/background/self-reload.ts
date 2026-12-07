import { BUILD_STAMP_FILE, isBuild, isBuildStamp } from '../build-stamp.ts';
import type { BackgroundDiagReporter } from '../diagnostics/recorder.ts';
import { summarizeError } from '../diagnostics/sanitize.ts';

/** How often a running dev worker reads the build stamp (`pollBuilds`). */
const DEV_POLL_MS = 1_000;
/**
 * The build this extension last loaded (a reload starts the build it was made for), and the tabs
 * whose content script the last reload cut off, to inject again. The keys keep their names from
 * when only the dev flavor reloaded itself, so a dev extension reloading onto this code keeps both.
 */
const LOADED_KEY = 'devBuild.loaded';
const TABS_KEY = 'devBuild.tabs';

export interface SelfReloadDeps {
  /** Tabs with a connected content script now. */
  contentTabs(): number[];
  /** Injects the content script into a tab that lacks one. */
  inject(tabId: number): Promise<boolean>;
  /** Whether this extension runs from another folder than the one Atd keeps for Chrome. */
  outdated(outdated: boolean): void;
  /** Persists pending diagnostics into local storage before `chrome.runtime.reload()`. */
  beforeReload(): Promise<void>;
  onDiagnostic: BackgroundDiagReporter;
}

/**
 * The extension reloads itself once a new build is in its folder (`build-stamp.ts`): the dev
 * flavor after `pnpm dev:extension` rebuilt it, the release flavor after Atd swapped a new build
 * into the folder it keeps for Chrome, so an update shows without a trip to chrome://extensions. A
 * reload cuts every content script off (each leaves its page as it found it), so the new worker
 * injects the content script again into the tabs that had one; their pages keep their state. An
 * open panel closes.
 *
 * The build the worker loaded is kept in storage, so a worker that stopped and wakes on an older
 * build than the one on disk reloads at once. Each `welcome` reads the stamp again (Atd sends one
 * whenever its folder changes); only the dev flavor also reads it every second (`pollBuilds`).
 */
export class SelfReload {
  private loaded: string | null = null;
  private reloading = false;
  private cutOff: number[] = [];
  /** Bumped by every `welcome`, so only the latest one decides whether this copy is outdated. */
  private welcomes = 0;
  private readonly started: Promise<string | null>;

  private readonly deps: SelfReloadDeps;

  constructor(deps: SelfReloadDeps) {
    this.deps = deps;
    this.started = this.start();
  }

  /**
   * The build this worker runs (`hello.build`), null when its stamp cannot be read. It never
   * settles when the stamp on disk is newer: the worker reloads, and its `hello` would name the
   * build it leaves.
   */
  build(): Promise<string | null> {
    return this.started;
  }

  /** Once `booted`: injects the content script again into the tabs the last reload cut off. */
  async restoreTabs(booted: Promise<void>): Promise<void> {
    await this.started;
    await booted;
    await Promise.all(this.cutOff.map((tabId) => this.deps.inject(tabId)));
    this.cutOff = [];
  }

  /** Reloads onto the build on disk when it is another one than this worker's. */
  async check(): Promise<void> {
    await this.started;
    await this.compare();
  }

  /**
   * `welcome` names the build in the folder Atd keeps for Chrome (`extensionBuild`). When it is
   * another build than this worker's, either that folder is this extension's and its files are
   * new (it reloads onto them), or this extension was loaded from some other folder, which never
   * updates: it is outdated until a `welcome` names its own build or none.
   */
  async welcomed(extensionBuild: string | undefined): Promise<void> {
    const welcome = ++this.welcomes;
    await this.started;
    const onDisk = await this.compare();
    if (welcome !== this.welcomes || this.reloading) return;
    if (extensionBuild === undefined || extensionBuild === this.loaded) this.deps.outdated(false);
    // Only files known to be unchanged prove another folder; an unreadable stamp keeps the verdict.
    else if (onDisk !== null && onDisk === this.loaded) this.deps.outdated(true);
  }

  private async start(): Promise<string | null> {
    let stored: Record<string, unknown> = {};
    try {
      stored = await chrome.storage.local.get([LOADED_KEY, TABS_KEY]);
      await chrome.storage.local.remove(TABS_KEY);
    } catch (error) {
      this.report('reload_restore_failed', error, 'Could not restore the loaded build');
    }
    const tabs = stored[TABS_KEY];
    this.cutOff = Array.isArray(tabs) ? tabs.filter(Number.isInteger) : [];
    const kept = stored[LOADED_KEY];
    this.loaded = isBuild(kept) ? kept : await readBuild();
    if (!isBuild(kept) && this.loaded !== null) {
      await chrome.storage.local.set({ [LOADED_KEY]: this.loaded }).catch((error: unknown) => {
        this.report('reload_keep_failed', error, 'Could not keep the loaded build');
      });
    }
    await this.compare();
    return this.reloading ? new Promise<never>(() => undefined) : this.loaded;
  }

  /** The stamp on disk; when it names another build than the loaded one, the reload starts. */
  private async compare(): Promise<string | null> {
    const onDisk = await readBuild();
    if (this.reloading || onDisk === null || onDisk === this.loaded) return onDisk;
    this.reloading = true;
    // Tabs not reached yet stay on the list, so a reload right on startup keeps them.
    const tabs = [...new Set([...this.cutOff, ...this.deps.contentTabs()])];
    try {
      await chrome.storage.local.set({ [LOADED_KEY]: onDisk, [TABS_KEY]: tabs });
    } catch (error) {
      // Without the new build kept, the next worker would find it newer and reload again, and so
      // on; this one stays and tries again at the next check.
      this.reloading = false;
      this.report('reload_keep_failed', error, 'Could not keep the build to reload onto');
      return onDisk;
    }
    await this.deps.beforeReload();
    chrome.runtime.reload();
    return onDisk;
  }

  private report(code: string, error: unknown, fallback: string): void {
    console.warn(`[atd] ${fallback}`, error);
    this.deps.onDiagnostic({
      level: 'warn',
      cat: 'storage',
      code,
      msg: summarizeError(error, fallback),
    });
  }
}

/** Dev flavor only: reads the stamp every second while the worker runs, once it booted current. */
export function pollBuilds(reload: SelfReload): void {
  void reload.build().then(() => setInterval(() => void reload.check(), DEV_POLL_MS));
}

/** The stamp of the build on disk, or null while there is none (between a build's writes). */
async function readBuild(): Promise<string | null> {
  try {
    const response = await fetch(chrome.runtime.getURL(BUILD_STAMP_FILE), { cache: 'no-store' });
    const stamp: unknown = response.ok ? await response.json() : null;
    return isBuildStamp(stamp) ? stamp.build : null;
  } catch {
    return null;
  }
}
