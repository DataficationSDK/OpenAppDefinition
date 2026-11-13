// WebAssembly binary instrumentation.
//
// QuickJS only consults its interrupt handler while it runs bytecode. Builtins
// implemented in C (regular expression backtracking, string search, sorting)
// can run for an unbounded time without ever reaching it. To bound them, the
// engine binary is rewritten once at load time: every `loop` gets a short
// prologue that decrements a budget counter held in a new global, and when the
// counter reaches zero it is reset and an imported host function is called.
// The host function can then abandon execution by throwing.
//
// The rewriter decodes every instruction of every function body. Anything it
// does not recognise makes it throw, so an engine build that uses unsupported
// features fails closed instead of running uninstrumented.

export interface InstrumentOptions {
  /** Import module name of the poll function. */
  module: string;
  /** Import field name of the poll function. */
  name: string;
  /** Loop iterations between two calls of the poll function. */
  interval: number;
}

export class WasmInstrumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WasmInstrumentError';
  }
}

class Reader {
  readonly bytes: Uint8Array;
  pos: number;
  readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  u8(): number {
    if (this.pos >= this.end) throw new WasmInstrumentError('unexpected end of data');
    return this.bytes[this.pos++]!;
  }

  /** Unsigned LEB128, up to 32 bits. */
  u32(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = this.u8();
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
      if (shift > 28) throw new WasmInstrumentError('LEB128 value too long');
    }
    if (result > 0xffffffff) throw new WasmInstrumentError('LEB128 value out of range');
    return result;
  }

  /** Skips one LEB128 value (signed or unsigned) of at most `maxBytes` bytes. */
  skipLeb(maxBytes = 10): void {
    for (let i = 0; i < maxBytes; i++) {
      if ((this.u8() & 0x80) === 0) return;
    }
    throw new WasmInstrumentError('LEB128 value too long');
  }

  skip(n: number): void {
    if (this.pos + n > this.end) throw new WasmInstrumentError('unexpected end of data');
    this.pos += n;
  }

  name(): void {
    const len = this.u32();
    this.skip(len);
  }
}

class Writer {
  private buf: Uint8Array<ArrayBuffer>;
  length = 0;

  constructor(capacity = 1024) {
    this.buf = new Uint8Array(Math.max(16, Math.ceil(capacity)));
  }

  private ensure(extra: number): void {
    if (this.length + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }

  byte(b: number): void {
    this.ensure(1);
    this.buf[this.length++] = b;
  }

  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }

  u32(value: number): void {
    let v = value >>> 0;
    do {
      let byte = v & 0x7f;
      v >>>= 7;
      if (v !== 0) byte |= 0x80;
      this.byte(byte);
    } while (v !== 0);
  }

  s32(value: number): void {
    let v = value | 0;
    for (;;) {
      const byte = v & 0x7f;
      v >>= 7;
      const done = (v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0);
      this.byte(done ? byte : byte | 0x80);
      if (done) return;
    }
  }

  result(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.length);
  }
}

const SECTION_CUSTOM = 0;
const SECTION_TYPE = 1;
const SECTION_IMPORT = 2;
const SECTION_GLOBAL = 6;
const SECTION_EXPORT = 7;
const SECTION_START = 8;
const SECTION_ELEMENT = 9;
const SECTION_CODE = 10;

interface Section {
  id: number;
  start: number;
  end: number;
}

function readSections(bytes: Uint8Array): Section[] {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  ) {
    throw new WasmInstrumentError('not a version 1 WebAssembly binary');
  }
  const r = new Reader(bytes, 8);
  const sections: Section[] = [];
  while (r.pos < r.end) {
    const id = r.u8();
    const size = r.u32();
    const start = r.pos;
    r.skip(size);
    sections.push({ id, start, end: r.pos });
  }
  return sections;
}

function customSectionName(bytes: Uint8Array, s: Section): string {
  const r = new Reader(bytes, s.start, s.end);
  const len = r.u32();
  const start = r.pos;
  r.skip(len);
  return new TextDecoder().decode(bytes.subarray(start, start + len));
}

function skipLimits(r: Reader): void {
  const flags = r.u8();
  if (flags > 0x07) throw new WasmInstrumentError(`unsupported limits flags ${flags}`);
  r.skipLeb();
  if (flags & 0x01) r.skipLeb();
}

function encodeName(w: Writer, name: string): void {
  const encoded = new TextEncoder().encode(name);
  w.u32(encoded.length);
  w.bytes(encoded);
}

/** Copies a constant expression, remapping `ref.func` indices. */
function copyConstExpr(r: Reader, w: Writer, remap: (f: number) => number): void {
  for (;;) {
    const op = r.u8();
    w.byte(op);
    switch (op) {
      case 0x0b:
        return;
      case 0x41:
      case 0x42:
      case 0x23: {
        const start = r.pos;
        r.skipLeb();
        w.bytes(r.bytes.subarray(start, r.pos));
        break;
      }
      case 0x43:
        w.bytes(r.bytes.subarray(r.pos, r.pos + 4));
        r.skip(4);
        break;
      case 0x44:
        w.bytes(r.bytes.subarray(r.pos, r.pos + 8));
        r.skip(8);
        break;
      case 0xd0: {
        const start = r.pos;
        r.skipLeb();
        w.bytes(r.bytes.subarray(start, r.pos));
        break;
      }
      case 0xd2:
        w.u32(remap(r.u32()));
        break;
      case 0x6a:
      case 0x6b:
      case 0x6c:
      case 0x7c:
      case 0x7d:
      case 0x7e:
        break;
      default:
        throw new WasmInstrumentError(`unsupported opcode 0x${op.toString(16)} in constant expression`);
    }
  }
}

function copyFuncIndexVector(r: Reader, w: Writer, remap: (f: number) => number): void {
  const n = r.u32();
  w.u32(n);
  for (let i = 0; i < n; i++) w.u32(remap(r.u32()));
}

function copyExprVector(r: Reader, w: Writer, remap: (f: number) => number): void {
  const n = r.u32();
  w.u32(n);
  for (let i = 0; i < n; i++) copyConstExpr(r, w, remap);
}

function rewriteElements(bytes: Uint8Array, s: Section, remap: (f: number) => number): Uint8Array {
  const r = new Reader(bytes, s.start, s.end);
  const w = new Writer(s.end - s.start + 64);
  const count = r.u32();
  w.u32(count);
  for (let i = 0; i < count; i++) {
    const flags = r.u32();
    w.u32(flags);
    switch (flags) {
      case 0:
        copyConstExpr(r, w, remap);
        copyFuncIndexVector(r, w, remap);
        break;
      case 1:
      case 3:
        w.byte(r.u8());
        copyFuncIndexVector(r, w, remap);
        break;
      case 2:
        w.u32(r.u32());
        copyConstExpr(r, w, remap);
        w.byte(r.u8());
        copyFuncIndexVector(r, w, remap);
        break;
      case 4:
        copyConstExpr(r, w, remap);
        copyExprVector(r, w, remap);
        break;
      case 5:
      case 7:
        w.byte(r.u8());
        copyExprVector(r, w, remap);
        break;
      case 6:
        w.u32(r.u32());
        copyConstExpr(r, w, remap);
        w.byte(r.u8());
        copyExprVector(r, w, remap);
        break;
      default:
        throw new WasmInstrumentError(`unsupported element segment flags ${flags}`);
    }
  }
  if (r.pos !== r.end) throw new WasmInstrumentError('trailing bytes in element section');
  return w.result();
}

function rewriteExports(bytes: Uint8Array, s: Section, remap: (f: number) => number): Uint8Array {
  const r = new Reader(bytes, s.start, s.end);
  const w = new Writer(s.end - s.start + 64);
  const count = r.u32();
  w.u32(count);
  for (let i = 0; i < count; i++) {
    const nameStart = r.pos;
    r.name();
    w.bytes(bytes.subarray(nameStart, r.pos));
    const kind = r.u8();
    w.byte(kind);
    const index = r.u32();
    w.u32(kind === 0 ? remap(index) : index);
  }
  if (r.pos !== r.end) throw new WasmInstrumentError('trailing bytes in export section');
  return w.result();
}

/**
 * Copies one function body, remapping call targets and inserting the budget
 * check at the top of every loop.
 */
function rewriteBody(
  r: Reader,
  w: Writer,
  remap: (f: number) => number,
  pollSequence: Uint8Array,
): number {
  const copyLeb = (): void => {
    const start = r.pos;
    r.skipLeb();
    w.bytes(r.bytes.subarray(start, r.pos));
  };
  // Locals.
  const declCount = r.u32();
  w.u32(declCount);
  for (let i = 0; i < declCount; i++) {
    w.u32(r.u32());
    const type = r.u8();
    if (![0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f].includes(type)) {
      throw new WasmInstrumentError(`unsupported local type 0x${type.toString(16)}`);
    }
    w.byte(type);
  }
  let loops = 0;
  let depth = 1;
  while (depth > 0) {
    const op = r.u8();
    w.byte(op);
    switch (op) {
      case 0x02: // block
      case 0x04: // if
        copyLeb();
        depth++;
        break;
      case 0x03: // loop
        copyLeb();
        depth++;
        w.bytes(pollSequence);
        loops++;
        break;
      case 0x0b: // end
        depth--;
        break;
      case 0x00: // unreachable
      case 0x01: // nop
      case 0x05: // else
      case 0x0f: // return
      case 0x1a: // drop
      case 0x1b: // select
      case 0xd1: // ref.is_null
        break;
      case 0x0c: // br
      case 0x0d: // br_if
      case 0x20: // local.get
      case 0x21: // local.set
      case 0x22: // local.tee
      case 0x23: // global.get
      case 0x24: // global.set
      case 0x25: // table.get
      case 0x26: // table.set
      case 0x3f: // memory.size
      case 0x40: // memory.grow
      case 0x41: // i32.const
      case 0x42: // i64.const
      case 0xd0: // ref.null
        copyLeb();
        break;
      case 0x0e: {
        // br_table
        const n = r.u32();
        w.u32(n);
        for (let i = 0; i <= n; i++) copyLeb();
        break;
      }
      case 0x10: // call
      case 0x12: // return_call
      case 0xd2: // ref.func
        w.u32(remap(r.u32()));
        break;
      case 0x11: // call_indirect
      case 0x13: // return_call_indirect
        copyLeb();
        copyLeb();
        break;
      case 0x1c: {
        // select with types
        const n = r.u32();
        w.u32(n);
        for (let i = 0; i < n; i++) w.byte(r.u8());
        break;
      }
      case 0x43:
        w.bytes(r.bytes.subarray(r.pos, r.pos + 4));
        r.skip(4);
        break;
      case 0x44:
        w.bytes(r.bytes.subarray(r.pos, r.pos + 8));
        r.skip(8);
        break;
      case 0xfc: {
        const sub = r.u32();
        w.u32(sub);
        if (sub <= 7) break;
        switch (sub) {
          case 9: // data.drop
          case 11: // memory.fill
          case 13: // elem.drop
          case 15: // table.grow
          case 16: // table.size
          case 17: // table.fill
            copyLeb();
            break;
          case 8: // memory.init
          case 10: // memory.copy
          case 12: // table.init
          case 14: // table.copy
            copyLeb();
            copyLeb();
            break;
          default:
            throw new WasmInstrumentError(`unsupported opcode 0xfc ${sub}`);
        }
        break;
      }
      default:
        if (op >= 0x28 && op <= 0x3e) {
          // Loads and stores: memarg is alignment (with an optional memory index) then offset.
          const align = r.u32();
          w.u32(align);
          if (align & 0x40) copyLeb();
          copyLeb();
          break;
        }
        if (op >= 0x45 && op <= 0xc4) break; // numeric instructions without immediates
        throw new WasmInstrumentError(`unsupported opcode 0x${op.toString(16)}`);
    }
  }
  return loops;
}

/**
 * Returns a copy of `input` in which every loop calls the imported function
 * `options.module`.`options.name` (type `[] -> []`) once per
 * `options.interval` iterations.
 */
export function instrumentWasm(
  input: Uint8Array,
  options: InstrumentOptions,
): { binary: Uint8Array<ArrayBuffer>; loops: number } {
  if (!Number.isInteger(options.interval) || options.interval < 1 || options.interval > 0x7fffffff) {
    throw new WasmInstrumentError('interval must be a positive 31-bit integer');
  }
  const sections = readSections(input);
  const find = (id: number): Section | undefined => sections.find((s) => s.id === id);
  const typeSection = find(SECTION_TYPE);
  const importSection = find(SECTION_IMPORT);
  const globalSection = find(SECTION_GLOBAL);
  const codeSection = find(SECTION_CODE);
  if (!typeSection || !importSection || !globalSection || !codeSection) {
    throw new WasmInstrumentError('binary lacks a type, import, global or code section');
  }

  // Types: append [] -> [].
  const typeReader = new Reader(input, typeSection.start, typeSection.end);
  const typeCount = typeReader.u32();
  const pollType = typeCount;
  const types = new Writer(typeSection.end - typeSection.start + 8);
  types.u32(typeCount + 1);
  types.bytes(input.subarray(typeReader.pos, typeSection.end));
  types.bytes(Uint8Array.of(0x60, 0x00, 0x00));

  // Imports: count imported functions and globals, append the poll import.
  const importReader = new Reader(input, importSection.start, importSection.end);
  const importCount = importReader.u32();
  const importBodyStart = importReader.pos;
  let importedFunctions = 0;
  let importedGlobals = 0;
  for (let i = 0; i < importCount; i++) {
    importReader.name();
    importReader.name();
    const kind = importReader.u8();
    switch (kind) {
      case 0:
        importReader.u32();
        importedFunctions++;
        break;
      case 1:
        importReader.u8();
        skipLimits(importReader);
        break;
      case 2:
        skipLimits(importReader);
        break;
      case 3:
        importReader.u8();
        importReader.u8();
        importedGlobals++;
        break;
      default:
        throw new WasmInstrumentError(`unsupported import kind ${kind}`);
    }
  }
  if (importReader.pos !== importReader.end) throw new WasmInstrumentError('trailing bytes in import section');
  const imports = new Writer(importSection.end - importSection.start + 32);
  imports.u32(importCount + 1);
  imports.bytes(input.subarray(importBodyStart, importSection.end));
  encodeName(imports, options.module);
  encodeName(imports, options.name);
  imports.byte(0x00);
  imports.u32(pollType);

  const pollFunction = importedFunctions;
  const remap = (f: number): number => (f >= pollFunction ? f + 1 : f);

  // Globals: append the mutable i32 budget counter.
  const globalReader = new Reader(input, globalSection.start, globalSection.end);
  const globalCount = globalReader.u32();
  const budgetGlobal = importedGlobals + globalCount;
  const globals = new Writer(globalSection.end - globalSection.start + 16);
  globals.u32(globalCount + 1);
  globals.bytes(input.subarray(globalReader.pos, globalSection.end));
  globals.byte(0x7f);
  globals.byte(0x01);
  globals.byte(0x41);
  globals.s32(options.interval);
  globals.byte(0x0b);

  // The sequence inserted at the top of each loop. It leaves the operand stack
  // as it found it, so it is valid whatever the loop's block type is.
  //   global.get $budget; i32.const 1; i32.sub; global.set $budget
  //   global.get $budget; i32.eqz
  //   if
  //     i32.const interval; global.set $budget; call $poll
  //   end
  const seq = new Writer(32);
  seq.byte(0x23);
  seq.u32(budgetGlobal);
  seq.byte(0x41);
  seq.s32(1);
  seq.byte(0x6b);
  seq.byte(0x24);
  seq.u32(budgetGlobal);
  seq.byte(0x23);
  seq.u32(budgetGlobal);
  seq.byte(0x45);
  seq.byte(0x04);
  seq.byte(0x40);
  seq.byte(0x41);
  seq.s32(options.interval);
  seq.byte(0x24);
  seq.u32(budgetGlobal);
  seq.byte(0x10);
  seq.u32(pollFunction);
  seq.byte(0x0b);
  const pollSequence = seq.result();

  // Code.
  const codeReader = new Reader(input, codeSection.start, codeSection.end);
  const bodyCount = codeReader.u32();
  const code = new Writer((codeSection.end - codeSection.start) * 1.2);
  code.u32(bodyCount);
  let loops = 0;
  for (let i = 0; i < bodyCount; i++) {
    const size = codeReader.u32();
    const bodyEnd = codeReader.pos + size;
    const bodyReader = new Reader(input, codeReader.pos, bodyEnd);
    const body = new Writer(size * 1.5 + 16);
    loops += rewriteBody(bodyReader, body, remap, pollSequence);
    if (bodyReader.pos !== bodyEnd) throw new WasmInstrumentError(`function body ${i} has trailing bytes`);
    const out = body.result();
    code.u32(out.length);
    code.bytes(out);
    codeReader.pos = bodyEnd;
  }
  if (codeReader.pos !== codeReader.end) throw new WasmInstrumentError('trailing bytes in code section');

  // Assemble.
  const w = new Writer(input.length * 1.2);
  w.bytes(input.subarray(0, 8));
  const emit = (id: number, payload: Uint8Array): void => {
    w.byte(id);
    w.u32(payload.length);
    w.bytes(payload);
  };
  for (const s of sections) {
    const original = input.subarray(s.start, s.end);
    switch (s.id) {
      case SECTION_TYPE:
        emit(s.id, types.result());
        break;
      case SECTION_IMPORT:
        emit(s.id, imports.result());
        break;
      case SECTION_GLOBAL:
        emit(s.id, globals.result());
        break;
      case SECTION_EXPORT:
        emit(s.id, rewriteExports(input, s, remap));
        break;
      case SECTION_START: {
        const r = new Reader(input, s.start, s.end);
        const sw = new Writer(8);
        sw.u32(remap(r.u32()));
        emit(s.id, sw.result());
        break;
      }
      case SECTION_ELEMENT:
        emit(s.id, rewriteElements(input, s, remap));
        break;
      case SECTION_CODE:
        emit(s.id, code.result());
        break;
      case SECTION_CUSTOM:
        // Function names would be off by one after the remap; drop them.
        if (customSectionName(input, s) === 'name') break;
        emit(s.id, original);
        break;
      default:
        emit(s.id, original);
    }
  }
  return { binary: w.result(), loops };
}
