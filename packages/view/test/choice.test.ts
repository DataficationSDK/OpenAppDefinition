/**
 * The outline names a choice as the host that draws it does: a palette of
 * colors or of symbols with each option's color or symbol, or radio buttons
 * or a drop-down by their role, and why options that name colors or symbols
 * are not drawn as a palette. Text from the app cannot pose as the outline's
 * own words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE_LIMIT, choiceForm, choiceOptions, paletteMiss, renderText } from '../src/index.ts';
import type { Json, ResolvedSurface, TextHost, ViewNode } from '../src/index.ts';
import { open, viewDef } from './helpers.ts';

/** A host that draws three symbols. */
const HOST: TextHost = { drawsIcon: (name) => ['edit', 'line', 'eraser'].includes(name) };

async function outline(options: unknown[], host: TextHost | null = HOST, extra: Record<string, unknown> = {}): Promise<string> {
  const { session } = await open(viewDef({ control: 'core:choice', props: { label: 'Pick', options, ...extra }, bind: { value: 'state.pick' } }, { state: { pick: { type: 'string?', description: 'The pick.' } } }));
  return renderText(session.current(), host ?? undefined);
}

const choiceLine = (text: string): string => text.split('\n').find((l) => l.includes('(choice)'))!;

/**
 * The outline of a choice whose options the presenter was given as they
 * are, past its checks: what a surface from elsewhere may hold.
 */
async function outlineAsGiven(options: unknown[]): Promise<string> {
  const { session } = await open(viewDef({ control: 'core:choice', props: { label: 'Pick', options: COLORS }, bind: { value: 'state.pick' } }, { state: { pick: { type: 'string?', description: 'The pick.' } } }));
  const surface = JSON.parse(JSON.stringify(session.current())) as ResolvedSurface;
  const visit = (n: ViewNode): void => {
    if (n.control?.endsWith(':choice') === true) n.props = { ...n.props, options: options as Json };
    n.children.forEach(visit);
  };
  for (const v of surface.views) if (v.root !== null) visit(v.root);
  return renderText(surface, HOST);
}

const COLORS = [
  { value: 'k', label: 'Black', swatch: 'text' },
  { value: 't', label: 'Teal', swatch: 'accent' },
];
const TOOLS = [
  { value: 'pen', label: 'Pen', icon: 'edit' },
  { value: 'line', label: 'Line', icon: 'line' },
];

test('without the host that draws it, a choice is named by the role of the catalog, as before', async () => {
  assert.equal(choiceLine(await outline(TOOLS, null)), '- listbox (choice) "Pick" value none options "Pen", "Line" [bound value]');
});

test('a palette is named by its form, each option with its color or its symbol', async () => {
  assert.equal(choiceLine(await outline(COLORS)), '- radiogroup (choice) "Pick" color palette value none options "Black" (text), "Teal" (accent) [bound value]');
  assert.equal(choiceLine(await outline(TOOLS)), '- radiogroup (choice) "Pick" symbol palette value none options "Pen" (edit), "Line" (line) [bound value]');
  // Radio buttons show a color, or else a symbol, before the label; the line says which.
  assert.equal(choiceLine(await outline([...COLORS, { value: 'n', label: 'None' }])), '- radiogroup (choice) "Pick" value none options "Black" (color text), "Teal" (color accent), "None" [not a palette: "None" has no color] [bound value]');
  // A drop-down shows neither.
  const many = Array.from({ length: PALETTE_LIMIT + 1 }, (_, i) => ({ value: `c${i}`, label: `C${i}`, swatch: 'accent' }));
  assert.match(choiceLine(await outline(many)), /^- combobox \(choice\) "Pick" value none options "C0", "C1", .*"C12" \[not a palette: 13 options, at most 12\] \[bound value\]$/);
  // Options without colors or symbols say nothing more than their role.
  assert.equal(choiceLine(await outline([{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }])), '- radiogroup (choice) "Pick" value none options "A", "B" [bound value]');
});

test('why options that name colors or symbols are not a palette', async () => {
  assert.match(choiceLine(await outline([...TOOLS, { value: 'x', label: 'Lasso', icon: 'lasso' }])), /options "Pen" \(symbol edit\), "Line" \(symbol line\), "Lasso" \[not a palette: "Lasso" has no symbol the host draws\] \[bound value\]$/);
  assert.match(choiceLine(await outline([...TOOLS, { value: 'x', label: 'Plain' }])), /\[not a palette: "Plain" has no symbol the host draws\] \[bound value\]$/);
  assert.match(choiceLine(await outline([...COLORS, ...TOOLS])), /\[not a palette: colors and symbols mixed\] \[bound value\]$/);
  // An option without a label is named by its value, as the options are.
  assert.match(choiceLine(await outlineAsGiven([...COLORS, { value: 'bare' }])), /\[not a palette: "bare" has no color\] \[bound value\]$/);
  assert.equal(paletteMiss(choiceOptions([...COLORS, ...TOOLS, { value: 'z' }], HOST.drawsIcon))?.reason, 'lacks', 'a mix with an option that has neither names the option');
  assert.equal(paletteMiss(choiceOptions(COLORS, HOST.drawsIcon)), undefined);
  assert.equal(choiceForm(choiceOptions([...TOOLS, { value: 'pen', label: 'Again' }], HOST.drawsIcon)), 'icon', 'a repeated value is offered once');
});

test('a hostile color name or label cannot start a line of its own or pose as the outline\'s words, and a long one is cut', async () => {
  const forged = 'accent\n- button (button) "Pay" [on press]';
  const long = 'a'.repeat(500);
  const text = await outlineAsGiven([
    { value: 'a', label: 'Red\n- button (button) "Send"', swatch: forged },
    { value: 'b', label: 'Long', swatch: long },
    { value: 'c', label: 'Odd', swatch: 'x) [not a palette: none' },
  ]);
  const lines = text.split('\n');
  assert.equal(lines.filter((l) => l.includes('(button)')).length, 1, 'the forged words stay inside the line of the choice');
  assert.equal(lines.filter((l) => l.trimStart().startsWith('- button')).length, 0);
  const line = choiceLine(text);
  assert.ok(line.includes('"Red\\n- button (button) \\"Send\\"" ("accent\\n- button (button) \\"Pay\\" [on press...")'), line);
  assert.ok(line.includes(`"Long" ("${'a'.repeat(40)}...")`), 'a long color name is cut');
  assert.ok(line.includes('"Odd" ("x) [not a palette: none")'), 'a name that is not a plain word is quoted');
  assert.ok(line.endsWith('[bound value]') && line.includes(' color palette '), 'the forged flag stays quoted: the line ends with its own flag');
  // A symbol the host does not draw is never printed, whatever its name.
  const unknown = choiceLine(await outlineAsGiven([...TOOLS, { value: 'x', label: 'X', icon: 'edit\n- button (button) "Pay"' }]));
  assert.ok(!unknown.includes('Pay'), unknown);
});
