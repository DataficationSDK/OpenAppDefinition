/**
 * `oad run --watch`: the definition file and the sample document in use are
 * watched, and a change makes the running app the new version at the same
 * addresses. Each change is read and checked before the running app is
 * touched: one that fails its checks, or that describes another app, leaves
 * the app running as it was; one that changes nothing that matters does
 * nothing; any other starts the new version in place of the running one
 * (the host's `replaces`), on the same listener. The host checks it again
 * before it touches the running app, and a refusal leaves the app running.
 * After a start in place succeeded, the next begins no sooner than
 * `START_AGAIN_AFTER_MS` later, so that open pages finish loading the new
 * version first; the files are read again once the wait is over, so the
 * newest content is what starts. No first start, no stop and no start after
 * a failure waits.
 *
 * `WatchedRun.reload` performs one reload and is what tests drive; the file
 * watcher (`watchFiles`) only calls it.
 */
import { createHash } from 'node:crypto';
import { realpathSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { digest } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { explainChange, renderChange } from '@openappdefinition/inspect';
import { UsageError } from './args.ts';
import type { Context } from './context.ts';
import { checkDocument, reportFailure, unsupportedVersion } from './document.ts';
import { InputError, exists, readJsonFile } from './files.ts';
import { isHostError } from './host.ts';
import { Registries } from './registry.ts';
import { block, inline } from './text.ts';
import type { HostModule, RunningApp } from './types.ts';

/** A version of the app as read from its files, once it passed its checks. */
export interface AppVersion {
  id: string;
  version: string;
  /** The definition's digest. */
  digest: string;
  /** The sample document's digest, or undefined when none is in use. */
  sample: string | undefined;
  linked: Linked;
}

export type CheckResult = { ok: true; version: AppVersion } | { ok: false };

/**
 * What one reload did: the files failed their checks, describe another app,
 * changed nothing that matters, or the host refused the new version (the app
 * keeps running in each); the new version replaced the running one, or
 * started after none ran; it failed after the running app closed; or the
 * command was stopping.
 */
export type ReloadOutcome = 'invalid' | 'other-app' | 'unchanged' | 'refused' | 'replaced' | 'started' | 'failed' | 'stopped';

/**
 * After a start in place succeeded, the next begins no sooner than this: the
 * pages open at the app load the new version before the listener answers
 * 503 again for the one after.
 */
export const START_AGAIN_AFTER_MS = 1_500;

export const KEEPS_RUNNING = 'The app keeps running the version it ran.';
export const STAYS_STOPPED = 'The app is not running; the next change to its files starts it again, at new addresses.';

export interface AppFiles {
  /** The definition file, absolute. */
  definition: string;
  /** How the definition file is named in messages. */
  label: string;
  /** The sample document the app uses, absolute, or undefined for none. */
  sample: string | undefined;
  /** Whether the sample was named on the command line, so it must exist. */
  sampleGiven: boolean;
  /** The `--registry` directories, absolute. */
  registry: readonly string[];
}

function textOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Reads and checks the definition and the sample document. Problems are
 * printed on standard error, a definition's diagnostics as `oad validate`
 * prints them, unless `quiet`.
 */
export async function readVersion(ctx: Context, files: AppFiles, quiet = false): Promise<CheckResult> {
  const say = quiet ? (): void => {} : (text: string): void => ctx.err(text);
  let doc: unknown;
  try {
    doc = await readJsonFile(files.definition, files.label);
  } catch (e) {
    if (e instanceof UsageError || e instanceof InputError) {
      say(`oad: ${inline(e.message)}\n`);
      return { ok: false };
    }
    throw e;
  }
  const unsupported = unsupportedVersion(doc);
  if (unsupported !== undefined) {
    say(`oad: ${inline(files.label)}: ${unsupported}\n`);
    return { ok: false };
  }
  // A registry of its own for every reading, so catalogs beside the definition are read as they are now.
  const located = await new Registries(files.registry, (line) => say(`${line}\n`)).located(files.definition, doc);
  const result = checkDocument(doc, files.definition, located.registry);
  if (result.kind !== 'definition') {
    say(`oad: ${inline(files.label)}: this is a ${result.kind}, not a definition\n`);
    return { ok: false };
  }
  if (!result.ok || result.linked === undefined) {
    if (!quiet) reportFailure(files.label, doc, result.diagnostics, ctx.paintErr, ctx.err, `definition ${ctx.paintErr('red', 'fails')}`, located.hints);
    return { ok: false };
  }
  let sample: string | undefined;
  if (files.sample !== undefined && (files.sampleGiven || (await exists(files.sample)))) {
    try {
      sample = await digest(await readJsonFile(files.sample, ctx.display(files.sample)));
    } catch (e) {
      say(`oad: ${inline(textOf(e))}\n`);
      return { ok: false };
    }
  }
  const d = doc as { id?: unknown; version?: unknown };
  return { ok: true, version: { id: String(d.id), version: String(d.version), digest: await digest(doc), sample, linked: result.linked } };
}

/** The clock the watched run waits on between two starts in place. */
export interface WatchClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

const REAL_CLOCK: WatchClock = {
  // A clock that only runs forward: setting the system's time does not move it.
  now: () => performance.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface WatchedRunParts {
  ctx: Context;
  mod: HostModule;
  files: AppFiles;
  /** The app running now, as the command started it. */
  app: RunningApp;
  /** The version it runs, when its files passed the command's own checks as it started. */
  version: AppVersion | undefined;
  /**
   * Starts the app: in place of `replaces` when one runs (the host's
   * `replaces`), or anew as a first start does when none does.
   */
  start(replaces: RunningApp | undefined): Promise<RunningApp>;
  /** The app's name, cleaned for the terminal. */
  nameOf(app: RunningApp): string;
  /** Told of every app started, before anything else is printed. */
  onStarted?(app: RunningApp): void;
  /**
   * Prints addresses that are new, as at a first start: `app` with only
   * those people and devices, and its agent only when the agent's token is
   * new.
   */
  announce(app: RunningApp): void;
  /** Reads and checks the files; `readVersion` by default. */
  check?(): Promise<CheckResult>;
  /** The clock of the wait between two starts in place; real time by default. */
  clock?: WatchClock;
}

/** The addresses of an app that another did not have, as an app of their own to print; undefined when there are none. */
export function newAddresses(app: RunningApp, before: RunningApp | undefined): RunningApp | undefined {
  const known = new Set(before === undefined ? [] : before.people.flatMap((p) => Object.values(p.urls)));
  const people = app.people
    .map((p) => ({ ...p, urls: Object.fromEntries(Object.entries(p.urls).filter(([, url]) => !known.has(url))) }))
    .filter((p) => Object.keys(p.urls).length > 0);
  const agentNew = app.agent !== undefined && (before?.agent === undefined || before.agent.token !== app.agent.token);
  if (people.length === 0 && !agentNew) return undefined;
  const first = people[0] === undefined ? app.url : Object.values(people[0].urls)[0]!;
  const shown: RunningApp = { name: app.name, url: first, people, dismiss: () => {}, close: () => Promise.resolve(), closed: app.closed, ...(app.serving === undefined ? {} : { serving: app.serving }) };
  if (agentNew) shown.agent = app.agent;
  return shown;
}

/**
 * The running app and the version it runs, reloaded one change at a time.
 * `closed` resolves when the app stops by itself or once `close` has
 * closed it, never when a reload replaces it.
 */
export class WatchedRun {
  current: RunningApp | undefined;
  readonly closed: Promise<void>;
  private readonly parts: WatchedRunParts;
  private version: AppVersion | undefined;
  /** The app's id, as the host that runs it gives it. */
  private readonly id: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private next: Promise<ReloadOutcome> | undefined;
  private stopping = false;
  /** The app being replaced now: its end is the replacement's, not the end of the watched run. */
  private moving: RunningApp | undefined;
  private resolveClosed!: () => void;
  private readonly clock: WatchClock;
  /** When the last start in place succeeded, on `clock`; undefined once a start failed. */
  private replacedAt: number | undefined;
  /** Ends the wait before a start in place at once, when the command stops. */
  private wake: (() => void) | undefined;

  constructor(parts: WatchedRunParts) {
    this.parts = parts;
    this.clock = parts.clock ?? REAL_CLOCK;
    this.version = parts.version;
    this.id = typeof parts.app.id === 'string' ? parts.app.id : parts.version?.id;
    this.closed = new Promise((resolve) => (this.resolveClosed = resolve));
    this.follow(parts.app);
  }

  private follow(app: RunningApp): void {
    this.current = app;
    const over = (): void => {
      if (this.current === app && this.moving !== app && !this.stopping) this.resolveClosed();
    };
    app.closed.then(over, over);
  }

  /**
   * Performs one reload, after the one under way. Changes that come while
   * one waits count once: they share it.
   */
  reload(): Promise<ReloadOutcome> {
    if (this.next !== undefined) return this.next;
    const run = this.queue.then(() => {
      this.next = undefined;
      return this.once();
    });
    this.next = run;
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Stops reloading and closes the app. A replacement under way starts
   * nothing: the app it would replace closes, and nothing starts after it.
   */
  async close(): Promise<void> {
    this.stopping = true;
    // A stop is never delayed by the wait before a start in place.
    this.wake?.();
    const app = this.current;
    // Closed at once, so that a replacement under way starts nothing.
    const closing = app?.close();
    closing?.catch(() => {});
    await this.queue;
    // An app that began serving before the stop was asked is closed too.
    const last = this.current;
    this.current = undefined;
    if (last !== undefined) {
      if (last === app) await closing;
      else await last.close();
      await last.closed;
    }
    this.resolveClosed();
  }

  private async once(waited = false): Promise<ReloadOutcome> {
    const { ctx, files } = this.parts;
    if (this.stopping) return 'stopped';
    const running = this.current !== undefined;
    const checked = await (this.parts.check ?? (() => readVersion(ctx, files)))();
    if (this.stopping) return 'stopped';
    if (!checked.ok) {
      ctx.err(`${running ? KEEPS_RUNNING : STAYS_STOPPED}\n`);
      return 'invalid';
    }
    const v = checked.version;
    const id = this.id;
    if (id !== undefined && v.id !== id) {
      ctx.err(`${inline(files.label)} now describes another app, ${inline(v.id, 200)}, not ${inline(id, 200)}: start the command again to run it. ${running ? KEEPS_RUNNING : STAYS_STOPPED}\n`);
      return 'other-app';
    }
    const before = this.version;
    if (running && before !== undefined && before.digest === v.digest && before.sample === v.sample) return 'unchanged';
    // Soon after a start in place, the pages open at the app are still loading the new version: the next start waits,
    // and then the files are read again, so the newest content is what starts, once. A change waits at most once, and
    // never longer than START_AGAIN_AFTER_MS, whatever the clock does: one that went back since the start in place
    // leaves no wait, and one set back during the wait brings no second wait.
    const since = !waited && running && this.replacedAt !== undefined ? this.clock.now() - this.replacedAt : Number.NaN;
    const left = since >= 0 ? START_AGAIN_AFTER_MS - since : 0;
    if (left > 0) {
      await this.pause(left);
      return this.once(true);
    }
    if (before === undefined) ctx.err(`${inline(files.label)} changed.\n`);
    else if (before.digest !== v.digest) {
      // The summary of the change, as `oad diff` prints it.
      ctx.err(`${inline(files.label)} changed:\n`);
      ctx.err(block(renderChange(explainChange(before.linked, v.linked), 'text', { pointers: false })));
    } else if (before.sample !== v.sample) ctx.err(`${files.sample === undefined ? 'The sample document' : ctx.display(files.sample)} changed.\n`);
    const old = this.current;
    let app: RunningApp;
    this.moving = old;
    try {
      app = await this.parts.start(old);
    } catch (error) {
      this.moving = undefined;
      if (this.stopping) return 'stopped';
      const why = isHostError(this.parts.mod, error) ? `${inline(error.message, 2000)} (${inline(error.code, 200)})` : inline(textOf(error), 2000);
      if (old !== undefined && old.serving !== false) {
        // Refused before the running app was touched: it runs on as it was.
        ctx.err(`oad: the host refused the new version: ${why}\n${KEEPS_RUNNING}\n`);
        return 'refused';
      }
      this.current = undefined;
      this.replacedAt = undefined;
      ctx.err(`oad: the new version could not start${old === undefined ? '' : ' after the app closed'}: ${why}\n${STAYS_STOPPED}\n`);
      return 'failed';
    }
    this.moving = undefined;
    this.version = v;
    this.parts.onStarted?.(app);
    this.follow(app);
    if (this.stopping) return 'stopped';
    const name = this.parts.nameOf(app);
    if (old === undefined) {
      ctx.err(`Now running ${name} ${inline(v.version, 80)}. Its addresses are new, since the earlier ones stopped working:\n`);
      this.parts.announce(app);
      return 'started';
    }
    this.replacedAt = this.clock.now();
    ctx.err(`Now running ${name} ${inline(v.version, 80)} at the same addresses.\n`);
    const fresh = newAddresses(app, old);
    if (fresh !== undefined) {
      ctx.err('These addresses are new:\n');
      this.parts.announce(fresh);
    }
    return 'replaced';
  }

  /** Waits `ms` on the clock, or until the command stops. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        this.wake = undefined;
        resolve();
      };
      const handle = this.clock.setTimer(done, ms);
      this.wake = () => {
        this.clock.clearTimer(handle);
        done();
      };
    });
  }
}

/**
 * The bytes of the files as they are now, digested: what the command read at
 * its start is compared with this once it watches, so a change made in
 * between is not missed.
 */
export async function fingerprint(files: AppFiles): Promise<string> {
  const hash = createHash('sha256');
  for (const path of [files.definition, files.sample]) {
    if (path === undefined) continue;
    try {
      hash.update(await readFile(path));
    } catch {
      hash.update('unreadable');
    }
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

/** The path a file really has, links resolved, so that the folder watched is the one an editor saves into; for a file not there yet, its folder's. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return path;
    }
  }
}

/** The path a file has in the folder it was given in, with that folder's own links resolved but not a link the file itself is. */
function pathAsGiven(path: string): string {
  try {
    return join(realpathSync(dirname(path)), basename(path));
  } catch {
    return path;
  }
}

/**
 * The folders `watchFiles` watches, each with the names of the files looked
 * for in it, links resolved: the folder a file really is in, and, for a file
 * given through a symbolic link, the folder of the link too, so that the
 * link pointed elsewhere is seen as well.
 */
export function watchedFolders(paths: readonly string[]): Map<string, Set<string>> {
  const byDir = new Map<string, Set<string>>();
  for (const given of paths) {
    for (const path of new Set([realPath(given), pathAsGiven(given)])) {
      const dir = dirname(path);
      let names = byDir.get(dir);
      if (names === undefined) byDir.set(dir, (names = new Set()));
      names.add(basename(path));
    }
  }
  return byDir;
}

export interface FileWatch {
  close(): void;
}

/**
 * Watches files by watching their folders, so a file an editor replaces by
 * renaming a new one over it is seen too, and calls `onChange` once changes
 * have been quiet for `quietMs`: changes that come together count once. A
 * file given through a symbolic link is watched where it really is, which
 * is where an editor saves it, and where the link is, so that the link
 * pointed at another file is seen too.
 */
export function watchFiles(paths: readonly string[], onChange: () => void, options: { quietMs?: number; onError?: (message: string) => void } = {}): FileWatch {
  const quietMs = options.quietMs ?? 150;
  const byDir = watchedFolders(paths);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const changed = (): void => {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!closed) onChange();
    }, quietMs);
  };
  const watchers: FSWatcher[] = [];
  for (const [dir, names] of byDir) {
    try {
      const w = watch(dir, (_event, filename) => {
        // Without a name the change may be any file of the folder, so it is looked at.
        if (filename === null || names.has(basename(String(filename)))) changed();
      });
      w.on('error', (e) => options.onError?.(textOf(e)));
      watchers.push(w);
    } catch (e) {
      options.onError?.(textOf(e));
    }
  }
  return {
    close: () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const w of watchers) w.close();
    },
  };
}
