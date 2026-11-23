/**
 * Steps and dynamic values in words: "set goal to the amount given",
 * "call bank to list transactions", "send approve to the approval process
 * for the request whose id is the id given".
 */
import { operation, stepKind } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, parsePath } from '@openappdefinition/expr';
import type { PathSegment } from '@openappdefinition/expr';
import { phraseExpression } from './expression.ts';
import type { ExpressionContext } from './expression.ts';
import type { Line, Text } from './model.ts';
import { cat, count, isNameShaped, lit, line, nm, num, singular, t, words } from './text.ts';
import { sensitivity } from './surface.ts';
import { withholding } from './withhold.ts';
import type { Origin, Withholding } from './withhold.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';

export interface StepContext extends ExpressionContext {
  linked: Linked;
  /**
   * Names of the state entries whose values are withheld. Default: the
   * entries that are sensitive in the linked definition.
   */
  sensitive?: ReadonlySet<string>;
  /** In the steps of a collection flow, the state entry `item` belongs to. */
  itemEntry?: string;
  /** Local names whose value may reach a sensitive entry; worked out when a list of steps is first described. */
  reachingLocals?: ReadonlySet<string>;
  /** Where the steps sit (an action, rule, flow move or view), so the analysis of what reaches a sensitive entry can answer for them. */
  origin?: Origin;
}

/** The entries that are sensitive in a definition, as the "Sensitivity" section of core.md decides. */
export function sensitiveEntries(linked: Linked): Set<string> {
  return new Set(sensitivity(linked).sensitive);
}

function parseTarget(path: string): PathSegment[] | undefined {
  try {
    return parsePath(path, { selectors: true });
  } catch {
    return undefined;
  }
}

/** The state entry a write target such as `state.pin`, `state.card.number` or `state.rows[id=x].note` names, if it is one. */
export function targetEntry(path: unknown): string | undefined {
  if (typeof path !== 'string') return undefined;
  const segs = parseTarget(path);
  return segs !== undefined && segs[0] === 'state' && typeof segs[1] === 'string' ? segs[1] : undefined;
}

/** Whether an expression's syntax tree holds a literal value (anything but `null`), or a template with literal text. */
function treeHasLiteral(node: unknown, depth = 0): boolean {
  if (depth > 200) return true;
  if (Array.isArray(node)) return node.some((n) => treeHasLiteral(n, depth + 1));
  if (!isObject(node)) return false;
  if (node['kind'] === 'literal') return node['value'] !== null;
  if (node['kind'] === 'template' && Array.isArray(node['strings']) && node['strings'].some((x) => x !== '')) return true;
  return Object.values(node).some((v) => treeHasLiteral(v, depth + 1));
}

/**
 * Whether a dynamic value holds a value written out in the definition: a
 * literal, or an expression with a literal in it. Anything that cannot be
 * parsed counts as holding one.
 */
export function hasLiteral(value: unknown, depth = 0): boolean {
  if (depth > 40) return true;
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    if (!value.startsWith('=') || value.startsWith('==')) return true;
    try {
      return treeHasLiteral(parse(value.slice(1)));
    } catch {
      return true;
    }
  }
  if (Array.isArray(value)) return value.some((v) => hasLiteral(v, depth + 1));
  if (isObject(value)) return Object.values(value).some((v) => hasLiteral(v, depth + 1));
  return true;
}

/** The words that stand in for a value of a sensitive entry. */
export const WITHHELD_VALUE = 'a value that is not shown because the entry is sensitive';

/** The words that stand in for a value written in the definition that may end up in a sensitive entry. */
export const WITHHELD_WRITTEN = 'a value written in the definition, not shown because it may be stored in a sensitive entry';

/** A dynamic value in words, with one line per field when it is a record or list. */
export interface ValueWords {
  text: Text;
  fields?: Line[];
}

const MAX_FIELDS = 40;
const MAX_STEP_DEPTH = 40;

/** A dynamic value (core section 3.2) in words. */
export function describeValue(value: unknown, ctx: ExpressionContext, pointer: string, depth = 0): ValueWords {
  if (typeof value === 'string') {
    if (value.startsWith('==')) return { text: [lit(value.slice(1))] };
    if (value.startsWith('=')) return { text: phraseExpression(value.slice(1), { ...ctx, condition: false }) };
    if (value === '') return { text: [t('empty text')] };
    return { text: [lit(value)] };
  }
  if (typeof value === 'number') return { text: [t(num(value))] };
  if (typeof value === 'boolean') return { text: [t(String(value))] };
  if (value === null || value === undefined) return { text: [t('nothing')] };
  if (depth > 6) return { text: [t('a nested value')] };
  if (Array.isArray(value)) {
    if (value.length === 0) return { text: [t('an empty list')] };
    const fields = value.slice(0, MAX_FIELDS).map((v, i) => fieldLine([t(`entry ${num(i + 1)}`)], v, ctx, `${pointer}/${i}`, depth));
    if (value.length > MAX_FIELDS) fields.push(line([t(`and ${num(value.length - MAX_FIELDS)} more entries`)]));
    return { text: [t(`a list of ${count(value.length, 'entry', 'entries')}`)], fields };
  }
  if (isObject(value)) {
    const entries = entriesOf(value);
    if (entries.length === 0) return { text: [t('an empty record')] };
    const fields = entries.slice(0, MAX_FIELDS).map(([k, v]) => fieldLine([nm(k)], v, ctx, `${pointer}/${escape(k)}`, depth));
    if (entries.length > MAX_FIELDS) fields.push(line([t(`and ${num(entries.length - MAX_FIELDS)} more fields`)]));
    return { text: [t('a record')], fields };
  }
  return { text: [t('a value')] };
}

function escape(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function fieldLine(label: Text, value: unknown, ctx: ExpressionContext, pointer: string, depth: number): Line {
  const v = describeValue(value, ctx, pointer, depth + 1);
  if (v.fields !== undefined) return line(cat(label, ': ', v.text, ' with:'), pointer, 'field', v.fields);
  return line(cat(label, ': ', v.text), pointer, 'field');
}

/** `text` followed by ` with:` and field lines, or ` V` inline. */
function withValue(head: Text, value: unknown, ctx: ExpressionContext, pointer: string, connector: string): { text: Text; children?: Line[] } {
  if (value === undefined) return { text: head };
  const v = describeValue(value, ctx, pointer);
  const join = connector === '' ? ' ' : ` ${connector} `;
  if (v.fields !== undefined) {
    if (connector === 'with' && v.text.length === 1 && v.text[0]!.type === 'text' && v.text[0]!.text === 'a record') return { text: cat(head, ', with:'), children: v.fields };
    return { text: cat(head, join, v.text, ' with:'), children: v.fields };
  }
  return { text: cat(head, join, v.text) };
}

/**
 * The words for a writable path such as `state.form.amount`, `item.note` or
 * `state.answers[id=item.id].note` ("note of the answer whose id is the
 * item's id").
 */
export function pathWords(path: unknown, ctx: ExpressionContext): Text {
  if (typeof path !== 'string') return [t('an unknown place')];
  if (path === 'item') return ctx.item?.noun !== undefined ? [t(`the ${ctx.item.noun}`)] : [t('the item')];
  const segs = path.includes('[') ? parseTarget(path) : undefined;
  if (segs === undefined || segs.every((seg) => typeof seg === 'string')) return phraseExpression(path, { ...ctx, condition: false, locals: [] });
  // The names up to the first selector read as an expression; each selector picks one element.
  const first = segs.findIndex((seg) => typeof seg !== 'string');
  const head = segs.slice(0, first) as string[];
  let base = phraseExpression(head.join('.'), { ...ctx, condition: false, locals: [] });
  let plainList = head.length === 2 && head[0] === 'state';
  let listName = head[head.length - 1] ?? '';
  let inElement = false;
  for (let i = first; i < segs.length; i++) {
    const seg = segs[i]!;
    if (typeof seg === 'string') {
      const next = segs[i + 1];
      if (next !== undefined && typeof next !== 'string') {
        // A list inside the selected element, about to be selected from.
        listName = seg;
        plainList = false;
        inElement = true;
        continue;
      }
      base = cat(nm(seg), ' of ', base);
      continue;
    }
    const value = phraseExpression(seg.expr, { ...ctx, condition: false });
    const noun = isNameShaped(listName) ? singular(words(listName)) : undefined;
    const pick = cat(` whose `, nm(seg.field), ' is ', value);
    if (inElement) base = noun !== undefined ? cat(`the ${noun}`, pick, ' in ', base) : cat('the entry of ', nm(listName), pick, ' in ', base);
    else if (plainList && noun !== undefined) base = cat(`the ${noun}`, pick);
    else base = cat('the entry of ', base, pick);
    inElement = false;
    plainList = false;
  }
  return base;
}

/** Words for an operation name such as `listTransactions`: "list transactions". */
function operationWords(ref: string): Text {
  const dot = ref.indexOf('.');
  if (dot < 0 || !isNameShaped(ref.slice(0, dot)) || !isNameShaped(ref.slice(dot + 1))) return [lit(ref)];
  return cat(nm(ref.slice(0, dot)), ' to ', words(ref.slice(dot + 1)));
}

/** The noun for one element of a collection flow, from its collection path: `state.requests` gives "request". */
export function itemNoun(collection: unknown): string {
  if (typeof collection !== 'string') return 'entry';
  const last = collection.split('.').pop() ?? '';
  if (!isNameShaped(last)) return 'entry';
  const w = words(last);
  return singular(w) ?? `entry of ${w}`;
}

/** Whether a list of steps holds a `return` or `fail` at any depth. */
function endsWork(steps: unknown, depth: number): boolean {
  if (!Array.isArray(steps) || depth > MAX_STEP_DEPTH) return depth > MAX_STEP_DEPTH;
  return steps.some((step) => {
    const kind = stepKind(step);
    if (kind === 'return' || kind === 'fail') return true;
    return ['then', 'else', 'do', 'onError'].some((key) => endsWork(own(step, key), depth + 1));
  });
}

class StepWriter {
  private readonly linked: Linked;
  private readonly sensitive: ReadonlySet<string>;
  private readonly wh: Withholding;

  constructor(linked: Linked, sensitive?: ReadonlySet<string>) {
    this.linked = linked;
    this.sensitive = sensitive ?? sensitiveEntries(linked);
    this.wh = withholding(linked, this.sensitive);
  }

  /**
   * A `with` value: a field that may reach a sensitive entry, and holds a
   * value written in the definition, is not shown. A whole `with` that is
   * computed is not shown when any field may reach one.
   */
  private fed(head: Text, value: unknown, reaches: (field: string) => boolean, ctx: StepContext, pointer: string): { text: Text; children?: Line[] } {
    if (value === undefined) return { text: head };
    // A whole `with` computed at once cannot be followed field by field, so a value written in it is not shown.
    if (!isObject(value)) return hasLiteral(value) ? { text: cat(head, ` with ${WITHHELD_WRITTEN}`) } : withValue(head, value, ctx, pointer, 'with');
    const entries = entriesOf(value);
    if (entries.length === 0 || !entries.some(([k, v]) => hasLiteral(v) && reaches(k))) return withValue(head, value, ctx, pointer, 'with');
    const fields = entries.slice(0, MAX_FIELDS).map(([k, v]) => (reaches(k) && hasLiteral(v) ? line(cat(nm(k), `: ${WITHHELD_WRITTEN}`), `${pointer}/${escape(k)}`, 'field') : fieldLine([nm(k)], v, ctx, `${pointer}/${escape(k)}`, 0)));
    if (entries.length > MAX_FIELDS) fields.push(line([t(`and ${num(entries.length - MAX_FIELDS)} more fields`)]));
    return { text: cat(head, ', with:'), children: fields };
  }

  /** Whether the result name of a step may reach a sensitive entry, so what the step is given is not shown where it is written. */
  private named(step: unknown, ctx: StepContext): boolean {
    const as = asString(own(step, 'as'));
    return as !== undefined && ctx.reachingLocals?.has(as) === true;
  }

  /**
   * Whether a write to this target must not show a value written in the
   * definition: `sensitive` when the target is a sensitive entry, `reaches`
   * when what is written there may end up in one.
   */
  private hidden(path: unknown, ctx: StepContext): 'sensitive' | 'reaches' | false {
    const entry = targetEntry(path) ?? (typeof path === 'string' && /^item(\.|$)/.test(path) ? ctx.itemEntry : undefined);
    if (entry !== undefined && this.sensitive.has(entry)) return 'sensitive';
    return this.wh.target(path, ctx.origin ?? { kind: 'unknown' }, ctx.itemEntry) ? 'reaches' : false;
  }

  steps(steps: unknown, pointer: string, ctx: StepContext, depth: number): Line[] {
    if (!Array.isArray(steps)) return [];
    if (depth > MAX_STEP_DEPTH) return [line([t('further steps, nested too deeply to show')], pointer, 'step')];
    let locals = [...(ctx.locals ?? [])];
    ctx = this.scoped(steps, ctx);
    const out: Line[] = [];
    steps.forEach((step, i) => {
      const p = `${pointer}/${i}`;
      out.push(...this.step(step, p, { ...ctx, locals }, depth));
      const kind = stepKind(step);
      const as = kind === 'let' ? asString(own(step, 'let')) : asString(own(step, 'as'));
      if (as !== undefined && (kind === 'call' || kind === 'run' || kind === 'code' || kind === 'let') && !locals.includes(as)) locals = [...locals, as];
    });
    return out;
  }

  /** The context with the local names that may reach a sensitive entry, worked out once for the outermost list of steps. */
  private scoped(steps: unknown[], ctx: StepContext): StepContext {
    if (ctx.reachingLocals !== undefined) return ctx;
    return { ...ctx, reachingLocals: this.wh.locals(steps, ctx.origin ?? { kind: 'unknown' }) };
  }

  /** A handler: one step or an array of steps. */
  handler(handler: unknown, pointer: string, ctx: StepContext, depth: number): Line[] {
    return Array.isArray(handler) ? this.steps(handler, pointer, ctx, depth) : this.step(handler, pointer, this.scoped([handler], ctx), depth);
  }

  /**
   * What happens when a `call`, `run` or `code` step fails. With `onError`
   * or `orElse` the step handles its own failure: the `onError` steps run,
   * the `as` name is bound to `orElse` (or nothing), and the work carries on
   * with the next step. Without either, the failure ends the work.
   */
  private onError(step: unknown, p: string, ctx: StepContext, depth: number): Line[] {
    const handler = own(step, 'onError');
    const hasElse = isObject(step) && Object.hasOwn(step, 'orElse');
    if (!Array.isArray(handler) && !hasElse) return [];
    const as = asString(own(step, 'as'));
    let bound: Text = [];
    let fields: Line[] | undefined;
    if (as !== undefined) {
      const orElse = own(step, 'orElse');
      const fallback = !hasElse ? { text: [t('nothing')] } : ctx.reachingLocals?.has(as) === true && hasLiteral(orElse) ? { text: [t(WITHHELD_WRITTEN)] } : describeValue(orElse, { ...ctx, condition: false }, `${p}/orElse`);
      bound = cat(', with ', nm(as), ' set to ', fallback.text);
      fields = fallback.fields;
    } else if (hasElse) bound = [t(' (its fallback value is not kept, because the result is not named)')];
    const carryOn = cat('it carries on with the next step', bound, fields !== undefined ? ' with:' : '.');
    if (!Array.isArray(handler) || handler.length === 0) {
      const pointer = Array.isArray(handler) ? `${p}/onError` : `${p}/orElse`;
      return [line(cat('If that fails, ', carryOn), pointer, 'onError', fields)];
    }
    const inner = this.steps(handler, `${p}/onError`, ctx, depth + 1);
    const lastKind = stepKind(handler[handler.length - 1]);
    // `return` and `fail` end the whole work from any depth, so the work carries on only when they did not run.
    if (lastKind === 'return' || lastKind === 'fail') return [line([t('If that fails:')], `${p}/onError`, 'onError', inner)];
    const then = endsWork(handler, 0) ? 'then, unless those steps ended the work, ' : 'then ';
    return [line([t('If that fails:')], `${p}/onError`, 'onError', [...inner, line(cat(then, carryOn), hasElse ? `${p}/orElse` : `${p}/onError`, 'onError', fields)])];
  }

  /** A `once` key: the effect happens at most once for it. */
  private once(step: unknown, p: string, ctx: StepContext): Line[] {
    if (!isObject(step) || !Object.hasOwn(step, 'once')) return [];
    const key = describeValue(step['once'], { ...ctx, condition: false }, `${p}/once`).text;
    return [line(cat('It takes effect at most once for the key ', key, ': a repeat with the same input gives back the earlier result without acting again, and a repeat with a different input fails.'), `${p}/once`, 'once')];
  }

  private asSuffix(step: unknown): Text {
    const as = asString(own(step, 'as'));
    return as === undefined ? [] : cat(', keeping the result as ', nm(as));
  }

  step(step: unknown, p: string, ctx: StepContext, depth: number): Line[] {
    if (!isObject(step)) return [line([t('a step that is not well formed')], p, 'step')];
    const kind = stepKind(step);
    const expr = (source: unknown, extra: Partial<ExpressionContext> = {}): Text =>
      typeof source === 'string' ? phraseExpression(source, { ...ctx, ...extra }) : [t('a missing condition')];
    switch (kind) {
      case 'set': {
        const target = pathWords(step['set'], ctx);
        if (step['to'] === null) return [line(cat('clear ', target), p, 'step')];
        const hideSet = this.hidden(step['set'], ctx);
        if (hideSet !== false && hasLiteral(step['to'])) return [line(cat('set ', target, ` to ${hideSet === 'sensitive' ? WITHHELD_VALUE : WITHHELD_WRITTEN}`), p, 'step')];
        const w = withValue(cat('set ', target), step['to'], ctx, `${p}/to`, 'to');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'append': {
        const target = pathWords(step['append'], ctx);
        const hideAppend = this.hidden(step['append'], ctx);
        if (hideAppend !== false && hasLiteral(step['value'])) return [line(cat(`add ${hideAppend === 'sensitive' ? WITHHELD_VALUE : WITHHELD_WRITTEN} to `, target), p, 'step')];
        const v = describeValue(step['value'], ctx, `${p}/value`);
        if (v.fields !== undefined) return [line(cat('add an entry to ', target, ' with:'), p, 'step', v.fields)];
        return [line(cat('add ', v.text, ' to ', target), p, 'step')];
      }
      case 'let': {
        const name = asString(step['let']) ?? '';
        if (ctx.reachingLocals?.has(name) === true && hasLiteral(step['to'])) return [line(cat('keep a value written in the definition as ', nm(name), ' for the steps that follow (the value is not shown because it may be stored in a sensitive entry)'), p, 'step')];
        const v = describeValue(step['to'], ctx, `${p}/to`);
        if (v.fields !== undefined) return [line(cat('keep ', v.text, ' as ', nm(name), ' for the steps that follow, with:'), p, 'step', v.fields)];
        return [line(cat('keep ', v.text, ' as ', nm(name), ' for the steps that follow'), p, 'step')];
      }
      case 'refresh':
        return [line(cat('ask for ', pathWords(step['refresh'], ctx), ' to be fetched again now, without waiting for it'), p, 'step')];
      case 'remove':
        if (this.hidden(step['remove'], ctx) === 'sensitive' && typeof step['where'] === 'string' && hasLiteral(`=${step['where']}`)) {
          return [line(cat('remove from ', pathWords(step['remove'], ctx), ' every entry that meets a condition that is not shown because the entry is sensitive'), p, 'step')];
        }
        return [line(cat('remove from ', pathWords(step['remove'], ctx), ' every entry where ', expr(step['where'], { item: { its: true }, condition: true })), p, 'step')];
      case 'patch': {
        const target = pathWords(step['patch'], ctx);
        const where = step['where'];
        const hide = this.hidden(step['patch'], ctx);
        const hideWhere = hide === 'sensitive' && typeof where === 'string' && hasLiteral(`=${where}`);
        const head =
          where === undefined
            ? cat('change ', target)
            : hideWhere
              ? cat('in ', target, ', change every entry that meets a condition that is not shown because the entry is sensitive')
              : cat('in ', target, ', change every entry where ', expr(where, { item: { its: true }, condition: true }));
        if (hide !== false && hasLiteral(step['with'])) return [line(cat(head, ` by merging in ${hide === 'sensitive' ? WITHHELD_VALUE : WITHHELD_WRITTEN}`), p, 'step')];
        // In the `with` of a patch that has `where`, `item` and `index` are the element being changed.
        const v = describeValue(step['with'], where === undefined ? ctx : { ...ctx, item: { its: true } }, `${p}/with`);
        if (v.fields !== undefined) return [line(cat(head, ', setting:'), p, 'step', v.fields)];
        return [line(cat(head, ' by merging in ', v.text), p, 'step')];
      }
      case 'call': {
        const ref = asString(step['call']) ?? '';
        const op = operation(this.linked, ref);
        let head = cat('call ', operationWords(ref));
        if (op?.operation.effect === 'external') head = cat(head, ' (this acts outside the app)');
        else if (op?.operation.effect === 'write') head = cat(head, ' (this changes data held by ', nm(op.capability), ')');
        const named = this.named(step, ctx);
        const w = this.fed(cat(head, this.asSuffix(step)), step['with'], () => named, ctx, `${p}/with`);
        return [line(w.text, p, 'step', [...(w.children ?? []), ...this.once(step, p, ctx), ...this.onError(step, p, ctx, depth)])];
      }
      case 'run': {
        const ref = asString(step['run']) ?? '';
        const dot = ref.indexOf('.');
        const head = dot > 0 ? cat('run the action ', nm(ref.slice(dot + 1)), ' of the ', nm(ref.slice(0, dot)), ' part') : cat('run the action ', nm(ref));
        const named = this.named(step, ctx);
        const w = this.fed(cat(head, this.asSuffix(step)), step['with'], (field) => named || this.wh.input(ref, field), ctx, `${p}/with`);
        return [line(w.text, p, 'step', [...(w.children ?? []), ...this.onError(step, p, ctx, depth)])];
      }
      case 'code': {
        const named = this.named(step, ctx);
        const w = this.fed(cat('run the code module ', nm(asString(step['code']) ?? ''), this.asSuffix(step)), step['with'], () => named, ctx, `${p}/with`);
        return [line(w.text, p, 'step', [...(w.children ?? []), ...this.onError(step, p, ctx, depth)])];
      }
      case 'send': {
        const flowName = asString(step['to']) ?? '';
        const flow = own(own(this.linked.definition, 'flows'), flowName);
        const over = own(flow, 'over');
        let head = cat('send ', nm(asString(step['send']) ?? ''), ' to the ', nm(flowName), ' process');
        if (isObject(over) && step['key'] !== undefined) {
          const key = describeValue(step['key'], ctx, `${p}/key`);
          const keyField = asString(over['key']);
          head = cat(head, ` for the ${itemNoun(over['collection'])} whose `, keyField !== undefined ? [nm(keyField)] : [t('key')], ' is ', key.text);
        }
        const event = asString(step['send']) ?? '';
        const w = this.fed(head, step['with'], (field) => this.wh.event(flowName, event, field), ctx, `${p}/with`);
        return [line(w.text, p, 'step', w.children)];
      }
      case 'emit': {
        const name = asString(step['emit']) ?? '';
        const w = this.fed(cat('announce the event ', nm(name)), step['with'], (field) => this.wh.emitted(name, field), ctx, `${p}/with`);
        return [line(w.text, p, 'step', w.children)];
      }
      case 'if': {
        const out = [line(cat('if ', expr(step['if'], { condition: true }), ':'), p, 'step', this.steps(step['then'], `${p}/then`, ctx, depth + 1))];
        if (Array.isArray(step['else']) && step['else'].length > 0) out.push(line([t('otherwise:')], `${p}/else`, 'step', this.steps(step['else'], `${p}/else`, ctx, depth + 1)));
        return out;
      }
      case 'each': {
        const as = asString(step['as']);
        const indexAs = asString(step['indexAs']);
        const listHidden = ctx.reachingLocals?.has(as ?? 'item') === true && typeof step['each'] === 'string' && hasLiteral(`=${step['each']}`);
        const list = listHidden ? [t(`${WITHHELD_WRITTEN.replace('a value', 'a list')}`)] : expr(step['each']);
        const head = cat('for each entry of ', list, as !== undefined ? cat(', called ', nm(as)) : [], indexAs !== undefined ? cat(', with its position (counting from 0) called ', nm(indexAs)) : [], ':');
        const locals = [...(ctx.locals ?? []), ...(as !== undefined ? [as] : []), ...(indexAs !== undefined ? [indexAs] : [])];
        const inner: StepContext = as === undefined ? { ...ctx, locals, item: { noun: 'current entry' } } : { ...ctx, locals };
        return [line(head, p, 'step', this.steps(step['do'], `${p}/do`, inner, depth + 1))];
      }
      case 'return': {
        if (ctx.origin?.kind === 'action' && this.wh.output(ctx.origin.name) && hasLiteral(step['return'])) return [line([t(`finish, giving back ${WITHHELD_WRITTEN}`)], p, 'step')];
        const w = withValue([t('finish, giving back')], step['return'], ctx, `${p}/return`, '');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'fail': {
        const code = asString(step['fail']) ?? '';
        const w = withValue(cat('stop with the error ', lit(code), ' and the message'), step['message'], ctx, `${p}/message`, '');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'navigate': {
        const view = asString(step['navigate']) ?? '';
        if (view === 'back') return [line([t('go back to the previous screen')], p, 'step')];
        const w = this.fed(cat('open the screen ', nm(view)), step['with'], (field) => this.wh.viewInput(view, field), ctx, `${p}/with`);
        return [line(w.text, p, 'step', w.children)];
      }
      default:
        return [line([t('a step of an unknown kind')], p, 'step')];
    }
  }

}

/** Steps in words, one line per step, with nested lines for branches, loops and error handling. */
export function describeSteps(steps: unknown, pointer: string, ctx: StepContext): Line[] {
  return new StepWriter(ctx.linked, ctx.sensitive).steps(steps, pointer, ctx, 0);
}

/** A visual event handler (one step or several) in words. */
export function describeHandler(handler: unknown, pointer: string, ctx: StepContext): Line[] {
  return new StepWriter(ctx.linked, ctx.sensitive).handler(handler, pointer, ctx, 0);
}

export function stepCount(steps: unknown): number {
  return asArray(steps).length;
}
