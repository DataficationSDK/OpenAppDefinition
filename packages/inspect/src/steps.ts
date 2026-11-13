/**
 * Steps and dynamic values in words: "set goal to the amount given",
 * "call bank to list transactions", "send approve to the approval process
 * for the request whose id is the id given".
 */
import { operation, stepKind } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, parsePath } from '@openappdefinition/expr';
import { phraseExpression } from './expression.ts';
import type { ExpressionContext } from './expression.ts';
import type { Line, Text } from './model.ts';
import { cat, count, isNameShaped, lit, line, nm, num, singular, t, words } from './text.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';

export interface StepContext extends ExpressionContext {
  linked: Linked;
  /**
   * Names of the state entries whose values are withheld. Default: the
   * entries the linked definition marks `sensitive`.
   */
  sensitive?: ReadonlySet<string>;
  /** In the steps of a collection flow, the state entry `item` belongs to. */
  itemEntry?: string;
}

/** The entries a definition marks sensitive. */
export function sensitiveEntries(linked: Linked): Set<string> {
  return new Set(entriesOf(own(linked.definition, 'state')).filter(([, e]) => own(e, 'sensitive') === true).map(([name]) => name));
}

/** The state entry a write target such as `state.pin` or `state.card.number` names, if it is one. */
export function targetEntry(path: unknown): string | undefined {
  if (typeof path !== 'string') return undefined;
  try {
    const segs = parsePath(path);
    return segs[0] === 'state' && typeof segs[1] === 'string' ? segs[1] : undefined;
  } catch {
    return undefined;
  }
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

/** The words for a writable path such as `state.form.amount` or `item.note`. */
export function pathWords(path: unknown, ctx: ExpressionContext): Text {
  if (typeof path !== 'string') return [t('an unknown place')];
  if (path === 'item') return ctx.item?.noun !== undefined ? [t(`the ${ctx.item.noun}`)] : [t('the item')];
  return phraseExpression(path, { ...ctx, condition: false, locals: [] });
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

class StepWriter {
  private readonly linked: Linked;
  private readonly sensitive: ReadonlySet<string>;

  constructor(linked: Linked, sensitive?: ReadonlySet<string>) {
    this.linked = linked;
    this.sensitive = sensitive ?? sensitiveEntries(linked);
  }

  /** Whether a write to this target must not show what is written: it goes into a sensitive entry. */
  private hidden(path: unknown, ctx: StepContext): boolean {
    const entry = targetEntry(path) ?? (typeof path === 'string' && /^item(\.|$)/.test(path) ? ctx.itemEntry : undefined);
    return entry !== undefined && this.sensitive.has(entry);
  }

  steps(steps: unknown, pointer: string, ctx: StepContext, depth: number): Line[] {
    if (!Array.isArray(steps)) return [];
    if (depth > MAX_STEP_DEPTH) return [line([t('further steps, nested too deeply to show')], pointer, 'step')];
    let locals = [...(ctx.locals ?? [])];
    const out: Line[] = [];
    steps.forEach((step, i) => {
      const p = `${pointer}/${i}`;
      out.push(...this.step(step, p, { ...ctx, locals }, depth));
      const as = asString(own(step, 'as'));
      const kind = stepKind(step);
      if (as !== undefined && (kind === 'call' || kind === 'run' || kind === 'code') && !locals.includes(as)) locals = [...locals, as];
    });
    return out;
  }

  /** A handler: one step or an array of steps. */
  handler(handler: unknown, pointer: string, ctx: StepContext, depth: number): Line[] {
    return Array.isArray(handler) ? this.steps(handler, pointer, ctx, depth) : this.step(handler, pointer, ctx, depth);
  }

  private onError(step: unknown, p: string, ctx: StepContext, depth: number): Line[] {
    const handler = own(step, 'onError');
    if (!Array.isArray(handler)) return [];
    if (handler.length === 0) return [line([t('If that fails, the failure is ignored.')], `${p}/onError`, 'step')];
    return [line([t('If that fails:')], `${p}/onError`, 'step', this.steps(handler, `${p}/onError`, ctx, depth + 1))];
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
        if (this.hidden(step['set'], ctx) && hasLiteral(step['to'])) return [line(cat('set ', target, ` to ${WITHHELD_VALUE}`), p, 'step')];
        const w = withValue(cat('set ', target), step['to'], ctx, `${p}/to`, 'to');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'append': {
        const target = pathWords(step['append'], ctx);
        if (this.hidden(step['append'], ctx) && hasLiteral(step['value'])) return [line(cat(`add ${WITHHELD_VALUE} to `, target), p, 'step')];
        const v = describeValue(step['value'], ctx, `${p}/value`);
        if (v.fields !== undefined) return [line(cat('add an entry to ', target, ' with:'), p, 'step', v.fields)];
        return [line(cat('add ', v.text, ' to ', target), p, 'step')];
      }
      case 'remove':
        if (this.hidden(step['remove'], ctx) && typeof step['where'] === 'string' && hasLiteral(`=${step['where']}`)) {
          return [line(cat('remove from ', pathWords(step['remove'], ctx), ' every entry that meets a condition that is not shown because the entry is sensitive'), p, 'step')];
        }
        return [line(cat('remove from ', pathWords(step['remove'], ctx), ' every entry where ', expr(step['where'], { item: { its: true }, condition: true })), p, 'step')];
      case 'patch': {
        const target = pathWords(step['patch'], ctx);
        const where = step['where'];
        const hide = this.hidden(step['patch'], ctx);
        const hideWhere = hide && typeof where === 'string' && hasLiteral(`=${where}`);
        const head =
          where === undefined
            ? cat('change ', target)
            : hideWhere
              ? cat('in ', target, ', change every entry that meets a condition that is not shown because the entry is sensitive')
              : cat('in ', target, ', change every entry where ', expr(where, { item: { its: true }, condition: true }));
        if (hide && hasLiteral(step['with'])) return [line(cat(head, ` by merging in ${WITHHELD_VALUE}`), p, 'step')];
        const v = describeValue(step['with'], ctx, `${p}/with`);
        if (v.fields !== undefined) return [line(cat(head, ', setting:'), p, 'step', v.fields)];
        return [line(cat(head, ' by merging in ', v.text), p, 'step')];
      }
      case 'call': {
        const ref = asString(step['call']) ?? '';
        const op = operation(this.linked, ref);
        let head = cat('call ', operationWords(ref));
        if (op?.operation.effect === 'external') head = cat(head, ' (this acts outside the app)');
        else if (op?.operation.effect === 'write') head = cat(head, ' (this changes data held by ', nm(op.capability), ')');
        const w = withValue(cat(head, this.asSuffix(step)), step['with'], ctx, `${p}/with`, 'with');
        return [line(w.text, p, 'step', [...(w.children ?? []), ...this.onError(step, p, ctx, depth)])];
      }
      case 'run': {
        const ref = asString(step['run']) ?? '';
        const dot = ref.indexOf('.');
        const head = dot > 0 ? cat('run the action ', nm(ref.slice(dot + 1)), ' of the ', nm(ref.slice(0, dot)), ' part') : cat('run the action ', nm(ref));
        const w = withValue(cat(head, this.asSuffix(step)), step['with'], ctx, `${p}/with`, 'with');
        return [line(w.text, p, 'step', [...(w.children ?? []), ...this.onError(step, p, ctx, depth)])];
      }
      case 'code': {
        const w = withValue(cat('run the code module ', nm(asString(step['code']) ?? ''), this.asSuffix(step)), step['with'], ctx, `${p}/with`, 'with');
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
        const w = withValue(head, step['with'], ctx, `${p}/with`, 'with');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'emit': {
        const w = withValue(cat('announce the event ', nm(asString(step['emit']) ?? '')), step['with'], ctx, `${p}/with`, 'with');
        return [line(w.text, p, 'step', w.children)];
      }
      case 'if': {
        const out = [line(cat('if ', expr(step['if'], { condition: true }), ':'), p, 'step', this.steps(step['then'], `${p}/then`, ctx, depth + 1))];
        if (Array.isArray(step['else']) && step['else'].length > 0) out.push(line([t('otherwise:')], `${p}/else`, 'step', this.steps(step['else'], `${p}/else`, ctx, depth + 1)));
        return out;
      }
      case 'each': {
        const as = asString(step['as']);
        const head = cat('for each entry of ', expr(step['each']), as !== undefined ? cat(', called ', nm(as)) : [], ':');
        const inner: StepContext = as === undefined ? { ...ctx, item: { noun: 'current entry' } } : { ...ctx, locals: [...(ctx.locals ?? []), as] };
        return [line(head, p, 'step', this.steps(step['do'], `${p}/do`, inner, depth + 1))];
      }
      case 'return': {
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
        const w = withValue(cat('open the screen ', nm(view)), step['with'], ctx, `${p}/with`, 'with');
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
