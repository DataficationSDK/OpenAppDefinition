/** Semantic checks for catalogs and design systems. */
import { RESERVED_WORDS, isKnown } from '@openappdefinition/expr';
import { checkFieldMap, checkLiteral, checkReservedName, preflight } from './check.ts';
import type { CheckResult } from './check.ts';
import { Diagnostics, sortDiagnostics } from './diagnostics.ts';
import { catalogContract, resolveCatalogUses } from './link.ts';
import type { Catalog } from './model.ts';
import { joinPointer } from './pointer.ts';
import type { Registry } from './registry.ts';
import { PatternBudget, catalogTypeContext, checkTypeRef, checkTypes, isRequiredField, sameTypeRef, staticTypes } from './types.ts';
import type { CatalogLink, TypeContext } from './types.ts';
import { asArray, asObject, asString, entriesOf, isObject, keysOf, own } from './util.ts';
import type { Obj } from './util.ts';

/** Color tokens every design system defines (contracts section 6). */
export const REQUIRED_COLOR_TOKENS: readonly string[] = [
  'surface',
  'text',
  'textMuted',
  'outline',
  'accent',
  'onAccent',
  'neutral',
  'info',
  'success',
  'warning',
  'danger',
  'category1',
  'category2',
  'category3',
  'category4',
  'category5',
  'category6',
  'category7',
  'category8',
];

/** Space tokens every design system defines. */
export const REQUIRED_SPACE_TOKENS: readonly string[] = ['small', 'medium', 'large'];

function checkScopeName(scope: string, pointer: string, diags: Diagnostics): void {
  for (const segment of scope.split('.')) {
    if (RESERVED_WORDS.has(segment)) {
      diags.add('name.reserved', pointer, `scope ${JSON.stringify(scope)} has the reserved word ${segment} as a segment`);
      return;
    }
  }
}

/** The capability traits whose effects follow from holding a grant, so no scope of the capability may be given by use. */
const GRANT_TRAITS = ['background', 'egress'] as const;

/** A registry that holds nothing: what a check without a registry finds. */
const NO_DOCUMENTS: Registry = {
  catalog: () => undefined,
  definition: () => undefined,
  design: () => undefined,
};

/** Whether a declared scope is marked `consent: "use"`. */
function scopeGivenByUse(scopes: Obj, scope: string): boolean {
  return own(own(scopes, scope), 'consent') === 'use';
}

/** What the checks of one catalog share. */
interface CatalogScope {
  catalog: Catalog;
  ctx: TypeContext;
  links: Map<Catalog, CatalogLink>;
  diags: Diagnostics;
  patterns: PatternBudget;
  /** Whether a registry was searched for the catalogs it uses, so one not found there is reported. */
  searched: boolean;
}

function checkControl(name: string, contract: Obj, scope: CatalogScope, p: string): void {
  const { ctx, diags } = scope;
  const iface = asObject(contract['interface']);
  const props = asObject(iface['props']);
  checkFieldMap(ctx, props, `${p}/interface/props`, diags, true, scope.patterns);
  checkFieldMap(ctx, iface['outputs'], `${p}/interface/outputs`, diags, true, scope.patterns);
  for (const output of keysOf(iface['outputs'])) {
    if (Object.hasOwn(props, output)) {
      diags.add('contract.outputShadowsProp', joinPointer(`${p}/interface/outputs`, output), `output ${output} has the same name as a prop of ${name}`);
    }
  }
  for (const [event, decl] of entriesOf(iface['events'])) {
    const ep = joinPointer(`${p}/interface/events`, event);
    checkReservedName(event, ep, diags, 'event name');
    checkFieldMap(ctx, own(decl, 'payload'), `${ep}/payload`, diags, true, scope.patterns);
  }
  for (const [slot, decl] of entriesOf(iface['slots'])) {
    const sp = joinPointer(`${p}/interface/slots`, slot);
    checkReservedName(slot, sp, diags, 'slot name');
    for (const [variable, type] of entriesOf(own(decl, 'scope'))) {
      const vp = joinPointer(`${sp}/scope`, variable);
      checkReservedName(variable, vp, diags, 'slot scope variable');
      checkTypeRef(ctx, type, vp, diags);
    }
  }
  const labelProp = asString(own(contract['accessibility'], 'labelProp'));
  if (labelProp !== undefined && !Object.hasOwn(props, labelProp)) {
    diags.add('contract.unknownReference', `${p}/accessibility/labelProp`, `${name} has no prop ${labelProp}`);
  }
  for (const surface of ['visual', 'voice']) {
    const degradeTo = asString(own(own(contract['surfaces'], surface), 'degradeTo'));
    if (degradeTo === undefined) continue;
    const target = catalogContract(scope.links, scope.catalog, degradeTo);
    // A contract in a catalog that did not resolve cannot be checked.
    if (target === 'unresolved') continue;
    if (target === undefined || own(target.contract, 'kind') !== 'control' || (target.catalog === scope.catalog && target.name === name)) {
      diags.add('contract.unknownReference', `${p}/surfaces/${surface}/degradeTo`, `${degradeTo} is not another control contract of this catalog or of a catalog it uses`);
    }
  }
  const value = own(props, 'value');
  const change = own(own(iface['events'], 'change'), 'payload');
  if (isObject(value) && value['bindable'] === true && own(iface['events'], 'change') !== undefined) {
    const payloadValue = own(change, 'value');
    if (!isObject(payloadValue)) {
      diags.add('contract.valueChangeMismatch', `${p}/interface/events/change`, 'the change event has no payload field value to match the bindable prop value');
    } else if (!sameTypeRef(payloadValue['type'], value['type'])) {
      diags.add('contract.valueChangeMismatch', `${p}/interface/events/change/payload/value/type`, `the change payload value has type ${JSON.stringify(payloadValue['type'])}, but the prop value has ${JSON.stringify(value['type'])}`);
    }
  }
}

function checkCapability(contract: Obj, scope: CatalogScope, p: string): void {
  const { ctx, diags } = scope;
  const iface = asObject(contract['interface']);
  const scopes = asObject(iface['scopes']);
  for (const name of Object.keys(scopes)) checkScopeName(name, joinPointer(`${p}/interface/scopes`, name), diags);
  const config = asObject(iface['config']);
  checkFieldMap(ctx, config, `${p}/interface/config`, diags, true, scope.patterns);
  // What the background and egress traits permit follows from holding a
  // grant, not from anything a person does, so no scope of such a capability
  // can be given by use.
  const grantTrait = GRANT_TRAITS.find((t) => asArray(iface['traits']).includes(t));
  if (grantTrait !== undefined) {
    for (const name of Object.keys(scopes)) {
      if (!scopeGivenByUse(scopes, name)) continue;
      diags.add('contract.invalidConsent', joinPointer(`${p}/interface/scopes`, name, 'consent'), `scope ${name} is given by use, but the capability has the ${grantTrait} trait, which permits work that follows from holding a grant and not from anything a person does; a scope of this capability must be asked`);
    }
  }
  for (const [op, decl] of entriesOf(iface['operations'])) {
    const op_ = joinPointer(`${p}/interface/operations`, op);
    checkReservedName(op, op_, diags, 'operation name');
    checkFieldMap(ctx, own(decl, 'input'), `${op_}/input`, diags, true, scope.patterns);
    if (own(decl, 'output') !== undefined) checkTypeRef(ctx, own(decl, 'output'), `${op_}/output`, diags);
    const opScope = asString(own(decl, 'scope'));
    if (opScope !== undefined && !Object.hasOwn(scopes, opScope)) diags.add('scope.undeclared', `${op_}/scope`, `scope ${opScope} is not declared in scopes`);
    else if (opScope !== undefined && scopeGivenByUse(scopes, opScope) && own(decl, 'interactive') !== true && own(decl, 'effect') !== 'read') {
      diags.add('contract.invalidConsent', `${op_}/scope`, `operation ${op} is under scope ${opScope}, which is given by use, so it must be interactive or have effect read`);
    }
    if (isObject(decl) && isObject(decl['paging'])) checkPaging(decl, decl['paging'], scope, op_);
  }
  for (const [event, decl] of entriesOf(iface['events'])) {
    const ep = joinPointer(`${p}/interface/events`, event);
    checkReservedName(event, ep, diags, 'event name');
    checkFieldMap(ctx, own(decl, 'payload'), `${ep}/payload`, diags, true, scope.patterns);
    const evScope = asString(own(decl, 'scope'));
    if (evScope !== undefined && !Object.hasOwn(scopes, evScope)) diags.add('scope.undeclared', `${ep}/scope`, `scope ${evScope} is not declared in scopes`);
    else if (evScope !== undefined && scopeGivenByUse(scopes, evScope)) {
      diags.add('contract.invalidConsent', `${ep}/scope`, `event ${event} is under scope ${evScope}, which is given by use; no event may have a scope given by use`);
    }
  }
  if (asArray(iface['traits']).includes('egress') && !isObject(own(config, 'origin'))) {
    diags.add('contract.egressWithoutOrigin', `${p}/interface/traits`, 'a capability with the egress trait declares a config field named origin');
  }
}

/**
 * An operation that pages returns a map naming the `next` and `items`
 * members, `items` is a list, and `cursor` is an optional string input.
 * Types that do not resolve, and members whose type is not known, are not
 * checked further.
 */
function checkPaging(op: Obj, paging: Obj, scope: CatalogScope, p: string): void {
  const { diags } = scope;
  const output = op['output'];
  if (output === undefined) {
    diags.add('contract.invalidPaging', p, 'an operation that declares paging must have an output that is a map type naming the next and items members');
    return;
  }
  const type = staticTypes(scope.ctx).fromRef(output);
  if (isKnown(type)) {
    if (type.kind !== 'map') {
      diags.add('contract.invalidPaging', `${p}/output`, 'the output of an operation that declares paging must be a map type');
    } else {
      for (const key of ['next', 'items'] as const) {
        const member = asString(paging[key]);
        if (member === undefined) continue;
        const t = type.member(member);
        if (t === undefined) diags.add('contract.invalidPaging', `${p}/paging/${key}`, `the output names no member ${member}`);
        else if (key === 'items' && isKnown(t) && t.kind !== 'list') diags.add('contract.invalidPaging', `${p}/paging/items`, `the output member ${member} is not a list`);
      }
    }
  }
  const cursor = asString(paging['cursor']);
  if (cursor === undefined) return;
  const field = own(op['input'], cursor);
  if (!isObject(field)) diags.add('contract.invalidPaging', `${p}/paging/cursor`, `the input has no field ${cursor}`);
  else if (isRequiredField(field) || (field['type'] !== 'string' && field['type'] !== 'string?')) {
    diags.add('contract.invalidPaging', `${p}/paging/cursor`, `the input field ${cursor} must be optional and of type string or string?`);
  }
}

/**
 * Reports `uses.catalogNotFound` and `uses.catalogCycle` for a catalog's own
 * uses. A catalog not found is reported only when a registry was searched.
 */
function checkUses(scope: CatalogScope): void {
  const { catalog, links, diags } = scope;
  const link = links.get(catalog);
  if (link === undefined) return;
  for (const alias of scope.searched ? link.missing : []) {
    const ref = own(own(own(catalog, 'uses'), 'catalogs'), alias);
    diags.add('uses.catalogNotFound', joinPointer('/uses/catalogs', alias), `catalog ${String(own(ref, 'id'))} ${String(own(ref, 'version'))} was not found`);
  }
  const leadsBack = catalogsReaching(links, catalog);
  for (const [alias, used] of Object.entries(link.catalogs)) {
    if (leadsBack.has(used)) {
      diags.add('uses.catalogCycle', joinPointer('/uses/catalogs', alias), `catalog ${String(own(used, 'id'))} leads back to this catalog through uses.catalogs; catalogs may not use each other in a cycle`);
      return;
    }
  }
}

/** Every catalog from which `target` can be reached through resolved uses, `target` included, found in one pass. */
function catalogsReaching(links: Map<Catalog, CatalogLink>, target: Catalog): Set<Catalog> {
  const usedBy = new Map<Catalog, Catalog[]>();
  for (const [from, link] of links) {
    for (const to of Object.values(link.catalogs)) {
      const list = usedBy.get(to) ?? [];
      list.push(from);
      usedBy.set(to, list);
    }
  }
  const out = new Set<Catalog>([target]);
  const queue = [target];
  for (let i = 0; i < queue.length; i++) {
    for (const from of usedBy.get(queue[i]!) ?? []) {
      if (!out.has(from)) {
        out.add(from);
        queue.push(from);
      }
    }
  }
  return out;
}

/**
 * Checks a catalog: schema validation, then the catalog rules of
 * spec/0.2/validation.md. The catalogs it uses are resolved in the registry
 * (a use of the catalog's own id and a version it satisfies resolves to the
 * catalog itself), so references through them are checked. Without a
 * registry the check runs as with an empty one, so a catalog that uses
 * itself is still a cycle, except that a catalog it uses is not reported as
 * not found, since nothing was searched; references through such a catalog
 * are not checked. Never throws.
 */
export function checkCatalog(doc: unknown, registry?: Registry): CheckResult {
  const diags = new Diagnostics();
  try {
    if (preflight('catalog', doc, diags)) {
      const catalog = doc as Catalog;
      const links = new Map<Catalog, CatalogLink>();
      resolveCatalogUses(catalog, registry ?? NO_DOCUMENTS, links, catalog);
      const ctx = catalogTypeContext(catalog, links.get(catalog), (c) => links.get(c));
      const scope: CatalogScope = { catalog, ctx, links, diags, patterns: new PatternBudget(), searched: registry !== undefined };
      for (const alias of keysOf(own(own(catalog, 'uses'), 'catalogs'))) checkReservedName(alias, joinPointer('/uses/catalogs', alias), diags, 'alias');
      checkUses(scope);
      checkTypes(ctx, own(catalog, 'types'), '/types', diags);
      const contracts = asObject(own(catalog, 'contracts'));
      for (const [name, contract] of Object.entries(contracts)) {
        if (!isObject(contract)) continue;
        const p = joinPointer('/contracts', name);
        checkReservedName(name, p, diags, 'contract name');
        if (contract['kind'] === 'control') checkControl(name, contract, scope, p);
        else if (contract['kind'] === 'capability') checkCapability(contract, scope, p);
        const replacement = asString(own(contract['deprecated'], 'replacement'));
        if (replacement !== undefined) {
          const target = own(contracts, replacement);
          if (!isObject(target) || target['kind'] !== contract['kind'] || replacement === name) {
            diags.add('contract.unknownReference', `${p}/deprecated/replacement`, `${replacement} is not another ${String(contract['kind'])} contract in this catalog`);
          }
        }
        asArray(contract['requires']).forEach((req, i) => {
          const ref = asString(own(req, 'contract'));
          if (ref === undefined) return;
          const rp = `${p}/requires/${i}`;
          const found = catalogContract(links, catalog, ref);
          if (found === 'unresolved') return;
          const target = found?.contract as unknown as Obj | undefined;
          if (!isObject(target) || target['kind'] !== 'capability') {
            diags.add('contract.invalidRequires', `${rp}/contract`, `${ref} is not a capability contract of this catalog or of a catalog it uses`);
            return;
          }
          const declared = asObject(own(target['interface'], 'scopes'));
          asArray(own(req, 'scopes')).forEach((scope, j) => {
            if (typeof scope === 'string' && !Object.hasOwn(declared, scope)) {
              diags.add('contract.invalidRequires', `${rp}/scopes/${j}`, `${ref} declares no scope ${scope}`);
            }
          });
        });
      }
    }
  } catch (e) {
    diags.add('document.invalid', '', `the catalog could not be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { ok: !diags.hasErrors, diagnostics: sortDiagnostics(diags.list) };
}

/**
 * Checks a design system: schema validation, the required tokens and, when a
 * registry is given, that variant presets name control contracts and set only
 * props those contracts declare. Never throws.
 */
export function checkDesign(doc: unknown, registry?: Registry): CheckResult {
  const diags = new Diagnostics();
  const patterns = new PatternBudget();
  try {
    if (preflight('design', doc, diags)) {
      const tokens = own(doc, 'tokens');
      for (const [group, required] of [['color', REQUIRED_COLOR_TOKENS], ['space', REQUIRED_SPACE_TOKENS]] as const) {
        const present = own(tokens, group);
        const missing = required.filter((t) => !Object.hasOwn(asObject(present), t));
        if (missing.length > 0) {
          const pointer = isObject(present) ? `/tokens/${group}` : isObject(tokens) ? '/tokens' : '';
          diags.add('design.missingToken', pointer, `the ${group} tokens ${missing.join(', ')} are required`);
        }
      }
      for (const [group, values] of entriesOf(tokens)) {
        for (const name of keysOf(values)) checkReservedName(name, joinPointer('/tokens', group, name), diags, 'token name');
      }
      for (const [mode, groups] of entriesOf(own(doc, 'modes'))) {
        checkReservedName(mode, joinPointer('/modes', mode), diags, 'mode name');
        for (const [group, values] of entriesOf(groups)) {
          const base = own(tokens, group);
          for (const name of keysOf(values)) {
            const tp = joinPointer('/modes', mode, group, name);
            checkReservedName(name, tp, diags, 'token name');
            if (!Object.hasOwn(asObject(base), name)) diags.add('design.unknownModeToken', tp, `mode ${mode} overrides ${group}.${name}, which the base tokens do not define`);
          }
        }
      }
      // Catalogs are linked once, however many variant keys name them.
      const links = new Map<Catalog, CatalogLink>();
      const contexts = new Map<Catalog, TypeContext>();
      for (const [key, presets] of entriesOf(own(doc, 'variants'))) {
        const vp = joinPointer('/variants', key);
        for (const name of keysOf(presets)) checkReservedName(name, joinPointer(vp, name), diags, 'variant name');
        const colon = key.lastIndexOf(':');
        if (colon < 0) continue;
        const catalogId = key.slice(0, colon);
        const contractName = key.slice(colon + 1);
        let catalog: Catalog | undefined;
        try {
          catalog = (registry ?? NO_DOCUMENTS).catalog(catalogId, '*');
        } catch {
          catalog = undefined;
        }
        if (!isObject(catalog)) continue;
        const contract = own(own(catalog, 'contracts'), contractName);
        if (!isObject(contract) || contract['kind'] !== 'control') {
          diags.add('design.unknownContract', vp, `catalog ${catalogId} ${String(catalog.version)} has no control contract ${contractName}`);
          continue;
        }
        const props = asObject(own(contract['interface'], 'props'));
        let ctx = contexts.get(catalog);
        if (ctx === undefined) {
          resolveCatalogUses(catalog, registry ?? NO_DOCUMENTS, links);
          ctx = catalogTypeContext(catalog, links.get(catalog), (c) => links.get(c));
          contexts.set(catalog, ctx);
        }
        for (const [variant, preset] of entriesOf(presets)) {
          for (const [prop, value] of entriesOf(preset)) {
            const pp = joinPointer(vp, variant, prop);
            const decl = own(props, prop);
            if (isObject(decl)) checkLiteral(ctx, decl['type'], value, pp, diags, `prop ${prop}`, patterns);
            else diags.add('design.unknownVariantProp', pp, `${contractName} has no prop ${prop}`);
          }
        }
      }
    }
  } catch (e) {
    diags.add('document.invalid', '', `the design system could not be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { ok: !diags.hasErrors, diagnostics: sortDiagnostics(diags.list) };
}
