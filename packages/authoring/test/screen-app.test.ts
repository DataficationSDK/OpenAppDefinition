/**
 * The part of the screen that runs the app, in a page made by happy-dom:
 * it checks the definition, runs the app on the memory host, draws it with
 * the browser version's shell, says the page's own words through `say`,
 * and stops for good.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { OWNER, startApp } from '../src/screen/app.ts';
import type { RunningApp, ScreenData, ScreenLine } from '../src/screen/types.ts';

const windows: Window[] = [];
const running: RunningApp[] = [];
after(async () => {
  for (const r of running) await r.stop();
  for (const w of windows) await w.happyDOM.close();
});

function example(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../guide/examples/${name}.oad.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

interface Page {
  root: HTMLElement;
  app: RunningApp;
  lines: ScreenLine[];
  shadow(): ShadowRoot;
  text(): string;
  button(label: string): HTMLButtonElement;
}

async function open(definition: unknown, extra: Partial<ScreenData> = {}): Promise<Page> {
  const w = new Window({ url: 'about:blank', width: 800, height: 600 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const lines: ScreenLine[] = [];
  const app = await startApp(root, { oadScreen: 1, app: 'test', definition, ...extra }, { mode: 'light', locale: 'en-US', timeZone: 'UTC', say: (line) => lines.push(line) });
  running.push(app);
  const shadow = (): ShadowRoot => (root.querySelector('.oad-host') as HTMLElement).shadowRoot!;
  const text = (): string => (shadow().querySelector('.oad-root')?.textContent ?? '').replace(/\s+/g, ' ');
  return {
    root,
    app,
    lines,
    shadow,
    text,
    button(label) {
      const found = [...shadow().querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === label);
      assert.ok(found !== undefined, `no button ${label} in: ${text()}`);
      return found as HTMLButtonElement;
    },
  };
}

/** Waits for a condition the app reaches by itself, polling; fails after a generous bound. */
async function until(what: string, ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const probe = (actions: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  oad: '0.2',
  id: 'com.example.screen.probe',
  version: '1.0.0',
  meta: { name: 'Probe', description: 'Tries what the screen says in its own words.' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  state: { said: { type: 'string', initial: 'Nothing yet.' } },
  actions,
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Probe',
          body: {
            control: 'core:stack',
            children: [{ control: 'core:text', props: { value: '=state.said' } }, ...Object.keys(actions).map((a) => ({ control: 'core:button', props: { label: a }, on: { press: { run: a } } }))],
          },
        },
      },
    },
  },
  ...extra,
});

test('the water example opens and draws in the region, with neither App info nor a frame bar, and a press counts', async () => {
  const page = await open(example('water'));
  assert.equal(page.app.open, true);
  assert.equal(page.app.name, 'Water today');
  assert.equal(page.app.sampled, false);
  await until('the view is drawn', () => page.text().includes('I drank a glass'));
  assert.equal(page.shadow().querySelector('[data-action="app-info"]'), null);
  assert.equal(page.shadow().querySelector('.oad-shell-nav')?.hasAttribute('hidden'), true, 'the view names the app; the name is shown once');
  assert.match(page.text(), /0 of 8/);
  page.button('I drank a glass').click();
  await until('the count moves', () => /1 of 8/.test(page.text()));
  assert.deepEqual(page.lines, []);
});

test('the app runs as the owner, who holds every role the app declares', () => {
  assert.equal(OWNER.id, 'local-user');
  assert.equal(OWNER.name, 'You');
  assert.equal(OWNER.kind, 'person');
});

test('a definition that does not pass its checks is said in the region with its first problems, and nothing runs', async () => {
  const bad = { ...example('water'), state: { glasses: { type: 'nope' } } };
  const page = await open(bad);
  assert.equal(page.app.open, false);
  assert.match(page.text(), /"Water today" did not open: it does not pass its checks\. Its first problems: "[^"]+"; "[^"]+"; "[^"]+" \(and \d+ more\)\./);
  assert.match(page.text(), /"\/state\/glasses[^"]*"/);
  // A definition that names a catalog the page does not hold, and also has a problem of its own, does not pass its checks.
  const other: Record<string, unknown> = { ...example('water'), state: { glasses: { type: 'nope' } } };
  other['uses'] = { catalogs: { ...((example('water')['uses'] as { catalogs: Record<string, unknown> }).catalogs), extra: { id: 'com.example.extra', version: '^1.0.0' } } };
  const second = await open(other);
  assert.equal(second.app.open, false);
  assert.match(second.text(), /does not pass its checks/);
  // Something that is not a definition at all.
  const none = await open('not a definition');
  assert.equal(none.app.open, false);
  assert.equal(none.app.name, 'App');
  await none.app.stop();
});

test('an app that names a catalog, a design system or an included definition the page does not hold is said to need more than the preview has, not to fail its checks', async () => {
  const line = 'This preview cannot show an app that uses catalogs, designs or parts beyond the built-in ones. The app itself runs: press "Open in browser".';
  const trip = JSON.parse(readFileSync(new URL('../../../examples/trip-planner/trip-planner.oad.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const catalog = example('water');
  (catalog['uses'] as { catalogs: Record<string, unknown> }).catalogs['extra'] = { id: 'com.example.extra', version: '^1.0.0' };
  const design = example('water');
  (design['uses'] as Record<string, unknown>)['design'] = { id: 'com.example.design', version: '^1.0.0' };
  for (const [name, definition] of [['an example with a catalog and a part of its own', trip], ['a catalog', catalog], ['a design system', design]] as const) {
    const page = await open(definition);
    assert.equal(page.app.open, false, name);
    assert.ok(page.text().includes(line), `${name}: ${page.text()}`);
    assert.doesNotMatch(page.text(), /does not pass its checks/, name);
  }
});

test('a name is cleaned and cut, and the problems named are at most three', async () => {
  const water = example('water');
  const state: Record<string, unknown> = {};
  for (let i = 0; i < 6; i++) state[`s${i}`] = { type: 'nope' };
  const page = await open({ ...water, meta: { ...(water['meta'] as object), name: `Wa\u001b[31mter ${'x'.repeat(300)}` }, state });
  assert.equal(page.app.open, false);
  assert.ok(!page.app.name.includes('\u001b'));
  assert.ok([...page.app.name].length <= 123, 'cut to 120 characters and an ellipsis');
  assert.match(page.text(), /\(and \d+ more\)/);
});

test('a step that needs the person is said each time and answered as cancelled; the app goes on', async () => {
  const page = await open(
    probe(
      { saveOne: { description: 'Save a note.', steps: [{ call: 'files.save', with: { name: 'note.txt', content: 'hello', as: 'text' } }, { set: 'state.said', to: 'Saved.' }] } },
      { capabilities: { files: { contract: 'core:files', description: 'Save files.' } }, grants: { save: { capability: 'files', scopes: ['files.save'], reason: 'Save a note.', required: false } } },
    ),
  );
  assert.equal(page.app.open, true);
  await until('drawn', () => page.text().includes('saveOne'));
  page.button('saveOne').click();
  await until('said', () => page.lines.length === 1);
  assert.deepEqual(page.lines, [{ kind: 'step', step: 'saveFile' }]);
  assert.ok(!page.text().includes('saveFile'), 'the page’s own words are not in the app’s region');
});

test('a notification the app sends is said, cleaned and cut', async () => {
  const page = await open(
    probe(
      { remind: { description: 'Send a reminder.', steps: [{ call: 'notify.send', with: { title: 'Drink\u200b water', body: `Now ${'y'.repeat(1000)}` } }, { set: 'state.said', to: 'Sent.' }] } },
      { capabilities: { notify: { contract: 'core:notify', description: 'Remind you.' } }, grants: { remind: { capability: 'notify', scopes: ['notify.self'], reason: 'Remind you.', required: true } } },
    ),
  );
  await until('drawn', () => page.text().includes('remind'));
  page.button('remind').click();
  await until('said', () => page.lines.length === 1);
  const line = page.lines[0] as { kind: string; title: string; body?: string };
  assert.equal(line.kind, 'notification');
  assert.equal(line.title, 'Drink water', 'an invisible character is removed');
  assert.ok(line.body!.startsWith('Now yyy') && line.body!.endsWith('...') && [...line.body!].length <= 203, 'the body is cut as the notes cut it');
  await until('the app went on', () => page.text().includes('Sent.'));
});

test('the first call of a code module in the life of the page is said once; the module is refused and the app handles it', async () => {
  const code = {
    code: { twice: { description: 'Doubles a number.', runtime: 'js', input: { n: { type: 'integer', description: 'A number.' } }, output: 'integer', source: 'export default function (input) { return input.n * 2; }' } },
    grants: { twice: { code: 'twice', reason: 'Doubles a number.' } },
  };
  const page = await open(probe({ double: { description: 'Double.', steps: [{ code: 'twice', with: { n: 2 }, as: 'out', onError: [{ set: 'state.said', to: 'Could not run.' }] }] } }, code));
  assert.equal(page.app.open, true);
  await until('drawn', () => page.text().includes('double'));
  page.button('double').click();
  await until('handled', () => page.text().includes('Could not run.'));
  assert.deepEqual(page.lines, [{ kind: 'code' }]);
  // A second page in the same life says nothing more about code.
  const again = await open(probe({ double: { description: 'Double.', steps: [{ code: 'twice', with: { n: 2 }, as: 'out', onError: [{ set: 'state.said', to: 'Could not run.' }] }] } }, code));
  await until('drawn', () => again.text().includes('double'));
  again.button('double').click();
  await until('handled', () => again.text().includes('Could not run.'));
  assert.deepEqual(again.lines, []);
});

test('lines said are bounded: a burst of steps says at most a few in a second', async () => {
  // Steps that need the person come before every change of their work, so the burst is of choices, which change nothing.
  const steps = Array.from({ length: 10 }, () => ({ call: 'files.pick' }));
  const page = await open(
    probe({ many: { description: 'Choose many.', steps: [...steps, { set: 'state.said', to: 'Done.' }] } }, { capabilities: { files: { contract: 'core:files', description: 'Choose files.' } }, grants: { pick: { capability: 'files', scopes: ['files.pick'], reason: 'Choose.', required: false } } }),
  );
  await until('drawn', () => page.text().includes('many'));
  page.button('many').click();
  await until('done', () => page.text().includes('Done.'));
  // At most three in a second (the bound itself is proved with a mocked clock in screen-app-time.test.ts).
  assert.ok(page.lines.length >= 1 && page.lines.length < 10, `${page.lines.length} lines`);
});

test('setMode draws in another colour mode', async () => {
  const page = await open(example('water'));
  await until('drawn', () => page.text().includes('I drank a glass'));
  const root = page.shadow().querySelector('.oad-root')!;
  assert.equal(root.getAttribute('data-mode'), 'light');
  page.app.setMode('dark');
  assert.equal(root.getAttribute('data-mode'), 'dark');
});

test('stop ends the app: what is drawn stays, inert, and a press does nothing', async () => {
  const page = await open(example('water'));
  await until('drawn', () => page.text().includes('I drank a glass'));
  page.button('I drank a glass').click();
  await until('one', () => /1 of 8/.test(page.text()));
  await page.app.stop();
  await page.app.stop();
  assert.ok(page.text().includes('I drank a glass'), 'what is drawn stays');
  assert.ok(page.shadow().querySelector('.oad-app')?.hasAttribute('inert'), 'the region is inert');
  assert.ok(!/no longer available/.test(page.text()), 'nothing new is drawn');
  page.button('I drank a glass').click();
  await new Promise((r) => setTimeout(r, 50));
  assert.match(page.text(), /1 of 8/);
  page.app.setPaused(false);
  page.app.setMode('dark');
});

test('a sample document answers for the services, and the app says it is sampled', async () => {
  const sample = JSON.parse(readFileSync(new URL('../guide/examples/weather.sample.json', import.meta.url), 'utf8')) as unknown;
  const page = await open(example('weather'), { sample });
  assert.equal(page.app.open, true);
  assert.equal(page.app.sampled, true);
  await until('the sample shows', () => /Lisbon/.test(page.text()));
});

test('in the chat\'s frame, the first press of a mouse that came in and stayed for the delay answers the app\'s question, though that press gives the frame its focus', async () => {
  const page = await open(probe({ wipe: { description: 'Wipe the note.', confirm: true, steps: [{ set: 'state.said', to: 'Wiped.' }] } }));
  await until('the view is drawn', () => page.text().includes('Nothing yet.'));
  page.button('wipe').click();
  await until('the question is asked', () => page.shadow().querySelector('.oad-ask [data-action="confirm"]') !== null);
  const yes = page.shadow().querySelector('.oad-ask [data-action="confirm"]') as HTMLButtonElement;
  const w = page.root.ownerDocument.defaultView as unknown as Window;
  const own = <E extends Event>(e: E): E => {
    Object.defineProperty(e, 'isTrusted', { value: true });
    return e;
  };
  const at = { pointerType: 'mouse', clientX: 30, clientY: 30, bubbles: true, composed: true };
  page.root.ownerDocument.body.dispatchEvent(own(new w.PointerEvent('pointerover', at) as unknown as Event));
  // The mouse rests in the frame for longer than the delay; the press that follows gives the frame its focus.
  await new Promise((r) => setTimeout(r, 700));
  page.root.ownerDocument.body.dispatchEvent(own(new w.PointerEvent('pointerdown', at) as unknown as Event));
  (w as unknown as EventTarget).dispatchEvent(own(new w.FocusEvent('focus') as unknown as Event));
  page.root.ownerDocument.body.dispatchEvent(own(new w.PointerEvent('pointerup', at) as unknown as Event));
  yes.dispatchEvent(own(new w.MouseEvent('click', { bubbles: true, composed: true }) as unknown as Event));
  await until('the action runs', () => page.text().includes('Wiped.'), 5000);
});
