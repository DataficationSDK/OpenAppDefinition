/** Semantic checks for catalogs and design systems. */
import { RESERVED_WORDS } from '@openappdefinition/expr';
import { checkFieldMap, checkLiteral, checkReservedName, preflight } from './check.ts';
import type { CheckResult } from './check.ts';
import { Diagnostics, sortDiagnostics } from './diagnostics.ts';
import type { Catalog } from './model.ts';
import { joinPointer } from './pointer.ts';
import type { Registry } from './registry.ts';
import { catalogTypeContext, checkTypeRef, checkTypes, sameTypeRef } from './types.ts';
import type { TypeContext } from './types.ts';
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

function checkControl(name: string, contract: Obj, contracts: Obj, ctx: TypeContext, p: string, diags: Diagnostics): void {
  const iface = asObject(contract['interface']);
  const props = asObject(iface['props']);
  checkFieldMap(ctx, props, `${p}/interface/props`, diags);
  checkFieldMap(ctx, iface['outputs'], `${p}/interface/outputs`, diags);
  for (const output of keysOf(iface['outputs'])) {
    if (Object.hasOwn(props, output)) {
      diags.add('contract.outputShadowsProp', joinPointer(`${p}/interface/outputs`, output), `output ${output} has the same name as a prop of ${name}`);
    }
  }
  for (const [event, decl] of entriesOf(iface['events'])) {
    const ep = joinPointer(`${p}/interface/events`, event);
    checkReservedName(event, ep, diags, 'event name');
    checkFieldMap(ctx, own(decl, 'payload'), `${ep}/payload`, diags);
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
    const target = own(contracts, degradeTo);
    if (!isObject(target) || target['kind'] !== 'control' || degradeTo === name) {
      diags.add('contract.unknownReference', `${p}/surfaces/${surface}/degradeTo`, `${degradeTo} is not another control contract in this catalog`);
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

function checkCapability(contract: Obj, ctx: TypeContext, p: string, diags: Diagnostics): void {
  const iface = asObject(contract['interface']);
  const scopes = asObject(iface['scopes']);
  for (const scope of Object.keys(scopes)) checkScopeName(scope, joinPointer(`${p}/interface/scopes`, scope), diags);
  const config = asObject(iface['config']);
  checkFieldMap(ctx, config, `${p}/interface/config`, diags);
  for (const [op, decl] of entriesOf(iface['operations'])) {
    const op_ = joinPointer(`${p}/interface/operations`, op);
    checkReservedName(op, op_, diags, 'operation name');
    checkFieldMap(ctx, own(decl, 'input'), `${op_}/input`, diags);
    if (own(decl, 'output') !== undefined) checkTypeRef(ctx, own(decl, 'output'), `${op_}/output`, diags);
    const scope = asString(own(decl, 'scope'));
    if (scope !== undefined && !Object.hasOwn(scopes, scope)) diags.add('scope.undeclared', `${op_}/scope`, `scope ${scope} is not declared in scopes`);
  }
  for (const [event, decl] of entriesOf(iface['events'])) {
    const ep = joinPointer(`${p}/interface/events`, event);
    checkReservedName(event, ep, diags, 'event name');
    checkFieldMap(ctx, own(decl, 'payload'), `${ep}/payload`, diags);
    const scope = asString(own(decl, 'scope'));
    if (scope !== undefined && !Object.hasOwn(scopes, scope)) diags.add('scope.undeclared', `${ep}/scope`, `scope ${scope} is not declared in scopes`);
  }
  if (asArray(iface['traits']).includes('egress') && !isObject(own(config, 'origin'))) {
    diags.add('contract.egressWithoutOrigin', `${p}/interface/traits`, 'a capability with the egress trait declares a config field named origin');
  }
}

/**
 * Checks a catalog: schema validation, then the catalog rules of
 * spec/0.1/validation.md. Never throws.
 */
export function checkCatalog(doc: unknown): CheckResult {
  const diags = new Diagnostics();
  try {
    if (preflight('catalog', doc, diags)) {
      const catalog = doc as Catalog;
      const ctx = catalogTypeContext(catalog);
      checkTypes(ctx, own(catalog, 'types'), '/types', diags);
      const contracts = asObject(own(catalog, 'contracts'));
      for (const [name, contract] of Object.entries(contracts)) {
        if (!isObject(contract)) continue;
        const p = joinPointer('/contracts', name);
        checkReservedName(name, p, diags, 'contract name');
        if (contract['kind'] === 'control') checkControl(name, contract, contracts, ctx, p, diags);
        else if (contract['kind'] === 'capability') checkCapability(contract, ctx, p, diags);
        const replacement = asString(own(contract['deprecated'], 'replacement'));
        if (replacement !== undefined) {
          const target = own(contracts, replacement);
          if (!isObject(target) || target['kind'] !== contract['kind'] || replacement === name) {
            diags.add('contract.unknownReference', `${p}/deprecated/replacement`, `${replacement} is not another ${String(contract['kind'])} contract in this catalog`);
          }
        }
        asArray(contract['requires']).forEach((req, i) => {
          const ref = asString(own(req, 'contract'));
          if (ref === undefined || ref.includes(':')) return;
          const rp = `${p}/requires/${i}`;
          const target = own(contracts, ref);
          if (!isObject(target) || target['kind'] !== 'capability') {
            diags.add('contract.invalidRequires', `${rp}/contract`, `${ref} is not a capability contract in this catalog`);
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
      for (const [key, presets] of entriesOf(own(doc, 'variants'))) {
        const vp = joinPointer('/variants', key);
        for (const name of keysOf(presets)) checkReservedName(name, joinPointer(vp, name), diags, 'variant name');
        if (registry === undefined) continue;
        const colon = key.lastIndexOf(':');
        if (colon < 0) continue;
        const catalogId = key.slice(0, colon);
        const contractName = key.slice(colon + 1);
        let catalog: Catalog | undefined;
        try {
          catalog = registry.catalog(catalogId, '*');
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
        const ctx = catalogTypeContext(catalog);
        for (const [variant, preset] of entriesOf(presets)) {
          for (const [prop, value] of entriesOf(preset)) {
            const pp = joinPointer(vp, variant, prop);
            const decl = own(props, prop);
            if (isObject(decl)) checkLiteral(ctx, decl['type'], value, pp, diags, `prop ${prop}`);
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
