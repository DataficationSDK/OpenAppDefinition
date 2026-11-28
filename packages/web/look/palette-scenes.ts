/**
 * Scenes of the look page for choices drawn as palettes and a canvas with a
 * strip of tools: a palette of colors and one of symbols alone, in a row
 * with a text field and a button, picked, disabled and invalid, and a
 * choice that names more colors than a palette holds; and a canvas whose
 * strip holds more tools than fit beside its surface, so that the strip
 * scrolls; and canvases whose tools slot holds settings as well, drawn in a
 * bar across the foot of the card: a whiteboard of five colors and a pen
 * size, tools whose settings follow the chosen tool, and a slot that holds
 * only settings.
 */
import type { Json, ViewNode } from '@openappdefinition/view';
import { n } from './session.ts';
import type { Scene, SceneState } from './session.ts';

type Rec = Record<string, Json>;

const INKS: Rec[] = [
  { value: 'text', label: 'Black', swatch: 'text' },
  { value: 'accent', label: 'Teal', swatch: 'accent' },
  { value: 'danger', label: 'Red', swatch: 'danger' },
  { value: 'success', label: 'Green', swatch: 'success' },
  { value: 'warning', label: 'Amber', swatch: 'warning' },
  { value: 'info', label: 'Blue', swatch: 'info' },
];

/** The ten symbols for drawing apps, as a canvas's tools name them. */
const DRAWING: Rec[] = [
  { value: 'pointer', label: 'Select', icon: 'pointer' },
  { value: 'hand', label: 'Move', icon: 'hand' },
  { value: 'pen', label: 'Pen', icon: 'edit' },
  { value: 'line', label: 'Line', icon: 'line' },
  { value: 'rectangle', label: 'Rectangle', icon: 'rectangle' },
  { value: 'ellipse', label: 'Ellipse', icon: 'ellipse' },
  { value: 'text', label: 'Text', icon: 'text' },
  { value: 'fill', label: 'Fill', icon: 'fill' },
  { value: 'eraser', label: 'Eraser', icon: 'eraser' },
];

const group = (title: string, children: ViewNode[], key: string): ViewNode => n('group', { title }, { key, children });
const stack = (children: ViewNode[], props: Rec = {}, key?: string): ViewNode => n('stack', props, { children, ...(key === undefined ? {} : { key }) });
const button = (label: string, props: Rec, key: string): ViewNode => n('button', { label, ...props }, { key, events: ['press'], handled: ['press'] });

function choice(state: SceneState, key: string, props: Rec, fallback: Json, extra: Partial<ViewNode> = {}): ViewNode {
  const value = state.get<Json>(key, 'value', fallback);
  return n('choice', { ...props, value }, { key, events: ['change'], writable: { value: 'local' }, ...extra });
}

/** Palettes of colors and of symbols: alone, beside a text field and a button, disabled and invalid, and more colors than a palette holds. */
export const palettes: Scene = (state) => {
  const name = state.get<Json>('/p/name', 'value', 'Front garden');
  const many = Array.from({ length: 13 }, (_, i): Rec => ({ value: `c${i}`, label: `Color ${i + 1}`, swatch: i % 2 === 0 ? 'accent' : 'info' }));
  const root = stack(
    [
      group('Palettes', [
        stack([
          choice(state, '/p/tool', { label: 'Tool', options: DRAWING.slice(0, 6) }, 'pen'),
          choice(state, '/p/ink', { label: 'Ink', hint: 'The color of new lines', options: INKS }, 'accent'),
        ], { gap: 'large' }),
      ], '/p/alone'),
      group('In a row', [
        stack([
          n('textInput', { label: 'Name', value: name }, { key: '/p/name', events: ['change'], writable: { value: 'local' } }),
          choice(state, '/p/row-tool', { label: 'Tool', options: DRAWING.slice(0, 4) }, 'pointer'),
          choice(state, '/p/row-ink', { label: 'Ink', options: INKS.slice(0, 4) }, 'text'),
          button('Save', { emphasis: 'high' }, '/p/save'),
        ], { direction: 'horizontal', gap: 'medium', align: 'end' }, '/p/row'),
      ], '/p/in-a-row'),
      group('Disabled, invalid and too many', [
        stack([
          choice(state, '/p/off', { label: 'Tool', options: DRAWING.slice(0, 4) }, 'line', { disabled: true }),
          choice(state, '/p/bad', { label: 'Ink', options: INKS.slice(0, 4) }, null, { problems: [{ code: 'error', message: 'Pick an ink.' }] }),
          choice(state, '/p/many', { label: 'Thirteen colors', options: many }, 'c0'),
        ], { gap: 'large' }),
      ], '/p/other'),
    ],
    { gap: 'large' },
    '/p',
  );
  return { title: 'Palettes', root, tables: [] };
};

/** A canvas with actions on its title bar and more tools than fit beside its surface, so that the strip scrolls. */
export const canvasTools: Scene = (state) => {
  const tools = stack(
    [
      choice(state, '/ct/tool', { label: 'Tool', options: DRAWING }, 'pen'),
      choice(state, '/ct/ink', { label: 'Ink', options: INKS }, 'accent'),
      button('Clear the drawing', { icon: 'delete', iconOnly: true, emphasis: 'low' }, '/ct/clear'),
    ],
    {},
    '/ct/tools',
  );
  const actions = stack(
    [button('Undo', { icon: 'undo', iconOnly: true, emphasis: 'low' }, '/ct/undo'), button('Redo', { icon: 'redo', iconOnly: true, emphasis: 'low' }, '/ct/redo')],
    { direction: 'horizontal' },
    '/ct/actions',
  );
  const scene: Json = [
    { kind: 'rect', x: 0.1, y: 0.2, width: 0.28, height: 0.5, fill: 'accent' },
    { kind: 'circle', x: 0.64, y: 0.42, r: 0.1, fill: 'warning' },
    { kind: 'line', x: 0.1, y: 0.86, x2: 0.9, y2: 0.82, stroke: 'text', strokeWidth: 0.006 },
  ];
  const board = n('canvas', { label: 'Sketch', summary: 'A box, a circle and a line.', aspect: 2.4, scene }, { key: '/ct/board', events: ['pointer'], handled: ['pointer'], slots: { tools: [{ id: '', nodes: [tools] }], actions: [{ id: '', nodes: [actions] }] } });
  return { title: 'Canvas with tools', root: stack([board], {}, '/ct'), tables: [] };
};

const WHITEBOARD: Rec[] = [
  { value: 'text', label: 'Black', swatch: 'text' },
  { value: 'danger', label: 'Red', swatch: 'danger' },
  { value: 'info', label: 'Blue', swatch: 'info' },
  { value: 'success', label: 'Green', swatch: 'success' },
  { value: 'accent', label: 'Teal', swatch: 'accent' },
];

function slider(state: SceneState, key: string, label: string, min: number, max: number, fallback: number): ViewNode {
  return n('slider', { label, min, max, step: 1, value: state.get<Json>(key, 'value', fallback) }, { key, events: ['change'], writable: { value: 'local' } });
}

/**
 * Canvases with settings among their tools: a whiteboard (five colors and a
 * pen size), a sketch whose settings follow the chosen tool (the pen has a
 * size and an opacity, text a size, the eraser and the pointer none), and a
 * picture whose slot holds only a setting.
 */
export const canvasSettings: Scene = (state) => {
  const undoClear = (key: string): ViewNode => stack(
    [button('Undo', { icon: 'undo', iconOnly: true, emphasis: 'low' }, `${key}/undo`), button('Clear', { icon: 'delete', iconOnly: true, emphasis: 'low' }, `${key}/clear`)],
    { direction: 'horizontal' },
    `${key}/actions`,
  );
  const scene: Json = [
    { kind: 'line', x: 0.12, y: 0.3, x2: 0.3, y2: 0.22, stroke: 'text', strokeWidth: 0.008 },
    { kind: 'line', x: 0.3, y: 0.22, x2: 0.46, y2: 0.36, stroke: 'text', strokeWidth: 0.008 },
    { kind: 'line', x: 0.46, y: 0.36, x2: 0.62, y2: 0.24, stroke: 'accent', strokeWidth: 0.012 },
    { kind: 'line', x: 0.2, y: 0.7, x2: 0.78, y2: 0.66, stroke: 'danger', strokeWidth: 0.006 },
  ];
  const board = (key: string, label: string, tools: ViewNode[], aspect: number): ViewNode =>
    n('canvas', { label, aspect, scene }, { key, events: ['pointer'], handled: ['pointer'], slots: { tools: [{ id: '', nodes: [stack(tools, {}, `${key}/tools`)] }], actions: [{ id: '', nodes: [undoClear(key)] }] } });
  const tool = state.get<Json>('/cs/sketch/tool', 'value', 'pen');
  const sketchTools = [
    choice(state, '/cs/sketch/tool', { label: 'Tool', options: [DRAWING[0]!, DRAWING[2]!, DRAWING[6]!, DRAWING[8]!] }, 'pen'),
    choice(state, '/cs/sketch/ink', { label: 'Ink', options: INKS.slice(0, 3) }, 'accent'),
    ...(tool === 'pen' ? [slider(state, '/cs/sketch/size', 'Pen size', 1, 12, 4), slider(state, '/cs/sketch/opacity', 'Opacity', 10, 100, 100)] : []),
    ...(tool === 'text' ? [slider(state, '/cs/sketch/font', 'Text size', 8, 72, 18)] : []),
  ];
  const root = stack(
    [
      board('/cs/whiteboard', 'Whiteboard', [choice(state, '/cs/whiteboard/ink', { label: 'Color', options: WHITEBOARD }, 'text'), slider(state, '/cs/whiteboard/size', 'Pen size', 1, 12, 4)], 1.6),
      board('/cs/sketch', 'Sketch', sketchTools, 1.6),
      n('canvas', { label: 'Picture', aspect: 3, scene }, { key: '/cs/picture', slots: { tools: [{ id: '', nodes: [slider(state, '/cs/picture/zoom', 'Zoom', 1, 8, 2)] }] } }),
    ],
    { gap: 'large' },
    '/cs',
  );
  return { title: 'Canvas with settings', root, tables: [] };
};

export const PALETTE_SCENES: Record<string, Scene> = { palettes, canvasTools, canvasSettings };
