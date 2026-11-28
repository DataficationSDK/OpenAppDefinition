/**
 * @openappdefinition/mcp: the agent surface of an agent's session over the Model
 * Context Protocol. Tools are the actions the agent may call, resources are
 * the state entries it may read plus a few fixed descriptions of the app,
 * and every call goes through the runtime's checked `invoke` and `read`.
 * Runs wherever the MCP SDK runs; `@openappdefinition/mcp/node` adds a
 * helper for standard input and output.
 */
export { actionNameOf, ADD_FILE_TOOL, createAgentServer, MAX_PENDING_QUESTIONS, RESOURCE_NOT_FOUND, toolNameOf } from './server.ts';
export type { AgentServer } from './server.ts';
export { CHANGES_TOOL, MAX_CHANGES_LISTED, MAX_CHANGE_FAILURES, MAX_MARKER_LENGTH } from './changes.ts';
export type { ChangesAnswer } from './changes.ts';
export { DEFAULT_LIMITS } from './limits.ts';
export type { AgentServerLimits } from './limits.ts';
export type { AgentApp, AgentFileRef, AgentFiles, AgentHost, AgentServerOptions, ConfirmationPolicy, EndReason, FileRefHolder } from './types.ts';
