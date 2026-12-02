/**
 * Explaining a change: what an edit did, in the same plain language as
 * `explain`. Every change that affects what the app may touch, or who may
 * make it act, and every new or altered outside effect within the
 * permissions it already asks for (a capability call or a fetched value),
 * is listed separately and first: widening changes, then outside effects,
 * then the rest. Where it cannot be told whether a change widens or
 * narrows (a rewritten condition, for example), it is treated as widening.
 */
import { assetByteLength, capabilityContract, contract, declaredSections, deepEqualJson, looksLikeAssetRef, operation, originOf, parseDuration, parseVersion, pictureTypeName, stepKind, walkDefinition, withoutAssetData, withoutIncluded } from '@openappdefinition/core';
import type { AssetType } from '@openappdefinition/core';
import { parse, references, valueExpressions } from '@openappdefinition/expr';
import type { Linked } from '@openappdefinition/core';
import { linkedWithDefaultTexts } from './default-texts.ts';
import { explain, mergedAdjustment, partGrants } from './explain.ts';
import { phraseExpression } from './expression.ts';
import { requestOf } from './manifest.ts';
import type { ManifestRequest } from './manifest.ts';
import type { Change, ChangeExplanation, ChangeKind, Entry, Explanation, Line, SectionId, Text } from './model.ts';
import { callSites, sourceSites } from './outside.ts';
import type { CallSite, SensitiveRead } from './outside.ts';
import type { Origin } from './withhold.ts';
import { describeHandler, describeSteps, sensitiveEntries } from './steps.ts';
import { agentEvents, agentResources, agentTools, byUseOf, egressOrigins, reachableOrigins, sensitivity } from './surface.ts';
import type { ByUse } from './surface.ts';
import { MAX_NAME_TEXT, author, cat, count, durationWords, everyWords, isNameShaped, joinList, line, lit, nm, num, rateWords, t, words } from './text.ts';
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
  asset: 62,
  capabilityOther: 65,
  codeOther: 66,
  role: 70,
  type: 80,
  uses: 85,
  meta: 90,
  localization: 92,
  extension: 95,
};

function esc(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function ptr(...tokens: (string | number)[]): string {
  return tokens.map((tk) => `/${esc(String(tk))}`).join('');
}

/** A text whose first letter is a capital: a sentence that starts with a name of a section. */
function capital(text: Text): Text {
  const first = text[0];
  if (first === undefined || first.type !== 'text' || first.text.length === 0) return text;
  return [{ ...first, text: first.text[0]!.toUpperCase() + first.text.slice(1) }, ...text.slice(1)];
}

/** Every declared section, in order, with what makes it the same section in another version of the definition, and the group it is in. */
function navSections(entries: unknown[]): { section: Obj; pointer: string; id: string; group: string | null; groupEntry: Obj | null }[] {
  return declaredSections(entries).map((d) => {
    const groupEntry = d.group === null ? null : (entries[Number(d.group.split('/').pop())] as Obj);
    const each = own(d.section, 'each');
    const id = JSON.stringify([own(d.section, 'view') ?? null, own(each, 'in') ?? null, own(d.section, 'with') ?? null]);
    return { section: d.section, pointer: d.pointer, id, group: groupEntry === null ? null : JSON.stringify(own(groupEntry, 'group') ?? null), groupEntry };
  });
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
  facts: Resolved;
}

/** What a request amounts to once its contract is resolved: what the approver would be shown. */
interface Resolved {
  /** False when the contract did not resolve. */
  known: boolean;
  /** Whether it is given by use, and on which catalog's word. */
  byUse: ByUse | undefined;
  /** 0 low, 1 medium, 2 high, 3 not stated. */
  sensitivity: number;
  /** Operations covered, after `operations`, with their effects. */
  operations: Map<string, string>;
  events: Set<string>;
  traits: Set<string>;
  pricing: string | undefined;
  /** The pricing terms, when the contract states any. */
  terms: string | undefined;
}

const SENSITIVITY = ['low', 'medium', 'high', 'not stated'];

function resolved(holder: Linked, grant: Obj, request: ManifestRequest): Resolved {
  const out: Resolved = { known: false, byUse: undefined, sensitivity: 0, operations: new Map(), events: new Set(), traits: new Set(), pricing: undefined, terms: undefined };
  if (request.kind !== 'capability') return out;
  const match = capabilityContract(holder, request.capability ?? '');
  if (match === undefined) return out;
  out.known = true;
  const scopes = (request.scopes ?? []).map((sc) => sc.name);
  out.byUse = byUseOf(match, scopes);
  for (const sc of request.scopes ?? []) out.sensitivity = Math.max(out.sensitivity, sc.sensitivity === undefined ? 3 : SENSITIVITY.indexOf(sc.sensitivity));
  const iface = match.contract.interface as unknown as Obj;
  for (const [name, op] of entriesOf(own(iface, 'operations'))) {
    if (scopes.includes(asString(own(op, 'scope')) ?? '') && (request.operations === undefined || request.operations.includes(name))) out.operations.set(name, asString(own(op, 'effect')) ?? 'unknown');
  }
  for (const [name, ev] of entriesOf(own(iface, 'events'))) {
    if (scopes.includes(asString(own(ev, 'scope')) ?? '') && (request.operations === undefined || request.operations.includes(name))) out.events.add(name);
  }
  for (const trait of strings(own(iface, 'traits'))) out.traits.add(trait);
  const pricing = own(own(match.contract, 'distribution'), 'pricing');
  const model = asString(own(pricing, 'model'));
  if (model !== undefined) out.pricing = model;
  out.terms = asString(own(pricing, 'terms'));
  void grant;
  return out;
}

function requests(linked: Linked): Map<string, Request> {
  const out = new Map<string, Request>();
  for (const [name, g] of entriesOf(own(linked.definition, 'grants'))) {
    if (!isObject(g)) continue;
    const request = requestOf(linked, name, g, undefined, undefined);
    out.set(`/${name}`, { key: `/${name}`, request, declined: false, pointer: ptr('grants', name), title: [nm(name)], path: [], facts: resolved(linked, g, request) });
  }
  for (const pg of partGrants(linked)) {
    const adjust = mergedAdjustment(pg);
    const key = `${pg.path.join('/')}/${pg.name}`;
    const request = requestOf(pg.holder, pg.name, pg.grant, pg.path, adjust);
    out.set(key, {
      key,
      request,
      facts: resolved(pg.holder, pg.grant, request),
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
  private readonly sensitiveBefore: ReadonlySet<string>;
  private readonly sensitiveAfter: ReadonlySet<string>;
  private readonly beforeEntries: Map<string, Entry>;
  private readonly afterEntries: Map<string, Entry>;
  private readonly out: (Change & { order: number })[] = [];
  private order = 0;

  /** How many parts deep this comparison is: an included app is compared as its own definition, without its permissions and outside effects, which the including app's comparison covers. */
  private readonly depth: number;

  constructor(before: Linked, after: Linked, depth = 0) {
    this.depth = depth;
    this.before = before;
    this.after = after;
    this.b = (isObject(before.definition) ? before.definition : {}) as unknown as Obj;
    this.a = (isObject(after.definition) ? after.definition : {}) as unknown as Obj;
    // A value sensitive in either version is withheld from both, so a summary never shows it on the side where it was not marked.
    this.withheld = new Set([...sensitiveEntries(before), ...sensitiveEntries(after)]);
    this.sensitiveBefore = sensitivity(before).sensitive;
    this.sensitiveAfter = sensitivity(after).sensitive;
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

  /** Every change, unsorted. */
  collect(): (Change & { order: number })[] {
    if (this.depth === 0) this.grants();
    this.capabilities();
    if (this.depth === 0) this.egress();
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
    this.localization();
    this.extensions();
    this.assets();
    if (this.depth === 0) this.outside(this.before, this.after, [], undefined, 0);
    this.remote();
    return this.out;
  }

  run(): ChangeExplanation {
    this.collect();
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
    const opWords = (ops: string[]): Text => joinList(ops.map((o) => [t(isNameShaped(o) ? words(o) : o)]));
    if (br.operations !== undefined && ar.operations === undefined) {
      widens = true;
      changed = true;
      details.push(line(cat('It is no longer limited to ', opWords(br.operations), ': it now covers every operation and event of its scopes.'), a.pointer, 'operations'));
    } else if (br.operations === undefined && ar.operations !== undefined) {
      changed = true;
      details.push(line(cat('It is now limited to ', opWords(ar.operations), '.'), `${a.pointer}/operations`, 'operations'));
    } else if (br.operations !== undefined && ar.operations !== undefined) {
      const more = ar.operations.filter((o) => !br.operations!.includes(o));
      const fewer = br.operations.filter((o) => !ar.operations!.includes(o));
      if (more.length > 0) {
        widens = true;
        changed = true;
        details.push(line(cat('It now also covers ', opWords(more), '.'), `${a.pointer}/operations`, 'operations'));
      }
      if (fewer.length > 0) {
        changed = true;
        details.push(line(cat('It no longer covers ', opWords(fewer), '.'), `${a.pointer}/operations`, 'operations'));
      }
    }
    if (br.personal !== ar.personal) {
      changed = true;
      // One answer from the owner now covers everyone who uses the app, where each person used to answer for themselves.
      if (br.personal && !ar.personal) widens = true;
      details.push(line([t(ar.personal ? 'It is now answered by each person for themselves.' : 'It is now answered by the app’s owner for everyone who uses this copy of the app.')], a.pointer, 'answeredBy'));
    }
    // A granted scope whose description changed may now be shown to approvers as covering more, so it counts as possibly wider.
    for (const sc of ar.scopes ?? []) {
      const old = (br.scopes ?? []).find((x) => x.name === sc.name);
      if (old === undefined || old.description === sc.description) continue;
      widens = true;
      changed = true;
      const ba = this.beforeAfter('Its description', [old.description === undefined ? t('nothing') : author(old.description, `${b.pointer}/scopes`)], [sc.description === undefined ? t('nothing') : author(sc.description, `${a.pointer}/scopes`)], `${a.pointer}/scopes`);
      details.push(line(cat('The scope ', lit(sc.name), ' is now described differently.'), `${a.pointer}/scopes`, 'scope', ba.children));
    }
    // What the contract makes of the request: the same words can come to mean more when the catalog changes.
    const bf = b.facts;
    const af = a.facts;
    if (bf.known && af.known) {
      // Only the core catalog's mark holds on every host; another catalog's holds only where the host trusts that catalog.
      const bu = bf.byUse;
      const au = af.byUse;
      if (au !== undefined && (bu === undefined || (bu.core === false && (au.core || au.catalog !== bu.catalog)))) {
        widens = true;
        changed = true;
        details.push(line(au.core
          ? [t('Nobody is asked for this any more: its contract now says its scopes are given by use, so the person’s own act each time is taken as the answer.')]
          : cat('A host that trusts the catalog ', lit(au.catalog), ' no longer asks for this: its contract now says its scopes are given by use, so there the person’s own act each time is taken as the answer. Any other host still asks for it.'), a.pointer, 'answeredBy'));
      } else if (bu !== undefined && au === undefined) {
        changed = true;
        details.push(line([t('It is now asked: its contract no longer says its scopes are given by use.')], a.pointer, 'answeredBy'));
      } else if (bu?.core === true && au?.core === false) {
        changed = true;
        details.push(line(cat('It may now be asked: its contract is no longer in the core catalog, so only a host that trusts the catalog ', lit(au.catalog), ' leaves it unasked, and any other host asks for it.'), a.pointer, 'answeredBy'));
      }
      if (af.sensitivity > bf.sensitivity) {
        widens = true;
        changed = true;
        details.push(line([t(`What it covers is now rated ${SENSITIVITY[af.sensitivity]} sensitivity, where it was ${SENSITIVITY[bf.sensitivity]}.`)], `${a.pointer}/scopes`, 'scope'));
      }
      for (const [op, effect] of af.operations) {
        const was = bf.operations.get(op);
        if (was === effect) continue;
        widens = true;
        changed = true;
        const what = effect === 'read' ? 'which only reads' : effect === 'write' ? 'which changes data the service holds' : effect === 'external' ? 'which acts outside the app' : 'whose effect its contract does not state';
        details.push(line(cat(was === undefined ? 'It now also covers the operation ' : 'It now covers the operation ', [t(isNameShaped(op) ? words(op) : op)], `, ${what}.`), `${a.pointer}/scopes`, 'covers'));
      }
      for (const ev of af.events) {
        if (bf.events.has(ev)) continue;
        widens = true;
        changed = true;
        details.push(line(cat('It now also lets the app be told about the event ', [t(isNameShaped(ev) ? words(ev) : ev)], '.'), `${a.pointer}/scopes`, 'covers'));
      }
      for (const trait of af.traits) {
        if (bf.traits.has(trait)) continue;
        widens = trait !== 'personal' ? true : widens;
        changed = true;
        details.push(line([t(`Its service now has the ${trait} trait${trait === 'background' ? ', so holding it lets the app run while nobody has it open' : trait === 'egress' ? ', so holding it can let the app load content from the web' : ''}.`)], a.pointer, 'trait'));
      }
      const charges = (model: string | undefined): boolean => model === 'paid' || model === 'metered';
      if (af.pricing !== bf.pricing) {
        changed = true;
        // A provider that may charge, and above all one that charges by use, can cost more than before.
        if ((charges(af.pricing) && !charges(bf.pricing)) || (af.pricing === 'metered' && bf.pricing !== 'metered')) widens = true;
        details.push(line([t(charges(af.pricing) ? `Its service is now marked ${af.pricing}: using it may cost money${bf.pricing !== undefined ? ` (it was marked ${bf.pricing})` : ''}.` : `Its service is now marked ${af.pricing ?? 'with no pricing'}${bf.pricing !== undefined ? `, where it was marked ${bf.pricing}` : ''}.`)], a.pointer, 'cost'));
      } else if (af.terms !== bf.terms && charges(af.pricing)) {
        changed = true;
        details.push(this.beforeAfter('The pricing terms of its service', [bf.terms === undefined ? t('none stated') : lit(bf.terms)], [af.terms === undefined ? t('none stated') : lit(af.terms)], a.pointer));
      }
    } else if (bf.known !== af.known) {
      changed = true;
      if (!af.known) widens = true;
      details.push(line([t(af.known ? 'Its contract can now be found.' : 'Its contract can no longer be found, so what it covers cannot be examined.')], a.pointer, 'contract'));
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
      // A required request must be answered before the app opens, so turning one required asks more of the person.
      if (ar.required) widens = true;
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

  /** Every origin the app can reach, keyed by origin (or by where it is configured), with whether it can send there. */
  private origins(linked: Linked): Map<string, { pointer: string; sends: boolean }> {
    const out = new Map<string, { pointer: string; sends: boolean }>();
    for (const o of reachableOrigins(linked)) {
      const key = o.origin ?? `${o.part.join('/')}/${o.capability}: ${JSON.stringify(o.configured ?? null)}`;
      const found = out.get(key);
      if (found !== undefined) found.sends = found.sends || o.sends;
      else out.set(key, { pointer: o.pointer, sends: o.sends });
    }
    return out;
  }

  private egress(): void {
    const b = this.origins(this.before);
    const a = this.origins(this.after);
    const name = (origin: string): Text => (/^https?:\/\//.test(origin) ? [lit(origin)] : [t('a web origin that is set when the app loads')]);
    for (const [origin, { pointer, sends }] of a) {
      const old = b.get(origin);
      if (old === undefined) {
        this.add('added', 'network', pointer, RANK.egress, cat(sends ? 'It can now send data to a new web origin: ' : 'It can now read or load content from a new web origin: ', name(origin), '.'), [], true, true);
      } else if (sends && !old.sends) {
        this.add('changed', 'network', pointer, RANK.egress, cat('It can now send data to ', name(origin), ', where before it could only read from it.'), [], true, true);
      } else if (!sends && old.sends) {
        this.add('changed', 'network', pointer, RANK.egress, cat('It can now only read from ', name(origin), ', where before it could send data there.'), [], true, false);
      }
    }
    for (const [origin, { pointer }] of b) {
      if (a.has(origin)) continue;
      this.add('removed', 'network', pointer, RANK.egress, cat('It no longer reaches ', name(origin), '.'), [], true, false);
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
      if (!confirms(own(action, 'confirm'))) details.push(line([t('It does not ask a person to confirm.')], ptr('actions', name), 'confirm'));
      details.push(...(this.afterEntries.get(`action:${ptr('actions', name)}`)?.lines.filter((l) => l.topic === 'guard') ?? []));
      this.add('added', 'surfaces', name.includes('.') ? '/surfaces/agent/tools' : ptr('actions', name), RANK.tool, cat('Agents can now call the action ', nm(name), '.'), details, true, true);
    }
    for (const name of bt) if (!at.includes(name)) this.add('removed', 'surfaces', '/surfaces/agent', RANK.tool, cat('Agents can no longer call the action ', nm(name), '.'), [], true, false);
    const br = agentResources(this.before);
    const ar = agentResources(this.after);
    for (const name of ar) {
      if (br.includes(name)) continue;
      const sensitive = this.sensitiveAfter.has(name);
      this.add('added', 'surfaces', name.includes('.') ? '/surfaces/agent/resources' : ptr('state', name), RANK.exposure, cat('Agents can now read ', nm(name), sensitive ? ', which is sensitive.' : '.'), [], true, true);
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

  /**
   * Control props that load content from the web, each control resolved
   * against the catalog of its own version: a catalog update can make a prop
   * the definition already uses fetch from the network. A prop can load only
   * while the app holds a grant that permits loading from the web: without
   * one a host makes no such request whatever the prop names, so nothing is
   * reported, and with the first such grant every prop that can load is.
   */
  private remote(): void {
    const sites = (linked: Linked): Map<string, { view: string; control: string; prop: string; value: unknown; pointer: string }> => {
      const out = new Map<string, { view: string; control: string; prop: string; value: unknown; pointer: string }>();
      try {
        walkDefinition(linked, {
          node: (node, pointer, ctx) => {
            if (ctx.view === undefined || !Object.hasOwn(node, 'control')) return;
            const ref = asString(node['control']) ?? '';
            const props = own(own(contract(linked, ref)?.contract, 'interface'), 'props');
            for (const [prop, value] of entriesOf(node['props'])) {
              if (own(own(props, prop), 'remote') === true) out.set(`${pointer}${S}${prop}`, { view: ctx.view, control: ref, prop, value, pointer: `${pointer}/props/${prop.replace(/~/g, '~0').replace(/\//g, '~1')}` });
            }
          },
        });
      } catch {
        // A malformed definition is compared as far as the walk got.
      }
      return out;
    };
    if (egressOrigins(this.after).length === 0) return;
    const could = egressOrigins(this.before).length > 0;
    const before = sites(this.before);
    for (const [key, site] of sites(this.after)) {
      if (could && before.has(key)) continue;
      // A value that names only pictures the app carries loads nothing from the web.
      if (namesOnlyAssets(site.value)) continue;
      const origin = staticOrigin(site.value);
      const reads = this.readsWithheld(site.value);
      this.add('added', 'surfaces', site.pointer, RANK.outside, cat(
        'The screen ', nm(site.view), ' now loads content from the web for its ', controlName(site.control), ' control (the ', nm(site.prop), ' prop), ',
        origin !== undefined ? cat('from ', lit(origin)) : [t('from wherever its value points, within the origins the app may load content from')],
        '.', reads.length > 0 ? cat(' The address it loads is made from sensitive values (', joinList(reads.map((r) => [nm(r)])), '), which the origin then receives.') : [],
      ), [], false, false, true);
    }
  }

  /** The sensitive entries a dynamic value reads. */
  private readsWithheld(value: unknown): string[] {
    const out: string[] = [];
    try {
      for (const { source } of valueExpressions(value)) {
        for (const ref of references(parse(source))) if (ref[0] === 'state' && ref[1] !== undefined && this.withheld.has(ref[1]) && !out.includes(ref[1])) out.push(ref[1]);
      }
    } catch {
      return out;
    }
    return out;
  }

  private callDetails(linked: Linked, site: CallSite, label: string): Line {
    const action = site.action;
    const ctx = action !== undefined
      ? { linked, sensitive: this.withheld, input: 'action' as const, inputFields: own(own(own(linked.definition, 'actions'), action), 'input') as never, origin: { kind: 'action' as const, name: action } }
      : { linked, sensitive: this.withheld, event: 'payload' as const, origin: originOfPointer(site.owner) };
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
        const i = remaining.findIndex((x) => x.ref === a.ref && same(x.with, a.with) && same(x.step['once'], a.step['once']));
        if (i >= 0) remaining.splice(i, 1);
        else unmatched.push(a);
      }
      for (const u of unmatched) {
        let i = remaining.findIndex((x) => x.ref === u.ref && same(x.with, u.with));
        if (i < 0) i = remaining.findIndex((x) => x.ref === u.ref);
        if (i < 0 && remaining.length > 0) i = 0;
        const prev = i >= 0 ? remaining.splice(i, 1)[0] : undefined;
        const { call, effect } = effectWords(after, u.ref);
        let text: Text;
        if (prev === undefined) text = cat(prefix, u.label, ' now calls ', call, effect, '.');
        else if (prev.ref !== u.ref) text = cat(prefix, u.label, ' now calls ', call, ' instead of ', effectWords(before, prev.ref).call, effect, '.');
        else if (same(prev.with, u.with) && u.step['once'] === undefined) text = cat(prefix, u.label, ' calls ', call, effect, ' without its key for taking effect only once, so a retry can repeat the effect.');
        else if (same(prev.with, u.with)) text = cat(prefix, u.label, ' calls ', call, effect, prev.step['once'] === undefined ? ' with a new key for taking effect only once.' : ' with a different key for taking effect only once.');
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
      if (prev === undefined) {
        text = cat(prefix, 'the value ', nm(s.entry), ' is now fetched by asking ', call, effect, '.');
        const every = asString(own(s.source['refresh'], 'every'));
        if (every !== undefined) this.add('added', 'state', pointer ?? `${s.pointer}/refresh/every`, RANK.outside, cat(prefix, 'the value ', nm(s.entry), ` is fetched again on its own ${everyWords(every) ?? 'at a set interval'}.`), [], true, true);
      }
      else {
        const reasons: Text[] = [];
        if (!same(prev.source['call'], s.source['call'])) reasons.push([t('a different operation')]);
        if (!same(prev.source['with'], s.source['with'])) reasons.push([t('different inputs')]);
        if (!same(prev.source['refresh'], s.source['refresh'])) reasons.push([t('at different times')]);
        if (!same(prev.source['when'], s.source['when'])) reasons.push([t(s.source['when'] === undefined ? 'no longer only while a condition holds' : 'under a different condition')]);
        if (!same(prev.source['pages'], s.source['pages'])) reasons.push([t(`up to ${num(pagesOf(s.source))} ${pagesOf(s.source) === 1 ? 'page' : 'pages'} instead of ${num(pagesOf(prev.source))}`)]);
        if (reasons.length === 0) continue;
        text = cat(prefix, 'the value ', nm(s.entry), ' is now fetched differently (', joinList(reasons), '): it asks ', call, effect, '.');
        const be = asString(own(prev.source['refresh'], 'every'));
        const ae = asString(own(s.source['refresh'], 'every'));
        if (ae !== undefined && (be === undefined || (seconds(ae) ?? 0) < (seconds(be) ?? 0))) {
          this.add('changed', 'state', pointer ?? `${s.pointer}/refresh/every`, RANK.outside, cat(prefix, 'the value ', nm(s.entry), ` is now fetched again on its own ${everyWords(ae) ?? 'at a set interval'}`, be === undefined ? '.' : `, more often than ${everyWords(be) ?? 'before'}.`), [], true, true);
        }
        // Reading more pages reads more of the service's data each time; reading without a condition reads it more often.
        if (pagesOf(s.source) > pagesOf(prev.source) || (prev.source['when'] !== undefined && s.source['when'] === undefined)) {
          this.add('changed', 'state', pointer ?? `${s.pointer}/${pagesOf(s.source) > pagesOf(prev.source) ? 'pages' : 'when'}`, RANK.outside, cat(prefix, 'the value ', nm(s.entry), pagesOf(s.source) > pagesOf(prev.source) ? ` now reads up to ${num(pagesOf(s.source))} pages of results each time, more than the ${num(pagesOf(prev.source))} it read before.` : ' is now fetched whatever the condition it used to wait for.'), [], true, true);
        }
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
      if (confirms(own(old, 'confirm')) && !confirms(own(action, 'confirm'))) {
        this.add('changed', 'actions', p, RANK.confirm, cat('The action ', nm(name), ' no longer asks a person to confirm before it runs.'), [], true, true);
      } else if (!confirms(own(old, 'confirm')) && confirms(own(action, 'confirm'))) {
        this.add('changed', 'actions', `${p}/confirm`, RANK.confirm, cat('The action ', nm(name), ' now asks a person to confirm before it runs.'), [], true, false);
      }
      this.requirements(name, old, action);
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
      // What it says once it has been done: words for whoever started it, not a change of what it may do.
      if (!same(own(old, 'done'), own(action, 'done'))) {
        if (own(own(action, 'done'), 'message') === undefined) aspects.push(line([t('It no longer says anything once it has been done.')], p, 'done'));
        else {
          const head = own(own(old, 'done'), 'message') === undefined ? 'It now says something once it has been done. ' : 'What it says once it has been done changed. ';
          aspects.push(...this.entryLines('after', 'action', p).filter((l) => l.topic === 'done').map((l) => line(cat(head, l.text), l.pointer, 'done')));
        }
      }
      if (confirms(own(old, 'confirm')) && confirms(own(action, 'confirm')) && !same(own(old, 'confirm'), own(action, 'confirm'))) {
        aspects.push(...this.entryLines('after', 'action', p).filter((l) => l.topic === 'confirm').map((l) => line(cat('The confirmation changed. ', l.text), l.pointer, 'confirm')));
      }
      if (!same(own(old, 'steps'), own(action, 'steps'))) this.stepGuards(cat('the action ', nm(name)), own(old, 'steps'), own(action, 'steps'), `${p}/steps`, false, []);
      if (!same(own(old, 'steps'), own(action, 'steps'))) aspects.push(...this.stepsChange(own(old, 'steps'), own(action, 'steps'), `${p}/steps`, { input: 'action', inputFields: own(old, 'input') as never, origin: { kind: 'action', name } }, { input: 'action', inputFields: inputs, origin: { kind: 'action', name } }));
      if (aspects.length > 0) this.add('changed', 'actions', p, RANK.action, cat('The action ', nm(name), ' changed.'), aspects);
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'actions', ptr('actions', name), RANK.action, cat('The action ', nm(name), ' was removed.'));
  }

  /**
   * The `require` entries of an action. A condition that is no longer
   * required, or that changed, loosens what the action checks; a new one
   * tightens it. A changed message alone is not a change of permission.
   */
  private requirements(name: string, old: unknown, action: unknown): void {
    const p = ptr('actions', name);
    const before = asArray(own(old, 'require'));
    const after = asArray(own(action, 'require'));
    const thatOf = (r: unknown): string => (typeof own(r, 'that') === 'string' ? (own(r, 'that') as string) : JSON.stringify(own(r, 'that') ?? null));
    const bThat = before.map(thatOf);
    const aThat = after.map(thatOf);
    const bctx = { linked: this.before, input: 'action' as const, inputFields: own(old, 'input') as never };
    const actx = { linked: this.after, input: 'action' as const, inputFields: own(action, 'input') as never };
    const removed = before.filter((_, i) => !aThat.includes(bThat[i]!));
    const added = after.map((r, i) => ({ r, i })).filter(({ i }) => !bThat.includes(aThat[i]!));
    if (removed.length > 0) {
      this.add('changed', 'actions', p, RANK.guard, cat('The action ', nm(name), removed.length === 1 ? ' no longer requires something it used to check before it runs.' : ` no longer requires ${num(removed.length)} things it used to check before it runs.`),
        removed.map((r) => line(cat('It used to require that ', this.expr(own(r, 'that'), bctx), '.'), undefined, 'before')), true, true);
    }
    if (added.length > 0) {
      this.add('changed', 'actions', `${p}/require`, RANK.guard, cat('The action ', nm(name), added.length === 1 ? ' now requires something more before it runs.' : ` now requires ${num(added.length)} more things before it runs.`),
        added.map(({ r, i }) => line(cat('It requires that ', this.expr(own(r, 'that'), actx), '.'), ptr('actions', name, 'require', i), 'after')), true, false);
    }
    const reordered = removed.length === 0 && added.length === 0 && !same(bThat, aThat);
    const messages = after.some((r, i) => { const j = bThat.indexOf(aThat[i]!); return j >= 0 && !same(own(before[j], 'message'), own(r, 'message')); });
    if (reordered || messages) {
      this.add('changed', 'actions', `${p}/require`, RANK.action, cat('What the action ', nm(name), ' says when it refuses changed.'), this.entryLines('after', 'action', p).filter((l) => l.topic === 'require'));
    }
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
      const every = repeating(rule);
      if (old === undefined) {
        if (every !== undefined) this.add('added', 'rules', p, RANK.guard, cat('A new rule repeats on its own: ', nm(name), `, ${everyWords(every) ?? 'at a set interval'}.`), this.entryLines('after', 'rule', p), true, true);
        else this.add('added', 'rules', p, RANK.rule, cat('A new rule acts on its own: ', nm(name), '.'), this.entryLines('after', 'rule', p));
        continue;
      }
      const was = repeating(old);
      if (every !== undefined && (was === undefined || (seconds(every) ?? 0) < (seconds(was) ?? 0))) {
        this.add('changed', 'rules', `${p}/when`, RANK.guard, cat('The rule ', nm(name), ` now repeats on its own ${everyWords(every) ?? 'at a set interval'}`, was === undefined ? '.' : `, more often than ${everyWords(was) ?? 'before'}.`), [], true, true);
      }
      const fg = (r: unknown): boolean => own(own(r, 'when'), 'foreground') === true;
      if (every !== undefined && was !== undefined && fg(old) && !fg(rule)) {
        this.add('changed', 'rules', `${p}/when`, RANK.guard, cat('The rule ', nm(name), ' no longer says it runs only while someone has the app open, so it can run unattended where the app may run in the background.'), [], true, true);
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

  private transitionDetails(tr: unknown, pointer: string): Line[] {
    const out: Line[] = [];
    const cond = own(tr, 'if');
    const allow = own(tr, 'allow');
    if (typeof cond === 'string') out.push(line(cat('It is taken only if ', this.expr(cond, { linked: this.after, event: 'payload' }), '.'), `${pointer}/if`, 'condition'));
    out.push(typeof allow === 'string' ? line(cat('It is allowed only when ', this.expr(allow, { linked: this.after, event: 'payload' }), '.'), `${pointer}/allow`, 'guard') : line([t('There is no check on who may make it.')], pointer, 'guard'));
    return out;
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
      const process = cat('the ', nm(name), ' process');
      if (!same(own(old, 'over'), own(flow, 'over'))) {
        // Which list the process runs over, how its entries are told apart and where their stage is kept decide what its checks protect.
        this.add('changed', 'flows', `${p}/over`, RANK.guard, cat('What ', process, ' runs over changed: ', own(flow, 'over') === undefined ? 'it is now one process for the whole app' : own(old, 'over') === undefined ? 'it now runs once for each entry of a list' : 'its list, the field that tells entries apart or the field that holds their stage is different', ', so the moves and their checks now apply to different data.'), [], true, true);
      }
      const bInitial = asString(own(old, 'initial'));
      const aInitial = asString(own(flow, 'initial'));
      if (bInitial !== aInitial) {
        // Starting further along skips the checks of every move in between.
        this.add('changed', 'flows', `${p}/initial`, RANK.guard, cat('New entries of ', process, ' now start at the stage ', nm(aInitial ?? ''), ' instead of ', nm(bInitial ?? ''), ', without passing the moves and checks in between.'), [], true, true);
      }
      const oldStates = own(old, 'states');
      for (const [stage, st] of entriesOf(own(flow, 'states'))) {
        const ost = own(oldStates, stage);
        const isNew = ost === undefined;
        for (const [event, trs] of entriesOf(own(st, 'on'))) {
          const list = Array.isArray(trs) ? trs : [trs];
          const oldTrs = own(own(ost, 'on'), event);
          const oldList = Array.isArray(oldTrs) ? oldTrs : oldTrs === undefined ? [] : [oldTrs];
          list.forEach((tr, i) => {
            const tp = Array.isArray(trs) ? ptr('flows', name, 'states', stage, 'on', event, i) : ptr('flows', name, 'states', stage, 'on', event);
            this.compareMove(name, stage, event, oldList[i], tr, tp, isNew);
          });
          for (let i = list.length; i < oldList.length; i++) {
            this.add('removed', 'flows', ptr('flows', name, 'states', stage, 'on'), RANK.guard, cat('A move on ', nm(event), ' from ', nm(stage), ' in ', process, ' was removed.'), [], true, false);
          }
        }
        for (const [event] of entriesOf(own(ost, 'on'))) {
          if (own(own(st, 'on'), event) !== undefined) continue;
          this.add('removed', 'flows', ptr('flows', name, 'states', stage, 'on'), RANK.guard, cat('The moves on ', nm(event), ' from ', nm(stage), ' in ', process, ' were removed.'), [], true, false);
        }
        this.compareTimers(name, stage, own(ost, 'after'), own(st, 'after'));
        for (const [key, words_] of [['enter', 'arriving at '], ['exit', 'leaving ']] as const) {
          if (same(own(ost, key), own(st, key))) continue;
          const where = cat(words_, 'the stage ', nm(stage), ' of the ', nm(name), ' process');
          this.stepGuards(where, own(ost, key), own(st, key), ptr('flows', name, 'states', stage, key), true, cat('What happens on ', where, ' changed.'));
        }
      }
      for (const [stage, ost] of entriesOf(oldStates)) {
        if (own(own(flow, 'states'), stage) !== undefined) continue;
        if (keysOf(own(ost, 'on')).length > 0 || keysOf(own(ost, 'after')).length > 0) this.add('removed', 'flows', `${p}/states`, RANK.guard, cat('The stage ', nm(stage), ' of ', process, ' was removed, with its moves.'), [], true, false);
      }
      const details: Line[] = [];
      const bs = keysOf(oldStates);
      const as = keysOf(own(flow, 'states'));
      for (const s of as) if (!bs.includes(s)) details.push(line(cat('A new stage: ', nm(s), '.'), ptr('flows', name, 'states', s), 'stage'));
      for (const s of bs) if (!as.includes(s)) details.push(line(cat('The stage ', nm(s), ' was removed.'), `${p}/states`, 'stage'));
      details.push(line([t('Now:')], p, 'after', this.entryLines('after', 'flow', p)));
      this.add('changed', 'flows', p, RANK.flow, cat('The ', nm(name), ' process changed.'), details);
    }
    for (const [name] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'flows', ptr('flows', name), RANK.flow, cat('The ', nm(name), ' process was removed.'));
  }

  /**
   * Two versions of a list of steps. A `fail` the old steps held, under
   * conditions the new steps do not repeat exactly, was a check that could
   * refuse; losing or changing it is reported as possibly wider. In a flow
   * move or a stage's `enter` or `exit`, running an action, calling a
   * capability, sending to a flow or raising an event the old steps did not
   * is wider too. Any other change is named with where it happened.
   */
  private stepGuards(where: Text, before: unknown, after: unknown, pointer: string, flow: boolean, neutral: Text): void {
    const b = stepFacts(before);
    const a = stepFacts(after);
    const lost = [...b.fails].filter((x) => !a.fails.has(x));
    const gained = flow ? [...a.effects].filter((x) => !b.effects.has(x)) : [];
    const subject = lowerFirst(where);
    if (lost.length > 0) {
      this.add('changed', flow ? 'flows' : 'actions', pointer, RANK.guard, cat('A check that could refuse ', subject, ' was removed or changed: its steps no longer stop with the same error under the same conditions.'), [], true, true);
    }
    const added = [...a.fails].filter((x) => !b.fails.has(x));
    if (lost.length === 0 && added.length > 0) {
      this.add('changed', flow ? 'flows' : 'actions', pointer, RANK.guard, cat('A new check can refuse ', subject, ': its steps now stop with an error under conditions they did not before.'), [], true, false);
    }
    if (gained.length > 0) {
      this.add('changed', 'flows', pointer, RANK.guard, cat(capitalized(where), ' now also ', joinList(gained.map(effectWord)), '.'), [], true, true);
    }
    if (flow && lost.length === 0 && gained.length === 0 && added.length === 0) {
      this.add('changed', 'flows', pointer, RANK.flow, neutral, [
        line([t('Before:')], undefined, 'before', describeSteps(before, pointer, { linked: this.before, sensitive: this.withheld, event: 'payload', origin: originOfPointer(pointer) })),
        line([t('Now:')], pointer, 'after', describeSteps(after, pointer, { linked: this.after, sensitive: this.withheld, event: 'payload', origin: originOfPointer(pointer) })),
      ]);
    }
  }

  /** One move a flow event causes, compared with the move at the same place before. */
  private compareMove(flow: string, stage: string, event: string, prev: unknown, tr: unknown, tp: string, newStage: boolean): void {
    const move = cat('move on ', nm(event), ' from ', nm(stage), ' in the ', nm(flow), ' process');
    if (prev === undefined) {
      const text = newStage
        ? cat('There is a new move on ', nm(event), ' from the new stage ', nm(stage), ' in the ', nm(flow), ' process, to ', nm(asString(own(tr, 'to')) ?? ''), '.')
        : cat('There is a new ', move, ', to ', nm(asString(own(tr, 'to')) ?? ''), '.');
      this.add('added', 'flows', tp, RANK.guard, text, this.transitionDetails(tr, tp), true, true);
      return;
    }
    const bto = own(prev, 'to');
    const ato = own(tr, 'to');
    const bif = own(prev, 'if');
    const aif = own(tr, 'if');
    if (bto !== ato || bif !== aif) {
      // Which move is taken decides which checks and stages a request passes through.
      const parts: Line[] = [];
      if (bto !== ato) parts.push(this.beforeAfter('Where it leads', [nm(asString(bto) ?? '')], [nm(asString(ato) ?? '')], `${tp}/to`));
      if (bif !== aif) parts.push(this.beforeAfter('When it is taken', bif === undefined ? [t('always')] : cat('only if ', this.expr(bif, { linked: this.before, event: 'payload' })), aif === undefined ? [t('always')] : cat('only if ', this.expr(aif, { linked: this.after, event: 'payload' })), `${tp}/if`));
      this.add('changed', 'flows', tp, RANK.guard, cat('Which way the ', move, ' goes changed.'), parts, true, true);
    }
    if (!same(own(prev, 'do'), own(tr, 'do'))) this.stepGuards(cat('the ', move), own(prev, 'do'), own(tr, 'do'), `${tp}/do`, true, cat('What happens in the ', move, ' changed.'));
    const ba = own(prev, 'allow');
    const aa = own(tr, 'allow');
    if (same(ba, aa)) return;
    const where = cat('the ', move);
    const ctx = { linked: this.after, event: 'payload' as const };
    if (aa === undefined) this.add('changed', 'flows', tp, RANK.guard, cat('The check on ', where, ' was removed.'), [line(cat('It used to be allowed only when ', this.expr(ba, { linked: this.before, event: 'payload' }), '.'), undefined, 'before')], true, true);
    else if (ba === undefined) this.add('changed', 'flows', `${tp}/allow`, RANK.guard, cat(where, ' now has a check: only when ', this.expr(aa, ctx), '.'), [], true, false);
    else this.add('changed', 'flows', `${tp}/allow`, RANK.guard, cat('The check on ', where, ' changed.'), [this.beforeAfter('Who may make it', cat('only when ', this.expr(ba, { linked: this.before, event: 'payload' })), cat('only when ', this.expr(aa, ctx)), `${tp}/allow`)], true, true);
  }

  /**
   * The timed moves of one stage. A timed move is made by the app itself,
   * with no check on who makes it, so a new one, a shorter one or one that
   * leads elsewhere lets the app move things on by itself.
   */
  private compareTimers(flow: string, stage: string, before: unknown, after: unknown): void {
    const process = cat('the ', nm(flow), ' process');
    const used = new Set<string>();
    const wait = (d: string): Text => [t(durationWords(d) ?? d)];
    for (const [duration, tr] of entriesOf(after)) {
      const tp = ptr('flows', flow, 'states', stage, 'after', duration);
      const to = asString(own(tr, 'to')) ?? '';
      let prevKey: string | undefined = own(before, duration) !== undefined ? duration : undefined;
      if (prevKey === undefined) prevKey = entriesOf(before).find(([k, x]) => !used.has(k) && own(after, k) === undefined && own(x, 'to') === to)?.[0];
      if (prevKey === undefined) {
        this.add('added', 'flows', tp, RANK.guard, cat('The app can now move ', process, ' on by itself: an entry that stays at the stage ', nm(stage), ' for ', wait(duration), ' moves to ', nm(to), ', with no check on who makes the move.'), [], true, true);
        continue;
      }
      used.add(prevKey);
      const prev = own(before, prevKey);
      const pto = asString(own(prev, 'to')) ?? '';
      if (pto !== to) this.add('changed', 'flows', tp, RANK.guard, cat('The app now moves ', process, ' on by itself from the stage ', nm(stage), ' to ', nm(to), ' instead of ', nm(pto), ', after ', wait(duration), '.'), [], true, true);
      if (prevKey !== duration) {
        const shorter = (seconds(duration) ?? 0) < (seconds(prevKey) ?? 0);
        this.add('changed', 'flows', tp, RANK.guard, cat('The app now moves ', process, ' on by itself from the stage ', nm(stage), ' after ', wait(duration), ' instead of ', wait(prevKey), '.'), [], true, shorter || seconds(duration) === undefined);
      }
    }
    for (const [duration, tr] of entriesOf(before)) {
      if (used.has(duration) || own(after, duration) !== undefined) continue;
      this.add('removed', 'flows', ptr('flows', flow, 'states', stage), RANK.guard, cat('The app no longer moves ', process, ' on by itself from the stage ', nm(stage), ' to ', nm(asString(own(tr, 'to')) ?? ''), ' after ', wait(duration), '.'), [], true, false);
    }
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
      if (this.sensitiveBefore.has(name) && !this.sensitiveAfter.has(name)) {
        this.add('changed', 'state', p, RANK.exposure, cat(nm(name), own(old, 'sensitive') === true ? ' is no longer marked sensitive' : ' is no longer sensitive', ': its value is no longer hidden in audit records, and agents can read it unless the agent surface leaves it out.'), this.entryLines('after', 'state', p).filter((l) => l.topic === 'sensitive'), true, true);
      } else if (!this.sensitiveBefore.has(name) && this.sensitiveAfter.has(name)) {
        this.add('changed', 'state', `${p}/sensitive`, RANK.exposure, cat(nm(name), own(entry, 'sensitive') === true ? ' is now marked sensitive.' : ' is now sensitive.'), this.entryLines('after', 'state', p).filter((l) => l.topic === 'sensitive'), true, false);
      }
      if (own(old, 'internal') === true && own(entry, 'internal') !== true) {
        this.add('changed', 'state', p, RANK.exposure, cat(nm(name), ' is no longer internal: agents can read it unless the agent surface leaves it out, and it can be shared with apps that include this one.'), [], true, true);
      } else if (own(old, 'internal') !== true && own(entry, 'internal') === true) {
        this.add('changed', 'state', `${p}/internal`, RANK.exposure, cat(nm(name), ' is now internal: agents can never read it.'), [], true, false);
      }
      const bscope = asString(own(old, 'scope')) ?? 'user';
      const ascope = asString(own(entry, 'scope')) ?? 'user';
      if (bscope !== ascope && (ascope === 'shared' || bscope === 'shared')) {
        this.add('changed', 'state', `${p}/scope`, RANK.exposure, ascope === 'shared' ? cat(nm(name), ' is now shared: everyone who uses this copy of the app sees and changes one value.') : cat(nm(name), ' is no longer shared with everyone who uses this copy of the app.'), [], true, ascope === 'shared');
      }
      const rest = (e: unknown): Obj => {
        const o: Obj = { ...(isObject(e) ? e : {}) };
        delete o['sensitive'];
        delete o['internal'];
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
      const bl = own(this.before.parts, name) as Linked | undefined;
      const al = own(this.after.parts, name) as Linked | undefined;
      const reference = !same(own(bu, 'id'), own(au, 'id')) || !same(own(bu, 'version'), own(au, 'version')) || (own(au, 'digest') !== undefined && !same(own(bu, 'digest'), own(au, 'digest')));
      if (bl === undefined || al === undefined) {
        // What it would do cannot be examined, so the change is treated as widening.
        if (reference || bl !== al) this.add('changed', 'parts', p, RANK.part, cat('A different version of the included app ', nm(name), ' is used, and it could not be examined because ', bl === undefined && al === undefined ? 'neither version' : al === undefined ? 'the new version' : 'the earlier version', ' could not be found.'), this.entryLines('after', 'part', p).filter((l) => l.topic === 'identity' || l.topic === 'resolved'), true, true);
      } else {
        const itself = !same(comparable(bl.definition), comparable(al.definition));
        if (itself) this.add('changed', 'parts', p, RANK.part, cat(reference ? 'A different version of the included app ' : 'The included app ', nm(name), reference ? ' is used.' : ' resolves to a different definition.'), this.entryLines('after', 'part', p).filter((l) => l.topic === 'identity' || l.topic === 'resolved'), true, false);
        // The part may be the same while a part of it resolves to another definition: that is said within it.
        if ((itself || !samePartsBelow(bl, al)) && this.depth < 8) {
          for (const c of new ChangeWriter(bl, al, this.depth + 1).collect()) {
            this.add(c.kind, c.section, p, c.rank, cat('In the included app ', nm(name), ': ', lowerFirst(c.text)), c.details, c.permission, c.widens, c.outside);
          }
        }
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
    this.navigation();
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
    const ba = own(own(own(this.b, 'surfaces'), 'voice'), 'announce');
    const aa = own(own(own(this.a, 'surfaces'), 'voice'), 'announce');
    if (!same(ba, aa) && (ba !== undefined || aa !== undefined)) {
      this.add('changed', 'surfaces', '/surfaces/voice/announce', RANK.surface, [t('What it says aloud when something happens changed.')], this.entryLines('after', 'voice', '/surfaces/voice').filter((l) => l.topic === 'announce'));
    }
  }

  /**
   * The main sections: sections, repeated sections and groups added,
   * removed, reordered, relabelled, opened with another input, counting
   * something else or offered under another condition. None of these
   * changes what the app may do.
   */
  private navigation(): void {
    const list = (def: Obj): unknown[] => asArray(own(own(own(def, 'surfaces'), 'visual'), 'navigation'));
    const b = list(this.b);
    const a = list(this.a);
    if (same(b, a)) return;
    const p = '/surfaces/visual/navigation';
    const bs = navSections(b);
    const as = navSections(a);
    const details: Line[] = [];
    // A section is the same section while it opens the same view, with the same input, for each entry of the same list.
    const used = new Set<number>();
    as.forEach((now) => {
      const j = bs.findIndex((old, k) => !used.has(k) && old.id === now.id);
      const name = this.sectionWords(now.section, this.after);
      if (j < 0) {
        details.push(line(this.addedWords(now.section), now.pointer, 'section'));
        return;
      }
      used.add(j);
      const old = bs[j]!;
      const sp = now.pointer;
      if (!same(own(old.section, 'label'), own(now.section, 'label'))) details.push(line(cat(capital(name), ' has a new label.'), `${sp}/label`, 'section'));
      if (!same(own(old.section, 'when'), own(now.section, 'when'))) {
        const offered = (w: unknown, linked: Linked): Text => (typeof w === 'string' ? cat('offered only while ', this.expr(w, { linked })) : [t('always offered')]);
        const ba = this.beforeAfter('When it is offered', offered(own(old.section, 'when'), this.before), offered(own(now.section, 'when'), this.after), `${sp}/when`);
        details.push(line(cat('When ', name, ' is offered changed.'), `${sp}/when`, 'section', ba.children));
      }
      if (!same(own(old.section, 'icon'), own(now.section, 'icon'))) details.push(line(cat(capital(name), ' has a different icon.'), `${sp}/icon`, 'section'));
      if (!same(own(old.section, 'count'), own(now.section, 'count'))) details.push(line(cat('What ', name, ' shows as its count changed.'), `${sp}/count`, 'section'));
      if (!same(own(own(old.section, 'each'), 'key'), own(own(now.section, 'each'), 'key')) || !same(own(own(old.section, 'each'), 'as'), own(own(now.section, 'each'), 'as')) || !same(own(own(old.section, 'each'), 'indexAs'), own(own(now.section, 'each'), 'indexAs'))) {
        details.push(line(cat('How ', name, ' tells the entries apart or names them changed.'), `${sp}/each`, 'section'));
      }
      if (old.group !== now.group) details.push(line(cat(capital(name), now.group === null ? ' is no longer in a group.' : cat(' is now in the group headed ', this.headingWords(now.groupEntry, this.after), '.')), sp, 'section'));
    });
    bs.forEach((old, k) => {
      if (!used.has(k)) details.push(line(this.removedWords(old.section), p, 'section'));
    });
    // Groups are the same group while their heading is; otherwise the one in the same place among the groups.
    const groups = (entries: unknown[]): { entry: Obj; pointer: string }[] => entries.flatMap((e, i) => (isObject(e) && Object.hasOwn(e, 'group') ? [{ entry: e, pointer: `${p}/${i}` }] : []));
    const bg = groups(b);
    const ag = groups(a);
    const taken = new Set<number>();
    ag.forEach((now, i) => {
      let j = bg.findIndex((old, k) => !taken.has(k) && same(own(old.entry, 'group'), own(now.entry, 'group')));
      if (j < 0 && i < bg.length && !taken.has(i) && !ag.some((x) => same(own(x.entry, 'group'), own(bg[i]!.entry, 'group')))) j = i;
      const heading = this.headingWords(now.entry, this.after);
      if (j < 0) {
        details.push(line(cat('A new group, headed ', heading, ', holds sections.'), now.pointer, 'group'));
        return;
      }
      taken.add(j);
      const old = bg[j]!;
      if (!same(own(old.entry, 'group'), own(now.entry, 'group'))) details.push(line(cat('The group headed ', this.headingWords(old.entry, this.before), ' is now headed ', heading, '.'), `${now.pointer}/group`, 'group'));
      if (!same(own(old.entry, 'when'), own(now.entry, 'when'))) {
        const offered = (w: unknown, linked: Linked): Text => (typeof w === 'string' ? cat('offered only while ', this.expr(w, { linked })) : [t('always offered')]);
        const ba = this.beforeAfter('When it is offered', offered(own(old.entry, 'when'), this.before), offered(own(now.entry, 'when'), this.after), `${now.pointer}/when`);
        details.push(line(cat('When the group headed ', heading, ' is offered changed.'), `${now.pointer}/when`, 'group', ba.children));
      }
    });
    bg.forEach((old, k) => {
      if (!taken.has(k)) details.push(line(cat('The group headed ', this.headingWords(old.entry, this.before), ' was removed.'), p, 'group'));
    });
    const kept = as.filter((x) => bs.some((y) => y.id === x.id)).map((x) => x.id);
    if (!same(kept, bs.filter((y) => as.some((x) => x.id === y.id)).map((y) => y.id))) details.push(line([t('The sections are in a different order.')], p, 'section'));
    if (a.length > 0) details.push(...this.entryLines('after', 'navigation', p).filter((l) => l.topic === 'sections' || l.topic === 'note'));
    this.add(b.length === 0 ? 'added' : a.length === 0 ? 'removed' : 'changed', 'surfaces', p, RANK.surface, [t(b.length === 0 ? 'The app now lists its main sections.' : a.length === 0 ? 'The app no longer lists main sections.' : 'The app’s main sections changed.')], details);
  }

  private addedWords(section: Obj): Text {
    const view = nm(asString(own(section, 'view')) ?? '');
    const each = own(section, 'each');
    if (isObject(each)) return cat('New sections open the screen ', view, ', one for each entry of ', this.expr(own(each, 'in'), { linked: this.after, condition: false }), '.');
    const opened = own(section, 'with');
    return cat('A new section opens the screen ', view, opened === undefined ? [] : cat(' with ', lit(JSON.stringify(opened))), '.');
  }

  private removedWords(section: Obj): Text {
    const view = nm(asString(own(section, 'view')) ?? '');
    const each = own(section, 'each');
    if (isObject(each)) return cat('The sections that opened the screen ', view, ', one for each entry of ', this.expr(own(each, 'in'), { linked: this.before, condition: false }), ', were removed.');
    const opened = own(section, 'with');
    return cat('The section that opened the screen ', view, opened === undefined ? [] : cat(' with ', lit(JSON.stringify(opened))), ' was removed.');
  }

  /** How a change names a section: by the screen it opens, with its input, or as the sections repeated for each entry of a list. */
  private sectionWords(section: Obj, linked: Linked): Text {
    const view = nm(asString(own(section, 'view')) ?? '');
    const each = own(section, 'each');
    if (isObject(each)) return cat('the sections for the screen ', view, ', one for each entry of ', this.expr(own(each, 'in'), { linked, condition: false }));
    const opened = own(section, 'with');
    if (opened !== undefined) return cat('the section for the screen ', view, ' opened with ', lit(JSON.stringify(opened)));
    return cat('the section for the screen ', view);
  }

  private headingWords(group: Obj | null, linked: Linked): Text {
    const heading = own(group, 'group');
    if (typeof heading === 'string' && heading.startsWith('=') && !heading.startsWith('==')) return this.expr(heading.slice(1), { linked, condition: false });
    return [lit(typeof heading === 'string' ? (heading.startsWith('==') ? heading.slice(1) : heading) : JSON.stringify(heading ?? ''))];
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

  /**
   * The pictures the app carries: one line for each picture added, removed
   * or replaced, naming it with its type and size, and one for a picture
   * whose other details changed. Carrying or leaving out a picture's bytes
   * changes nothing, and the bytes are never shown.
   */
  private assets(): void {
    const b = own(this.b, 'assets');
    const a = own(this.a, 'assets');
    for (const [name, entry] of entriesOf(a)) {
      const old = own(b, name);
      const p = ptr('assets', name);
      if (old === undefined) this.add('added', 'surfaces', p, RANK.asset, cat('New picture: ', nm(name), ', ', pictureWords(entry), '.'));
      else if (own(old, 'digest') !== own(entry, 'digest') || own(old, 'type') !== own(entry, 'type')) this.add('changed', 'surfaces', p, RANK.asset, cat('The picture ', nm(name), ' was replaced: it is now ', pictureWords(entry), '.'));
      else if (!same(detailsOf(old), detailsOf(entry))) this.add('changed', 'surfaces', p, RANK.asset, cat('The details of the picture ', nm(name), ' (its size, source or credit) changed.'));
    }
    for (const [name, entry] of entriesOf(b)) if (own(a, name) === undefined) this.add('removed', 'surfaces', ptr('assets', name), RANK.asset, cat('The picture ', nm(name), ' (', pictureWords(entry), ') was removed.'));
  }

  /**
   * The app's texts in several languages: its default language, each
   * language added or removed with its number of texts, and within a
   * language the texts added, changed and removed, counted, with the first
   * keys.
   */
  private localization(): void {
    const b = own(this.b, 'localization');
    const a = own(this.a, 'localization');
    if (same(b, a)) return;
    const at = '/localization';
    if (a === undefined) {
      this.add('removed', 'summary', at, RANK.localization, [t('The app no longer declares its language, and carries its texts in one language only: each place that named a text by its key must hold its words again.')]);
      return;
    }
    const bDefault = asString(own(b, 'default'));
    const aDefault = asString(own(a, 'default'));
    if (b === undefined) this.add('added', 'summary', at, RANK.localization, cat('The app now declares its language: ', lit(aDefault ?? ''), '.'));
    else if (bDefault !== aDefault) this.add('changed', 'summary', ptr('localization', 'default'), RANK.localization, cat('The default language changed from ', lit(bDefault ?? ''), ' to ', lit(aDefault ?? ''), ': the app\u2019s plain texts are now read as ', lit(aDefault ?? ''), '.'));
    const bStrings = own(b, 'strings');
    const aStrings = own(a, 'strings');
    for (const [tag, table] of entriesOf(aStrings)) {
      const pointer = ptr('localization', 'strings', tag);
      const was = own(bStrings, tag);
      const n = keysOf(table).length;
      if (was === undefined) {
        this.add('added', 'summary', pointer, RANK.localization, cat(`The app now carries ${count(n, 'text')} in `, lit(tag), tag === aDefault ? ', its default language.' : '.'));
        continue;
      }
      if (same(was, table)) continue;
      const added = keysOf(table).filter((k) => own(was, k) === undefined);
      const removed = keysOf(was).filter((k) => own(table, k) === undefined);
      const changed = keysOf(table).filter((k) => own(was, k) !== undefined && !same(own(was, k), own(table, k)));
      const parts: Text[] = [];
      if (added.length > 0) parts.push(cat(`${count(added.length, 'text')} added (`, keyList(added), ')'));
      if (changed.length > 0) parts.push(cat(`${count(changed.length, 'text')} changed (`, keyList(changed), ')'));
      if (removed.length > 0) parts.push(cat(`${count(removed.length, 'text')} removed (`, keyList(removed), ')'));
      this.add('changed', 'summary', pointer, RANK.localization, cat('In ', lit(tag), tag === aDefault ? ', the default language, ' : ', ', joinList(parts), '.'));
    }
    for (const [tag, table] of entriesOf(bStrings)) {
      if (own(aStrings, tag) !== undefined) continue;
      const n = keysOf(table).length;
      this.add('removed', 'summary', ptr('localization', 'strings', tag), RANK.localization, cat(`The ${count(n, 'text')} in `, lit(tag), ` ${n === 1 ? 'was' : 'were'} removed: a person who reads it is shown another of the app\u2019s languages.`));
    }
    const bNotes = own(b, 'notes');
    const aNotes = own(a, 'notes');
    if (!same(bNotes, aNotes)) {
      const keys = [...new Set([...keysOf(aNotes), ...keysOf(bNotes)])].filter((k) => !same(own(bNotes, k), own(aNotes, k)));
      this.add('changed', 'summary', ptr('localization', 'notes'), RANK.localization, cat(`The notes for translators changed for ${count(keys.length, 'key')} (`, keyList(keys), '). They are never shown to a person using the app.'));
    }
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

/** How many keys a sentence names before it counts the rest. */
const FIRST_KEYS = 5;

/** Keys of the app's texts, quoted, the first five and how many more. */
function keyList(keys: readonly string[]): Text {
  const named = keys.slice(0, FIRST_KEYS).map((k) => [lit(k)] as Text);
  if (keys.length <= FIRST_KEYS) return joinList(named);
  return cat(...named.flatMap((k, i) => (i === 0 ? [k] : [', ', k])), ` and ${num(keys.length - FIRST_KEYS)} more`);
}

const PICTURE_TYPES: ReadonlySet<unknown> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** An asset entry in words: its type, its pixel size where given, and the size of its bytes where it carries them. */
function pictureWords(entry: unknown): string {
  const type = own(entry, 'type');
  const kind = PICTURE_TYPES.has(type) ? `${pictureTypeName(type as AssetType)} picture` : 'picture';
  const width = own(entry, 'width');
  const height = own(entry, 'height');
  const pixels = typeof width === 'number' && typeof height === 'number' ? ` of ${num(width)} by ${num(height)} pixels` : '';
  const bytes = assetByteLength(entry);
  const size = bytes !== undefined ? `, ${bytes === 1 ? 'one byte' : `${num(bytes)} bytes`}` : '';
  return `${kind === 'picture' ? 'a picture' : `a ${kind}`}${pixels}${size}`;
}

/**
 * A definition as two versions of it are compared: without the `data` of its
 * assets and without its `included`, which its digest leaves out too. Carrying
 * a picture's bytes, or copies of what the definition includes, changes
 * nothing; a carried copy that a part resolves to is compared as that part.
 */
function comparable(definition: unknown): unknown {
  return withoutIncluded(withoutAssetData(definition));
}

/** Whether the parts of two linked definitions, at every depth up to 8 below, resolve to the same definitions as `comparable` takes them. */
function samePartsBelow(before: Linked, after: Linked, depth = 0): boolean {
  const names = new Set([...Object.keys(before.parts), ...Object.keys(after.parts)]);
  for (const name of names) {
    const b = own(before.parts, name) as Linked | undefined;
    const a = own(after.parts, name) as Linked | undefined;
    if (b === undefined || a === undefined) {
      if (b !== a) return false;
      continue;
    }
    if (!same(comparable(b.definition), comparable(a.definition))) return false;
    if (depth < 8 && !samePartsBelow(b, a, depth + 1)) return false;
  }
  return true;
}

/** An asset entry without its bytes, to compare what else it says. */
function detailsOf(entry: unknown): unknown {
  return isObject(entry) ? (withoutAssetData({ assets: { x: entry } }) as { assets: { x: unknown } }).assets.x : entry;
}

/** Whether a remote prop's value is literal and names pictures the app carries but no web address. */
function namesOnlyAssets(value: unknown, depth = 0): boolean {
  let asset = false;
  const walk = (v: unknown, d: number): boolean => {
    if (d > 64) return false;
    if (typeof v === 'string') {
      if (v.startsWith('=') && !v.startsWith('==')) return false;
      if (looksLikeAssetRef(v)) asset = true;
      return originOf(v.startsWith('==') ? v.slice(1) : v) === undefined;
    }
    if (Array.isArray(v)) return v.every((x) => walk(x, d + 1));
    if (isObject(v)) return Object.keys(v).every((k) => walk(v[k], d + 1));
    return true;
  };
  return walk(value, depth) && asset;
}

/** A sentence made to continue another: its first generated letter in lower case, unless it starts a name. */
function lowerFirst(text: Text): Text {
  const first = text[0];
  if (first === undefined || first.type !== 'text' || /^[A-Z][A-Z]/.test(first.text)) return text;
  return [{ type: 'text', text: first.text.charAt(0).toLowerCase() + first.text.slice(1) }, ...text.slice(1)];
}

/** The origin a prop value names when its address starts with fixed text. */
function staticOrigin(value: unknown): string | undefined {
  let text: string | undefined;
  if (typeof value === 'string' && !value.startsWith('=')) text = value;
  else if (typeof value === 'string' && value.startsWith('==')) text = value.slice(1);
  else if (typeof value === 'string' && value.startsWith('=`')) text = value.slice(2).split('${')[0];
  if (text === undefined) return undefined;
  const m = /^(https?:\/\/[^/?#\s]+)/.exec(text);
  return m === null ? undefined : originOf(m[1]!);
}

/** `core:image` as "image". */
function controlName(ref: string): Text {
  const colon = ref.indexOf(':');
  const name = colon >= 0 ? ref.slice(colon + 1) : ref;
  return isNameShaped(name) ? [nm(name)] : [lit(ref)];
}

/** The refusals and outside effects of a list of steps, each with the conditions it sits under. */
function stepFacts(steps: unknown): { fails: Set<string>; effects: Set<string> } {
  const fails = new Set<string>();
  const effects = new Set<string>();
  let budget = 20000;
  const walk = (list: unknown, path: string, depth: number): void => {
    if (!Array.isArray(list) || depth > 40) return;
    list.forEach((step) => {
      if (!isObject(step) || --budget <= 0) return;
      const kind = stepKind(step);
      if (kind === 'fail') fails.add(`${path}|${JSON.stringify(step['fail'] ?? null)}`);
      if (kind === 'run') effects.add(`run${S}${asString(step['run']) ?? ''}`);
      if (kind === 'call') effects.add(`call${S}${asString(step['call']) ?? ''}`);
      if (kind === 'send') effects.add(`send${S}${asString(step['to']) ?? ''}${S}${asString(step['send']) ?? ''}`);
      if (kind === 'emit') effects.add(`emit${S}${asString(step['emit']) ?? ''}`);
      if (kind === 'if') {
        walk(step['then'], `${path}/if ${JSON.stringify(step['if'] ?? null)}`, depth + 1);
        walk(step['else'], `${path}/unless ${JSON.stringify(step['if'] ?? null)}`, depth + 1);
      }
      if (kind === 'each') walk(step['do'], `${path}/each ${JSON.stringify(step['each'] ?? null)}`, depth + 1);
      if (Array.isArray(step['onError'])) walk(step['onError'], `${path}/onError ${kind} ${JSON.stringify(step[kind ?? ''] ?? null)}`, depth + 1);
    });
  };
  walk(steps, '', 0);
  // Past the budget nothing can be told, so every old refusal counts as lost.
  if (budget <= 0) fails.clear();
  return { fails, effects };
}

const S = '\u0000';

function effectWord(effect: string): Text {
  const [kind, a, b] = effect.split(S);
  if (kind === 'run') return cat('runs the action ', nm(a ?? ''));
  if (kind === 'call') {
    const dot = (a ?? '').indexOf('.');
    return dot > 0 ? cat('calls ', nm(a!.slice(0, dot)), ' to ', words(a!.slice(dot + 1))) : cat('calls ', lit(a ?? ''));
  }
  if (kind === 'send') return cat('sends ', nm(b ?? ''), ' to the ', nm(a ?? ''), ' process');
  return cat('raises the event ', nm(a ?? ''));
}

function trimComma(text: Text): Text {
  const last = text[text.length - 1];
  if (last !== undefined && last.type === 'text' && last.text.endsWith(',')) return [...text.slice(0, -1), { type: 'text', text: last.text.slice(0, -1) }];
  return text;
}

function capitalized(text: Text): Text {
  const first = text[0];
  if (first === undefined || first.type !== 'text') return text;
  return [{ type: 'text', text: first.text.charAt(0).toUpperCase() + first.text.slice(1) }, ...text.slice(1)];
}

/** Where the steps at a pointer sit, for the analysis of what reaches a sensitive entry. */
function originOfPointer(pointer: string): Origin {
  const tokens = pointer.split('/').slice(1).map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (tokens[0] === 'actions' && tokens[1] !== undefined) return { kind: 'action', name: tokens[1] };
  if (tokens[0] === 'rules' && tokens[1] !== undefined) return { kind: 'rule', name: tokens[1] };
  if (tokens[0] === 'flows' && tokens[1] !== undefined) return { kind: 'flow', flow: tokens[1], ...(tokens[4] === 'on' && tokens[5] !== undefined ? { event: tokens[5] } : tokens[4] === 'after' ? { event: '*' } : {}) };
  if (tokens[0] === 'surfaces' && tokens[3] !== undefined) return { kind: 'view', view: tokens[3] };
  return { kind: 'unknown' };
}

/** How many pages a source reads: `pages`, 1 by default. */
function pagesOf(source: Obj): number {
  const pages = source['pages'];
  return typeof pages === 'number' && Number.isFinite(pages) ? pages : 1;
}

/** Whether an action's `confirm` asks for confirmation: `true` or a message. */
function confirms(confirm: unknown): boolean {
  return confirm === true || isObject(confirm);
}

/** The interval of an `every` rule, or undefined for any other trigger. */
function repeating(rule: unknown): string | undefined {
  return asString(own(own(rule, 'when'), 'every'));
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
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
  // Every fixed-text place is read in the default language, as the explanation reads it: a reference shows its text.
  return new ChangeWriter(linkedWithDefaultTexts(before), linkedWithDefaultTexts(after)).run();
}


