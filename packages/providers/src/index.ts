/**
 * @openappdefinition/providers: reference implementations of the capability
 * contracts in the core catalog, scripted providers driven by sample data,
 * demonstration providers for the two contracts the examples define, and
 * `providersFor`, which chooses providers for a definition. Runs in
 * browsers and Node alike; time and ids are injected. Node-only helpers
 * live in `@openappdefinition/providers/node`.
 */
export { notifyProvider } from './notify.ts';
export type { DeliveryContext, Notification, NotifyOptions, NotifyProvider, Urgency } from './notify.ts';
export { schedulerProvider } from './scheduler.ts';
export type { PendingWake, SchedulerChange, SchedulerOptions, SchedulerProvider, WakeSnapshot } from './scheduler.ts';
export { HTTP_DEFAULT_MAX_BYTES, PRIVATE_SUFFIXES, buildUrl, canonicalOrigin, checkPath, httpProvider, specialIpv4 } from './http.ts';
export type { FetchLike, HttpOptions, HttpProvider, HttpSecret, HttpSecrets } from './http.ts';
export { FILE_KINDS, FileStore, filesProvider, isKind, mediaTypeOf } from './files.ts';
export type { FileContent, FileEntry, FileHanding, FileKind, FileRef, FileStoreChange, FileStoreOptions, FileVia, FilesOptions, FilesProvider, HandedBy, StoredFileRecord } from './files.ts';
export { mediaProvider, placeholderPhoto, placeholderRecording } from './media.ts';
export type { MediaOptions, MediaProvider } from './media.ts';
export { APPROXIMATE_ACCURACY_METERS, APPROXIMATE_CELL_DEGREES, coarsen, locationProvider } from './location.ts';
export type { GeoPoint, LocationOptions, LocationProvider, PositionRequest } from './location.ts';
export { SAMPLE_PEOPLE_LIMITS, directoryProvider, peopleProblems } from './directory.ts';
export type { DirectoryOptions, DirectoryProvider, Person } from './directory.ts';
export { RecordStore, compareCodePoints, compareValues, passes, recordsProvider } from './records.ts';
export type { CollectionOwner, MeasureOp, RecordAggregate, RecordChange, RecordCondition, RecordMeasure, RecordPage, RecordSnapshot, RecordStoreOptions, RecordValue, RecordsOptions, RecordsProvider, SortKey } from './records.ts';
export { clipboardProvider, shareProvider } from './share.ts';
export type { Clipboard, ClipboardContext, ClipboardOptions, ClipboardProvider, ShareOptions, ShareProvider } from './share.ts';
export { INTERACTION_KINDS, scriptedInteractions } from './interactions.ts';
export type { AskedInteraction, Interaction, InteractionHost, InteractionKind, InteractionRequest, InteractionResult, ScriptedAnswer, ScriptedInteractions, ScriptedInteractionsOptions } from './interactions.ts';
export { PERSON_SAMPLES, SAMPLE_PEOPLE, SAMPLE_RECORDS, scriptedProviders, treeBindings, validateSample } from './scripted.ts';
export type { SampleDocument, SampleProblem, Scripted, ScriptedCall, ScriptedContext, ScriptedHandler, ScriptedOptions, TreeBinding } from './scripted.ts';
export { DEMO_COLLECTION_PREFIX, DEMO_PROVIDER_NAME, MAX_DELAY_MS, MAX_SEED_BYTES, SAMPLE_DEMO, readOperationInput } from './demo.ts';
export type { DemoKind, DemoOptions, DemoProblem, DemoProvider, DemoSeed } from './demo.ts';
export { EXPENSES_CONTRACT, EXPENSES_DEMO, EXPENSES_LIMITS, expensesDemoProvider } from './demo-expenses.ts';
export { FINANCE_CONTRACT, FINANCE_DEMO, FINANCE_LIMITS, financeDemoProvider } from './demo-finance.ts';
export { DEMO_KINDS, demoKindFor } from './demos.ts';
export { SAMPLE_AS_OF, asOfProblem, daysToMove, moveDates } from './dates.ts';
export { CORE_CONTRACTS, providersFor } from './choose.ts';
export type { CoreContract, ProviderSet, ProvidersForOptions, ReferenceProviders } from './choose.ts';
export { CORE_CATALOG, CORE_VERSION, DEFAULT_PROVIDER_NAMES, MAX_PROVIDER_NAME, NOTICES_NOT_ASKED, ONCE_KEEP_MS, ProviderError, SAMPLE_NOT_ASKED, containedScopes, keptInside } from './util.ts';
export type { CallContext, IdSource, ProviderErrorCode } from './util.ts';
export { OFFLINE_MESSAGE, UNBOUND_MESSAGE, controlProviders, reachesNetwork } from './control.ts';
export type { ControlledAnswer, ProviderControl, ProviderControlOptions } from './control.ts';
