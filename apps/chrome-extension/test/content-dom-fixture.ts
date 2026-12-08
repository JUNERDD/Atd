import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

let hooksInstalled = false;

/** Installs Node module hooks so Vite `.json` and `?raw` SVG imports resolve directly in tests. */
export function installContentModuleHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const symbolSvgPath = fileURLToPath(
    new URL('../../../packages/ui/src/assets/brands/atd/symbol.svg', import.meta.url),
  );
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@atd/ui/assets/brands/atd/symbol.svg?raw') {
        return { url: 'virtual:atd-symbol.svg?raw', shortCircuit: true };
      }
      if (specifier.endsWith('.css?inline')) {
        return { url: `virtual:${specifier}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === 'virtual:atd-symbol.svg?raw') {
        const raw = readFileSync(symbolSvgPath, 'utf8');
        return {
          format: 'module',
          shortCircuit: true,
          source: `export default ${JSON.stringify(raw)};`,
        };
      }
      if (url.startsWith('virtual:') && url.endsWith('.css?inline')) {
        return { format: 'module', shortCircuit: true, source: 'export default "";' };
      }
      if (url.endsWith('.json') && context.importAttributes?.type !== 'json') {
        const json = readFileSync(fileURLToPath(url), 'utf8');
        return { format: 'module', shortCircuit: true, source: `export default ${json};` };
      }
      if (url.startsWith('file://') && url.endsWith('.ts') && url.includes('/src/content/')) {
        const source = readFileSync(fileURLToPath(url), 'utf8');
        const { code } = transformSync(source, { loader: 'ts', format: 'esm' });
        return { format: 'module', shortCircuit: true, source: code };
      }
      return nextLoad(url, context);
    },
  });
}

export class FakeElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly children: (FakeElement | string)[] = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  private readonly classes = new Set<string>();
  className = '';
  value = '';
  hidden = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  title = '';
  placeholder = '';
  scrollLeft = 0;
  scrollTop = 0;
  scrollHeight = 22;
  clientWidth = 240;
  clientHeight = 200;
  offsetWidth = 40;
  offsetHeight = 20;
  isConnected = false;

  readonly style = { setProperty: () => {} };
  readonly classList = {
    add: (...names: string[]) => {
      for (const name of names) this.classes.add(name);
    },
    remove: (...names: string[]) => {
      for (const name of names) this.classes.delete(name);
    },
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
      return on;
    },
    contains: (name: string) => this.classes.has(name),
  };
  readonly dataset: Record<string, string | undefined>;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: (_target, key) =>
          typeof key === 'string'
            ? this.attributes.get(`data-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`)
            : undefined,
        set: (_target, key, value) => {
          if (typeof key === 'string') {
            this.attributes.set(
              `data-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`,
              String(value),
            );
          }
          return true;
        },
      },
    );
  }

  get textContent(): string {
    return this.children
      .map((child) => (typeof child === 'string' ? child : child.textContent))
      .join('');
  }

  set textContent(value: string) {
    this.children.length = 0;
    if (value) this.children.push(value);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'hidden') this.hidden = true;
    if (name === 'disabled') this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name === 'disabled') this.disabled = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const on = force ?? !this.attributes.has(name);
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
    return on;
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }

  appendChild<T extends FakeElement | string>(node: T): T {
    this.children.push(node);
    return node;
  }

  prepend(...nodes: (FakeElement | string)[]): void {
    this.children.unshift(...nodes);
  }

  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) listener({});
  }

  focus(): void {}
  setSelectionRange(): void {}
  getRootNode(): FakeElement {
    return this;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight };
  }
}

export function collectActs(node: unknown): string[] {
  if (!(node instanceof FakeElement)) return [];
  const acts: string[] = [];
  const act = node.getAttribute('data-act');
  if (act !== null) acts.push(act);
  for (const child of node.children) acts.push(...collectActs(child));
  return acts;
}

export function findAct(node: unknown, act: string): FakeElement | null {
  if (!(node instanceof FakeElement)) return null;
  if (node.getAttribute('data-act') === act) return node;
  for (const child of node.children) {
    const found = findAct(child, act);
    if (found) return found;
  }
  return null;
}

export function installContentDom() {
  const timers: { id: number; delay: number; cleared: boolean }[] = [];
  let nextTimer = 1;
  const body = new FakeElement('body');
  const html = new FakeElement('html');
  const location = {
    hostname: 'example.com',
    origin: 'https://example.com',
    href: 'https://example.com/page',
  };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      i18n: { getUILanguage: () => 'en' },
      storage: { local: { get: () => new Promise(() => {}) } },
    },
  });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: FakeElement });
  Object.defineProperty(globalThis, 'ShadowRoot', {
    configurable: true,
    value: class FakeShadowRoot {},
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: body,
      body,
      documentElement: html,
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location,
      addEventListener: () => {},
      setTimeout: (_fn: () => void, delay = 0) => {
        const id = nextTimer++;
        timers.push({ id, delay, cleared: false });
        return id;
      },
      clearTimeout: (id: number) => {
        const entry = timers.find((timer) => timer.id === id);
        if (entry) entry.cleared = true;
      },
    },
  });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
  Object.defineProperty(globalThis, 'addEventListener', { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => {} }),
  });
  Object.defineProperty(globalThis, 'clearTimeout', {
    configurable: true,
    value: (id: number) => {
      const entry = timers.find((timer) => timer.id === id);
      if (entry) entry.cleared = true;
    },
  });
  return { timers };
}
