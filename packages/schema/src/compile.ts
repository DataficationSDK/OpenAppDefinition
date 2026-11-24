/**
 * The one place that turns a schema location into a validating function.
 *
 * Here Ajv compiles each validator the first time it is asked for. Ajv
 * compiles to code from strings, which a page whose policy forbids that
 * cannot run; a bundler for such a page replaces this module with the one
 * `standaloneValidators` (in `standalone.ts`) writes, which holds the same
 * validators as plain code and exports the same function. Nothing else in
 * the package compiles a schema.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Options, ValidateFunction } from 'ajv/dist/2020.js';
import { OAD_KIND_KEYWORD, schemas } from './schemas.ts';

/** An Ajv instance that knows every OAD schema, configured as validation needs it. */
export function createAjv(extra: Options = {}): Ajv2020 {
  const ajv = new Ajv2020({ strict: true, allErrors: true, verbose: true, ...extra });
  ajv.addKeyword({
    keyword: OAD_KIND_KEYWORD,
    schemaType: 'string',
    metaSchema: { enum: ['expression', 'path', 'dynamic'] },
  });
  for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  return ajv;
}

let ajv: Ajv2020 | undefined;

/**
 * A validator for the schema node at `base#pointer` (the root of the
 * document `base` when `pointer` is empty), or undefined when this build
 * holds none for it. Here every location has one.
 */
export function compileValidator(base: string, pointer: string): ValidateFunction | undefined {
  ajv ??= createAjv();
  const key = `${base}#${pointer}`;
  return ajv.getSchema(pointer === '' ? base : key) ?? ajv.compile({ $ref: key });
}
