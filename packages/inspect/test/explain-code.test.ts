import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { explain, renderExplanation } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

test('a request to run code is explained as given without asking, and counted apart from those given by use', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(join(repo, 'examples/word-game/word-game.oad.json')))), 'text');
  assert.match(text, /Permissions: it asks for 1 permission; 1 runs the app’s own code \(word list\): nobody is asked for it, because the code runs in the host’s sandbox, with no network and no access to anyone’s files\./);
  assert.doesNotMatch(text, /given by use/);
  const entry = text.slice(text.indexOf('* Word list\n'));
  assert.match(entry, /Nobody is asked for it, because the code runs in the host’s sandbox: it has no network, no storage, no clock and no access to anyone’s files, so an answer would protect nothing\. A host may ask for it all the same\./);
  assert.match(entry, /Required: if it is withdrawn, the app does not load\./);
  assert.doesNotMatch(entry.slice(0, entry.indexOf('\n\n')), /owner answers/);
});
