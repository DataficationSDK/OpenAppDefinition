// A plain core:text whose literal value is plainly written in Markdown is
// told, since a host shows it with its markup; prose with a lone asterisk, a
// minus sign or brackets is not, nor a formatted text or a computed value.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, check } from '../src/index.ts';
import { markdownIn } from '../src/check.ts';
import { CORE_CATALOG_DIRECTORY } from '../src/node.ts';

type Doc = Record<string, unknown>;

const core = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'), 'utf8')) as Doc;
const registry = new MemoryRegistry().add(core as never);

function app(texts: Doc[]): Doc {
  return {
    oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { reply: { type: 'string', initial: '**hi**' } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:stack', children: texts } } } } },
  };
}

const text = (value: string, format?: string): Doc => ({ control: 'core:text', props: { value, ...(format === undefined ? {} : { format }) } });

function warned(values: Doc[]): string[] {
  return check(app(values), registry).diagnostics.filter((d) => d.code === 'prop.markdownInPlainText').map((d) => `${d.severity} ${d.pointer}`);
}

test('a plain text written in Markdown is warned about at its value, once per text', () => {
  const values = ['Sales are **up** this week.', 'Read [the guide](https://example.com/guide).', '# Weekly report\nAll good.', 'Bring:\n- a coat\n- shoes', 'Mail [us](mailto:team@example.com).', '==**escaped**, still literal'];
  assert.deepEqual(warned(values.map((v) => text(v))), values.map((_, i) => `warning /surfaces/visual/views/home/body/children/${i}/props/value`));
  assert.deepEqual(warned([text('Sales are **up**.', 'plain')]), ['warning /surfaces/visual/views/home/body/children/0/props/value']);
  const [d] = check(app([text('Sales are **up**.')]), registry).diagnostics.filter((x) => x.code === 'prop.markdownInPlainText');
  assert.match(d!.message, /written in Markdown \(words between \*\*\).*"format": "markdown"/);
});

test('prose with a lone asterisk, a minus sign, brackets or a hash is not warned about', () => {
  const prose = [
    'Prices marked * include tax.',
    '5 * 3 = 15, and 2**10 is 1024.',
    'Temperatures fall to -5 overnight.',
    '- one line that starts with a dash',
    'See the notes [in the margin] (page 4).',
    'Tag it #urgent or ##later.',
    '#1 on the list',
    'A link written plainly: https://example.com/page',
    'Use snake_case_names and __init__.',
    '** spaced **',
    '[words](relative/path) and [x](#section)',
    '2**10 and 3**4 are powers of two and three.',
    '-5 at night\n-8 by morning',
  ];
  assert.deepEqual(warned(prose.map((v) => text(v))), []);
});

test('a formatted text and a computed value are not judged', () => {
  assert.deepEqual(warned([text('Sales are **up**.', 'markdown'), text('=state.reply'), text('=`**${state.reply}**`')]), []);
});

test('markdownIn names what it found, and stays quick on long values', () => {
  assert.equal(markdownIn('a **b** c'), 'words between **');
  assert.equal(markdownIn('**x**'), 'words between **');
  assert.equal(markdownIn('see [a](https://e.com)'), 'a link written [words](address)');
  assert.equal(markdownIn('## Part'), 'a line that starts with #');
  assert.equal(markdownIn('- a\n- b'), 'lines that start with - ');
  assert.equal(markdownIn('- a\nb'), undefined);
  const started = performance.now();
  for (const hostile of ['**'.repeat(50_000), `**a${' '.repeat(100_000)}`, `[${'a'.repeat(100_000)}`, '- \n'.repeat(30_000), `${'[a]('.repeat(25_000)}`]) markdownIn(hostile);
  assert.ok(performance.now() - started < 1000);
});
