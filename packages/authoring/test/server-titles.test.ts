/**
 * What the tool server says of itself and of each tool for a person: its
 * title, description, website and icons, and each tool's title and hints,
 * read through a client of the protocol's own library. The tools' names and
 * descriptions stay what they are declared as; only titles and hints are added.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { readPictureHeader } from '@openappdefinition/core';
import { PAGE_DESCRIPTIONS, PAGE_TOOL_NAMES } from '../src/server-page-tools.ts';
import { DESCRIPTIONS, MAX_TITLE_CHARS, SHOWN_DESCRIPTIONS } from '../src/server-text.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { DRAWS_SCREENS, connected, connectedWith } from './server-helpers.ts';
import { standInPage } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

const MODEL_TOOLS = ['guide', 'create_app', 'import_app', 'change_app', 'add_asset', 'look_at_app', 'read_app', 'open_app', 'list_apps', 'undo_change', 'read_use_report', 'unpack_app'];

/**
 * What each tool does, as a chat product reads it: read only, destructive,
 * idempotent, open world. A tool missing here fails the tests below.
 */
const HINTS: Record<string, [boolean, boolean, boolean, boolean]> = {
  guide: [true, false, true, false],
  unpack_app: [false, false, true, false],
  list_apps: [true, false, true, false],
  read_app: [true, false, true, false],
  look_at_app: [true, false, true, false],
  read_use_report: [true, false, true, false],
  create_app: [false, false, true, true],
  import_app: [false, false, true, true],
  open_app: [false, false, true, true],
  change_app: [false, true, false, true],
  undo_change: [false, true, false, true],
  add_asset: [false, true, false, true],
  app_view: [false, true, false, true],
  app_answer: [false, true, false, true],
  app_file: [true, false, true, false],
  app_open_in_browser: [false, false, true, true],
  app_document: [true, false, true, false],
};

/** The verbs a title may begin with. */
const VERBS = new Set(['Read', 'List', 'Create', 'Import', 'Change', 'Undo', 'Add', 'Look', 'Open', 'Show', 'Give', 'Take']);

/** The growth of each list, in characters of its JSON, from the titles and hints, at most: as measured, with a little room. */
const MAX_GROWTH = { plain: 1950, shown: 2850 };

async function lists(t: Parameters<typeof connected>[0]): Promise<{ plain: Tool[]; shown: Tool[] }> {
  const plain = await connected(t, { sweepPictures: false });
  const shown = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, sweepPictures: false });
  return { plain: (await plain.client.listTools()).tools, shown: (await shown.client.listTools()).tools };
}

function without(tool: Tool): Record<string, unknown> {
  const { title: _title, annotations: _annotations, ...rest } = tool;
  return rest;
}

test('the server gives a title, a description, its website and icons, and keeps its name', async (t) => {
  const c = await connected(t, { sweepPictures: false });
  const info = c.client.getServerVersion()!;
  assert.equal(info.name, 'oad-author');
  assert.equal(info.title, 'Open App Definition');
  assert.equal(info.websiteUrl, 'https://openappdefinition.org');
  assert.equal(typeof info.description, 'string');
  // One sentence, in a person's words: no technical name of a tool in it.
  assert.match(info.description!, /^[A-Z][^.]*\.$/);
  assert.doesNotMatch(info.description!, /_|oad-author/);
});

test('each icon is carried in its data: address and is a picture of the type and size it says', async (t) => {
  const c = await connected(t, { sweepPictures: false });
  const icons = c.client.getServerVersion()!.icons!;
  assert.deepEqual(icons.map((i) => [i.mimeType, i.sizes]), [['image/svg+xml', ['any']], ['image/png', ['64x64']], ['image/png', ['256x256']]]);
  for (const icon of icons) {
    const prefix = `data:${icon.mimeType};base64,`;
    assert.ok(icon.src.startsWith(prefix), `${icon.sizes} is carried whole`);
    const bytes = Buffer.from(icon.src.slice(prefix.length), 'base64');
    if (icon.mimeType === 'image/png') {
      const [size] = icon.sizes!;
      const side = Number(size!.split('x')[0]);
      assert.deepEqual(readPictureHeader(bytes), { type: 'image/png', width: side, height: side });
      assert.ok(bytes.length < 16_000, `the ${size} PNG is small`);
    } else {
      // The mark itself: a rounded square with a ring.
      const svg = bytes.toString('utf8');
      assert.equal(svg, readFileSync(new URL('../icon/mark.svg', import.meta.url), 'utf8'));
      assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32"><rect fill="#0f6e6e" width="32" height="32" rx="9"\/><circle cx="16" cy="16" r="7\.25" fill="none" stroke="#fff" stroke-width="3\.5"\/><\/svg>\n?$/);
    }
  }
});

test('every tool of both lists and of the page has a title of its own, in words, equal to its annotations title', async (t) => {
  const { plain, shown } = await lists(t);
  for (const [label, list] of [['plain', plain], ['shown', shown]] as const) {
    const titles = list.map((tool) => tool.title);
    assert.equal(new Set(titles).size, titles.length, `no two titles alike in the ${label} list`);
    for (const tool of list) {
      const title = tool.title!;
      assert.equal(typeof title, 'string', `${tool.name} has a title`);
      assert.ok(title.length > 0 && title.length <= MAX_TITLE_CHARS, `${tool.name}: "${title}" is at most ${MAX_TITLE_CHARS} characters`);
      assert.ok(VERBS.has(title.split(' ')[0]!), `${tool.name}: "${title}" begins with a verb`);
      // Sentence case, and no technical name in it.
      assert.doesNotMatch(title.slice(1), /[A-Z]/, `${tool.name}: "${title}" is in sentence case`);
      assert.doesNotMatch(title, /[_/:]/, `${tool.name}: "${title}" holds no technical name`);
      assert.equal(tool.annotations?.title, title, `${tool.name}: the annotations carry the same title`);
    }
  }
  // The same tool has the same title in both lists.
  for (const tool of plain) assert.equal(shown.find((s) => s.name === tool.name)?.title, tool.title);
});

test('every tool says what kind of thing it does, as the table here says', async (t) => {
  const { plain, shown } = await lists(t);
  assert.deepEqual(new Set(shown.map((tool) => tool.name)), new Set(Object.keys(HINTS)), 'the table names every tool and no other');
  for (const list of [plain, shown]) {
    for (const tool of list) {
      const [readOnlyHint, destructiveHint, idempotentHint, openWorldHint] = HINTS[tool.name]!;
      assert.deepEqual({ ...tool.annotations, title: undefined }, { title: undefined, readOnlyHint, destructiveHint, idempotentHint, openWorldHint }, tool.name);
    }
  }
});

test('the names of the tools and every description are as declared, and only the title and the hints are added', async (t) => {
  const { plain, shown } = await lists(t);
  assert.deepEqual(plain.map((tool) => tool.name), MODEL_TOOLS);
  assert.deepEqual(shown.map((tool) => tool.name), [...MODEL_TOOLS, ...PAGE_TOOL_NAMES]);
  const declared = DESCRIPTIONS as Record<string, string>;
  const shownDeclared = SHOWN_DESCRIPTIONS as Record<string, string | undefined>;
  for (const tool of plain) {
    assert.equal(tool.description, declared[tool.name]);
    assert.deepEqual(Object.keys(tool).sort(), ['annotations', 'description', 'inputSchema', 'name', 'title']);
  }
  for (const tool of shown) {
    const page = (PAGE_DESCRIPTIONS as Record<string, string>)[tool.name];
    assert.equal(tool.description, page ?? shownDeclared[tool.name] ?? declared[tool.name]);
    assert.deepEqual(Object.keys(tool).sort(), ['_meta', 'annotations', 'description', 'inputSchema', 'name', 'title']);
  }
  // Without the title and the hints, each tool is what the list gave before they were added.
  const plainTool = plain.find((tool) => tool.name === 'read_app')!;
  assert.deepEqual(without(plainTool), { name: 'read_app', description: declared['read_app'], inputSchema: plainTool.inputSchema });
});

test('the titles and the hints grow each list of tools by a bounded number of characters', async (t) => {
  const { plain, shown } = await lists(t);
  for (const [label, list] of [['plain', plain], ['shown', shown]] as const) {
    const grown = JSON.stringify(list).length - JSON.stringify(list.map(without)).length;
    assert.ok(grown > 0 && grown <= MAX_GROWTH[label], `the ${label} list grew by ${grown} characters, at most ${MAX_GROWTH[label]}`);
  }
});
