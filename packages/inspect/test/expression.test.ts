import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describeExpression, describeSteps, describeValue, renderText } from '../src/index.ts';
import type { ExpressionContext } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

function says(source: string, expected: string, context: ExpressionContext = {}): void {
  assert.equal(describeExpression(source, context), expected, source);
}

const action: ExpressionContext = { input: 'action' };
const condition: ExpressionContext = { condition: true };

test('typical comparisons, totals and role checks read naturally', () => {
  says('state.saved >= state.goal', 'saved is at least goal');
  says('sum(state.deposits.map(d, d.amount))', 'the sum of amount for each of deposits');
  says("'manager' in user.roles", 'the user has the manager role');
});

test('comparisons', () => {
  says('state.a == state.b', 'whether a is b', { condition: false });
  says('state.a == state.b', 'a is b');
  says('state.a == state.b', 'a is b', condition);
  says('state.a != 3', 'a is not 3', condition);
  says('state.a < 3', 'a is less than 3', condition);
  says('state.a <= 3', 'a is at most 3', condition);
  says('state.a > 3', 'a is more than 3', condition);
  says('state.a >= 3', 'a is at least 3', condition);
  says('state.a == null', 'a is not set', condition);
  says('state.a != null', 'a is set', condition);
  says('default(input.by, null) == null', 'the by given is not set', { ...action, ...condition });
  says('state.flag == true', 'flag is true', condition);
  says('state.flag == false', 'flag is false', condition);
  says("input.by > env.today", "the by given is after today's date", { ...action, ...condition });
  says("state.d <= '2024-01-01'", 'd is on or before “2024-01-01”', condition);
  says("state.status in ['open', 'closed']", 'status is one of “open” or “closed”', condition);
  says('50 in state.celebrated', 'celebrated includes 50', condition);
  says('!(50 in state.celebrated)', 'celebrated does not include 50', condition);
});

test('arithmetic', () => {
  says('state.goal - state.saved', 'goal minus saved');
  says('state.a + 1', 'a plus 1');
  says('state.a * state.b / 2', 'a times b divided by 2');
  says('state.a - (state.b - state.c)', 'a minus (b minus c)');
  says('state.a / (state.b * 2)', 'a divided by (b times 2)');
  says('state.a % 2', 'the remainder of a divided by 2');
  says('-state.a', 'the negative of a');
  says('-5', '-5');
  says("'a' + state.name", '“a” followed by name');
});

test('boolean logic', () => {
  says('state.a && state.b', 'a is true and b is true', condition);
  says('state.a || state.b || state.c', 'a is true, b is true or c is true', condition);
  says('state.a && (state.b || state.c)', 'a is true and (b is true or c is true)', condition);
  says('!(state.a > 1 && state.b < 2)', 'a is at most 1 or b is at least 2', condition);
  says('!state.ready', 'ready is false', condition);
  says('capabilities.notify.available', 'notify is available', condition);
  says('!capabilities.notify.available', 'notify is not available', condition);
  says('env.online', 'the device is online', condition);
  says('true', 'always', condition);
});

test('conditionals', () => {
  says('state.a > 0 ? state.b : 0', 'b if a is more than 0; otherwise 0');
  says("state.n < 0 ? 'low' : state.n < 10 ? 'mid' : 'high'", '“low” if n is less than 0; “mid” if n is less than 10; otherwise “high”');
});

test('has and default', () => {
  says('has(state.profile.email)', 'email of profile is present', condition);
  says('!has(input.text)', 'the request includes no value for text', { input: 'grant', condition: true });
  says('has(input.note)', 'the input includes a value for note', { ...action, ...condition });
  says("default(state.form.note, '')", 'note of form, or empty text if there is none');
  says('default(state.x, 3)', 'x, or 3 if there is none');
});

test('list macros', () => {
  says("state.requests.filter(r, r.status == 'open')", 'requests where its status is “open”');
  says('state.items.all(i, i.done)', 'for every entry of items, its done is true', condition);
  says('state.items.exists(i, i.id == input.id)', 'items has an entry where its id is the id given', { ...action, ...condition });
  says('!state.items.exists(i, i.id == input.id)', 'items has no entry where its id is the id given', { ...action, ...condition });
  says('state.items.find(i, i.id == 3)', 'the first entry of items where its id is 3, or nothing if there is none');
  says('state.items.count(i, i.done)', 'the number of entries of items where its done is true');
  says('state.items.sortBy(i, i.rank)', 'items sorted by rank, in ascending order');
  says('state.tasks.groupBy(t, t.status)', 'tasks grouped by status');
  says('state.items.sumBy(i, i.price)', 'the sum of price for each of items');
  says('state.items.minBy(i, i.price)', 'the entry of items with the smallest price, or nothing if it is empty');
  says('state.items.maxBy(i, i.price)', 'the entry of items with the largest price, or nothing if it is empty');
  says('state.items.distinctBy(i, i.kind)', 'items keeping only the first entry for each different kind');
  says('state.items.map(i, i)', 'items');
  says(
    'state.items.filter(i, i.open).sortBy(i, i.updated).map(i, i.title).size()',
    'the result of taking items, then keeping only the entries where its open is true, then sorting by updated, in ascending order, then taking title from each entry, then counting them',
  );
  // A nested list operation names the outer entry by a noun, so "its" means the inner one.
  says(
    'state.receipts.all(r, !state.expenses.exists(e, e.reference == r.reference))',
    "for every entry of receipts, expenses has no entry where its reference is the receipt's reference",
    condition,
  );
});

test('functions', () => {
  says('size(state.name)', 'the size of name');
  says("size('abc')", 'the length of “abc”');
  says('size(state.items.filter(i, i.x))', 'the number of entries in items where its x is true');
  says('avg(state.scores)', 'the average of scores');
  says('min(state.a, state.b)', 'the smaller of a and b');
  says('max(state.a, state.b, state.c)', 'the largest of a, b and c');
  says('abs(state.a - state.b)', 'the absolute value of (a minus b)');
  says('floor(state.a)', 'a rounded down to a whole number');
  says('ceil(state.a)', 'a rounded up to a whole number');
  says('round(state.a)', 'a rounded to a whole number');
  says('round(state.a, 2)', 'a rounded to 2 decimal places');
  says('round(state.a, -2)', 'a rounded to the nearest 100');
  says('int(state.a)', 'the whole-number part of a');
  says('number(state.a)', 'a as a number');
  says('string(state.a)', 'a as text');
  says('bool(state.a)', 'a as true or false');
  says('type(state.a)', 'the kind of value of a');
  says('keys(state.m)', 'the keys of m');
  says('values(state.m)', 'the values of m');
  says('entries(state.m)', 'the key and value pairs of m');
  says('reverse(state.items)', 'items in reverse order');
  says('slice(state.items, 0, 3)', 'the first 3 entries of items');
  says('slice(state.items, -2)', 'the last 2 entries of items');
  says('slice(state.items, 0, -1)', 'items without its last entry');
  says('first(state.items)', 'the first entry of items');
  says('last(state.items)', 'the last entry of items');
  says('flatten(state.lists)', 'the entries of the lists in lists');
  says('distinct(state.tags)', 'tags without repeated entries');
  says('range(5)', 'the whole numbers from 0 up to but not including 5');
  says("contains(state.name, 'x')", 'name contains “x”', condition);
  says("indexOf(state.items, 'x')", 'the position of “x” in items (counting from 0, or -1 if it is not there)');
  says("state.name.startsWith('Dr')", 'name starts with “Dr”', condition);
  says("state.name.endsWith('.pdf')", 'name ends with “.pdf”', condition);
  says('lower(state.name)', 'name in lower case');
  says('upper(state.name)', 'name in upper case');
  says('trim(state.name)', 'name without spaces at either end');
  says("split(state.csv, ',')", 'csv split at each “,”');
  says("join(state.tags, ', ')", 'the text in tags joined with “, ” between each');
  says("replace(state.s, 'a', 'b')", 's with every “a” replaced by “b”');
  says("substring(state.s, 0, 1)", 'the first character of s');
  says("padStart(state.s, 4, '0')", 's padded at the start to 4 characters with “0”');
  says('uuid()', 'a new unique id');
  says('random()', 'a random number from 0 up to but not including 1');
});

test('dates', () => {
  says('addDays(env.today, 7)', "7 days after today's date");
  says('addDays(env.today, -180)', "180 days before today's date");
  says('addMonths(state.start, 1)', '1 month after start');
  says("addDuration(env.now, 'P1D')", '1 day after the current time');
  says('daysBetween(env.today, state.due)', "the number of days from today's date to due");
  says('durationBetween(state.a, state.b)', 'the number of seconds from a to b');
  says("datePart(env.today, 'weekday')", "the day of the week (1 for Monday to 7 for Sunday) of today's date");
  says("startOf(env.today, 'week')", "the start of the week (from Monday) containing today's date");
  says('toDate(env.now)', 'the calendar date (in UTC) of the current time');
  says("seconds('PT1H')", 'the length in seconds of “PT1H”');
});

test('templates, literals and roots', () => {
  says('`You saved ${state.saved} of ${state.goal}`', 'the text “You saved [saved] of [goal]”');
  says("''", 'empty text');
  says('null', 'nothing');
  says('[]', 'an empty list');
  says('{}', 'an empty record');
  says('{a: 1, b: state.x}', 'a record with a set to 1 and b set to x');
  says('[1, 2]', 'a list of 1 and 2');
  says('state.items[0]', 'the first entry of items');
  says('state.items[size(state.items) - 1].id', 'id of the last entry of items');
  says('state.words[int(random() * size(state.words))]', 'a randomly chosen entry of words');
  says("row['posted-at']", '“posted-at” of row');
  says('user.id', "the user's id");
  says("user.kind == 'agent'", 'the user is an agent', condition);
  says("env.surface == 'voice'", 'the request came by voice', condition);
  says('sources.items.updatedAt', 'when items was last loaded');
  says("sources.items.status == 'error'", 'items failed to load', condition);
  says("flows.game.state == 'playing'", 'the game process is at the playing stage', condition);
  says('parts.budget.state.remaining', 'remaining of the budget part');
  says('item.amount', "the request's amount", { item: { noun: 'request' } });
  says('item.status', 'its status', { item: { its: true } });
  says('event.previous', 'the previous value', { event: 'changes' });
  says('event.to', 'the stage it moved to', { event: 'flow' });
  says('error.message', 'the error message');
  says('view.id', 'the id this screen was opened with');
});

test('no faithful phrase falls back to the formula, clearly marked', () => {
  says('mystery(state.a)', 'the formula `mystery(state.a)`');
  says('1 +', 'an expression that cannot be read: `1 +`');
  // Two different elements would both read "it": the formula is shown instead.
  says('[1, 2].map(x, [3].map(y, y + x))', 'the formula `[1, 2].map(x, [3].map(y, y + x))`');
  // With a noun for the outer entry, the same shape reads clearly.
  says('state.xs.map(x, [3].map(y, y + x))', '((it plus the x) for each of (a list of 3)) for each of xs');
  says('slice(state.items, 1, -1)', 'the formula `slice(state.items, 1, -1)`');
  const formula = describeExpression('state.a + nope(`x`)');
  assert.match(formula, /the formula `` nope\(`x`\) ``/);
});

function vectors(): { file: string; expr?: string; value?: unknown; syntaxError?: boolean }[] {
  const dir = join(repo, 'conformance/0.1/expressions');
  const out: { file: string; expr?: string; value?: unknown; syntaxError?: boolean }[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    for (const v of JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>[]) {
      const item: { file: string; expr?: string; value?: unknown; syntaxError?: boolean } = { file };
      if (typeof v['expr'] === 'string') item.expr = v['expr'];
      if (Object.hasOwn(v, 'value')) item.value = v['value'];
      if (v['syntaxError'] === true) item.syntaxError = true;
      out.push(item);
    }
  }
  return out;
}

test('every conformance vector renders without throwing', () => {
  let count = 0;
  for (const v of vectors()) {
    if (v.expr !== undefined) {
      for (const context of [{}, condition, action]) {
        const words = describeExpression(v.expr, context);
        assert.equal(typeof words, 'string');
        assert.ok(words.length > 0, `${v.file}: ${v.expr}`);
        assert.ok(!words.includes('\n'), `${v.file}: phrase spans lines`);
      }
      if (v.syntaxError === true) assert.match(describeExpression(v.expr), /^an expression that cannot be read: `/);
      count++;
    }
    if (v.value !== undefined) {
      const words = renderText(describeValue(v.value, {}, '').text);
      assert.ok(words.length > 0, `${v.file}: dynamic value`);
      count++;
    }
  }
  assert.ok(count > 600, `expected the full set of vectors, found ${count}`);
});

test('steps read as sentences', async () => {
  const linked = await linkDefinition(readDefinition(join(repo, 'conformance/0.1/semantic/valid/kitchen-sink.oad.json')));
  const words = (steps: unknown[], ctx: ExpressionContext = { input: 'action' }): string[] => describeSteps(steps, '/actions/x/steps', { linked, ...ctx }).map((l) => renderText(l.text));
  assert.deepEqual(words([{ set: 'state.goal', to: '=input.amount' }]), ['set goal to the amount given']);
  assert.deepEqual(words([{ set: 'state.draft', to: null }]), ['clear draft']);
  assert.deepEqual(words([{ call: 'store.list' }]), ['call store to list']);
  assert.deepEqual(words([{ call: 'alerts.send', with: { text: 'Hi' } }]), ['call alerts to send (this acts outside the app), with:']);
  assert.deepEqual(words([{ send: 'approve', to: 'approval', key: '=input.id' }]), ['send approve to the approval process for the request whose id is the id given']);
  assert.deepEqual(words([{ send: 'begin', to: 'onboarding' }]), ['send begin to the onboarding process']);
  assert.deepEqual(words([{ remove: 'state.requests', where: "item.status == 'done'" }]), ['remove from requests every entry where its status is “done”']);
  assert.deepEqual(words([{ emit: 'smallRequest' }]), ['announce the event small request']);
  assert.deepEqual(words([{ run: 'budget.logDeposit' }]), ['run the action log deposit of the budget part']);
  assert.deepEqual(words([{ code: 'score', as: 'points' }]), ['run the code module score, keeping the result as points']);
  assert.deepEqual(words([{ navigate: 'back' }]), ['go back to the previous screen']);
  assert.deepEqual(words([{ return: '=input.amount' }]), ['finish, giving back the amount given']);
  assert.deepEqual(words([{ fail: 'too.big', message: 'Too big' }]), ['stop with the error “too.big” and the message “Too big”']);
  const branch = describeSteps([{ if: 'input.amount > 10', then: [{ emit: 'big' }], else: [{ emit: 'small' }] }], '/p', { linked, input: 'action' });
  assert.equal(renderText(branch[0]!.text), 'if the amount given is more than 10:');
  assert.equal(renderText(branch[1]!.text), 'otherwise:');
  assert.equal(renderText(branch[0]!.children![0]!.text), 'announce the event big');
});
