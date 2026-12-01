/**
 * One round of an app at a limit, through the tool server: an app one byte
 * under the limit is created, changed, taken back, opened and imported; one
 * byte over is refused when created, imported or made by a change, each in
 * words that say how large it was and what the limit is.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { limitWords, sizeWords } from '../src/sizes.ts';
import { addressIn, connected, statusAt } from './server-helpers.ts';
import { compactBytes, sizedApp } from './sized-apps.ts';

/** The words of a size in a pattern. */
function words(bytes: number, limit = false): string {
  return (limit ? limitWords(bytes) : sizeWords(bytes)).replace('.', '\\.');
}

export async function roundAtLimit(t: { after(fn: () => void | Promise<void>): void; diagnostic(message: string): void }, limit: number, set: boolean): Promise<void> {
  const c = await connected(t, set ? { maxDefinitionBytes: limit } : {});
  const timed = async (tool: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
    const at = Date.now();
    const r = await c.call(tool, args);
    t.diagnostic(`${tool} at ${limit} bytes: ${Date.now() - at} ms`);
    return r;
  };
  const under = sizedApp(limit - 1);
  assert.equal(compactBytes(under), limit - 1);
  const made = await timed('create_app', { name: 'big', definition: under, intent: 'A large app' });
  assert.equal(made.isError, false, made.text.slice(0, 600));
  // A change that keeps it one byte under: a name of the same length.
  const changed = await timed('change_app', { name: 'big', intent: 'Rename it', patch: [{ op: 'replace', path: '/meta/name', value: 'Wide app!' }] });
  assert.equal(changed.isError, false, changed.text.slice(0, 600));
  const undone = await timed('undo_change', { name: 'big' });
  assert.equal(undone.isError, false, undone.text.slice(0, 600));
  const opened = await timed('open_app', { name: 'big' });
  assert.equal(opened.isError, false, opened.text.slice(0, 600));
  assert.equal(await statusAt(addressIn(opened.text)), 200);
  const file = join(c.root, 'big.oad.json');
  writeFileSync(file, `${JSON.stringify(under, null, 2)}\n`);
  const imported = await timed('import_app', { path: file, name: 'big-copy', intent: 'Bring it in' });
  assert.equal(imported.isError, false, imported.text.slice(0, 600));

  // One byte over.
  const over = sizedApp(limit + 1);
  const toolarge = new RegExp(`definition is ${words(limit + 1)} as JSON, more than the ${words(limit, true)} a draft holds\\. Make it smaller\\.`);
  const refused = await c.call('create_app', { name: 'over', definition: over, intent: 'Too large' });
  assert.equal(refused.isError, true);
  assert.match(refused.text, toolarge);
  writeFileSync(file, `${JSON.stringify(over, null, 2)}\n`);
  const notImported = await c.call('import_app', { path: file, name: 'over-copy', intent: 'Bring it in' });
  assert.equal(notImported.isError, true);
  assert.match(notImported.text, toolarge);
  const grown = await c.call('change_app', { name: 'big', intent: 'Grow it', patch: [{ op: 'replace', path: '/meta/name', value: 'Large app!!' }] });
  assert.equal(grown.isError, true);
  assert.match(grown.text, new RegExp(`would make the definition at least ${words(limit + 1)} as JSON, more than the ${words(limit, true)} a draft holds\\.`));
}
