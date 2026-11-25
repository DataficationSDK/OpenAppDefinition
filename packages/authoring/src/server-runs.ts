/**
 * The drafts that run: each on the reference host, as its default owner,
 * with the drafts folder as the one folder the host may read. At most a few
 * run at once; a changed draft that runs is started in place of the running
 * version, so the page that is open becomes the new version at the same
 * address. Addresses live as long as this process.
 */
import { runApp, terminalText } from '@openappdefinition/host';
import type { RunOptions, RunningApp } from '@openappdefinition/host';
import type { DraftRefusal, Drafts } from './drafts.ts';

/** Drafts that run at once, at most, by default. */
export const MAX_RUNNING = 3;
/**
 * The longest the checks of a version may have taken, in milliseconds, in
 * the thread where a change to it was worked out, for the server to start
 * it: the host checks it again on the server's own thread as it starts it.
 */
export const MAX_START_CHECK_MS = 5000;
/** Log lines kept in memory for each draft. */
export const MAX_LOG_LINES = 200;

/** What became of a running draft after a change. */
export type Replaced =
  | { state: 'not-running' }
  | { state: 'replaced'; version: string }
  | { state: 'refused'; words: string }
  | { state: 'stopped'; words: string }
  /** The version was not started, since its checks took `ms` milliseconds, more than `max`, or could not be timed in time. */
  | { state: 'too-slow'; ms: number | 'not-in-time'; max: number };

export interface DraftRunsOptions {
  drafts: Drafts;
  /** Drafts that run at once, at most. Default 3. */
  maxRunning?: number;
  /** Further options for the host: its timeouts and limits, for a caller that needs others. */
  host?: Pick<RunOptions, 'timeouts' | 'limits'>;
  /** The longest the checks of a version may have taken for it to be started. Default `MAX_START_CHECK_MS`. */
  maxStartCheckMs?: number;
}

interface Run {
  running: RunningApp;
  /** The digest of the definition this run was started with. */
  digest: string;
  used: number;
}

/** Why a version was not started because its checks are slow, or could not be timed in time, in words for a model. */
export function slowWords(ms: number | 'not-in-time', max: number): string {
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

/** The host's words, cleaned, with every address of `running` taken out so that no token is repeated. */
function hostWords(error: unknown, running?: RunningApp): string {
  let text = error instanceof Error ? error.message : String(error);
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
  private readonly host: Pick<RunOptions, 'timeouts' | 'limits'>;
  private readonly maxCheck: number;
  private readonly runs = new Map<string, Run>();
  private readonly logs = new Map<string, string[]>();
  private uses = 0;
  private stopping = false;
  /** Starts happen one at a time, so the count of drafts that run is never passed. */
  private starts: Promise<void> = Promise.resolve();
  /** Starts in place of a running draft that are under way, which closing waits for. */
  private readonly pending = new Set<Promise<Replaced>>();

  constructor(options: DraftRunsOptions) {
    this.drafts = options.drafts;
    this.max = options.maxRunning ?? MAX_RUNNING;
    this.host = options.host ?? {};
    this.maxCheck = options.maxStartCheckMs ?? MAX_START_CHECK_MS;
  }

  /** Drafts that run at once, at most. */
  get maxRunning(): number {
    return this.max;
  }

  isRunning(name: string): boolean {
    return this.runs.has(name);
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

  private options(name: string, sample: string | false): RunOptions {
    const files = this.drafts.files(name);
    let lines = this.logs.get(name);
    if (lines === undefined) {
      lines = [];
      this.logs.set(name, lines);
    }
    const kept = lines;
    return {
      definition: files.definition,
      sample,
      data: files.data,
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

  /** How long the checks of this version took, when that is more than a start allows, or that they could not be timed in time, or were never timed. */
  private tooSlow(name: string, digest: string): number | 'not-in-time' | undefined {
    const ms = this.drafts.checkTime(name, digest);
    // A version never timed is not started: the host would check it on this thread for as long as it takes.
    if (ms === undefined) return 'not-in-time';
    return ms === 'not-in-time' || ms > this.maxCheck ? ms : undefined;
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
   * it: afterwards the time its checks took says whether a start would go
   * ahead. A version whose checks were never timed in this process, or could
   * not be timed in time, is timed here, in a thread. Run it inside the
   * draft's `exclusive`.
   */
  async timeForStart(name: string): Promise<{ ok: true; digest: string } | DraftRefusal> {
    const checked = await this.drafts.check(name);
    if (!checked.ok) return checked;
    const looked = await this.drafts.ensureLooked(name);
    if (!looked.ok) return looked;
    if (typeof this.drafts.checkTime(name, looked.digest) !== 'number') await this.drafts.timeChecks(name, looked.digest);
    return { ok: true, digest: looked.digest };
  }

  /**
   * Starts the draft when it does not run, and gives the owner's address.
   * The draft's definition is looked at first unless a look already opened
   * it as it is now: the host loads only a definition a look has opened.
   * Run it inside the draft's `exclusive`.
   *
   * `current` says whether the address serves the definition as it is now:
   * false when the version that ran before keeps running because the new
   * one was not started. A refusal with `measured` is of a version whose
   * checks were measured as too slow for a start, which opening again
   * refuses the same way.
   */
  async open(name: string): Promise<{ ok: true; url: string; started: boolean; current: boolean; note?: string; stopped: string[] } | (DraftRefusal & { measured?: true })> {
    if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
    const looked = await this.timeForStart(name);
    if (!looked.ok) return looked;
    const run = this.runs.get(name);
    if (run !== undefined && run.running.serving !== false) {
      run.used = ++this.uses;
      if (run.digest === looked.digest) return { ok: true, url: run.running.url, started: false, current: true, stopped: [] };
      const replaced = await this.replace(name);
      const now = this.runs.get(name);
      if (replaced.state === 'replaced' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: true, note: 'The app was started again with the definition as it is now; the open page follows by itself.', stopped: [] };
      if (replaced.state === 'refused' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `This address serves the version that ran before: the host did not start the definition as it is now, in its words: ${replaced.words}`, stopped: [] };
      if (replaced.state === 'too-slow' && now !== undefined) return { ok: true, url: now.running.url, started: false, current: false, note: `This address serves the version that ran before: the definition as it is now was not started, since ${slowWords(replaced.ms, replaced.max)}.`, stopped: [] };
    }
    const ms = this.tooSlow(name, looked.digest);
    if (ms !== undefined) return { ok: false, message: `The app "${name}" was not started, since ${slowWords(ms, this.maxCheck)}.`, ...(ms === 'not-in-time' ? {} : { measured: true as const }) };
    this.runs.delete(name);
    return this.oneStart(async () => {
      if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
      const stopped: string[] = [];
      while (this.runs.size >= this.max) {
        let oldest: [string, Run] | undefined;
        for (const entry of this.runs) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
        if (oldest === undefined) break;
        // Taken out of the list first, so that a change of it meanwhile finds it not running.
        this.runs.delete(oldest[0]);
        await oldest[1].running.close().catch(() => {});
        stopped.push(oldest[0]);
      }
      let running: RunningApp;
      try {
        running = await runApp(this.options(name, await this.drafts.sampleOf(name)));
      } catch (e) {
        const also = stopped.length === 0 ? '' : ` ${stoppedWords(stopped, this.max)}`;
        return { ok: false, message: `The app "${name}" could not be started. The host's words: ${hostWords(e)}${also}` };
      }
      this.runs.set(name, { running, digest: looked.digest, used: ++this.uses });
      return { ok: true, url: running.url, started: true, current: true, stopped };
    });
  }

  /**
   * Starts the draft as it is now in place of its running version, when it
   * runs: the same listener and the same addresses, and the open page loads
   * the new version by itself. Run it inside the draft's `exclusive`, right
   * after a change a look opened.
   */
  replace(name: string): Promise<Replaced> {
    const pending = this.replaceNow(name);
    this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending));
    return pending;
  }

  private async replaceNow(name: string): Promise<Replaced> {
    const run = this.runs.get(name);
    if (run === undefined || this.stopping) return { state: 'not-running' };
    const looked = await this.drafts.ensureLooked(name);
    if (!looked.ok) return { state: 'refused', words: looked.message };
    if (this.drafts.checkTime(name, looked.digest) === undefined) await this.drafts.timeChecks(name, looked.digest);
    const ms = this.tooSlow(name, looked.digest);
    if (ms !== undefined) return { state: 'too-slow', ms, max: this.maxCheck };
    let next: RunningApp;
    try {
      next = await runApp({ ...this.options(name, await this.drafts.sampleOf(name)), replaces: run.running });
    } catch (e) {
      if (run.running.serving === true) return { state: 'refused', words: hostWords(e, run.running) };
      if (this.runs.get(name) === run) this.runs.delete(name);
      return { state: 'stopped', words: hostWords(e, run.running) };
    }
    if (this.stopping) {
      await next.close().catch(() => {});
      this.runs.delete(name);
      return { state: 'not-running' };
    }
    this.runs.set(name, { running: next, digest: looked.digest, used: ++this.uses });
    return { state: 'replaced', version: terminalText(next.version ?? '', 40) };
  }

  /** Closes every draft that runs; nothing is started after. */
  async closeAll(): Promise<void> {
    this.stopping = true;
    // A thread still timing, working out or taking back a change is ended now, not at its time limit.
    this.drafts.endThreads();
    await this.starts.catch(() => {});
    const all0 = [...this.runs.values()];
    this.runs.clear();
    // A start in place of a running draft ends once its old version is closed below, or closes what it started.
    await Promise.all(all0.map((r) => r.running.close().catch(() => {})));
    await Promise.all([...this.pending].map((p) => p.catch(() => undefined)));
    const all = [...this.runs.values()];
    this.runs.clear();
    await Promise.all(all.map((r) => r.running.close().catch(() => {})));
  }
}
