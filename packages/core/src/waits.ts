/**
 * Where a step that waits on a person may stand (`action.waitsOnPerson`,
 * validation.md section 8).
 *
 * Work never holds an app instance while it waits on a person (core.md
 * section 8.2), so the work must not have changed anything when it waits. A
 * step waits on a person by its nature when it is a `call` of an operation
 * its contract marks `interactive`, or a visual handler's `run` of an action
 * that asks for confirmation (the confirmation is asked before that action
 * runs). Such a step:
 *
 * - comes before every step of its work that changes anything: a write to
 *   stored state, a `send`, an `emit`, a `call` of an operation whose effect
 *   is not `read`, or a `run` of an action that can do any of these. Writes
 *   to view state in a visual handler are not writes of the work. Several
 *   such steps in a row before any change are allowed.
 * - is never in a rule's `do` (lifecycle rules included), in a flow's
 *   transition `do`, `enter` or `exit`, or in an action any of those reaches
 *   with `run`: that work runs on its own, with nobody to ask.
 *
 * Branches are judged on every path: a step that some path through `if`,
 * `each` (a later pass of its body included) or `onError` reaches after a
 * change is reported; a path that ended with `return` or `fail` reaches
 * nothing after it. A `run` is followed into the action it runs, a part's
 * exported action included: the waits that action makes before it changes
 * anything are reported at the `run`, and the waits it makes after a change
 * of its own are reported in that action. What other diagnostics cover is
 * left to them: a `run` of an action with `confirm` from a rule, a flow or
 * an action without `confirm` is `action.confirmBypassed`, and a confirmed
 * action's nested confirmations are not asked.
 */
import type { Linked } from './link.ts';
import { operation } from './link.ts';
import { stepKind } from './model.ts';
import { joinPointer } from './pointer.ts';
import { walkDefinition } from './sites.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

/**
 * Where the steps being judged run: work a person or an agent started (an
 * action as invoked, with whether its confirmation was obtained; a visual
 * handler), work that runs on its own (a rule, a flow), or an action whose
 * summary is being made for a `run` of it.
 */
type Place =
  | { kind: 'work'; confirmed: boolean }
  | { kind: 'rule'; name: string }
  | { kind: 'flow'; name: string }
  | { kind: 'summary'; confirmed: boolean; into: Summary };

/** What a list of steps leaves behind. */
interface Flow {
  /** A step that changed something before this point on some path that goes on; undefined while none did. */
  changed: string | undefined;
  /** Whether every path ended (`return`, `fail`): the steps after it are not reached. */
  ends: boolean;
  /** A step that can change something on any path, also one that then ended. */
  any: string | undefined;
}

/** What an action does before it changes anything, and whether it can change anything, for a `run` of it. */
interface Summary {
  /** The first step that waits on a person on a path where nothing changed before it. */
  wait?: { pointer: string; what: string };
  /** The first step that can change something. */
  change?: string;
}

/** Most levels of nested steps followed. */
const MAX_DEPTH = 64;

const START: Flow = { changed: undefined, ends: false, any: undefined };

/** The paths that go on after either of two branches. */
function join(a: Flow, b: Flow): Flow {
  const changed = (a.ends ? undefined : a.changed) ?? (b.ends ? undefined : b.changed);
  return { changed, ends: a.ends && b.ends, any: a.any ?? b.any };
}

function asksConfirmation(action: unknown): boolean {
  const c = own(action, 'confirm');
  return c === true || isObject(c);
}

/** Reports, through `add`, every step of a definition that waits on a person where it may not. */
export function checkPersonWaits(linked: Linked, add: (pointer: string, message: string) => void): void {
  new PersonWaits(linked, add).run();
}

class PersonWaits {
  private readonly root: Linked;
  private readonly add: (pointer: string, message: string) => void;
  private readonly reported = new Set<string>();
  private readonly summaries = new Map<Linked, Map<string, Summary>>();
  private readonly visiting = new Set<string>();

  constructor(root: Linked, add: (pointer: string, message: string) => void) {
    this.root = root;
    this.add = add;
  }

  run(): void {
    const def = this.root.definition as unknown as Obj;
    // Each action as a person or an agent invokes it.
    for (const [name, action] of entriesOf(own(def, 'actions'))) {
      this.steps(this.root, own(action, 'steps'), joinPointer('/actions', name, 'steps'), START, { kind: 'work', confirmed: asksConfirmation(action) }, 0);
    }
    // Each visual handler: the person's own work, whose `run` steps are their invocations.
    walkDefinition(this.root, {
      node: (node, pointer) => {
        for (const [event, handler] of entriesOf(own(node, 'on'))) {
          const p = joinPointer(`${pointer}/on`, event);
          const at: Place = { kind: 'work', confirmed: false };
          if (Array.isArray(handler)) this.steps(this.root, handler, p, START, at, 0, true);
          else this.step(this.root, handler, p, START, at, 0, true);
        }
      },
    });
    for (const [name, rule] of entriesOf(own(def, 'rules'))) {
      this.steps(this.root, own(rule, 'do'), joinPointer('/rules', name, 'do'), START, { kind: 'rule', name }, 0);
    }
    for (const [name, flow] of entriesOf(own(def, 'flows'))) {
      const at: Place = { kind: 'flow', name };
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        const sp = joinPointer('/flows', name, 'states', stateName);
        for (const list of ['enter', 'exit']) this.steps(this.root, own(st, list), `${sp}/${list}`, START, at, 0);
        const transition = (t: unknown, tp: string): void => {
          this.steps(this.root, own(t, 'do'), `${tp}/do`, START, at, 0);
        };
        for (const [event, ts] of entriesOf(own(st, 'on'))) {
          const tp = joinPointer(`${sp}/on`, event);
          if (Array.isArray(ts)) ts.forEach((t, i) => transition(t, `${tp}/${i}`));
          else transition(ts, tp);
        }
        for (const [duration, t] of entriesOf(own(st, 'after'))) transition(t, joinPointer(`${sp}/after`, duration));
      }
    }
  }

  private steps(linked: Linked, steps: unknown, pointer: string, flow: Flow, at: Place, depth: number, handler = false): Flow {
    let f = flow;
    const list = asArray(steps);
    for (let i = 0; i < list.length && !f.ends; i++) f = this.step(linked, list[i], `${pointer}/${i}`, f, at, depth, handler);
    return f;
  }

  private step(linked: Linked, step: unknown, p: string, flow: Flow, at: Place, depth: number, handler: boolean): Flow {
    if (!isObject(step) || depth > MAX_DEPTH) return flow;
    const kind = stepKind(step);
    switch (kind) {
      case 'set':
      case 'append':
      case 'remove':
      case 'patch': {
        // A write to view state is the handler's own; a write to stored state (or, in a flow, through `item`) is a change.
        const root = (asString(step[kind]) ?? '').split(/[.[]/, 1)[0];
        return root === 'view' ? flow : changes(flow, p);
      }
      case 'send':
      case 'emit':
        return changes(flow, p);
      case 'call': {
        const ref = asString(step['call']);
        const op = ref === undefined ? undefined : operation(linked, ref)?.operation;
        if (op !== undefined && own(op, 'interactive') === true) this.wait(linked, p, `the call of ${ref}`, undefined, flow, at);
        const after = op !== undefined && own(op, 'effect') !== 'read' ? changes(flow, p) : flow;
        return this.handled(linked, step, p, after, at, depth, handler);
      }
      case 'run': {
        const ref = asString(step['run']);
        const target = ref === undefined ? undefined : this.target(linked, ref);
        let after = flow;
        if (target !== undefined) {
          const confirms = asksConfirmation(target.action);
          const confirmed = (at.kind === 'work' || at.kind === 'summary') && at.confirmed;
          // A handler's run asks for the action's confirmation before the action runs.
          if (handler && confirms) this.wait(linked, p, `running ${ref}`, 'it asks for confirmation', flow, at);
          const s = this.summary(target.linked, target.name);
          // Elsewhere, a confirmed action run where it may not be is `action.confirmBypassed`, and nothing more is said of it here.
          const bypassed = confirms && !handler && !confirmed;
          if (s.wait !== undefined && !bypassed) {
            const deep = { pointer: `${s.wait.pointer}${target.part === undefined ? '' : ` of part ${target.part}`}`, what: s.wait.what };
            // A summary keeps the step that waits, wherever it is; a judgement names the run that reaches it.
            if (at.kind === 'summary') {
              if (flow.changed === undefined) at.into.wait ??= deep;
            } else {
              this.wait(linked, p, `running ${ref}`, `it reaches ${deep.what} at ${deep.pointer}`, flow, at);
            }
          }
          if (s.change !== undefined) after = changes(flow, p);
        }
        return this.handled(linked, step, p, after, at, depth, handler);
      }
      case 'code':
        return this.handled(linked, step, p, flow, at, depth, handler);
      case 'if': {
        const a = this.steps(linked, step['then'], `${p}/then`, flow, at, depth + 1, handler);
        const b = this.steps(linked, step['else'], `${p}/else`, flow, at, depth + 1, handler);
        return join(a, b);
      }
      case 'each': {
        // The body runs any number of times: from where the step stands, and again after its own changes.
        const once = this.steps(linked, step['do'], `${p}/do`, flow, at, depth + 1, handler);
        const again = !once.ends && once.changed !== undefined && flow.changed === undefined ? this.steps(linked, step['do'], `${p}/do`, once, at, depth + 1, handler) : once;
        return join(flow, join(once, again));
      }
      case 'return':
      case 'fail':
        return { changed: flow.changed, ends: true, any: flow.any };
      default:
        return flow;
    }
  }

  /** After a `call`, `run` or `code` that may fail: its `onError` steps run from where it left off. */
  private handled(linked: Linked, step: Obj, p: string, after: Flow, at: Place, depth: number, handler: boolean): Flow {
    if (!Array.isArray(step['onError'])) return after;
    const caught = this.steps(linked, step['onError'], `${p}/onError`, after, at, depth + 1, handler);
    return join(after, caught);
  }

  /** A step that waits on a person, reached where `flow` says. */
  private wait(linked: Linked, p: string, what: string, detail: string | undefined, flow: Flow, at: Place): void {
    if (at.kind === 'summary') {
      if (flow.changed === undefined) at.into.wait ??= { pointer: p, what };
      return;
    }
    // A step of an included definition is judged in that definition, and where this one runs it.
    if (linked !== this.root) return;
    const subject = `${what} waits on a person${detail === undefined ? '' : ` (${detail})`}`;
    if (at.kind === 'rule' || at.kind === 'flow') {
      this.report(p, `${subject}, but the ${at.kind} ${at.name} runs on its own, with nobody to ask; take that step in an action a person or an agent starts`);
      return;
    }
    if (flow.changed !== undefined) {
      this.report(p, `${subject}, so it must come before every step of its work that changes anything, and the step at ${flow.changed} may change something before it; take the person's step first, and check in require what must still hold after their answer`);
    }
  }

  private report(p: string, message: string): void {
    if (this.reported.has(p)) return;
    this.reported.add(p);
    this.add(p, message);
  }

  /** The action a `run` names: of this definition, or `part.action` of an included one. */
  private target(linked: Linked, ref: string): { linked: Linked; name: string; action: Obj; part?: string } | undefined {
    const dot = ref.indexOf('.');
    if (dot < 0) {
      const action = own(own(linked.definition, 'actions'), ref);
      return isObject(action) ? { linked, name: ref, action } : undefined;
    }
    const part = ref.slice(0, dot);
    const name = ref.slice(dot + 1);
    const inner = own(linked.parts, part) as Linked | undefined;
    const action = inner === undefined ? undefined : own(own(inner.definition, 'actions'), name);
    return inner !== undefined && isObject(action) ? { linked: inner, name, action, part } : undefined;
  }

  /** What an action does before it changes anything, and whether it can change anything: made once per action. */
  private summary(linked: Linked, name: string): Summary {
    let byName = this.summaries.get(linked);
    if (byName === undefined) {
      byName = new Map();
      this.summaries.set(linked, byName);
    }
    const kept = byName.get(name);
    if (kept !== undefined) return kept;
    const key = `${String(own(linked.definition, 'id'))}|${name}`;
    // A cycle of runs is `action.cycle`; it adds nothing here.
    if (this.visiting.has(key)) return {};
    this.visiting.add(key);
    const s: Summary = {};
    try {
      const action = own(own(linked.definition, 'actions'), name);
      const f = this.steps(linked, own(action, 'steps'), joinPointer('/actions', name, 'steps'), START, { kind: 'summary', confirmed: asksConfirmation(action), into: s }, 0);
      if (f.any !== undefined) s.change = f.any;
    } finally {
      this.visiting.delete(key);
    }
    byName.set(name, s);
    return s;
  }
}

/** The flow after a step that changes something. */
function changes(flow: Flow, p: string): Flow {
  return { changed: flow.changed ?? p, ends: flow.ends, any: flow.any ?? p };
}
