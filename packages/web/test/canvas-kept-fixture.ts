/**
 * An app whose canvas scene can be drawn on even frames and cannot be
 * evaluated on odd ones: the scene reads `[0][state.frame % 2]`, an index
 * past the end of a one-element list on every odd frame. A square steps
 * across the canvas, one place per frame, so each good frame draws a
 * picture of its own. `tick` steps one frame and `fail` steps two, so the
 * scene fails for good while the frame stays odd; with `everyMs`, a rule
 * steps it on that period as an animated app does. The canvas takes the
 * arrow keys and Space and writes down what it heard, and the pointer's
 * presses.
 */
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

export interface BlinkOptions {
  /** The frame the app starts on: an odd one starts on a scene that cannot be drawn. Default 0. */
  start?: number;
  /** The canvas is the whole view (the app's card is the canvas), or stands above a line of what it heard. Default `alone`. */
  layout?: 'alone' | 'heard';
  /** A rule steps a frame on this period, in milliseconds. Default none. */
  everyMs?: number;
}

/** The scene: a square at the frame's place, which cannot be evaluated on an odd frame. */
export const BLINK_SCENE = "=[{kind: 'rect', x: 0.03 + 0.03 * (state.frame % 30) + [0][state.frame % 2], y: 0.25, width: 0.12, height: 0.5, fill: 'accent'}]";

export function blink(o: BlinkOptions = {}): Record<string, unknown> {
  const canvas = {
    control: 'core:canvas',
    id: 'screen',
    props: { label: 'Game screen', aspect: 2, keys: ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'Space'], scene: BLINK_SCENE },
    on: {
      key: [{ set: 'state.heard', to: "=state.heard + [event.key + ':' + event.phase]" }],
      pointer: [{ if: "event.phase == 'down'", then: [{ set: 'state.heard', to: "=state.heard + ['press']" }] }],
    },
  };
  const body = o.layout === 'heard' ? { control: 'core:stack', children: [canvas, { control: 'core:text', props: { value: "='Heard: ' + join(state.heard, ' ') + '.'" } }] } : canvas;
  return {
    oad: '0.2',
    id: 'com.example.blink',
    version: '1.0.0',
    meta: { name: 'Blink', description: 'A square steps across a canvas; on every other step its scene cannot be drawn.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    state: {
      frame: { type: 'integer', initial: o.start ?? 0 },
      heard: { type: 'string[]', initial: [] },
    },
    actions: {
      tick: { description: 'Steps one frame.', steps: [{ set: 'state.frame', to: '=state.frame + 1' }] },
      fail: { description: 'Steps two frames, so an odd frame stays odd.', steps: [{ set: 'state.frame', to: '=state.frame + 2' }] },
    },
    ...(o.everyMs === undefined ? {} : { rules: { step: { description: 'Steps one frame on a timer.', when: { every: `PT${(o.everyMs / 1000).toFixed(3)}S`, foreground: true }, do: [{ set: 'state.frame', to: '=state.frame + 1' }] } } }),
    surfaces: { visual: { start: 'play', views: { play: { title: 'Blink', body } } } },
  };
}
