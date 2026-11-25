/**
 * Serial execution. Work on one app instance (the root and all of its parts)
 * runs one item at a time in arrival order. `settled()` resolves once no item
 * is queued or running and no tracked background work is in flight.
 */

export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pendingCount = 0;
  private readonly background = new Set<Promise<unknown>>();
  private waiters: (() => void)[] = [];
  /** Tasks that started and have not ended. */
  private active = 0;

  /** Runs `task` after every earlier task. The returned promise settles with the task. */
  run<T>(task: () => Promise<T>): Promise<T> {
    this.pendingCount++;
    const go = (): Promise<T> => {
      this.active++;
      let work: Promise<T>;
      try {
        work = task();
      } catch (e) {
        this.active--;
        throw e;
      }
      const end = (): void => {
        this.active--;
      };
      work.then(end, end);
      return work;
    };
    const result = this.tail.then(go, go);
    this.tail = result.then(
      () => this.done(),
      () => this.done(),
    );
    return result;
  }

  /** Tracks work that runs outside the queue (a provider call) so `settled` waits for it. */
  track<T>(work: Promise<T>): Promise<T> {
    this.background.add(work);
    const clear = (): void => {
      this.background.delete(work);
      this.check();
    };
    work.then(clear, clear);
    return work;
  }

  /** Whether a task is running now: work queued after it waits for it. */
  get busy(): boolean {
    return this.active > 0;
  }

  get idle(): boolean {
    return this.pendingCount === 0 && this.background.size === 0;
  }

  private done(): void {
    this.pendingCount--;
    this.check();
  }

  private check(): void {
    if (!this.idle) return;
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  /** Resolves when the queue is empty and no tracked work is in flight. */
  settled(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.idle) {
        // Let tasks scheduled by the last completion enqueue first.
        Promise.resolve().then(() => (this.idle ? resolve() : this.waiters.push(resolve)));
      } else {
        this.waiters.push(resolve);
      }
    });
  }
}
