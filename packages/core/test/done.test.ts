/**
 * An action's `done` message (core.md section 8, "Saying it was done") as
 * the checks see it: typed and scoped as `confirm`'s message is, with
 * `output` as well, and a warning for a literal message longer than a host
 * shows on one line.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DONE_MAX_CHARS, MemoryRegistry, check, doneMessageText, expressionSites, oneLineMessage } from '../src/index.ts';
import type { Definition } from '../src/index.ts';

const registry = new MemoryRegistry();

function app(actions: Record<string, unknown>): Definition {
  return {
    oad: '0.2',
    id: 'com.example.done',
    version: '1.0.0',
    meta: { name: 'Done', description: 'Says what it did.' },
    types: { Note: { type: 'object', required: ['text'], properties: { text: { type: 'string' } }, additionalProperties: false } },
    state: { notes: { type: 'Note[]', initial: [] } },
    actions,
  } as unknown as Definition;
}

const codes = (d: Definition): string[] => check(d, registry).diagnostics.map((x) => `${x.severity} ${x.code} ${x.pointer}`);

const save = (message: unknown, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  save: { description: 'Save.', input: { text: { type: 'string' } }, output: 'Note', done: { message }, steps: [{ return: { text: '=input.text' } }], ...more },
});

test('the message sees the base roots, input and output, typed; a step\'s effects are not allowed in it', () => {
  assert.deepEqual(codes(app(save('=`Saved ${output.text} for ${user.name}, ${size(state.notes)} in all, ${input.text}.`'))), []);
  const site = expressionSites(check(app(save('=output.text')), registry).linked!).find((s) => s.pointer === '/actions/save/done/message');
  assert.deepEqual([...site!.roots].sort(), ['capabilities', 'env', 'flows', 'grants', 'input', 'output', 'parts', 'sources', 'state', 'user']);
  assert.equal(site!.effects, false);
  assert.equal(site!.questions, true, 'can may be asked: it evaluates no guard of its own action');
  assert.deepEqual(codes(app(save('=output.title'))), ['error expression.unknownMember /actions/save/done/message']);
  assert.deepEqual(codes(app(save('=output.text + 1'))), ['error expression.typeMismatch /actions/save/done/message']);
  assert.deepEqual(codes(app(save('=input.title'))), ['error reference.unknownInput /actions/save/done/message']);
  assert.deepEqual(codes(app(save('=event.x'))), ['error expression.unknownRoot /actions/save/done/message']);
  assert.deepEqual(codes(app(save('=uuid()'))), ['error expression.effectNotAllowed /actions/save/done/message']);
  // Without a declared output, the output of an action with no return is null, and with one it is not known.
  assert.deepEqual(codes(app({ tidy: { description: 'Tidy.', done: { message: '=output == null ? "Nothing to tidy." : "Tidied."' }, steps: [] } })), []);
});

test('output is a root of the done message only', () => {
  assert.deepEqual(codes(app({ ...save('Saved.'), other: { description: 'Other.', require: [{ that: 'output != null', message: 'x' }], steps: [] } })), ['error expression.unknownRoot /actions/other/require/0/that']);
});

test('a literal message longer than a host shows, once cleaned to one line, is a warning; an expression is not measured', () => {
  const at = '/actions/save/done/message';
  const exactly = 'x'.repeat(DONE_MAX_CHARS);
  assert.deepEqual(codes(app(save(exactly))), []);
  assert.deepEqual(codes(app(save(`${exactly}y`))), [`warning action.doneTooLong ${at}`]);
  // Runs of white space count as one, as a host shows them; the escape of a leading = is not counted.
  assert.deepEqual(codes(app(save(`  ${'word  \n '.repeat(39)}word.  `))), []);
  assert.deepEqual(codes(app(save(`==${'x'.repeat(DONE_MAX_CHARS - 1)}`))), []);
  assert.deepEqual(codes(app(save(`=\`${'x'.repeat(300)}\``))), []);
});

// The same rows stand in every package that cleans app text.
test('a done message keeps the joiners of Persian and joined emoji, and loses the direction marks and isolates', () => {
  const persian = 'می\u200cخواهم';
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  assert.equal(oneLineMessage(persian), persian);
  assert.equal(oneLineMessage(family), family);
  assert.equal(oneLineMessage('\u200f555 123 4567'), '555 123 4567');
  assert.equal(oneLineMessage('a\u200eb\u061cc\u2068d\u2069e\u202ef'), 'abcdef');
  assert.equal(oneLineMessage('a\u200bb\u2060c\ufeffd'), 'abcd');
});

test('a host cleans a message to one line of plain text and cuts it at 200 characters with an ellipsis', () => {
  assert.equal(oneLineMessage('  Saved.\n\tAll  good. '), 'Saved. All good.');
  assert.equal(oneLineMessage('\u202eSaved\u200b.'), 'Saved.');
  assert.equal(oneLineMessage(' \n '), undefined);
  assert.equal(oneLineMessage(42), undefined);
  const cut = doneMessageText('é'.repeat(250))!;
  assert.equal([...cut].length, DONE_MAX_CHARS);
  assert.ok(cut.endsWith('…'));
  assert.equal(doneMessageText('Saved.'), 'Saved.');
});
