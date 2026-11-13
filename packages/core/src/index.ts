/**
 * @openappdefinition/core: the model, linking, type system, semantic checks,
 * canonical form, digests, patches and history of OAD 0.1. Runs in browsers
 * and Node alike; filesystem helpers live in `@openappdefinition/core/node`.
 */
export * from './model.ts';
export * from './semver.ts';
export * from './canonical.ts';
export * from './patch.ts';
export * from './history.ts';
export { digestSync, sha256, base64url } from './sha256.ts';
export { escapePointerToken, unescapePointerToken, formatPointer, joinPointer, parsePointer, pointerWithin } from './pointer.ts';
export { isDate, isDateTime, isDuration, isUri, parseDuration, originOf } from './formats.ts';
export type { DurationParts } from './formats.ts';
export { DIAGNOSTIC_CODES, sortDiagnostics } from './diagnostics.ts';
export type { Diagnostic, Severity, CodeInfo } from './diagnostics.ts';
export { MemoryRegistry, documentKind } from './registry.ts';
export type { Registry, RegistryDocumentKind } from './registry.ts';
export {
  link,
  MAX_PART_DEPTH,
  contract,
  controlContract,
  capabilityContract,
  operation,
  capabilityEvent,
  scopeDeclaration,
  catalogType,
  capabilities,
  splitContractRef,
  splitMemberRef,
} from './link.ts';
export type { Linked, Capability, ContractMatch, OperationMatch, CapabilityEventMatch, CatalogTypeMatch } from './link.ts';
export {
  PRIMITIVES,
  ALLOWED_FORMATS,
  parseTypeRef,
  resolveTypeRef,
  definitionTypeContext,
  catalogTypeContext,
  validateValue,
  validateValueIn,
  toJsonSchema,
  fieldMapToJsonSchema,
  isRequiredField,
  isListType,
  typeAtPath,
} from './types.ts';
export type { TypeContext, ResolvedType, ParsedShorthand, PrimitiveName, Resolution, ValueIssue } from './types.ts';
export { check, staticValue, MAX_DOCUMENT_DEPTH } from './check.ts';
export type { CheckResult } from './check.ts';
export { checkCatalog, checkDesign, REQUIRED_COLOR_TOKENS, REQUIRED_SPACE_TOKENS } from './check-catalog.ts';
export { expressionSites, walkDefinition, ROOT_NAMES, BASE_ROOTS } from './sites.ts';
export type { ExpressionSite, SiteContext, SiteVisitor } from './sites.ts';
