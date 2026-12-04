/**
 * Apps whose expressions cost what a test needs: a canvas whose scene uses
 * about 90 percent of the cost budget of one expression on the frames where
 * a counter is even and a little more than the budget where it is odd, and
 * an animation whose expressions are all cheap.
 */
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** Cost units `size(range(n))` takes for each `n`: the range builds `n` elements and `size` is given a list of `n`. */
export const PAD_EVEN = 44_000;
export const PAD_ODD = 50_500;

/** A rule that counts frames, five times a second while the app is open. */
function tick(every: string): Record<string, unknown> {
  return { tick: { description: 'Counts frames while the app is open.', when: { every, foreground: true }, do: [{ set: 'state.frame', to: '=state.frame + 1' }] } };
}

function canvasApp(id: string, name: string, scene: string, every: string): Record<string, unknown> {
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name, description: 'A canvas that a rule moves on.' },
    uses: { catalogs: { core: CORE } },
    state: { frame: { type: 'integer', initial: 0, scope: 'session', description: 'Frames counted since the app opened.' } },
    rules: tick(every),
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: name,
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Frame ${state.frame}`' } },
                { control: 'core:canvas', props: { label: 'Game screen', aspect: 2, scene } },
              ],
            },
          },
        },
      },
    },
  };
}

/** The pointer of the canvas's scene in the apps of this file. */
export const SCENE_POINTER = '/surfaces/visual/views/home/body/children/1/props/scene';

/**
 * A canvas whose scene costs about 90,000 units when `state.frame` is even
 * and about 103,000 when it is odd: the work of a scene that does the same
 * thing on every frame, made to depend on the counter.
 */
export function flashingApp(every = 'PT0.2S'): Record<string, unknown> {
  const scene = `=size(range(state.frame % 2 == 0 ? ${PAD_EVEN} : ${PAD_ODD})) > 0 ? range(40).map(i, {kind: 'rect', x: i / 40.0, y: 0.4, width: 0.02, height: 0.2, fill: (i + state.frame) % 2 == 0 ? 'text' : 'accent'}) : []`;
  return canvasApp('com.example.flashing', 'Flashing', scene, every);
}

/** A scene of the same shapes that costs a few hundred units. */
export const CHEAP_SCENE = `=range(40).map(i, {kind: 'rect', x: i / 40.0, y: 0.4, width: 0.02, height: 0.2, fill: (i + state.frame) % 2 == 0 ? 'text' : 'accent'})`;

/** The same canvas and rule, with the cheap scene. */
export function cheapAnimation(): Record<string, unknown> {
  return canvasApp('com.example.steady', 'Steady', CHEAP_SCENE, 'PT0.2S');
}

/** Columns and rows of the board of `boardApp`: 3,000 cells. */
export const BOARD_COLUMNS = 60;
export const BOARD_ROWS = 50;

/** The cells of rows `from` to `from + rows` of the board, as an expression: each a square whose color comes from its place. */
function cells(from: number, rows: number): string {
  return `range(${rows * BOARD_COLUMNS}).map(i, {kind: 'rect', x: i % ${BOARD_COLUMNS} / ${BOARD_COLUMNS}.0, y: (i / ${BOARD_COLUMNS} + ${from}) / ${BOARD_ROWS}.0, width: 0.014, height: 0.017, fill: (i * 7 + i / ${BOARD_COLUMNS}) % 5 == 0 ? 'accent' : (i % 3 == 0 ? 'text' : 'textMuted')})`;
}

/** The one shape that moves on each frame. */
const MOVER = `{kind: 'circle', id: 'mover', x: state.frame % ${BOARD_COLUMNS} / ${BOARD_COLUMNS}.0, y: 0.5, r: 0.02, fill: 'accent'}`;

/**
 * A board of 3,000 cells and one circle that a rule moves on each frame,
 * its scene built three ways: `one`, one expression for all of it; `groups`,
 * the board as two groups whose shapes are each an expression of their own,
 * and the circle a third; `derived`, the board's halves as two derived state
 * entries that read nothing a frame changes, and a scene that joins them.
 */
export function boardApp(how: 'one' | 'groups' | 'derived'): Record<string, unknown> {
  const half = BOARD_ROWS / 2;
  const scene =
    how === 'one'
      ? `=${cells(0, BOARD_ROWS)} + [${MOVER}]`
      : how === 'groups'
        ? [{ kind: 'group', shapes: `=${cells(0, half)}` }, { kind: 'group', shapes: `=${cells(half, half)}` }, `=${MOVER}`]
        : `=state.top + state.bottom + [${MOVER}]`;
  const app = canvasApp(`com.example.board-${how}`, 'Board', scene as string, 'PT0.2S');
  if (how === 'derived') {
    const state = app['state'] as Record<string, unknown>;
    state['top'] = { type: 'any', derive: cells(0, half), description: 'The cells of the top half of the board.' };
    state['bottom'] = { type: 'any', derive: cells(half, half), description: 'The cells of the bottom half of the board.' };
  }
  return app;
}
