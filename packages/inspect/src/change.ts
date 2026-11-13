/**
 * Explaining a change: what an edit did, in the same plain language as
 * `explain`. Every change that affects what the app may touch, or who may
 * make it act, and every new or altered outside effect within the
 * permissions it already asks for (a capability call or a fetched value),
 * is listed separately and first: widening changes, then outside effects,
 * then the rest. Where it cannot be told whether a change widens or
 * narrows (a rewritten condition, for example), it is treated as widening.
 */
import { deepEqualJson, operation, parseDuration, parseVersion } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { explain, partGrants } from './explain.ts';
import { phraseExpression } from './expression.ts';
import { requestOf } from './manifest.ts';
import type { ManifestRequest } from './manifest.ts';
import type { Change, ChangeExplanation, ChangeKind, Entry, Explanation, Line, SectionId, Text } from './model.ts';
import { callSites, sourceSites } from './outside.ts';
import type { CallSite, SensitiveRead } from './outside.ts';
import { describeHandler, describeSteps, sensitiveEntries } from './steps.ts';
import { agentEvents, agentResources, agentTools, egressOrigins } from './surface.ts';
import { MAX_NAME_TEXT, author, cat, count, durationWords, isNameShaped, joinList, line, lit, nm, num, rateWords, t, words } from './text.ts';
import { asString, entriesOf, isObject, keysOf, own, strings } from './util.ts';
import type { Obj } from './util.ts';

// Ranks: lower is listed first. Permission changes use 1 to 19, others 20 and up.
const RANK = {
  grant: 1,
  capability: 2,
  egress: 3,
  code: 4,
  tool: 5,
  confirm: 6,
  guard: 7,
  exposure: 8,
  part: 9,
  outside: 10,
  rule: 20,
  action: 30,
  flow: 40,
  state: 50,
  partOther: 55,
  surface: 60,
  capabilityOther: 65,
  codeOther: 66,
  role: 70,
  type: 80,
  uses: 85,
  meta: 90,
  extension: 95,
};

function esc(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function ptr(...tokens: (string | number)[]): string {
  return tokens.map((tk) => `/${esc(String(tk))}`).join('');
}

function same(a: unknown, b: unknown): boolean {
  return deepEqualJson(a ?? null, b ?? null);
}

function perSecond(rate: unknown): number | undefined {
  if (!isObject(rate) || typeof rate['count'] !== 'number' || typeof rate['per'] !== 'string') return undefined;
  const d = parseDuration(rate['per']);
  if (d === undefined) return undefined;
  const s = d.years * 365 * 86400 + d.months * 30 * 86400 + d.weeks * 7 * 86400 + d.days * 86400 + d.hours * 3600 + d.minutes * 60 + d.seconds;
  return s > 0 ? rate['count'] / s : undefined;
}

function seconds(iso: unknown): number | undefined {
  if (typeof iso !== 'string') return undefined;
  const d = parseDuration(iso);
  if (d === undefined) return undefined;
  return d.years * 365 * 86400 + d.months * 30 * 86400 + d.weeks * 7 * 86400 + d.days * 86400 + d.hours * 3600 + d.minutes * 60 + d.seconds;
}

interface Request {
  key: string;
  request: ManifestRequest;
  declined: boolean;
  pointer: string;
  title: Text;
  path: string[];
}

function requests(linked: Linked): Map<string, Request> {
  const out = new Map<string, Request>();
  for (const [name, g] of entriesOf(own(linked.definition, 'grants'))) {
    if (!isObject(g)) continue;
    out.set(`/${name}`, { key: `/${name}`, request: requestOf(linked, name, g, undefined, undefined), declined: false, pointer: ptr('grants', name), title: [nm(name)], path: [] });
  }
  for (const pg of partGrants(linked)) {
    let adjust: Obj | undefined;
    for (const a of pg.adjustments) if (a.adjustment !== false) adjust = { ...(adjust ?? {}), ...a.adjustment };
    const key = `${pg.path.join('/')}/${pg.name}`;
    out.set(key, {
      key,
      request: requestOf(pg.holder, pg.name, pg.grant, pg.path, adjust),
      declined: pg.adjustments.some((a) => a.adjustment === false),
      pointer: pg.pointer,
      title: cat(nm(pg.name), ' (for the included app ', nm(pg.path[pg.path.length - 1]!), ')'),
      path: pg.path,
    });
  }
  return out;
}

function entryIndex(explanation: Explanation): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const section of explanation.sections) for (const entry of section.entries) out.set(`${entry.kind}:${entry.pointer}`, entry);
  return out;
}

class ChangeWriter {
  private readonly before: Linked;
  private readonly after: Linked;
  private readonly b: Obj;
  private readonly a: Obj;
  private readonly withheld: Set<string>;
  private readonly beforeEntries: Map<string, Entry>;
  private readonly afterEntries: Map<string, Entry>;
  private readonly out: (Change & { order: number })[] = [];
  private order = 0;

  constructor(before: Linked, after: Linked) {
    this.before = before;
    this.after = after;
    this.b = (isObject(before.definition) ? before.definition : {}) as unknown as Obj;
    this.a = (isObject(after.definition) ? after.definition : {}) as unknown as Obj;
    // A value sensitive in either version is withheld from both, so a summary never shows it on the side where it was not marked.
    this.withheld = new Set([...sensitiveEntries(before), ...sensitiveEntries(after)]);
    this.beforeEntries = entryIndex(explain(before, { withhold: this.withheld }));
    this.afterEntries = entryIndex(explain(after, { withhold: this.withheld }));
  }

  private add(kind: ChangeKind, section: SectionId, pointer: string, rank: number, text: Text, details: Line[] = [], permission = false, widens = false, outside = false): void {
    this.out.push({ kind, section, pointer, permission, widens, outside, rank, text, details, order: this.order++ });
  }

  /** The explanation lines of an element, with its description first. */
  private entryLines(which: 'before' | 'after', kind: string, pointer: string): Line[] {
    const entry = (which === 'before' ? this.beforeEntries : this.afterEntries).get(`${kind}:${pointer}`);
    if (entry === undefined) return [];
    const label = kind === 'grant' || kind === 'partGrant' ? 'Reason given: ' : 'Described as: ';
    return [...(entry.description !== undefined ? [line(cat(label, entry.description), pointer, 'description')] : []), ...entry.lines];
  }

  private beforeAfter(label: string, before: Text, after: Text, pointer: string): Line {
    return line(cat(label, ' changed.'), pointer, 'changed', [line(cat('Before: ', before, '.'), undefined, 'before'), line(cat('Now: ', after, '.'), pointer, 'after')]);
  }

  private expr(source: unknown, ctx: Parameters<typeof phraseExpression>[1] = {}): Text {
    return typeof source === 'string' ? phraseExpression(source, { condition: true, ...ctx }) : [t('nothing')];
  }

  run(): ChangeExplanation {
    this.grants();
    this.capabilities();
    this.egress();
    this.code();
    this.agent();
    this.actions();
    this.rules();
    this.flows();
    this.state();
    this.parts();
    this.surfaces();
    this.roles();
    this.simple('types', 'type', RANK.type, (n) => cat('the type ', nm(n)), 'state');
    this.uses();
    this.meta();
    this.extensions();
    this.outside(this.before, this.after, [], undefined, 0);
    // First: widening permission changes, then outside effects, then other permission changes, then everything else.
    const group = (c: Change): number => (c.permission && c.widens ? 0 : c.outside ? 1 : c.permission ? 2 : 3);
    const sorted = [...this.out].sort((x, y) => group(x) - group(y) || x.rank - y.rank || x.order - y.order);
    const strip = (c: Change & { order: number }): Change => ({ kind: c.kind, section: c.section, pointer: c.pointer, permission: c.permission, widens: c.widens, outside: c.outside, rank: c.rank, text: c.text, details: c.details });
    const permissions = sorted.filter((c) => c.permission || c.outside).map(strip);
    const changes = sorted.filter((c) => !c.permission && !c.outside).map(strip);
    return {
      before: this.identity(this.b),
      after: this.identity(this.a),
      summary: this.summary(permissions, changes),
      permissions,
      changes,
    };
  }

  private identity(def: Obj): ChangeExplanation['before'] {
    const name = asString(own(own(def, 'meta'), 'name'));
    return { id: asString(own(def, 'id')) ?? '', version: asString(own(def, 'version')) ?? '', name: name !== undefined ? [author(name, '/meta/name', MAX_NAME_TEXT)] : [t('An unnamed app')] };
  }

  private summary(permissions: Change[], changes: Change[]): Line[] {
    const out: Line[] = [];
    const bid = asString(own(this.b, 'id')) ?? '';
    const aid = asString(own(this.a, 'id')) ?? '';
    if (bid !== aid) out.push(line(cat('The id changed from ', lit(bid), ' to ', lit(aid), ': these are treated as different apps.'), '/id', 'identity'));
    const bv = asString(own(this.b, 'version')) ?? '';
    const av = asString(own(this.a, 'version')) ?? '';
    out.push(line(bv === av ? cat('The version stays ', lit(av), '.') : cat('The version changes from ', lit(bv), ' to ', lit(av), '.'), '/version', 'version'));
    if (permissions.length + changes.length === 0) {
      out.push(line([t('Nothing else changed.')]));
      return out;
    }
    const touching = permissions.filter((c) => c.permission).length;
    const outside = permissions.filter((c) => c.outside).length;
    const widening = permissions.filter((c) => c.widens).length;
    if (touching === 0 && outside === 0) out.push(line([t('Nothing that affects what the app may touch or what it does outside has changed.')], '', 'permissions'));
    else {
      const parts: string[] = [];
      if (touching > 0) parts.push(`${count(touching, 'change')} ${touching === 1 ? 'affects' : 'affect'} what the app may touch${widening > 0 ? `, and ${num(widening)} of them ${widening === 1 ? 'widens' : 'widen'} it` : ''}`);
      if (outside > 0) parts.push(`${count(outside, 'change')} ${outside === 1 ? 'alters' : 'alter'} what it does outside the app through permissions it already asks for`);
      const sentence = parts.join('; ');
      out.push(line([t(`${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}. Read these first.`)], '', 'permissions'));
    }
    out.push(line([t(`${count(changes.length, 'other change')}.`)], '', 'other'));
    if (this.breaking()) {
      const bmajor = parseVersion(bv)?.major;
      const amajor = parseVersion(av)?.major;
      if (bmajor !== undefined && amajor !== undefined && amajor <= bmajor) {
        out.push(line([t('This edit removes something other apps or agents may rely on (an action, an input, a shared value or an agent-readable value). That needs a new major version, but the major version did not go up.')], '/version', 'breaking'));
      }
    }
    return out;
  }

  /** Removals that core section 16 counts as breaking. */
  private breaking(): boolean {
    const removed = (x: string[], y: string[]): boolean => x.some((n) => !y.includes(n));
    const bex = own(this.b, 'exports');
    const aex = own(this.a, 'exports');
    for (const key of ['state', 'actions', 'events', 'views']) if (removed(strings(own(bex, key)), strings(own(aex, key)))) return true;
    if (removed(keysOf(own(bex, 'inputs')), keysOf(own(aex, 'inputs')))) return true;
    if (removed(keysOf(own(this.b, 'actions')), keysOf(own(this.a, 'actions')))) return true;
    for (const [name, action] of entriesOf(own(this.b, 'actions'))) {
      const after = own(own(this.a, 'actions'), name);
      if (after !== undefined && removed(keysOf(own(action, 'input')), keysOf(own(after, 'input')))) return true;
    }
    return removed(agentResources(this.before), agentResources(this.after));
  }

  // Permissions

  private grants(): void {
    const before = requests(this.before);
    const after = requests(this.after);
    for (const [key, a] of after) {
      const b = before.get(key);
      if (b === undefined || (b.declined && !a.declined)) {
        if (a.declined) {
          this.add('added', 'permissions', a.pointer, RANK.grant, cat('An included app asks for the permission ', a.title, ', which this app declines.'), this.entryLines('after', 'partGrant', a.pointer), true, false);
          continue;
        }
        const kind = a.path.length > 0 ? 'partGrant' : 'grant';
        const text = b === undefined ? cat('It asks for a new permission: ', a.title, '.') : cat('It no longer declines the permission ', a.title, '.');
        this.add('added', 'permissions', a.pointer, RANK.grant, text, this.entryLines('after', kind, a.pointer), true, true);
        continue;
      }
      if (!b.declined && a.declined) {
        this.add('changed', 'permissions', a.pointer, RANK.grant, cat('It now declines the permission ', a.title, '.'), [], true, false);
        continue;
      }
      if (a.declined) continue;
      this.compareRequest(b, a);
    }
    for (const [key, b] of before) {
      if (after.has(key)) continue;
      this.add('removed', 'permissions', b.pointer, RANK.grant, cat('It no longer asks for the permission ', b.title, '.'), [], true, false);
    }
  }

  private compareRequest(b: Request, a: Request): void {
    const br = b.request;
    const ar = a.request;
    const details: Line[] = [];
    let widens = false;
    let changed = false;
    if (br.kind !== ar.kind || br.capability !== ar.capability || br.code !== ar.code || br.contract !== ar.contract) {
      widens = true;
      changed = true;
      details.push(line(cat('It now covers something else: ', ar.kind === 'code' ? cat('the code module ', nm(ar.code ?? '')) : cat(nm(ar.capability ?? ''), ar.contract !== undefined ? cat(' (', lit(ar.contract), ')') : []), '.'), a.pointer, 'target'));
    }
    const bs = (br.scopes ?? []).map((s) => s.name);
    const added = (ar.scopes ?? []).filter((s) => !bs.includes(s.name));
    const removedScopes = bs.filter((s) => !(ar.scopes ?? []).some((x) => x.name === s));
    for (const s of added) {
      widens = true;
      changed = true;
      details.push(line(cat('It now also covers ', lit(s.name), s.description !== undefined ? cat(': ', author(s.description, `${a.pointer}/scopes`)) : [], `. Sensitivity: ${s.sensitivity ?? 'not stated'}.`), `${a.pointer}/scopes`, 'scope'));
    }
    for (const s of removedScopes) {
      changed = true;
      details.push(line(cat('It no longer covers ', lit(s), '.'), `${a.pointer}/scopes`, 'scope'));
    }
    if (br.where !== ar.where) {
      changed = true;
      const ctx = { linked: this.after, input: 'grant' as const };
      if (ar.where === undefined) {
        widens = true;
        details.push(line(cat('Its condition was removed. It used to apply only when ', this.expr(br.where, { linked: this.before, input: 'grant' }), '.'), `${a.pointer}/where`, 'condition'));
      } else if (br.where === undefined) {
        details.push(line(cat('It now applies only when ', this.expr(ar.where, ctx), '.'), `${a.pointer}/where`, 'condition'));
      } else {
        widens = true;
        details.push(this.beforeAfter('Its condition', cat('only when ', this.expr(br.where, { linked: this.before, input: 'grant' })), cat('only when ', this.expr(ar.where, ctx)), `${a.pointer}/where`));
      }
    }
    if (!same(br.rate, ar.rate)) {
      changed = true;
      const bw = rateWords(br.rate);
      const aw = rateWords(ar.rate);
      const bps = perSecond(br.rate);
      const aps = perSecond(ar.rate);
      if (aw === undefined || (bps !== undefined && aps !== undefined && aps > bps)) widens = true;
      details.push(this.beforeAfter('How often it may be used', [t(bw ?? 'no limit')], [t(aw ?? 'no limit')], `${a.pointer}/rate`));
    }
    if (br.duration !== ar.duration) {
      changed = true;
      const bs_ = seconds(br.duration);
      const as_ = seconds(ar.duration);
      if (ar.duration === undefined || (bs_ !== undefined && as_ !== undefined && as_ > bs_)) widens = true;
      const words = (d: string | undefined): Text => [t(d === undefined ? 'no time limit' : `at most ${durationWords(d) ?? d}`)];
      details.push(this.beforeAfter('How long it may be kept', words(br.duration), words(ar.duration), `${a.pointer}/duration`));
    }
    if (br.required !== ar.required) {
      changed = true;
      details.push(line([t(ar.required ? 'It is now required: if it is declined, the app does not load.' : 'It is now optional: the app loads even if it is declined.')], `${a.pointer}/required`, 'required'));
    }
    if (br.reason !== ar.reason) {
      changed = true;
      details.push(this.beforeAfter('The reason given', [author(br.reason, `${b.pointer}/reason`)], [author(ar.reason, `${a.pointer}/reason`)], `${a.pointer}/reason`));
    }
    if (!changed) return;
    this.add('changed', 'permissions', a.pointer, RANK.grant, cat(widens ? 'The permission ' : 'The permission ', a.title, widens ? ' asks for more than before.' : ' changed.'), details, true, widens);
  }

  private capabilities(): void {
    const b = own(this.b, 'capabilities');
    const a = own(this.a, 'capabilities');
    for (const [alias, cap] of entriesOf(a)) {
      const p = ptr('capabilities', alias);
      const old = own(b, alias);
      if (old === undefined) {
        this.add('added', 'capabilities', p, RANK.capability, cat('It now uses a new outside service: ', nm(alias), '.'), this.entryLines('after', 'capability', p), true, true);
        continue;
      }
      if (!same(own(old, 'contract'), own(cap, 'contract'))) {
        this.add('changed', 'capabilities', `${p}/contract`, RANK.capability, cat('The outside service ', nm(alias), ' now uses a different contract.'), [this.beforeAfter('Its contract', [lit(asString(own(old, 'contract')) ?? '')], [lit(asString(own(cap, 'contract')) ?? '')], `${p}/contract`)], true, true);
      }
      if (!same(own(old, 'config'), own(cap, 'config'))) {
        this.add('changed', 'capabilities', `${p}/config`, RANK.capability, cat('The outside service ', nm(alias), ' is set up differently.'), [line([t('Its settings changed. Settings can decide what it reaches, so check them.')], `${p}/config`, 'config'), ...this.entryLines('after', 'capability', p).filter((l) => l.topic === 'config')], true, true);
      }
      if (own(old, 'required') !== own(cap, 'required') && (own(old, 'required') === false) !== (own(cap, 'required') === false)) {
        this.add('changed', 'capabilities', `${p}/required`, RANK.capability, cat('The outside service ', nm(alias), own(cap, 'required') === false ? ' is now optional.' : ' is now required.'), [], true, false);
      }
      if (!same(own(old, 'prefer'), own(cap, 'prefer'))) this.add('changed', 'capabilities', `${p}/prefer`, RANK.capabilityOther, cat('The preferred providers for ', nm(alias), ' changed.'), this.entryLines('after', 'capability', p).filter((l) => l.topic === 'prefer'));
      if (!same(own(old, 'description'), own(cap, 'description'))) {
        this.add('changed', 'capabilities', `${p}/description`, RANK.capabilityOther, cat('The description of ', nm(alias), ' changed.'), [this.beforeAfter('It', [author(asString(own(old, 'description')) ?? '', `${p}/description`)], [author(asString(own(cap, 'description')) ?? '', `${p}/description`)], `${p}/description`)]);
      }
    }
    for (const [alias] of entriesOf(b)) {
      if (own(a, alias) === undefined) this.add('removed', 'capabilities', ptr('capabilities', alias), RANK.capability, cat('It no longer uses the outside service ', nm(alias), '.'), [], true, false);
    }
  }

  private origins(linked: Linked): Map<string, string> {
    const out = new Map<string, string>();
    const visit = (l: Linked, prefix: string, depth: number): void => {
      if (depth > 8) return;
      for (const o of egressOrigins(l)) {
        const key = o.origin ?? `${prefix}${o.capability}: ${JSON.stringify(o.configured ?? null)}`;
        if (!out.has(key)) out.set(key, prefix === '' ? o.pointer : ptr('parts', prefix.split('/')[0]!));
      }
      for (const [name] of entriesOf(own(l.definition, 'parts'))) {
        const child = own(l.parts, name) as Linked | undefined;
        if (child !== undefined) visit(child, `${prefix}${name}/`, depth + 1);
      }
    };
    visit(linked, '', 0);
    return out;
  }

  private egress(): void {
    const b = this.origins(this.before);
    const a = this.origins(this.after);
    for (const [origin, pointer] of a) {
      if (b.has(origin)) continue;
      const text = /^https?:\/\//.test(origin) ? cat('It may now contact a new web origin: ', lit(origin), '.') : [t('It may now contact a web origin that is set when the app loads.')];
      this.add('added', 'network', pointer, RANK.egress, text, [], true, true);
    }
    for (const [origin, pointer] of b) {
      if (a.has(origin)) continue;
      this.add('removed', 'network', pointer, RANK.egress, /^https?:\/\//.test(origin) ? cat('It no longer contacts the web origin ', lit(origin), '.') : [t('It no longer contacts a web origin set when the app loads.')], [], true, false);
    }
  }

  private code(): void {
    const b = own(this.b, 'code');
    const a = own(this.a, 'code');
    for (const [name, mod] of entriesOf(a)) {
      const p = ptr('code', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'code', p, RANK.code, cat('It runs new code: the module ', nm(name), '.'), this.entryLines('after', 'code', p), true, true);
        continue;
      }
      if (!same(own(old, 'source'), own(mod, 'source')) || !same(own(old, 'module'), own(mod, 'module')) || !same(own(old, 'runtime'), own(mod, 'runtime'))) {
        this.add('changed', 'code', p, RANK.code, cat('The code of the module ', nm(name), ' changed.'), [line([t('Code cannot be explained in words. Read it, or ask someone you trust to, before accepting.')], p, 'code')], true, true);
      }
      if (!same(own(old, 'limits'), own(mod, 'limits'))) {
        const lim = (m: unknown, k: string, d: number): number => (typeof own(own(m, 'limits'), k) === 'number' ? (own(own(m, 'limits'), k) as number) : d);
        const wider = lim(mod, 'timeMs', 100) > lim(old, 'timeMs', 100) || lim(mod, 'memoryMb', 32) > lim(old, 'memoryMb', 32);
        this.add('changed', 'code', `${p}/limits`, RANK.code, cat('The limits on the module ', nm(name), wider ? ' were raised.' : ' changed.'), this.entryLines('after', 'code', p).filter((l) => l.topic === 'limit'), true, wider);
      }
      for (const key of ['description', 'input', 'output']) {
        if (!same(own(old, key), own(mod, key))) this.add('changed', 'code', `${p}/${key}`, RANK.codeOther, cat(`The ${key === 'description' ? 'description' : key} of the code module `, nm(name), ' changed.'), this.entryLines('after', 'code', p).filter((l) => l.topic === key));
      }
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'code', ptr('code', name), RANK.code, cat('It no longer runs the code module ', nm(name), '.'), [], true, false);
  }

  private agent(): void {
    const bt = agentTools(this.before);
    const at = agentTools(this.after);
    for (const name of at) {
      if (bt.includes(name)) continue;
      const action = own(own(this.a, 'actions'), name);
      const details: Line[] = [];
      if (own(action, 'confirm') !== true) details.push(line([t('It does not ask a person to confirm.')], ptr('actions', name), 'confirm'));
      details.push(...(this.afterEntries.get(`action:${ptr('actions', name)}`)?.lines.filter((l) => l.topic === 'guard') ?? []));
      this.add('added', 'surfaces', ptr('actions', name), RANK.tool, cat('Agents can now call the action ', nm(name), '.'), details, true, true);
    }
    for (const name of bt) if (!at.includes(name)) this.add('removed', 'surfaces', '/surfaces/agent', RANK.tool, cat('Agents can no longer call the action ', nm(name), '.'), [], true, false);
    const br = agentResources(this.before);
    const ar = agentResources(this.after);
    for (const name of ar) {
      if (br.includes(name)) continue;
      const sensitive = own(own(own(this.a, 'state'), name), 'sensitive') === true;
      this.add('added', 'surfaces', ptr('state', name), RANK.exposure, cat('Agents can now read ', nm(name), sensitive ? ', which is marked sensitive.' : '.'), [], true, true);
    }
    for (const name of br) if (!ar.includes(name)) this.add('removed', 'surfaces', '/surfaces/agent', RANK.exposure, cat('Agents can no longer read ', nm(name), '.'), [], true, false);
    const be = agentEvents(this.before);
    const ae = agentEvents(this.after);
    for (const name of ae) if (!be.includes(name)) this.add('added', 'surfaces', '/surfaces/agent/events', RANK.exposure, cat('Agents can now be told about the event ', nm(name.replace(/^(flow|action):/, '')), '.'), [], true, true);
    for (const name of be) if (!ae.includes(name)) this.add('removed', 'surfaces', '/surfaces/agent/events', RANK.exposure, cat('Agents are no longer told about the event ', nm(name.replace(/^(flow|action):/, '')), '.'), [], true, false);
    const bi = asString(own(own(own(this.b, 'surfaces'), 'agent'), 'instructions'));
    const ai = asString(own(own(own(this.a, 'surfaces'), 'agent'), 'instructions'));
    if (bi !== ai) this.add('changed', 'surfaces', '/surfaces/agent/instructions', RANK.surface, [t('The instructions for agents changed.')], [this.beforeAfter('They', [bi === undefined ? t('none') : author(bi, '/surfaces/agent/instructions')], [ai === undefined ? t('none') : author(ai, '/surfaces/agent/instructions')], '/surfaces/agent/instructions')]);
    const bd = own(own(own(own(this.b, 'surfaces'), 'agent'), 'tools'), 'describe');
    const ad = own(own(own(own(this.a, 'surfaces'), 'agent'), 'tools'), 'describe');
    for (const [name, text] of entriesOf(ad)) {
      if (own(bd, name) !== text) this.add('changed', 'surfaces', ptr('surfaces', 'agent', 'tools', 'describe', name), RANK.surface, cat('What agents are told about ', nm(name), ' changed.'), [line(cat('Now: ', author(asString(text) ?? '', ptr('surfaces', 'agent', 'tools', 'describe', name)), '.'))]);
    }
  }

  // Outside effects within existing permissions

  private callDetails(linked: Linked, site: CallSite, label: string): Line {
    const action = site.action;
    const ctx = action !== undefined
      ? { linked, sensitive: this.withheld, input: 'action' as const, inputFields: own(own(own(linked.definition, 'actions'), action), 'input') as never }
      : { linked, sensitive: this.withheld, event: 'payload' as const };
    return line([t(label)], undefined, label === 'Now:' ? 'after' : 'before', describeHandler(site.step, site.pointer, ctx));
  }

  private outside(before: Linked, after: Linked, prefix: Text, pointer: string | undefined, depth: number): void {
    if (depth > 8) return;
    const group = (sites: CallSite[]): Map<string, CallSite[]> => {
      const out = new Map<string, CallSite[]>();
      for (const s of sites) out.set(s.owner, [...(out.get(s.owner) ?? []), s]);
      return out;
    };
    const b = group(callSites(before));
    for (const [owner, sites] of group(callSites(after))) {
      const remaining = [...(b.get(owner) ?? [])];
      const unmatched: CallSite[] = [];
      for (const a of sites) {
        const i = remaining.findIndex((x) => x.ref === a.ref && same(x.with, a.with));
        if (i >= 0) remaining.splice(i, 1);
        else unmatched.push(a);
      }
      for (const u of unmatched) {
        let i = remaining.findIndex((x) => x.ref === u.ref);
        if (i < 0 && remaining.length > 0) i = 0;
        const prev = i >= 0 ? remaining.splice(i, 1)[0] : undefined;
        const { call, effect } = effectWords(after, u.ref);
        let text: Text;
        if (prev === undefined) text = cat(prefix, u.label, ' now calls ', call, effect, '.');
        else if (prev.ref !== u.ref) text = cat(prefix, u.label, ' now calls ', call, ' instead of ', effectWords(before, prev.ref).call, effect, '.');
        else text = cat(prefix, u.label, ' now calls ', call, ' with different inputs', effect, '.');
        text = cat(text, sensitiveWords(u.sensitive));
        const details = [this.callDetails(after, u, 'Now:')];
        if (prev !== undefined) details.push(this.callDetails(before, prev, 'Before:'));
        this.add(prev === undefined ? 'added' : 'changed', 'capabilities', pointer ?? u.pointer, RANK.outside, text, details, false, false, true);
      }
    }
    const beforeSources = new Map(sourceSites(before).map((s) => [s.entry, s]));
    for (const s of sourceSites(after)) {
      const prev = beforeSources.get(s.entry);
      const ref = asString(s.source['call']) ?? '';
      const { call, effect } = effectWords(after, ref);
      const self = own(own(own(after.definition, 'state'), s.entry), 'sensitive') === true ? [t(' The value it fetches is marked sensitive.')] : [];
      let text: Text;
      if (prev === undefined) text = cat(prefix, 'the value ', nm(s.entry), ' is now fetched by asking ', call, effect, '.');
      else {
        const reasons: Text[] = [];
        if (!same(prev.source['call'], s.source['call'])) reasons.push([t('a different operation')]);
        if (!same(prev.source['with'], s.source['with'])) reasons.push([t('different inputs')]);
        if (!same(prev.source['refresh'], s.source['refresh'])) reasons.push([t('at different times')]);
        if (reasons.length === 0) continue;
        text = cat(prefix, 'the value ', nm(s.entry), ' is now fetched differently (', joinList(reasons), '): it asks ', call, effect, '.');
      }
      text = cat(text, sensitiveWords(s.sensitive), self);
      const keep = (l: Line): boolean => l.topic === 'kind' || l.topic === 'refresh';
      const details: Line[] = [];
      if (prefix.length === 0) {
        details.push(line([t('Now:')], s.pointer, 'after', this.entryLines('after', 'state', `/state/${s.entry.replace(/~/g, '~0').replace(/\//g, '~1')}`).filter(keep)));
        if (prev !== undefined) details.push(line([t('Before:')], undefined, 'before', this.entryLines('before', 'state', `/state/${s.entry.replace(/~/g, '~0').replace(/\//g, '~1')}`).filter(keep)));
      }
      this.add(prev === undefined ? 'added' : 'changed', 'state', pointer ?? s.pointer, RANK.outside, text, details, false, false, true);
    }
    for (const [name] of entriesOf(own(after.definition, 'parts'))) {
      const ac = own(after.parts, name) as Linked | undefined;
      const bc = own(before.parts, name) as Linked | undefined;
      if (ac === undefined || bc === undefined) continue;
      this.outside(bc, ac, cat(prefix, 'in the included app ', nm(name), ', '), pointer ?? ptr('parts', name), depth + 1);
    }
  }

  // Kernel

  private actions(): void {
    const b = own(this.b, 'actions');
    const a = own(this.a, 'actions');
    for (const [name, action] of entriesOf(a)) {
      const p = ptr('actions', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'actions', p, RANK.action, cat('A new action: ', nm(name), '.'), this.entryLines('after', 'action', p));
        continue;
      }
      const inputs = own(action, 'input') as never;
      if (own(old, 'confirm') === true && own(action, 'confirm') !== true) {
        this.add('changed', 'actions', p, RANK.confirm, cat('The action ', nm(name), ' no longer asks a person to confirm before it runs.'), [], true, true);
      } else if (own(old, 'confirm') !== true && own(action, 'confirm') === true) {
        this.add('changed', 'actions', `${p}/confirm`, RANK.confirm, cat('The action ', nm(name), ' now asks a person to confirm before it runs.'), [], true, false);
      }
      if (own(old, 'internal') === true && own(action, 'internal') !== true) {
        this.add('changed', 'actions', p, RANK.guard, cat('The action ', nm(name), ' was only for the app’s own steps; people and agents can now start it.'), [], true, true);
      } else if (own(old, 'internal') !== true && own(action, 'internal') === true) {
        this.add('changed', 'actions', `${p}/internal`, RANK.guard, cat('The action ', nm(name), ' can now only be run by the app’s own steps.'), [], true, false);
      }
      const ba = own(old, 'allow');
      const aa = own(action, 'allow');
      if (ba !== aa) {
        const ctx = { linked: this.after, input: 'action' as const, inputFields: inputs };
        const bctx = { linked: this.before, input: 'action' as const, inputFields: own(old, 'input') as never };
        if (aa === undefined) this.add('changed', 'actions', p, RANK.guard, cat('The check on the action ', nm(name), ' was removed: anyone with access to the app can now do it.'), [line(cat('It used to be allowed only when ', this.expr(ba, bctx), '.'), undefined, 'before')], true, true);
        else if (ba === undefined) this.add('changed', 'actions', `${p}/allow`, RANK.guard, cat('The action ', nm(name), ' now has a check: it may be done only when ', this.expr(aa, ctx), '.'), [], true, false);
        else this.add('changed', 'actions', `${p}/allow`, RANK.guard, cat('The check on the action ', nm(name), ' changed.'), [this.beforeAfter('Who may do it', cat('only when ', this.expr(ba, bctx)), cat('only when ', this.expr(aa, ctx)), `${p}/allow`)], true, true);
      }
      const aspects: Line[] = [];
      if (!same(own(old, 'description'), own(action, 'description'))) aspects.push(this.beforeAfter('Its description', [author(asString(own(old, 'description')) ?? '', `${p}/description`)], [author(asString(own(action, 'description')) ?? '', `${p}/description`)], `${p}/description`));
      const bin = own(old, 'input');
      const ain = own(action, 'input');
      for (const f of keysOf(ain)) if (own(bin, f) === undefined) aspects.push(line(cat('It takes a new input: ', nm(f), '.'), ptr('actions', name, 'input', f), 'input'));
      for (const f of keysOf(bin)) if (own(ain, f) === undefined) aspects.push(line(cat('It no longer takes the input ', nm(f), '.'), `${p}/input`, 'input'));
      for (const f of keysOf(ain)) if (own(bin, f) !== undefined && !same(own(bin, f), own(ain, f))) aspects.push(line(cat('The input ', nm(f), ' changed.'), ptr('actions', name, 'input', f), 'input'));
      if (!same(own(old, 'output'), own(action, 'output'))) aspects.push(line([t('What it gives back changed.')], `${p}/output`, 'output'));
      if (!same(own(old, 'steps'), own(action, 'steps'))) aspects.push(...this.stepsChange(own(old, 'steps'), own(action, 'steps'), `${p}/steps`, { input: 'action', inputFields: own(old, 'input') as never }, { input: 'action', inputFields: inputs }));
      if (aspects.length > 0) this.add('changed', 'actions', p, RANK.action, cat('The action ', nm(name), ' changed.'), aspects);
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'actions', ptr('actions', name), RANK.action, cat('The action ', nm(name), ' was removed.'));
  }

  /** Before and after of a step list, and any outside services it now calls. */
  private stepsChange(before: unknown, after: unknown, pointer: string, bctx: object, actx: object): Line[] {
    const calls = (steps: unknown): string[] => {
      const out: string[] = [];
      const walk = (v: unknown, depth: number): void => {
        if (depth > 50) return;
        if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
        else if (isObject(v)) {
          if (typeof v['call'] === 'string' && !out.includes(v['call'])) out.push(v['call']);
          for (const key of ['then', 'else', 'do', 'onError']) walk(v[key], depth + 1);
        }
      };
      walk(steps, 0);
      return out;
    };
    const out: Line[] = [];
    const bc = calls(before);
    for (const c of calls(after)) {
      if (bc.includes(c)) continue;
      const dot = c.indexOf('.');
      out.push(line(cat('It now calls ', dot > 0 ? cat(nm(c.slice(0, dot)), ' to ', nm(c.slice(dot + 1))) : [lit(c)], '.'), pointer, 'calls'));
    }
    out.push(line([t('Its steps changed.')], pointer, 'steps', [
      line([t('Before:')], undefined, 'before', describeSteps(before, pointer, { linked: this.before, sensitive: this.withheld, ...bctx })),
      line([t('Now:')], pointer, 'after', describeSteps(after, pointer, { linked: this.after, sensitive: this.withheld, ...actx })),
    ]));
    return out;
  }

  private rules(): void {
    const b = own(this.b, 'rules');
    const a = own(this.a, 'rules');
    for (const [name, rule] of entriesOf(a)) {
      const p = ptr('rules', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'rules', p, RANK.rule, cat('A new rule acts on its own: ', nm(name), '.'), this.entryLines('after', 'rule', p));
        continue;
      }
      if (!same(old, rule)) {
        const details: Line[] = [];
        const before = this.entryLines('before', 'rule', p).filter((l) => l.topic === 'trigger');
        const after = this.entryLines('after', 'rule', p).filter((l) => l.topic === 'trigger');
        details.push(line([t('Before:')], undefined, 'before', before), line([t('Now:')], p, 'after', after));
        this.add('changed', 'rules', p, RANK.rule, cat('The rule ', nm(name), ' changed.'), details);
      }
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'rules', ptr('rules', name), RANK.rule, cat('The rule ', nm(name), ' was removed.'));
  }

  private flows(): void {
    const b = own(this.b, 'flows');
    const a = own(this.a, 'flows');
    for (const [name, flow] of entriesOf(a)) {
      const p = ptr('flows', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'flows', p, RANK.flow, cat('A new process: ', nm(name), '.'), this.entryLines('after', 'flow', p));
        continue;
      }
      if (same(old, flow)) continue;
      // Guards on moves.
      for (const [stage, st] of entriesOf(own(flow, 'states'))) {
        for (const [event, trs] of entriesOf(own(st, 'on'))) {
          const list = Array.isArray(trs) ? trs : [trs];
          const oldTrs = own(own(own(own(old, 'states'), stage), 'on'), event);
          const oldList = Array.isArray(oldTrs) ? oldTrs : oldTrs === undefined ? [] : [oldTrs];
          list.forEach((tr, i) => {
            const prev = oldList[i];
            if (prev === undefined) return;
            const tp = Array.isArray(trs) ? ptr('flows', name, 'states', stage, 'on', event, i) : ptr('flows', name, 'states', stage, 'on', event);
            const ba = own(prev, 'allow');
            const aa = own(tr, 'allow');
            if (ba === aa) return;
            const where = cat('the move on ', nm(event), ' from ', nm(stage), ' in the ', nm(name), ' process');
            const ctx = { linked: this.after, event: 'payload' as const };
            if (aa === undefined) this.add('changed', 'flows', tp, RANK.guard, cat('The check on ', where, ' was removed.'), [line(cat('It used to be allowed only when ', this.expr(ba, { linked: this.before, event: 'payload' }), '.'), undefined, 'before')], true, true);
            else if (ba === undefined) this.add('changed', 'flows', `${tp}/allow`, RANK.guard, cat(where, ' now has a check: only when ', this.expr(aa, ctx), '.'), [], true, false);
            else this.add('changed', 'flows', `${tp}/allow`, RANK.guard, cat('The check on ', where, ' changed.'), [this.beforeAfter('Who may make it', cat('only when ', this.expr(ba, { linked: this.before, event: 'payload' })), cat('only when ', this.expr(aa, ctx)), `${tp}/allow`)], true, true);
          });
        }
      }
      const details: Line[] = [];
      const bs = keysOf(own(old, 'states'));
      const as = keysOf(own(flow, 'states'));
      for (const s of as) if (!bs.includes(s)) details.push(line(cat('A new stage: ', nm(s), '.'), ptr('flows', name, 'states', s), 'stage'));
      for (const s of bs) if (!as.includes(s)) details.push(line(cat('The stage ', nm(s), ' was removed.'), `${p}/states`, 'stage'));
      details.push(line([t('Now:')], p, 'after', this.entryLines('after', 'flow', p)));
      this.add('changed', 'flows', p, RANK.flow, cat('The ', nm(name), ' process changed.'), details);
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'flows', ptr('flows', name), RANK.flow, cat('The ', nm(name), ' process was removed.'));
  }

  private state(): void {
    const b = own(this.b, 'state');
    const a = own(this.a, 'state');
    for (const [name, entry] of entriesOf(a)) {
      const p = ptr('state', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'state', p, RANK.state, cat('A new value: ', nm(name), '.'), this.entryLines('after', 'state', p));
        continue;
      }
      if (own(old, 'sensitive') === true && own(entry, 'sensitive') !== true) {
        this.add('changed', 'state', p, RANK.exposure, cat(nm(name), ' is no longer marked sensitive: its value is no longer hidden in audit records, and agents can read it unless the agent surface leaves it out.'), [], true, true);
      } else if (own(old, 'sensitive') !== true && own(entry, 'sensitive') === true) {
        this.add('changed', 'state', `${p}/sensitive`, RANK.exposure, cat(nm(name), ' is now marked sensitive.'), [], true, false);
      }
      const bscope = asString(own(old, 'scope')) ?? 'user';
      const ascope = asString(own(entry, 'scope')) ?? 'user';
      if (bscope !== ascope && (ascope === 'shared' || bscope === 'shared')) {
        this.add('changed', 'state', `${p}/scope`, RANK.exposure, ascope === 'shared' ? cat(nm(name), ' is now shared: everyone who uses this copy of the app sees and changes one value.') : cat(nm(name), ' is no longer shared with everyone who uses this copy of the app.'), [], true, ascope === 'shared');
      }
      const rest = (e: unknown): Obj => {
        const o: Obj = { ...(isObject(e) ? e : {}) };
        delete o['sensitive'];
        // A changed source is an outside change and is listed there.
        if (isObject(own(old, 'source')) && isObject(own(entry, 'source'))) delete o['source'];
        if (bscope !== ascope && (ascope === 'shared' || bscope === 'shared')) delete o['scope'];
        return o;
      };
      if (!same(rest(old), rest(entry))) {
        this.add('changed', 'state', p, RANK.state, cat('The value ', nm(name), ' changed.'), [
          line([t('Before:')], undefined, 'before', this.entryLines('before', 'state', p).filter((l) => l.topic !== 'agent' && l.topic !== 'export')),
          line([t('Now:')], p, 'after', this.entryLines('after', 'state', p).filter((l) => l.topic !== 'agent' && l.topic !== 'export')),
        ]);
      }
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'state', ptr('state', name), RANK.state, cat('The value ', nm(name), ' was removed.'));
  }

  private parts(): void {
    const b = own(this.b, 'parts');
    const a = own(this.a, 'parts');
    const buses = own(own(this.b, 'uses'), 'definitions');
    const auses = own(own(this.a, 'uses'), 'definitions');
    for (const [name, part] of entriesOf(a)) {
      const p = ptr('parts', name);
      const old = own(b, name);
      if (old === undefined) {
        this.add('added', 'parts', p, RANK.part, cat('It now includes another app: ', nm(name), '.'), this.entryLines('after', 'part', p), true, true);
        continue;
      }
      const bu = own(buses, asString(own(old, 'definition')) ?? '');
      const au = own(auses, asString(own(part, 'definition')) ?? '');
      if (own(bu, 'digest') !== undefined && own(au, 'digest') === undefined) {
        this.add('changed', 'parts', p, RANK.part, cat('The included app ', nm(name), ' is no longer pinned to exact content, so a different version may be used without this app changing.'), [], true, true);
      }
      if (!same(own(bu, 'id'), own(au, 'id')) || !same(own(bu, 'version'), own(au, 'version')) || (own(au, 'digest') !== undefined && !same(own(bu, 'digest'), own(au, 'digest')))) {
        this.add('changed', 'parts', p, RANK.part, cat('A different version of the included app ', nm(name), ' is used.'), this.entryLines('after', 'part', p).filter((l) => l.topic === 'identity' || l.topic === 'resolved'), true, false);
      }
      const rest = (x: unknown): Obj => {
        const o: Obj = { ...(isObject(x) ? x : {}) };
        delete o['grants'];
        delete o['definition'];
        return o;
      };
      if (!same(rest(old), rest(part))) this.add('changed', 'parts', p, RANK.partOther, cat('How this app connects to the included app ', nm(name), ' changed.'), this.entryLines('after', 'part', p).filter((l) => l.topic === 'input' || l.topic === 'capability'));
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'parts', ptr('parts', name), RANK.part, cat('It no longer includes the app ', nm(name), '.'), [], true, false);
    if (!same(own(this.b, 'exports'), own(this.a, 'exports'))) this.add('changed', 'parts', '/exports', RANK.partOther, [t('What this app shares with apps that include it changed.')]);
  }

  private surfaces(): void {
    const bv = own(own(own(this.b, 'surfaces'), 'visual'), 'views');
    const av = own(own(own(this.a, 'surfaces'), 'visual'), 'views');
    for (const [name, view] of entriesOf(av)) {
      const p = ptr('surfaces', 'visual', 'views', name);
      const old = own(bv, name);
      if (old === undefined) this.add('added', 'surfaces', p, RANK.surface, cat('A new screen: ', nm(name), '.'), this.entryLines('after', 'view', p));
      else if (!same(old, view)) this.add('changed', 'surfaces', p, RANK.surface, cat('The screen ', nm(name), ' changed.'), this.entryLines('after', 'view', p));
    }
    for (const [name] of entriesOf(bv)) if (own(av, name) === undefined) this.add('removed', 'surfaces', ptr('surfaces', 'visual', 'views', name), RANK.surface, cat('The screen ', nm(name), ' was removed.'));
    const bstart = own(own(own(this.b, 'surfaces'), 'visual'), 'start');
    const astart = own(own(own(this.a, 'surfaces'), 'visual'), 'start');
    if (bstart !== astart && astart !== undefined && bstart !== undefined) this.add('changed', 'surfaces', '/surfaces/visual/start', RANK.surface, cat('The first screen is now ', nm(asString(astart) ?? ''), '.'));
    for (const kind of ['agent', 'visual', 'voice']) {
      const had = own(own(this.b, 'surfaces'), kind) !== undefined;
      const has = own(own(this.a, 'surfaces'), kind) !== undefined;
      const label = kind === 'agent' ? 'AI agents' : kind === 'visual' ? 'screens' : 'voice';
      if (!had && has) this.add('added', 'surfaces', `/surfaces/${kind}`, kind === 'agent' ? RANK.tool : RANK.surface, [t(`It can now be used by ${label}.`)], [], kind === 'agent', kind === 'agent');
      if (had && !has) this.add('removed', 'surfaces', '/surfaces', RANK.surface, [t(`It can no longer be used by ${label}.`)]);
    }
    const bi = own(own(own(this.b, 'surfaces'), 'voice'), 'intents');
    const ai = own(own(own(this.a, 'surfaces'), 'voice'), 'intents');
    if (!same(bi, ai) && bi !== undefined && ai !== undefined) this.add('changed', 'surfaces', '/surfaces/voice/intents', RANK.surface, [t('The voice commands changed.')], this.entryLines('after', 'voice', '/surfaces/voice').filter((l) => l.topic === 'intents'));
    if (!same(own(own(own(this.b, 'surfaces'), 'voice'), 'greeting'), own(own(own(this.a, 'surfaces'), 'voice'), 'greeting'))) {
      this.add('changed', 'surfaces', '/surfaces/voice/greeting', RANK.surface, [t('The voice greeting changed.')], this.entryLines('after', 'voice', '/surfaces/voice').filter((l) => l.topic === 'greeting'));
    }
  }

  private roles(): void {
    const b = own(this.b, 'roles');
    const a = own(this.a, 'roles');
    for (const [name, role] of entriesOf(a)) {
      const old = own(b, name);
      const p = ptr('roles', name);
      if (old === undefined) this.add('added', 'roles', p, RANK.role, cat('A new role: ', nm(name), '.'), this.entryLines('after', 'role', p));
      else if (!same(old, role)) this.add('changed', 'roles', p, RANK.role, cat('The description of the ', nm(name), ' role changed.'), [line(cat('Now: ', author(asString(own(role, 'description')) ?? '', `${p}/description`), '.'), `${p}/description`)]);
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'roles', ptr('roles', name), RANK.role, cat('The role ', nm(name), ' was removed.'));
  }

  private simple(key: string, _kind: string, rank: number, title: (name: string) => Text, section: SectionId): void {
    const b = own(this.b, key);
    const a = own(this.a, key);
    for (const [name, value] of entriesOf(a)) {
      const old = own(b, name);
      if (old === undefined) this.add('added', section, ptr(key, name), rank, cat('New: ', title(name), '.'));
      else if (!same(old, value)) this.add('changed', section, ptr(key, name), rank, cat(title(name), ' changed.'));
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', section, ptr(key, name), rank, cat(title(name), ' was removed.'));
  }

  private uses(): void {
    const b = own(own(this.b, 'uses'), 'catalogs');
    const a = own(own(this.a, 'uses'), 'catalogs');
    for (const [alias, ref] of entriesOf(a)) {
      const old = own(b, alias);
      const p = ptr('uses', 'catalogs', alias);
      if (old === undefined) this.add('added', 'capabilities', p, RANK.uses, cat('It now uses the catalog ', lit(asString(own(ref, 'id')) ?? ''), ' as ', nm(alias), '.'));
      else if (!same(old, ref)) this.add('changed', 'capabilities', p, RANK.uses, cat('It now uses the catalog ', lit(asString(own(ref, 'id')) ?? ''), ' at version ', lit(asString(own(ref, 'version')) ?? ''), '.'));
    }
    for (const [alias] of entriesOf(b)) if (own(a, alias) === undefined) this.add('removed', 'capabilities', ptr('uses', 'catalogs', alias), RANK.uses, cat('It no longer uses the catalog ', nm(alias), '.'));
    if (!same(own(own(this.b, 'uses'), 'design'), own(own(this.a, 'uses'), 'design'))) this.add('changed', 'surfaces', '/uses/design', RANK.uses, [t('The design system it uses changed.')]);
  }

  private meta(): void {
    const b = own(this.b, 'meta');
    const a = own(this.a, 'meta');
    if (!same(own(b, 'name'), own(a, 'name'))) this.add('changed', 'summary', '/meta/name', RANK.meta, cat('The app is now called ', author(asString(own(a, 'name')) ?? '', '/meta/name', MAX_NAME_TEXT), '.'));
    if (!same(own(b, 'description'), own(a, 'description'))) this.add('changed', 'summary', '/meta/description', RANK.meta, [t('The app’s description changed.')], [this.beforeAfter('It', [author(asString(own(b, 'description')) ?? '', '/meta/description')], [author(asString(own(a, 'description')) ?? '', '/meta/description')], '/meta/description')]);
    const rest = (m: unknown): Obj => {
      const o: Obj = { ...(isObject(m) ? m : {}) };
      delete o['name'];
      delete o['description'];
      return o;
    };
    if (!same(rest(b), rest(a))) this.add('changed', 'summary', '/meta', RANK.meta, [t('Other details about the app (such as its authors, license or tags) changed.')]);
  }

  private extensions(): void {
    const b = own(this.b, 'extensions');
    const a = own(this.a, 'extensions');
    for (const [ns, value] of entriesOf(a)) {
      if (!same(own(b, ns), value)) this.add(own(b, ns) === undefined ? 'added' : 'changed', 'summary', ptr('extensions', ns), RANK.extension, cat('Extension data for ', lit(ns), own(b, ns) === undefined ? ' was added. Hosts that understand it may behave differently.' : ' changed. Hosts that understand it may behave differently.'));
    }
    for (const [ns] of entriesOf(b)) if (own(a, ns) === undefined) this.add('removed', 'summary', ptr('extensions', ns), RANK.extension, cat('Extension data for ', lit(ns), ' was removed.'));
  }
}

function effectWords(linked: Linked, ref: string): { call: Text; effect: Text } {
  const dot = ref.indexOf('.');
  const call: Text = dot > 0 && isNameShaped(ref.slice(0, dot)) && isNameShaped(ref.slice(dot + 1)) ? cat(nm(ref.slice(0, dot)), ' to ', words(ref.slice(dot + 1))) : [lit(ref)];
  const op = operation(linked, ref);
  switch (op?.operation.effect) {
    case 'external': return { call, effect: [t(', which acts outside the app')] };
    case 'write': return { call, effect: cat(', which changes data held by ', nm(op.capability)) };
    case 'read': return { call, effect: [t(', which only reads')] };
    default: return { call, effect: [t(', an operation its contract does not describe')] };
  }
}

function sensitiveWords(reads: SensitiveRead[]): Text {
  if (reads.length === 0) return [];
  return cat(' Its inputs include information marked sensitive: ', joinList(reads.map((r) => (r.via === undefined ? [nm(r.entry)] : cat(nm(r.entry), ' (through ', nm(r.via), ')')))), '.');
}

/**
 * What an edit did, in plain language, with every change that affects what
 * the app may touch listed first. Deterministic and never throws for linked
 * definitions.
 */
export function explainChange(before: Linked, after: Linked): ChangeExplanation {
  return new ChangeWriter(before, after).run();
}


