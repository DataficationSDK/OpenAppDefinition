/**
 * The words a page says about a saved file that carries copies: what it
 * holds, in the phrases `oad pack` prints; the catalogs it needs at hand;
 * and why the copies could not be written, in the playground's voice and in
 * the host's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRegistry } from '@openappdefinition/core';
import type { CarryProblem } from '@openappdefinition/core';
import { carryReason, catalogWords, catalogsUsed, fileHolds } from '../src/index.ts';

/**
 * What `oad pack` prints for a file that carries `apps` definitions and
 * `designs` design systems (`holdsWords` in `packages/cli/src/commands/pack.ts`),
 * written out case by case. A file that carries nothing is the one place the
 * two differ: `oad pack` adds that nothing is carried, a page says `the app`.
 */
const PACK_PHRASES: [apps: number, designs: number, words: string][] = [
  [0, 1, 'the app and its design system'],
  [0, 2, 'the app and 2 design systems'],
  [0, 3, 'the app and 3 design systems'],
  [1, 0, 'the app and the app it includes'],
  [2, 0, 'the app and the 2 apps it includes'],
  [16, 0, 'the app and the 16 apps it includes'],
  [1, 1, 'the app, the app it includes and 1 design system'],
  [1, 2, 'the app, the app it includes and 2 design systems'],
  [2, 1, 'the app, the 2 apps it includes and 1 design system'],
  [3, 4, 'the app, the 3 apps it includes and 4 design systems'],
];

test('what a file holds is said in oad pack’s phrases for each pair of counts', () => {
  for (const [apps, designs, words] of PACK_PHRASES) assert.equal(fileHolds(apps, designs), words, `${apps} apps and ${designs} design systems`);
  assert.equal(fileHolds(0, 0), 'the app');
  assert.equal(fileHolds(0), 'the app');
  assert.equal(fileHolds(2), 'the app and the 2 apps it includes', 'design systems counted as none when not given');
  for (const odd of [-1, 1.5, Number.NaN, Infinity]) {
    assert.equal(fileHolds(odd, odd), 'the app', `${odd} is counted as none`);
    assert.equal(fileHolds(1, odd), 'the app and the app it includes');
  }
});

test('the catalog sentence: none, one, two and five catalogs', () => {
  assert.equal(catalogWords([]), '');
  assert.equal(catalogWords(undefined), '');
  assert.equal(catalogWords(['com.example.finance']), 'It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.');
  assert.equal(catalogWords(['com.example.finance', 'com.example.maps']), 'It opens where the catalogs it uses are at hand (com.example.finance, com.example.maps): no file carries a catalog.');
  assert.equal(
    catalogWords(['com.example.a', 'com.example.b', 'com.example.c', 'com.example.d', 'com.example.e']),
    'It opens where the catalogs it uses are at hand (com.example.a, com.example.b and 3 more): no file carries a catalog.',
  );
  assert.equal(catalogWords([3, null, '', 'com.example.finance']), 'It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.', 'only names are counted');
});

test('the catalogs a file needs: the app’s and its copies’, the format’s own left out, once each', () => {
  const core = { id: 'org.openappdefinition.core', version: '^0.2.0' };
  const plain = { oad: '0.2', id: 'com.example.plain', version: '1.0.0', uses: { catalogs: { core } } };
  assert.deepEqual(catalogsUsed(plain), []);
  const app = { ...plain, uses: { catalogs: { core, finance: { id: 'com.example.finance', version: '^1.0.0' } } } };
  assert.deepEqual(catalogsUsed(app), ['com.example.finance']);
  // A catalog only a carried copy uses is named too, after the app's own; one both use is named once.
  const copy = { oad: '0.2', id: 'com.example.part', version: '1.0.0', uses: { catalogs: { maps: { id: 'com.example.maps', version: '^1.0.0' }, money: { id: 'com.example.finance', version: '^1.0.0' } } } };
  assert.deepEqual(catalogsUsed({ ...plain, included: [copy] }), ['com.example.maps', 'com.example.finance']);
  assert.deepEqual(catalogsUsed({ ...app, included: [copy] }), ['com.example.finance', 'com.example.maps']);
  for (const odd of [null, 3, 'text', [], { uses: { catalogs: { a: 'x', b: null, c: { id: 7 } } } }, { ...plain, included: 'x' }]) assert.deepEqual(catalogsUsed(odd), []);
});

test('why the copies could not be written, for each problem, in the playground’s words and in the host’s', () => {
  const goal = { oad: '0.2', id: 'com.example.goal', version: '1.0.0' };
  const root = { oad: '0.2', id: 'com.example.root', version: '1.0.0', uses: { definitions: { goal: { id: 'com.example.goalx', version: '^1.0.0' } } } };
  const registry = new MemoryRegistry();
  registry.tryAdd(goal);
  const playground = { holder: 'the playground' };
  const host = { holder: 'this computer', maxIncluded: 16 };
  const both = (problem: CarryProblem | undefined, inPlayground: string, inHost: string): void => {
    const problems = problem === undefined ? [] : [problem];
    assert.equal(carryReason(problems, root, registry, playground), inPlayground, `${problem?.code} in the playground`);
    assert.equal(carryReason(problems, root, registry, host), inHost, `${problem?.code} in the host`);
  };
  const reference = { id: 'com.example.root', version: '1.0.0', pointer: '/uses/definitions/goal' };
  both({ code: 'carry.notFound', message: 'x', reference }, 'the playground has no app com.example.goalx that fits ^1.0.0', 'this computer has no app com.example.goalx that fits ^1.0.0');
  both({ code: 'carry.notFound', message: 'x' }, 'an app it includes is not one the playground has', 'an app it includes is not one this computer has');
  both({ code: 'carry.digestMismatch', message: 'x', reference }, 'the app com.example.goalx the playground has is not the one its digest pins', 'the app com.example.goalx this computer has is not the one its digest pins');
  both({ code: 'carry.digestMismatch', message: 'x' }, 'an app it includes is not the one its digest pins', 'an app it includes is not the one its digest pins');
  // Each size, as the problem names it: the count of apps and of design systems follow the setting the host can raise.
  both(
    { code: 'carry.beyondLimit', message: 'the app includes more than 16 definitions in all, counting the parts of its parts once each, and 16 is the most in force (the setting maxIncluded); raise the setting to include more', size: 17, limit: 16, measure: 'definitions' },
    'it includes more than 16 apps, the most every host accepts',
    'it includes more than 16 apps (the setting maxIncluded is 16, and --max-included raises it)',
  );
  both(
    { code: 'carry.beyondLimit', message: 'the app and the definitions it includes name 18 design systems, 1 more than the 17 in force (one for the app and one for each of the 16 definitions the setting maxIncluded allows)', size: 18, limit: 17, measure: 'designs' },
    'the app and the apps it includes name 18 design systems, more than the 17 every host accepts',
    'the app and the apps it includes name 18 design systems, more than the 17 this host takes (the setting maxIncluded is 16, and --max-included raises it)',
  );
  both(
    { code: 'carry.beyondLimit', message: 'without the data of their assets the carried copies are 3000000 bytes together, 378560 more than the 2621440 in force (the setting maxDefinitionBytes)', size: 3_000_000, limit: 2_621_440, measure: 'bytes' },
    'the apps it includes are larger than every host accepts',
    'the apps it includes are larger than this host takes',
  );
  both(
    { code: 'carry.beyondLimit', message: 'the carried copies have 71 assets together, 7 more than the 64 in force, which every host accepts', size: 71, limit: 64, measure: 'assets' },
    'the apps it includes have 71 pictures together, 7 more than the 64 every host accepts',
    'the apps it includes have 71 pictures together, 7 more than the 64 every host accepts',
  );
  for (const [measure, message] of [['largestAssetData', 'the longest data of an asset of a carried copy is 2000000 characters, 951424 more than the 1048576 in force, which every host accepts'], ['assetData', 'the data of all assets of the carried copies is 3000000 characters together, 378560 more than the 2621440 in force, which every host accepts']] as const) {
    both({ code: 'carry.beyondLimit', message, size: 3, limit: 2, measure }, 'the pictures of the apps it includes are larger than every host accepts', 'the pictures of the apps it includes are larger than every host accepts');
  }
  both(
    { code: 'carry.conflict', message: 'x', conflict: { kind: 'design', id: 'com.example.look', version: '1.0.0', reached: [] } },
    'two different design systems call themselves com.example.look 1.0.0',
    'two different design systems call themselves com.example.look 1.0.0',
  );
  both({ code: 'carry.conflict', message: 'x', conflict: { kind: 'definition', id: 'com.example.goal', version: '1.0.0', reached: [] } }, 'two different apps call themselves com.example.goal 1.0.0', 'two different apps call themselves com.example.goal 1.0.0');
  both({ code: 'carry.conflict', message: 'x' }, 'two different apps it includes have one name and version', 'two different apps it includes have one name and version');
  both({ code: 'carry.unsettled', message: 'x' }, 'the versions of the apps it includes do not settle on one', 'the versions of the apps it includes do not settle on one');
  both({ code: 'carry.invalid', message: 'a definition must be a JSON object' }, 'the apps it includes could not be put in the file', 'the apps it includes could not be put in the file');
  both(undefined, 'the apps it includes could not be put in the file', 'the apps it includes could not be put in the file');
  // The setting in force is the one named.
  assert.equal(
    carryReason([{ code: 'carry.beyondLimit', message: 'the app includes more than 2 definitions in all, counting the parts of its parts once each, and 2 is the most in force (the setting maxIncluded); raise the setting to include more', size: 3, limit: 2, measure: 'definitions' }], root, registry, { holder: 'this computer', maxIncluded: 2 }),
    'it includes more than 2 apps (the setting maxIncluded is 2, and --max-included raises it)',
  );
});

test('the words for a size follow the size the problem names, whatever its message says', () => {
  const root = { oad: '0.2', id: 'com.example.root', version: '1.0.0' };
  const registry = new MemoryRegistry();
  const host = { holder: 'this computer', maxIncluded: 16 };
  // Each message below names another size than the problem is about; the words follow `measure`.
  const designsText = 'the app and the definitions it includes name 18 design systems, 1 more than the 17 in force';
  const appsText = 'the app includes more than 16 definitions in all, counting the parts of its parts once each';
  const said = (measure: CarryProblem['measure'], message: string, size = 71, limit = 64): string => carryReason([{ code: 'carry.beyondLimit', message, size, limit, ...(measure === undefined ? {} : { measure }) }], root, registry, host);
  assert.equal(said('definitions', designsText, 17, 16), 'it includes more than 16 apps (the setting maxIncluded is 16, and --max-included raises it)');
  assert.equal(said('designs', appsText, 18, 17), 'the app and the apps it includes name 18 design systems, more than the 17 this host takes (the setting maxIncluded is 16, and --max-included raises it)');
  assert.equal(said('assets', appsText), 'the apps it includes have 71 pictures together, 7 more than the 64 every host accepts');
  assert.equal(said('largestAssetData', 'the carried copies have 71 assets together'), 'the pictures of the apps it includes are larger than every host accepts');
  assert.equal(said('assetData', designsText), 'the pictures of the apps it includes are larger than every host accepts');
  assert.equal(said('bytes', 'the data of all assets of the carried copies is 3 characters together'), 'the apps it includes are larger than this host takes');
  // Without the member, a message that names a size is not read for it: the words are the general ones.
  assert.equal(said(undefined, appsText), 'the apps it includes are larger than this host takes');
  assert.equal(carryReason([{ code: 'carry.beyondLimit', message: appsText }], root, registry, { holder: 'the playground' }), 'the apps it includes are larger than every host accepts');
});
