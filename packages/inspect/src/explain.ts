/**
 * Explain: a definition in plain language, without running it (core
 * section 15). The result is a structure of sections and entries, each
 * carrying the JSON Pointer it describes; `renderExplanation` turns it into
 * text or Markdown.
 */
import { capabilityContract, capabilityEvent, contract, declaredSections, isRequiredField, operation, parseAssetRef, scopeDeclaration, splitContractRef, stepKind, walkDefinition } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, references, valueExpressions } from '@openappdefinition/expr';
import { callSites } from './outside.ts';
import { phraseExpression } from './expression.ts';
import type { ExpressionContext } from './expression.ts';
import type { Entry, Explanation, Line, Section, SectionId, Text } from './model.ts';
import { WITHHELD_WRITTEN, describeHandler, describeSteps, describeValue, hasLiteral, itemNoun, pathWords, sensitiveEntries, targetEntry } from './steps.ts';
import { linkedWithDefaultTexts, textLanguages } from './default-texts.ts';
import { withholding } from './withhold.ts';
import type { Withholding } from './withhold.ts';
import type { StepContext } from './steps.ts';
import { agentEvents, agentResources, agentSurface, agentTools, byUseOf, capabilitiesWithTrait, egressOrigins, grantsOn, partExport, permitsEgress, reachableOrigins, sensitivity } from './surface.ts';
import type { ByUse, ReachableOrigin, Sensitivity } from './surface.ts';
import { MAX_LONG_AUTHOR_TEXT, MAX_NAME_TEXT, author, cat, count, durationWords, everyWords, isNameShaped, joinList, line, lit, nm, num, plain, rateWords, t, words } from './text.ts';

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
  credits: 'Credits',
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
  session: 'Kept only while the app is open (one value for each person on each device), then forgotten.',
  device: 'Kept on one device, separately for each person who uses the app there.',
  user: 'Each person who uses the app has their own value, which follows them across their devices.',
  shared: 'Shared: one value for everyone who uses this copy of the app.',
};

const LIFECYCLE_WORDS: Record<string, string> = {
  install: 'When the app is installed',
  open: 'When someone opens the app',
  close: 'When someone closes the app',
};

/** The most lines one action lists for the flow moves and other actions it is subject to. */
const MAX_GUARD_LINES = 12;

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

/** The checks beyond its own that an action is subject to, as explanation lines. */
interface Guarded {
  lines: Line[];
  /** False when the search for further checks gave up, so it cannot be said that there are none. */
  complete: boolean;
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
  /** The capabilities, in this app or an included one, through which the app asks to run in the background. */
  private readonly background: Text[];
  private readonly calls: CallSite[] = [];
  private readonly views = new Map<string, ViewFacts>();
  private readonly codeRuns = new Map<string, Text[]>();
  private readonly sensitive: Set<string>;
  private readonly sens: Sensitivity;
  private readonly wh: Withholding;
  private readonly guardsMemo = new Map<string, Guarded>();

  constructor(linked: Linked, options: ExplainOptions) {
    this.linked = linked;
    this.sens = sensitivity(linked);
    this.sensitive = sensitiveEntries(linked);
    for (const name of options.withhold ?? []) if (typeof name === 'string') this.sensitive.add(name);
    this.wh = withholding(linked, this.sensitive);
    this.def = (isObject(linked.definition) ? linked.definition : {}) as unknown as Obj;
    this.withSteps = options.steps !== false;
    this.tools = agentTools(linked);
    this.resources = agentResources(linked);
    this.hasAgent = agentSurface(linked) !== undefined;
    this.background = this.backgroundVia();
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
    // Credits come last, and only when a picture the app carries has one.
    const credits = this.creditLines();
    if (credits.length > 0) sections.push(this.section('credits', '/assets', credits, []));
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
    const texts = textLanguages(this.linked.definition);
    if (texts !== null) {
      const others = texts.languages.filter((tag) => tag !== texts.dflt);
      const said = others.length === 0
        ? cat('Its texts are written in the language ', lit(texts.dflt), '; it carries no other language.')
        : cat(`Its texts are in ${others.length + 1} languages: `, joinList([[lit(texts.dflt), t(' (the default)')], ...others.map((tag) => [lit(tag)])]), '. This explanation quotes the default language.');
      out.push(line(said, '/localization', 'languages'));
    }
    out.push(line([t('The names of its values, actions, permissions, screens and other parts shown in this explanation were chosen by the app’s author.')], '', 'names'));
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
    const sourced = entriesOf(own(def, 'state')).filter(([, e]) => isObject(own(e, 'source')));
    const timedSources = sourced.filter(([, e]) => typeof own(own(own(e, 'source'), 'refresh'), 'every') === 'string');
    const everyRules = entriesOf(own(def, 'rules')).filter(([, r]) => Object.hasOwn(isObject(own(r, 'when')) ? (own(r, 'when') as Obj) : {}, 'every'));
    const busyParts = this.partsActingAlone();
    if (rules === 0 && !timers && sourced.length === 0 && busyParts.length === 0) out.push(line([t('On its own: nothing. Everything it does starts with an action someone takes.')], '/rules', 'onItsOwn'));
    else {
      const what: Text[] = [];
      if (rules > 0) what.push([t(`it follows ${count(rules, 'rule')} that ${rules === 1 ? 'acts' : 'act'} without being asked`)]);
      if (timers) what.push([t('some of its processes move on by themselves after a set time')]);
      if (timedSources.length > 0) what.push(cat('it fetches ', joinList(timedSources.map(([name]) => [nm(name)])), ' from outside services again on a schedule'));
      const untimed = sourced.filter(([, e]) => typeof own(own(own(e, 'source'), 'refresh'), 'every') !== 'string');
      if (untimed.length > 0) what.push(cat('it fetches ', joinList(untimed.map(([name]) => [nm(name)])), ' from outside services by itself, at the moments listed with each'));
      if (busyParts.length > 0) what.push(cat(busyParts.length === 1 ? 'the app it includes, ' : 'the apps it includes, ', joinList(busyParts.map((x) => [nm(x)])), ', also ', busyParts.length === 1 ? 'acts' : 'act', ' on ', busyParts.length === 1 ? 'its' : 'their', ' own'));
      // What runs on a schedule; a rule that says `foreground` never runs unattended, whatever the app holds.
      const unattended: Text[] = [
        ...everyRules.filter(([, r]) => own(own(r, 'when'), 'foreground') !== true).map(([name]) => cat('the rule ', nm(name))),
        ...entriesOf(own(def, 'flows')).filter(([, f]) => entriesOf(own(f, 'states')).some(([, st]) => keysOf(own(st, 'after')).length > 0)).map(([name]) => cat('the timed moves of the ', nm(name), ' process')),
        ...timedSources.map(([name]) => cat('the timed fetch of ', nm(name))),
      ];
      const foreground = everyRules.filter(([, r]) => own(own(r, 'when'), 'foreground') === true).map(([name]) => [nm(name)]);
      let when: Text;
      if (unattended.length === 0) when = [t('.')];
      else if (this.background.length > 0) when = cat('. It asks for permission to keep running while nobody has it open (through ', joinList(this.background), '), so these can run then: ', joinList(unattended), '.');
      else when = [t('. It does not ask for permission to run in the background, so what it does on a schedule happens only while someone has it open.')];
      if (foreground.length > 0) when = cat(when, ' ', foreground.length === 1 ? 'The rule ' : 'The rules ', joinList(foreground), ` ${foreground.length === 1 ? 'runs' : 'run'} only while someone has the app open, whatever permission the app holds.`);
      out.push(line(cat('On its own: ', joinList(what), when), '/rules', 'onItsOwn'));
    }

    // Reach
    const caps: Text[] = entriesOf(own(def, 'capabilities')).map(([a, c]) => cat(nm(a), own(c, 'required') === false ? ' (optional)' : ' (required)'));
    // An included app's own capabilities, unless it uses one of this app's.
    for (const { path, linked: child, mapping } of this.partTree()) {
      for (const [a, c] of entriesOf(own(child.definition, 'capabilities'))) {
        if (own(mapping, a) !== undefined) continue;
        caps.push(cat(nm(a), ' (of the included app ', nm(path[path.length - 1]!), own(c, 'required') === false ? ', optional)' : ', required)'));
      }
    }
    if (caps.length === 0) out.push(line([t('Outside services: none.')], '/capabilities', 'reach'));
    else out.push(line(cat('Outside services: ', joinList(caps), '.'), '/capabilities', 'reach'));

    const grants = entriesOf(own(def, 'grants'));
    const allPgs = partGrants(this.linked);
    const pgs = allPgs.filter((pg) => !pg.adjustments.some((a) => a.adjustment === false));
    const declinedCount = allPgs.length - pgs.length;
    const total = grants.length + pgs.length;
    const highNames = [...grants.map(([name, g]) => ({ name, g, holder: this.linked })), ...pgs.map((pg) => ({ name: pg.name, g: pg.grant as unknown, holder: pg.holder }))]
      .filter(({ g, holder }) => strings(own(g, 'scopes')).some((s) => scopeDeclaration(holder, asString(own(g, 'capability')) ?? '', s)?.sensitivity === 'high'))
      .map(({ name }) => name);
    const high = highNames.length;
    const byUse = [...grants.map(([name, g]) => ({ name, g, holder: this.linked, adjust: undefined as Obj | undefined })), ...pgs.map((pg) => ({ name: pg.name, g: pg.grant as unknown, holder: pg.holder, adjust: mergedAdjustment(pg) }))]
      .map(({ name, g, holder, adjust }) => {
        const match = capabilityContract(holder, asString(own(g, 'capability')) ?? '');
        const scopes = strings(own(g, 'scopes')).filter((sc) => adjust === undefined || !Array.isArray(adjust['scopes']) || strings(adjust['scopes']).includes(sc));
        return { name, by: byUseOf(match, scopes) };
      });
    // Only the core catalog's mark holds on every host; another catalog's holds only where the host trusts that catalog.
    const byUseNames = byUse.filter(({ by }) => by?.core === true).map(({ name }) => name);
    const byTrustNames = byUse.filter(({ by }) => by?.core === false).map(({ name }) => name);
    // A code module runs in the host's sandbox: its request is given without asking.
    const codeNames = [...grants.map(([name, g]) => ({ name, g })), ...pgs.map((pg) => ({ name: pg.name, g: pg.grant as unknown }))].filter(({ g }) => typeof own(g, 'code') === 'string').map(({ name }) => name);
    if (total === 0) out.push(line([t('Permissions: it asks for none.')], '/grants', 'permissions'));
    else {
      let text: Text = [t(`Permissions: it asks for ${count(total, 'permission')}`)];
      if (pgs.length > 0) text = cat(text, `, ${num(pgs.length)} of them for apps it includes`);
      if (high > 0) text = cat(text, `; ${num(high)} ${high === 1 ? 'covers' : 'cover'} information rated high sensitivity (`, joinList(highNames.map((h) => [nm(h)])), ')');
      if (byUseNames.length > 0) text = cat(text, `; ${num(byUseNames.length)} ${byUseNames.length === 1 ? 'is' : 'are'} given by use (`, joinList(byUseNames.map((h) => [nm(h)])), `): nobody is asked for ${byUseNames.length === 1 ? 'it' : 'them'} in advance, because nothing happens under ${byUseNames.length === 1 ? 'it' : 'them'} unless the person does it themselves each time`);
      if (byTrustNames.length > 0) {
        const one = byTrustNames.length === 1;
        text = cat(text, `; ${num(byTrustNames.length)} ${one ? 'is' : 'are'} marked given by use by ${one ? 'its catalog' : 'their catalogs'} (`, joinList(byTrustNames.map((h) => [nm(h)])), `): a host that trusts ${one ? 'that catalog does not ask for it' : 'the catalog marking one of them does not ask for that one'} in advance, and any other host asks`);
      }
      if (codeNames.length > 0) {
        const one = codeNames.length === 1;
        text = cat(text, `; ${num(codeNames.length)} ${one ? 'runs' : 'run'} the app’s own code (`, joinList(codeNames.map((h) => [nm(h)])), `): nobody is asked for ${one ? 'it' : 'them'}, because the code runs in the host’s sandbox, with no network and no access to anyone’s files`);
      }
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
    const origins = reachableOrigins(this.linked);
    if (origins.length === 0) out.push(line([t('It names no web origin to contact or load content from.')], '/capabilities', 'network'));
    else {
      const named = (o: ReachableOrigin): Text => (o.origin !== undefined ? [lit(o.origin)] : cat('one set when the app loads (through ', nm(o.capability), ')'));
      const sends = origins.filter((o) => o.sends);
      const reads = origins.filter((o) => !o.sends);
      const parts: Text[] = [];
      if (sends.length > 0) parts.push(cat('it can send data to ', joinList(sends.map(named))));
      if (reads.length > 0) parts.push(cat('it reads or loads content from ', joinList(reads.map(named)), ', and each of those requests carries its path, query and headers there'));
      out.push(line(cat('Web origins: ', joinList(parts, 'and'), '.'), '/capabilities', 'network'));
    }
    const partNames = keysOf(own(def, 'parts'));
    if (partNames.length > 0) out.push(line(cat('It includes ', count(partNames.length, 'other app'), ': ', joinList(partNames.map((p) => [nm(p)])), '.'), '/parts', 'parts'));
    // A definition that came with the file is named by the file alone: say so, so a familiar name is not read as something the host vouches for.
    const carried: Text[] = partNames.filter((p) => (own(this.linked.parts, p) as Linked | undefined)?.carried === true).map((p) => cat('the included app ', nm(p)));
    const design = own(own(def, 'uses'), 'design');
    if (this.linked.designCarried === true) carried.push(cat('its design system ', lit(asString(own(design, 'id')) ?? '')));
    if (carried.length > 0) out.push(line(cat('Carried in the file: ', joinList(carried), '. What ', carried.length === 1 ? 'it is' : 'they are', ' called is what the file says, not something the host vouches for.'), '/included', 'carried'));

    const missing = keysOf(own(own(def, 'uses'), 'catalogs')).filter((alias) => !Object.hasOwn(this.linked.catalogs, alias));
    const missingParts = partNames.filter((p) => !Object.hasOwn(this.linked.parts, p));
    if (missing.length > 0 || missingParts.length > 0) {
      out.push(line(cat('Some things it uses could not be found (', joinList([...missing, ...missingParts].map((m) => [nm(m)])), '), so parts of this explanation are incomplete.'), '/uses', 'incomplete'));
    }
    return out;
  }

  /** Included apps, by part name, that have rules, flow timers or sourced values of their own, at any depth. */
  private partsActingAlone(): string[] {
    const acts = (l: Linked, depth: number): boolean => {
      const d = l.definition as unknown;
      if (keysOf(own(d, 'rules')).length > 0) return true;
      if (entriesOf(own(d, 'state')).some(([, e]) => isObject(own(e, 'source')))) return true;
      if (entriesOf(own(d, 'flows')).some(([, f]) => entriesOf(own(f, 'states')).some(([, st]) => keysOf(own(st, 'after')).length > 0))) return true;
      return depth < 8 && keysOf(own(d, 'parts')).some((name) => {
        const child = own(l.parts, name) as Linked | undefined;
        return child !== undefined && acts(child, depth + 1);
      });
    };
    return keysOf(own(this.def, 'parts')).filter((name) => {
      const child = own(this.linked.parts, name) as Linked | undefined;
      return child !== undefined && acts(child, 1);
    });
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
        const operations = isObject(g) ? narrowedOperations(g, undefined) : undefined;
        for (const [opName, op] of entriesOf(own(match?.contract.interface, 'operations'))) {
          if (own(op, 'effect') === effect && scopes.includes(asString(own(op, 'scope')) ?? '') && (operations === undefined || operations.includes(opName))) {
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
    for (const { path, linked: child, mapping } of this.partTree()) {
      for (const [a, cap] of entriesOf(own(child.definition, 'capabilities'))) {
        if (own(mapping, a) !== undefined) continue;
        const ref = asString(own(cap, 'contract')) ?? '';
        const model = own(own(own(contract(child, ref)?.contract, 'distribution'), 'pricing'), 'model');
        if (model === 'paid' || model === 'metered') out.push(cat(lit(ref), ` (${model}, used by the included app `, nm(path[path.length - 1]!), ')'));
      }
    }
    return out;
  }

  /** Every included app, at any depth, with the part names leading to it and how its capabilities map onto its parent's. */
  private partTree(): { path: string[]; linked: Linked; mapping: unknown }[] {
    const out: { path: string[]; linked: Linked; mapping: unknown }[] = [];
    const visit = (current: Linked, path: string[], depth: number): void => {
      if (depth > 8) return;
      for (const [name, part] of entriesOf(own(current.definition, 'parts'))) {
        const child = own(current.parts, name) as Linked | undefined;
        if (child === undefined) continue;
        out.push({ path: [...path, name], linked: child, mapping: own(part, 'capabilities') });
        visit(child, [...path, name], depth + 1);
      }
    };
    visit(this.linked, [], 0);
    return out;
  }

  /**
   * The capabilities with the `background` trait on which the app, or an
   * included app, makes a request the including app has not declined.
   */
  private backgroundVia(): Text[] {
    const out: Text[] = capabilitiesWithTrait(this.linked, 'background').filter((alias) => grantsOn(this.linked, alias).length > 0).map((a) => [nm(a)]);
    const seen = new Set<string>();
    for (const pg of partGrants(this.linked)) {
      if (pg.adjustments.some((x) => x.adjustment === false)) continue;
      const alias = asString(own(pg.grant, 'capability'));
      if (alias === undefined || !traitsOf(pg.holder, alias).includes('background')) continue;
      const adjust = mergedAdjustment(pg);
      const scopes = strings(own(pg.grant, 'scopes')).filter((sc) => adjust === undefined || !Array.isArray(adjust['scopes']) || strings(adjust['scopes']).includes(sc));
      if (scopes.length === 0) continue;
      const key = `${pg.path.join('.')}.${alias}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cat(nm(alias), ' of the included app ', nm(pg.path[pg.path.length - 1]!)));
    }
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
      const derive = own(entry, 'derive');
      const phrase = this.expr(derive, { condition: false });
      // The formula of a sensitive entry may spell out its value, so the values written in it that it could produce are not shown.
      const hidden = this.sensitive.has(name) && (typeof derive !== 'string' || hasLiteral(`=${derive}`)) ? this.expr(derive, { condition: false, withholdLiterals: true }) : undefined;
      if (hidden !== undefined && plain(hidden) !== plain(phrase)) {
        const note = ' The values written in its formula are not shown because the entry is sensitive.';
        if (plain(hidden).length <= LONG_PHRASE) lines.push(line(cat('Calculated: ', hidden, '.', note), `${p}/derive`, 'kind'));
        else lines.push(line(cat('Calculated from ', this.inputsOf(derive), '.', note), `${p}/derive`, 'kind'));
      }
      else if (plain(phrase).length <= LONG_PHRASE) lines.push(line(cat('Calculated: ', phrase, '.'), `${p}/derive`, 'kind'));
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
      const when = own(source, 'when');
      if (typeof when === 'string') lines.push(line(cat('It is fetched only while ', this.expr(when, { condition: true }), '; otherwise it keeps its last value.'), `${p}/source/when`, 'when'));
      const pages = own(source, 'pages');
      if (typeof pages === 'number' && pages > 1) lines.push(line([t(`Each time, it reads up to ${num(pages)} pages of results, one after another, and joins them.`)], `${p}/source/pages`, 'pages'));
      const refresh = own(source, 'refresh');
      lines.push(line(this.refreshWords(refresh, typeof when === 'string'), `${p}/source/refresh`, 'refresh'));
      if (typeof own(refresh, 'every') === 'string') lines.push(line([t(this.backgroundWords('The timed fetch'))], `${p}/source/refresh/every`, 'background'));
      lines.push(line([t('Each person who uses the app has their own copy, fetched on their behalf. The app cannot change it; it shows what the service returned last.')], `${p}/source`, 'kind'));
    } else {
      const initial = own(entry, 'initial');
      if (initial === undefined) lines.push(line([t('Stored. It starts empty.')], p, 'kind'));
      else if (this.sensitive.has(name)) {
        // An explanation is shown and passed around, so it never carries a value of a sensitive entry.
        lines.push(line([t('Stored. It starts with a value that is not shown because the entry is sensitive.')], `${p}/initial`, 'kind'));
      } else if (this.wh.state(name) && hasLiteral(initial)) {
        lines.push(line([t(`Stored. It starts with ${WITHHELD_WRITTEN}.`)], `${p}/initial`, 'kind'));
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
    const reads = this.sens.readsSensitive.get(name);
    const readsWords = (list: readonly string[]): Text => joinList(list.slice(0, 8).map((r) => {
      const dot = r.indexOf('.');
      return dot > 0 ? cat(nm(r.slice(dot + 1)), ' of the included app ', nm(r.slice(0, dot))) : [nm(r)];
    }));
    if (own(entry, 'sensitive') === true) {
      lines.push(line([t('Marked sensitive: it is hidden in audit records, and agents cannot read it unless it is listed for them by name.')], `${p}/sensitive`, 'sensitive'));
    } else if (reads !== undefined && own(entry, 'sensitive') === false) {
      lines.push(line(cat('It is calculated from sensitive values (', readsWords(reads), '), but its author marks the result as safe to show: it is not hidden in audit records, and agents may be able to read it.'), `${p}/sensitive`, 'sensitive'));
    } else if (reads !== undefined) {
      lines.push(line(cat('Sensitive, because it is calculated from sensitive values (', readsWords(reads), '): it is hidden in audit records, and agents cannot read it unless it is listed for them by name.'), `${p}/derive`, 'sensitive'));
    }
    if (own(entry, 'internal') === true) lines.push(line([t('Internal: agents can never read it, and apps that include this one cannot see it.')], `${p}/internal`, 'internal'));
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

  /** When a sourced entry is read again. `on` is `open` and `change` whenever it is absent, also beside `every`. */
  private refreshWords(refresh: unknown, conditional = false): Text {
    const parts: Text[] = [];
    const every = asString(own(refresh, 'every'));
    const on = isObject(refresh) && Array.isArray(refresh['on']) ? strings(refresh['on']) : ['open', 'change'];
    if (every !== undefined) parts.push([t(everyWords(every) ?? 'at a set interval')]);
    for (const o of on) {
      if (o === 'open') parts.push([t('when someone opens the app')]);
      else if (o === 'change') parts.push([t(conditional ? 'when a value it is fetched with, or its condition, changes' : 'when a value it is fetched with changes')]);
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
      lines.push(line([t('It needs:')], `${p}/input`, 'input', fields.map(([f, field]) => this.fieldLine(f, field, ptr('actions', name, 'input', f), this.wh.input(name, f)))));
    }
    const output = own(action, 'output');
    if (output !== undefined) lines.push(line(cat('It gives back ', typeWords(output), '.'), `${p}/output`, 'output'));
    const internal = own(action, 'internal') === true;
    const allow = own(action, 'allow');
    const actionCtx: ExpressionContext = { input: 'action', inputFields: input as never };
    const require = asArray(own(action, 'require'));
    const guarded = this.guards(name);
    if (internal) lines.push(line([t('Only the app’s own steps can run it. People and agents cannot start it directly, and it is never offered to agents, voice or apps that include this one.')], `${p}/internal`, 'who'));
    if (allow !== undefined) lines.push(line(cat(internal ? 'It runs only when ' : 'It may be done only when ', this.expr(allow, { ...actionCtx, condition: true }), '. Otherwise it is refused.'), `${p}/allow`, 'guard'));
    else if (!internal && require.length === 0 && guarded.lines.length === 0 && guarded.complete) lines.push(line([t('There is no extra check: anyone with access to the app can do it.')], p, 'guard'));
    else if (!internal) lines.push(line([t('Anyone with access to the app may start it, but it is subject to the checks below.')], p, 'guard'));
    if (require.length > 0) {
      lines.push(line([t('Before it does anything, it requires, in this order:')], `${p}/require`, 'require', require.map((r, i) => this.requirementLine(r, `${p}/require/${i}`, actionCtx))));
    }
    lines.push(...guarded.lines);
    if (!internal) {
      lines.push(this.confirmLine(own(action, 'confirm'), `${p}/confirm`, p, actionCtx));
      const ways: string[] = [];
      if (this.hasAgent) ways.push(this.tools.includes(name) ? 'Agents can call it as a tool.' : 'Agents cannot call it.');
      const intents = entriesOf(own(own(own(this.def, 'surfaces'), 'voice'), 'intents')).filter(([, i]) => own(i, 'action') === name);
      if (intents.length > 0) ways.push('It can be started by voice.');
      if (strings(own(own(this.def, 'exports'), 'actions')).includes(name)) ways.push('Apps that include this one can run it.');
      for (const w of ways) lines.push(line([t(w)], p, 'exposure'));
    }
    const done = own(own(action, 'done'), 'message');
    if (done !== undefined) lines.push(this.doneLine(done, `${p}/done/message`, actionCtx));
    if (this.withSteps) {
      const steps = describeSteps(own(action, 'steps'), `${p}/steps`, this.stepCtx({ input: 'action', inputFields: input as never, origin: { kind: 'action', name } }));
      lines.push(line([t(steps.length === 0 ? 'It does nothing.' : 'What it does:')], `${p}/steps`, 'steps', steps));
    }
    return { pointer: p, kind: 'action', name, title: [nm(name)], ...this.optDesc(own(action, 'description'), `${p}/description`), lines };
  }

  /** One `require` entry: its condition in words and its message, verbatim, as written for people. */
  private requirementLine(entry: unknown, pointer: string, ctx: ExpressionContext): Line {
    const that = this.expr(own(entry, 'that'), { ...ctx, condition: true });
    const message = own(entry, 'message');
    const words = this.messageWords(message, `${pointer}/message`, ctx);
    return line(cat(that, '. Otherwise it is refused with the message ', words.text, '.'), pointer, 'requirement');
  }

  /** A message an author wrote for people (a `require`, `confirm` or `done` message): verbatim when it is fixed text, otherwise in words. */
  private messageWords(message: unknown, pointer: string, ctx: ExpressionContext): { text: Text; fixed: boolean } {
    if (typeof message === 'string' && !(message.startsWith('=') && !message.startsWith('=='))) {
      return { text: [author(message.startsWith('==') ? message.slice(1) : message, pointer)], fixed: true };
    }
    if (message === undefined) return { text: [t('nothing')], fixed: false };
    const text = describeValue(message, { linked: this.linked, ...ctx }, pointer).text;
    // A template reads "the text “...”"; after "the message" the quotation marks are enough.
    const first = text[0];
    if (first !== undefined && first.type === 'text' && first.text.startsWith('the text “')) return { text: [t(first.text.slice('the text '.length)), ...text.slice(1)], fixed: false };
    return { text, fixed: false };
  }

  /** What the action says once it has been done, to whoever started it, in the app's own words. */
  private doneLine(message: unknown, pointer: string, ctx: ExpressionContext): Line {
    return line(cat('Once it has been done, it tells whoever started it, a person or an agent, in the app’s own words: ', this.messageWords(message, pointer, ctx).text, '.'), pointer, 'done');
  }

  private confirmLine(confirm: unknown, pointer: string, actionPointer: string, ctx: ExpressionContext): Line {
    if (confirm !== true && !isObject(confirm)) return line([t('It does not ask for confirmation.')], actionPointer, 'confirm');
    const head = 'It asks a person to confirm before it runs: always when an agent starts it, and normally when a person does. The person is shown the action, its input and who is asking';
    if (!isObject(confirm) || confirm['message'] === undefined) return line([t(`${head}.`)], pointer, 'confirm');
    return line(cat(head, ', with the app’s own words: ', this.messageWords(confirm['message'], `${pointer}/message`, ctx).text, '.'), pointer, 'confirm');
  }

  /**
   * What else decides whether an action can do what it sets out to do: the
   * flow moves its steps (or the steps of actions it runs) ask for, each
   * subject to that transition's `if` and `allow`, and the actions it runs
   * that have checks of their own. Each action is read once.
   */
  private guards(action: string): Guarded {
    const known = this.guardsMemo.get(action);
    if (known !== undefined) return known;
    type Holder = { linked: Linked; part: string[] };
    const sends: { holder: Holder; flow: string; event: string; pointer: string }[] = [];
    const runs: { name: string; pointer: string; part: string[] }[] = [];
    const root: Holder = { linked: this.linked, part: [] };
    const seen = new Set<string>([`.${action}`]);
    // Each queued action carries the pointer, in this definition, of the step that reached it.
    const queue: { holder: Holder; name: string; pointer: string | undefined }[] = [{ holder: root, name: action, pointer: undefined }];
    let budget = 2000;
    let complete = true;
    while (queue.length > 0) {
      if (budget <= 0) {
        complete = false;
        break;
      }
      const current = queue.shift()!;
      const visit = (steps: unknown, pointer: string, depth: number): void => {
        if (!Array.isArray(steps)) return;
        if (depth > 40) {
          complete = false;
          return;
        }
        steps.forEach((step, i) => {
          if (!isObject(step)) return;
          if (--budget <= 0) {
            complete = false;
            return;
          }
          const sp = current.pointer ?? `${pointer}/${i}`;
          const kind = stepKind(step);
          if (kind === 'send') {
            const flow = asString(step['to']) ?? '';
            const event = asString(step['send']) ?? '';
            if (!sends.some((x) => x.holder.linked === current.holder.linked && x.flow === flow && x.event === event)) sends.push({ holder: current.holder, flow, event, pointer: sp });
          } else if (kind === 'run') {
            const target = asString(step['run']) ?? '';
            const defs = own(current.holder.linked.definition, 'actions');
            if (target.includes('.')) {
              const found = partExport(current.holder.linked, target, 'actions');
              if (found === undefined) complete = false;
              else {
                const part = [...current.holder.part, found.part];
                const a = own(own(found.linked.definition, 'actions'), found.name);
                if ((own(a, 'allow') !== undefined || asArray(own(a, 'require')).length > 0) && !runs.some((r) => r.name === found.name && r.part.join('.') === part.join('.'))) runs.push({ name: found.name, part, pointer: sp });
                const key = `${part.join('.')}.${found.name}`;
                if (!seen.has(key) && part.length <= 8) {
                  seen.add(key);
                  queue.push({ holder: { linked: found.linked, part }, name: found.name, pointer: sp });
                }
              }
            } else {
              const a = own(defs, target);
              const key = `${current.holder.part.join('.')}.${target}`;
              if ((own(a, 'allow') !== undefined || asArray(own(a, 'require')).length > 0) && !runs.some((r) => r.name === target && r.part.join('.') === current.holder.part.join('.'))) runs.push({ name: target, part: current.holder.part, pointer: sp });
              if (!seen.has(key) && isObject(a)) {
                seen.add(key);
                queue.push({ holder: current.holder, name: target, pointer: current.pointer });
              }
            }
          }
          for (const key of ['then', 'else', 'do', 'onError']) visit(step[key], `${sp}/${key}`, depth + 1);
        });
      };
      visit(own(own(own(current.holder.linked.definition, 'actions'), current.name), 'steps'), ptr('actions', current.name, 'steps'), 0);
    }
    const lines: Line[] = [];
    for (const send of sends.slice(0, MAX_GUARD_LINES)) lines.push(this.sendGuardLine(send.holder.linked, send.holder.part, send.flow, send.event, send.pointer));
    if (sends.length > MAX_GUARD_LINES) lines.push(line([t(`It moves processes on in ${num(sends.length - MAX_GUARD_LINES)} more ways, each subject to the checks of its process.`)], ptr('actions', action, 'steps'), 'flowGuard'));
    for (const run of runs.slice(0, MAX_GUARD_LINES)) {
      const which = run.part.length > 0 ? cat(nm(run.name), ' of the included app ', nm(run.part[run.part.length - 1]!)) : [nm(run.name)];
      lines.push(line(cat('It runs the action ', which, ', which has checks of its own: if they do not pass, that step fails.'), run.pointer, 'runGuard'));
    }
    if (runs.length > MAX_GUARD_LINES) lines.push(line([t(`It runs ${num(runs.length - MAX_GUARD_LINES)} more actions with checks of their own.`)], ptr('actions', action, 'steps'), 'runGuard'));
    if (!complete) lines.push(line([t('Its steps are too long or too deeply nested, or run an included app that could not be found, so further checks may apply that could not all be listed here.')], ptr('actions', action, 'steps'), 'runGuard'));
    const out = { lines, complete };
    this.guardsMemo.set(action, out);
    return out;
  }

  /** The checks on the moves a flow event can cause, from every stage that handles it. */
  private sendGuardLine(holder: Linked, part: string[], flowName: string, event: string, pointer: string): Line {
    const flow = own(own(holder.definition, 'flows'), flowName);
    const over = own(flow, 'over');
    const noun = isObject(over) ? itemNoun(over['collection']) : undefined;
    const ctx: ExpressionContext = { linked: holder, event: 'payload', ...(noun !== undefined ? { item: { noun } } : {}) };
    const children: Line[] = [];
    let total = 0;
    const inPart = part.length === 0 ? undefined : part;
    for (const [stage, st] of entriesOf(own(flow, 'states'))) {
      const trs = own(own(st, 'on'), event);
      if (trs === undefined) continue;
      const list = Array.isArray(trs) ? trs : [trs];
      list.forEach((tr, i) => {
        total++;
        if (children.length >= MAX_GUARD_LINES) return;
        const tp = inPart !== undefined ? pointer : Array.isArray(trs) ? ptr('flows', flowName, 'states', stage, 'on', event, i) : ptr('flows', flowName, 'states', stage, 'on', event);
        const cond = own(tr, 'if');
        const allow = own(tr, 'allow');
        children.push(line(cat(
          'from the stage ', nm(stage), ', ',
          typeof cond === 'string' ? cat('if ', this.expr(cond, { ...ctx, condition: true }), ', ') : list.length > 1 && i > 0 ? 'otherwise, ' : '',
          'it moves to ', nm(asString(own(tr, 'to')) ?? ''),
          typeof allow === 'string' ? cat(', and only when ', this.expr(allow, { ...ctx, condition: true }), '; otherwise it is refused') : ', with no check on who makes the move',
          '.',
        ), tp, 'move'));
      });
    }
    const process: Text = inPart !== undefined ? cat(' process of the included app ', nm(inPart[inPart.length - 1]!)) : [t(' process')];
    if (total > children.length) children.push(line([t(`and ${count(total - children.length, 'more move')}.`)], inPart !== undefined ? pointer : ptr('flows', flowName), 'move'));
    if (total === 0) return line(cat('It sends ', nm(event), ' to the ', nm(flowName), process, ', but no stage of that process handles it, so that step always fails.'), pointer, 'flowGuard');
    return line(cat('It sends ', nm(event), ' to the ', nm(flowName), process, ', so it can succeed only where that process allows the move:'), pointer, 'flowGuard', children);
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
    if (keysOf(own(this.def, 'rules')).length === 0) {
      const sourced = entriesOf(own(this.def, 'state')).some(([, e]) => isObject(own(e, 'source')));
      const timers = entriesOf(own(this.def, 'flows')).some(([, f]) => entriesOf(own(f, 'states')).some(([, st]) => keysOf(own(st, 'after')).length > 0));
      if (!sourced && !timers) return [line([t('It has no rules: it does nothing by itself.')])];
      const what = [...(sourced ? ['fetches values from outside services'] : []), ...(timers ? ['moves processes on after a set time'] : [])].join(' and ');
      return [line([t(`It has no rules, but it still ${what} by itself, as described with each.`)])];
    }
    const intro = [line([t('Rules act without anyone asking. A rule runs as the app itself, on behalf of the person whose change, session or service event set it off; one person’s change never makes it act for another person.')])];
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
    const steps = this.withSteps ? describeSteps(own(rule, 'do'), `${p}/do`, this.stepCtx({ ...ctx, origin: { kind: 'rule', name } })) : [];
    lines.push(line(sentence, `${p}/when`, 'trigger', steps));
    if (isObject(when) && when['initial'] === true) lines.push(line([t('It also runs when someone opens the app while that is already true, for that person.')], `${p}/when/initial`, 'trigger'));
    if (isObject(when) && Object.hasOwn(when, 'becomes') && cond !== undefined) {
      lines.push(line([t('The extra condition is checked only at the moment the change happens: if it does not hold then, the rule does not run, and it does not run later when the condition comes to hold.')], `${p}/if`, 'condition'));
    }
    if (isObject(when) && Object.hasOwn(when, 'event')) {
      const event = asString(when['event']) ?? '';
      const ce = capabilityEvent(this.linked, event);
      if (ce !== undefined && typeof ce.event.description === 'string') {
        lines.push(line(cat('The contract of ', nm(ce.capability), ' describes this event as: ', author(ce.event.description, `${p}/when/event`), '.'), `${p}/when/event`, 'trigger'));
      }
    }
    if (isObject(when) && Object.hasOwn(when, 'every')) {
      const foreground = when['foreground'] === true;
      lines.push(line([t(foreground ? 'This rule runs only while someone has the app open, as its author intends, once per interval for each person who has it open; it never runs unattended, whatever permission the app holds.' : `${this.backgroundWords('This rule')} It runs once per interval for each person who has the app open.`)], foreground ? `${p}/when/foreground` : `${p}/when/every`, 'background'));
    }
    return { pointer: p, kind: 'rule', name, title: [nm(name)], ...this.optDesc(own(rule, 'description'), `${p}/description`), lines };
  }

  private backgroundWords(subject: string): string {
    return this.background.length > 0
      ? `${subject} can also run while nobody has the app open, because the app asks for permission to run in the background.`
      : `${subject} runs only while someone has the app open.`;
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
    const ctx: StepContext = this.stepCtx({ event: 'payload', origin: { kind: 'flow', flow: name }, ...(noun !== undefined ? { item: { noun } } : {}), ...(itemEntry !== undefined ? { itemEntry } : {}) });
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
          const options = transitions.map((tr, i) => this.transitionLine(tr, `${tp}/${i}`, { ...ctx, origin: { kind: 'flow', flow: name, event } }, true, i === transitions.length - 1));
          children.push(line(cat('On ', nm(event), ', the first of these that applies:'), tp, 'move', options));
        } else children.push(this.transitionLine(transitions, tp, { ...ctx, origin: { kind: 'flow', flow: name, event } }, false, false, cat('On ', nm(event), ': ')));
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
    const leftOut = entriesOf(own(match?.contract.interface, 'config')).filter(([field, f]) => isRequiredField(f) && own(config, field) === undefined).map(([field]) => field);
    if (leftOut.length > 0) {
      const who = traits.includes('personal') ? 'each person supplies it when they answer its permissions, or the host’s policy does' : 'the app’s owner or the host’s policy supplies it when the service is connected';
      lines.push(line(cat('Its ', joinList(leftOut.map((f) => [nm(f)])), leftOut.length === 1 ? ' setting is' : ' settings are', ` left to the host: ${who}, and it is part of what the approver answers.`), `${p}/config`, 'config'));
    }
    if (traits.includes('personal')) lines.push(line([t('It acts for one person at a time (their device, accounts or files): each person answers its permissions for themselves, and it acts only on their behalf.')], `${p}/contract`, 'trait'));
    if (traits.includes('background')) lines.push(line([t('A permission on it lets the app run while nobody has it open.')], `${p}/contract`, 'trait'));
    if (traits.includes('egress')) lines.push(line([t('It reaches the web origin it is set up with. A permission on it that covers reading also lets the app show content, such as images, from there.')], `${p}/contract`, 'trait'));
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
    let byUse: ByUse | undefined;
    let personal = false;
    if (Object.hasOwn(grant, 'code')) {
      lines.push(line(cat('It asks to run the code module ', nm(asString(grant['code']) ?? ''), '.'), `${p}/code`, 'target'));
    } else {
      const alias = asString(grant['capability']) ?? '';
      const match = capabilityContract(holder, alias);
      const requested = strings(grant['scopes']);
      const scopes = adjust !== undefined && Array.isArray(adjust['scopes']) ? requested.filter((s) => strings(adjust['scopes']).includes(s)) : requested;
      const operations = narrowedOperations(grant, adjust);
      byUse = byUseOf(match, scopes);
      personal = traitsOf(holder, alias).includes('personal');
      const children = scopes.map((s) => {
        const decl = scopeDeclaration(holder, alias, s);
        if (decl === undefined) return line(cat(lit(s), ': its contract does not describe this.'), `${p}/scopes`, 'scope');
        return line(cat(lit(s), ': ', author(asString(decl.description) ?? '', `${p}/scopes`), `. Sensitivity: ${asString(decl.sensitivity) ?? 'not stated'}.`), `${p}/scopes`, 'scope');
      });
      lines.push(line(cat('It asks to use ', nm(alias), ' for:'), `${p}/scopes`, 'target', children));
      if (operations !== undefined) lines.push(line(cat('It covers only ', operations.length === 1 ? 'this operation or event' : 'these operations and events', ': ', joinList(operations.map((o) => [t(isNameShaped(o) ? words(o) : o)])), '.'), adjust !== undefined && Array.isArray(adjust['operations']) ? p : `${p}/operations`, 'operations'));
      const ops = entriesOf(own(match?.contract.interface, 'operations')).filter(([o, op]) => scopes.includes(asString(own(op, 'scope')) ?? '') && (operations === undefined || operations.includes(o)));
      if (ops.length > 0) {
        lines.push(line([t('This lets it:')], `${p}/scopes`, 'covers', ops.map(([o, op]) => {
          const effect = asString(own(op, 'effect')) ?? '';
          const description = asString(own(op, 'description'));
          return line(cat(words(o), Object.hasOwn(EFFECT_WORDS, effect) ? ` (${EFFECT_WORDS[effect]})` : '', description !== undefined ? cat(': ', author(description, `${p}/capability`)) : [], '.'), `${p}/scopes`, 'operation');
        })));
      }
      const events = entriesOf(own(match?.contract.interface, 'events')).filter(([e, ev]) => scopes.includes(asString(own(ev, 'scope')) ?? '') && (operations === undefined || operations.includes(e)));
      if (events.length > 0) lines.push(line(cat('It also lets the app be told when: ', joinList(events.map(([e]) => [t(words(e))])), '.'), `${p}/scopes`, 'covers'));
      const where = grant['where'];
      if (typeof where === 'string') lines.push(line(cat('Only when ', this.expr(where, { input: 'grant', condition: true }), '.'), `${p}/where`, 'condition'));
      if (traitsOf(holder, alias).includes('background')) lines.push(line([t('Holding it lets the app run while nobody has it open.')], `${p}/capability`, 'background'));
      const pricing = own(own(match?.contract, 'distribution'), 'pricing');
      const model = asString(own(pricing, 'model'));
      if (model === 'paid' || model === 'metered') {
        const terms = asString(own(pricing, 'terms'));
        lines.push(line(cat(`Using it may cost money: its contract is marked ${model}`, terms !== undefined ? cat(', with terms at ', lit(terms)) : [], '.'), `${p}/capability`, 'cost'));
      }
      if (traitsOf(holder, alias).includes('egress')) {
        const egress = permitsEgress(holder, operations === undefined ? grant : { ...grant, operations });
        lines.push(line([t(egress ? 'Holding it lets the app load content from the web origin this service is set up with.' : 'It names no reading operation, so it does not let the app load content from the web.')], `${p}/capability`, 'egress'));
      }
    }
    const rate = rateWords(grant['rate']);
    lines.push(line([t(rate !== undefined ? `Limited to ${rate}${personal ? ' for each person' : ''}.` : 'No limit on how often is asked for.')], `${p}/rate`, 'limit'));
    const duration = asString(grant['duration']);
    const dw = duration !== undefined ? durationWords(duration) : undefined;
    lines.push(line([t(duration === undefined ? 'No time limit is asked for.' : dw !== undefined ? `It asks to keep this permission for at most ${dw}.` : 'It asks for a time limit that is not well formed.')], `${p}/duration`, 'duration'));
    const code = Object.hasOwn(grant, 'code');
    lines.push(code ? this.codeAnswered(`${p}/code`) : this.answeredBy(byUse, personal, `${p}/capability`));
    const required = grant['required'] !== false;
    // Nobody is asked for code or for a request given by use: it can only be withdrawn.
    const unasked = code || byUse?.core === true;
    let requiredWords: string;
    if (!required) requiredWords = unasked ? 'Optional: the app works without it; what it covers does not work while it is withdrawn.' : byUse !== undefined ? 'Optional: the app works without it, and what it covers does not work while it is not given.' : 'Optional: the app works without it, and what it covers does not work while it is not given. The host may ask for it later, at the latest when the person’s own work first needs it.';
    else if (unasked) requiredWords = personal ? 'Required: if a person withdraws it, the app does not load for them.' : 'Required: if it is withdrawn, the app does not load.';
    else if (byUse !== undefined) requiredWords = personal ? 'Required: if a person declines or withdraws it, the app does not load for them.' : 'Required: if it is declined or withdrawn, the app does not load.';
    else requiredWords = personal ? 'Required: each person is asked before the app opens for them, and if they decline it, the app does not load for them.' : 'Required: it is asked before the app opens, and if it is declined, the app does not load.';
    lines.push(line([t(requiredWords)], `${p}/required`, 'required'));
    return lines;
  }

  /**
   * Who answers a request (see "Personal and instance grants" in core.md), or
   * that nobody is asked because it is given by use. Only the core catalog's
   * mark holds on every host, so for a scope another catalog marks, the
   * explanation says what a host that trusts that catalog does and what any
   * other host does.
   */
  private answeredBy(byUse: ByUse | undefined, personal: boolean, pointer: string): Line {
    const because = 'because nothing happens under it unless the person does it themselves, each time, in the host’s own screens: they choose, capture, save or send it there, or have already handed the app what is acted on.';
    if (byUse?.core === true) {
      return line([t(`Nobody is asked for it in advance, ${because} It ${personal ? 'covers only what is done for that person, and ' : ''}can be withdrawn like any other permission.`)], pointer, 'answeredBy');
    }
    const asked = personal ? 'each person answers it for themselves, and it covers only what is done on their behalf.' : 'the app’s owner answers it once for everyone who uses this copy of the app; other people who use it are shown it but not asked.';
    if (byUse !== undefined) {
      return line(cat('A host that trusts the catalog ', lit(byUse.catalog), ` to mark it as given by use does not ask for it in advance, ${because} Any other host asks for it: ${asked}`), pointer, 'answeredBy');
    }
    return line([t(asked.charAt(0).toUpperCase() + asked.slice(1))], pointer, 'answeredBy');
  }

  /** That nobody is asked for a request to run code, and why (see "When a request is asked" in core.md). */
  private codeAnswered(pointer: string): Line {
    return line([t('Nobody is asked for it, because the code runs in the host’s sandbox: it has no network, no storage, no clock and no access to anyone’s files, so an answer would protect nothing. A host may ask for it all the same. It can be withdrawn like any other permission.')], pointer, 'answeredBy');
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
      const adjust = mergedAdjustment(pg);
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
    if (Array.isArray(own(visual, 'navigation'))) out.push(this.safe('navigation', 'navigation', '/surfaces/visual/navigation', () => this.navigationEntry(own(visual, 'navigation') as unknown[])));
    for (const [view, v] of entriesOf(own(visual, 'views'))) out.push(this.safe('view', view, ptr('surfaces', 'visual', 'views', view), () => this.viewEntry(view, v, view === start)));
    if (this.hasAgent) out.push(this.safe('agent', 'agent', '/surfaces/agent', () => this.agentEntry()));
    const voice = own(surfaces, 'voice');
    if (isObject(voice)) out.push(this.safe('voice', 'voice', '/surfaces/voice', () => this.voiceEntry(voice)));
    return out;
  }

  /** The app's main sections, in order (see "Main navigation" in core.md): sections, repeated sections and groups. */
  private navigationEntry(entries: unknown[]): Entry {
    const p = '/surfaces/visual/navigation';
    const children = entries.slice(0, 40).map((entry, i) => {
      const sp = `${p}/${i}`;
      if (!isObject(entry) || !Object.hasOwn(entry, 'group')) return this.sectionLine(entry, sp);
      const when = own(entry, 'when');
      const heading = describeValue(own(entry, 'group'), { linked: this.linked }, `${sp}/group`).text;
      const sections = asArray(own(entry, 'sections')).slice(0, 40).map((section, j) => this.sectionLine(section, `${sp}/sections/${j}`));
      return line(cat(
        'a group headed ', heading,
        typeof when === 'string' ? cat(', offered only while ', this.expr(when, { condition: true }), ' (with its heading also while none of its sections is)') : [],
        ', with its sections:',
      ), sp, 'group', sections);
    });
    const repeated = declaredSections(entries).some((s) => isObject(own(s.section, 'each')));
    const lines: Line[] = [
      line([t('Its main sections, in this order:')], p, 'sections', children),
      line([t(`Choosing a section opens its screen afresh.${repeated ? ' Sections repeated for each entry of a list follow the list as it changes.' : ''} Whether a section is offered decides only what is shown, never what is allowed: a section that is not offered restricts nothing, its screen can still be opened from other screens, and what a person may do is decided by each action’s own checks.`)], p, 'note'),
    ];
    return { pointer: p, kind: 'navigation', name: 'navigation', title: [t('Main sections')], lines };
  }

  /** The input a section opens its view with: each field and its value, or the value in words when it is computed. */
  private inputWords(value: unknown, ctx: ExpressionContext, pointer: string): Text {
    if (!isObject(value)) return describeValue(value, ctx, pointer).text;
    const fields = entriesOf(value);
    if (fields.length === 0) return [t('no input')];
    return joinList(fields.slice(0, 12).map(([k, v]) => cat(nm(k), ' set to ', describeValue(v, ctx, `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`).text)));
  }

  /** One main section or repeated section in words: the screen it opens, with what, when, and under which label. */
  private sectionLine(section: unknown, sp: string): Line {
    const view = asString(own(section, 'view')) ?? '';
    const each = own(section, 'each');
    const as = asString(own(each, 'as'));
    const indexAs = asString(own(each, 'indexAs'));
    const repeated = isObject(each);
    const ctx: ExpressionContext = repeated
      ? { linked: this.linked, locals: [...(as !== undefined ? [as] : []), ...(indexAs !== undefined ? [indexAs] : [])], ...(as === undefined ? { item: { noun: 'current entry' } } : {}) }
      : { linked: this.linked };
    const label = own(section, 'label');
    const when = own(section, 'when');
    const icon = asString(own(section, 'icon'));
    const opened = own(section, 'with');
    const counted = own(section, 'count');
    const head: Text = repeated
      ? cat(
        'one for each entry of ', this.expr(own(each, 'in')),
        as !== undefined ? cat(', called ', nm(as)) : [],
        indexAs !== undefined ? cat(', with its position (counting from 0) called ', nm(indexAs)) : [],
        ': the screen ', nm(view),
      )
      : cat('the screen ', nm(view));
    // The label comes last, so a label that is itself a condition cannot run into the words after it.
    return line(cat(
      head,
      icon !== undefined ? cat(', with the icon ', lit(icon)) : [],
      opened !== undefined ? cat(', opened with ', this.inputWords(opened, ctx, `${sp}/with`)) : [],
      counted !== undefined ? cat(', showing as its count ', describeValue(counted, ctx, `${sp}/count`).text) : [],
      typeof when === 'string' ? cat(', offered only while ', this.expr(when, { ...ctx, condition: true })) : [],
      ', labelled ', label === undefined ? [nm(view)] : describeValue(label, ctx, `${sp}/label`).text,
      '.',
    ), sp, 'section');
  }

  private viewEntry(name: string, view: unknown, isStart: boolean): Entry {
    const p = ptr('surfaces', 'visual', 'views', name);
    const lines: Line[] = [];
    const viewState = entriesOf(own(view, 'state'));
    const ctx: ExpressionContext = { linked: this.linked, viewState: viewState.map(([n]) => n) };
    if (isStart) lines.push(line([t('This is the first screen.')], '/surfaces/visual/start', 'start'));
    const title = own(view, 'title');
    if (title !== undefined) lines.push(line(cat('Its title is ', describeValue(title, ctx, `${p}/title`).text, '.'), `${p}/title`, 'title'));
    const inputs = entriesOf(own(view, 'input'));
    if (inputs.length > 0) lines.push(line([t('It is opened with:')], `${p}/input`, 'input', inputs.map(([f, field]) => this.fieldLine(f, field, ptr('surfaces', 'visual', 'views', name, 'input', f), this.wh.viewInput(name, f)))));
    if (viewState.length > 0) {
      lines.push(line([t('It keeps these values for one visit of the screen; they are gone when the screen is closed, actions never see them, and agents cannot read them:')], `${p}/state`, 'viewState', viewState.map(([f, entry]) => {
        const sp = ptr('surfaces', 'visual', 'views', name, 'state', f);
        const initial = own(entry, 'initial');
        const start = initial === undefined ? [t('it starts empty')] : this.wh.viewState(name, f) && hasLiteral(initial) ? [t(`it starts as ${WITHHELD_WRITTEN}`)] : cat('it starts as ', describeValue(initial, ctx, `${sp}/initial`).text);
        const description = asString(own(entry, 'description'));
        return line(cat(nm(f), ': ', typeWords(own(entry, 'type')), ' (', start, ')', description !== undefined ? cat('. Described as: ', author(description, `${sp}/description`)) : [], '.'), sp, 'field');
      })));
    }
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
    const writes = unique([...facts.binds, ...facts.sets].filter((s) => targetEntry(s.path) !== undefined), (s) => targetEntry(s.path)!);
    if (writes.length > 0) lines.push(line(cat('It changes these values directly as you use it: ', joinList(writes.map((s) => pathWords(`state.${targetEntry(s.path)!}`, ctx))), '.'), writes[0]!.pointer, 'writes'));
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
      const asset = parseAssetRef(r.value);
      if (asset !== undefined) {
        lines.push(line(cat('It shows ', nm(asset), ', a picture the app carries (for ', controlWords(r.control), '). Showing it reaches nothing outside the app.'), r.pointer, 'asset'));
        continue;
      }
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
        const found = partExport(this.linked, name, 'actions');
        const action = found !== undefined ? own(own(found.linked.definition, 'actions'), found.name) : own(own(this.def, 'actions'), name);
        const override = asString(own(describe, name));
        const label: Text = found !== undefined ? cat(nm(found.name), ' of the included app ', nm(found.part)) : [nm(name)];
        const parts: Text = cat(label, ' (the tool ', lit(name), ')');
        const c = own(action, 'confirm');
        const confirm = c === true || isObject(c) ? ', which needs a person to confirm each call' : '';
        return line(cat(parts, confirm, override !== undefined ? cat('. Described for agents as: ', author(override, ptr('surfaces', 'agent', 'tools', 'describe', name))) : [], '.'), found !== undefined ? '/surfaces/agent/tools/include' : ptr('actions', name), 'tool');
      })));
    }
    if (this.resources.length === 0) lines.push(line([t('Agents can read none of its values.')], `${p}/resources`, 'resources'));
    else {
      lines.push(line(cat('Agents can read: ', joinList(this.resources.map((r) => {
        const found = partExport(this.linked, r, 'state');
        if (found !== undefined) return cat(nm(found.name), ' of the included app ', nm(found.part), sensitivity(found.linked).sensitive.has(found.name) ? ' (sensitive, listed for agents by name)' : '');
        return cat(nm(r), this.sens.sensitive.has(r) ? ' (sensitive, listed for agents by name)' : '');
      })), '.'), `${p}/resources`, 'resources'));
    }
    const events = agentEvents(this.linked);
    if (events.length > 0) {
      lines.push(line(cat('Agents can be told when: ', joinList(events.map((e) => {
        if (e.startsWith('flow:')) return cat('the ', nm(e.slice(5)), ' process moves');
        if (e.startsWith('action:')) return cat('the action ', nm(e.slice(7)), ' finishes');
        const found = partExport(this.linked, e, 'events');
        return found !== undefined ? cat('the included app ', nm(found.part), ' announces ', nm(found.name)) : [nm(e)];
      })), '. They learn only the event’s name and time.'), `${p}/events`, 'events'));
    }
    lines.push(line([t('Every tool call is subject to the same checks and confirmations as when a person acts, and an agent can only use the actions it has been given access to.')], p, 'note'));
    const instructions = asString(own(agent, 'instructions'));
    const description = instructions !== undefined ? { description: [author(instructions, `${p}/instructions`, MAX_LONG_AUTHOR_TEXT)] } : {};
    return { pointer: p, kind: 'agent', name: 'agent', title: [t('AI agents')], ...description, lines };
  }

  private voiceEntry(voice: Obj): Entry {
    const p = '/surfaces/voice';
    const lines: Line[] = [];
    const ctx: ExpressionContext = { linked: this.linked };
    if (voice['greeting'] !== undefined) lines.push(line(cat('When a voice session starts, it says ', describeValue(voice['greeting'], ctx, `${p}/greeting`).text, '.'), `${p}/greeting`, 'greeting'));
    const intents = entriesOf(voice['intents']).map(([name, intent]) => {
      const ip = ptr('surfaces', 'voice', 'intents', name);
      const all = strings(own(intent, 'examples'));
      const examples = all.slice(0, 6).map((e) => [lit(e)]);
      if (all.length > 6) examples.push([t(`${num(all.length - 6)} more`)]);
      const action = asString(own(intent, 'action'));
      const reply = own(intent, 'reply');
      const actionInput = action !== undefined ? own(own(own(this.def, 'actions'), action), 'input') : undefined;
      const replyCtx: ExpressionContext = { ...ctx, input: 'action', inputFields: actionInput as never };
      const children: Line[] = [];
      if (reply !== undefined) children.push(line(cat(action !== undefined ? 'When the action succeeds, it replies with ' : 'It replies with ', describeValue(reply, replyCtx, `${ip}/reply`).text, '.'), `${ip}/reply`, 'reply'));
      // Without a reply of its own, the intent says what the action says once it has been done.
      else if (action !== undefined && own(own(own(own(this.def, 'actions'), action), 'done'), 'message') !== undefined) children.push(line([t('When the action succeeds, it says what the action says once it has been done.')], ptr('actions', action, 'done'), 'reply'));
      if (action !== undefined) children.push(line([t('If the action fails, it says why instead; if the action asks for confirmation, it asks aloud and goes ahead only on a clear yes.')], ip, 'note'));
      const does: Text = action !== undefined ? cat(' runs the action ', nm(action)) : [t(' gets a spoken answer and changes nothing')];
      return line(cat('Saying something like ', joinList(examples, 'or'), does, '.'), ip, 'intent', children);
    });
    if (intents.length > 0) lines.push(line([t('Voice commands:')], `${p}/intents`, 'intents', intents));
    const announce = entriesOf(voice['announce']).map(([event, words_]) => {
      const ap = ptr('surfaces', 'voice', 'announce', event);
      const what = event.startsWith('flow:') ? cat('the ', nm(event.slice(5)), ' process moves') : cat('the app announces ', nm(event));
      return line(cat('When ', what, ' during a voice session, it says ', describeValue(words_, { ...ctx, event: event.startsWith('flow:') ? 'flow' : 'payload' }, ap).text, '.'), ap, 'announce');
    });
    if (announce.length > 0) lines.push(line([t('Spoken announcements:')], `${p}/announce`, 'announce', announce));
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
    lines.push(line(cat('Found version ', lit(asString(own(child.definition, 'version')) ?? ''), child.carried === true ? ', carried in the file' : [], cname !== undefined ? cat(', named ', author(cname, usePointer, MAX_NAME_TEXT)) : [], '.'), usePointer, 'resolved'));
    if (cdesc !== undefined) lines.push(line(cat('Its author describes it as: ', author(cdesc, usePointer), '.'), usePointer, 'description'));
    const exports = own(child.definition, 'exports');
    const inputs = own(exports, 'inputs');
    for (const [key, value] of entriesOf(own(part, 'with'))) {
      const target = asString(own(inputs, key));
      const entry = targetEntry(target);
      // A value written here is stored in the part; when the part keeps it in a sensitive entry, or where that cannot be told, it is not shown.
      const hidden = hasLiteral(value) && (entry === undefined || this.wh.partInput(name, key));
      const shown = hidden ? [t('a value written in the definition')] : describeValue(value, { linked: this.linked }, ptr('parts', name, 'with', key)).text;
      lines.push(line(cat('Its ', target !== undefined && target.startsWith('state.') ? pathWords(target, {}) : [nm(key)], ' always follows ', shown, ' from this app', hidden ? ' (the value is not shown because the included app may keep it in a sensitive entry).' : '.'), ptr('parts', name, 'with', key), 'input'));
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
    const carriedWords = (x: string): Text => ((own(child.parts, x) as Linked | undefined)?.carried === true ? cat(nm(x), ' (carried in the file)') : [nm(x)]);
    if (nested.length > 0) lines.push(line(cat('It includes further apps: ', joinList(nested.map(carriedWords)), '.'), p, 'parts'));
    return { pointer: p, kind: 'part', name, title: cat('the included app ', nm(name)), lines };
  }

  // Network

  private networkIntro(): Line[] {
    const out: Line[] = [];
    if (reachableOrigins(this.linked).length === 0) {
      out.push(line([t('This app names no web origin it may contact or load content from.')], '/capabilities', 'none'));
    } else {
      out.push(line([t('The app reaches only these web origins, and only while it holds a permission named with each. Where a permission covers sending, the app can send data there. Where it only reads, the app reads or loads content such as images from there, but every request still carries what the app asks for, its path, query and headers, to that origin.')], '/capabilities', 'origins'));
    }
    if (keysOf(own(this.def, 'capabilities')).length > 0) {
      out.push(line([t('Outside services are connected by the host, which decides how they reach the network.')], '/capabilities', 'services'));
    }
    return out;
  }

  private originEntry(o: ReachableOrigin): Entry {
    const lines: Line[] = [];
    const pointer = o.pointer;
    const title: Text = o.origin !== undefined ? cat('the web origin ', lit(o.origin)) : [t('a web origin set when the app loads')];
    if (o.origin === undefined) {
      const conf = o.configured;
      if (conf === undefined) lines.push(line([t('The definition leaves it to the host: the app’s owner or the host’s policy supplies it when the service is connected.')], pointer, 'origin'));
      else lines.push(line(cat('It is set to ', typeof conf === 'string' && conf.startsWith('=') ? phraseExpression(conf.slice(1), { linked: this.linked }) : describeValue(conf, {}, pointer).text, '.'), pointer, 'origin'));
    }
    lines.push(line([t(o.sends ? 'The app can send data to it.' : 'The app reads or loads content from it. What it asks for, the path, query and headers of each request, is sent to the origin.')], pointer, 'sends'));
    lines.push(...this.addressLines(o));
    const service = o.part.length > 0 ? cat(nm(o.capability), ' of the included app ', nm(o.part[o.part.length - 1]!)) : [nm(o.capability)];
    lines.push(line(cat('Reached through ', service, ', with the ', o.grants.length === 1 ? 'permission ' : 'permissions ', joinList(o.grants.map((g) => cat(nm(g.name.split('.').pop()!), ' (', g.part.length > 0 ? cat('of the included app ', nm(g.part[g.part.length - 1]!), ', ') : [], g.sends ? 'which can send)' : 'which only reads)'))), '.'), pointer, 'via'));
    if (o.part.length === 0) {
      const remote: Line[] = [];
      for (const [view, facts] of this.views) {
        for (const r of facts.remote) {
          if (parseAssetRef(r.value) !== undefined) continue;
          remote.push(line(cat('the screen ', nm(view), ' loads ', describeValue(r.value, { linked: this.linked }, r.pointer).text, ' (for ', controlWords(r.control), ')'), r.pointer, 'egress'));
        }
      }
      if (remote.length > 0 && o.grants.some((g) => g.loads)) lines.push(line([t('Content the screens load from the web, which the host allows only from origins a reading permission covers:')], pointer, 'remote', remote));
    }
    return { pointer, kind: 'origin', name: o.origin ?? o.capability, title, lines };
  }

  /**
   * The calls that reach an origin and put the app's data in what they ask
   * for: a computed `path`, `query` or `headers`, which the origin receives
   * whatever the permission's effect.
   */
  private addressLines(o: ReachableOrigin): Line[] {
    const out: Line[] = [];
    // Follow the same capability through every part that maps onto it, as the origins themselves are found.
    const visit = (current: Linked, path: string[], aliases: Set<string>, depth: number): void => {
      if (depth > 8) return;
      for (const site of callSites(current)) {
        const dot = site.ref.indexOf('.');
        if (dot <= 0 || !aliases.has(site.ref.slice(0, dot))) continue;
        const entries: string[] = [];
        let computed = false;
        for (const key of ['path', 'query', 'headers']) {
          const value = own(site.with, key);
          if (value === undefined || !hasExpression(value)) continue;
          computed = true;
          try {
            for (const { source } of valueExpressions(value)) for (const ref of references(parse(source))) if (ref[0] === 'state' && ref[1] !== undefined && !entries.includes(ref[1])) entries.push(ref[1]);
          } catch {
            // What it reads cannot be told; it is still named as computed.
          }
        }
        if (!computed && !(typeof site.with === 'string')) continue;
        const sens = sensitivity(current).sensitive;
        const secret = entries.filter((e) => sens.has(e));
        const who = path.length > 0 ? cat(site.label, ' of the included app ', nm(path[path.length - 1]!)) : site.label;
        out.push(line(cat(capitalFirst(who), ' puts the app’s data in what it asks for there', entries.length > 0 ? cat(' (', joinList(entries.map((e) => [nm(e)])), ')') : [], secret.length > 0 ? cat(', including sensitive values (', joinList(secret.map((e) => [nm(e)])), '), which the origin receives') : [], '.'), path.length === 0 ? site.pointer : ptr('parts', path[0]!), 'address'));
      }
      for (const [name, part] of entriesOf(own(current.definition, 'parts'))) {
        const child = own(current.parts, name) as Linked | undefined;
        if (child === undefined) continue;
        const mapping = own(part, 'capabilities');
        const inner = new Set<string>();
        for (const [childAlias, parentAlias] of entriesOf(mapping)) if (typeof parentAlias === 'string' && aliases.has(parentAlias)) inner.add(childAlias);
        if (path.length + 1 === o.part.length && o.part[path.length] === name) inner.add(o.capability);
        if (inner.size > 0) visit(child, [...path, name], inner, depth + 1);
      }
    };
    const start = o.part.length === 0 ? new Set([o.capability]) : new Set<string>();
    if (o.part.length === 0) visit(this.linked, [], start, 0);
    else {
      // An origin declared inside a part: start at that part.
      let holder: Linked | undefined = this.linked;
      for (const name of o.part) holder = holder === undefined ? undefined : (own(holder.parts, name) as Linked | undefined);
      if (holder !== undefined) visit(holder, o.part, new Set([o.capability]), o.part.length);
    }
    return out.slice(0, 20);
  }

  private networkEntries(): Entry[] {
    return reachableOrigins(this.linked).map((o) => this.safe('origin', o.capability, o.pointer, () => this.originEntry(o)));
  }

  // Roles

  private rolesIntro(): Line[] {
    if (keysOf(own(this.def, 'roles')).length === 0) return [line([t('It names no roles.')])];
    return [line([t('The app never says who holds a role: the host decides. The app’s owner holds every role unless the host assigns them otherwise; anyone else holds only the roles the host gives them, and none by default. An agent holds only the roles delegated to it.')])];
  }

  /**
   * One line for each picture the app carries that has a credit: the credit
   * in the author's words, and the address it came from where given. The
   * picture's bytes are never shown.
   */
  private creditLines(): Line[] {
    const out: Line[] = [];
    for (const [name, entry] of entriesOf(own(this.def, 'assets'))) {
      const credit = asString(own(entry, 'credit'));
      if (credit === undefined || credit.trim() === '') continue;
      const p = ptr('assets', name);
      const source = asString(own(entry, 'source'));
      out.push(line(cat('Credit for a picture: ', author(credit, `${p}/credit`), source !== undefined ? cat(' (from ', lit(source), ')') : []), `${p}/credit`, 'credit'));
    }
    return out;
  }

  private roleEntry(name: string, role: unknown): Entry {
    const p = ptr('roles', name);
    return { pointer: p, kind: 'role', name, title: cat('the ', nm(name), ' role'), ...this.optDesc(own(role, 'description'), `${p}/description`), lines: [] };
  }
}

/** Whether a dynamic value holds an expression anywhere. */
function hasExpression(value: unknown, depth = 0): boolean {
  if (depth > 40) return true;
  if (typeof value === 'string') return value.startsWith('=') && !value.startsWith('==');
  if (Array.isArray(value)) return value.some((v) => hasExpression(v, depth + 1));
  if (isObject(value)) return Object.values(value).some((v) => hasExpression(v, depth + 1));
  return false;
}

function capitalFirst(text: Text): Text {
  const first = text[0];
  if (first === undefined || first.type !== 'text') return text;
  return [{ type: 'text', text: first.text.charAt(0).toUpperCase() + first.text.slice(1) }, ...text.slice(1)];
}

/** `core:image` as "the image control". */
function controlWords(ref: string): Text {
  const parts = splitContractRef(ref);
  return parts === undefined ? cat('the control ', lit(ref)) : cat('the ', nm(parts.name), ' control');
}

/** The adjustments every including definition made to a part's request, merged; undefined when there are none. */
export function mergedAdjustment(pg: PartGrant): Obj | undefined {
  let adjust: Obj | undefined;
  for (const a of pg.adjustments) {
    if (a.adjustment === false) continue;
    const next: Obj = { ...(adjust ?? {}), ...a.adjustment };
    // Each level can only narrow: scopes and operations are intersected, not replaced.
    for (const key of ['scopes', 'operations']) {
      if (adjust !== undefined && Array.isArray(adjust[key]) && Array.isArray(a.adjustment[key])) next[key] = strings(adjust[key]).filter((x) => strings(a.adjustment !== false ? a.adjustment[key] : []).includes(x));
      else if (adjust !== undefined && Array.isArray(adjust[key])) next[key] = adjust[key];
    }
    adjust = next;
  }
  return adjust;
}

/** A request's `operations`, as narrowed by an including definition's adjustment; undefined when it covers every operation of its scopes. */
function narrowedOperations(grant: Obj, adjust: Obj | undefined): string[] | undefined {
  const own_ = Array.isArray(grant['operations']) ? strings(grant['operations']) : undefined;
  const narrowed = adjust !== undefined && Array.isArray(adjust['operations']) ? strings(adjust['operations']) : undefined;
  if (own_ === undefined) return narrowed;
  return narrowed === undefined ? own_ : own_.filter((o) => narrowed.includes(o));
}

function traitsOf(linked: Linked, alias: string): string[] {
  return strings(own(capabilityContract(linked, alias)?.contract.interface, 'traits'));
}

/** Explains a linked definition in plain language, without running it. Deterministic and never throws. */
export function explain(linked: Linked, options: ExplainOptions = {}): Explanation {
  return new Explainer(linkedWithDefaultTexts(linked), options).run();
}

