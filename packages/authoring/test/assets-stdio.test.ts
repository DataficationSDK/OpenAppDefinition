/**
 * Over real standard input and output, in a process of its own: an app near
 * every size of core.md section "Sizes" (a definition of almost 2.5 MiB
 * without its pictures, 64 assets, one picture near the largest one asset
 * carries and its pictures near the most they carry together) is imported,
 * changed, added to and taken back, each call within the time the size tests
 * hold a change to.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { FLOOR_ASSET_BYTES, FLOOR_DEFINITION_BYTES, definitionSize, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { here, tempRoot } from './drafts-fixtures.ts';
import { fileIsWholeApp, holdsPicture, png, pngOfLength } from './assets-fixtures.ts';
import { sizedApp } from './sized-apps.ts';

/** The time each change is held to, as the size tests hold one. */
const STATED_MS = 30_000;
/** The bytes of pictures all assets carry together at most: 2621440 characters of base64. */
const ALL_PICTURE_BYTES = 1_966_080;

test('an app near every size every host accepts is imported, changed, added to and taken back over standard input and output', { timeout: 300_000 }, async (t) => {
  const { root, drafts } = tempRoot(t);
  const child = spawn(process.execPath, [join(here, 'server-stdio-child.ts'), drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  t.after(() => void child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const answers = new Map<number, Record<string, unknown>>();
  const raw: string[] = [];
  let buffer = '';
  let wake: () => void = () => {};
  child.stdout.setEncoding('utf8').on('data', (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      raw.push(line);
      const m = JSON.parse(line) as Record<string, unknown>;
      if (typeof m['id'] === 'number') answers.set(m['id'], m);
    }
    wake();
  });
  let id = 1;
  const request = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
    const mine = ++id;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`);
    const deadline = Date.now() + 120_000;
    while (!answers.has(mine)) {
      if (Date.now() > deadline) throw new Error(`no answer to ${method}; standard error: ${stderr.slice(-2000)}`);
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, 500);
      });
    }
    return answers.get(mine)!;
  };
  const call = async (tool: string, args: Record<string, unknown>): Promise<string> => {
    const at = Date.now();
    const answer = await request('tools/call', { name: tool, arguments: args });
    const ms = Date.now() - at;
    t.diagnostic(`${tool}: ${ms} ms`);
    const result = answer['result'] as { content: { text: string }[]; isError?: boolean };
    const text = result.content.map((c) => c.text).join('\n');
    assert.notEqual(result.isError, true, `${tool}: ${text.slice(0, 1000)}`);
    assert.ok(ms < STATED_MS, `${tool} took ${ms} ms`);
    return text;
  };
  await request('initialize', { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  // 63 assets in the file: one near the largest picture, one large, and 61 small; the 64th is added after.
  const big = pngOfLength(FLOOR_ASSET_BYTES - 8, 64, 64);
  const large = pngOfLength(FLOOR_ASSET_BYTES - 4096, 32, 32);
  const small = Array.from({ length: 61 }, (_, i) => png(1, i + 1));
  const pictures = [big, large, ...small];
  const entry = (b: Uint8Array, data: boolean) => ({ type: 'image/png', digest: digestBytesSync(b), ...(data ? { data: encodeBase64(b) } : {}) });
  const assets = Object.fromEntries(pictures.map((b, i) => [`p${i}`, entry(b, true)]));
  // The definition without the data of its assets, with room for the 64th entry, comes near the largest every host accepts.
  const stripped = Object.fromEntries(pictures.map((b, i) => [`p${i}`, entry(b, false)]));
  const room = definitionSize({ assets: stripped }) + 200;
  const app = { ...sizedApp(FLOOR_DEFINITION_BYTES - room), assets };
  const file = join(root, 'near.oad.json');
  writeFileSync(file, JSON.stringify(app));
  const used = pictures.reduce((n, b) => n + Math.ceil(b.length / 3) * 3, 0);
  const last = pngOfLength(ALL_PICTURE_BYTES - used - 3, 16, 16);

  const imported = await call('import_app', { path: file, name: 'near', intent: 'Open the large app' });
  assert.equal(holdsPicture(imported, [big, large]), false);
  const changed = await call('change_app', { name: 'near', patch: [{ op: 'add', path: '/assets/p0/credit', value: 'Made by the tests' }], intent: 'Credit the picture' });
  assert.equal(holdsPicture(changed, [big]), false);
  const added = await call('add_asset', { name: 'near', asset: 'p63', data: encodeBase64(last) });
  assert.match(added, /^Added the asset "p63" to "near"/);
  await fileIsWholeApp(drafts, 'near', pictures.map((_, i) => `p${i}`).concat('p63'));
  const undone = await call('undo_change', { name: 'near' });
  assert.match(undone, /^Took back "Add the picture "p63""/);
  const value = await fileIsWholeApp(drafts, 'near', pictures.map((_, i) => `p${i}`));
  assert.equal(Object.keys(value['assets'] as object).length, 63);
  for (const line of raw) assert.equal(holdsPicture(line, [big, large, last]), false);
  child.stdin.end();
  assert.equal(await exited, 0);
});
