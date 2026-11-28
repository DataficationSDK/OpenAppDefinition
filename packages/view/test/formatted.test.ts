/**
 * Formatted text in the presenter: the reader of the subset (each construct,
 * the edges where prose must stay as it is, the bounds, hostile values and
 * its time), the text control's model (what the node carries, degraded
 * texts, bad props) and the text form.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMATTED_TEXT_LIMITS, readFormattedText, renderText, safeLinkAddress } from '../src/index.ts';
import type { FormattedBlock, FormattedRun, FormattedText } from '../src/index.ts';
import { find, open, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

const read = (s: string): FormattedText => readFormattedText(s, safeLinkAddress);
const blocks = (s: string): FormattedBlock[] => read(s).blocks;
const kinds = (s: string): string[] => blocks(s).map((b) => b.kind);
const runs = (s: string): FormattedRun[] => {
  const [b] = blocks(s);
  assert.ok(b !== undefined && 'runs' in b, `one block with runs from ${JSON.stringify(s)}`);
  return b.runs;
};
/** Runs as short words: `*x*` strong, `_x_` emphasis, `` `x` `` code, `[x](n)` a link to address n, `[x]()` words of a refused link. */
const look = (s: string): string =>
  runs(s)
    .map((r) => {
      let t = r.text;
      if (r.code) t = `\`${t}\``;
      if (r.emphasis) t = `_${t}_`;
      if (r.strong) t = `*${t}*`;
      if (r.link !== undefined) t = `[${t}](${r.link})`;
      return t;
    })
    .join('');

// Each construct

test('paragraphs are separated by blank lines, and a line break inside one is kept', () => {
  const b = blocks('One line\nand the next.\n\n\nA second paragraph.');
  assert.deepEqual(b, [
    { kind: 'paragraph', runs: [{ text: 'One line\nand the next.' }] },
    { kind: 'paragraph', runs: [{ text: 'A second paragraph.' }] },
  ]);
  assert.deepEqual(blocks('a\r\nb\rc'), [{ kind: 'paragraph', runs: [{ text: 'a\nb\nc' }] }], 'every kind of line end is a line end');
  assert.deepEqual(blocks('   spaced   \n  out'), [{ kind: 'paragraph', runs: [{ text: 'spaced\nout' }] }]);
});

test('strong, emphasis, code, links and addresses in a line', () => {
  assert.equal(look('a **strong** b *em* c _em_ d `code` e'), 'a *strong* b _em_ c _em_ d `code` e');
  assert.equal(look('***both***'), '*_both_*');
  assert.equal(look('**strong with *em* inside**'), '*strong with **_em_** inside*');
  assert.equal(look('`` a ` b ``'), '`a ` b`', 'a longer run of backticks holds a shorter one, and one space at each end is dropped');
  assert.equal(look('`**not strong**`'), '`**not strong**`', 'nothing is read inside code');
  assert.equal(look('see [the **guide**](https://example.com/guide) now'), 'see [the ](0)[*guide*](0) now');
  assert.deepEqual(read('[a](https://example.com/a_(b)) and <https://example.com/x>').links, ['https://example.com/a_(b)', 'https://example.com/x']);
  assert.equal(look('<mailto:team@example.com> or <tel:+15551234>'), '[mailto:team@example.com](0) or [tel:+15551234](1)');
  assert.equal(look('\\*not em\\* and \\`not code\\`'), '*not em* and `not code`', 'an escaped character is itself');
  assert.equal(look('[](https://example.com)'), '[https://example.com](0)', 'a link with no words shows its address');
});

test('headings of levels 1 to 3, deeper ones as 3, and no heading without a space', () => {
  assert.deepEqual(
    blocks('# One\n## Two\n### Three\n#### Four\n###### Six ##').map((b) => (b.kind === 'heading' ? `${b.level} ${b.runs[0]!.text}` : b.kind)),
    ['1 One', '2 Two', '3 Three', '3 Four', '3 Six'],
  );
  assert.deepEqual(kinds('#hashtag\n####### seven'), ['paragraph']);
  assert.equal(look('# C#'), 'C#');
});

test('lists with - or *, numbered lists, one level inside an item, and deeper levels drawn at the second', () => {
  const [list] = blocks('- one\n- two\n  - inner\n    - deeper\n      - deepest\n- three');
  assert.ok(list?.kind === 'list' && !list.ordered);
  assert.equal(list.items.length, 3);
  const inner = list.items[1]![1];
  assert.ok(inner?.kind === 'list');
  assert.deepEqual(inner.items.map((i) => (i[0] as { runs: FormattedRun[] }).runs[0]!.text), ['inner', 'deeper', 'deepest']);
  assert.ok(inner.items.every((i) => i.every((b) => b.kind !== 'list')), 'nothing is drawn deeper than the second level');
  const [numbered] = blocks('3. three\n4. four\n   with more\n\n5. five');
  assert.ok(numbered?.kind === 'list' && numbered.ordered);
  assert.equal(numbered.start, 3);
  assert.equal(numbered.items.length, 3, 'a blank line between items keeps the list');
  assert.deepEqual(numbered.items[1], [{ kind: 'paragraph', runs: [{ text: 'four\nwith more' }] }]);
  assert.deepEqual(kinds('* a\n* b\n- c'), ['list', 'list'], 'another marker starts another list');
  assert.deepEqual(kinds('1. a\n  - b'), ['list']);
  assert.ok((blocks('1. a\n  - b')[0] as { items: FormattedBlock[][] }).items[0]![1]!.kind === 'list', 'two spaces are enough under a numbered item');
});

test('a fenced block of code, a quotation, a rule and a table', () => {
  assert.deepEqual(blocks('```js\nlet a = 1;\n  indented **not strong**\n```\nafter'), [
    { kind: 'code', text: 'let a = 1;\n  indented **not strong**' },
    { kind: 'paragraph', runs: [{ text: 'after' }] },
  ]);
  assert.deepEqual(blocks('```\nnever closed\nstill code'), [{ kind: 'code', text: 'never closed\nstill code' }]);
  assert.deepEqual(blocks('> said **this**\n> and\n>\n> more'), [
    { kind: 'quote', blocks: [{ kind: 'paragraph', runs: [{ text: 'said ' }, { text: 'this', strong: true }, { text: '\nand' }] }, { kind: 'paragraph', runs: [{ text: 'more' }] }] },
  ]);
  assert.deepEqual(kinds('a\n---\n***\n_ _ _'), ['paragraph', 'rule', 'rule', 'rule']);
  const [table] = blocks('| Name | Cost | Note |\n| :--- | ---: | :-: |\n| `a|b` | 2 | x \\| y |\n| short |\n| a | b | c | extra |');
  assert.ok(table?.kind === 'table');
  assert.deepEqual(table.align, ['start', 'end', 'center']);
  assert.deepEqual(table.header.map((c) => c[0]!.text), ['Name', 'Cost', 'Note']);
  assert.deepEqual(table.rows.map((r) => r.map((c) => c.map((x) => x.text).join(''))), [['a|b', '2', 'x | y'], ['short', '', ''], ['a', 'b', 'c']]);
  assert.equal(table.rows[0]![0]![0]!.code, true, 'a pipe inside code does not divide cells');
  assert.deepEqual(kinds('Before\n| a | b |\n| - | - |\n| 1 | 2 |\nAfter'), ['paragraph', 'table', 'paragraph'], 'a table ends a paragraph, and a line without a pipe ends the table');
  assert.deepEqual(kinds('| a | b |\n| - |'), ['paragraph'], 'a header and dashes of different widths are no table');
});

test('the example in the specification reads as it says', () => {
  const b = blocks('## Trip\nWe fly on **Friday**; the code is `LX 1234`.\n1. Pack\n2. Leave\n> Gates close early.\n| Day | Cost |\n| --- | ---: |\n| Friday | 240 |\nDetails at [the airline](https://example.com/flights).');
  assert.deepEqual(b.map((x) => x.kind), ['heading', 'paragraph', 'list', 'quote', 'table', 'paragraph']);
});

// Edges where prose stays as it is

test('ordinary prose passes through unchanged', () => {
  const prose = [
    'Prices marked * include tax, and 5 * 3 = 15.',
    '2*3*4 is 24, 2**10 is 1024.',
    'Use snake_case_names, __init__ and file_name_v2.txt.',
    'Temperatures fall to -5 overnight; -10 is possible.',
    'See the notes [in the margin] (page 4) and [this].',
    'Tag it #urgent, or call #1.',
    'The ratio is 3:2 > 1 and a < b.',
    '1.5 million people, in 2024.',
    'Use a pipe | to divide, and a backtick ` alone.',
    'An address in words: https://example.com/page.',
    'Footnote[^1] and a task [ ] here.',
    '** not strong ** and * not em *',
  ];
  for (const p of prose) assert.deepEqual(blocks(p), [{ kind: 'paragraph', runs: [{ text: p }] }], p);
});

test('strong may sit inside words in text without spaces, but single emphasis never does', () => {
  assert.equal(look('中文**粗体**中文'), '中文*粗体*中文');
  assert.equal(look('a*b*c'), 'a*b*c');
  assert.equal(look('**API**s'), '**API**s', 'strong between two ASCII letters stays as it is');
  assert.equal(look('**Note:** read'), '*Note:* read');
  assert.equal(look('*a **b* c**'), '_a **b_ c**', 'a closer pairs with the nearest open run of its kind, and runs opened between stay characters');
  assert.equal(look('****four****'), '****four****');
});

test('HTML, images, entities, reference links and other markup are shown as their characters', () => {
  for (const s of ['<script>alert(1)</script>', '<b onclick="x()">bold</b>', '&lt;b&gt; &amp; &#x3C;', '![a picture](https://example.com/p.png)', '[ref][1]', '[1]: https://example.com', '- [ ] task'.slice(2), '~~gone~~', '<img src=x onerror=alert(1)>']) {
    const t = read(s);
    assert.deepEqual(t.blocks, [{ kind: 'paragraph', runs: [{ text: s }] }], s);
    assert.deepEqual(t.links, [], s);
  }
  assert.deepEqual(kinds('    indented code\n~~~\nfence\n~~~\n+ plus\n1) paren\nTitle\n==='), ['paragraph']);
});

test('a link whose address the link rules refuse keeps its words as text, and never becomes a link', () => {
  for (const address of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '/relative', '#view', 'https://exa mple.com']) {
    const t = read(`[words](${address})`);
    assert.deepEqual(t.links, [], address);
    const shown = t.blocks.flatMap((b) => ('runs' in b ? b.runs : []));
    assert.ok(shown.every((r) => r.link === undefined), address);
  }
  assert.equal(look('[click](javascript:alert(1))'), 'click', 'the words alone');
  assert.equal(look('<javascript:alert(1)>'), '<javascript:alert(1)>', 'an address in angle brackets of another kind is characters');
  assert.equal(read('[https://bank.example](https://other.example/x)').links[0], 'https://other.example/x', 'the address kept is the one the link leads to, whatever its words say');
});

// Bounds and time

test('the bounds are named constants, and what lies beyond each is counted', () => {
  assert.deepEqual(FORMATTED_TEXT_LIMITS, { characters: 20_000, blocks: 500, nesting: 5, tableRows: 100, tableColumns: 12 });
  const long = read('a'.repeat(20_010));
  assert.equal(long.leftOut.characters, 10);
  assert.equal((long.blocks[0] as { runs: FormattedRun[] }).runs[0]!.text.length, 20_000);
  assert.equal(read(`${'a'.repeat(19_999)}😀b`).leftOut.characters, 3, 'a character is never cut in two');
  const many = read('p\n\n'.repeat(600));
  assert.equal(many.blocks.length, 500);
  assert.equal(many.leftOut.blocks, 100);
  const wide = read(`${'| h '.repeat(15)}|\n${'| - '.repeat(15)}|\n${`${'| c '.repeat(15)}|\n`.repeat(105)}`);
  const table = wide.blocks[0];
  assert.ok(table?.kind === 'table');
  assert.equal(table.header.length, 12);
  assert.equal(table.rows.length, 100);
  assert.deepEqual([wide.leftOut.rows, wide.leftOut.columns], [5, 3]);
  const deep = read(`${'> '.repeat(8)}deep`);
  assert.equal(deep.leftOut.nesting, 1);
  let quote: FormattedBlock | undefined = deep.blocks[0];
  let depth = 0;
  while (quote?.kind === 'quote') {
    depth++;
    quote = quote.blocks[0];
  }
  assert.equal(depth, 5);
  assert.deepEqual(quote, { kind: 'paragraph', runs: [{ text: '> > > deep' }] }, 'deeper markers are characters');
  const lists = read(`${'- '.repeat(8)}deep`);
  assert.equal(lists.leftOut.nesting, 1);
  assert.ok(JSON.stringify(lists.blocks).includes('"text":"- - - deep"'), 'list markers deeper than the bound are characters');
});

test('hostile values are read in linear time and never throw', () => {
  const big = { ...FORMATTED_TEXT_LIMITS, characters: 1_000_000, blocks: 1_000_000 };
  const n = 200_000;
  const hostile: Record<string, string> = {
    'open strong': '**a '.repeat(n / 4),
    'open emphasis': '*a _b '.repeat(n / 6),
    'crossing runs': '*a **b ***c _d '.repeat(n / 15),
    brackets: '['.repeat(n),
    'brackets and parens': '[a](b '.repeat(n / 6),
    'link scans': `${'[a]('.repeat(n / 4)}`,
    'backtick runs': Array.from({ length: 600 }, (_, i) => '`'.repeat(i + 1)).join(' ').slice(0, n),
    'angle brackets': '<https://a '.repeat(n / 11),
    'nested quotes': `${'>'.repeat(n)} x`,
    'nested lists': `${'- '.repeat(n / 2)}x`,
    'list lines': '- a\n  - b\n    - c\n'.repeat(n / 20),
    'table rows': `| a | b |\n|---|---|\n${'| `x | y` | \\| |\n'.repeat(n / 16)}`,
    'escapes': '\\*'.repeat(n / 2),
    'fences': '```\n'.repeat(n / 4),
    'headings': '###### #\n'.repeat(n / 9),
  };
  const times: string[] = [];
  for (const [name, value] of Object.entries(hostile)) {
    const started = performance.now();
    const t = readFormattedText(value, safeLinkAddress, big);
    const took = performance.now() - started;
    times.push(`${name} ${took.toFixed(0)} ms`);
    assert.ok(Array.isArray(t.blocks), name);
    assert.ok(took < 1500, `${name} took ${took.toFixed(0)} ms for ${value.length} characters`);
  }
  // With its own bound, a hostile value is cut first and read at once.
  const started = performance.now();
  for (const value of Object.values(hostile)) read(value);
  assert.ok(performance.now() - started < 1000);
  for (const value of [undefined, null, 5, {}, '\u0000‮\ud800', '\t\t- a\n\t> b']) assert.doesNotThrow(() => readFormattedText(value as unknown as string, safeLinkAddress));
  if (process.env['OAD_SHOW_TIMES'] === '1') console.log(times.join('\n'));
});

// The model of the control

function textDef(props: Rec): unknown {
  return viewDef({ control: 'core:text', id: 't', props });
}

test('a markdown text carries its blocks and links for painters; a plain text carries nothing new', async () => {
  const { session } = await open(textDef({ value: '# Hi\nSee [the guide](https://example.com/guide).', format: 'markdown' }));
  const t = find(session.current(), 't');
  const d = t.display as Rec;
  assert.equal(d['format'], 'markdown');
  assert.deepEqual((d['blocks'] as Rec[]).map((b) => b['kind']), ['heading', 'paragraph']);
  assert.deepEqual(d['links'], ['https://example.com/guide']);
  assert.equal(t.accessibility.role, 'paragraph');
  assert.equal(t.accessibility.label, null);
  assert.deepEqual(t.events, []);
  assert.deepEqual(t.degraded, []);
  const plain = await open(textDef({ value: '# Hi **there**' }));
  const p = find(plain.session.current(), 't');
  assert.equal(p.display, null);
  assert.equal(p.props['format'], 'plain');
  assert.equal(p.accessibility.role, 'paragraph');
});

test('an unknown format or a value that is not text is handled as a bad prop is elsewhere', async () => {
  const anyState = { state: { f: { type: 'any', initial: 'html', description: 'A format.' }, n: { type: 'any', initial: 42, description: 'A number.' } } };
  const unknown = await open(viewDef({ control: 'core:text', id: 't', props: { value: '**x**', format: '=state.f' } }, anyState));
  const surface = unknown.session.current();
  const t = find(surface, 't');
  assert.equal(t.props['format'], 'plain');
  assert.equal(t.display, null);
  assert.ok(surface.diagnostics.some((x) => x.code === 'view.prop' && /format/.test(x.message)));
  const notText = await open(viewDef({ control: 'core:text', id: 't', props: { value: '=state.n', format: 'markdown' } }, anyState));
  const n = notText.session.current();
  assert.ok(n.diagnostics.some((x) => x.code === 'view.prop' && /value/.test(x.message)));
  assert.ok(!JSON.stringify(n).includes('"blocks"'), 'nothing is read from a value that is not text');
});

test('a text beyond the bounds is reported as degraded, with a view diagnostic, and says how', async () => {
  const { session } = await open(textDef({ value: `${'word '.repeat(4100)}`, format: 'markdown' }));
  const surface = session.current();
  const t = find(surface, 't');
  assert.deepEqual(t.degraded, ['the text is longer than 20000 characters; the rest is not shown']);
  assert.equal(((t.display as Rec)['leftOut'] as Rec)['characters'], 500);
  assert.ok(surface.diagnostics.some((x) => x.code === 'view.limit' && /20000 characters/.test(x.message)));
});

// The text form

test('the text form prints a formatted text by its structure, without the markup, in bounded lines', async () => {
  const value = '## Trip\nWe fly on **Friday**; see [the airline](https://example.com/flights).\n\n1. Pack\n2. Leave\n   - early\n\n> Gates close **early**.\n\n```\nlet a = 1;\n```\n\n---\n\n| Day | Cost |\n| --- | --- |\n| Friday | 240 |';
  const { session } = await open(textDef({ value, format: 'markdown' }));
  const out = renderText(session.current());
  const lines = out.split('\n');
  const at = lines.findIndex((l) => l.includes('paragraph (text) markdown'));
  assert.ok(at >= 0, out);
  assert.deepEqual(lines.slice(at + 1, at + 12).map((l) => l.trim()), [
    'heading 2: "Trip"',
    '"We fly on Friday; see the airline." [link "the airline": "https://example.com/flights"]',
    '1. "Pack"',
    '2. "Leave"',
    '- "early"',
    'quote:',
    '"Gates close early."',
    'code "let a = 1;"',
    'rule',
    'table of 1 row, columns: "Day" | "Cost"',
    'row: "Friday" | "240"',
  ]);
  assert.ok(!out.includes('**') && !out.includes('```'), 'no markup is printed');
  const long = await open(textDef({ value: Array.from({ length: 80 }, (_, i) => `- item ${i}`).join('\n'), format: 'markdown' }));
  const printed = renderText(long.session.current()).split('\n');
  assert.ok(printed.some((l) => l.trim() === 'and 40 more lines'));
  assert.ok(printed.length < 60);
});

test('an address that names a user before its host is never a link', () => {
  for (const url of ['https://bank.example@evil.example/', 'https://user:pw@evil.example/', 'http://user:pass@example.com@other.example/', 'https://@evil.example/']) {
    assert.equal(safeLinkAddress(url), false, url);
    const t = read(`[the bank](${url})`);
    assert.deepEqual(t.links, [], url);
    assert.deepEqual(t.blocks, [{ kind: 'paragraph', runs: [{ text: 'the bank' }] }], url);
  }
  for (const url of ['https://example.com/@handle', 'https://example.com/?to=a@b.example', 'mailto:a@b.example']) assert.equal(safeLinkAddress(url), true, url);
});
