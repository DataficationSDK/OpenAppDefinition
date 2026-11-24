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
/** Log lines kept in memory for each draft. */
export const MAX_LOG_LINES = 200;

/** What became of a running draft after a change. */
export type Replaced =
  | { state: 'not-running' }
  | { state: 'replaced'; version: string }
  | { state: 'refused'; words: string }
  | { state: 'stopped'; words: string };

export interface DraftRunsOptions {
  drafts: Drafts;
  /** Drafts that run at once, at most. Default 3. */
  maxRunning?: number;
  /** Further options for the host: its timeouts and limits, for a caller that needs others. */
  host?: Pick<RunOptions, 'timeouts' | 'limits'>;
}

interface Run {
  running: RunningApp;
  /** The digest of the definition this run was started with. */
  digest: string;
  used: number;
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
  }

  isRunning(name: string): boolean {
    return this.runs.has(name);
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
   * Starts the draft when it does not run, and gives the owner's address.
   * The draft's definition is looked at first unless a look already opened
   * it as it is now: the host loads only a definition a look has opened.
   * Run it inside the draft's `exclusive`.
   */
  async open(name: string): Promise<{ ok: true; url: string; started: boolean; note?: string } | DraftRefusal> {
    if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
    const checked = await this.drafts.check(name);
    if (!checked.ok) return checked;
    const looked = await this.drafts.ensureLooked(name);
    if (!looked.ok) return looked;
    const run = this.runs.get(name);
    if (run !== undefined && run.running.serving !== false) {
      run.used = ++this.uses;
      if (run.digest === looked.digest) return { ok: true, url: run.running.url, started: false };
      const replaced = await this.replace(name);
      const now = this.runs.get(name);
      if (replaced.state === 'replaced' && now !== undefined) return { ok: true, url: now.running.url, started: false, note: 'The app was started again with the definition as it is now; the open page follows by itself.' };
      if (replaced.state === 'refused' && now !== undefined) return { ok: true, url: now.running.url, started: false, note: `This address serves the version that ran before: the host did not start the definition as it is now, in its words: ${replaced.words}` };
    }
    this.runs.delete(name);
    return this.oneStart(async () => {
      if (this.stopping) return { ok: false, message: 'The server is stopping, so no app is started.' };
      while (this.runs.size >= this.max) {
        let oldest: [string, Run] | undefined;
        for (const entry of this.runs) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
        if (oldest === undefined) break;
        // Taken out of the list first, so that a change of it meanwhile finds it not running.
        this.runs.delete(oldest[0]);
        await oldest[1].running.close().catch(() => {});
      }
      let running: RunningApp;
      try {
        running = await runApp(this.options(name, await this.drafts.sampleOf(name)));
      } catch (e) {
        return { ok: false, message: `The app "${name}" could not be started. The host's words: ${hostWords(e)}` };
      }
      this.runs.set(name, { running, digest: looked.digest, used: ++this.uses });
      return { ok: true, url: running.url, started: true };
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
