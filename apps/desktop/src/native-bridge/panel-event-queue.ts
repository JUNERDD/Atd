const MAX_PENDING = 32;

/** Buffers one-shot values until their real consumer is ready in this document. */
export class PanelEventQueue<T extends object> {
  private readonly waiting: T[] = [];
  private readonly consumers = new Map<(value: T) => void, () => void>();
  private ready = (_value: T) => this.consumers.size > 0;
  private flushing = false;

  constructor(
    private readonly signal: AbortSignal,
    private readonly name: string,
    private readonly deliver: (value: T) => void,
  ) {
    signal.addEventListener(
      'abort',
      () => {
        this.waiting.length = 0;
        for (const stop of this.consumers.values()) stop();
      },
      { once: true },
    );
  }

  setReady(ready: (value: T) => boolean): void {
    this.ready = ready;
    this.flush();
  }

  listen(listener: (value: T) => void, register: (listener: (value: T) => void) => () => void) {
    if (this.signal.aborted) return () => {};
    const existing = this.consumers.get(listener);
    if (existing) return existing;
    const stop = register(listener);
    const release = () => {
      if (this.consumers.get(listener) !== release) return;
      this.consumers.delete(listener);
      stop();
    };
    this.consumers.set(listener, release);
    this.flush();
    return release;
  }

  push(value: T): void {
    if (this.signal.aborted) return;
    this.waiting.push(value);
    this.flush();
    // A ready command may pass commands still waiting for a registration route.
    if (this.waiting.length > MAX_PENDING) {
      this.waiting.pop();
      console.warn(`Dropped a ${this.name} event because the Panel queue is full.`);
    }
  }

  flush(): void {
    if (this.flushing || this.signal.aborted) return;
    this.flushing = true;
    try {
      for (;;) {
        const index = this.waiting.findIndex(this.ready);
        if (index < 0) break;
        const [value] = this.waiting.splice(index, 1);
        if (value === undefined) break;
        try {
          this.deliver(value);
        } catch (error) {
          console.error(`A ${this.name} listener failed:`, error);
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
