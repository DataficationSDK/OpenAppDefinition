/**
 * When each schedule of an instance falls due next, kept in storage (see
 * "Rules" in core.md: a schedule that fell due while the app was not
 * running fires once when it resumes). One record per book, `$schedules`:
 * in the instance's shared values for the schedules that run for the
 * instance (an `every` rule with nobody present, a `refresh.every`), and in
 * a person's values for the `every` rules that run in their sessions. A
 * record maps a schedule's id to the ISO datetime it falls due next, and
 * holds only the schedules the definition has.
 *
 * A schedule faster than `SCHEDULE_WRITE_MS` writes its moment at most that
 * often while it runs; the moment it was last set to is kept here and
 * written when the instance stops or the session ends (`flush`). So after a
 * clean stop storage holds the exact moment: a restart fires once at once
 * when it passed, never for a moment that already fired, and otherwise
 * waits for it. After an end that was not clean, storage holds a moment at
 * most `SCHEDULE_WRITE_MS` old, so a restart fires once at once for it,
 * which may be a moment that already fired.
 *
 * Every write is a versioned save, one at a time per book: a save that
 * finds another host's newer record is made again on top of it, so two
 * hosts on one storage never lose each other's schedules. A schedule that
 * runs for the instance is claimed before it fires (`claim`): of two hosts
 * that fall due for the same moment, the one whose save moves the moment on
 * fires, and the other takes the new moment.
 */
import type { Clock } from './clock.ts';
import type { StateStorage, StorageKey } from './storage.ts';
import { isObject, messageOf } from './util.ts';
import { msFromIso } from './time.ts';

/** Attempts at a versioned save before giving up. */
const MAX_SAVES = 4;
/** A schedule faster than this keeps its moment in storage at most this often. */
export const SCHEDULE_WRITE_MS = 60_000;

export interface ScheduleBookOptions {
  storage: StateStorage;
  key: StorageKey;
  clock: Clock;
  /** The ids of the schedules the definition has: anything else is dropped. */
  known: ReadonlySet<string>;
  /** Whether the instance still runs: nothing is written after it stopped. */
  alive: () => boolean;
  /** Told of a storage failure. */
  problem: (message: string) => void;
}

/** What a claim found: this host fires, or another host fired for that moment and the schedule falls due next at `due`. */
export type Claim = { mine: true } | { mine: false; due: number };

export class ScheduleBook {
  private readonly o: ScheduleBookOptions;
  /** What storage held at the last load or save, by id, in ms. */
  private stored = new Map<string, number>();
  private version: string | null = null;
  /** The writes of this book, one after another. */
  private tail: Promise<unknown> = Promise.resolve();
  /** When each id was last written, on the clock, in ms. */
  private readonly written = new Map<string, number>();
  /** The moment each fast schedule was last set to that is not written yet, by id, in ms. */
  private readonly pending = new Map<string, number>();

  constructor(o: ScheduleBookOptions) {
    this.o = o;
  }

  /** Reads the record; one that holds schedules the definition no longer has is saved without them. */
  async load(): Promise<void> {
    let rec: { value: unknown; version: string } | undefined;
    try {
      rec = await this.o.storage.load(this.o.key);
    } catch (e) {
      this.o.problem(`the moments schedules fall due could not be read: ${messageOf(e)}`);
      return;
    }
    const raw = this.take(rec);
    if (rec !== undefined && raw.size !== this.stored.size) await this.write(() => true);
  }

  /** When a schedule falls due next, in ms, as kept: the last moment it was set to here, or what storage holds. */
  dueOf(id: string): number | undefined {
    return this.pending.get(id) ?? this.stored.get(id);
  }

  /**
   * Keeps the moment a schedule was set to fall due at. A schedule faster
   * than `SCHEDULE_WRITE_MS` is written at most that often; the moment of a
   * setting not written is kept for `flush`.
   */
  arm(id: string, due: number, intervalMs: number): Promise<void> {
    if (!this.o.known.has(id) || !Number.isFinite(due)) return Promise.resolve();
    this.pending.delete(id);
    if (this.stored.get(id) === due) return Promise.resolve();
    const fast = intervalMs < SCHEDULE_WRITE_MS;
    const now = msFromIso(this.o.clock.now());
    const last = this.written.get(id);
    if (fast && last !== undefined && now - last < SCHEDULE_WRITE_MS && now >= last) {
      this.pending.set(id, due);
      return Promise.resolve();
    }
    this.written.set(id, now);
    return this.queue(async () => {
      await this.write((m) => {
        if (m.get(id) === due) return false;
        m.set(id, due);
        return true;
      });
    });
  }

  /**
   * Writes the moments of fast schedules not written yet: the last save of a
   * book whose schedules stop (the instance stops, or a session ends). It is
   * made also once the instance no longer runs.
   */
  flush(): Promise<void> {
    if (this.pending.size === 0) return this.tail.then(() => undefined);
    const moments = new Map(this.pending);
    this.pending.clear();
    const now = msFromIso(this.o.clock.now());
    for (const id of moments.keys()) this.written.set(id, now);
    return this.queue(async () => {
      await this.write((m) => {
        let changed = false;
        for (const [id, due] of moments) {
          if (m.get(id) === due) continue;
          m.set(id, due);
          changed = true;
        }
        return changed;
      }, true);
    });
  }

  /**
   * Claims the firing of a schedule for the moment `firedFor`, moving its
   * kept moment on to `next`. Another host claimed it when what storage
   * holds is later than `firedFor`. When storage cannot be read or written
   * the schedule fires here: a schedule that fell due is not lost.
   */
  claim(id: string, firedFor: number, next: number): Promise<Claim> {
    return this.queue(async (): Promise<Claim> => {
      let taken: number | undefined;
      const ok = await this.write((m) => {
        const held = m.get(id);
        if (held !== undefined && held > firedFor) {
          taken = held;
          return false;
        }
        m.set(id, next);
        return true;
      });
      this.pending.delete(id);
      if (taken !== undefined) return { mine: false, due: taken };
      if (ok === 'conflict') {
        // Others kept writing: this host does not fire, and takes what is kept now, or one interval on.
        return { mine: false, due: this.stored.get(id) ?? next };
      }
      this.written.set(id, msFromIso(this.o.clock.now()));
      return { mine: true };
    });
  }

  /** Deletes the record. */
  remove(): Promise<void> {
    return this.queue(async () => {
      try {
        await this.o.storage.delete(this.o.key);
        this.stored.clear();
        this.version = null;
      } catch (e) {
        this.o.problem(`the moments schedules fall due could not be removed: ${messageOf(e)}`);
      }
    });
  }

  /** Waits for every write asked for so far. */
  settled(): Promise<unknown> {
    return this.tail;
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Takes a stored record as the book's: the moments of known schedules. Returns every moment it held. */
  private take(rec: { value: unknown; version: string } | undefined): Map<string, number> {
    const all = new Map<string, number>();
    this.stored = new Map();
    this.version = rec?.version ?? null;
    if (rec === undefined || !isObject(rec.value)) return all;
    for (const [id, at] of Object.entries(rec.value)) {
      const ms = typeof at === 'string' ? msFromIso(at) : Number.NaN;
      if (!Number.isFinite(ms)) {
        all.set(id, Number.NaN);
        continue;
      }
      all.set(id, ms);
      if (this.o.known.has(id)) this.stored.set(id, ms);
    }
    return all;
  }

  /**
   * Saves the book with `change` applied to what storage holds, made again
   * on a newer record. `change` returns whether there is anything to save.
   * Returns `true` when saved or nothing needed saving, `'conflict'` after
   * the last attempt found a newer record, `'failed'` when storage failed
   * or the instance stopped. `last` is the book's last save, made also once
   * the instance stopped.
   */
  private async write(change: (m: Map<string, number>) => boolean, last = false): Promise<true | 'conflict' | 'failed'> {
    for (let attempt = 0; attempt < MAX_SAVES; attempt++) {
      if (!last && !this.o.alive()) return 'failed';
      const m = new Map(this.stored);
      if (!change(m)) return true;
      const value: Record<string, string> = {};
      for (const [id, ms] of m) if (this.o.known.has(id) && Number.isFinite(ms)) value[id] = new Date(ms).toISOString();
      try {
        const r = await this.o.storage.save(this.o.key, value, this.version);
        if (r.ok) {
          this.version = r.version;
          this.stored = new Map(Object.entries(value).map(([id, at]) => [id, msFromIso(at)]));
          return true;
        }
        this.take(r.current);
      } catch (e) {
        this.o.problem(`the moments schedules fall due could not be kept: ${messageOf(e)}`);
        return 'failed';
      }
    }
    return 'conflict';
  }
}
