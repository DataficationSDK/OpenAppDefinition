import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, assertNoSensitiveInAudit, def, loadOk, makeHost, state } from './helpers.ts';

const ctx = { principal: alice, surface: null } as const;
const PIN = 'PIN-1234';

async function load() {
  const notify = new FakeProvider('com.example.notify', 'org.openappdefinition.core:notify', { send: () => 'n' }, '0.1.0');
  const { host } = makeHost({ providers: [notify] });
  const app = await loadOk(
    host,
    def({
      capabilities: { notify: { contract: 'core:notify', description: 'Tell.' } },
      grants: { tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell.' } },
      state: {
        pin: { type: 'string', initial: PIN, sensitive: true },
        masked: { type: 'string', derive: "'pin is ' + state.pin" },
        twice: { type: 'string', derive: 'state.masked + state.masked' },
        plain: { type: 'string', initial: 'open value' },
        trigger: { type: 'integer', initial: 0 },
      },
      actions: {
        getPin: { description: 'G.', output: 'string', steps: [{ return: '=state.pin' }] },
        getMasked: { description: 'M.', output: 'string', steps: [{ return: '=state.twice' }] },
        failPin: { description: 'F.', steps: [{ fail: 'action.failed', message: '=state.pin' }] },
        inner: { description: 'I.', internal: true, output: 'string', steps: [{ return: '=state.pin' }] },
        outer: { description: 'O.', output: 'string', steps: [{ run: 'inner', as: 'p' }, { call: 'notify.send', with: { title: '=p' } }, { return: '=p' }] },
        each: { description: 'E.', steps: [{ each: '[state.pin]', as: 'x', do: [{ call: 'notify.send', with: { title: '=x' } }] }] },
        rotate: { description: 'R.', input: { pin: { type: 'string', description: 'p' } }, steps: [{ set: 'state.pin', to: '=input.pin' }] },
        shout: { description: 'S.', steps: [{ emit: 'pinned', with: { code: '=state.pin' } }] },
        open: { description: 'P.', output: 'string', steps: [{ return: '=state.plain' }] },
      },
      rules: {
        copy: { description: 'C.', when: { changes: 'state.pin' }, do: [{ call: 'notify.send', with: { title: '=event.current' } }] },
        relay: { description: 'R.', when: { event: 'pinned' }, do: [{ call: 'notify.send', with: { title: '=event.code' } }] },
      },
    }),
  );
  return { app, host, notify };
}

test('an action returning a sensitive value: the caller gets it, the audit log does not', async () => {
  const { app, host } = await load();
  const r = await app.invoke('getPin', {}, ctx);
  assert.deepEqual(r.ok && r.output, PIN);
  const m = await app.invoke('getMasked', {}, ctx);
  assert.deepEqual(m.ok && m.output, `pin is ${PIN}pin is ${PIN}`);
  assertNoSensitiveInAudit(host, app);
  assert.ok(!JSON.stringify(host.audit.snapshot()).includes('pin is'));
  const open = await app.invoke('open', {}, ctx);
  assert.equal(open.ok && open.output, 'open value');
  assert.ok(JSON.stringify(host.audit.snapshot()).includes('open value'), 'values that read nothing sensitive are still recorded');
});

test('a failure whose message reads sensitive state is recorded with the message withheld', async () => {
  const { app, host } = await load();
  const r = await app.invoke('failPin', {}, ctx);
  assert.deepEqual(!r.ok && r.error, { code: 'action.failed', message: PIN });
  const rec = host.audit.get(r.record) as { error: { code: string; message: string } };
  assert.equal(rec.error.code, 'action.failed');
  assert.match(rec.error.message, /withheld/);
  assertNoSensitiveInAudit(host, app);
});

test('nested runs, each locals, rules copying a value into a call and event payloads are redacted', async () => {
  const { app, host, notify } = await load();
  assert.ok((await app.invoke('outer', {}, ctx)).ok);
  assert.ok((await app.invoke('each', {}, ctx)).ok);
  assert.ok((await app.invoke('rotate', { pin: 'NEWPIN-77' }, ctx)).ok);
  assert.ok((await app.invoke('shout', {}, ctx)).ok);
  assert.deepEqual(notify.calls.map((c) => c.input['title']), [PIN, PIN, 'NEWPIN-77', 'NEWPIN-77']);
  assertNoSensitiveInAudit(host, app);
  const log = JSON.stringify(host.audit.snapshot());
  assert.ok(!log.includes(PIN));
  assert.equal(state(app)['pin'], 'NEWPIN-77');
});
