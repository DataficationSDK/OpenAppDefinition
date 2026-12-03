/**
 * @openappdefinition/core: the model, linking, type system, semantic checks,
 * canonical form, digests, patches and history of OAD 0.2. Runs in browsers
 * and Node alike; filesystem helpers live in `@openappdefinition/core/node`.
 */
export * from './model.ts';
export * from './semver.ts';
export * from './canonical.ts';
export * from './patch.ts';
export * from './history.ts';
export { digestSync, digestBytesSync, sha256, base64url } from './sha256.ts';
export {
  ASSET_TYPES,
  ASSET_REFERENCE_PREFIX,
  ASSET_NAME_MAX_CHARS,
  ASSET_CREDIT_MAX_CHARS,
  ASSET_MAX_SIDE,
  FLOOR_DEFINITION_BYTES,
  FLOOR_ASSET_COUNT,
  FLOOR_ASSET_DATA_CHARS,
  FLOOR_ASSETS_DATA_CHARS,
  FLOOR_ASSET_BYTES,
  encodeBase64,
  decodeBase64,
  definitionDigest,
  definitionDigestSync,
  readPictureHeader,
  pictureShownSize,
  pictureTypeName,
  checkAssetData,
  makeAssetEntry,
  isAssetName,
  parseAssetRef,
  looksLikeAssetRef,
  splitAssets,
  joinAssets,
  withoutAssetData,
  definitionSize,
  beyondFloor,
  assetByteLength,
  assetsWithLocation,
} from './assets.ts';
export { pictureHasLocation, removePictureLocation, assetLocationWarning, locationRemovalSentence, pictureOrientation } from './picture-location.ts';
export type { PictureLocationRemoval } from './picture-location.ts';
export type { PictureHeader, AssetDataCode, AssetDataProblem, AssetProblem, AssetBytes, AssetEntryProblemCode, SplitAssets, FloorExcess, AssetSource } from './assets.ts';
export { signatureSidecarName, historySidecarName } from './sidecars.ts';
export { escapePointerToken, unescapePointerToken, formatPointer, joinPointer, parsePointer, pointerWithin } from './pointer.ts';
export { isDate, isDateTime, isDuration, isUri, parseDuration, originOf } from './formats.ts';
export type { DurationParts } from './formats.ts';
export { DIAGNOSTIC_CODES, sortDiagnostics } from './diagnostics.ts';
export { DONE_MAX_CHARS, doneMessageText, oneLineMessage } from './done.ts';
export type { Diagnostic, Severity, CodeInfo } from './diagnostics.ts';
export { MemoryRegistry, documentKind } from './registry.ts';
export type { Registry, RegistryDocumentKind } from './registry.ts';
export {
  FLOOR_INCLUDED_DEFINITIONS,
  FLOOR_INCLUDED_DESIGNS,
  FLOOR_INCLUDED_BYTES,
  FLOOR_INCLUDED_ASSET_COUNT,
  FLOOR_INCLUDED_ASSET_DATA_CHARS,
  FLOOR_INCLUDED_ASSETS_DATA_CHARS,
  DEFAULT_MAX_INCLUDED,
  MAX_INCLUDED_CEILING,
  FORMAT_ID_PREFIX,
  CarriedCopies,
  ScopeCache,
  carriedCopies,
  copyKind,
  findDefinition,
  findDesign,
  isFormatId,
  includedSize,
  includedBeyondFloor,
  withIncluded,
  withoutIncluded,
} from './carried.ts';
export type { CarriedCopy, Found, IncludedSize, CarryOptions, CarryProblem, CarryConflict, CarryMeasure, CarryResult, CarriedEntry, MissingPicture } from './carried.ts';
export {
  link,
  MAX_PART_DEPTH,
  resolveCatalogUses,
  catalogContext,
  catalogContract,
  verifyDerivedFrom,
  contract,
  controlContract,
  capabilityContract,
  operation,
  capabilityEvent,
  scopeDeclaration,
  givenByUse,
  catalogType,
  capabilities,
  splitContractRef,
  splitMemberRef,
} from './link.ts';
export type { Linked, Capability, ContractMatch, OperationMatch, CapabilityEventMatch, CatalogTypeMatch, CatalogContractMatch, DerivedFromStatus } from './link.ts';
export {
  PRIMITIVES,
  ALLOWED_FORMATS,
  parseTypeRef,
  resolveTypeRef,
  definitionTypeContext,
  catalogTypeContext,
  validateValue,
  validateValueIn,
  validateResolved,
  validatePartial,
  PatternBudget,
  ValidationMemo,
  MAX_VALUE_SIZE,
  toJsonSchema,
  fieldMapToJsonSchema,
  isRequiredField,
  isListType,
  knownValues,
  typeAtPath,
  elementTypeOf,
  staticTypes,
} from './types.ts';
export type { TypeContext, CatalogLink, ResolvedType, ParsedShorthand, PrimitiveName, Resolution, ValueIssue, ValidateOptions, StaticTypes } from './types.ts';
export { check, staticValue, writeTargetType, MAX_DOCUMENT_DEPTH } from './check.ts';
export type { CheckResult, TargetType, TargetPlace } from './check.ts';
export { checkCatalog, checkDesign, REQUIRED_COLOR_TOKENS, REQUIRED_SPACE_TOKENS } from './check-catalog.ts';
export { expressionSites, walkDefinition, ROOT_NAMES, BASE_ROOTS } from './sites.ts';
export { fixedTextPlaces, languageCoverage } from './check-localization.ts';
export type { FixedTextPlace, LanguageCoverage } from './check-localization.ts';
export { TypeComparer, MAX_COMPARE_DEPTH, MAX_COMPARE_PAIRS, MAX_COMPARER_PAIRS, unionMany, ENV_TYPE, USER_TYPE, ERROR_TYPE, FLOW_EVENT_TYPE } from './typing.ts';
export type { Compatibility } from './typing.ts';
export type { ExpressionSite, SiteContext, SiteVisitor, SitePosition, LocalBinding, BindingKind, ElementSource } from './sites.ts';
export {
  LANGUAGE_TABLES,
  LANGUAGE_TAG_PATTERN,
  LOCALIZATION_KEY_PATTERN,
  FIXED_TEXT_REFERENCE,
  LOCALIZATION_NOTE_MAX_CHARS,
  FLOOR_LOCALIZATION_LANGUAGES,
  FLOOR_LOCALIZATION_KEYS,
  FLOOR_LOCALIZATION_TEXT_CHARS,
  FLOOR_LOCALIZATION_FORMS,
  parseLanguageTag,
  suggestLanguageTag,
  appLanguages,
  chooseLanguage,
  directionOfLanguage,
  textChain,
  formattingLocale,
  languageSetting,
  lookupText,
  fixedText,
} from './localization.ts';
export type { LanguageTables, ScriptRow, LanguageTag, LanguageSetting, TextEntry } from './localization.ts';
