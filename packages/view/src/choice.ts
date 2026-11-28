/**
 * How a host draws a `core:choice`: the options it offers and the form it
 * gives them. The web host draws a choice by these functions and the text of
 * a view names the form by them, so that what a writer reads and what a
 * person sees cannot differ.
 */
import { isObject } from './json.ts';

export type ChoiceValue = string | number | boolean;

/** An option as a host offers it. */
export interface ChoiceOption {
  /** How the host names the option: text is its own name; a number or a boolean is marked, so that 3 and "3" stay two options. */
  key: string;
  value: ChoiceValue;
  /** The option's own label as the app gives it, not cleaned; undefined when it gives none. */
  label: string | undefined;
  description: string | undefined;
  /** The option's symbol, when the host draws it. */
  icon: string | undefined;
  /** True when the option names a symbol, whether or not the host draws it. */
  iconNamed: boolean;
  /** The design color the option names, as a canvas fill names one. */
  swatch: string | undefined;
}

/** Up to this many options are offered as radio buttons; more as a drop-down. */
export const RADIO_LIMIT = 4;

/** Up to this many options that all have a color, or all a symbol, are offered as a palette. */
export const PALETTE_LIMIT = 12;

/** A palette of colors, a palette of symbols, radio buttons or a drop-down. */
export type ChoiceForm = 'swatch' | 'icon' | 'radio' | 'select';

export function choiceKey(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return `\u0000n${v}`;
  if (typeof v === 'boolean') return `\u0000b${v}`;
  return undefined;
}

function text(o: Record<string, unknown>, k: string): string | undefined {
  const v = Object.hasOwn(o, k) ? o[k] : undefined;
  return typeof v === 'string' ? v : undefined;
}

/**
 * The options a host offers, in their order: each map with a value that is
 * text, a finite number or a boolean, the first of each value only.
 * `drawsIcon` says which symbols the host draws.
 */
export function choiceOptions(options: unknown, drawsIcon: (name: string) => boolean): ChoiceOption[] {
  const out: ChoiceOption[] = [];
  const seen = new Set<string>();
  for (const o of Array.isArray(options) ? options : []) {
    if (!isObject(o)) continue;
    const value = Object.hasOwn(o, 'value') ? o['value'] : undefined;
    const key = choiceKey(value);
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    const icon = text(o, 'icon');
    out.push({ key, value: value as ChoiceValue, label: text(o, 'label'), description: text(o, 'description'), icon: icon !== undefined && drawsIcon(icon) ? icon : undefined, iconNamed: icon !== undefined, swatch: text(o, 'swatch') });
  }
  return out;
}

/**
 * How a choice is drawn: a palette of colors when every option has a
 * `swatch`, a palette of symbols when every option has a symbol the host
 * draws (an option without one would be an empty button), both at most
 * `PALETTE_LIMIT` options; otherwise radio buttons up to `RADIO_LIMIT`
 * options and a drop-down beyond.
 */
export function choiceForm(options: readonly { icon?: string | undefined; swatch?: string | undefined }[]): ChoiceForm {
  if (options.length > 0 && options.length <= PALETTE_LIMIT) {
    if (options.every((o) => o.swatch !== undefined)) return 'swatch';
    if (options.every((o) => o.icon !== undefined)) return 'icon';
  }
  return options.length <= RADIO_LIMIT && options.length > 0 ? 'radio' : 'select';
}

/** The role a host gives a choice drawn in this form: one radio group for a palette and radio buttons, a combo box for a drop-down. */
export function choiceRole(form: ChoiceForm): 'radiogroup' | 'combobox' {
  return form === 'select' ? 'combobox' : 'radiogroup';
}

/**
 * The mark the host shows for an option: in a palette its color or its
 * symbol in place of its label; with radio buttons its color, or else its
 * symbol, before its label; in a drop-down none.
 */
export function optionMark(o: { icon?: string | undefined; swatch?: string | undefined }, form: ChoiceForm): { kind: 'swatch' | 'icon'; name: string } | undefined {
  if (form === 'select') return undefined;
  if (form === 'icon' && o.icon !== undefined) return { kind: 'icon', name: o.icon };
  if (o.swatch !== undefined) return { kind: 'swatch', name: o.swatch };
  return o.icon !== undefined ? { kind: 'icon', name: o.icon } : undefined;
}

/** Why options that name colors or symbols are not drawn as a palette. */
export type PaletteMiss =
  | { reason: 'many'; count: number }
  | { reason: 'mixed' }
  | { reason: 'lacks'; option: ChoiceOption; kind: 'swatch' | 'icon' };

/**
 * Why a choice whose options name colors or symbols is not drawn as a
 * palette, or undefined when it is one or none of its options names either:
 * more than `PALETTE_LIMIT` options; colors on some options and symbols on
 * the others; or the first option without the picture most options have
 * (a color when as many name one), where a symbol the host does not draw
 * counts as none.
 */
export function paletteMiss(options: readonly ChoiceOption[]): PaletteMiss | undefined {
  const form = choiceForm(options);
  if (form === 'swatch' || form === 'icon') return undefined;
  const colors = options.filter((o) => o.swatch !== undefined).length;
  const symbols = options.filter((o) => o.iconNamed).length;
  if (colors === 0 && symbols === 0) return undefined;
  if (options.length > PALETTE_LIMIT) return { reason: 'many', count: options.length };
  if (colors > 0 && options.some((o) => o.icon !== undefined) && options.every((o) => o.swatch !== undefined || o.icon !== undefined)) return { reason: 'mixed' };
  const kind = colors >= symbols ? 'swatch' : 'icon';
  const lacking = options.find((o) => (kind === 'swatch' ? o.swatch === undefined : o.icon === undefined))!;
  return { reason: 'lacks', option: lacking, kind };
}
