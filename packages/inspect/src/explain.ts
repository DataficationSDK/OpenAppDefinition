/**
 * Explain: a definition in plain language, without running it (core
 * section 15). The result is a structure of sections and entries, each
 * carrying the JSON Pointer it describes; `renderExplanation` turns it into
 * text or Markdown.
 */
import { capabilityContract, capabilityEvent, contract, isRequiredField, operation, scopeDeclaration, splitContractRef, stepKind, walkDefinition } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, references } from '@openappdefinition/expr';
import { phraseExpression } from './expression.ts';
import type { ExpressionContext } from './expression.ts';
import type { Entry, Explanation, Line, Section, SectionId, Text } from './model.ts';
import { describeHandler, describeSteps, describeValue, itemNoun, pathWords, sensitiveEntries, targetEntry } from './steps.ts';
import type { StepContext } from './steps.ts';
import { agentEvents, agentResources, agentSurface, agentTools, capabilitiesWithTrait, egressOrigins, grantsOn } from './surface.ts';
import type { EgressOrigin } from './surface.ts';
import { MAX_LONG_AUTHOR_TEXT, MAX_NAME_TEXT, author, cat, count, durationWords, everyWords, joinList, line, lit, nm, num, plain, rateWords, t, words } from './text.ts';

/** Calculations longer than this, in characters, are summarized by what they read. */
const LONG_PHRASE = 400;
import { typeWords } from './typewords.ts';
import { asArray, asString, entriesOf, isObject, keysOf, own, strings } from './util.ts';
import type { Obj } from './util.ts';

export interface ExplainOptions {
  /** Include each action's, rule's and flow's steps in words. Default true. */
  steps?: boolean;
  /**
   * More state entries whose values are not shown, beside those marked
   * `sensitive`. The change summary passes the entries that are sensitive
   * in either version.
   */
  withhold?: Iterable<string>;
}

const SECTION_TITLES: Record<SectionId, string> = {
  summary: 'Summary',
  state: 'What it holds',
  actions: 'What it can do',
  rules: 'What it does on its own',
  flows: 'Its processes',
  capabilities: 'What it uses from outside',
  permissions: 'What it asks permission for',
  code: 'Code it runs',
  surfaces: 'How it can be used',
  parts: 'What it includes',
  network: 'Where it can reach on the network',
  roles: 'Roles',
};

function esc(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function ptr(...tokens: (string | number)[]): string {
  return tokens.map((tk) => `/${esc(String(tk))}`).join('');
}

const EFFECT_WORDS: Record<string, string> = {
  read: 'only reads',
  write: 'changes data the service holds',
  external: 'acts outside the app: it can send, pay or publish',
};

const SCOPE_WORDS: Record<string, string> = {
  session: 'Kept only while the app is open, then forgotten.',
  device: 'Kept on this device only.',
  user: 'Kept for you, and follows you across your devices.',
  shared: 'Shared: one value for everyone who uses this copy of the app.',
};

const LIFECYCLE_WORDS: Record<string, string> = {
  install: 'When the app is installed',
  open: 'When the app is opened',
  close: 'When the app is closed',
};

/** A part's grant request as seen from the root definition. */
export interface PartGrant {
  /** Part names from the root down to the definition that holds the request. */
  path: string[];
  /** The linked definition that holds the request. */
  holder: Linked;
  name: string;
  grant: Obj;
  /** At each level, the including definition's adjustment of this request, if any. */
  adjustments: { part: string; pointer: string; adjustment: Obj | false }[];
  /** Pointer in the root definition that best locates the request. */
  pointer: string;
}

/** Every grant request of every included definition, depth first in document order. */
export function partGrants(linked: Linked): PartGrant[] {
  const out: PartGrant[] = [];
  const visit = (current: Linked, path: string[], rootPointer: string, adjustments: PartGrant['adjustments'], depth: number): void => {
    if (depth > 8) return;
    for (const [partName, part] of entriesOf(own(current.definition, 'parts'))) {
      const child = own(current.parts, partName) as Linked | undefined;
      if (child === undefined) continue;
      const nextPath = [...path, partName];
      const top = path.length === 0 ? ptr('parts', partName) : rootPointer;
      for (const [grantName, grant] of entriesOf(own(child.definition, 'grants'))) {
        if (!isObject(grant)) continue;
        const adj = own(own(part, 'grants'), grantName);
        const here = adj === false || isObject(adj) ? [{ part: partName, pointer: path.length === 0 ? ptr('parts', partName, 'grants', grantName) : top, adjustment: adj as Obj | false }] : [];
        out.push({ path: nextPath, holder: child, name: grantName, grant, adjustments: [...adjustments, ...here], pointer: here.length > 0 && path.length === 0 ? here[0]!.pointer : top });
      }
      visit(child, nextPath, top, adjustments, depth + 1);
    }
  };
  visit(linked, [], '', [], 0);
  return out;
}

interface CallSite {
  ref: string;
  pointer: string;
  owner: Text;
}

interface ViewFacts {
  runs: { ref: string; pointer: string }[];
  navigates: { view: string; pointer: string }[];
  calls: { ref: string; pointer: string }[];
  sets: { path: string; pointer: string }[];
  binds: { path: string; pointer: string }[];
  partViews: { part: string; view: string; pointer: string }[];
  remote: { prop: string; control: string; value: unknown; pointer: string }[];
  controls: Set<string>;
}

function newViewFacts(): ViewFacts {
  return { runs: [], navigates: [], calls: [], sets: [], binds: [], partViews: [], remote: [], controls: new Set() };
}

class Explainer {
  private readonly linked: Linked;
  private readonly def: Obj;
  private readonly withSteps: boolean;
  private readonly tools: string[];
  private readonly resources: string[];
  private readonly hasAgent: boolean;
  private readonly background: string[];
  private readonly calls: CallSite[] = [];
  private readonly views = new Map<string, ViewFacts>();
  private readonly codeRuns = new Map<string, Text[]>();
  private readonly sensitive: Set<string>;
  private readonly writesSensitiveMemo = new Map<string, boolean>();

  constructor(linked: Linked, options: ExplainOptions) {
    this.linked = linked;
    this.sensitive = sensitiveEntries(linked);
    for (const name of options.withhold ?? []) if (typeof name === 'string') this.sensitive.add(name);
    this.def = (isObject(linked.definition) ? linked.definition : {}) as unknown as Obj;
    this.withSteps = options.steps !== false;
    this.tools = agentTools(linked);
    this.resources = agentResources(linked);
    this.hasAgent = agentSurface(linked) !== undefined;
    this.background = capabilitiesWithTrait(linked, 'background').filter((alias) => grantsOn(linked, alias).length > 0);
    this.collect();
  }

  private collect(): void {
    for (const [name, entry] of entriesOf(own(this.def, 'state'))) {
      const call = asString(own(own(entry, 'source'), 'call'));
      if (call !== undefined) this.calls.push({ ref: call, pointer: ptr('state', name, 'source', 'call'), owner: cat('fetching ', nm(name)) });
    }
    try {
      walkDefinition(this.linked, {
        step: (step, pointer, ctx) => {
          const kind = stepKind(step);
          const owner: Text = ctx.action !== undefined ? cat('the action ', nm(ctx.action))
            : ctx.rule !== undefined ? cat('the rule ', nm(ctx.rule))
            : ctx.flow !== undefined ? cat('the ', nm(ctx.flow), ' process')
            : ctx.view !== undefined ? cat('the screen ', nm(ctx.view))
            : [t('a step')];
          if (kind === 'call') this.calls.push({ ref: asString(step['call']) ?? '', pointer, owner });
          if (kind === 'code') {
            const name = asString(step['code']) ?? '';
            const list = this.codeRuns.get(name) ?? [];
            list.push(owner);
            this.codeRuns.set(name, list);
          }
          if (ctx.view !== undefined && ctx.handler) {
            const facts = this.viewFacts(ctx.view);
            if (kind === 'run') facts.runs.push({ ref: asString(step['run']) ?? '', pointer });
            if (kind === 'navigate') facts.navigates.push({ view: asString(step['navigate']) ?? '', pointer });
            if (kind === 'call') facts.calls.push({ ref: asString(step['call']) ?? '', pointer });
            if (kind === 'set' || kind === 'append' || kind === 'remove' || kind === 'patch') facts.sets.push({ path: asString(step[kind]) ?? '', pointer });
          }
        },
        node: (node, pointer, ctx) => {
          if (ctx.view === undefined) return;
          const facts = this.viewFacts(ctx.view);
          if (!Object.hasOwn(node, 'control')) {
            facts.partViews.push({ part: asString(node['part']) ?? '', view: asString(node['view']) ?? '', pointer });
            return;
          }
          const ref = asString(node['control']) ?? '';
          facts.controls.add(ref);
          for (const [prop, path] of entriesOf(node['bind'])) facts.binds.push({ path: asString(path) ?? '', pointer: `${pointer}/bind/${esc(prop)}` });
          const match = contract(this.linked, ref);
          const props = own(own(match?.contract, 'interface'), 'props');
          for (const [prop, value] of entriesOf(node['props'])) {
            if (own(own(props, prop), 'remote') === true) facts.remote.push({ prop, control: ref, value, pointer: `${pointer}/props/${esc(prop)}` });
          }
        },
      });
    } catch {
      // A malformed definition is explained as far as the walk got.
    }
  }

  private viewFacts(view: string): ViewFacts {
    let facts = this.views.get(view);
    if (facts === undefined) {
      facts = newViewFacts();
      this.views.set(view, facts);
    }
    return facts;
  }

  /** The pointer, or its nearest ancestor that exists in the definition, so every pointer resolves. */
  private existing(pointer: string): string {
    let cur: unknown = this.def;
    let out = '';
    for (const token of pointer.split('/').slice(1)) {
      const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
      if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return out;
      cur = (cur as Obj)[key];
      out += `/${token}`;
    }
    return out;
  }

  private fixLines(lines: Line[]): Line[] {
    return lines.map((l) => {
      const out: Line = { ...l, text: l.text.map((seg) => (seg.type === 'author' ? { ...seg, pointer: this.existing(seg.pointer) } : seg)) };
      if (l.pointer !== undefined) out.pointer = this.existing(l.pointer);
      if (l.children !== undefined) out.children = this.fixLines(l.children);
      return out;
    });
  }

  private safe(kind: string, name: string, pointer: string, fn: () => Entry): Entry {
    try {
      const entry = fn();
      return { ...entry, pointer: this.existing(entry.pointer), lines: this.fixLines(entry.lines) };
    } catch {
      return { pointer, kind, name, title: [nm(name)], lines: [line([t('This part of the definition is not well formed and cannot be explained.')], pointer)] };
    }
  }

  private desc(value: unknown, pointer: string): Text | undefined {
    return typeof value === 'string' && value.trim() !== '' ? [author(value, pointer)] : undefined;
  }

  private expr(source: unknown, ctx: ExpressionContext = {}): Text {
    if (typeof source !== 'string') return [t('a missing condition')];
    return phraseExpression(source, { linked: this.linked, ...ctx });
  }

  private stepCtx(extra: Partial<StepContext> = {}): StepContext {
    return { linked: this.linked, sensitive: this.sensitive, ...extra };
  }

  run(): Explanation {
    const meta = own(this.def, 'meta');
    const name = asString(own(meta, 'name'));
    const sections: Section[] = [
      this.section('state', '/state', this.stateIntro(), entriesOf(own(this.def, 'state')).map(([n, e]) => this.safe('state', n, ptr('state', n), () => this.stateEntry(n, e)))),
      this.section('actions', '/actions', this.actionsIntro(), entriesOf(own(this.def, 'actions')).map(([n, a]) => this.safe('action', n, ptr('actions', n), () => this.actionEntry(n, a)))),
      this.section('rules', '/rules', this.rulesIntro(), entriesOf(own(this.def, 'rules')).map(([n, r]) => this.safe('rule', n, ptr('rules', n), () => this.ruleEntry(n, r)))),
      this.section('flows', '/flows', this.flowsIntro(), entriesOf(own(this.def, 'flows')).map(([n, f]) => this.safe('flow', n, ptr('flows', n), () => this.flowEntry(n, f)))),
      this.section('capabilities', '/capabilities', this.capabilitiesIntro(), entriesOf(own(this.def, 'capabilities')).map(([n, c]) => this.safe('capability', n, ptr('capabilities', n), () => this.capabilityEntry(n, c)))),
      this.section('permissions', '/grants', this.permissionsIntro(), [
        ...entriesOf(own(this.def, 'grants')).map(([n, g]) => this.safe('grant', n, ptr('grants', n), () => this.grantEntry(n, g))),
        ...partGrants(this.linked).map((pg) => this.safe('partGrant', pg.name, pg.pointer, () => this.partGrantEntry(pg))),
      ]),
      this.section('code', '/code', this.codeIntro(), entriesOf(own(this.def, 'code')).map(([n, c]) => this.safe('code', n, ptr('code', n), () => this.codeEntry(n, c)))),
      this.section('surfaces', '/surfaces', this.surfacesIntro(), this.surfaceEntries()),
      this.section('parts', '/parts', this.partsIntro(), entriesOf(own(this.def, 'parts')).map(([n, p]) => this.safe('part', n, ptr('parts', n), () => this.partEntry(n, p)))),
      this.section('network', '', this.networkIntro(), this.networkEntries()),
      this.section('roles', '/roles', this.rolesIntro(), entriesOf(own(this.def, 'roles')).map(([n, r]) => this.safe('role', n, ptr('roles', n), () => this.roleEntry(n, r)))),
    ];
    for (const section of sections) section.intro = this.fixLines(section.intro);
    return {
      id: asString(own(this.def, 'id')) ?? '',
      version: asString(own(this.def, 'version')) ?? '',
      name: name !== undefined ? [author(name, '/meta/name', MAX_NAME_TEXT)] : [t('An unnamed app')],
      summary: this.fixLines(this.summary()),
      sections,
    };
  }

  private section(id: SectionId, pointer: string, intro: Line[], entries: Entry[]): Section {
    return { id, title: SECTION_TITLES[id], pointer, intro, entries };
  }

  // Summary

  private summary(): Line[] {
    const def = this.def;
    const meta = own(def, 'meta');
    const out: Line[] = [];
    const name = asString(own(meta, 'name'));
    out.push(line(cat(name !== undefined ? [author(name, '/meta/name', MAX_NAME_TEXT)] : [t('This app')], ' is an app with the id ', lit(asString(own(def, 'id')) ?? ''), ', version ', lit(asString(own(def, 'version')) ?? ''), '.'), '', 'identity'));
    const description = asString(own(meta, 'description'));
    if (description !== undefined) out.push(line(cat('Its author describes it as: ', author(description, '/meta/description'), '.'), '/meta/description', 'description'));
    const derived = own(meta, 'derivedFrom');
    if (isObject(derived)) out.push(line(cat('It was made from another app: ', lit(asString(derived['id']) ?? ''), ', version ', lit(asString(derived['version']) ?? ''), '.'), '/meta/derivedFrom'));

    const n = (key: string): number => keysOf(own(def, key)).length;
    const parts: string[] = [];
    const some = (k: number, one: string): string => (k === 0 ? `no ${one}s` : count(k, one));
    parts.push(`holds ${some(n('state'), 'value')}`);
    parts.push(`offers ${some(n('actions'), 'action')}`);
    if (n('flows') > 0) parts.push(`runs ${count(n('flows'), 'multi-step process', 'multi-step processes')}`);
    out.push(line([t(`It ${joinList(parts.map((p) => [t(p)])).map((s) => (s.type === 'text' ? s.text : '')).join('')}.`)]));

    // On its own
    const rules = n('rules');
    const timers = entriesOf(own(def, 'flows')).some(([, f]) => entriesOf(own(f, 'states')).some(([, s]) => keysOf(own(s, 'after')).length > 0));
    if (rules === 0 && !timers) out.push(line([t('On its own: nothing. Everything it does starts with an action someone takes.')], '/rules', 'onItsOwn'));
    else {
      const what = rules > 0
        ? `it follows ${count(rules, 'rule')} that act without being asked${timers ? ', and some of its processes move on by themselves after a set time' : ''}`
        : 'some of its processes move on by themselves after a set time';
      const when = this.background.length > 0
        ? cat('. It asks for permission to keep running while you are not using it (through ', joinList(this.background.map((a) => [nm(a)])), ').')
        : [t('. It does not ask for permission to run in the background, so its timers and repeating rules run only while it is open.')];
      out.push(line(cat(`On its own: ${what}`, when), '/rules', 'onItsOwn'));
    }

    // Reach
    const caps = entriesOf(own(def, 'capabilities'));
    if (caps.length === 0) out.push(line([t('Outside services: none.')], '/capabilities', 'reach'));
    else out.push(line(cat('Outside services: ', joinList(caps.map(([a, c]) => cat(nm(a), own(c, 'required') === false ? ' (optional)' : ' (required)'))), '.'), '/capabilities', 'reach'));

    const grants = entriesOf(own(def, 'grants'));
    const allPgs = partGrants(this.linked);
    const pgs = allPgs.filter((pg) => !pg.adjustments.some((a) => a.adjustment === false));
    const declinedCount = allPgs.length - pgs.length;
    const total = grants.length + pgs.length;
    const highNames = [...grants.map(([name, g]) => ({ name, g, holder: this.linked })), ...pgs.map((pg) => ({ name: pg.name, g: pg.grant as unknown, holder: pg.holder }))]
      .filter(({ g, holder }) => strings(own(g, 'scopes')).some((s) => scopeDeclaration(holder, asString(own(g, 'capability')) ?? '', s)?.sensitivity === 'high'))
      .map(({ name }) => name);
    const high = highNames.length;
    if (total === 0) out.push(line([t('Permissions: it asks for none.')], '/grants', 'permissions'));
    else {
      let text: Text = [t(`Permissions: it asks for ${count(total, 'permission')}`)];
      if (pgs.length > 0) text = cat(text, `, ${num(pgs.length)} of them for apps it includes`);
      if (high > 0) text = cat(text, `; ${num(high)} ${high === 1 ? 'covers' : 'cover'} information rated high sensitivity (`, joinList(highNames.map((h) => [nm(h)])), ')');
      if (declinedCount > 0) text = cat(text, `. It declines ${count(declinedCount, 'more request')} on an included app’s behalf`);
      out.push(line(cat(text, '.'), '/grants', 'permissions'));
    }

    // Send, change, cost
    const acts = this.effects('external');
    const changes = this.effects('write');
    if (acts.length > 0) out.push(line(cat('It can act outside the app (send, pay or publish) through: ', joinList(acts), '.'), '/grants', 'effects'));
    if (changes.length > 0) out.push(line(cat('It can change data held by: ', joinList(changes), '.'), '/grants', 'effects'));
    if (acts.length === 0 && changes.length === 0 && total > 0) out.push(line([t('None of the permissions it asks for lets it change outside data or send, pay or publish anything.')], '/grants', 'effects'));
    const paid = this.paidContracts();
    if (paid.length > 0) out.push(line(cat('It uses parts marked as paid, which may cost money: ', joinList(paid), '.'), '/uses/catalogs', 'cost'));

    // Who
    const views = keysOf(own(own(own(def, 'surfaces'), 'visual'), 'views')).length;
    const voice = isObject(own(own(def, 'surfaces'), 'voice'));
    if (views > 0) out.push(line([t(`People use it on ${count(views, 'screen')}.`)], '/surfaces/visual', 'use'));
    if (this.hasAgent) out.push(line([t(`AI agents can call ${count(this.tools.length, 'action')} and read ${count(this.resources.length, 'value')}.`)], '/surfaces/agent', 'use'));
    if (voice) out.push(line([t('It can be used by voice.')], '/surfaces/voice', 'use'));
    if (views === 0 && !this.hasAgent && !voice) out.push(line([t('It has no screens, agent tools or voice commands: other apps can only use what it shares with them.')], '/surfaces', 'use'));
    const roles = keysOf(own(def, 'roles'));
    if (roles.length > 0) out.push(line(cat('It names ', count(roles.length, 'role'), ': ', joinList(roles.map((r) => [nm(r)])), '. The host decides who holds each role.'), '/roles', 'roles'));

    const code = n('code');
    out.push(line([t(code === 0 ? 'It runs no code of its own.' : `It runs ${count(code, 'code module')} of its own, in a sandbox.`)], '/code', 'code'));
    const origins = egressOrigins(this.linked);
    if (origins.length === 0) out.push(line([t('It names no web origin to contact or load content from.')], '/capabilities', 'network'));
    else out.push(line(cat('Web origins it may contact: ', joinList(origins.map((o) => (o.origin !== undefined ? [lit(o.origin)] : cat('one set when the app loads (through ', nm(o.capability), ')')))), '.'), '/capabilities', 'network'));
    const partNames = keysOf(own(def, 'parts'));
    if (partNames.length > 0) out.push(line(cat('It includes ', count(partNames.length, 'other app'), ': ', joinList(partNames.map((p) => [nm(p)])), '.'), '/parts', 'parts'));

    const missing = keysOf(own(own(def, 'uses'), 'catalogs')).filter((alias) => !Object.hasOwn(this.linked.catalogs, alias));
    const missingParts = partNames.filter((p) => !Object.hasOwn(this.linked.parts, p));
    if (missing.length > 0 || missingParts.length > 0) {
      out.push(line(cat('Some things it uses could not be found (', joinList([...missing, ...missingParts].map((m) => [nm(m)])), '), so parts of this explanation are incomplete.'), '/uses', 'incomplete'));
    }
    return out;
  }

  /** Capabilities whose granted scopes cover operations with an effect, as `alias (op, op)`. */
  private effects(effect: string): Text[] {
    const out: Text[] = [];
    const visit = (holder: Linked, grants: [string, unknown][], prefix: Text): void => {
      const byCap = new Map<string, string[]>();
      for (const [, g] of grants) {
        const alias = asString(own(g, 'capability'));
        if (alias === undefined) continue;
        const match = capabilityContract(holder, alias);
        const scopes = strings(own(g, 'scopes'));
        for (const [opName, op] of entriesOf(own(match?.contract.interface, 'operations'))) {
          if (own(op, 'effect') === effect && scopes.includes(asString(own(op, 'scope')) ?? '')) {
            const list = byCap.get(alias) ?? [];
            if (!list.includes(opName)) list.push(opName);
            byCap.set(alias, list);
          }
        }
      }
      for (const [alias, ops] of byCap) out.push(cat(prefix, nm(alias), ' (', joinList(ops.map((o) => [t(words(o))])), ')'));
    };
    visit(this.linked, entriesOf(own(this.def, 'grants')), []);
    const groups = new Map<string, { holder: Linked; grants: [string, unknown][]; path: string[] }>();
    for (const pg of partGrants(this.linked)) {
      if (pg.adjustments.some((a) => a.adjustment === false)) continue;
      const key = pg.path.join('.');
      const g = groups.get(key) ?? { holder: pg.holder, grants: [], path: pg.path };
      g.grants.push([pg.name, pg.grant]);
      groups.set(key, g);
    }
    for (const g of groups.values()) visit(g.holder, g.grants, cat('the included app ', nm(g.path[g.path.length - 1]!), "'s "));
    return out;
  }

  private paidContracts(): Text[] {
    const out: Text[] = [];
    const seen = new Set<string>();
    const consider = (ref: string): void => {
      if (seen.has(ref)) return;
      seen.add(ref);
      const match = contract(this.linked, ref);
      const model = own(own(own(match?.contract, 'distribution'), 'pricing'), 'model');
      if (model === 'paid' || model === 'metered') out.push(cat(lit(ref), ` (${model})`));
    };
    for (const [, cap] of entriesOf(own(this.def, 'capabilities'))) consider(asString(own(cap, 'contract')) ?? '');
    for (const facts of this.views.values()) for (const ref of facts.controls) consider(ref);
    return out;
  }

  // State

  private stateIntro(): Line[] {
    if (keysOf(own(this.def, 'state')).length === 0) return [line([t('It holds no values.')])];
    return [line([t('Each value is stored (kept and changed by the app), calculated from other values, or fetched from an outside service. The values belong to you, not to the app’s author.')])];
  }

  private stateEntry(name: string, entry: unknown): Entry {
    const p = ptr('state', name);
    const lines: Line[] = [];
    const ctx: ExpressionContext = { linked: this.linked };
    if (Object.hasOwn(entry as Obj, 'derive')) {
      const phrase = this.expr(own(entry, 'derive'), { condition: false });
      if (plain(phrase).length <= LONG_PHRASE) lines.push(line(cat('Calculated: ', phrase, '.'), `${p}/derive`, 'kind'));
      else lines.push(line(cat('Calculated from ', this.inputsOf(own(entry, 'derive')), '. The calculation is long; in words:'), `${p}/derive`, 'kind', [line(cat(phrase, '.'), `${p}/derive`, 'formula')]));
    } else if (Object.hasOwn(entry as Obj, 'source')) {
      const source = own(entry, 'source');
      const ref = asString(own(source, 'call')) ?? '';
      const dot = ref.indexOf('.');
      const head = cat('Fetched by asking ', dot > 0 ? cat(nm(ref.slice(0, dot)), ' to ', words(ref.slice(dot + 1))) : [lit(ref)]);
      const w = own(source, 'with');
      const v = w === undefined ? undefined : describeValue(w, ctx, `${p}/source/with`);
      if (v?.fields !== undefined) lines.push(line(cat(head, ', with:'), `${p}/source`, 'kind', v.fields));
      else lines.push(line(cat(head, v !== undefined ? cat(' with ', v.text) : [], '.'), `${p}/source`, 'kind'));
      lines.push(line(this.refreshWords(own(source, 'refresh')), `${p}/source/refresh`, 'refresh'));
      lines.push(line([t('It cannot be changed by the app; it shows what the service returned last.')], `${p}/source`, 'kind'));
    } else {
      const initial = own(entry, 'initial');
      if (initial === undefined) lines.push(line([t('Stored. It starts empty.')], p, 'kind'));
      else if (this.sensitive.has(name)) {
        // An explanation is shown and passed around, so it never carries a value of a sensitive entry.
        lines.push(line([t('Stored. It starts with a value that is not shown because the entry is sensitive.')], `${p}/initial`, 'kind'));
      } else {
        const v = describeValue(initial, ctx, `${p}/initial`);
        if (v.fields !== undefined) lines.push(line(cat('Stored. It starts as ', v.text, ' with:'), `${p}/initial`, 'kind', v.fields));
        else lines.push(line(cat('Stored. It starts as ', v.text, '.'), `${p}/initial`, 'kind'));
      }
      const scope = asString(own(entry, 'scope')) ?? 'user';
      if (Object.hasOwn(SCOPE_WORDS, scope)) lines.push(line([t(SCOPE_WORDS[scope]!)], `${p}/scope`, 'scope'));
      const conflict = asString(own(entry, 'conflict'));
      if (conflict === 'merge') {
        const key = asString(own(entry, 'key'));
        lines.push(line(cat('When changes made at the same time clash, they are merged', key !== undefined ? cat(' (list entries are matched by ', nm(key), ')') : [], '.'), `${p}/conflict`, 'conflict'));
      } else if (conflict === 'reject') lines.push(line([t('A change based on an out-of-date copy is refused.')], `${p}/conflict`, 'conflict'));
    }
    lines.push(line(cat('It holds ', typeWords(own(entry, 'type')), '.'), `${p}/type`, 'type'));
    if (own(entry, 'sensitive') === true) {
      lines.push(line([t('Marked sensitive: it is hidden in audit records, and agents cannot read it unless it is listed for them by name.')], `${p}/sensitive`, 'sensitive'));
    }
    if (this.resources.includes(name)) lines.push(line([t('Agents can read it.')], '/surfaces/agent/resources', 'agent'));
    const exportsState = strings(own(own(this.def, 'exports'), 'state'));
    if (exportsState.includes(name)) lines.push(line([t('Apps that include this one can read it.')], '/exports/state', 'export'));
    for (const [input, path] of entriesOf(own(own(this.def, 'exports'), 'inputs'))) {
      if (path === `state.${name}`) lines.push(line(cat('An app that includes this one can set it, as the input ', nm(input), '.'), ptr('exports', 'inputs', input), 'export'));
    }
    return { pointer: p, kind: 'state', name, title: [nm(name)], ...this.optDesc(own(entry, 'description'), `${p}/description`), lines };
  }

  /** The values an expression reads, in words, from static analysis. */
  private inputsOf(source: unknown): Text {
    if (typeof source !== 'string') return [t('nothing')];
    let refs: string[][] = [];
    try {
      refs = references(parse(source));
    } catch {
      return [t('values that cannot be read')];
    }
    const seen = new Set<string>();
    const out: Text[] = [];
    for (const ref of refs) {
      const root = ref[0];
      const keep = root === 'flows' || root === 'capabilities' || root === 'sources' ? 3 : root === 'parts' ? 4 : root === 'state' || root === 'env' || root === 'user' ? 2 : 1;
      const path = ref.slice(0, keep).join('.');
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(phraseExpression(path, { linked: this.linked }));
    }
    return out.length === 0 ? [t('nothing else')] : joinList(out);
  }

  private optDesc(value: unknown, pointer: string): { description?: Text } {
    const d = this.desc(value, pointer);
    return d === undefined ? {} : { description: d };
  }

  private refreshWords(refresh: unknown): Text {
    const parts: Text[] = [];
    const every = asString(own(refresh, 'every'));
    const on = isObject(refresh) && Array.isArray(refresh['on']) ? strings(refresh['on']) : refresh === undefined ? ['open', 'change'] : [];
    if (every !== undefined) parts.push([t(everyWords(every) ?? 'at a set interval')]);
    for (const o of on) {
      if (o === 'open') parts.push([t('when the app opens')]);
      else if (o === 'change') parts.push([t('when a value it is fetched with changes')]);
      else {
        const dot = o.indexOf('.');
        parts.push(dot > 0 ? cat('when ', nm(o.slice(0, dot)), ' reports ', nm(o.slice(dot + 1))) : cat('on ', lit(o)));
      }
    }
    if (parts.length === 0) return [t('It is not fetched again after the first time.')];
    return cat('It is fetched again ', joinList(parts), '.');
  }

  // Actions

  private actionsIntro(): Line[] {
    if (keysOf(own(this.def, 'actions')).length === 0) return [line([t('It offers no actions.')])];
    return [line([t('Actions are the only way to change what the app holds or make it act. Whoever starts an action, a person or an agent, goes through the same checks.')])];
  }

  private actionEntry(name: string, action: unknown): Entry {
    const p = ptr('actions', name);
    const lines: Line[] = [];
    const input = own(action, 'input');
    const fields = entriesOf(input);
    if (fields.length === 0) lines.push(line([t('It needs no input.')], p, 'input'));
    else {
      const hide = this.writesSensitive(name);
      lines.push(line([t('It needs:')], `${p}/input`, 'input', fields.map(([f, field]) => this.fieldLine(f, field, ptr('actions', name, 'input', f), hide))));
    }
    const output = own(action, 'output');
    if (output !== undefined) lines.push(line(cat('It gives back ', typeWords(output), '.'), `${p}/output`, 'output'));
    const internal = own(action, 'internal') === true;
    const allow = own(action, 'allow');
    if (internal) lines.push(line([t('Only the app’s own steps can run it. People and agents cannot start it directly.')], `${p}/internal`, 'who'));
    if (allow !== undefined) lines.push(line(cat(internal ? 'It runs only when ' : 'It may be done only when ', this.expr(allow, { input: 'action', inputFields: input as never, condition: true }), '. Otherwise it is refused.'), `${p}/allow`, 'guard'));
    else if (!internal) lines.push(line([t('There is no extra check: anyone with access to the app can do it.')], p, 'guard'));
    if (!internal) {
      if (own(action, 'confirm') === true) lines.push(line([t('It asks a person to confirm before it runs when an agent starts it, and should ask when a person starts it too.')], `${p}/confirm`, 'confirm'));
      else lines.push(line([t('It does not ask for confirmation.')], p, 'confirm'));
      const ways: string[] = [];
      if (this.hasAgent) ways.push(this.tools.includes(name) ? 'Agents can call it as a tool.' : 'Agents cannot call it.');
      const intents = entriesOf(own(own(own(this.def, 'surfaces'), 'voice'), 'intents')).filter(([, i]) => own(i, 'action') === name);
      if (intents.length > 0) ways.push('It can be started by voice.');
      if (strings(own(own(this.def, 'exports'), 'actions')).includes(name)) ways.push('Apps that include this one can run it.');
      for (const w of ways) lines.push(line([t(w)], p, 'exposure'));
    }
    if (this.withSteps) {
      const steps = describeSteps(own(action, 'steps'), `${p}/steps`, this.stepCtx({ input: 'action', inputFields: input as never }));
      lines.push(line([t(steps.length === 0 ? 'It does nothing.' : 'What it does:')], `${p}/steps`, 'steps', steps));
    }
    return { pointer: p, kind: 'action', name, title: [nm(name)], ...this.optDesc(own(action, 'description'), `${p}/description`), lines };
  }

  /**
   * Whether an action writes a sensitive entry, in its own steps or in an
   * action of this definition it runs. Its input defaults may then be values
   * of that entry, so they are not shown.
   */
  private writesSensitive(action: string, seen: Set<string> = new Set()): boolean {
    const known = this.writesSensitiveMemo.get(action);
    if (known !== undefined) return known;
    if (seen.has(action) || seen.size > 200) return true;
    seen.add(action);
    const visit = (steps: unknown, depth: number): boolean => {
      if (!Array.isArray(steps) || depth > 40) return depth > 40;
      for (const step of steps) {
        if (!isObject(step)) continue;
        for (const key of ['set', 'append', 'remove', 'patch']) {
          const entry = Object.hasOwn(step, key) ? targetEntry(step[key]) : undefined;
          if (entry !== undefined && this.sensitive.has(entry)) return true;
        }
        const run = asString(own(step, 'run'));
        if (run !== undefined && !run.includes('.') && this.writesSensitive(run, seen)) return true;
        for (const key of ['then', 'else', 'do', 'onError']) if (visit(own(step, key), depth + 1)) return true;
      }
      return false;
    };
    const result = this.sensitive.size > 0 && visit(own(own(own(this.def, 'actions'), action), 'steps'), 0);
    this.writesSensitiveMemo.set(action, result);
    return result;
  }

  private fieldLine(name: string, field: unknown, pointer: string, hideDefault = false): Line {
    const parts: Text = cat(nm(name), ': ', typeWords(own(field, 'type')));
    const extra: Text[] = [];
    if (Object.hasOwn(field as Obj, 'default') && hideDefault) extra.push([t('if left out, a value that is not shown because it may be stored in a sensitive entry')]);
    else if (Object.hasOwn(field as Obj, 'default')) extra.push(cat('if left out, ', describeValue(own(field, 'default'), {}, `${pointer}/default`).text));
    else if (!isRequiredField(field)) extra.push([t('optional')]);
    const description = asString(own(field, 'description'));
    return line(cat(parts, extra.length > 0 ? cat(' (', joinList(extra), ')') : [], description !== undefined ? cat('. Described as: ', author(description, `${pointer}/description`)) : [], '.'), pointer, 'field');
  }

  // Rules

  private rulesIntro(): Line[] {
    if (keysOf(own(this.def, 'rules')).length === 0) return [line([t('It has no rules: it does nothing by itself.')])];
    const intro = [line([t('Rules act without anyone asking. They run as the app, on behalf of the person whose values they change.')])];
    return intro;
  }

  private ruleEntry(name: string, rule: unknown): Entry {
    const p = ptr('rules', name);
    const when = own(rule, 'when');
    const lines: Line[] = [];
    let head: Text;
    let eventCtx: ExpressionContext['event'];
    if (isObject(when) && Object.hasOwn(when, 'becomes')) {
      head = cat('When it becomes true that ', this.expr(when['becomes'], { condition: true }));
    } else if (isObject(when) && Object.hasOwn(when, 'changes')) {
      head = cat('When ', pathWords(when['changes'], { linked: this.linked }), ' changes');
      eventCtx = 'changes';
    } else if (isObject(when) && Object.hasOwn(when, 'event')) {
      const event = asString(when['event']) ?? '';
      head = cat('When ', this.eventWords(event));
      eventCtx = event.startsWith('flow:') ? 'flow' : 'payload';
    } else if (isObject(when) && Object.hasOwn(when, 'every')) {
      const every = asString(when['every']) ?? '';
      const w = everyWords(every);
      head = w !== undefined ? [t(w.charAt(0).toUpperCase() + w.slice(1))] : cat('At the interval ', lit(every));
    } else if (isObject(when) && Object.hasOwn(when, 'lifecycle')) {
      const l = asString(when['lifecycle']) ?? '';
      head = Object.hasOwn(LIFECYCLE_WORDS, l) ? [t(LIFECYCLE_WORDS[l]!)] : cat('At the moment ', lit(l));
    } else head = [t('On a trigger that is not well formed')];
    const cond = own(rule, 'if');
    const ctx: ExpressionContext = eventCtx === undefined ? {} : { event: eventCtx };
    const timed = isObject(when) && (Object.hasOwn(when, 'every') || Object.hasOwn(when, 'lifecycle'));
    const sentence = cat(head, cond !== undefined ? cat(', if ', this.expr(cond, { ...ctx, condition: true }), ', then:') : timed ? ', it does this:' : ', then:');
    const steps = this.withSteps ? describeSteps(own(rule, 'do'), `${p}/do`, this.stepCtx(ctx)) : [];
    lines.push(line(sentence, `${p}/when`, 'trigger', steps));
    if (isObject(when) && when['initial'] === true) lines.push(line([t('It also runs when the app starts if that is already true.')], `${p}/when/initial`, 'trigger'));
    if (isObject(when) && Object.hasOwn(when, 'event')) {
      const event = asString(when['event']) ?? '';
      const ce = capabilityEvent(this.linked, event);
      if (ce !== undefined && typeof ce.event.description === 'string') {
        lines.push(line(cat('The contract of ', nm(ce.capability), ' describes this event as: ', author(ce.event.description, `${p}/when/event`), '.'), `${p}/when/event`, 'trigger'));
      }
    }
    if (isObject(when) && Object.hasOwn(when, 'every')) lines.push(line([t(this.backgroundWords('This rule'))], `${p}/when/every`, 'background'));
    return { pointer: p, kind: 'rule', name, title: [nm(name)], ...this.optDesc(own(rule, 'description'), `${p}/description`), lines };
  }

  private backgroundWords(subject: string): string {
    return this.background.length > 0
      ? `${subject} can also run while the app is not open, because the app asks for permission to run in the background.`
      : `${subject} runs only while the app is open.`;
  }

  private eventWords(event: string): Text {
    if (event.startsWith('action:')) return cat('the action ', nm(event.slice(7)), ' finishes');
    if (event.startsWith('flow:')) return cat('the ', nm(event.slice(5)), ' process moves from one stage to another');
    const dot = event.indexOf('.');
    if (dot > 0) {
      const alias = event.slice(0, dot);
      const member = event.slice(dot + 1);
      if (Object.hasOwn(own(this.def, 'parts') as Obj ?? {}, alias)) return cat('the included app ', nm(alias), ' announces ', nm(member));
      return cat(nm(alias), ' reports ', nm(member));
    }
    return cat('this app announces ', nm(event));
  }

  // Flows

  private flowsIntro(): Line[] {
    if (keysOf(own(this.def, 'flows')).length === 0) return [line([t('It has no multi-step processes.')])];
    return [line([t('A process moves through named stages, and only the moves listed here are possible.')])];
  }

  private flowEntry(name: string, flow: unknown): Entry {
    const p = ptr('flows', name);
    const lines: Line[] = [];
    const over = own(flow, 'over');
    const collection = isObject(over);
    const noun = collection ? itemNoun(over['collection']) : undefined;
    if (collection) {
      lines.push(line(cat('Each entry of ', pathWords(over['collection'], { linked: this.linked }), ' goes through this process separately. Its stage is kept in its ', nm(asString(over['field']) ?? ''), ' field, and it is told apart by its ', nm(asString(over['key']) ?? ''), '.'), `${p}/over`, 'kind'));
    } else lines.push(line([t('There is one of this process for the whole app.')], p, 'kind'));
    lines.push(line(cat('It starts at the stage ', nm(asString(own(flow, 'initial')) ?? ''), '.'), `${p}/initial`, 'initial'));
    const itemEntry = collection ? targetEntry(over['collection']) : undefined;
    const ctx: StepContext = this.stepCtx({ event: 'payload', ...(noun !== undefined ? { item: { noun } } : {}), ...(itemEntry !== undefined ? { itemEntry } : {}) });
    const stages: Line[] = [];
    for (const [stage, st] of entriesOf(own(flow, 'states'))) {
      const sp = ptr('flows', name, 'states', stage);
      const children: Line[] = [];
      const d = asString(own(st, 'description'));
      if (d !== undefined) children.push(line(cat('Described as: ', author(d, `${sp}/description`), '.'), `${sp}/description`, 'description'));
      if (this.withSteps && Array.isArray(own(st, 'enter')) && asArray(own(st, 'enter')).length > 0) children.push(line([t('On arriving at this stage:')], `${sp}/enter`, 'steps', describeSteps(own(st, 'enter'), `${sp}/enter`, ctx)));
      if (this.withSteps && Array.isArray(own(st, 'exit')) && asArray(own(st, 'exit')).length > 0) children.push(line([t('On leaving this stage:')], `${sp}/exit`, 'steps', describeSteps(own(st, 'exit'), `${sp}/exit`, ctx)));
      for (const [event, transitions] of entriesOf(own(st, 'on'))) {
        const tp = ptr('flows', name, 'states', stage, 'on', event);
        if (Array.isArray(transitions)) {
          const options = transitions.map((tr, i) => this.transitionLine(tr, `${tp}/${i}`, ctx, true, i === transitions.length - 1));
          children.push(line(cat('On ', nm(event), ', the first of these that applies:'), tp, 'move', options));
        } else children.push(this.transitionLine(transitions, tp, ctx, false, false, cat('On ', nm(event), ': ')));
      }
      for (const [duration, tr] of entriesOf(own(st, 'after'))) {
        const ap = ptr('flows', name, 'states', stage, 'after', duration);
        const w = durationWords(duration);
        const l = this.transitionLine(tr, ap, ctx, false, false, cat('If it stays at this stage for ', w !== undefined ? [t(w)] : [lit(duration)], ': '), true);
        l.children = [...(l.children ?? []), line([t(this.backgroundWords('This timer'))], ap, 'background')];
        children.push(l);
      }
      const final = own(st, 'final') === true;
      stages.push(line(cat(nm(stage), final ? ' (a final stage: nothing moves on from here)' : ''), sp, 'stage', children));
    }
    lines.push(line([t('Its stages:')], `${p}/states`, 'stages', stages));
    return { pointer: p, kind: 'flow', name, title: cat('the ', nm(name), ' process'), ...this.optDesc(own(flow, 'description'), `${p}/description`), lines };
  }

  private transitionLine(tr: unknown, pointer: string, ctx: StepContext, candidate: boolean, last: boolean, prefix: Text = [], timer = false): Line {
    const to = asString(own(tr, 'to')) ?? '';
    const cond = own(tr, 'if');
    let head: Text;
    if (candidate) head = cond !== undefined ? cat('if ', this.expr(cond, { ...ctx, condition: true }), ', it moves to ', nm(to)) : cat(last ? 'otherwise' : 'in any case', ', it moves to ', nm(to));
    else head = cat(prefix, 'it moves to ', nm(to), cond !== undefined ? cat(', but only if ', this.expr(cond, { ...ctx, condition: true }), ' (otherwise it stays)') : []);
    const children: Line[] = [];
    const allow = own(tr, 'allow');
    if (allow !== undefined) children.push(line(cat('Only allowed when ', this.expr(allow, { ...ctx, condition: true }), '. Otherwise the move is refused.'), `${pointer}/allow`, 'guard'));
    else if (!timer) children.push(line([t('There is no extra check on who may make this move.')], pointer, 'guard'));
    if (this.withSteps && Array.isArray(own(tr, 'do')) && asArray(own(tr, 'do')).length > 0) children.push(line([t('When it moves:')], `${pointer}/do`, 'steps', describeSteps(own(tr, 'do'), `${pointer}/do`, ctx)));
    return line(cat(head, '.'), pointer, 'move', children);
  }

  // Capabilities

  private capabilitiesIntro(): Line[] {
    if (keysOf(own(this.def, 'capabilities')).length === 0) return [line([t('It uses no outside services.')])];
    return [line([t('Each outside service is named by what it does, not by who provides it. Your host connects a provider, and the app can use a service only as far as the permissions below allow.')])];
  }

  private capabilityEntry(alias: string, cap: unknown): Entry {
    const p = ptr('capabilities', alias);
    const lines: Line[] = [];
    const ref = asString(own(cap, 'contract')) ?? '';
    const match = capabilityContract(this.linked, alias);
    if (match === undefined) {
      lines.push(line(cat('Its contract, ', lit(ref), ', could not be found, so what this service can do cannot be described.'), `${p}/contract`, 'contract'));
    } else {
      lines.push(line(cat('Its contract ', lit(ref), ' is for: ', author(match.contract.intent ?? '', `${p}/contract`), '.'), `${p}/contract`, 'contract'));
      const pricing = own(own(match.contract, 'distribution'), 'pricing');
      const model = asString(own(pricing, 'model'));
      if (model === 'paid' || model === 'metered') {
        const terms = asString(own(pricing, 'terms'));
        lines.push(line(cat(`Its contract is marked ${model}: using it may cost money`, terms !== undefined ? cat('. Terms: ', lit(terms)) : [], '.'), `${p}/contract`, 'cost'));
      }
    }
    lines.push(line([t(own(cap, 'required') === false ? 'Optional: the app still works without it.' : 'Required: the app does not load without it.')], `${p}/required`, 'required'));
    const prefer = strings(own(cap, 'prefer'));
    if (prefer.length > 0) lines.push(line(cat('It prefers these providers: ', joinList(prefer.map((x) => [lit(x)])), '. This is only a preference: you and your host choose.'), `${p}/prefer`, 'prefer'));
    const config = own(cap, 'config');
    if (config !== undefined) {
      const v = describeValue(config, {}, `${p}/config`);
      if (v.fields !== undefined) lines.push(line([t('It is set up with:')], `${p}/config`, 'config', v.fields));
      else lines.push(line(cat('It is set up with ', v.text, '.'), `${p}/config`, 'config'));
    }
    const traits = strings(own(match?.contract.interface, 'traits'));
    if (traits.includes('background')) lines.push(line([t('A permission on it lets the app run while you are not using it.')], `${p}/contract`, 'trait'));
    if (traits.includes('egress')) lines.push(line([t('It reaches the web origin it is set up with, and a permission on it lets the app show content, such as images, from there.')], `${p}/contract`, 'trait'));
    if (traits.includes('multiUser')) lines.push(line([t('It can tell the app who people are and which roles they hold.')], `${p}/contract`, 'trait'));
    if (traits.includes('offline')) lines.push(line([t('It can work without a network connection.')], `${p}/contract`, 'trait'));
    const used = this.calls.filter((c) => c.ref.startsWith(`${alias}.`));
    if (used.length > 0) {
      const byOp = new Map<string, CallSite[]>();
      for (const c of used) {
        const list = byOp.get(c.ref) ?? [];
        list.push(c);
        byOp.set(c.ref, list);
      }
      const children: Line[] = [];
      for (const [opRef, sites] of byOp) {
        const op = operation(this.linked, opRef);
        const effect = op === undefined ? undefined : asString(op.operation.effect);
        const owners: Text[] = [];
        for (const s of sites) if (!owners.some((o) => JSON.stringify(o) === JSON.stringify(s.owner))) owners.push(s.owner);
        children.push(line(cat(words(opRef.slice(alias.length + 1)), effect !== undefined && Object.hasOwn(EFFECT_WORDS, effect) ? ` (${EFFECT_WORDS[effect]})` : '', op?.operation.interactive === true ? ', asking you each time' : '', ', for ', joinList(owners), '.'), sites[0]!.pointer, 'operation'));
      }
      lines.push(line([t('The app uses it to:')], p, 'operations', children));
    } else lines.push(line([t('No step of the app calls it directly.')], p, 'operations'));
    const listened = entriesOf(own(this.def, 'rules')).map(([, r]) => asString(own(own(r, 'when'), 'event')) ?? '').filter((e) => e.startsWith(`${alias}.`));
    const refreshed = entriesOf(own(this.def, 'state')).flatMap(([, s]) => strings(own(own(own(s, 'source'), 'refresh'), 'on'))).filter((e) => e.startsWith(`${alias}.`));
    const events = [...new Set([...listened, ...refreshed])];
    if (events.length > 0) lines.push(line(cat('The app listens for: ', joinList(events.map((e) => [t(words(e.slice(alias.length + 1)))])), '.'), p, 'events'));
    const grants = grantsOn(this.linked, alias);
    lines.push(line(grants.length > 0 ? cat('Permissions asked for on it: ', joinList(grants.map((g) => [nm(g)])), '.') : [t('The app asks for no permission on it, so it cannot use it.')], '/grants', 'grants'));
    return { pointer: p, kind: 'capability', name: alias, title: [nm(alias)], ...this.optDesc(own(cap, 'description'), `${p}/description`), lines };
  }

  // Permissions

  private permissionsIntro(): Line[] {
    const own_ = keysOf(own(this.def, 'grants')).length;
    if (own_ === 0 && partGrants(this.linked).length === 0) return [line([t('It asks for no permissions.')])];
    return [line([t('These are requests, not permissions already given: you or your host approve them, and the host can give less than asked but never more.')])];
  }

  private grantEntry(name: string, grant: unknown): Entry {
    const p = ptr('grants', name);
    const lines = this.grantLines(this.linked, grant as Obj, p, p);
    return { pointer: p, kind: 'grant', name, title: [nm(name)], ...this.optDesc(own(grant, 'reason'), `${p}/reason`), lines };
  }

  private grantLines(holder: Linked, grant: Obj, p: string, _reasonPointer: string, adjust?: Obj): Line[] {
    const lines: Line[] = [];
    if (Object.hasOwn(grant, 'code')) {
      lines.push(line(cat('It asks to run the code module ', nm(asString(grant['code']) ?? ''), '.'), `${p}/code`, 'target'));
    } else {
      const alias = asString(grant['capability']) ?? '';
      const match = capabilityContract(holder, alias);
      const requested = strings(grant['scopes']);
      const scopes = adjust !== undefined && Array.isArray(adjust['scopes']) ? requested.filter((s) => strings(adjust['scopes']).includes(s)) : requested;
      const children = scopes.map((s) => {
        const decl = scopeDeclaration(holder, alias, s);
        if (decl === undefined) return line(cat(lit(s), ': its contract does not describe this.'), `${p}/scopes`, 'scope');
        return line(cat(lit(s), ': ', author(asString(decl.description) ?? '', `${p}/scopes`), `. Sensitivity: ${asString(decl.sensitivity) ?? 'not stated'}.`), `${p}/scopes`, 'scope');
      });
      lines.push(line(cat('It asks to use ', nm(alias), ' for:'), `${p}/scopes`, 'target', children));
      const ops = entriesOf(own(match?.contract.interface, 'operations')).filter(([, op]) => scopes.includes(asString(own(op, 'scope')) ?? ''));
      if (ops.length > 0) {
        lines.push(line([t('This lets it:')], `${p}/scopes`, 'covers', ops.map(([o, op]) => {
          const effect = asString(own(op, 'effect')) ?? '';
          const description = asString(own(op, 'description'));
          return line(cat(words(o), Object.hasOwn(EFFECT_WORDS, effect) ? ` (${EFFECT_WORDS[effect]})` : '', description !== undefined ? cat(': ', author(description, `${p}/capability`)) : [], '.'), `${p}/scopes`, 'operation');
        })));
      }
      const events = entriesOf(own(match?.contract.interface, 'events')).filter(([, ev]) => scopes.includes(asString(own(ev, 'scope')) ?? ''));
      if (events.length > 0) lines.push(line(cat('It also lets the app be told when: ', joinList(events.map(([e]) => [t(words(e))])), '.'), `${p}/scopes`, 'covers'));
      const where = grant['where'];
      if (typeof where === 'string') lines.push(line(cat('Only when ', this.expr(where, { input: 'grant', condition: true }), '.'), `${p}/where`, 'condition'));
      if (traitsOf(holder, alias).includes('background')) lines.push(line([t('Holding it lets the app run while you are not using it.')], `${p}/capability`, 'background'));
      if (traitsOf(holder, alias).includes('egress')) lines.push(line([t('Holding it lets the app load content from the web origin this service is set up with.')], `${p}/capability`, 'egress'));
    }
    const rate = rateWords(grant['rate']);
    lines.push(line([t(rate !== undefined ? `Limited to ${rate}.` : 'No limit on how often is asked for.')], `${p}/rate`, 'limit'));
    const duration = asString(grant['duration']);
    const dw = duration !== undefined ? durationWords(duration) : undefined;
    lines.push(line([t(duration === undefined ? 'No time limit is asked for.' : dw !== undefined ? `It asks to keep this permission for at most ${dw}.` : 'It asks for a time limit that is not well formed.')], `${p}/duration`, 'duration'));
    lines.push(line([t(grant['required'] === false ? 'Optional: if it is declined, the app still loads, and what it covers will not work.' : 'Required: if it is declined, the app does not load.')], `${p}/required`, 'required'));
    return lines;
  }

  private partGrantEntry(pg: PartGrant): Entry {
    const holderMeta = own(pg.holder.definition, 'meta');
    const holderName = asString(own(holderMeta, 'name'));
    const lines: Line[] = [];
    const chain = joinList(pg.path.map((x) => [nm(x)]).reverse(), 'inside');
    lines.push(line(cat('Requested by the included app ', chain, holderName !== undefined ? cat(' (', author(holderName, pg.pointer, MAX_NAME_TEXT), ')') : [], ', not by this app itself.'), pg.pointer, 'attribution'));
    const declined = pg.adjustments.find((a) => a.adjustment === false);
    if (declined !== undefined) {
      lines.push(line(cat(pg.path.length === 1 ? 'This app declines it' : 'It is declined by the app that includes it', ', so it is never asked for, and what it covers does not work in the included app.'), declined.pointer, 'declined'));
      lines.push(...this.grantLines(pg.holder, pg.grant, pg.pointer, pg.pointer).filter((l) => l.topic === 'target'));
    } else {
      let adjust: Obj | undefined;
      for (const a of pg.adjustments) if (a.adjustment !== false) adjust = { ...(adjust ?? {}), ...a.adjustment };
      for (const l of this.grantLines(pg.holder, pg.grant, pg.pointer, pg.pointer, adjust)) {
        if (l.topic === 'limit') {
          for (const a of pg.adjustments) {
            if (a.adjustment !== false && typeof a.adjustment['where'] === 'string') {
              lines.push(line(cat('The app that includes it adds a condition: only when ', this.expr(a.adjustment['where'], { input: 'grant', condition: true }), '.'), `${a.pointer}/where`, 'condition'));
            }
          }
        }
        lines.push(this.narrowed(l, pg, adjust));
      }
    }
    return { pointer: pg.pointer, kind: 'partGrant', name: pg.name, title: cat(nm(pg.name), ' (for the included app ', nm(pg.path[pg.path.length - 1]!), ')'), ...this.optDesc(own(pg.grant, 'reason'), pg.pointer), lines };
  }

  /** Rewrites limit lines of a part's request to show how the including app narrowed them. */
  private narrowed(l: Line, pg: PartGrant, adjust: Obj | undefined): Line {
    if (adjust === undefined) return l;
    const where = pg.adjustments.filter((a) => a.adjustment !== false).map((a) => ({ a: a.adjustment as Obj, pointer: a.pointer }));
    const last = where[where.length - 1];
    const ptrOf = last?.pointer ?? pg.pointer;
    if (l.topic === 'limit' && adjust['rate'] !== undefined) {
      const was = rateWords(pg.grant['rate']);
      return line([t(`Limited to ${rateWords(adjust['rate']) ?? 'a rate that is not well formed'}, narrowed by the app that includes it${was !== undefined ? ` (the included app asked for ${was})` : ''}.`)], `${ptrOf}/rate`, 'limit');
    }
    if (l.topic === 'duration' && typeof adjust['duration'] === 'string') {
      const was = typeof pg.grant['duration'] === 'string' ? durationWords(pg.grant['duration']) : undefined;
      return line([t(`It may be kept for at most ${durationWords(adjust['duration']) ?? 'a time that is not well formed'}, narrowed by the app that includes it${was !== undefined ? ` (the included app asked for ${was})` : ''}.`)], `${ptrOf}/duration`, 'duration');
    }
    if (l.topic === 'target' && Array.isArray(adjust['scopes'])) {
      return { ...l, text: cat(l.text.slice(0, -1), ' (narrowed by the app that includes it to fewer scopes):') };
    }
    return l;
  }

  // Code

  private codeIntro(): Line[] {
    if (keysOf(own(this.def, 'code')).length === 0) return [line([t('It runs no code of its own.')])];
    return [line([t('Code runs in a sandbox, only with a permission naming it. By the rules of the standard it cannot reach the network, storage, the clock or randomness, and it cannot use outside services: it only turns its input into its output.')])];
  }

  private codeEntry(name: string, mod: unknown): Entry {
    const p = ptr('code', name);
    const lines: Line[] = [];
    const runtime = asString(own(mod, 'runtime'));
    lines.push(line(runtime === 'js' ? [t('Written in JavaScript.')] : cat('Written for the runtime ', lit(runtime ?? '')), `${p}/runtime`, 'runtime'));
    const source = own(mod, 'source');
    const module = own(mod, 'module');
    if (typeof source === 'string') lines.push(line([t(`Its code is written into the definition (${count([...source].length, 'character')}).`)], `${p}/source`, 'source'));
    else if (isObject(module)) lines.push(line(cat('Its code is loaded from ', lit(asString(module['uri']) ?? ''), ', pinned to exact content by a digest.'), `${p}/module`, 'source'));
    const fields = entriesOf(own(mod, 'input'));
    if (fields.length > 0) lines.push(line([t('It takes:')], `${p}/input`, 'input', fields.map(([f, field]) => this.fieldLine(f, field, ptr('code', name, 'input', f)))));
    const output = own(mod, 'output');
    if (output !== undefined) lines.push(line(cat('It gives back ', typeWords(output), '.'), `${p}/output`, 'output'));
    const limits = own(mod, 'limits');
    const time = own(limits, 'timeMs');
    const memory = own(limits, 'memoryMb');
    lines.push(line([t(`Each run may take at most ${num(typeof time === 'number' ? time : 100)} milliseconds and ${num(typeof memory === 'number' ? memory : 32)} megabytes${limits === undefined ? ' (the standard limits)' : ''}.`)], `${p}/limits`, 'limit'));
    const grants = entriesOf(own(this.def, 'grants')).filter(([, g]) => own(g, 'code') === name).map(([g]) => [nm(g)]);
    lines.push(line(grants.length > 0 ? cat('It runs only with the permission ', joinList(grants), '.') : [t('No permission names it, so it cannot run.')], '/grants', 'grants'));
    const runs = this.codeRuns.get(name) ?? [];
    const owners: Text[] = [];
    for (const o of runs) if (!owners.some((x) => JSON.stringify(x) === JSON.stringify(o))) owners.push(o);
    if (owners.length > 0) lines.push(line(cat('It is run by ', joinList(owners), '.'), p, 'usedBy'));
    return { pointer: p, kind: 'code', name, title: [nm(name)], ...this.optDesc(own(mod, 'description'), `${p}/description`), lines };
  }

  // Surfaces

  private surfacesIntro(): Line[] {
    const surfaces = own(this.def, 'surfaces');
    if (keysOf(surfaces).length === 0) return [line([t('It has no screens, agent tools or voice commands. It is still a complete app that other apps can include.')])];
    return [line([t('Screens, agents and voice all use the same actions, with the same checks. None of them holds logic of its own.')])];
  }

  private surfaceEntries(): Entry[] {
    const out: Entry[] = [];
    const surfaces = own(this.def, 'surfaces');
    const visual = own(surfaces, 'visual');
    const start = asString(own(visual, 'start'));
    for (const [view, v] of entriesOf(own(visual, 'views'))) out.push(this.safe('view', view, ptr('surfaces', 'visual', 'views', view), () => this.viewEntry(view, v, view === start)));
    if (this.hasAgent) out.push(this.safe('agent', 'agent', '/surfaces/agent', () => this.agentEntry()));
    const voice = own(surfaces, 'voice');
    if (isObject(voice)) out.push(this.safe('voice', 'voice', '/surfaces/voice', () => this.voiceEntry(voice)));
    return out;
  }

  private viewEntry(name: string, view: unknown, isStart: boolean): Entry {
    const p = ptr('surfaces', 'visual', 'views', name);
    const lines: Line[] = [];
    const ctx: ExpressionContext = { linked: this.linked };
    if (isStart) lines.push(line([t('This is the first screen.')], '/surfaces/visual/start', 'start'));
    const title = own(view, 'title');
    if (title !== undefined) lines.push(line(cat('Its title is ', describeValue(title, ctx, `${p}/title`).text, '.'), `${p}/title`, 'title'));
    const inputs = entriesOf(own(view, 'input'));
    if (inputs.length > 0) lines.push(line([t('It is opened with:')], `${p}/input`, 'input', inputs.map(([f, field]) => this.fieldLine(f, field, ptr('surfaces', 'visual', 'views', name, 'input', f)))));
    const facts = this.views.get(name) ?? newViewFacts();
    const unique = <T,>(xs: T[], key: (x: T) => string): T[] => xs.filter((x, i) => xs.findIndex((y) => key(y) === key(x)) === i);
    const runs = unique(facts.runs, (r) => r.ref);
    if (runs.length > 0) {
      lines.push(line(cat('From here you can start: ', joinList(runs.map((r) => {
        const dot = r.ref.indexOf('.');
        return dot > 0 ? cat(nm(r.ref.slice(dot + 1)), ' (of the included app ', nm(r.ref.slice(0, dot)), ')') : [nm(r.ref)];
      })), '.'), runs[0]!.pointer, 'actions'));
    }
    const navs = unique(facts.navigates.filter((n) => n.view !== 'back'), (n) => n.view);
    if (navs.length > 0) lines.push(line(cat('It leads to the screens: ', joinList(navs.map((n) => [nm(n.view)])), '.'), navs[0]!.pointer, 'navigation'));
    const calls = unique(facts.calls, (c) => c.ref);
    if (calls.length > 0) {
      lines.push(line(cat('Its controls call outside services directly: ', joinList(calls.map((c) => {
        const dot = c.ref.indexOf('.');
        return dot > 0 ? cat(nm(c.ref.slice(0, dot)), ' to ', words(c.ref.slice(dot + 1))) : [lit(c.ref)];
      })), '.'), calls[0]!.pointer, 'calls'));
    }
    const writes = unique([...facts.binds, ...facts.sets].filter((s) => s.path.startsWith('state.')), (s) => s.path.split('.')[1] ?? '');
    if (writes.length > 0) lines.push(line(cat('It changes these values directly as you use it: ', joinList(writes.map((s) => pathWords(`state.${s.path.split('.')[1] ?? ''}`, ctx))), '.'), writes[0]!.pointer, 'writes'));
    for (const pv of facts.partViews) lines.push(line(cat('It shows the screen ', nm(pv.view), ' of the included app ', nm(pv.part), '.'), pv.pointer, 'part'));
    for (const ref of facts.controls) {
      const pricing = own(own(contract(this.linked, ref)?.contract, 'distribution'), 'pricing');
      const model = asString(own(pricing, 'model'));
      if (model !== 'paid' && model !== 'metered') continue;
      const terms = asString(own(pricing, 'terms'));
      lines.push(line(cat('It uses ', controlWords(ref), ', which is marked ', model, ': using it may cost money', terms !== undefined ? cat('. Terms: ', lit(terms)) : [], '.'), p, 'cost'));
    }
    const reach = egressOrigins(this.linked).length > 0;
    for (const r of facts.remote) {
      const v = describeValue(r.value, ctx, r.pointer);
      lines.push(line(reach
        ? cat('It can load content from the web: ', v.text, ' (for ', controlWords(r.control), '), but only from the web origins listed under network.')
        : cat('It shows content named by ', v.text, ' (for ', controlWords(r.control), '). The app has no permission to load anything from the web, so only content the host already holds can appear.'), r.pointer, 'egress'));
    }
    return { pointer: p, kind: 'view', name, title: cat('the screen ', nm(name)), lines };
  }

  private agentEntry(): Entry {
    const p = '/surfaces/agent';
    const agent = agentSurface(this.linked)!;
    const lines: Line[] = [];
    const describe = own(own(agent, 'tools'), 'describe');
    if (this.tools.length === 0) lines.push(line([t('Agents can call none of its actions.')], `${p}/tools`, 'tools'));
    else {
      lines.push(line([t('Agents can call these actions as tools:')], `${p}/tools`, 'tools', this.tools.map((name) => {
        const action = own(own(this.def, 'actions'), name);
        const override = asString(own(describe, name));
        const parts: Text = cat(nm(name), ' (the tool ', lit(name), ')');
        const confirm = own(action, 'confirm') === true ? ', which needs a person to confirm each call' : '';
        return line(cat(parts, confirm, override !== undefined ? cat('. Described for agents as: ', author(override, ptr('surfaces', 'agent', 'tools', 'describe', name))) : [], '.'), ptr('actions', name), 'tool');
      })));
    }
    const sensitive = this.resources.filter((r) => own(own(own(this.def, 'state'), r), 'sensitive') === true);
    if (this.resources.length === 0) lines.push(line([t('Agents can read none of its values.')], `${p}/resources`, 'resources'));
    else lines.push(line(cat('Agents can read: ', joinList(this.resources.map((r) => cat(nm(r), sensitive.includes(r) ? ' (marked sensitive, listed for agents by name)' : ''))), '.'), `${p}/resources`, 'resources'));
    const events = agentEvents(this.linked);
    if (events.length > 0) lines.push(line(cat('Agents can be told when: ', joinList(events.map((e) => (e.startsWith('flow:') ? cat('the ', nm(e.slice(5)), ' process moves') : e.startsWith('action:') ? cat('the action ', nm(e.slice(7)), ' finishes') : [nm(e)]))), '.'), `${p}/events`, 'events'));
    lines.push(line([t('Every tool call is subject to the same checks and confirmations as when a person acts, and an agent can only use the actions it has been given access to.')], p, 'note'));
    const instructions = asString(own(agent, 'instructions'));
    const description = instructions !== undefined ? { description: [author(instructions, `${p}/instructions`, MAX_LONG_AUTHOR_TEXT)] } : {};
    return { pointer: p, kind: 'agent', name: 'agent', title: [t('AI agents')], ...description, lines };
  }

  private voiceEntry(voice: Obj): Entry {
    const p = '/surfaces/voice';
    const lines: Line[] = [];
    const ctx: ExpressionContext = { linked: this.linked };
    if (voice['greeting'] !== undefined) lines.push(line(cat('It greets you with ', describeValue(voice['greeting'], ctx, `${p}/greeting`).text, '.'), `${p}/greeting`, 'greeting'));
    const intents = entriesOf(voice['intents']).map(([name, intent]) => {
      const ip = ptr('surfaces', 'voice', 'intents', name);
      const examples = strings(own(intent, 'examples')).slice(0, 6).map((e) => [lit(e)]);
      const reply = own(intent, 'reply');
      const children = reply !== undefined ? [line(cat('It replies with ', describeValue(reply, ctx, `${ip}/reply`).text, '.'), `${ip}/reply`, 'reply')] : [];
      return line(cat('Saying something like ', joinList(examples, 'or'), ' runs the action ', nm(asString(own(intent, 'action')) ?? ''), '.'), ip, 'intent', children);
    });
    if (intents.length > 0) lines.push(line([t('Voice commands:')], `${p}/intents`, 'intents', intents));
    lines.push(line([t('Voice support is experimental in this version of the standard.')], p, 'note'));
    return { pointer: p, kind: 'voice', name: 'voice', title: [t('Voice')], lines };
  }

  // Parts

  private partsIntro(): Line[] {
    if (keysOf(own(this.def, 'parts')).length === 0) return [line([t('It includes no other apps.')])];
    return [line([t('An included app keeps its own values. This app sees only what the included app shares, and the included app’s permission requests are shown with this app’s.')])];
  }

  private partEntry(name: string, part: unknown): Entry {
    const p = ptr('parts', name);
    const lines: Line[] = [];
    const alias = asString(own(part, 'definition')) ?? '';
    const use = own(own(own(this.def, 'uses'), 'definitions'), alias);
    const usePointer = ptr('uses', 'definitions', alias);
    lines.push(line(cat('It is the app ', lit(asString(own(use, 'id')) ?? ''), ' at a version matching ', lit(asString(own(use, 'version')) ?? ''), own(use, 'digest') !== undefined ? ', pinned to exact content by a digest' : ', not pinned to exact content, so a newer matching version may be used', '.'), usePointer, 'identity'));
    const child = own(this.linked.parts, name) as Linked | undefined;
    if (child === undefined) {
      lines.push(line([t('It could not be found, so what it does cannot be described.')], usePointer, 'missing'));
      return { pointer: p, kind: 'part', name, title: cat('the included app ', nm(name)), lines };
    }
    const meta = own(child.definition, 'meta');
    const cname = asString(own(meta, 'name'));
    const cdesc = asString(own(meta, 'description'));
    lines.push(line(cat('Found version ', lit(asString(own(child.definition, 'version')) ?? ''), cname !== undefined ? cat(', named ', author(cname, usePointer, MAX_NAME_TEXT)) : [], '.'), usePointer, 'resolved'));
    if (cdesc !== undefined) lines.push(line(cat('Its author describes it as: ', author(cdesc, usePointer), '.'), usePointer, 'description'));
    const exports = own(child.definition, 'exports');
    const inputs = own(exports, 'inputs');
    for (const [key, value] of entriesOf(own(part, 'with'))) {
      const target = asString(own(inputs, key));
      lines.push(line(cat('Its ', target !== undefined && target.startsWith('state.') ? pathWords(target, {}) : [nm(key)], ' always follows ', describeValue(value, { linked: this.linked }, ptr('parts', name, 'with', key)).text, ' from this app.'), ptr('parts', name, 'with', key), 'input'));
    }
    const partCaps = keysOf(own(child.definition, 'capabilities'));
    const mapping = own(part, 'capabilities');
    for (const c of partCaps) {
      const mapped = asString(own(mapping, c));
      lines.push(line(mapped !== undefined ? cat('Its ', nm(c), ' uses this app’s ', nm(mapped), '.') : cat('Its ', nm(c), ' is connected by the host separately.'), mapped !== undefined ? ptr('parts', name, 'capabilities', c) : p, 'capability'));
    }
    const shared: [string, string][] = [['state', 'This app can read its values: '], ['actions', 'This app can run its actions: '], ['events', 'This app can listen for its events: '], ['views', 'This app can show its screens: ']];
    for (const [key, words_] of shared) {
      const names = strings(own(exports, key));
      if (names.length > 0) lines.push(line(cat(words_, joinList(names.map((x) => [nm(x)])), '.'), p, 'exports'));
    }
    const grants = keysOf(own(child.definition, 'grants'));
    if (grants.length > 0) lines.push(line([t(`It asks for ${count(grants.length, 'permission')} of its own, listed with this app’s permissions.`)], p, 'grants'));
    const nested = keysOf(own(child.definition, 'parts'));
    if (nested.length > 0) lines.push(line(cat('It includes further apps: ', joinList(nested.map((x) => [nm(x)])), '.'), p, 'parts'));
    return { pointer: p, kind: 'part', name, title: cat('the included app ', nm(name)), lines };
  }

  // Network

  private networkIntro(): Line[] {
    const origins = egressOrigins(this.linked);
    const fromParts = this.partOrigins();
    const out: Line[] = [];
    if (origins.length === 0 && fromParts.length === 0) {
      out.push(line([t('This app names no web origin it may contact or load content from.')], '/capabilities', 'none'));
    } else {
      out.push(line([t('The host lets the app contact, or load content such as images from, only these web origins, and only while the app holds the permission named.')], '/capabilities', 'origins'));
    }
    if (keysOf(own(this.def, 'capabilities')).length > 0) {
      out.push(line([t('Outside services are connected by the host, which decides how they reach the network.')], '/capabilities', 'services'));
    }
    return out;
  }

  private partOrigins(): { path: string[]; origin: EgressOrigin }[] {
    const out: { path: string[]; origin: EgressOrigin }[] = [];
    const visit = (current: Linked, path: string[], depth: number): void => {
      if (depth > 8) return;
      for (const [partName] of entriesOf(own(current.definition, 'parts'))) {
        const child = own(current.parts, partName) as Linked | undefined;
        if (child === undefined) continue;
        for (const o of egressOrigins(child)) out.push({ path: [...path, partName], origin: o });
        visit(child, [...path, partName], depth + 1);
      }
    };
    visit(this.linked, [], 0);
    return out;
  }

  private originEntry(o: EgressOrigin, path: string[], pointer: string): Entry {
    const lines: Line[] = [];
    const title: Text = o.origin !== undefined ? cat('the web origin ', lit(o.origin)) : [t('a web origin set when the app loads')];
    if (o.origin === undefined) {
      const conf = o.configured;
      lines.push(line(cat('It is set to ', typeof conf === 'string' && conf.startsWith('=') ? phraseExpression(conf.slice(1), { linked: this.linked }) : describeValue(conf, {}, pointer).text, '.'), pointer, 'origin'));
    }
    if (path.length > 0) lines.push(line(cat('It is used by the included app ', nm(path[path.length - 1]!), '.'), pointer, 'attribution'));
    lines.push(line(cat('Reached through ', nm(o.capability), ', with the permission ', joinList(o.grants.map((g) => [nm(g)])), '.'), pointer, 'via'));
    if (path.length === 0) {
      const remote: Line[] = [];
      for (const [view, facts] of this.views) {
        for (const r of facts.remote) {
          remote.push(line(cat('the screen ', nm(view), ' loads ', describeValue(r.value, { linked: this.linked }, r.pointer).text, ' (for ', controlWords(r.control), ')'), r.pointer, 'egress'));
        }
      }
      if (remote.length > 0) lines.push(line([t('Content the screens load from the web, which the host allows only from this list of origins:')], pointer, 'remote', remote));
    }
    return { pointer, kind: 'origin', name: o.origin ?? o.capability, title, lines };
  }

  private networkEntries(): Entry[] {
    const out: Entry[] = [];
    for (const o of egressOrigins(this.linked)) out.push(this.safe('origin', o.capability, o.pointer, () => this.originEntry(o, [], o.pointer)));
    for (const { path, origin } of this.partOrigins()) {
      const pointer = ptr('parts', path[0]!);
      out.push(this.safe('origin', origin.capability, pointer, () => this.originEntry(origin, path, pointer)));
    }
    return out;
  }

  // Roles

  private rolesIntro(): Line[] {
    if (keysOf(own(this.def, 'roles')).length === 0) return [line([t('It names no roles.')])];
    return [line([t('The app never says who holds a role: the host decides, from your organization or from the app’s owner. A person who installs the app for their own use holds every role.')])];
  }

  private roleEntry(name: string, role: unknown): Entry {
    const p = ptr('roles', name);
    return { pointer: p, kind: 'role', name, title: cat('the ', nm(name), ' role'), ...this.optDesc(own(role, 'description'), `${p}/description`), lines: [] };
  }
}

/** `core:image` as "the image control". */
function controlWords(ref: string): Text {
  const parts = splitContractRef(ref);
  return parts === undefined ? cat('the control ', lit(ref)) : cat('the ', nm(parts.name), ' control');
}

function traitsOf(linked: Linked, alias: string): string[] {
  return strings(own(capabilityContract(linked, alias)?.contract.interface, 'traits'));
}

/** Explains a linked definition in plain language, without running it. Deterministic and never throws. */
export function explain(linked: Linked, options: ExplainOptions = {}): Explanation {
  return new Explainer(linked, options).run();
}

