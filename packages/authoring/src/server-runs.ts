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
import { BROWSER_DEVICE, CHAT_DEVICE, OwnerRecords, sameDigests } from './server-owner.ts';
import type { FileDigests, RunRecord } from './server-owner.ts';

/** Drafts that run at once, at most, by default. */
export const MAX_RUNNING = 3;
/**
 * The longest the checks of a version, with its sample document, may have
 * taken in a thread, in milliseconds, for the server to start it: the host
 * checks it again on the server's own thread as it starts it.
 */
export const MAX_START_CHECK_MS = 2000;
/** Log lines kept in memory for each draft. */
export const MAX_LOG_LINES = 200;
/** How often the drafts that run here are looked at for a change written by another process, in milliseconds. */
export const FOLLOW_MS = 1000;

/** What became of a running draft after a change. */
export type Replaced =
  | { state: 'not-running' }
  | { state: 'replaced'; version: string }
  | { state: 'refused'; words: string }
  | { state: 'stopped'; words: string }
  /** The version was not started, since its checks took `ms` milliseconds, more than `max`, or were not timed: see `NotTimed`. */
  | { state: 'too-slow'; ms: number | NotTimed; max: number }
  /** The app runs in another process on the same drafts folder, which starts the version on disk by itself. */
  | { state: 'elsewhere' };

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
  used: number;
  /** The record written for it in the draft's data folder. */
  record?: RunRecord;
  /** The draft's files that run, and the draft's files as last looked at, by their digests. */
  ran?: FileDigests;
  seen?: FileDigests;
}

/** Whether a start failed since another process holds the draft's data. */
function inUse(e: unknown): boolean {
  return e instanceof HostError && e.code === 'host.data' && e.message.includes('in use by another process');
}

/** Why a version was not started because its checks are slow, or were not timed, in words for a model. */
export function slowWords(ms: number | NotTimed, max: number): string {
  if (ms === 'busy') return 'the tools were busy with other work, so its checks were not timed yet; open_app times them and starts it in a moment';
  if (ms === 'changed') return 'its files changed while its checks were timed; open_app times them again';
  const took = ms === 'not-in-time' ? 'it could not be checked in time' : `checking it took ${ms} ms`;
  const next = ms === 'not-in-time' ? 'open_app checks it again and starts it when that is quick enough, or make the definition smaller or simpler with change_app' : 'make the definition smaller or simpler with change_app';
  return `${took} in a thread of its own, and the host checks it again on this server's own thread as it starts it, which the server does only when that takes at most ${max} ms; ${next}`;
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
  private uses = 0;
  private stopping = false;
  /** Starts happen one at a time, so the count of drafts that run is never passed. */
  private starts: Promise<void> = Promise.resolve();
  /** Starts in place of a running draft that are under way, which closing waits for. */
  private readonly pending = new Set<Promise<Replaced>>();
  /** The records of who runs each draft, shared with the other processes on the drafts folder. */
  readonly owners: OwnerRecords;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private readonly following = new Set<string>();

  constructor(options: DraftRunsOptions) {
    this.drafts = options.drafts;
    this.max = options.maxRunning ?? MAX_RUNNING;
    this.host = options.host ?? {};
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

  /** The digest of the definition the running version of the draft was started with, or undefined when it does not run. */
  startedDigest(name: string): string | undefined {
    return this.runs.get(name)?.digest;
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
   * time is kept for exactly those files, and removed. Run it inside the
   * draft's `exclusive`.
   */
  async timeForStart(name: string): Promise<{ ok: true; digest: string; key: string } | DraftRefusal> {
    const checked = await this.drafts.check(name);
    if (!checked.ok) return checked;
    const prepared = await this.drafts.copyForStart(name);
    if (!prepared.ok) return prepared;
    const copy = prepared.copy;
    try {
      await this.drafts.timeStart(name, copy, true);
      return { ok: true, digest: copy.digest, key: copy.key };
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
    if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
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
        run.used = ++this.uses;
        if (run.digest === copy.digest) return { ok: true, url: run.running.url, started: false, current: true, stopped: [] };
        const replaced = await this.tracked(this.replaceRecorded(name, prepared, true));
        const now = this.runs.get(name);
        if (replaced.state === 'replaced' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: true, note: 'The app was started again with the definition as it is now; the open page follows by itself.', stopped: [] };
        if (replaced.state === 'refused' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `This address serves the version that ran before: the host did not start the definition as it is now, in its words: ${replaced.words}`, stopped: [] };
        if (replaced.state === 'too-slow' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `This address serves the version that ran before: the definition as it is now was not started, since ${slowWords(replaced.ms, replaced.max)}.`, stopped: [] };
      }
      // A version whose checks were never timed in this process, or could not be timed in time, is timed here, in a thread: only then may it start.
      const ms = this.tooSlow(await this.drafts.timeStart(name, copy, true));
      if (ms === 'closed') return { ok: false, message: 'The server is stopping, so no app is started.' };
      if (ms !== undefined) return { ok: false, message: `The app "${name}" was not started, since ${slowWords(ms, this.maxCheck)}.`, ...(typeof ms === 'number' ? { measured: true as const } : {}) };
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
      return { ok: false, message: `The app "${name}" could not be started: its data is in use by another copy of these tools on the same folder, which did not say where it runs. Try open_app again in a moment.${also.length === 0 ? '' : ` ${stoppedWords(also, this.max)}`}` };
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
    const current = sameDigests(await this.owners.digests(name), r.runs);
    return { ok: true, url: r.browser, started: false, current, stopped: [], elsewhere: true, ...(current ? {} : { note: 'This address serves the version that ran before: the app runs in another copy of these tools, which has not started the definition as it is now.' }) };
  }

  /** Starts a start copy of the draft here, making room first; `inUse`, with the drafts stopped to make room, when another process holds its data. */
  private startHere(name: string, prepared: Prepared): Promise<Opened | DraftRefusal | { inUse: string[] }> {
    const copy = prepared.copy;
    return this.oneStart(async (): Promise<Opened | DraftRefusal | { inUse: string[] }> => {
      if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
      const stopped: string[] = [];
      while (this.runs.size >= this.max) {
        let oldest: [string, Run] | undefined;
        for (const entry of this.runs) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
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
        return { ok: false, message: `The app "${name}" could not be started. The host's words: ${hostWords(e, undefined, this.copyWords(name, copy))}${also}` };
      }
      const run: Run = { running, digest: copy.digest, key: copy.key, used: ++this.uses };
      await this.recorded(name, run, prepared, new Date().toISOString());
      this.runs.set(name, run);
      this.startFollowing();
      return { ok: true, url: running.url, started: true, current: true, stopped };
    });
  }

  /** Keeps what a run was started from, by the digests of the draft's files, and writes its record for the other processes on the drafts folder. */
  private async recorded(name: string, run: Run, prepared: Prepared, started: string): Promise<void> {
    const seen = prepared.seen;
    if (seen === undefined) return;
    if (prepared.ran !== undefined) run.ran = prepared.ran;
    run.seen = seen;
    const record = await this.owners.recordFor(run.running, started, prepared.ran ?? seen, seen);
    if (record === undefined) return;
    run.record = record;
    await this.owners.write(name, record);
  }

  /** A version that was not started in place of the one that runs: the files as they were looked at are kept, so that they are not tried again until they change. */
  private async heldBack(name: string, run: Run, seen: FileDigests | undefined): Promise<void> {
    if (seen === undefined) return;
    run.seen = seen;
    if (run.record !== undefined) {
      run.record = { ...run.record, seen };
      await this.owners.write(name, run.record);
    }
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

  /** Starts the start copy given, or one made now, in place of the running version, and keeps the draft's record true. */
  private async replaceRecorded(name: string, given: Prepared | undefined, again: boolean): Promise<Replaced> {
    const before = this.runs.get(name);
    if (before === undefined) return !this.stopping && (await this.where(name)) === 'elsewhere' ? { state: 'elsewhere' } : { state: 'not-running' };
    if (this.stopping) return { state: 'not-running' };
    let prepared = given;
    if (prepared === undefined) {
      const made = await this.prepare(name);
      if (!made.ok) {
        await this.heldBack(name, before, made.seen);
        return { state: 'refused', words: made.refusal.message };
      }
      prepared = made.prepared;
    }
    try {
      const replaced = await this.replaceNow(name, prepared.copy, again);
      const now = this.runs.get(name);
      if (replaced.state === 'replaced' && now !== undefined && now !== before) await this.recorded(name, now, prepared, before.record?.started ?? new Date().toISOString());
      // Held back: the version before keeps running. A version that got no thread, or whose files changed while they were timed, was not judged, and is tried again.
      else if (now === before && (replaced.state === 'refused' || (replaced.state === 'too-slow' && replaced.ms !== 'busy' && replaced.ms !== 'changed'))) await this.heldBack(name, before, prepared.seen);
      else if (now === undefined) await this.forget(name, before);
      return replaced;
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
    this.runs.set(name, { running: next, digest: copy.digest, key: copy.key, used: ++this.uses });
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
    if (run === undefined || this.stopping || run.seen === undefined) return;
    if (sameDigests(await this.owners.digests(name), run.seen)) return;
    await this.drafts.exclusive(name, async () => {
      const now = this.runs.get(name);
      if (now === undefined || this.stopping || now.seen === undefined) return;
      const disk = await this.owners.digests(name);
      if (disk === undefined || sameDigests(disk, now.seen)) return;
      if (sameDigests(disk, now.ran)) {
        // Written again as it was: nothing to start.
        await this.heldBack(name, now, disk);
        return;
      }
      await this.replace(name);
    });
  }

  /** The draft's app as the chat's page reaches it: here, after a change on disk was followed, or in another process once it has looked at the files on disk. */
  async locate(name: string): Promise<AppAt | undefined> {
    if (this.runs.has(name)) {
      await this.follow(name);
      const run = this.runs.get(name);
      const r = run?.record;
      if (run === undefined || r === undefined || run.running.serving === false) return undefined;
      return { here: true, browser: r.browser, chat: r.chat, mark: r.mark, run: r.run, version: r.version, current: sameDigests(run.ran, run.seen) };
    }
    if (draftNameProblem(name) !== undefined || !(await this.drafts.check(name)).ok) return undefined;
    const r = await this.owners.caughtUp(name);
    if (r === undefined) return undefined;
    return { here: false, browser: r.browser, chat: r.chat, mark: r.mark, run: r.run, version: r.version, current: sameDigests(r.runs, r.seen) };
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
