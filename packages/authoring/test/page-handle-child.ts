/**
 * Run by page-handle.test.ts in a process of its own: makes handles for one
 * draft of the drafts folder named first, as many as the second argument
 * says, once the file named third exists, while it also gets the page key,
 * and writes both to standard output as one line of JSON, after a line that
 * says it is ready.
 */
import { existsSync } from 'node:fs';
import { openDrafts } from '../src/drafts.ts';
import { PageHandles } from '../src/page-handle.ts';

const [folder, count, go] = process.argv.slice(2) as [string, string, string];
const drafts = await openDrafts({ folder });
const handles = new PageHandles(drafts);
process.stdout.write('ready\n');
// Both processes begin at the same moment: when the test makes the file.
while (!existsSync(go)) await new Promise((r) => setTimeout(r, 5));
const made: (string | undefined)[] = [];
const [key] = await Promise.all([
  handles.pageKey(),
  (async () => {
    for (let i = 0; i < Number(count); i++) made.push(await handles.mint('todo'));
  })(),
]);
process.stdout.write(`${JSON.stringify({ made, key })}\n`);
