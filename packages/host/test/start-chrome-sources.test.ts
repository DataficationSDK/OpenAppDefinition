/**
 * Every browser that a test, a test helper or a script of this repository
 * starts goes through `start-chrome.ts`, which keeps its downloads inside
 * the run's own folder. These tests read the sources and name each file
 * that would start a browser some other way.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const SHARED = 'packages/host/test/start-chrome.ts';
const THIS = 'packages/host/test/start-chrome-sources.test.ts';

/** The folders read: every package's tests and scripts, the examples' tests and the repository's scripts. */
function folders(): string[] {
  const packages = join(repo, 'packages');
  const out: string[] = [];
  for (const name of readdirSync(packages)) for (const sub of ['test', 'scripts']) out.push(join(packages, name, sub));
  out.push(join(repo, 'examples', 'test'), join(repo, 'scripts'));
  return out.filter((d) => {
    try {
      return statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
}

/** The source files under the folders, as paths from the repository's root. */
function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mts|cts|js|mjs|cjs|sh)$/.test(entry.name)) out.push(relative(repo, path).split('\\').join('/'));
    }
  };
  for (const d of folders()) walk(d);
  return out.sort();
}

const files = sources();
const text = (file: string): string => readFileSync(join(repo, file), 'utf8');

test('the sources are found: the shared start and the launchers that use it are among them', () => {
  assert.ok(files.includes(SHARED));
  for (const f of ['packages/host/test/chrome.ts', 'packages/web/test/playground-browser.ts', 'packages/authoring/test/real-chat-host.ts', 'packages/web/scripts/shoot.ts']) assert.ok(files.includes(f), f);
});

test('only the shared start passes a remote debugging flag to a process: every other file starts its browser through it', () => {
  const flag = ['--remote', 'debugging'].join('-');
  const offending = files.filter((f) => f !== SHARED && f !== THIS && text(f).includes(flag));
  assert.deepEqual(offending, [], `these files start a browser without startChrome from ${SHARED}, so its downloads could reach the Downloads folder of whoever runs them`);
  assert.ok(text(SHARED).includes(flag));
});

test('a file that makes a browser context of its own also gives that context a download folder', () => {
  const makes = ['Target', 'createBrowserContext'].join('.');
  const gives = ['Browser', 'setDownloadBehavior'].join('.');
  const offending = files.filter((f) => f !== THIS && text(f).includes(makes) && !text(f).includes(gives));
  assert.deepEqual(offending, [], 'a context made later is not reached by the setting of the default context: send it the same command with its browserContextId');
});

test('no source names a Downloads folder as a path: nothing here reads, lists or deletes what is there', () => {
  const named = /["'`/\\]Downloads["'`/\\]/;
  const offending = files.filter((f) => f !== THIS && named.test(text(f)));
  assert.deepEqual(offending, []);
});
