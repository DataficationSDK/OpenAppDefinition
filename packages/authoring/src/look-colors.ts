/**
 * Names of a design's tokens that a control's props give and the design does
 * not have. A color is the name of a color of the design: for a name the
 * design lacks (`none` and `red` in the habit of SVG and CSS, a hex value) the
 * view paints another color of the design in its place and says so with the
 * diagnostic `view.design`, whose message leaves the name out (it may come
 * from the app's state). The host's own account of that diagnostic carries
 * the name, so a look can say which name it was, what is painted instead and
 * what to write. The same holds for a spacing and a motion of the design.
 */
import { designInMode } from '@openappdefinition/view';
import type { HostDiagnostic, ResolvedDesign, ViewNode } from '@openappdefinition/view';
import { said, token } from './look-fit.ts';
import { shortControl } from './look-scope.ts';

/** The control a canvas is drawn by. */
const CANVAS = 'org.openappdefinition.core:canvas';
/** The message of the view's diagnostic for a token a prop names that the design lacks, with the group and what is used instead. */
const MISSING = /^a (color|space|motion) token a prop names does not exist; (.+) is used instead$/;
/** Names given in a line, at most, and the longest a name is quoted. */
const MAX_NAMED = 3;
const NAMED_TEXT = 40;
/** The longest line, as the look keeps a problem line. */
const MAX_LINE = 500;
/** The design's names tried in a line, at most: more cannot fit in `MAX_LINE`, and a design may hold very many. */
const MAX_LISTED = 100;
/** Lines given for one written control in a look, at most: a name read from state may change on every act. */
export const MAX_LINES_PER_CONTROL = 3;
/** Names that mean no paint in SVG and CSS. */
const NO_PAINT = new Set(['none', 'transparent']);

type Group = 'color' | 'space' | 'motion';

const WORDS: Record<Group, { one: string; many: string; used: string }> = {
  color: { one: 'color', many: 'colors', used: 'painted' },
  space: { one: 'spacing', many: 'spacings', used: 'used' },
  motion: { one: 'motion', many: 'motions', used: 'used' },
};

/** A name a control gave and what is used in its place (`nothing` when the design lacks the fallback too). */
interface Missing {
  name: string;
  instead: string;
}

/** The names of a group of the design, in its base mode; empty when they cannot be read. */
function namesOf(design: ResolvedDesign | undefined, group: Group): string[] {
  if (design === undefined) return [];
  try {
    const table = designInMode(design, null).tokens[group];
    return table !== null && typeof table === 'object' ? Object.keys(table) : [];
  } catch {
    return [];
  }
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** Names in words: each quoted and cut, at most `MAX_NAMED`, then how many more. */
function namesWords(names: readonly string[]): string {
  const shown = names.slice(0, MAX_NAMED).map((n) => said(n, NAMED_TEXT));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * The line for one control and one group: which control, the names that are
 * not of the design, what is used instead, and what to write. `label` is the
 * control's accessible name, when it has one. At most `MAX_LINE` long: the
 * list of the design's names is cut first.
 */
export function missingLine(control: string | null, label: string | null, group: Group, missing: readonly Missing[], design: ResolvedDesign | undefined): string {
  const w = WORDS[group];
  const head = `the ${token(shortControl(control), 40)}${label === null || label === '' ? '' : ` ${said(label, 60)}`}: `;
  const names = [...new Set(missing.map((m) => m.name))];
  const insteads = [...new Set(missing.map((m) => m.instead))];
  const one = names.length === 1;
  const what = `${namesWords(names)} ${one ? 'is' : 'are'} not ${one ? `a ${w.one}` : w.many} of the design`;
  const pronoun = one ? 'its' : 'their';
  let instead: string;
  // What is used instead, each once: the fallback differs by prop (a shape's fill, its stroke, a background).
  const used = insteads.filter((i) => i !== 'nothing').map((i) => token(i, 40));
  const choices = used.length <= 1 ? used.join('') : `${used.slice(0, -1).join(', ')} or ${used[used.length - 1]}`;
  if (used.length === 0) instead = `so the prop is left without a ${w.one}`;
  else instead = `so ${choices} is ${w.used} in ${pronoun} place${used.length < insteads.length ? ', or nothing' : ''}`;
  // On a canvas a fill or a stroke left out paints nothing; its background, left out, is the surface color.
  const noPaint = group === 'color' && control === CANVAS && missing.some((m) => NO_PAINT.has(m.name.trim().toLowerCase()) && m.instead !== 'surface');
  const tails: string[] = [];
  if (noPaint) tails.push('to paint no fill or no stroke, leave the prop out (a gradient stop fades out with "opacity": 0)');
  // The design's names are given when a name is not one that means no paint.
  const all = noPaint && names.every((n) => NO_PAINT.has(n.trim().toLowerCase())) ? [] : namesOf(design, group);
  const make = (listed: number): string => {
    const list = all.slice(0, listed).map((n) => token(n, 40));
    const rest = all.length - list.length;
    const names = listed === 0 ? '' : `the ${w.many} of the design are ${list.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`;
    const parts = [...tails, ...(names === '' ? [] : [names])];
    return `${head}${what}, ${instead}${parts.length === 0 ? '' : `; ${parts.join('; ')}`}.`;
  };
  for (let listed = Math.min(all.length, MAX_LISTED); listed >= 0; listed--) {
    const line = make(listed);
    if (line.length <= MAX_LINE) return line;
  }
  const line = make(0);
  return line.length <= MAX_LINE ? line : line.slice(0, MAX_LINE);
}

/**
 * The lines of a screen about names its controls give that the design lacks,
 * each once in a look: a control is the written node (its pointer, so the
 * rows of a list share one line), and a line is given for a control and a
 * set of names once, at most `MAX_LINES_PER_CONTROL` for one control.
 */
export class MissingTokens {
  private readonly given = new Map<string, Set<string>>();

  lines(drawn: readonly ViewNode[], diagnostics: readonly HostDiagnostic[], design: ResolvedDesign | undefined): string[] {
    const nodes = new Map<string, ViewNode>();
    for (const n of drawn) nodes.set(n.key, n);
    // For each control drawn, in the order of the diagnostics: the names of each group, each once.
    const found = new Map<string, { node: ViewNode; group: Group; missing: Missing[] }>();
    for (const d of diagnostics) {
      if (d.code !== 'view.design' || d.key === undefined || typeof d.detail !== 'string') continue;
      const m = MISSING.exec(d.message);
      const node = nodes.get(d.key);
      if (m === null || node === undefined || !d.detail.startsWith('token: ')) continue;
      const group = m[1] as Group;
      const name = d.detail.slice('token: '.length);
      const control = `${JSON.stringify(d.part ?? [])} ${d.pointer ?? d.key}`;
      const at = `${control} ${group}`;
      let entry = found.get(at);
      if (entry === undefined) {
        entry = { node, group, missing: [] };
        found.set(at, entry);
      }
      if (!entry.missing.some((x) => x.name === name && x.instead === m[2])) entry.missing.push({ name, instead: m[2]! });
    }
    const out: string[] = [];
    for (const [at, { node, group, missing }] of found) {
      const set = JSON.stringify(missing.map((x) => [x.name, x.instead]).sort());
      let sets = this.given.get(at);
      if (sets === undefined) {
        sets = new Set();
        this.given.set(at, sets);
      }
      if (sets.has(set) || sets.size >= MAX_LINES_PER_CONTROL) continue;
      sets.add(set);
      out.push(missingLine(node.control, node.accessibility.label, group, missing, design));
    }
    return out;
  }
}
