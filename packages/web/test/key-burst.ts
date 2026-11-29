/**
 * Quick acts of a person, as a real browser makes them, for the tests of
 * each host in a real browser: an app that counts the keys pressed on a
 * board and lists their names, counts the presses of a button and ticks
 * every fifth of a second, and the bursts sent to it through the browser's
 * own key and mouse input. Nothing here knows a host: a host's test gives
 * the way to send input to its browser, to read a value in the app's
 * document, and where in the browser's window the app's button is.
 */

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A board that counts the keys pressed on it and lists their names, a button that counts its presses, and a clock that ticks every fifth of a second. */
export function keyCount(): Record<string, unknown> {
  const text = (value: string) => ({ control: 'core:text', props: { value } });
  return {
    oad: '0.2',
    id: 'com.example.key-count',
    version: '1.0.0',
    meta: { name: 'Key count', description: 'Counts key presses on a board while a clock ticks.', icon: 'edit' },
    uses: { catalogs: { core: CORE } },
    state: {
      count: { type: 'number', initial: 0 },
      presses: { type: 'number', initial: 0 },
      ticks: { type: 'number', initial: 0 },
      repeats: { type: 'number', initial: 0 },
      keys: { type: 'string[]', initial: [] },
      last: { type: 'string', initial: 'none' },
    },
    actions: {
      onKey: {
        description: 'Counts a key pressed on the board and adds its name to the list.',
        internal: true,
        input: { key: { type: 'string' }, phase: { type: 'string' }, repeat: { type: 'boolean' } },
        steps: [
          { set: 'state.last', to: "=input.phase + ' ' + input.key" },
          { if: "input.phase == 'down' && input.repeat", then: [{ set: 'state.repeats', to: '=state.repeats + 1' }] },
          { if: "input.phase == 'down' && !input.repeat", then: [{ set: 'state.count', to: '=state.count + 1' }, { set: 'state.keys', to: '=state.keys + [input.key]' }] },
        ],
      },
      addOne: { description: 'Adds one to the presses.', steps: [{ set: 'state.presses', to: '=state.presses + 1' }] },
    },
    rules: { tick: { description: 'Counts a tick every fifth of a second.', when: { every: 'PT0.2S', foreground: true }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Key count',
            body: {
              control: 'core:stack',
              props: { gap: 'small' },
              children: [
                text("='Count: ' + string(state.count) + '.'"),
                text("='Presses: ' + string(state.presses) + '.'"),
                text("='Keys: ' + join(state.keys, ',') + '.'"),
                text("='Last: ' + state.last + '. Repeats: ' + string(state.repeats) + '.'"),
                text("='Ticks: ' + string(state.ticks) + '.'"),
                { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'addOne' } } },
                { control: 'core:canvas', id: 'board', props: { label: 'Board', scene: [], aspect: 3, keys: ['ArrowRight', 'a', 'b'] }, on: { key: { run: 'onKey', with: { key: '=event.key', phase: '=event.phase', repeat: '=event.repeat' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** The way a host's test reaches its browser and the app in it. */
export interface BurstDriver {
  /** A command of the browser's debugging interface, to the target that takes the person's input. */
  send(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Evaluates an expression in which `W` is the app's window, and returns its value. */
  value<T>(expression: string): Promise<T>;
  /** Where the app's button labeled `label` is, in the browser window's coordinates. */
  buttonAt(label: string): Promise<{ x: number; y: number }>;
}

/** The app's window for an expression evaluated in the app's own document. */
export const OWN_WINDOW = 'window';

/** An expression's prelude: every element of the app's document, shadow roots included, and the text of the line that starts with a word. */
const ALL = `const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(W.document); const lineOf = (word) => { const e = all.find((x) => x.children.length === 0 && (x.textContent ?? '').startsWith(word + ': ')); return e ? e.textContent : null; };`;

/** The text of the line that starts with `word`, as the app shows it. */
export function line(d: BurstDriver, word: string): Promise<string> {
  return d.value<string>(`(() => { ${ALL} return lineOf(${JSON.stringify(word)}) ?? ''; })()`);
}

/** Gives the board the focus, as a person's press on it does. */
export async function focusBoard(d: BurstDriver): Promise<void> {
  const ok = await d.value<boolean>(`(() => { ${ALL} const b = all.find((x) => x.matches('.oad-c-canvas-board')); if (!b) return false; b.focus(); return b.getRootNode().activeElement === b; })()`);
  if (!ok) throw new Error('the board did not take the focus');
}

const KEYS: Record<string, { code: string; vk: number; text?: string }> = { ArrowRight: { code: 'ArrowRight', vk: 39 }, a: { code: 'KeyA', vk: 65, text: 'a' }, b: { code: 'KeyB', vk: 66, text: 'b' } };

/** One key event, as a keyboard sends it. */
export async function key(d: BurstDriver, name: string, phase: 'down' | 'up', repeat = false): Promise<void> {
  const k = KEYS[name]!;
  await d.send('Input.dispatchKeyEvent', { type: phase === 'down' ? 'keyDown' : 'keyUp', key: name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, autoRepeat: repeat, ...(phase === 'down' && k.text !== undefined ? { text: k.text } : {}) });
}

/** Presses each key in turn, a press and its release, the presses `gapMs` apart. */
export async function pressKeys(d: BurstDriver, names: readonly string[], gapMs: number): Promise<void> {
  for (const name of names) {
    const at = Date.now();
    await key(d, name, 'down');
    await key(d, name, 'up');
    await sleep(Math.max(0, gapMs - (Date.now() - at)));
  }
}

/** Waits until the line has not changed for half a second, at most `limitMs`, and returns it. */
export async function settled(d: BurstDriver, word: string, limitMs = 15_000): Promise<string> {
  let last = '';
  let since = Date.now();
  const end = Date.now() + limitMs;
  for (;;) {
    const now = await line(d, word);
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= 500) return now;
    if (Date.now() > end) return now;
    await sleep(25);
  }
}

export interface Bursts {
  /** The count after twenty presses of one key fifteen milliseconds apart, as shown, and how long after the first press the twentieth was shown. */
  count: string;
  countMs: number | undefined;
  /**
   * The presses after ten presses of the button fifteen milliseconds apart,
   * as shown, and how many of the ten the button took: a button takes no
   * press while the handler of its last one has not answered.
   */
  presses: string;
  taken: number;
  /** The keys listed after twenty presses of two keys in turn, and the list expected. */
  keys: string;
  expected: string;
  /** The last event after a key held down for five seconds, as shown once the app came to rest; how many repeats were sent, and how long after the release the release was shown. */
  rest: string;
  repeats: number;
  restMs: number | undefined;
}

/** The four bursts, in turn, on an app of `keyCount` that is shown and ticking. */
export async function bursts(d: BurstDriver, buttonDelayMs = 0): Promise<Bursts> {
  await focusBoard(d);
  const began = Date.now();
  await pressKeys(d, Array.from({ length: 20 }, () => 'ArrowRight'), 15);
  let countMs: number | undefined;
  while (Date.now() - began < 15_000) {
    if ((await line(d, 'Count')) === 'Count: 20.') {
      countMs = Date.now() - began;
      break;
    }
    await sleep(10);
  }
  const count = await settled(d, 'Count');

  // A press reaches the button's own listener after this one, which counts it as taken when no earlier press of the button waits for its answer.
  await d.value<boolean>(`(() => { W.__taken = 0; W.document.addEventListener('click', (e) => { const b = e.composedPath().find((x) => x instanceof W.HTMLButtonElement); if (b && b.textContent.trim() === 'Add one' && !b.hasAttribute('data-oad-pending')) W.__taken++; }, true); return true; })()`);
  const at = await d.buttonAt('Add one');
  await d.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' });
  await sleep(buttonDelayMs);
  for (let i = 0; i < 10; i++) {
    const pressed = Date.now();
    for (const type of ['mousePressed', 'mouseReleased']) await d.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    await sleep(Math.max(0, 15 - (Date.now() - pressed)));
  }
  const presses = await settled(d, 'Presses');
  const taken = await d.value<number>('W.__taken');

  await focusBoard(d);
  const before = await line(d, 'Keys');
  const turn = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'a' : 'b'));
  await pressKeys(d, turn, 15);
  const keys = await settled(d, 'Keys');
  const expected = `${before.slice(0, -1)}${before === 'Keys: .' ? '' : ','}${turn.join(',')}.`;

  const heldFrom = Date.now();
  await key(d, 'ArrowRight', 'down');
  let repeats = 0;
  while (Date.now() - heldFrom < 5000) {
    await sleep(33);
    await key(d, 'ArrowRight', 'down', true);
    repeats++;
  }
  await key(d, 'ArrowRight', 'up');
  // How long after the release the app shows the release as its last event.
  const restMs = await (async () => {
    const from = Date.now();
    while (Date.now() - from < 15_000) {
      if ((await line(d, 'Last')).startsWith('Last: up ArrowRight.')) return Date.now() - from;
      await sleep(10);
    }
    return undefined;
  })();
  const rest = await settled(d, 'Last');
  return { count, countMs, presses, taken, keys, expected, rest, repeats, restMs };
}

/**
 * The milliseconds from a key's press to the first frame drawn with its
 * effect, for `n` presses one after another, each sent once the one before
 * was drawn; sorted.
 */
export async function keyToPicture(d: BurstDriver, n = 50): Promise<number[]> {
  await d.value<boolean>(`(() => { if (!W.__burst) { W.__burst = { down: 0 }; W.addEventListener('keydown', () => { W.__burst.down = W.performance.now(); }, true); } return true; })()`);
  await focusBoard(d);
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const before = await line(d, 'Count');
    // The page watches for the change from this frame on; the key is sent once it watches.
    await d.value<boolean>(`(() => { ${ALL} const e = all.find((x) => x.children.length === 0 && (x.textContent ?? '').startsWith('Count: ')); W.__burst.done = new Promise((resolve) => { const step = () => { if (e.isConnected ? e.textContent !== ${JSON.stringify(before)} : lineOf('Count') !== ${JSON.stringify(before)}) resolve(W.performance.now() - W.__burst.down); else W.requestAnimationFrame(step); }; W.requestAnimationFrame(step); }); return true; })()`);
    await key(d, 'ArrowRight', 'down');
    await key(d, 'ArrowRight', 'up');
    times.push(await d.value<number>('W.__burst.done'));
    await sleep(30);
  }
  return times.sort((a, b) => a - b);
}

/** The middle of sorted numbers. */
export function median(sorted: readonly number[]): number {
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
}
