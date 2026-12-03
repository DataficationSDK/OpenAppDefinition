/**
 * How large an app these tools take, and every bound that follows from it.
 *
 * The one number is the largest definition, in bytes as compact JSON in
 * UTF-8: by default the size every host accepts, and a setting of the tool
 * server (`maxDefinitionBytes`, `oad author --max-definition-bytes`). The
 * other bounds either follow from it or keep an absolute value, as each
 * says, so that a change to a draft at the limit completes or is refused in
 * plain words, and no call keeps a processor busy without bound.
 */
import { FLOOR_DEFINITION_BYTES } from '@openappdefinition/core';

export { limitWords, sizeWords } from '@openappdefinition/host';

/** The largest definition every host accepts, in bytes as compact JSON in UTF-8 (2.5 MiB), not counting the pictures it may carry: the default limit of these tools. */
export const DEFAULT_DEFINITION_BYTES = FLOOR_DEFINITION_BYTES;

/** The largest sample document, as compact JSON, in bytes. It does not follow the definition's limit. */
export const SAMPLE_BYTES = 1024 * 1024;

/**
 * The room a file keeps for the pictures an app may carry, in bytes: 2.5 MiB
 * of picture text, with the names and media types of 64 entries, rounded up.
 */
export const PICTURE_ROOM_BYTES = 3 * 1024 * 1024;

/**
 * How many times its compact size a definition file may be: room for the
 * definition written with two-space indentation, which makes a typical app
 * about 1.7 times as large.
 */
export const INDENTED_FACTOR = 3;

/** How many times the room of one app a definition file keeps: one for the app, one for the copies it carries. */
export const CARRIED_ROOM_FACTOR = 2;

/** The largest history file of a draft at the default limit, in bytes; a larger limit makes room for three whole definitions. */
export const BASE_HISTORY_BYTES = 8 * 1024 * 1024;

/**
 * The most work a history entry's diff may take, as the size of a version
 * times how deep it nests (core's diff compares each part again at every
 * level above it). It runs on the server's own thread, so it keeps an
 * absolute value: a change past it is recorded as the whole document.
 */
export const DIFF_WORK = 32 * 1024 * 1024;

/**
 * The most a history entry's diff may write as JSON pointers, in
 * characters, as the diff's pointer work sums it over both versions. Like
 * `DIFF_WORK` it keeps an absolute value; a change past it is recorded as
 * the whole document.
 */
export const DIFF_POINTERS = 16 * 1024 * 1024;

/** The bounds of the tools for one limit of a definition, all in bytes or units of work. */
export interface SizeBounds {
  /** The largest definition, as compact JSON. */
  definitionBytes: number;
  /** The largest sample document, as compact JSON. */
  sampleBytes: number;
  /** The largest patch, as compact JSON: twice a definition, room to test the old one and put in a new one. */
  patchBytes: number;
  /** The work a patch may cost to keep its bounds, in the units of `jsonFloor`: sixteen times a definition. */
  patchWork: number;
  /** The bytes the copy operations of one patch may copy in all: one definition. */
  patchCopyBytes: number;
  /** See `DIFF_WORK`. */
  diffWork: number;
  /** See `DIFF_POINTERS`. */
  diffPointers: number;
  /**
   * The largest file of an app the tools read or give out: the definition
   * written with indentation, plus the room for pictures. A definition file,
   * a sample document, a file imported, a draft's base document.
   */
  fileBytes: number;
  /**
   * The largest file of an app's definition the tools read or give out: a
   * draft's file, a file `import_app` reads, the carried form Download
   * writes. Room for the app (`fileBytes`) and room as large again for the
   * copies it carries in `included`, which together are held to the bytes of
   * one definition and their pictures to the sizes of one app's pictures:
   * the bound the host reads a definition file by (`definitionFileBytes` of
   * the host package).
   */
  definitionFileBytes: number;
  /** The largest history file: three whole definitions, and never less than `BASE_HISTORY_BYTES`. */
  historyBytes: number;
  /** The apps an app includes, drafts and carried copies, as compact JSON, in all: one definition. */
  includedBytes: number;
  /**
   * The largest message the server reads over standard input and output: a
   * patch and a sample, with room for text a client escapes.
   */
  messageBytes: number;
}

/** Why `value` cannot be the limit of a definition, or undefined when it can. */
export function definitionLimitProblem(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1024 || value > 1024 * 1024 * 1024) {
    return 'The largest definition must be a whole number of bytes from 1024 (1 KB) to 1073741824 (1024 MB).';
  }
  return undefined;
}

/** The bounds that follow from a limit of `definitionBytes`. Throws a TypeError for a limit that cannot be one. */
export function sizeBounds(definitionBytes: number = DEFAULT_DEFINITION_BYTES): Readonly<SizeBounds> {
  const problem = definitionLimitProblem(definitionBytes);
  if (problem !== undefined) throw new TypeError(problem);
  const d = definitionBytes;
  return Object.freeze({
    definitionBytes: d,
    sampleBytes: SAMPLE_BYTES,
    patchBytes: 2 * d,
    patchWork: 16 * d,
    patchCopyBytes: d,
    diffWork: DIFF_WORK,
    diffPointers: DIFF_POINTERS,
    fileBytes: INDENTED_FACTOR * d + PICTURE_ROOM_BYTES,
    definitionFileBytes: CARRIED_ROOM_FACTOR * (INDENTED_FACTOR * d + PICTURE_ROOM_BYTES),
    historyBytes: Math.max(BASE_HISTORY_BYTES, 3 * d),
    includedBytes: d,
    messageBytes: 2 * d + 2 * SAMPLE_BYTES,
  });
}

/** The bounds of the default limit. */
export const DEFAULT_SIZES = sizeBounds();
