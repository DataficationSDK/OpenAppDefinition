/** Running `main` with captured output, and temporary folders for tests that write files. */
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main } from '../src/index.ts';
import type { HostModule, Io } from '../src/index.ts';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  stdin?: string | NodeJS.ReadableStream;
  env?: Record<string, string | undefined>;
  isTTY?: { stdout?: boolean; stderr?: boolean };
  host?: () => Promise<HostModule>;
  onSignal?: Io['onSignal'];
  openUrl?: Io['openUrl'];
  /** A stand-in for the picture tool and the system, for `oad asset add`. */
  testOnlyFit?: Io['testOnlyFit'];
  /** Called with the output captured so far whenever something is written. */
  onWrite?: (result: RunResult) => void;
}

export async function run(argv: string[], options: RunOptions = {}): Promise<RunResult> {
  const result: RunResult = { code: -1, stdout: '', stderr: '' };
  const stdin = typeof options.stdin === 'string' || options.stdin === undefined ? Readable.from(options.stdin === undefined ? [] : [Buffer.from(options.stdin)]) : options.stdin;
  const io: Io = {
    stdout: (text) => {
      result.stdout += text;
      options.onWrite?.(result);
    },
    stderr: (text) => {
      result.stderr += text;
      options.onWrite?.(result);
    },
    stdin,
    cwd: options.cwd ?? repo,
    isTTY: options.isTTY ?? {},
    env: options.env ?? {},
  };
  if (options.host !== undefined) io.host = options.host;
  if (options.onSignal !== undefined) io.onSignal = options.onSignal;
  if (options.openUrl !== undefined) io.openUrl = options.openUrl;
  if (options.testOnlyFit !== undefined) io.testOnlyFit = options.testOnlyFit;
  result.code = await main(argv, io);
  return result;
}

/** A fresh temporary folder, removed by the returned function. */
export function tempDir(): { dir: string; done: () => void } {
  const base = join(tmpdir(), 'oad-cli-test-');
  const dir = mkdtempSync(base);
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

export function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Copies an example into `dir` as `<dir>/<name>/<name>.oad.json`, with the
 * example catalogs in `<dir>/catalogs`, so the copy finds what it uses the
 * way the original does.
 */
export function copyExample(dir: string, name: string): string {
  const target = join(dir, name, `${name}.oad.json`);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(join(repo, 'examples', name, `${name}.oad.json`), target);
  cpSync(join(repo, 'examples', 'catalogs'), join(dir, 'catalogs'), { recursive: true });
  return target;
}

const ranges: [number, number][] = [[0x00, 0x09], [0x0b, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069], [0x200b, 0x200f], [0x061c, 0x061c], [0xfeff, 0xfeff]];
const hex = (n: number): string => `\\u${n.toString(16).padStart(4, '0')}`;
const CONTROL = new RegExp(`[${ranges.map(([a, b]) => `${hex(a)}-${hex(b)}`).join('')}\\p{Cf}\\p{Co}\\p{Cn}\\p{Cs}\\u115f\\u1160\\u3164\\uffa0]`, 'u');

/** True when text holds a character a terminal could act on or that shows as nothing, other than line feeds. */
export function hasControl(text: string): boolean {
  return CONTROL.test(text);
}
