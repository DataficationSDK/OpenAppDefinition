/**
 * Rewriting an OAD 0.1 document as 0.2.
 *
 * Only changes with one correct rewrite that keeps what the document means
 * and what the app may do are made. Everything else is listed: a decision
 * (0.2 needs something the 0.1 document cannot supply, or its meaning would
 * change) with where it is, what 0.2 requires and the choices, or a note
 * (0.2 states behaviour differently, and nothing has to change). Where the
 * move to the 0.2 core catalog lets a request cover more than it did, that
 * is listed as wider than before, and the caller writes nothing without a
 * person's yes.
 */
import { MemoryRegistry, escapePointerToken, expressionSites, link, satisfies } from '@openappdefinition/core';
import type { Diagnostic, Linked, Registry } from '@openappdefinition/core';
import { freeIdentifiers, parse, parsePath, pathReferences, references, valueExpressions } from '@openappdefinition/expr';
import { explain, renderText } from '@openappdefinition/inspect';
import { CORE_CATALOG_ID, widerThanBefore } from './reach.ts';
import type { Wider } from './reach.ts';

export { CORE_CATALOG_ID };
export type { Wider };
export const DEFAULT_DESIGN_ID = 'org.openappdefinition.design.default';
const NEW_RANGE = '^0.2.0';

/** The kinds of document `upgrade` reads, by their version marker. */
export const UPGRADE_MARKERS = { oad: 'definition', oadCatalog: 'catalog', oadDesign: 'design', oadHistory: 'history', oadSignature: 'signature' } as const;
export type UpgradeKind = (typeof UPGRADE_MARKERS)[keyof typeof UPGRADE_MARKERS];

/** One rewrite the upgrade made. */
export interface Rewrite {
  code: string;
  pointer: string;
  message: string;
}

/** Something a person has to decide before the document says in 0.2 what it said in 0.1. */
export interface Decision {
  code: string;
  pointer: string;
  /** What 0.2 requires, and why the upgrade cannot do it. */
  message: string;
  choices: string[];
}

/** Behaviour 0.2 states differently, where the document needs no change. */
export interface Note {
  code: string;
  pointer: string;
  message: string;
}

export interface Upgrade {
  kind: UpgradeKind;
  document: unknown;
  rewrites: Rewrite[];
  decisions: Decision[];
  notes: Note[];
  /** What the requests cover under the 0.2 core catalog beyond what they covered under 0.1. */
  wider: Wider[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v: unknown, key: string): unknown => (isObj(v) && Object.hasOwn(v, key) ? v[key] : undefined);
const ptr = (...parts: (string | number)[]): string => parts.map((p) => `/${escapePointerToken(String(p))}`).join('');

/** The marker of a document and its kind, or undefined when it has none of the markers. */
export function upgradeKind(doc: unknown): { marker: keyof typeof UPGRADE_MARKERS; kind: UpgradeKind } | undefined {
  if (!isObj(doc)) return undefined;
  for (const [marker, kind] of Object.entries(UPGRADE_MARKERS) as [keyof typeof UPGRADE_MARKERS, UpgradeKind][]) {
    if (Object.hasOwn(doc, marker)) return { marker, kind };
  }
  return undefined;
}

/** A 0.1 range that selects the 0.1 line of a catalog: `^0.1.3`, `~0.1.0` or `0.1.0`. */
function isOldRange(range: unknown): boolean {
  return typeof range === 'string' && /^[\^~]?0\.1\.\d+$/.test(range);
}

/**
 * What a request on each core scope covered in 0.1. A request whose scopes
 * now cover more is narrowed to this list with `operations`, so the upgrade
 * leaves it covering exactly what it did.
 */
const COVERED_IN_0_1: Readonly<Record<string, { gained: readonly string[]; scopes: Readonly<Record<string, readonly string[]>> }>> = {
  records: {
    gained: ['records.read'],
    scopes: { 'records.read': ['list', 'get', 'changed'], 'records.write': ['create', 'update'], 'records.delete': ['delete'] },
  },
};

/** What an expression reads: the root names it reads freely and its static paths, or why it could not be read. */
type Reading = { free: string[]; paths: string[][] } | { error: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parses one expression source; a name bound inside it (a macro variable, `let`) is not a free read. */
function read(source: string): Reading {
  try {
    const expr = parse(source);
    return { free: freeIdentifiers(expr), paths: references(expr) };
  } catch (error) {
    return { error: errorText(error) };
  }
}

/** Every expression in a dynamic value, with its pointer below the value and what it reads. */
function readValue(value: unknown): { pointer: string; source: string; reading: Reading }[] {
  return valueExpressions(value).map(({ pointer, source }) => ({ pointer, source, reading: read(source) }));
}

/** The static paths an expression site of a linked definition reads, or why one of its expressions could not be read. */
function readSite(kind: 'expression' | 'dynamic' | 'path', value: unknown): Reading {
  if (kind === 'expression') return typeof value === 'string' ? read(value) : { free: [], paths: [] };
  if (kind === 'path') {
    if (typeof value !== 'string') return { free: [], paths: [] };
    try {
      return { free: [], paths: pathReferences(parsePath(value, { selectors: true })) };
    } catch (error) {
      return { error: errorText(error) };
    }
  }
  const paths: string[][] = [];
  for (const { reading } of readValue(value)) {
    if ('error' in reading) return reading;
    paths.push(...reading.paths);
  }
  return { free: [], paths };
}

/** Calls `visit` for every object under `value`, with its pointer. */
function objects(value: unknown, pointer: string, visit: (o: Obj, pointer: string) => void): void {
  if (Array.isArray(value)) value.forEach((v, i) => objects(v, `${pointer}/${i}`, visit));
  else if (isObj(value)) {
    visit(value, pointer);
    for (const [k, v] of Object.entries(value)) objects(v, `${pointer}/${escapePointerToken(k)}`, visit);
  }
}

class Upgrader {
  readonly rewrites: Rewrite[] = [];
  readonly decisions: Decision[] = [];
  readonly notes: Note[] = [];

  readonly doc: Obj;
  /** Aliases of the core catalog at a range that 0.2.0 satisfies once upgraded: their requests now stand under the 0.2 catalog. */
  readonly moved = new Set<string>();

  constructor(doc: Obj) {
    this.doc = doc;
  }

  rewrite(code: string, pointer: string, message: string): void {
    this.rewrites.push({ code, pointer, message });
  }

  decide(code: string, pointer: string, message: string, choices: string[]): void {
    if (!this.decisions.some((d) => d.code === code && d.pointer === pointer)) this.decisions.push({ code, pointer, message, choices });
  }

  note(code: string, pointer: string, message: string): void {
    if (!this.notes.some((n) => n.code === code && n.pointer === pointer)) this.notes.push({ code, pointer, message });
  }

  marker(marker: string): void {
    this.doc[marker] = '0.2';
    this.rewrite('version', ptr(marker), `the version marker ${marker} is now "0.2"`);
    const schema = own(this.doc, '$schema');
    if (typeof schema === 'string') {
      const m = /^https:\/\/openappdefinition\.org\/schema\/0\.1\/([a-z]+\.schema\.json)$/.exec(schema);
      if (m !== null) {
        this.doc['$schema'] = `https://openappdefinition.org/schema/0.2/${m[1]}`;
        this.rewrite('schema', '/$schema', 'the $schema address names the 0.2 schema');
      }
    }
  }

  /** The core catalog and the default design system move to their 0.2 versions. */
  ranges(): void {
    const uses = own(this.doc, 'uses');
    for (const [alias, ref] of Object.entries(isObj(own(uses, 'catalogs')) ? (own(uses, 'catalogs') as Obj) : {})) {
      if (own(ref, 'id') !== CORE_CATALOG_ID) continue;
      if (this.range(ref as Obj, ptr('uses', 'catalogs', alias), 'the core catalog')) this.moved.add(alias);
    }
    const design = own(uses, 'design');
    if (own(design, 'id') === DEFAULT_DESIGN_ID) this.range(design as Obj, ptr('uses', 'design'), 'the default design system');
  }

  /** Moves a range to the 0.2 line; true when the result selects 0.2.0. */
  private range(ref: Obj, pointer: string, what: string): boolean {
    const version = ref['version'];
    if (typeof version === 'string' && satisfies('0.2.0', version)) return true;
    if (isOldRange(version)) {
      ref['version'] = NEW_RANGE;
      this.rewrite('coreRange', `${pointer}/version`, `${what} is used at version ${NEW_RANGE} (it was ${String(version)})`);
      return true;
    }
    this.decide('coreRange', `${pointer}/version`, `${what} is version 0.2.0 for OAD 0.2, and the range ${JSON.stringify(version)} is not one the upgrade can rewrite without guessing`, [
      `use the range "${NEW_RANGE}"`,
      'use another range that 0.2.0 satisfies',
    ]);
    return false;
  }

  /** The aliases under which the document uses the core catalog. */
  coreAliases(): Set<string> {
    const out = new Set<string>();
    const catalogs = own(own(this.doc, 'uses'), 'catalogs');
    if (isObj(catalogs)) for (const [alias, ref] of Object.entries(catalogs)) if (own(ref, 'id') === CORE_CATALOG_ID) out.add(alias);
    return out;
  }

  /** The core contract a capability uses, or undefined when it uses another catalog's. */
  coreContract(alias: string, core: Set<string>): string | undefined {
    const contract = own(own(own(this.doc, 'capabilities'), alias), 'contract');
    if (typeof contract !== 'string') return undefined;
    const i = contract.indexOf(':');
    return i > 0 && core.has(contract.slice(0, i)) ? contract.slice(i + 1) : undefined;
  }

  /** Requests whose core scopes gained operations in 0.2 are narrowed to what they covered in 0.1. */
  grants(): void {
    const core = this.coreAliases();
    const grants = own(this.doc, 'grants');
    if (!isObj(grants)) return;
    for (const [name, grant] of Object.entries(grants)) {
      if (!isObj(grant) || typeof grant['capability'] !== 'string') continue;
      const contract = this.coreContract(grant['capability'], core);
      if (contract === undefined) continue;
      const scopes = Array.isArray(grant['scopes']) ? grant['scopes'].filter((s): s is string => typeof s === 'string') : [];
      const p = ptr('grants', name);
      const covered = COVERED_IN_0_1[contract];
      if (covered !== undefined && grant['operations'] === undefined && scopes.some((s) => covered.gained.includes(s))) {
        const operations = scopes.flatMap((s) => covered.scopes[s] ?? []);
        grant['operations'] = operations;
        this.rewrite('operations', `${p}/operations`, `the request ${name} is limited to ${operations.join(', ')}, what its scopes covered in 0.1; in 0.2 they also cover operations added since, which it never asked for (remove operations to allow them)`);
      }
    }
  }

  /** Sources that read on a schedule and say nothing of `on`: 0.1 left open whether they also read on open and change. */
  sources(): void {
    const state = own(this.doc, 'state');
    if (!isObj(state)) return;
    for (const [name, entry] of Object.entries(state)) {
      const refresh = own(own(entry, 'source'), 'refresh');
      if (!isObj(refresh) || refresh['every'] === undefined || refresh['on'] !== undefined) continue;
      this.decide('refreshOn', ptr('state', name, 'source', 'refresh'), `the value ${name} is read again every ${String(refresh['every'])}; OAD 0.1 did not say whether it was also read when a session opens and when its inputs change, and 0.2 says it is`, [
        'keep it: it is also read on open and on change',
        'add "on": [] to read it only on the schedule',
        'add "on" with the triggers it should keep',
      ]);
    }
  }

  /**
   * A `patch` with `where` whose `with` reads `item` or `index`: in 0.2 they
   * name the element being patched. Each expression of the `with`, at any
   * depth, is parsed and asked for the names it reads freely, so a name in a
   * string, a map key or a variable bound inside the expression is not taken
   * for a read. An expression that does not parse is listed too, since what
   * it reads cannot be told.
   */
  patchScopes(): void {
    objects(this.doc, '', (o, p) => {
      if (typeof o['patch'] !== 'string' || o['where'] === undefined || o['with'] === undefined) return;
      const found = new Set<string>();
      for (const { pointer, source, reading } of readValue(o['with'])) {
        if ('error' in reading) {
          this.decide('expressionUnreadable', `${p}/with${pointer}`, `this expression in the with of a patch that has where could not be read (${reading.error}), so whether it reads item or index, which name the element being patched in 0.2 and the outer element in 0.1, cannot be told: ${JSON.stringify(source.length > 200 ? `${source.slice(0, 200)}...` : source)}`, [
            'correct the expression and run the upgrade again',
            'if it reads item or index meaning the outer element, name that element with as or indexAs where it is bound and use that name here',
          ]);
          continue;
        }
        for (const n of ['item', 'index']) if (reading.free.includes(n)) found.add(n);
      }
      const names = ['item', 'index'].filter((n) => found.has(n));
      if (names.length === 0) return;
      this.decide('patchScope', `${p}/with`, `in 0.2, ${names.join(' and ')} in the with of a patch that has where name${names.length === 1 ? 's' : ''} the element being patched; in 0.1 the with saw the outer ${names.join(' and ')}`, [
        `if it meant the outer element, name it with as or indexAs where it is bound and use that name here`,
        'if it meant the element being patched, nothing changes',
      ]);
    });
  }

  /** Included definitions pinned to the digest of their 0.1 content. */
  pins(): void {
    const definitions = own(own(this.doc, 'uses'), 'definitions');
    if (!isObj(definitions)) return;
    for (const [alias, ref] of Object.entries(definitions)) {
      if (typeof own(ref, 'digest') !== 'string') continue;
      this.decide('partDigest', ptr('uses', 'definitions', alias, 'digest'), `the included definition ${alias} is pinned to the digest of its exact content, which changes when it is upgraded to 0.2`, [
        'upgrade it, then pin its new digest (oad digest <file>)',
        'remove the digest, so any version in the range is used',
      ]);
    }
  }

  /** An origin named by digest: the digest is of the origin's 0.1 content. */
  origin(): void {
    const from = own(own(this.doc, 'meta'), 'derivedFrom');
    if (typeof own(from, 'digest') !== 'string') return;
    this.decide('derivedFromDigest', '/meta/derivedFrom/digest', `this definition says it derives from ${String(own(from, 'id'))} with the digest of that definition's exact content; once the origin is upgraded to 0.2 its digest changes, and a host that holds it fails to load a definition whose digest does not match`, [
      'upgrade the origin too, then record its new digest (oad digest <file>)',
      'keep the digest, if the origin it names is kept as it is',
      'remove the digest, so the origin is not verified',
    ]);
  }

  /**
   * Behaviour 0.2 states that the person should know about, with nothing to
   * change, worked out on the upgraded definition linked against the
   * registry: every expression site is parsed, and what is sensitive comes
   * from the explanation of the linked definition.
   */
  definitionNotes(linked: Linked): void {
    const userId: string[] = [];
    const unreadable: string[] = [];
    for (const site of expressionSites(linked)) {
      const reading = readSite(site.kind, site.value);
      if ('error' in reading) {
        if (JSON.stringify(site.value).includes('user')) unreadable.push(site.pointer);
      } else if (reading.paths.some((path) => path[0] === 'user' && path[1] === 'id')) userId.push(site.pointer);
    }
    const places = (list: readonly string[]): string => {
      const others = list.length - 1;
      return others > 0 ? `, as ${others === 1 ? 'does 1 other place' : `do ${others} other places`} (${list.slice(1, 6).join(', ')}${others > 5 ? ', ...' : ''})` : '';
    };
    if (userId.length > 0) {
      this.note('userId', userId[0]!, `this reads user.id${places(userId)}; for an agent, user.id is the agent, so where a stored person id is compared with it to let a person act, compare with user.person.id to let an agent acting for that person pass too`);
    }
    if (unreadable.length > 0) {
      this.note('userIdUnreadable', unreadable[0]!, `this expression could not be read${places(unreadable)}, so whether it reads user.id cannot be told; for an agent, user.id is the agent, and user.person.id is the person it acts for`);
    }
    this.derivedSensitive(linked);
  }

  /**
   * Derived entries that 0.2 treats as sensitive and 0.1 did not: in 0.1
   * only an entry that said `sensitive: true` was kept from agents, while in
   * 0.2 an entry computed from a sensitive value, directly or through other
   * computed values or a part, is sensitive unless it says otherwise.
   */
  private derivedSensitive(linked: Linked): void {
    const state = own(this.doc, 'state');
    if (!isObj(state)) return;
    let explanation: ReturnType<typeof explain>;
    try {
      explanation = explain(linked);
    } catch {
      return;
    }
    for (const section of explanation.sections) {
      for (const entry of section.entries) {
        if (entry.kind !== 'state' || entry.name === undefined || !Object.hasOwn(state, entry.name)) continue;
        const name = entry.name;
        if (own(state[name], 'sensitive') !== undefined) continue;
        const why = entry.lines.find((l) => l.topic === 'sensitive' && l.pointer === `${ptr('state', name)}/derive`);
        if (why === undefined) continue;
        const from = /calculated from sensitive values \((.*)\)/s.exec(renderText(why.text))?.[1];
        this.note('derivedSensitive', ptr('state', name), `${name} is computed from sensitive values${from !== undefined ? ` (${from})` : ''}, so in 0.2 it is sensitive too: agents no longer read it and the audit log hides it; add "sensitive": false only if the computed value may be shown`);
      }
    }
  }

  /** A catalog's `requires` that names another catalog by id, the 0.1 form. */
  catalogRequires(): void {
    const contracts = own(this.doc, 'contracts');
    if (!isObj(contracts)) return;
    for (const [name, contract] of Object.entries(contracts)) {
      const requires = own(contract, 'requires');
      if (!Array.isArray(requires)) continue;
      requires.forEach((req, i) => {
        const ref = own(req, 'contract');
        if (typeof ref !== 'string') return;
        const at = ref.lastIndexOf(':');
        if (at <= 0) return;
        const id = ref.slice(0, at);
        if (!id.includes('.')) return;
        const p = ptr('contracts', name, 'requires', i, 'contract');
        if (id !== CORE_CATALOG_ID) {
          this.decide('requiresCatalog', p, `0.2 names another catalog's contract through an alias declared in uses.catalogs with a version range, and the range of ${id} cannot be known from this catalog`, [
            `declare ${id} in uses.catalogs with the range this catalog was written against, and write the reference as <alias>:${ref.slice(at + 1)}`,
          ]);
          return;
        }
        const alias = this.catalogAlias(id);
        (req as Obj)['contract'] = `${alias}:${ref.slice(at + 1)}`;
        this.rewrite('requiresAlias', p, `${ref} is written ${alias}:${ref.slice(at + 1)}, through the core catalog declared in uses`);
      });
    }
    for (const [name, contract] of Object.entries(contracts)) {
      const results = own(contract, 'conformance');
      if (!Array.isArray(results)) continue;
      results.forEach((r, i) => {
        if (typeof own(r, 'version') === 'string' && /^0\.1\./.test(own(r, 'version') as string)) {
          this.note('conformance', ptr('contracts', name, 'conformance', i, 'version'), `this result is for version ${String(own(r, 'version'))} of the conformance suite and stays as recorded; run the 0.2 suite to record a result for 0.2`);
        }
      });
    }
  }

  /** Sets `key` on the document, placed right after `after` when that is present, keeping the other keys in order. */
  private insertAfter(after: string, key: string, value: unknown): void {
    const keys = Object.keys(this.doc).filter((k) => k !== key);
    const at = keys.indexOf(after);
    const order = at < 0 ? [...keys, key] : [...keys.slice(0, at + 1), key, ...keys.slice(at + 1)];
    const values: Obj = { ...this.doc, [key]: value };
    for (const k of Object.keys(this.doc)) delete this.doc[k];
    for (const k of order) this.doc[k] = values[k];
  }

  /** The alias of the core catalog in a catalog's uses, declared at 0.2.0 when there is none. */
  private catalogAlias(id: string): string {
    if (!isObj(this.doc['uses'])) this.insertAfter('meta', 'uses', {});
    const uses = this.doc['uses'] as Obj;
    const catalogs = isObj(uses['catalogs']) ? (uses['catalogs'] as Obj) : (uses['catalogs'] = {} as Obj);
    for (const [alias, ref] of Object.entries(catalogs)) if (own(ref, 'id') === id) return alias;
    let alias = 'core';
    for (let n = 2; Object.hasOwn(catalogs, alias); n++) alias = `core${n}`;
    catalogs[alias] = { id, version: NEW_RANGE };
    this.rewrite('usesCore', ptr('uses', 'catalogs', alias), `the catalog uses the core catalog as ${alias}, at version ${NEW_RANGE}`);
    return alias;
  }
}

/**
 * Upgrades a 0.1 document. The input is not changed; the result holds a new
 * document. Call only for a document whose marker is "0.1". For a
 * definition, `registry` is where the catalogs, design system and parts of
 * the upgraded document are found, as the 0.2 checks find them: the notes
 * that depend on them and the list of what is wider than before are worked
 * out on the definition linked against it.
 */
export function upgradeDocument(doc: unknown, registry: Registry = new MemoryRegistry()): Upgrade {
  const found = upgradeKind(doc);
  if (found === undefined) throw new Error('the document has no OAD version marker');
  const copy = JSON.parse(JSON.stringify(doc)) as Obj;
  const u = new Upgrader(copy);
  const wider: Wider[] = [];
  u.marker(found.marker);
  if (found.kind === 'definition') {
    u.ranges();
    u.grants();
    u.sources();
    u.patchScopes();
    u.pins();
    u.origin();
    // The upgraded definition, linked as the 0.2 checks link it, for what needs its catalogs and parts.
    const linked = link(copy as never, registry).linked;
    if (linked !== undefined) u.definitionNotes(linked);
    wider.push(...widerThanBefore(copy, u.moved, linked));
  } else if (found.kind === 'catalog') {
    u.catalogRequires();
  }
  return { kind: found.kind, document: copy, rewrites: u.rewrites, decisions: u.decisions, notes: u.notes, wider };
}

/**
 * Decisions for the diagnostics of the upgraded document whose cause is a
 * rule 0.2 made stricter, each with what 0.2 requires and the choices.
 */
const DECISIONS_FOR: Readonly<Record<string, { message: string; choices: string[] }>> = {
  'name.shadowsRoot': {
    message: 'grants and output are expression roots in 0.2, and a local name may not be a root name',
    choices: ['rename the local name and every use of it'],
  },
  'write.sharedDirect': {
    message: 'in 0.2 shared state changes only through actions, so that every change passes an allow and an agent can make it on the same terms; a binding or a handler step may not write it',
    choices: ['move the write into an action and run that action from the handler', 'give the entry another scope, if it was not meant to be shared by everyone who uses the app'],
  },
  'view.handlerStep': {
    message: 'in 0.2 a visual handler holds only steps that stay with the person and the view; call, code, send, emit and return start in an action',
    choices: ['move these steps into an action and run it from the handler'],
  },
  'action.confirmBypassed': {
    message: 'in 0.2 an action that asks for confirmation may be run only by a person, or by an action that asks itself',
    choices: ['give the calling action confirm', 'invoke the confirmed action from a surface instead'],
  },
  'flow.fieldWrite': {
    message: 'in 0.2 the state field of a collection flow is written only by the flow',
    choices: ['change it by sending the flow an event', 'remove the write; an appended element may leave the field out'],
  },
  'state.readonly': {
    message: 'the target is read-only: a derived entry, or, new in 0.2, an input a parent drives, which is read-only inside the part',
    choices: ['keep the value in a stored state entry of its own and write that', 'for a driven input, let the parent change the value it drives'],
  },
};

/** The decisions that diagnostics of the upgraded document stand for. */
export function decisionsFromDiagnostics(diagnostics: readonly Diagnostic[]): Decision[] {
  const out: Decision[] = [];
  for (const d of diagnostics) {
    const known = DECISIONS_FOR[d.code];
    if (known === undefined || d.severity !== 'error') continue;
    if (!out.some((x) => x.code === d.code && x.pointer === d.pointer)) out.push({ code: d.code, pointer: d.pointer, message: known.message, choices: known.choices });
  }
  return out;
}
