/**
 * The drafts that run: each on the reference host, as its default owner,
 * with the drafts folder as the one folder the host may read. At most a few
 * run at once; a changed draft that runs is started in place of the running
 * version, so the page that is open becomes the new version at the same
 * address. Addresses live as long as this process.
 */
import { basename } from 'node:path';
import { DEFAULT_PERSON, HostError, runApp, terminalText } from '@openappdefinition/host';
import type { RunOptions, RunningApp } from '@openappdefinition/host';
import { draftNameProblem } from './drafts.ts';
import type { DraftRefusal, Drafts, StartCopy } from './drafts.ts';
import { BETWEEN_VERSIONS_MS, BROWSER_DEVICE, CHAT_DEVICE, OwnerRecords, heldWords, sameDigests } from './server-owner.ts';
import type { FileDigests, HeldBack, RunRecord } from './server-owner.ts';

/** Drafts that run at once, at most, by default. */
export const MAX_RUNNING = 3;
/**
 * The longest the checks of a version, with its sample document, may have
 * taken in a thread, in milliseconds of the thread's processor time, for
 * the server to start it: the host
 * checks it again on the server's own thread as it starts it.
 */
export const MAX_START_CHECK_MS = 2000;
/** Log lines kept in memory for each draft. */
export const MAX_LOG_LINES = 200;
/** How often the drafts that run here are looked at for a change written by another process, in milliseconds. */
export const FOLLOW_MS = 1000;
/**
 * When a version whose checks could not be timed in time is timed again by
 * the follower, in milliseconds after each such timing: after the first,
 * then after the second; after the third it is left until its files change
 * or an `open` asks.
 */
export const NOT_IN_TIME_AGAIN_MS: readonly number[] = Object.freeze([5000, 30_000]);
/**
 * The longest `locate` waits, in milliseconds, for a draft's app that is
 * between two versions at that moment: the one before has stopped serving
 * and the one started in its place does not serve, or has no record, yet.
 * The same bound holds for an app another process runs (see server-owner.ts).
 */
export { BETWEEN_VERSIONS_MS };

/** What became of a running draft after a change. */
export type Replaced =
  | { state: 'not-running' }
  | { state: 'replaced'; version: string }
  | { state: 'refused'; words: string }
  | { state: 'stopped'; words: string }
  /** The version was not started, since its checks took `ms` milliseconds, more than `max`, or were not timed: see `NotTimed`. */
  | { state: 'too-slow'; ms: number | NotTimed; max: number }
  /**
   * The app runs in another process on the same drafts folder, which starts
   * the version on disk by itself: `started` once it runs the files on disk,
   * `held` once it held them back, and neither when it had not looked at them
   * within a bounded wait, so that nothing is known either way.
   */
  | { state: 'elsewhere'; started?: true; held?: HeldBack };

/**
 * Why a version's checks were not timed: 'not-in-time' when the thread was
 * ended at its time limit or failed before it said; 'busy' when the threads
 * were busy with other work and the timing got none in time; 'changed' when
 * the files the thread was given changed while it loaded them.
 */
export type NotTimed = 'not-in-time' | 'busy' | 'changed';

/** Where a draft's app runs: in this process, in another process on the same drafts folder, or nowhere. */
export type RunsWhere = 'here' | 'elsewhere' | 'nowhere';

/** A draft's running app as the chat's page reaches it, here or in another process. The chat's address is never given to a model. */
export interface AppAt {
  here: boolean;
  browser: string;
  chat: string;
  mark: string;
  run: number;
  /** When the app was started, not in place, as its record says (an ISO time): with `run`, which start serves. */
  started: string;
  version: string;
  /** Whether it runs the draft as it is on disk now: false while a newer version is held back. */
  current: boolean;
}

type Opened = { ok: true; url: string; started: boolean; current: boolean; note?: string; stopped: string[]; elsewhere?: true };

/**
 * A start copy with the digests of the draft's own files around its copying:
 * `seen` as they were before it, and `ran` when they were the same after it,
 * so that the copy is known to hold exactly those files. Without `ran`, the
 * files changed while they were copied, nothing on disk counts as what runs,
 * and the files as they are now are started in place once they are followed.
 */
interface Prepared {
  copy: StartCopy;
  ran: FileDigests | undefined;
  seen: FileDigests | undefined;
}

export interface DraftRunsOptions {
  drafts: Drafts;
  /** Drafts that run at once, at most. Default 3. */
  maxRunning?: number;
  /** Further options for the host: its timeouts and limits, for a caller that needs others. */
  host?: Pick<RunOptions, 'timeouts' | 'limits' | 'writeBeforeResult'>;
  /** The longest the checks of a version may have taken for it to be started. Default `MAX_START_CHECK_MS`. */
  maxStartCheckMs?: number;
}

interface Run {
  running: RunningApp;
  /** The digest of the definition this run was started with: the one its start copy held, which was timed. */
  digest: string;
  /** The key of the definition and sample document this run was started with, as its time was kept. */
  key: string;
  /** When the app was last used through these tools, in milliseconds of `Date.now()`, the clock the host keeps `lastActed` by. */
  used: number;
  /** When the app was started, not in place, as an ISO time: kept by every start in place. */
  started: string;
  /** The record written for it in the draft's data folder; written again by the follower while it could not be written. */
  record?: RunRecord;
  /** Why the files of `seen` do not run, when they were held back. */
  held?: HeldBack;
  /** The draft's files that run, and the draft's files as last looked at, by their digests. */
  ran?: FileDigests;
  seen?: FileDigests;
  /** The files of `seen`, held back since their checks could not be timed in time: how many timings said so, and when the follower times them again. */
  again?: { seen: FileDigests; tries: number; at: number | undefined };
}

/** Why no app is started while the tools close, in words for a model. */
export const STOPPING_WORDS = 'These tools are closing, so no app is started.';

/** How a note begins that says an address serves an older version, whether its definition or its sample data changed since. */
const BEFORE_NOTE = 'This address serves the version that ran before, with the definition and sample data it started with:';

/** Whether a start failed since another process holds the draft's data. */
function inUse(e: unknown): boolean {
  return e instanceof HostError && e.code === 'host.data' && e.message.includes('in use by another process');
}

/** Why a version was not started because its checks are slow, or were not timed, in words for a model. */
export function slowWords(ms: number | NotTimed, max: number): string {
  if (ms === 'busy') return 'the tools were busy with other work, so its checks were not timed yet; open_app times them and starts it in a moment';
  if (ms === 'changed') return 'its files changed while its checks were timed; open_app times them again';
  if (ms === 'not-in-time') return 'it could not be checked in time; open_app checks it again and starts it when that is quick enough, or make the definition or its sample data smaller or simpler with change_app';
  return `checking it took ${ms} ms, and an app is started only when that takes at most ${max} ms; make the definition or its sample data smaller or simpler with change_app`;
}

/** What a start stopped to make room, in words for a model. */
export function stoppedWords(stopped: readonly string[], max: number): string {
  const names = stopped.map((n) => `"${n}"`).join(', ');
  return stopped.length === 1
    ? `${names} was stopped to make room, since at most ${max} apps run at once: its page no longer answers, and open_app starts it again.`
    : `${names} were stopped to make room, since at most ${max} apps run at once: their pages no longer answer, and open_app starts each again.`;
}

/** The host's words, cleaned, with every address of `running` taken out so that no token is repeated, and the files of a start copy named as the draft's own. */
function hostWords(error: unknown, running?: RunningApp, copy?: { from: StartCopy; definition: string; sample: string }): string {
  let text = error instanceof Error ? error.message : String(error);
  if (copy !== undefined) {
    const named: [string, string][] = [[copy.from.definition, copy.definition]];
    if (copy.from.sample !== false) named.push([copy.from.sample, copy.sample]);
    for (const [from, to] of named) text = text.split(from).join(to).split(basename(from)).join(basename(to));
  }
  for (const person of running?.people ?? []) {
    for (const url of Object.values(person.urls)) {
      const token = /^https?:\/\/[^/]+\/([^/]+)\//.exec(url)?.[1];
      if (token !== undefined && token !== '') text = text.split(token).join('<token>');
    }
  }
  return terminalText(text, 1500);
}

export class DraftRuns {
  private readonly drafts: Drafts;
  private readonly max: number;
  private readonly host: Pick<RunOptions, 'timeouts' | 'limits' | 'writeBeforeResult'>;
  private readonly maxCheck: number;
  private readonly runs = new Map<string, Run>();
  private readonly logs = new Map<string, string[]>();
  /** The last time given to a use: each later use gets a later one, even within one millisecond. */
  private lastUse = 0;
  private stopping = false;
  /** Starts happen one at a time, so the count of drafts that run is never passed. */
  private starts: Promise<void> = Promise.resolve();
  /** Starts in place of a running draft that are under way, which closing waits for. */
  private readonly pending = new Set<Promise<Replaced>>();
  /** For each draft whose start in place is past its timing and under way, a promise that settles once it ended and the record of what runs then is written. */
  private readonly between = new Map<string, { done: Promise<void>; end: () => void }>();
  /** The records of who runs each draft, shared with the other processes on the drafts folder. */
  readonly owners: OwnerRecords;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private readonly following = new Set<string>();

  constructor(options: DraftRunsOptions) {
    this.drafts = options.drafts;
    this.max = options.maxRunning ?? MAX_RUNNING;
    // The host takes a definition as large as the drafts hold, unless the caller sets its own limit.
    const host = options.host ?? {};
    this.host = { ...host, limits: { definitionBytes: options.drafts.sizes.definitionBytes, ...(host.limits ?? {}) } };
    this.maxCheck = options.maxStartCheckMs ?? MAX_START_CHECK_MS;
    this.owners = new OwnerRecords(options.drafts);
  }

  /** Drafts that run at once, at most. */
  get maxRunning(): number {
    return this.max;
  }

  isRunning(name: string): boolean {
    return this.runs.has(name);
  }

  /** Where the draft's app runs: here, in another process whose record proves itself, or nowhere. */
  async where(name: string): Promise<RunsWhere> {
    if (this.runs.has(name)) return 'here';
    if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return 'nowhere';
    return (await this.owners.live(name)) !== undefined ? 'elsewhere' : 'nowhere';
  }

  /**
   * Whether the draft runs here as its files are on disk now: the definition
   * and the sample document that run are, byte for byte, the files there now
   * (so their key is the files' key too). Read from a `stat` of each file,
   * and the files themselves only when a `stat` changed; it never waits for
   * work on the draft.
   */
  async current(name: string): Promise<boolean> {
    const run = this.runs.get(name);
    return run !== undefined && sameDigests(await this.owners.digests(name), run.ran);
  }

  /**
   * Counts a use of the draft's app that runs here: the person acted in it
   * through the chat's page (pressed, typed, answered, uploaded). A start
   * that needs room closes the app used least recently, where an app is
   * used when it was started or opened by a tool, or acted in so, or when
   * the person last acted in any page of it, the one in their browser
   * included, as the host says (`lastActed`). A poll is no use.
   */
  noteUse(name: string): void {
    const run = this.runs.get(name);
    if (run !== undefined) run.used = this.useNow();
  }

  /** The time of a use now, by `Date.now()`, and always later than the use before. */
  private useNow(): number {
    this.lastUse = Math.max(Date.now(), this.lastUse + 1);
    return this.lastUse;
  }

  /** When a run was last used: through these tools, or by the person in any page of the app, whichever is later. */
  private static lastUsed(run: Run): number {
    const acted = run.running.lastActed;
    return Math.max(run.used, typeof acted === 'number' && Number.isFinite(acted) ? acted : 0);
  }

  /** The names of the drafts that run. */
  running(): string[] {
    return [...this.runs.keys()];
  }

  /** The last log lines of a draft, cleaned; never shown to a model, since they are the host's own. */
  logOf(name: string): readonly string[] {
    return this.logs.get(name) ?? [];
  }

  /** The host's options for starting a draft's start copy. */
  private options(name: string, copy: StartCopy): RunOptions {
    const files = this.drafts.files(name);
    let lines = this.logs.get(name);
    if (lines === undefined) {
      lines = [];
      this.logs.set(name, lines);
    }
    const kept = lines;
    return {
      definition: copy.definition,
      sample: copy.sample,
      data: files.data,
      // The owner's browser keeps the host's own device name and address; the chat's page is a second device of theirs.
      people: [{ id: DEFAULT_PERSON.id, name: DEFAULT_PERSON.name, devices: [BROWSER_DEVICE, CHAT_DEVICE] }],
      confined: true,
      within: this.drafts.folder,
      // The drafts it includes, as they were read for this start: what was looked at and timed with it.
      ...(copy.included.length === 0 ? {} : { included: copy.included }),
      // The most apps it may include, drafts and copies its file carries: the server's setting.
      maxIncluded: this.drafts.maxIncluded,
      // The pictures of the draft and of its parts, for assets that come without data: the parts' always do.
      assetSource: copy.pictures,
      logUrl: false,
      log: (line: string) => {
        kept.push(terminalText(line, 500));
        if (kept.length > MAX_LOG_LINES) kept.splice(0, kept.length - MAX_LOG_LINES);
      },
      ...this.host,
    };
  }

  /** Why a start copy is not started: its checks took longer than a start allows, or were not timed. Undefined when it may start. */
  private tooSlow(timed: number | NotTimed | 'closed'): number | NotTimed | 'closed' | undefined {
    // A version never timed is not started: the host would check it on this thread for as long as it takes.
    return typeof timed === 'number' && timed <= this.maxCheck ? undefined : timed;
  }

  /** The host's words for a start copy that did not start. */
  private copyWords(name: string, copy: StartCopy): { from: StartCopy; definition: string; sample: string } {
    const files = this.drafts.files(name);
    return { from: copy, definition: files.definition, sample: files.sample };
  }

  /** Runs `fn` when no other start runs. */
  private async oneStart<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.starts;
    let release!: () => void;
    this.starts = new Promise<void>((r) => (release = r));
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Checks the draft and times its checks as a start does, without starting
   * it: afterwards the time kept for its files says whether a start would go
   * ahead. The files are copied as a start copies them, the copy is looked at
   * unless a look already opened the definition, timed in a thread unless a
   * time is kept for exactly those files, and removed. `timed` is what the
   * timing gave: a time, or why there is none. Run it inside the draft's
   * `exclusive`.
   */
  async timeForStart(name: string): Promise<{ ok: true; digest: string; key: string; timed: number | NotTimed | 'closed' } | DraftRefusal> {
    const checked = await this.drafts.check(name);
    if (!checked.ok) return checked;
    const prepared = await this.drafts.copyForStart(name);
    if (!prepared.ok) return prepared;
    const copy = prepared.copy;
    try {
      const timed = await this.drafts.timeStart(name, copy, true);
      return { ok: true, digest: copy.digest, key: copy.key, timed };
    } finally {
      await copy.dispose();
    }
  }

  /**
   * Starts the draft when it does not run, and gives the owner's address.
   * What starts is a private copy of the draft's definition and sample
   * document as they are when the call reads them: that copy is looked at
   * unless a look already opened the definition, timed in a thread unless a
   * time is kept for exactly those files, and started. So whatever happens to
   * the draft's files meanwhile, the host loads only what was looked at and
   * timed. Run it inside the draft's `exclusive`.
   *
   * `current` says whether the address serves the definition as it is now:
   * false when the version that ran before keeps running because the new
   * one was not started. A refusal with `measured` is of a version whose
   * checks were measured as too slow for a start, which opening again
   * refuses the same way.
   */
  async open(name: string): Promise<Opened | (DraftRefusal & { measured?: true })> {
    if (this.stopping) return { ok: false, code: 'stopping', message: STOPPING_WORDS };
    // Another process that runs the draft is answered for: nothing is started here.
    const other = this.runs.has(name) ? undefined : await this.foundElsewhere(name);
    if (other !== undefined) return other;
    const checked = await this.drafts.check(name);
    if (!checked.ok) return checked;
    const made = await this.prepare(name);
    if (!made.ok) return made.refusal;
    const prepared = made.prepared;
    const copy = prepared.copy;
    try {
      const run = this.runs.get(name);
      if (run !== undefined && run.running.serving !== false) {
        run.used = this.useNow();
        // What runs is named by its key: the definition and the sample document it was started with.
        if (run.key === copy.key) return { ok: true, url: run.running.url, started: false, current: true, stopped: [] };
        const replaced = await this.tracked(this.replaceRecorded(name, prepared, true));
        const now = this.runs.get(name);
        if (replaced.state === 'replaced' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: true, note: 'The app was started again as its files are now; the open page follows by itself.', stopped: [] };
        if (replaced.state === 'refused' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `${BEFORE_NOTE} the host did not start the app as its files are now, in its words: ${replaced.words}`, stopped: [] };
        if (replaced.state === 'too-slow' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `${BEFORE_NOTE} the app as its files are now was not started, since ${slowWords(replaced.ms, replaced.max)}.`, stopped: [] };
      }
      // A version whose checks were never timed in this process, or could not be timed in time, is timed here, in a thread: only then may it start.
      const ms = this.tooSlow(await this.drafts.timeStart(name, copy, true));
      if (ms === 'closed') return { ok: false, code: 'stopping', message: STOPPING_WORDS };
      if (ms !== undefined) return { ok: false, code: typeof ms === 'number' ? 'too-slow' : 'not-timed', message: `The app "${name}" was not started, since ${slowWords(ms, this.maxCheck)}.`, ...(typeof ms === 'number' ? { measured: true as const } : {}) };
      const gone = this.runs.get(name);
      this.runs.delete(name);
      if (gone !== undefined) await this.forget(name, gone);
      const first = await this.startHere(name, prepared);
      if (!('inUse' in first)) return first;
      // Another process started it at the same moment and holds its data: its record is waited for, and the start is tried once more without one.
      const winner = await this.foundElsewhere(name, true);
      if (winner !== undefined) return { ...winner, stopped: first.inUse };
      const again = await this.startHere(name, prepared);
      if (!('inUse' in again)) return { ...again, ...(again.ok ? { stopped: [...first.inUse, ...again.stopped] } : {}) };
      const also = [...first.inUse, ...again.inUse];
      return { ok: false, code: 'in-use', message: `The app "${name}" could not be started: its data is in use by another copy of these tools on the same folder, which did not say where it runs. Try open_app again in a moment.${also.length === 0 ? '' : ` ${stoppedWords(also, this.max)}`}` };
    } finally {
      await copy.dispose();
    }
  }

  /**
   * Makes a start copy of the draft, with the digests of the draft's own
   * files as they were before the copying and, when they were the same after
   * it, as what the copy holds. A refusal comes with the digests before it,
   * so that files that cannot be started are not tried again until they
   * change.
   */
  private async prepare(name: string): Promise<{ ok: true; prepared: Prepared } | { ok: false; refusal: DraftRefusal; seen: FileDigests | undefined }> {
    const before = await this.owners.digests(name);
    const made = await this.drafts.copyForStart(name);
    if (!made.ok) return { ok: false, refusal: made, seen: before };
    const after = await this.owners.digests(name);
    return { ok: true, prepared: { copy: made.copy, ran: sameDigests(before, after) ? before : undefined, seen: before ?? after } };
  }

  /** The answer for a draft another process runs, from its record when it proves itself; `wait` waits for one a bounded time. */
  private async foundElsewhere(name: string, wait = false): Promise<Opened | undefined> {
    if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return undefined;
    const live = wait ? await this.owners.waitForLive(name) : await this.owners.live(name);
    if (live === undefined) return undefined;
    const r = (await this.owners.caughtUp(name)) ?? live;
    const disk = await this.owners.digests(name);
    const current = sameDigests(disk, r.runs);
    if (current) return { ok: true, url: r.browser, started: false, current, stopped: [], elsewhere: true };
    // The reason the process that runs it gives, in the words a model is given there, when it held back the files as they are now.
    const held = sameDigests(disk, r.seen) ? r.held : undefined;
    const note =
      held === undefined
        ? `${BEFORE_NOTE} the app as its files are now has not been started yet.`
        : held.state === 'refused'
          ? `${BEFORE_NOTE} the host did not start the app as its files are now, in its words: ${held.words}`
          : `${BEFORE_NOTE} the app as its files are now was not started, since ${held.words}.`;
    return { ok: true, url: r.browser, started: false, current, stopped: [], elsewhere: true, note };
  }

  /** Starts a start copy of the draft here, making room first; `inUse`, with the drafts stopped to make room, when another process holds its data. */
  private startHere(name: string, prepared: Prepared): Promise<Opened | DraftRefusal | { inUse: string[] }> {
    const copy = prepared.copy;
    return this.oneStart(async (): Promise<Opened | DraftRefusal | { inUse: string[] }> => {
      if (this.stopping) return { ok: false, code: 'stopping', message: STOPPING_WORDS };
      const stopped: string[] = [];
      while (this.runs.size >= this.max) {
        let oldest: [string, Run] | undefined;
        for (const entry of this.runs) if (oldest === undefined || DraftRuns.lastUsed(entry[1]) < DraftRuns.lastUsed(oldest[1])) oldest = entry;
        if (oldest === undefined) break;
        // Taken out of the list first, so that a change of it meanwhile finds it not running.
        this.runs.delete(oldest[0]);
        await this.forget(oldest[0], oldest[1]);
        await oldest[1].running.close().catch(() => {});
        stopped.push(oldest[0]);
      }
      let running: RunningApp;
      try {
        running = await runApp(this.options(name, copy));
      } catch (e) {
        if (inUse(e)) return { inUse: stopped };
        const also = stopped.length === 0 ? '' : ` ${stoppedWords(stopped, this.max)}`;
        return { ok: false, code: 'not-started', message: `The app "${name}" could not be started. The host's words: ${hostWords(e, undefined, this.copyWords(name, copy))}${also}` };
      }
      const run: Run = { running, digest: copy.digest, key: copy.key, used: this.useNow(), started: new Date().toISOString() };
      this.runs.set(name, run);
      await this.recorded(name, run, prepared);
      this.startFollowing();
      return { ok: true, url: running.url, started: true, current: true, stopped };
    });
  }

  /**
   * Keeps what a run was started from, by the digests of the draft's files,
   * and writes its record for the other processes on the drafts folder. When
   * the digests could not be read or the record could not be written, the
   * follower does it at its next look.
   */
  private async recorded(name: string, run: Run, prepared: Prepared): Promise<void> {
    const seen = prepared.seen;
    if (seen === undefined) return;
    if (prepared.ran !== undefined) run.ran = prepared.ran;
    run.seen = seen;
    await this.writeRecord(name, run);
  }

  /** Writes the record of a run that runs here, with its proof read from its own chat address; nothing when that address did not answer, or the files were never read. */
  private async writeRecord(name: string, run: Run): Promise<void> {
    if (run.seen === undefined) return;
    const made = await this.owners.recordFor(name, run.running, run.started, run.ran ?? run.seen, run.seen);
    // A run closed meanwhile gets no record.
    if (made === undefined || this.stopping || this.runs.get(name) !== run) return;
    const record: RunRecord = run.held === undefined ? made : { ...made, held: run.held };
    if (await this.owners.write(name, record)) run.record = record;
  }

  /**
   * A version that was not started in place of the one that runs: the files
   * as they were looked at are kept, so that they are not tried again until
   * they change, and the record says why they do not run (`held`), in the
   * words a model is given here. Without `held`, the files looked at are the
   * ones that run, and the record says nothing is held back.
   */
  private async heldBack(name: string, run: Run, seen: FileDigests | undefined, held?: HeldBack): Promise<void> {
    if (seen === undefined) return;
    run.seen = seen;
    if (held === undefined) delete run.held;
    else run.held = held;
    if (run.record !== undefined) {
      const { held: _was, ...rest } = run.record;
      run.record = { ...rest, seen, ...(held === undefined ? {} : { held }) };
      await this.owners.write(name, run.record);
    }
  }

  /** Why a version was held back, as a record keeps it, from what its start in place gave; undefined for one that was not judged. */
  private heldOf(replaced: Replaced): HeldBack | undefined {
    if (replaced.state === 'refused') return { state: 'refused', words: heldWords(replaced.words, this.drafts.folder) };
    if (replaced.state !== 'too-slow' || replaced.ms === 'busy' || replaced.ms === 'changed') return undefined;
    return { state: replaced.ms === 'not-in-time' ? 'not-in-time' : 'too-slow', words: heldWords(slowWords(replaced.ms, replaced.max), this.drafts.folder) };
  }

  /** The digest and key of the definition and sample document the running version of a draft was started with; undefined when it does not run. */
  startedWith(name: string): { digest: string; key: string; version: string } | undefined {
    const run = this.runs.get(name);
    return run === undefined ? undefined : { digest: run.digest, key: run.key, version: terminalText(run.running.version ?? '', 40) };
  }

  /**
   * Starts the draft as it is now in place of its running version, when it
   * runs: the same listener and the same addresses, and the open page loads
   * the new version by itself. `elsewhere` when another process runs the
   * draft, which starts the version on disk by itself. Run it inside the
   * draft's `exclusive`, right after a change a look opened.
   */
  replace(name: string): Promise<Replaced> {
    return this.tracked(this.replaceRecorded(name, undefined, false));
  }

  /** Keeps a start in place among those that closing waits for. */
  private tracked(pending: Promise<Replaced>): Promise<Replaced> {
    this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending)).catch(() => {});
    return pending;
  }

  /**
   * What became of the files on disk in another process that runs the
   * draft, after a bounded wait for it to have looked at them: started, held
   * back (with the reason its record gives), or not known. Not running when
   * no process runs it.
   */
  private async replacedElsewhere(name: string): Promise<Replaced> {
    if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return { state: 'not-running' };
    const r = await this.owners.caughtUp(name);
    if (r === undefined) return { state: 'not-running' };
    const disk = await this.owners.digests(name);
    if (sameDigests(disk, r.runs)) return { state: 'elsewhere', started: true };
    if (sameDigests(disk, r.seen) && r.held !== undefined) return { state: 'elsewhere', held: r.held };
    return { state: 'elsewhere' };
  }

  /** After a version was held back: one that could not be timed in time is timed again by the follower, a bounded number of times; any other is left until its files change. */
  private timeAgainLater(run: Run, held: HeldBack, seen: FileDigests | undefined): void {
    if (held.state !== 'not-in-time' || seen === undefined) {
      run.again = undefined;
      return;
    }
    const tries = run.again !== undefined && sameDigests(run.again.seen, seen) ? run.again.tries + 1 : 1;
    const wait = NOT_IN_TIME_AGAIN_MS[tries - 1];
    run.again = { seen, tries, at: wait === undefined ? undefined : Date.now() + wait };
  }

  /** Starts the start copy given, or one made now, in place of the running version, and keeps the draft's record true. */
  private async replaceRecorded(name: string, given: Prepared | undefined, again: boolean): Promise<Replaced> {
    const before = this.runs.get(name);
    if (before === undefined) return this.stopping ? { state: 'not-running' } : this.replacedElsewhere(name);
    if (this.stopping) return { state: 'not-running' };
    let prepared = given;
    if (prepared === undefined) {
      const made = await this.prepare(name);
      if (!made.ok) {
        const refused: Replaced = { state: 'refused', words: made.refusal.message };
        await this.heldBack(name, before, made.seen, this.heldOf(refused));
        before.again = undefined;
        return refused;
      }
      prepared = made.prepared;
    }
    try {
      if (prepared.copy.key === before.key && prepared.ran !== undefined) {
        // The files hold what runs (written again, in another layout, or not known until now): nothing is started, and the record says so.
        before.ran = prepared.ran;
        await this.heldBack(name, before, prepared.seen);
        before.again = undefined;
        if (before.record === undefined) await this.writeRecord(name, before);
        return { state: 'replaced', version: terminalText(before.running.version ?? '', 40) };
      }
      try {
        const replaced = await this.replaceNow(name, prepared.copy, again);
        const now = this.runs.get(name);
        const held = this.heldOf(replaced);
        if (replaced.state === 'replaced' && now !== undefined && now !== before) await this.recorded(name, now, prepared);
        // Held back: the version before keeps running. A version that got no thread, or whose files changed while they were timed, was not judged, and is tried again at the next look.
        else if (now === before && held !== undefined) {
          await this.heldBack(name, before, prepared.seen, held);
          this.timeAgainLater(before, held, prepared.seen);
        } else if (now === undefined) await this.forget(name, before);
        return replaced;
      } finally {
        // The start in place has ended and what runs now has its record, or never will by this start: `locate` waits no longer.
        this.between.get(name)?.end();
        this.between.delete(name);
      }
    } finally {
      if (given === undefined) await prepared.copy.dispose();
    }
  }

  /** Starts `copy` in place of the running version; a copy whose timing could not finish in time is timed again when `again`. */
  private async replaceNow(name: string, copy: StartCopy, again: boolean): Promise<Replaced> {
    const run = this.runs.get(name);
    if (run === undefined || this.stopping) return { state: 'not-running' };
    const ms = this.tooSlow(await this.drafts.timeStart(name, copy, again));
    if (ms === 'closed') return { state: 'not-running' };
    if (ms !== undefined) return { state: 'too-slow', ms, max: this.maxCheck };
    // From here until what runs has its record, `locate` may find the app between two versions, and waits for this.
    let end!: () => void;
    this.between.set(name, { done: new Promise<void>((r) => (end = r)), end });
    let next: RunningApp;
    try {
      next = await runApp({ ...this.options(name, copy), replaces: run.running });
    } catch (e) {
      if (run.running.serving === true) return { state: 'refused', words: hostWords(e, run.running, this.copyWords(name, copy)) };
      if (this.runs.get(name) === run) this.runs.delete(name);
      return { state: 'stopped', words: hostWords(e, run.running, this.copyWords(name, copy)) };
    }
    if (this.stopping) {
      await next.close().catch(() => {});
      this.runs.delete(name);
      return { state: 'not-running' };
    }
    // The draft was closed meanwhile, to make room or for good: what was started in its place is closed too, and does not come back.
    if (this.runs.get(name) !== run) {
      await next.close().catch(() => {});
      return { state: 'not-running' };
    }
    this.runs.set(name, { running: next, digest: copy.digest, key: copy.key, used: this.useNow(), started: run.started });
    return { state: 'replaced', version: terminalText(next.version ?? '', 40) };
  }

  /**
   * Notices a change of the draft's files on disk that is not what runs
   * here, written by this process or another, and starts it in place as
   * `replace` does. A `stat` of each file while nothing changed; a read and
   * a digest only when a `stat` changed.
   */
  async follow(name: string): Promise<void> {
    const run = this.runs.get(name);
    if (run === undefined || this.stopping) return;
    if (run.seen !== undefined && run.record !== undefined && sameDigests(await this.owners.digests(name), run.seen) && !this.dueAgain(run)) return;
    await this.drafts.exclusive(name, async () => {
      const now = this.runs.get(name);
      if (now === undefined || this.stopping) return;
      const disk = await this.owners.digests(name);
      if (disk === undefined || now.seen === undefined) {
        // Files that could not be read are looked at again at the next look. Files never read since the start are started in place once they can be, which needs no start when they hold what runs.
        if (disk !== undefined) await this.replace(name);
        else if (now.record === undefined) await this.writeRecord(name, now);
        return;
      }
      if (sameDigests(disk, now.seen)) {
        // A version held back since its checks could not be timed in time is timed again when that is due.
        if (this.dueAgain(now)) await this.tracked(this.replaceRecorded(name, undefined, true));
        else if (now.record === undefined) await this.writeRecord(name, now);
        return;
      }
      if (sameDigests(disk, now.ran)) {
        // Written again as it was: nothing to start, and nothing is held back.
        await this.heldBack(name, now, disk);
        now.again = undefined;
        if (now.record === undefined) await this.writeRecord(name, now);
        return;
      }
      await this.replace(name);
      // No time of its own to wait for a thread: a timing that finds none is tried again at the next look, and a caller waiting for the draft never waits for the follower's wait.
    }, 0);
  }

  /** Whether the follower times again the files a run held back as not timed in time. */
  private dueAgain(run: Run): boolean {
    return run.again !== undefined && run.again.at !== undefined && Date.now() >= run.again.at && sameDigests(run.again.seen, run.seen);
  }

  /**
   * The draft's app as the chat's page reaches it: here, after a change on
   * disk was followed, or in another process once it has looked at the files
   * on disk. With `poll`, nothing is waited for: the answer is what is known
   * now. `current` compares what runs with the files on disk now, so it is
   * false while a newer version waits to be started or was held back.
   *
   * An app that runs here and is between two versions at this moment, since
   * a start in place has closed the one before and the next does not serve
   * yet or has no record yet, is not "nothing runs": that is waited for, a
   * poll too, for at most `BETWEEN_VERSIONS_MS`, and the answer is what runs
   * then. A poll never waits while the next version is timed or checked,
   * since the one before serves meanwhile.
   */
  async locate(name: string, options: { poll?: boolean } = {}): Promise<AppAt | undefined> {
    const poll = options.poll === true;
    if (this.runs.has(name)) {
      // A poll never waits for a change on disk to be started; the follower starts it by itself.
      if (!poll) await this.follow(name);
      await this.betweenVersions(name);
      const run = this.runs.get(name);
      const r = run?.record;
      if (run === undefined || r === undefined || run.running.serving === false) return undefined;
      return { here: true, browser: r.browser, chat: r.chat, mark: r.mark, run: r.run, started: r.started, version: r.version, current: sameDigests(run.ran, await this.owners.digests(name)) };
    }
    if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return undefined;
    // A poll is answered with what the record says now; any other call first waits a bounded time for the other process to look at the files.
    const r = poll ? await this.owners.live(name) : await this.owners.caughtUp(name);
    if (r === undefined) return undefined;
    return { here: false, browser: r.browser, chat: r.chat, mark: r.mark, run: r.run, started: r.started, version: r.version, current: sameDigests(r.runs, await this.owners.digests(name)) };
  }

  /** Waits, for at most `BETWEEN_VERSIONS_MS`, while the draft's app here is between two versions: a start in place is under way and what runs does not serve or has no record. */
  private async betweenVersions(name: string): Promise<void> {
    const pending = this.between.get(name)?.done;
    const run = this.runs.get(name);
    if (pending === undefined || run === undefined || (run.record !== undefined && run.running.serving !== false)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([pending, new Promise<void>((r) => (timer = setTimeout(r, BETWEEN_VERSIONS_MS)))]);
    clearTimeout(timer);
  }

  /** Looks at the drafts that run here for a change on disk, about once a second, while any runs. */
  private startFollowing(): void {
    if (this.ticker !== undefined) return;
    // Made as a caller that holds no draft: a start runs inside its draft's `exclusive`, and a timer made there would follow that draft without waiting for a change of it to finish.
    this.ticker = this.drafts.detached(() => setInterval(() => this.followAll(), FOLLOW_MS));
    this.ticker.unref();
  }

  /** One look at every draft that runs here; a draft still being followed is left to that. */
  private followAll(): void {
    if (this.runs.size === 0) {
      clearInterval(this.ticker);
      this.ticker = undefined;
      return;
    }
    for (const name of this.runs.keys()) {
      if (this.following.has(name)) continue;
      this.following.add(name);
      void this.follow(name)
        .catch(() => {})
        .finally(() => this.following.delete(name));
    }
  }

  /** Removes the record of a run that ends for good, while it still holds the draft's data, so that no other start is answered with it. */
  private async forget(name: string, run: Run): Promise<void> {
    if (run.record !== undefined) await this.owners.remove(name, run.record.chat);
  }

  /** Closes every draft that runs; nothing is started after. */
  async closeAll(): Promise<void> {
    this.stopping = true;
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
    // A thread still timing, working out or taking back a change is ended now, not at its time limit.
    this.drafts.endThreads();
    await this.starts.catch(() => {});
    const named = [...this.runs.entries()];
    const all0 = named.map(([, r]) => r);
    this.runs.clear();
    await Promise.all(named.map(([n, r]) => this.forget(n, r)));
    // A start in place of a running draft ends once its old version is closed below, or closes what it started.
    await Promise.all(all0.map((r) => r.running.close().catch(() => {})));
    await Promise.all([...this.pending].map((p) => p.catch(() => undefined)));
    const later = [...this.runs.entries()];
    const all = later.map(([, r]) => r);
    this.runs.clear();
    await Promise.all(later.map(([n, r]) => this.forget(n, r)));
    await Promise.all(all.map((r) => r.running.close().catch(() => {})));
  }
}
