/**
 * The lock on an app's data: one process holds it at a time, also when
 * several find a lock left by a process that has ended at the same moment,
 * and a lock that is not yet written is waited for, not taken as stale.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAppData } from '../src/data.ts';
import { HostError } from '../src/index.ts';
import { tempDir } from './helpers.ts';

const APP = 'com.example.lockrace';
const child = new URL('./data-lock-child.ts', import.meta.url).pathname;

/** The number of a process that has ended. */
function deadPid(): number {
  return Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).toString());
}

/** A data folder opened once, so that it holds its key and folders, and closed. */
async function dataFolder(t: Parameters<typeof tempDir>[0]): Promise<{ data: string; lock: string }> {
  const data = join(tempDir(t), 'data');
  await (await openAppData(data, APP)).close();
  return { data, lock: join(data, 'apps', APP, 'lock') };
}

test('of several processes that find a lock left by a process that has ended at one moment, exactly one holds the data', async (t) => {
  const dead = deadPid();
  for (let trial = 0; trial < 6; trial++) {
    const { data, lock } = await dataFolder(t);
    writeFileSync(lock, `${dead}\n`, { mode: 0o600 });
    const at = Date.now() + 1500;
    const said = await Promise.all(
      Array.from({ length: 4 }, () =>
        new Promise<string>((resolve) => {
          const c = spawn(process.execPath, [child, data, APP, String(at)], { stdio: ['ignore', 'pipe', 'pipe'] });
          const killer = setTimeout(() => c.kill('SIGKILL'), 30_000);
          let out = '';
          c.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
          c.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
          c.on('exit', () => {
            clearTimeout(killer);
            resolve(out.trim());
          });
        }),
      ),
    );
    assert.equal(said.filter((s) => s === 'held').length, 1, `trial ${trial}: ${JSON.stringify(said)}`);
    for (const s of said.filter((x) => x !== 'held')) assert.match(s, /^refused: The app's data in .* is in use by another process/);
  }
});

test('a lock that is made and not yet written is waited for and not taken; one left unwritten long ago is taken over', async (t) => {
  const { data, lock } = await dataFolder(t);
  writeFileSync(lock, '', { mode: 0o600 });
  const err = await openAppData(data, APP).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.match(err.message, /could not be locked/);
  assert.equal(readFileSync(lock, 'utf8'), '');
  const long = (Date.now() - 60_000) / 1000;
  utimesSync(lock, long, long);
  const app = await openAppData(data, APP);
  assert.equal(readFileSync(lock, 'utf8'), `${process.pid}\n`);
  await app.close();
  assert.equal(existsSync(lock), false);
});
