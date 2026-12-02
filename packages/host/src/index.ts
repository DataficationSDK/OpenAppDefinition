/**
 * @openappdefinition/host: the reference host for Node. One process loads
 * one app from files on disk, keeps its state, grants and audit log in a
 * data directory, and serves its instance to the people who share it, in a
 * browser, and to an agent over the Model Context Protocol at the same time.
 */
export { runApp, DEFAULT_LIMITS } from './run.ts';
export type { LogKind, PersonAddresses, ProviderAnswer, ReadyResult, RunAgentOptions, RunLimits, RunOptions, RunTimeouts, RunningApp } from './run.ts';
export { serveAgentStdio } from './stdio.ts';
export type { AgentStdioOptions, ServedAgent } from './stdio.ts';
export { approveInTerminal, describeRequest } from './approve.ts';
export type { ApproveOptions, ApproveResult } from './approve.ts';
export { HostError } from './errors.ts';
export type { HostErrorCode } from './errors.ts';

// Building blocks for other hosts.
export { DEFAULT_DEFINITION_BYTES, DEFAULT_PERSON, MAX_DEVICES, MAX_INCLUDED_DEFINITIONS, MAX_PEOPLE, buildRegistry, definitionFileBytes, loadSource, peopleOf, personOf } from './source.ts';
export type { AppSource, LoadBounds, LoadedSource, Person, PersonSpec } from './source.ts';
export { AppData, ObservedAuditLog, openAppData } from './data.ts';
export type { AppDataOptions } from './data.ts';
export { FileFolder } from './files.ts';
export type { FilePlan } from './files.ts';
export { MEMBERS_SHARE, UploadRefused, WAITING_UPLOADS, WAITING_UPLOAD_BYTES, WaitingUploads, membersShare } from './uploads.ts';
export type { FileEntry, WaitingUploadsOptions } from './uploads.ts';
export { WorkInFlight, watchedProviders, watchedRunner } from './work.ts';
export { FileStateStorage, STATE_FORMAT } from './storage.ts';
export type { StateFile } from './storage.ts';
export { AGENT_FILE_BYTES, AgentFileRefs, StoppableClock, agentFiles, assembleHost, checkInstance, checkPeople, loadFailure, loadInstance, missingRequired, readConfig, servedSurfaces } from './assemble.ts';
export type { AssembleOptions, Assembled, FileRefLike, HostBounds } from './assemble.ts';
export { DEFAULT_AGENT, agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
export type { AgentOptions, Delegation } from './agent.ts';
export { createNodeCodeRunner, nodeWorkerPort } from './code-runner.ts';
export type { NodeCodeRunnerOptions } from './code-runner.ts';
export { HostRequests } from './requests.ts';
export type { AskOptions, RequestKind, RequestsOptions } from './requests.ts';
export { interactionMessage, interactionResult, pageInteractions } from './interactions.ts';
export type { PageInteractionsOptions } from './interactions.ts';
export { DEVICE_WORDS, NO_ABILITIES, abilitiesSaid, copyOutcome, pageDevices, pasteOutcome, positionOutcome, readAbilities } from './device.ts';
export type { DeviceAbility, PageAbilities, PageAbility, PageDevices, PageDevicesOptions } from './device.ts';
export { NOTIFICATION_BOUNDS, NotificationStore, PAGE_BODY_CHARS, pageNotification } from './notifications.ts';
export type { KeptNotification, NotificationBounds, PageNotification } from './notifications.ts';
export { INFO_PARTS, answerInfo } from './info.ts';
export type { DownloadHolds, InfoOptions, InfoPart } from './info.ts';
export { validateDecisions } from './decisions.ts';
export { limitWords, sizeWords, terminalText } from './text.ts';
export { writeFileAtomic } from './fsutil.ts';
export { FILE_CSP, bundleScript, codeFromStrings, iconSvg, manifestJson, pageCsp, pageHtml } from './page.ts';
export type { BundleOptions, PageData, ScriptBundle } from './page.ts';
