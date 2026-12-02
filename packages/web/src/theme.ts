/**
 * Design system tokens as CSS custom properties (contracts.md section 6).
 *
 * Design systems come from third parties, so every token value is validated
 * before it is set, and it is set through the CSS object model one property
 * at a time. No style text is ever built from a token value, and a value
 * that does not match its group's form is skipped and reported, so a token
 * can never inject CSS or load a resource.
 */
import { designInMode } from '@openappdefinition/view';
import type { ResolvedDesign } from '@openappdefinition/view';
import { servedWithoutRightToLeftScript } from './paint/fonts.ts';

export type TokenGroup = 'color' | 'space' | 'type' | 'radius' | 'motion' | 'shadow';

export interface TypeToken {
  family: string;
  size: number;
  weight: number;
  lineHeight?: number;
}

/** Tokens in the specification's shape, already merged with the active mode. */
export interface Tokens {
  color?: Record<string, string>;
  space?: Record<string, number>;
  type?: Record<string, TypeToken>;
  radius?: Record<string, number>;
  motion?: Record<string, number>;
  /** Levels of shadow: how far down it falls and how soft it is, in density-independent units, and how opaque it is. */
  shadow?: Record<string, { offset: number; blur: number; opacity: number }>;
}

/** A design system document, as far as this module reads it. */
export interface DesignSystem {
  tokens?: Tokens;
  modes?: Record<string, Tokens>;
}

export interface TokenProblem {
  /** `group.name`, or the group alone when the group itself is malformed. */
  token: string;
  reason: string;
}

export interface TokenResult {
  /** Custom property names that were set. */
  applied: string[];
  problems: TokenProblem[];
}

const GROUPS: readonly TokenGroup[] = ['color', 'space', 'type', 'radius', 'motion', 'shadow'];
const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const GENERIC_FAMILIES = new Set(['system-ui', 'serif', 'sans-serif', 'monospace']);
// A family name that can be written as a quoted CSS string without any escape.
const FAMILY_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,79}$/u;
const MAX_TOKENS_PER_GROUP = 256;

/** `surfaceRaised` becomes `surface-raised`. */
export function kebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase();
}

/**
 * The custom property for a token: `--oad-color-surface-raised`,
 * `--oad-space-small`, and for type tokens one per field:
 * `--oad-type-body-family`, `-size`, `-weight`, `-line-height`.
 */
export function tokenProperty(group: TokenGroup, name: string, field?: 'family' | 'size' | 'weight' | 'line-height'): string {
  const base = `--oad-${group}-${kebab(name)}`;
  return field === undefined ? base : `${base}-${field}`;
}

/** `var(--oad-color-accent)`, for code that styles elements with tokens. */
export function tokenVar(group: TokenGroup, name: string, field?: 'family' | 'size' | 'weight' | 'line-height'): string {
  return `var(${tokenProperty(group, name, field)})`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Own enumerable data properties only: accessors are never called. */
function dataEntries(obj: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const key of Object.keys(obj)) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    if (d !== undefined && 'value' in d) out.push([key, d.value]);
  }
  return out;
}

function nonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000;
}

function px(n: number): string {
  return `${Number(n.toFixed(4))}px`;
}

/**
 * The CSS value for a font family token: a generic name, or a quoted name
 * followed by a generic fallback. In a region that reads right to left
 * (`direction` `rtl`), a typeface the host serves itself that holds no
 * script written right to left gives way to the system's interface
 * typeface, so the region's letters, and the Latin words among them, come
 * from one family that holds them all. A typeface the host does not serve
 * stays first in either direction.
 */
export function familyValue(family: unknown, direction: 'ltr' | 'rtl' = 'ltr'): string | undefined {
  if (typeof family !== 'string') return undefined;
  if (GENERIC_FAMILIES.has(family)) return family === 'system-ui' ? 'system-ui, sans-serif' : family;
  if (!FAMILY_NAME.test(family)) return undefined;
  if (direction === 'rtl' && servedWithoutRightToLeftScript(family)) return 'system-ui, sans-serif';
  return `"${family}", system-ui, sans-serif`;
}

/**
 * Turns tokens into custom property assignments, validating every value.
 * Family values are written for a region of the given direction
 * (`familyValue`). Pure: nothing is set.
 */
export function tokenDeclarations(tokens: unknown, direction: 'ltr' | 'rtl' = 'ltr'): { declarations: [string, string][]; problems: TokenProblem[] } {
  const declarations: [string, string][] = [];
  const problems: TokenProblem[] = [];
  if (!isPlainObject(tokens)) return { declarations, problems: [{ token: 'tokens', reason: 'tokens must be an object' }] };
  for (const [group, raw] of dataEntries(tokens)) {
    if (!(GROUPS as readonly string[]).includes(group)) {
      problems.push({ token: group.slice(0, 64), reason: 'not a token group of this version' });
      continue;
    }
    if (!isPlainObject(raw)) {
      problems.push({ token: group, reason: 'a token group must be an object' });
      continue;
    }
    const entries = dataEntries(raw);
    if (entries.length > MAX_TOKENS_PER_GROUP) problems.push({ token: group, reason: `only the first ${MAX_TOKENS_PER_GROUP} tokens are used` });
    for (const [name, value] of entries.slice(0, MAX_TOKENS_PER_GROUP)) {
      const token = `${group}.${name.slice(0, 64)}`;
      if (!TOKEN_NAME.test(name)) {
        problems.push({ token, reason: 'a token name must be letters and digits, starting with a letter' });
        continue;
      }
      const g = group as TokenGroup;
      switch (g) {
        case 'color':
          if (typeof value === 'string' && COLOR.test(value)) declarations.push([tokenProperty(g, name), value.toLowerCase()]);
          else problems.push({ token, reason: 'a color must be #rrggbb or #rrggbbaa' });
          break;
        case 'space':
        case 'radius':
          if (nonNegative(value)) declarations.push([tokenProperty(g, name), px(value)]);
          else problems.push({ token, reason: 'must be a finite, non-negative number' });
          break;
        case 'motion':
          if (nonNegative(value)) declarations.push([tokenProperty(g, name), `${Number(value.toFixed(3))}ms`]);
          else problems.push({ token, reason: 'a duration must be a finite, non-negative number of milliseconds' });
          break;
        case 'shadow': {
          // A shadow is drawn by the canvas from the design itself; it becomes no custom property.
          const fields = isPlainObject(value) ? Object.fromEntries(dataEntries(value)) : undefined;
          const opacity = fields?.['opacity'];
          if (fields === undefined || !nonNegative(fields['offset']) || !nonNegative(fields['blur']) || typeof opacity !== 'number' || !(opacity >= 0 && opacity <= 1)) problems.push({ token, reason: 'a shadow must be an object with offset and blur, finite non-negative numbers, and opacity from 0 to 1' });
          break;
        }
        case 'type': {
          if (!isPlainObject(value)) {
            problems.push({ token, reason: 'a type token must be an object with family, size and weight' });
            break;
          }
          const fields = Object.fromEntries(dataEntries(value));
          const family = familyValue(fields['family'], direction);
          const size = fields['size'];
          const weight = fields['weight'];
          const lineHeight = fields['lineHeight'];
          const bad: string[] = [];
          if (family === undefined) bad.push('family must be system-ui, serif, sans-serif, monospace or a plain font name');
          if (!nonNegative(size)) bad.push('size must be a finite, non-negative number');
          if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 1 || weight > 1000) bad.push('weight must be an integer from 1 to 1000');
          if (lineHeight !== undefined && !(nonNegative(lineHeight) && lineHeight > 0 && lineHeight <= 10)) bad.push('lineHeight must be a positive multiple of the size');
          if (bad.length > 0) {
            problems.push({ token, reason: bad.join('; ') });
            break;
          }
          declarations.push([tokenProperty(g, name, 'family'), family as string]);
          declarations.push([tokenProperty(g, name, 'size'), px(size as number)]);
          declarations.push([tokenProperty(g, name, 'weight'), String(weight)]);
          if (lineHeight !== undefined) declarations.push([tokenProperty(g, name, 'line-height'), String(Number((lineHeight as number).toFixed(4)))]);
          break;
        }
      }
    }
  }
  return { declarations, problems };
}

const applied = new WeakMap<object, Set<string>>();

/**
 * Sets the tokens as custom properties on `root` through its
 * `CSSStyleDeclaration`. Properties set by an earlier call and absent now
 * are removed, so switching modes leaves nothing stale. Invalid values are
 * skipped and reported.
 */
/** Relative luminance of a `#rrggbb` colour (WCAG 2). */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (v: number): number => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0] as number) + 0.7152 * f(c[1] as number) + 0.0722 * f(c[2] as number);
}

/** The contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `a` mixed with `b`, `share` of `a` (0 to 1), as `#rrggbb`. */
function mix(a: string, b: string, share: number): string {
  return `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(a.slice(i, i + 2), 16) * share + Number.parseInt(b.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
}

const HEX6 = /^#[0-9a-fA-F]{6}$/;

/**
 * Muted text that stays readable: when a design's muted text reaches less
 * than 4.5 to 1 on its surface while its text does (as when a mode names
 * only text and surface and keeps the base mode's muted colour), the muted
 * colour is derived from the text colour, mixed towards the surface only as
 * far as it stays readable. Anything else is returned as it is.
 */
export function readableMuted(text: string | undefined, muted: string | undefined, surface: string | undefined): string | undefined {
  if (text === undefined || surface === undefined || !HEX6.test(text) || !HEX6.test(surface)) return muted;
  if (muted !== undefined && HEX6.test(muted) && contrastRatio(muted, surface) >= 4.5) return muted;
  if (contrastRatio(text, surface) < 4.5) return muted;
  for (let share = 0.6; share < 1; share += 0.05) {
    const candidate = mix(text, surface, share);
    if (contrastRatio(candidate, surface) >= 4.5) return candidate;
  }
  return text;
}

export function applyTokens(root: HTMLElement, tokens: unknown, direction: 'ltr' | 'rtl' = 'ltr'): TokenResult {
  const { declarations, problems } = tokenDeclarations(tokens, direction);
  const value = (name: string): string | undefined => declarations.find(([n]) => n === name)?.[1];
  const muted = readableMuted(value('--oad-color-text'), value('--oad-color-text-muted'), value('--oad-color-surface'));
  const at = declarations.findIndex(([n]) => n === '--oad-color-text-muted');
  if (at >= 0 && muted !== undefined) declarations[at] = ['--oad-color-text-muted', muted];
  const previous = applied.get(root) ?? new Set<string>();
  const now = new Set<string>();
  for (const [name, value] of declarations) {
    root.style.setProperty(name, value);
    now.add(name);
  }
  for (const name of previous) if (!now.has(name)) root.style.removeProperty(name);
  applied.set(root, now);
  return { applied: [...now], problems };
}

/**
 * Styles an element of the app's own (its frame, its drawing) with the app's
 * resolved design (a surface's `design`) in the mode of this page, `mode`
 * (`light` for the base tokens), and sets its `data-mode`, so every part of
 * one page is drawn in that page's mode. A design that carries no `modes`
 * is drawn in its own mode. The families are written for the direction the
 * app reads in, `direction` (`familyValue`). Returns the text of what is
 * applied, and does nothing when it equals `last`.
 */
export function applyAppDesign(el: HTMLElement, design: unknown, mode: string, last: string, direction: 'ltr' | 'rtl' = 'ltr'): string {
  const inMode = isPlainObject(design) ? designInMode(design as unknown as ResolvedDesign, mode === 'light' ? null : mode) : undefined;
  const tokens = isPlainObject(inMode?.tokens) ? inMode.tokens : {};
  const drawn = typeof inMode?.mode === 'string' ? inMode.mode : 'light';
  const text = JSON.stringify([drawn, direction, tokens]);
  if (text === last) return last;
  applyTokens(el, tokens, direction);
  el.setAttribute('data-mode', drawn === 'dark' ? 'dark' : drawn === 'light' ? 'light' : 'other');
  return text;
}

const regionFamilies = new WeakMap<object, Set<string>>();

/**
 * The families of an app's design (`design` in the page's `mode`) written
 * on the element of a region that reads in its own direction, an embedded
 * part shown in another language or direction than the app around it, so
 * the region's text styles follow the region's direction as the app's
 * follow the app's. Without a `direction` the families set here before are
 * taken away and the element takes the app's again.
 */
export function applyRegionFamilies(el: HTMLElement, design: unknown, mode: string, direction: 'ltr' | 'rtl' | undefined): void {
  const now = new Set<string>();
  if (direction !== undefined) {
    const inMode = isPlainObject(design) ? designInMode(design as unknown as ResolvedDesign, mode === 'light' ? null : mode) : undefined;
    const type = isPlainObject(inMode?.tokens) ? (inMode.tokens as Record<string, unknown>)['type'] : undefined;
    for (const [name, value] of tokenDeclarations({ type: isPlainObject(type) ? type : {} }, direction).declarations) {
      if (!name.endsWith('-family')) continue;
      if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
      now.add(name);
    }
  }
  for (const name of regionFamilies.get(el) ?? []) if (!now.has(name)) el.style.removeProperty(name);
  if (now.size > 0) regionFamilies.set(el, now);
  else regionFamilies.delete(el);
}

/**
 * The tokens of a design system with a mode applied. A mode overrides base
 * tokens of the same name; a token a mode introduces that the base lacks is
 * ignored and reported, as contracts.md section 6 forbids it. An unknown
 * mode is ignored.
 */
export function resolveTokens(design: unknown, mode?: string): { tokens: Tokens; problems: TokenProblem[] } {
  const problems: TokenProblem[] = [];
  if (!isPlainObject(design)) return { tokens: {}, problems: [{ token: 'design', reason: 'a design system must be an object' }] };
  const base = isPlainObject(design['tokens']) ? design['tokens'] : {};
  const out: Record<string, Record<string, unknown>> = Object.create(null) as Record<string, Record<string, unknown>>;
  for (const [group, raw] of dataEntries(base)) {
    if (!(GROUPS as readonly string[]).includes(group)) {
      problems.push({ token: group.slice(0, 64), reason: 'not a token group of this version' });
      continue;
    }
    if (isPlainObject(raw)) out[group] = Object.fromEntries(dataEntries(raw));
  }
  const modes = design['modes'];
  if (mode !== undefined && isPlainObject(modes)) {
    const overrides = Object.getOwnPropertyDescriptor(modes, mode)?.value as unknown;
    if (isPlainObject(overrides)) {
      for (const [group, raw] of dataEntries(overrides)) {
        if (!isPlainObject(raw)) continue;
        const target = out[group];
        for (const [name, value] of dataEntries(raw)) {
          if (target === undefined || !Object.hasOwn(target, name)) {
            problems.push({ token: `${group}.${name.slice(0, 64)}`, reason: `the ${mode.slice(0, 32)} mode introduces a token the base does not define` });
            continue;
          }
          target[name] = value;
        }
      }
    }
  }
  return { tokens: Object.fromEntries(Object.entries(out)) as Tokens, problems };
}

/** Mode names a design system offers. */
export function modesOf(design: unknown): string[] {
  if (!isPlainObject(design) || !isPlainObject(design['modes'])) return [];
  return Object.keys(design['modes']);
}
