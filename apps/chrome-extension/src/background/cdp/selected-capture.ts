import { isScrollDirection } from '../../content/selected-scroll.ts';
import type { CaptureSelection } from '../../channel/protocol.ts';
import type { SelectedAuthority } from '../windows-page-access.ts';
import type { Debuggee } from './debuggee.ts';
import type { CdpOutbound } from './messages.ts';

/**
 * One screenshot of the active tab whose page the person attached to their ask. This path has
 * no browser session or child sessions. The renderer never controls Chrome's CDP parameters.
 */
export class SelectedCapture {
  private closed = false;
  private frameChanged = false;
  private used = false;
  private dispatched = false;
  private active = false;
  private settled = false;
  private workUnconfirmed = false;

  private readonly scope: CaptureSelection;
  private readonly authority: SelectedAuthority;
  private readonly admitted: Promise<boolean>;
  private readonly end: number;
  private readonly deps: { debuggee: Debuggee; visibleTabs(): readonly number[] };
  private readonly emit: (response: CdpOutbound) => void;
  private readonly onSettled: () => void;

  constructor(
    scope: CaptureSelection,
    deps: { debuggee: Debuggee; visibleTabs(): readonly number[] },
    authority: SelectedAuthority,
    emit: (response: CdpOutbound) => void,
    onSettled: () => void = () => {},
    admitted: Promise<boolean> = Promise.resolve(true),
  ) {
    this.scope = scope;
    this.authority = authority;
    this.admitted = admitted;
    const ttl = scope.deadline - Date.now();
    this.end =
      Number.isSafeInteger(scope.deadline) && ttl > 0 && ttl <= 5_000 ? performance.now() + ttl : 0;
    this.deps = deps;
    this.emit = emit;
    this.onSettled = onSettled;
  }

  close(): void {
    this.closed = true;
    if (!this.pending() && !this.settled) {
      this.settled = true;
      this.onSettled();
    }
  }

  frameEvent(tabId: number, method: string): void {
    if (
      this.active &&
      tabId === this.scope.tabId &&
      (method === 'Page.frameAttached' ||
        method === 'Page.frameDetached' ||
        method === 'Page.frameNavigated' ||
        method === 'Page.navigatedWithinDocument' ||
        method === 'Page.frameSubtreeWillBeDetached' ||
        method === 'Target.attachedToTarget' ||
        method === 'Target.detachedFromTarget')
    )
      this.frameChanged = true;
  }

  reconcile(): void {
    if (!this.deps.visibleTabs().includes(this.scope.tabId)) this.close();
  }

  withdraw(tabId: number): void {
    if (tabId === this.scope.tabId) this.close();
  }

  pending(): boolean {
    return this.active || this.workUnconfirmed;
  }

  usedTab(): number | undefined {
    return this.used && this.active ? this.scope.tabId : undefined;
  }

  async handle(text: string): Promise<void> {
    const command = commandObject(text);
    if (command === undefined || this.closed || this.dispatched) return;
    const id: unknown = Reflect.get(command, 'id');
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return;
    try {
      const params: unknown = Reflect.get(command, 'params');
      const method: unknown = Reflect.get(command, 'method');
      if (Reflect.has(command, 'sessionId'))
        throw new Error('A selected operation takes no session.');
      if (method === 'Atd.scrollSelected') {
        this.dispatched = true;
        this.active = true;
        await this.requireAdmission();
        await this.scroll(id, params);
        return;
      }
      if (
        method !== 'Page.captureScreenshot' ||
        (params !== undefined &&
          (typeof params !== 'object' ||
            params === null ||
            Array.isArray(params) ||
            Object.keys(params).length !== 0))
      ) {
        throw new Error('This connection can capture or scroll only the selected tab.');
      }
      this.dispatched = true;
      this.active = true;
      await this.requireAdmission();
      await this.requireVisible();
      this.used = true;
      const { tabId, targetId, url } = this.scope;
      const debuggee = this.deps.debuggee;
      await debuggee.attach(tabId);
      await this.requireVisible();
      await debuggee.send(tabId, undefined, 'Page.enable', {});
      await this.requireVisible();
      const target = await debuggee.targetInfo(tabId);
      if (target.targetId !== targetId || target.url !== url) {
        throw new Error('The selected Chrome page changed.');
      }
      const revision = await this.documentRevision();
      await this.requireVisible();
      const before = await this.selectedDocument();
      if (this.closed || !this.withinGrant() || before?.document !== this.authority.document)
        throw new Error('The page is unavailable for capture.');
      // A lost debugger connection may reject while Chrome still has the command. Only an
      // actual image response lets this worker prove completion after dispatch.
      this.workUnconfirmed = true;
      const result = await debuggee.send(tabId, undefined, 'Page.captureScreenshot', {
        format: 'jpeg',
        quality: 58,
        fromSurface: true,
        captureBeyondViewport: false,
      });
      this.workUnconfirmed = false;
      if (this.closed) return;
      if (!this.withinGrant()) throw new Error('The selected capture expired.');
      if ((await this.documentRevision()) !== revision) {
        throw new Error('The selected Chrome page navigated.');
      }
      await this.requireVisible();
      const after = await this.selectedDocument();
      if (
        !this.withinGrant() ||
        after?.document !== before.document ||
        after.epoch !== before.epoch
      )
        throw new Error('The selected page or focused control changed.');
      if (!this.closed && this.withinGrant())
        this.emit({ id, result: { ...result, document: before.document } });
    } catch {
      if (!this.closed && this.authority.live())
        this.emit({
          id,
          error: { code: -32000, message: 'The selected page could not be captured.' },
        });
    } finally {
      this.active = false;
      this.close();
    }
  }

  private async selectedDocument(): Promise<{ document: string; epoch: number } | undefined> {
    try {
      const result: unknown = await chrome.tabs.sendMessage(
        this.scope.tabId,
        { type: 'atd.selected-document', url: this.scope.url },
        { frameId: 0 },
      );
      if (typeof result !== 'object' || result === null) return undefined;
      const document: unknown = Reflect.get(result, 'document');
      const epoch: unknown = Reflect.get(result, 'epoch');
      return validDocument(document) &&
        typeof epoch === 'number' &&
        Number.isSafeInteger(epoch) &&
        epoch >= 0
        ? { document, epoch }
        : undefined;
    } catch {
      return undefined;
    }
  }

  private async scroll(id: number, params: unknown): Promise<void> {
    if (typeof params !== 'object' || params === null || Object.keys(params).length !== 3)
      throw new Error('Only one bounded viewport scroll is available.');
    const direction: unknown = Reflect.get(params, 'direction');
    const document: unknown = Reflect.get(params, 'document');
    const deadline: unknown = Reflect.get(params, 'deadline');
    if (
      !isScrollDirection(direction) ||
      document !== this.authority.document ||
      typeof deadline !== 'number' ||
      !Number.isSafeInteger(deadline) ||
      deadline > this.scope.deadline
    )
      throw new Error('The scroll scope was malformed.');
    await this.requireVisible();
    const before = await this.selectedDocument();
    if (
      this.closed ||
      !this.withinGrant() ||
      deadline <= Date.now() ||
      before?.document !== document
    )
      throw new Error('The selected scroll expired.');
    this.workUnconfirmed = true;
    const reply: unknown = await chrome.tabs.sendMessage(
      this.scope.tabId,
      { type: 'atd.selected-scroll', url: this.scope.url, direction, document, deadline },
      { frameId: 0 },
    );
    const scroll: unknown =
      typeof reply === 'object' && reply !== null ? Reflect.get(reply, 'scroll') : null;
    if (scroll !== 'moved' && scroll !== 'boundary' && scroll !== 'refused')
      throw new Error('The selected scroll has no terminal receipt.');
    this.workUnconfirmed = false;
    if (this.closed) return;
    await this.requireVisible();
    const after = await this.selectedDocument();
    if (
      this.closed ||
      !this.withinGrant() ||
      deadline <= Date.now() ||
      after?.document !== document ||
      after.epoch !== before.epoch
    )
      throw new Error('The selected scroll expired.');
    this.emit({ id, result: { scroll } });
  }

  private withinGrant(): boolean {
    return (
      this.authority.live() &&
      !this.frameChanged &&
      Date.now() < this.scope.deadline &&
      performance.now() < this.end
    );
  }

  private async requireAdmission(): Promise<void> {
    if (!(await this.admitted) || this.closed || !this.withinGrant())
      throw new Error('The selected page is unavailable.');
  }

  private async requireVisible(): Promise<void> {
    const tab = await chrome.tabs.get(this.scope.tabId);
    const window = await chrome.windows.get(tab.windowId);
    const selected = await this.authority.current();
    if (
      this.closed ||
      !selected ||
      !this.withinGrant() ||
      !this.deps.visibleTabs().includes(this.scope.tabId) ||
      tab.url !== this.scope.url ||
      tab.pendingUrl !== undefined ||
      !tab.active ||
      !window.focused
    ) {
      throw new Error('The selected Chrome page is no longer visible.');
    }
  }

  private async documentRevision(): Promise<string> {
    const result = await this.deps.debuggee.send(
      this.scope.tabId,
      undefined,
      'Page.getFrameTree',
      {},
    );
    const frameTree: unknown = Reflect.get(result, 'frameTree');
    if (typeof frameTree !== 'object' || frameTree === null)
      throw new Error('No selected frame tree.');
    const children: unknown = Reflect.get(frameTree, 'childFrames');
    if (children !== undefined && (!Array.isArray(children) || children.length > 0))
      throw new Error('A screenshot cannot isolate the selected top-level document.');
    const frame: unknown = Reflect.get(frameTree, 'frame');
    if (typeof frame !== 'object' || frame === null)
      throw new Error('The selected Chrome document changed.');
    const url: unknown = Reflect.get(frame, 'url');
    const fragment: unknown = Reflect.get(frame, 'urlFragment');
    if (
      typeof url !== 'string' ||
      `${url}${typeof fragment === 'string' ? fragment : ''}` !== this.scope.url
    )
      throw new Error('The selected Chrome document changed.');
    const loader: unknown = Reflect.get(frame, 'loaderId');
    if (typeof loader !== 'string' || loader.length === 0) throw new Error('No document revision.');
    return loader;
  }
}

function commandObject(text: string): object | undefined {
  if (text.length > 256) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function validDocument(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/u.test(value);
}
