/**
 * The explanation and the agent manifest are the same on every machine, so
 * they read every fixed-text place in the app's default language (core.md
 * section 12.6): a reference `=t('key')` there shows the default text of its
 * key, never the characters of the reference.
 */
import { appLanguages, fixedText, fixedTextPlaces, parsePointer } from '@openappdefinition/core';
import type { Definition, Linked } from '@openappdefinition/core';
import { isObject, own } from './util.ts';
import type { Obj } from './util.ts';

function setOwnValue(target: Obj | unknown[], key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * A definition whose fixed-text references are replaced by the default
 * language's texts. Only the objects on the way to a replaced place are
 * copied; a definition with no reference comes back as it is.
 */
function withDefaultTexts(definition: Definition): Definition {
  const places = fixedTextPlaces(definition)
    .map((place) => ({ ...place, text: fixedText(definition, place.value, null) }))
    .filter((place) => place.text !== place.value);
  if (places.length === 0) return definition;
  const root: Obj = { ...(definition as unknown as Obj) };
  const copied = new Set<unknown>([root]);
  for (const place of places) {
    const tokens = parsePointer(place.pointer);
    if (tokens === undefined || tokens.length === 0) continue;
    let node: Obj | unknown[] = root;
    for (const token of tokens.slice(0, -1)) {
      let child = own(node, token);
      if (!isObject(child) && !Array.isArray(child)) break;
      if (!copied.has(child)) {
        child = Array.isArray(child) ? [...child] : { ...child };
        copied.add(child);
        setOwnValue(node, token, child);
      }
      node = child as Obj | unknown[];
    }
    setOwnValue(node, tokens[tokens.length - 1]!, place.text);
  }
  return root as unknown as Definition;
}

/** A linked definition, and each part it includes, read with the default language's texts at the fixed-text places. */
export function linkedWithDefaultTexts(linked: Linked): Linked {
  const parts: Record<string, Linked> = {};
  let changed = false;
  for (const [name, part] of Object.entries(linked.parts)) {
    const read = linkedWithDefaultTexts(part);
    if (read !== part) changed = true;
    Object.defineProperty(parts, name, { value: read, enumerable: true, writable: true, configurable: true });
  }
  const definition = withDefaultTexts(linked.definition);
  if (definition === linked.definition && !changed) return linked;
  return { ...linked, definition, parts: changed ? parts : linked.parts };
}

/** The languages an app's texts are in, and its default; null when it says nothing of its language. */
export function textLanguages(definition: Definition): { languages: string[]; dflt: string } | null {
  const dflt = own(own(definition, 'localization'), 'default');
  if (typeof dflt !== 'string') return null;
  return { languages: appLanguages(definition), dflt };
}
