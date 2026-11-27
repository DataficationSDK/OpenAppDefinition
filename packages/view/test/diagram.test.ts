/**
 * The diagram control in the presenter: bad data is left out with a view
 * diagnostic and never drawn wrong, what lies beyond the bounds is counted
 * and the node reported as degraded, pressing a box selects it and pressing
 * it again clears it (written through a binding, or kept by the view), and
 * the text outline prints groups, boxes, connections, the selection and the
 * highlight.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_LIMITS, renderText } from '../src/index.ts';
import type { ViewNode } from '../src/index.ts';
import { code, find, open, state, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

function diagram(props: Rec, extra: Rec = {}): Rec {
  return { control: 'core:diagram', id: 'd', props: { label: 'How it fits', ...props }, ...extra };
}

const props = (n: ViewNode): Rec => n.props as Rec;
const ids = (list: unknown): unknown[] => (Array.isArray(list) ? list.map((x) => (x as Rec)['id'] ?? `${(x as Rec)['from']}>${(x as Rec)['to']}`) : []);

test('bad data is left out with a diagnostic: a repeated box, a connection to a missing box, an unknown group, a highlight that names nothing, a selection of no box', async () => {
  const { session } = await open(
    viewDef(
      diagram({
        groups: [{ id: 'front', label: 'Front' }, { id: 'front', label: 'Again' }],
        boxes: [
          { id: 'web', label: 'Web', group: 'front' },
          { id: 'api', label: 'API', group: 'nowhere' },
          { id: 'web', label: 'Web again' },
          { id: 'db', label: 'Orders', kind: 'store' },
        ],
        connections: [
          { from: 'web', to: 'api', id: 'c1' },
          { from: 'api', to: 'ghost' },
          { from: 'api', to: 'db', id: 'c1' },
        ],
        highlight: ['web', 'c1', 'nothing'],
        selected: 'ghost',
      }),
    ),
  );
  const surface = session.current();
  const d = find(surface, 'd');
  assert.deepEqual(ids(props(d)['boxes']), ['web', 'api', 'db'], 'the second box with the id web is left out');
  assert.equal((props(d)['boxes'] as Rec[])[1]!['group'], undefined, 'a box that names a group the diagram does not have is drawn without one');
  assert.deepEqual(ids(props(d)['groups']), ['front']);
  assert.deepEqual(ids(props(d)['connections']), ['c1', 'api>db'], 'the connection to a missing box is left out, and the repeated connection id is dropped');
  assert.deepEqual(props(d)['highlight'], ['web', 'c1']);
  assert.equal(props(d)['selected'], null);
  const said = surface.diagnostics.map((x) => `${x.code}: ${x.message}`);
  for (const words of [/view\.key: 1 box repeats the id of an earlier box/, /view\.prop: 1 box names a group the diagram does not have/, /view\.prop: 1 connection names a box the diagram does not have/, /view\.key: 1 connection repeats the id of an earlier connection/, /view\.prop: 1 id in highlight names no box or connection/, /view\.prop: selected names no box/, /view\.key: 1 group repeats the id/]) {
    assert.ok(said.some((s) => words.test(s)), `expected a diagnostic matching ${words}, got ${said.join(' | ')}`);
  }
  assert.deepEqual(d.degraded, [], 'bad data is said, not counted as degraded');
});

test('beyond 60 boxes, 120 connections and 12 groups the rest is left out, counted, and the diagram is reported as degraded', async () => {
  const groups = Array.from({ length: 14 }, (_, i) => ({ id: `g${i}`, label: `Group ${i}` }));
  const boxes = Array.from({ length: 70 }, (_, i) => ({ id: `b${i}`, label: `Box ${i}`, group: `g${i % 14}` }));
  const connections = [...Array.from({ length: 69 }, (_, i) => ({ from: `b${i}`, to: `b${i + 1}` })), ...Array.from({ length: 69 }, (_, i) => ({ from: `b${i + 1}`, to: `b${i}` }))];
  const { session } = await open(viewDef(diagram({ groups, boxes, connections })));
  const surface = session.current();
  const d = find(surface, 'd');
  assert.equal((props(d)['boxes'] as unknown[]).length, DIAGRAM_LIMITS.boxes);
  assert.equal((props(d)['groups'] as unknown[]).length, DIAGRAM_LIMITS.groups);
  // Connections between the first 60 boxes: 59 each way, 118 in all, within the bound; the 20 others touch a box left out.
  assert.equal((props(d)['connections'] as unknown[]).length, 118);
  assert.deepEqual((d.display as Rec)['leftOut'], { boxes: 10, connections: 20, groups: 2 });
  assert.equal(d.degraded.length, 1);
  assert.match(d.degraded[0]!, /^10 boxes, 20 connections and 2 groups are not shown: a diagram shows at most 60 boxes, 120 connections and 12 groups$/);
  assert.ok(!surface.diagnostics.some((x) => x.code === 'view.prop'), 'boxes of a group beyond the bounds are not said to name a missing group');
  assert.ok(surface.diagnostics.some((x) => x.code === 'view.limit'));
  // 130 connections between kept boxes: the first 120 are drawn.
  const many = Array.from({ length: 130 }, (_, i) => ({ from: `b${i % 10}`, to: `b${(i + 1) % 10}` }));
  const again = await open(viewDef(diagram({ boxes: boxes.slice(0, 10).map(({ group: _g, ...b }) => b), connections: many })));
  const e = find(again.session.current(), 'd');
  assert.equal((props(e)['connections'] as unknown[]).length, 120);
  assert.deepEqual((e.display as Rec)['leftOut'], { boxes: 0, connections: 10, groups: 0 });
});

test('pressing a box selects it and pressing it again clears it, through a binding; the payload carries the box as the app passed it', async () => {
  const boxes = [{ id: 'web', label: 'Web' }, { id: 'api', label: 'API', detail: 'Node.js' }];
  const { app, session } = await open(
    viewDef(diagram({ boxes, connections: [{ from: 'web', to: 'api' }] }, { bind: { selected: 'state.picked' }, on: { select: { set: 'state.last', to: '=event' } } }), {
      state: { picked: { type: 'string?', initial: null, description: 'The box picked.' }, last: { type: 'any', initial: null, description: 'The last event.' } },
    }),
  );
  let d = find(session.current(), 'd');
  assert.ok(d.events.includes('select'));
  assert.equal(d.writable['selected'], undefined, 'a painter never writes the selection itself');
  assert.equal(d.accessibility.role, 'figure');
  assert.equal(d.accessibility.label, 'How it fits');
  assert.equal(code(await session.event(d.key, 'select', { id: 'api' })), 'ok');
  assert.equal(state(app)['picked'], 'api');
  assert.deepEqual(state(app)['last'], { box: { id: 'api', label: 'API', detail: 'Node.js' }, selected: 'api' });
  d = find(session.current(), 'd');
  assert.equal(props(d)['selected'], 'api');
  assert.equal(code(await session.event(d.key, 'select', { id: 'api' })), 'ok');
  assert.equal(state(app)['picked'], null, 'pressing the selected box again clears the selection');
  assert.equal(code(await session.event(d.key, 'select', { id: 'web' })), 'ok');
  assert.equal(code(await session.event(d.key, 'select', { id: null })), 'ok');
  assert.equal(state(app)['picked'], null, 'pressing empty space clears it');
  assert.deepEqual(state(app)['last'], { box: null, selected: null });
  assert.equal(code(await session.event(d.key, 'select', { id: 'ghost' })), 'action.invalidInput');
  assert.equal(code(await session.input(d.key, 'selected', 'web')), 'action.forbidden');
});

test('without a binding the view keeps the selection', async () => {
  const { session } = await open(viewDef(diagram({ boxes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] })));
  let d = find(session.current(), 'd');
  assert.equal(code(await session.event(d.key, 'select', { id: 'b' })), 'ok');
  d = find(session.current(), 'd');
  assert.equal(props(d)['selected'], 'b');
});

test('the outline prints groups, boxes with their details, connections as A to B: label, the selection and the highlight', async () => {
  const { session } = await open(
    viewDef(
      diagram({
        summary: 'Step 2 of 3.',
        groups: [{ id: 'front', label: 'Front end' }, { id: 'back', label: 'Back end' }],
        boxes: [
          { id: 'buyer', label: 'Buyer', kind: 'person' },
          { id: 'web', label: 'Web shop', detail: 'Next.js', group: 'front' },
          { id: 'api', label: 'Orders API', group: 'back' },
          { id: 'db', label: 'Orders', detail: 'PostgreSQL', group: 'back', kind: 'store' },
        ],
        connections: [
          { from: 'buyer', to: 'web', label: 'buys' },
          { from: 'web', to: 'api', label: 'REST', id: 'rest', arrows: 'both' },
          { from: 'api', to: 'db', style: 'dashed' },
        ],
        selected: 'api',
        highlight: ['web', 'rest'],
      }),
    ),
  );
  const text = renderText(session.current());
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith('- figure (diagram) "How it fits"'));
  assert.ok(at >= 0, text);
  assert.equal(lines[at], '- figure (diagram) "How it fits" 4 box(es), 3 connection(s), 2 group(s) selected "Orders API" highlight "Web shop", "Web shop" to "Orders API" "Step 2 of 3."');
  assert.deepEqual(lines.slice(at + 1, at + 12), [
    '  group "Front end":',
    '    box "Web shop": "Next.js"',
    '  group "Back end":',
    '    box "Orders API"',
    '    box "Orders" (store): "PostgreSQL"',
    '  no group:',
    '    box "Buyer" (person)',
    '  "Buyer" to "Web shop": "buys"',
    '  "Web shop" to "Orders API": "REST" (both ways)',
    '  "Orders API" to "Orders" (dashed)',
    '',
  ]);
});

test('the outline keeps to its bounds: at most 50 boxes and 50 connections, then how many more', async () => {
  const boxes = Array.from({ length: 55 }, (_, i) => ({ id: `b${i}`, label: `Box ${i}` }));
  const connections = Array.from({ length: 54 }, (_, i) => ({ from: `b${i}`, to: `b${i + 1}` }));
  const { session } = await open(viewDef(diagram({ boxes, connections })));
  const text = renderText(session.current());
  assert.equal((text.match(/^ {2}box /gm) ?? []).length, 50);
  assert.match(text, /^ {2}and 5 more box\(es\)$/m);
  assert.equal((text.match(/^ {2}"Box \d+" to /gm) ?? []).length, 50);
  assert.match(text, /^ {2}and 4 more connection\(s\)$/m);
});

test('a diagram takes actions as the other controls with a title do: resolved once, and named right under it in the outline, before its boxes', async () => {
  const { session } = await open(
    viewDef(
      diagram(
        { boxes: [{ id: 'web', label: 'Web shop' }, { id: 'api', label: 'Orders API' }], connections: [{ from: 'web', to: 'api' }] },
        { slots: { actions: { control: 'core:button', props: { label: 'Export', icon: 'download', iconOnly: true } } } },
      ),
    ),
  );
  const node = find(session.current(), 'd');
  assert.equal(node.slots['actions']?.length, 1);
  assert.equal(node.slots['actions']?.[0]?.nodes[0]?.control, 'org.openappdefinition.core:button');
  const lines = renderText(session.current()).split('\n');
  const at = lines.findIndex((l) => l.startsWith('- figure (diagram) "How it fits"'));
  assert.ok(at >= 0);
  assert.match(lines[at + 1]!, /^ {2}actions: button \(button\) "Export" icon download icon only/);
  assert.equal(lines[at + 2], '  box "Web shop"');
});
