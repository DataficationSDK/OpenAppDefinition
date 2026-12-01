/**
 * The one way the tests, test helpers and scripts of this repository start
 * a Chrome. Every browser started here keeps whatever it downloads inside
 * its own profile folder, so that a page that saves a file during a run
 * never writes into the Downloads folder of the person running it.
 *
 * Before the browser opens any page it is told, for the whole browser, to
 * save every download in `<profile>/downloads` under the name the page gave
 * it (`Browser.setDownloadBehavior`). Chrome keeps that setting only while
 * the connection that made it stays open, and then for every tab and window
 * of the browser, those opened later included. Over a pipe that connection
 * is the pipe itself; over a port, a connection of this module's own is kept
 * open until the browser ends. A browser context made later
 * (`Target.createBrowserContext`) is not covered and needs the same command
 * with its `browserContextId`.
 *
 * As a second line, the profile names `<profile>/downloads-default` as its
 * own download folder, so that a download the setting does not reach still
 * stays in the run's folder. While the setting holds, that folder stays empty.
 *
 * The profile folder is the caller's: it removes it when the browser has
 * ended. `removeOnExit` names a folder that is also removed, with the
 * browser ended first, when this process exits without having done so.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

export interface ChromeOptions {
  /** The browser's profile folder, made if it is missing. It is the run's own: the downloads are kept inside it. */
  profile: string;
  /** How the caller drives the browser: over file descriptors 3 and 4 of the process (`pipe`), or a port on 127.0.0.1 (`port`). */
  transport: 'pipe' | 'port';
  /** The browser's other arguments: the headless mode, the window, the first page and so on. */
  args: readonly string[];
  /** The browser's standard error: dropped, or a pipe the caller reads. Default dropped. */
  stderr?: 'ignore' | 'pipe';
  /** A folder removed when this process exits, after the browser is ended if it still runs: the run's temporary folder. */
  removeOnExit?: string;
  /** How long the browser may take to start and take the setting, in milliseconds. Default 60 000. */
  timeoutMs?: number;
}

export interface StartedChrome {
  /** The browser's process. With `pipe`, its `stdio[3]` takes commands and its `stdio[4]` gives the answers. */
  readonly process: ChildProcess;
  readonly profile: string;
  /** Where every download of this browser goes, under the name the page gave it. */
  readonly downloads: string;
  /** The profile's own download folder, for a download the setting does not reach. Empty while the setting holds. */
  readonly downloadsDefault: string;
  /** With `port`: the port of the debugging interface on 127.0.0.1. Empty with `pipe`. */
  readonly port: string;
  /** With `port`: the address of the browser-level socket. Empty with `pipe`. */
  readonly browserSocket: string;
}

/** Runs at most once, when this process exits: ends the browsers still running and removes their folders. */
const atExit = new Set<() => void>();
let listening = false;

function onExit(task: () => void): () => void {
  atExit.add(task);
  if (!listening) {
    listening = true;
    process.once('exit', () => {
      for (const t of atExit) {
        try {
          t();
        } catch {
          // Nothing more can be done while the process exits.
        }
      }
    });
  }
  return () => atExit.delete(task);
}

/** The profile's own download folder, named in its preferences before the browser first reads them. */
function preferDownloadsIn(profile: string, folder: string): void {
  const dir = join(profile, 'Default');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'Preferences');
  let prefs: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const read = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (read !== null && typeof read === 'object' && !Array.isArray(read)) prefs = read as Record<string, unknown>;
    } catch {
      // Unreadable preferences are written anew.
    }
  }
  const section = (key: string): Record<string, unknown> => {
    const v = prefs[key];
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  prefs['download'] = { ...section('download'), default_directory: folder, prompt_for_download: false, directory_upgrade: true };
  prefs['savefile'] = { ...section('savefile'), default_directory: folder };
  writeFileSync(file, JSON.stringify(prefs));
}

/** The browser-level command that sends every download of the default context to `folder`. */
function downloadCommand(id: number, folder: string): Record<string, unknown> {
  return { id, method: 'Browser.setDownloadBehavior', params: { behavior: 'allow', downloadPath: folder } };
}

function ended(chrome: ChildProcess): boolean {
  return chrome.exitCode !== null || chrome.signalCode !== null;
}

/** Settles when `work` does, or fails when the browser ends first or the time is up. */
function bounded<T>(chrome: ChildProcess, what: string, timeoutMs: number, work: (stop: { done: boolean }) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = { done: false };
    const finish = (f: () => void): void => {
      if (stop.done) return;
      stop.done = true;
      clearTimeout(timer);
      chrome.off('exit', gone);
      chrome.off('error', failed);
      f();
    };
    const gone = (): void => finish(() => reject(new Error(`Chrome ended before ${what}`)));
    const failed = (e: Error): void => finish(() => reject(new Error(`Chrome could not be started: ${e.message}`)));
    const timer = setTimeout(() => finish(() => reject(new Error(`timed out waiting for ${what}`))), timeoutMs);
    chrome.once('exit', gone);
    chrome.once('error', failed);
    work(stop).then(
      (v) => finish(() => resolve(v)),
      (e: unknown) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}

/** Sends the command over the pipe and waits for its answer; the pipe is then left to the caller, with nothing read from it. */
async function setOverPipe(chrome: ChildProcess, folder: string, stop: { done: boolean }): Promise<void> {
  const input = chrome.stdio[3] as Writable;
  const output = chrome.stdio[4] as Readable;
  const id = 1_000_000;
  await new Promise<void>((resolve, reject) => {
    let buffer = '';
    const onData = (chunk: Buffer | string): void => {
      buffer += String(chunk);
      let i: number;
      while ((i = buffer.indexOf('\0')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, i)) as { id?: number; error?: { message: string } };
        buffer = buffer.slice(i + 1);
        if (msg.id !== id) continue;
        output.off('data', onData);
        clearInterval(watch);
        if (msg.error !== undefined) reject(new Error(`Chrome refused the download folder: ${msg.error.message}`));
        else resolve();
        return;
      }
    };
    // When the start is given up, the listener goes, so that the caller's own reader is the only one.
    const watch = setInterval(() => {
      if (!stop.done) return;
      output.off('data', onData);
      clearInterval(watch);
    }, 100);
    output.on('data', onData);
    input.write(`${JSON.stringify(downloadCommand(id, folder))}\0`);
  });
}

/** Opens a browser-level connection, sends the command over it and keeps it open: Chrome drops the setting when it closes. */
async function setOverPort(chrome: ChildProcess, profile: string, folder: string, stop: { done: boolean }): Promise<{ port: string; socket: string; ws: WebSocket }> {
  const portFile = join(profile, 'DevToolsActivePort');
  let lines: string[] = [];
  while (!stop.done) {
    if (existsSync(portFile)) {
      lines = readFileSync(portFile, 'utf8').split('\n');
      if ((lines[0] ?? '') !== '' && (lines[1] ?? '').startsWith('/devtools/browser/')) break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  const port = lines[0] ?? '';
  const socket = `ws://127.0.0.1:${port}${lines[1] ?? ''}`;
  const ws = new WebSocket(socket);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        ws.onmessage = (event) => {
          const msg = JSON.parse(String(event.data)) as { id?: number; error?: { message: string } };
          if (msg.id !== 1) return;
          if (msg.error !== undefined) reject(new Error(`Chrome refused the download folder: ${msg.error.message}`));
          else resolve();
        };
        ws.send(JSON.stringify(downloadCommand(1, folder)));
      };
      ws.onerror = () => reject(new Error('could not reach Chrome'));
    });
  } catch (e) {
    ws.close();
    throw e;
  }
  ws.onmessage = null;
  ws.onerror = null;
  return { port, socket, ws };
}

/**
 * Waits until the browser has finished saving `name` in `folder` (no
 * partial download is left there) and returns its bytes. Fails if it has
 * not appeared in time, naming what the folder holds instead.
 */
export async function savedFile(folder: string, name: string, timeoutMs = 20_000): Promise<Buffer> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const held = existsSync(folder) ? readdirSync(folder) : [];
    if (held.includes(name) && !held.some((f) => f.endsWith('.crdownload'))) return readFileSync(join(folder, name));
    if (Date.now() > end) throw new Error(`timed out waiting for ${name} in the browser's download folder, which holds: ${held.length === 0 ? 'nothing' : held.join(', ')}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Starts Chrome with its own profile and debugging interface, and has every
 * download of the browser saved inside that profile before it opens any page.
 * If the start fails, the browser is ended before the error is thrown.
 */
export async function startChrome(path: string, options: ChromeOptions): Promise<StartedChrome> {
  const { profile, transport } = options;
  const downloads = join(profile, 'downloads');
  const downloadsDefault = join(profile, 'downloads-default');
  mkdirSync(downloads, { recursive: true });
  mkdirSync(downloadsDefault, { recursive: true });
  preferDownloadsIn(profile, downloadsDefault);
  const debugging = transport === 'pipe' ? ['--remote-debugging-pipe'] : ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'];
  const chrome = spawn(path, [...debugging, `--user-data-dir=${profile}`, ...options.args], {
    stdio: transport === 'pipe' ? ['ignore', 'ignore', options.stderr ?? 'ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', options.stderr ?? 'ignore'],
  });
  const forget = onExit(() => {
    if (!ended(chrome)) chrome.kill('SIGKILL');
    if (options.removeOnExit !== undefined) rmSync(options.removeOnExit, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  if (options.removeOnExit === undefined) chrome.once('exit', forget);
  try {
    const timeoutMs = options.timeoutMs ?? 60_000;
    if (transport === 'pipe') {
      await bounded(chrome, 'Chrome to take its download folder', timeoutMs, (stop) => setOverPipe(chrome, downloads, stop));
      return { process: chrome, profile, downloads, downloadsDefault, port: '', browserSocket: '' };
    }
    const { port, socket, ws } = await bounded(chrome, 'Chrome to start and take its download folder', timeoutMs, (stop) => setOverPort(chrome, profile, downloads, stop));
    // The connection lives as long as the browser and is closed when the browser ends.
    chrome.once('exit', () => ws.close());
    return { process: chrome, profile, downloads, downloadsDefault, port, browserSocket: socket };
  } catch (e) {
    // A process that never started (no pid) has nothing to end.
    if (chrome.pid !== undefined && !ended(chrome)) {
      const gone = new Promise<void>((r) => chrome.once('exit', () => r()));
      chrome.kill('SIGKILL');
      await gone;
    }
    throw e;
  }
}
