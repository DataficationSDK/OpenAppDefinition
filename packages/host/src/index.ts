/**
 * @openappdefinition/host: the reference host for Node. One process loads
 * one app from files on disk, keeps its state, grants and audit log in a
 * data directory, and serves that single running instance to a person in a
 * browser and to an agent over the Model Context Protocol at the same time.
 */
export { runApp, DEFAULT_LIMITS } from './run.ts';
export type { ProviderAnswer, ReadyResult, RunLimits, RunOptions, RunTimeouts, RunningApp } from './run.ts';
export { serveAgentStdio } from './stdio.ts';
export type { AgentStdioOptions, ServedAgent } from './stdio.ts';
export { approveInTerminal, describeRequest } from './approve.ts';
export type { ApproveOptions, ApproveResult } from './approve.ts';
export { HostError } from './errors.ts';
export type { HostErrorCode } from './errors.ts';

// Building blocks for other hosts.
export { DEFAULT_PERSON, buildRegistry, loadSource, personOf } from './source.ts';
export type { AppSource, LoadedSource } from './source.ts';
export { AppData, MAX_KEPT_RECORDS, ObservedAuditLog, isKeptRecord, openAppData } from './data.ts';
export type { AppDataOptions, ObservedAuditLogOptions, PersistedAudit } from './data.ts';
export { FileFolder } from './files.ts';
export { FileStateStorage, STATE_FORMAT } from './storage.ts';
export type { StateFile } from './storage.ts';
export { AGENT_FILE_BYTES, AgentFileRefs, agentFiles, assembleHost, loadFailure, loadInstance, missingRequired, servedSurfaces } from './assemble.ts';
export type { AssembleOptions, Assembled, FileRefLike } from './assemble.ts';
export { DEFAULT_AGENT, agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
export type { AgentOptions, Delegation } from './agent.ts';
export { createNodeCodeRunner, nodeWorkerPort } from './code-runner.ts';
export type { NodeCodeRunnerOptions } from './code-runner.ts';
export { HostRequests } from './requests.ts';
export type { AskOptions, RequestKind, RequestsOptions } from './requests.ts';
export { validateConfirmation, validateDecisions } from './decisions.ts';
export { terminalText } from './text.ts';
export { writeFileAtomic } from './fsutil.ts';
export { FILE_CSP, pageCsp } from './page.ts';
