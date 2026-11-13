/**
 * @openappdefinition/view: the presenter of the visual surface. It turns a
 * running app's current view into a fully resolved, plain JSON tree that any
 * painter can draw, and carries what the person does back to the runtime.
 * It contains no drawing and no DOM code, and runs in browsers and Node.
 */
export { createSession, LocalSession, DEFAULT_LIMITS } from './session.ts';
export { serveSession, connectSession, RemoteSession, PROTOCOL_VERSION } from './protocol.ts';
export type { ViewTransport, ClientMessage, ServerMessage, ServeOptions, SessionServer, ConnectOptions } from './protocol.ts';
export { renderText } from './text.ts';
export { coreModels, CORE_CATALOG_ID, compareCells, itemIds, safeLinkAddress, TABLE_AUTO_PAGE_ABOVE, TABLE_AUTO_PAGE_SIZE } from './core-models.ts';
export { DEFAULT_DESIGN, DEFAULT_DESIGN_ID, DEFAULT_DESIGN_RANGE } from './default-design.ts';
export type {
  ControlModel,
  EventContext,
  EventNode,
  EventOutcome,
  EventSpec,
  FinishContext,
  FormInput,
  ModelNode,
  ModelServices,
  PanelInfo,
  PrepareContext,
  Prepared,
  SlotRequest,
  TokenRef,
} from './model.ts';
export type {
  BlockedAddress,
  DesignTokens,
  FileRefLike,
  Json,
  NodeAccessibility,
  Replacement,
  ResolvedDesign,
  ResolvedView,
  SessionLimits,
  SessionOptions,
  SessionResult,
  SlotInstance,
  TypeStyle,
  ViewDiagnostic,
  ViewError,
  ViewNode,
  ViewProblem,
  ViewSession,
} from './types.ts';
