/**
 * The fifteen example apps with a visual surface, loaded with the runtime and
 * scripted providers, drawn by the painter in happy-dom. Every node of each
 * tree must be drawn (a stack in a canvas's tools slot that holds settings
 * as well as tools is drawn as its controls, each in its place); then every button and every form the view offers is
 * pressed, navigation is followed and undone, and no request may be
 * refused as malformed.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import type { ResolvedSurface, SessionResult, ViewSession } from '@openappdefinition/view';
import { createHostRoot, mount } from '../src/index.ts';
import { toolLayout, toolSlot } from '../src/controls/canvas.ts';
import { allNodes, disposeCodeRunner, loadExample, settle } from './paint-helpers.ts';
import { exampleNames, example } from './helpers.ts';

after(() => disposeCodeRunner());

/** Messages the presenter gives when a painter sends something the tree did not offer or that does not fit. */
const MALFORMED = [/has no such event/, /is not a field here/, /is required$/, /the payload must be an object/, /that prop cannot be written/, /there is no node with that key/, /the node is hidden/, /the node is disabled/, /does not fit/, /a node is named by its key/, /there is no row at that position/, /there is no item at that position/, /there is no record at that position/, /that is not a series/, /there is no tab at that position/, /that column cannot be sorted/, /there is no such page/];

class Recording implements ViewSession {
  readonly inner: ViewSession;
  readonly results: { what: string; result: SessionResult }[] = [];
  constructor(inner: ViewSession) {
    this.inner = inner;
  }
  private async note(what: string, p: Promise<SessionResult>): Promise<SessionResult> {
    const result = await p;
    this.results.push({ what, result });
    return result;
  }
  current(): ResolvedSurface {
    return this.inner.current();
  }
  subscribe(l: (v: ResolvedSurface) => void): () => void {
    return this.inner.subscribe(l);
  }
  event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    return this.note(`event ${name} ${JSON.stringify(payload)} on ${key}`, this.inner.event(key, name, payload));
  }
  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.note(`input ${prop}=${JSON.stringify(value)} on ${key}`, this.inner.input(key, prop, value));
  }
  back(): Promise<SessionResult> {
    return this.note('back', this.inner.back());
  }
  setMode(mode: string | null): Promise<SessionResult> {
    return this.note(`mode ${mode}`, this.inner.setMode(mode));
  }
  chooseSection(view: string): Promise<SessionResult> {
    return this.note(`section ${view}`, this.inner.chooseSection(view));
  }
  answer(question: string, yes: boolean): Promise<SessionResult> {
    return this.note(`answer ${question} ${yes}`, this.inner.answer(question, yes));
  }
  setShown(count: number): Promise<SessionResult> {
    return this.note(`shown ${count}`, this.inner.setShown(count));
  }
  dispose(): Promise<void> {
    return this.inner.dispose();
  }
}

/** The name of the view at the top of the navigation stack. */
function topView(s: ResolvedSurface): string {
  return s.views[s.views.length - 1]?.view ?? '';
}

/** Fills the inputs of a form with plausible values, the way a person would. */
function fill(window: Window, form: Element): void {
  const fire = (el: Element, type: string): void => {
    el.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
  };
  for (const el of Array.from(form.querySelectorAll<HTMLInputElement>('input.oad-input, textarea.oad-input'))) {
    if (el.closest('[hidden]') !== null || el.disabled) continue;
    const kind = el.getAttribute('type') ?? 'text';
    if (el.classList.contains('oad-c-number')) {
      const min = Number(el.getAttribute('aria-valuemin') ?? 'NaN');
      const max = Number(el.getAttribute('aria-valuemax') ?? 'NaN');
      el.value = String(Number.isFinite(min) ? Math.max(min, Math.min(Number.isFinite(max) ? max : 750, 750)) : 750);
    } else if (kind === 'date') el.value = el.getAttribute('min') ?? '2026-12-01';
    else if (kind === 'datetime-local') el.value = '2026-12-01T10:00';
    else if (kind === 'time') el.value = '10:00';
    else if (kind === 'email') el.value = 'pat@example.com';
    else if (kind === 'tel') el.value = '+1 555 0100';
    else if (kind === 'url') el.value = 'https://example.com';
    else el.value = 'Example text';
    fire(el, kind === 'date' || kind === 'datetime-local' || kind === 'time' ? 'change' : 'input');
  }
  for (const el of Array.from(form.querySelectorAll<HTMLSelectElement>('select.oad-select'))) {
    const option = Array.from(el.options).find((o) => o.value !== '');
    if (option === undefined || el.disabled) continue;
    el.value = option.value;
    fire(el, 'change');
  }
  for (const group of Array.from(form.querySelectorAll('.oad-c-choice-set[role="radiogroup"]'))) {
    const first = group.querySelector<HTMLInputElement>('input[type="radio"]');
    if (first === null || first.checked) continue;
    first.checked = true;
    fire(first, 'change');
  }
}

const visual = exampleNames().filter((n) => example(n).definition.surfaces?.visual !== undefined);

test('the examples with a visual surface are the nineteen expected', () => {
  assert.deepEqual(visual, ['book-club', 'component-gallery', 'expense-agent', 'five-in-a-row', 'front-desk', 'goal', 'grid-sketch', 'orrery', 'purchase-approval', 'rosette', 'site-inspection', 'slide', 'stackfall', 'support-dashboard', 'support-dashboard-premium', 'table-for-two', 'trip-planner', 'trip-savings', 'word-game']);
});

for (const name of visual) {
  test(`${name}: every node is drawn, and every button and form works`, async () => {
    const loaded = await loadExample(name);
    const window = new Window({ url: 'http://localhost/' });
    const document = window.document as unknown as Document;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createHostRoot(container, { mode: 'light' });
    const recording = new Recording(loaded.session);
    const renderErrors: unknown[] = [];
    const mounted = mount(recording, root, { inputDelayMs: 0, onRenderError: (e) => renderErrors.push(e), onError: () => {} });
    const sync = async (): Promise<void> => {
      await settle();
      await loaded.session.settled();
      await settle();
    };
    const drawnKeys = (): Set<string> => new Set(Array.from(root.app.querySelectorAll('[data-oad-key]')).map((e) => e.getAttribute('data-oad-key') as string));
    const checkDrawn = (where: string): void => {
      const tree = loaded.session.current();
      const keys = drawnKeys();
      const nodes = tree.views.flatMap((v) => allNodes(v.root));
      // A stack of the tools slot that the canvas splits into strip and settings bar has no element of its own.
      const split = new Set(nodes.filter((n) => n.control === 'org.openappdefinition.core:canvas').flatMap((n) => {
        const strip = toolLayout(n).strip;
        return toolSlot(n).filter((t) => t.control === 'org.openappdefinition.core:stack' && !strip.includes(t)).map((t) => t.key);
      }));
      const missing = nodes.filter((n) => !keys.has(n.key) && !split.has(n.key)).map((n) => n.key);
      assert.deepEqual(missing, [], `${where}: nodes not drawn`);
      assert.equal(root.app.querySelectorAll('[data-oad-placeholder="failed"], [data-oad-placeholder="malformed"]').length, 0, `${where}: a node could not be drawn`);
    };
    try {
      await sync();
      checkDrawn('start');
      const startView = topView(loaded.session.current());
      const pressed = new Set<string>();
      const pressEverything = async (): Promise<void> => {
        for (let round = 0; round < 60; round++) {
          const candidates = Array.from(root.app.querySelectorAll<HTMLButtonElement>('.oad-surface-main button.oad-c-button, .oad-surface-main button[data-action="submit"]')).filter((b) => !b.disabled && b.closest('[hidden], [inert]') === null);
          const next = candidates.find((b) => {
            const owner = b.closest('[data-oad-key]')?.getAttribute('data-oad-key') ?? '';
            return !pressed.has(`${topView(loaded.session.current())}|${owner}|${b.textContent}`);
          });
          if (next === undefined) break;
          const owner = next.closest('[data-oad-key]')?.getAttribute('data-oad-key') ?? '';
          pressed.add(`${topView(loaded.session.current())}|${owner}|${next.textContent}`);
          const before = topView(loaded.session.current());
          const form = next.closest('.oad-c-form');
          if (form !== null && next.getAttribute('data-action') === 'submit') {
            fill(window, form);
            await sync();
          }
          next.click();
          await sync();
          checkDrawn(`after pressing ${next.textContent} in ${before}`);
          if (topView(loaded.session.current()) !== before) {
            // Followed navigation: look at the new view, then go back. A navigation to one of the app's sections
            // chooses that section, which replaces the stack: there is no way back, and the section the press was
            // made in is chosen again afterwards.
            const now = loaded.session.current();
            const chose = now.depth === 1 && (now.sections ?? []).some((s) => s.current && s.view === topView(now));
            const back = root.app.querySelector<HTMLButtonElement>('.oad-surface-back');
            if (chose) assert.ok(back === null || back.hidden, `no way back is shown after choosing the section ${topView(now)}`);
            else assert.ok(back !== null && !back.hidden, 'a way back is shown after navigation');
            for (const b of Array.from(root.app.querySelectorAll<HTMLButtonElement>('.oad-surface-main button.oad-c-button, .oad-surface-main button[data-action="submit"]')).filter((x) => !x.disabled && x.closest('[hidden]') === null)) {
              const o = b.closest('[data-oad-key]')?.getAttribute('data-oad-key') ?? '';
              if (pressed.has(`${topView(loaded.session.current())}|${o}|${b.textContent}`)) continue;
              pressed.add(`${topView(loaded.session.current())}|${o}|${b.textContent}`);
              const here = topView(loaded.session.current());
              const f = b.closest('.oad-c-form');
              if (f !== null && b.getAttribute('data-action') === 'submit') {
                fill(window, f);
                await sync();
              }
              b.click();
              await sync();
              checkDrawn(`after pressing ${b.textContent} in ${here}`);
              if (topView(loaded.session.current()) !== here) break;
            }
            while (loaded.session.current().canGoBack) {
              root.app.querySelector<HTMLButtonElement>('.oad-surface-back')?.click();
              await sync();
            }
            const from = chose ? (loaded.session.current().sections ?? []).find((s) => s.view === before) : undefined;
            if (from !== undefined && topView(loaded.session.current()) !== before) {
              await loaded.session.chooseSection(from.key);
              await sync();
            }
          }
        }
      };
      await pressEverything();
      // A gallery of pages offers nothing to press on its start view, only links to its sections: each section is walked from its own view.
      const sections = loaded.session.current().sections ?? [];
      if (pressed.size === 0 && sections.length > 1) {
        for (const section of sections.slice(1)) {
          await loaded.session.chooseSection(section.key);
          await sync();
          checkDrawn(`section ${section.view}`);
          await pressEverything();
        }
        await loaded.session.chooseSection((sections[0] as { key: string }).key);
        await sync();
      }
      if (process.env["OAD_WALK_LOG"] === "1") process.stdout.write(`${name}: pressed ${[...pressed].join(" ; ")}\n${recording.results.map((r) => `  ${r.what} -> ${r.result.ok ? "ok" : (r.result as { error: { code: string; message: string } }).error.code + " " + (r.result as { error: { message: string } }).error.message}`).join("\n")}\n`);
      assert.ok(pressed.size > 0, "some button was pressed");
      assert.equal(topView(loaded.session.current()), startView);
      const malformed = recording.results.filter((r) => !r.result.ok && MALFORMED.some((m) => m.test((r.result as { error: { message: string } }).error.message)));
      assert.deepEqual(malformed.map((r) => `${r.what}: ${(r.result as { error: { message: string } }).error.message}`), []);
      assert.deepEqual(renderErrors, []);
    } finally {
      mounted.dispose();
      root.dispose();
      await loaded.session.dispose();
      await loaded.app.dispose();
      await window.happyDOM.close();
    }
  });
}
