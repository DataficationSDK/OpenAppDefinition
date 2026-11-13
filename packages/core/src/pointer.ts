/**
 * JSON Pointer (RFC 6901) helpers shared by the checker, the patch engine and
 * the history functions.
 */

/** Escapes one reference token: `~` becomes `~0` and `/` becomes `~1`. */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Reverses `escapePointerToken`. */
export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Builds a pointer from unescaped reference tokens. `[]` is the whole document, `''`. */
export function formatPointer(tokens: readonly (string | number)[]): string {
  let out = '';
  for (const t of tokens) out += `/${escapePointerToken(String(t))}`;
  return out;
}

/** Appends tokens to an existing pointer. */
export function joinPointer(base: string, ...tokens: (string | number)[]): string {
  return base + formatPointer(tokens);
}

/**
 * Splits a pointer into unescaped reference tokens. Returns `undefined` when
 * the text is not a JSON Pointer (it must be empty or start with `/`, and `~`
 * may only be followed by `0` or `1`).
 */
export function parsePointer(pointer: string): string[] | undefined {
  if (typeof pointer !== 'string') return undefined;
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) return undefined;
  if (/~(?![01])/.test(pointer)) return undefined;
  return pointer.slice(1).split('/').map(unescapePointerToken);
}

/** True when `pointer` is `root` or lies below it. */
export function pointerWithin(pointer: string, root: string): boolean {
  return pointer === root || pointer.startsWith(`${root}/`);
}
