/**
 * Design systems (contracts.md section 6): which one applies, the tokens of
 * the active mode in the specification's own shape, and variant presets.
 * Token values are checked before they reach a tree, so a painter can put
 * them into its styling without escaping them.
 */
import type { Design, Linked, Registry } from '@openappdefinition/core';
import { DEFAULT_DESIGN, DEFAULT_DESIGN_ID, DEFAULT_DESIGN_RANGE } from './default-design.ts';
import { define, isObject, own } from './json.ts';
import type { DesignTokens, ResolvedDesign, TypeStyle, ViewDiagnostic } from './types.ts';

export type TokenGroup = keyof DesignTokens;
export const TOKEN_GROUPS: readonly TokenGroup[] = ['color', 'space', 'type', 'radius', 'motion'];

const NAME = /^[a-z][a-zA-Z0-9]*$/;
const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const FAMILY = /^[A-Za-z0-9 _-]{1,64}$/;

function tokenValue(group: TokenGroup, value: unknown): unknown {
  switch (group) {
    case 'color':
      return typeof value === 'string' && COLOR.test(value) ? value : undefined;
    case 'space':
    case 'radius':
    case 'motion':
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e6 ? value : undefined;
    case 'type': {
      if (!isObject(value)) return undefined;
      const { family, size, weight, lineHeight } = value;
      if (typeof family !== 'string' || !FAMILY.test(family)) return undefined;
      if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > 1e4) return undefined;
      if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 1 || weight > 1000) return undefined;
      const out: TypeStyle = { family, size, weight };
      if (lineHeight !== undefined) {
        if (typeof lineHeight !== 'number' || !Number.isFinite(lineHeight) || lineHeight <= 0 || lineHeight > 100) return undefined;
        out.lineHeight = lineHeight;
      }
      return out;
    }
  }
}

function emptyTokens(): DesignTokens {
  return { color: {}, space: {}, type: {}, radius: {}, motion: {} };
}

/** Copies the valid tokens of `source` over `into`, reporting the invalid ones. */
function overlay(into: DesignTokens, source: unknown, label: string, diags: ViewDiagnostic[]): void {
  for (const group of TOKEN_GROUPS) {
    const values = own(source, group);
    if (!isObject(values)) continue;
    for (const [name, raw] of Object.entries(values)) {
      const v = NAME.test(name) ? tokenValue(group, raw) : undefined;
      if (v === undefined) {
        diags.push({ code: 'view.design', message: `${label} token ${JSON.stringify(`${group}.${name.slice(0, 64)}`)} is not a valid ${group} token and is ignored` });
        continue;
      }
      define(into[group] as Record<string, unknown>, name, v);
    }
  }
}

function offers(design: Design, mode: string | null): boolean {
  return mode !== null && isObject(own(design.modes, mode));
}

/** The design system that applies to a view, resolved once per mode. */
export class DesignContext {
  readonly resolved: ResolvedDesign;
  readonly diagnostics: ViewDiagnostic[] = [];
  private readonly chosen: Design;
  private readonly fallback: Design;
  private readonly own: DesignTokens;

  constructor(linked: Linked, registry: Registry | undefined, mode: string | null) {
    let fallback: Design | undefined;
    try {
      fallback = registry?.design(DEFAULT_DESIGN_ID, DEFAULT_DESIGN_RANGE);
    } catch {
      fallback = undefined;
    }
    this.fallback = isObject(fallback) ? fallback : DEFAULT_DESIGN;
    const named = own(own(linked.definition, 'uses'), 'design');
    if (isObject(named) && linked.design === undefined) {
      this.diagnostics.push({ code: 'view.design', message: `design system ${JSON.stringify(String(own(named, 'id')).slice(0, 128))} was not found; the default design system applies`, pointer: '/uses/design' });
    }
    this.chosen = isObject(named) && isObject(linked.design) ? linked.design : this.fallback;
    const active = offers(this.chosen, mode) ? mode : null;
    if (mode !== null && active === null) this.diagnostics.push({ code: 'view.design', message: `the design system offers no ${JSON.stringify(mode.slice(0, 64))} mode; the base tokens apply` });
    const tokens = emptyTokens();
    const quiet: ViewDiagnostic[] = [];
    overlay(tokens, this.fallback.tokens, 'the default design system', quiet);
    if (active !== null && offers(this.fallback, active)) overlay(tokens, own(this.fallback.modes, active), 'the default design system', quiet);
    this.own = emptyTokens();
    overlay(this.own, this.chosen.tokens, 'the design system', this.diagnostics);
    if (active !== null) overlay(this.own, own(this.chosen.modes, active), `the design system's ${active} mode`, this.diagnostics);
    for (const group of TOKEN_GROUPS) Object.assign(tokens[group], this.own[group]);
    this.resolved = { id: String(this.chosen.id), version: String(this.chosen.version), mode: active, tokens };
  }

  /** Whether a token is the chosen design system's own (`own`), comes from the default one (`default`), or exists in neither. */
  token(group: TokenGroup, name: string): 'own' | 'default' | 'none' {
    if (Object.hasOwn(this.own[group], name)) return 'own';
    if (Object.hasOwn(this.resolved.tokens[group], name)) return 'default';
    return 'none';
  }

  /** The preset of a variant for a fully qualified control, from the chosen design system or else the default one. */
  variant(control: string, name: string): { preset: Record<string, unknown>; from: 'own' | 'default' } | undefined {
    const mine = own(own(this.chosen.variants, control), name);
    if (isObject(mine)) return { preset: mine, from: 'own' };
    if (this.chosen === this.fallback) return undefined;
    const theirs = own(own(this.fallback.variants, control), name);
    return isObject(theirs) ? { preset: theirs, from: 'default' } : undefined;
  }
}
