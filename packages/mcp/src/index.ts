/**
 * @openappdefinition/mcp: the agent surface of a loaded app over the Model
 * Context Protocol. Tools are the actions the agent may call, resources are
 * the state entries it may read plus a few fixed descriptions of the app,
 * and every call goes through the runtime's checked `invoke` and `read`.
 * Runs wherever the MCP SDK runs; `@openappdefinition/mcp/node` adds a
 * helper for standard input and output.
 */
export { ADD_FILE_TOOL, createAgentServer, RESOURCE_NOT_FOUND } from './server.ts';
export type { AgentServer } from './server.ts';
export { DEFAULT_LIMITS } from './limits.ts';
export type { AgentServerLimits } from './limits.ts';
export type { AgentApp, AgentFileRef, AgentFiles, AgentHost, AgentServerOptions, ConfirmationPolicy, ConfirmationRequest } from './types.ts';
