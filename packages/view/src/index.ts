/**
 * @openappdefinition/view: the presenter of the visual surface. It turns the
 * views of a running app into a fully resolved, plain JSON surface that any
 * painter can draw, and carries what the person does back to the runtime.
 * It contains no drawing and no DOM code, and runs in browsers and Node.
 */
export { createSession, LocalSession, DEFAULT_LIMITS, MAX_QUESTIONS, MAX_SHOWN } from './session.ts';
export { serveSession, connectSession, emptySurface, RemoteSession, PROTOCOL_VERSION, MAX_PROMPT_PENDING } from './protocol.ts';
export type { ViewTransport, ClientMessage, ServerMessage, ServeOptions, SessionServer, ConnectOptions } from './protocol.ts';
export { doneLine, doneOf, renderText } from './text.ts';
export { surfaceForm } from './form.ts';
export type { TextHost } from './text.ts';
export { choiceForm, choiceKey, choiceOptions, choiceRole, optionMark, paletteMiss, PALETTE_LIMIT, RADIO_LIMIT } from './choice.ts';
export type { ChoiceForm, ChoiceOption, ChoiceValue, PaletteMiss } from './choice.ts';
export { SLOT_ONCE, filledOnce } from './slots.ts';
export { coreModels, CHART_HORIZONTAL_BARS, CORE_CATALOG_ID, DIAGRAM_LIMITS, compareCells, itemIds, listMove, safeLinkAddress, TABLE_AUTO_PAGE_ABOVE, TABLE_AUTO_PAGE_SIZE } from './core-models.ts';
export type { ListMove, MoveTarget } from './core-models.ts';
export { CANVAS_DEPTH, CANVAS_LIMITS, GIVEN_COLOR, GRADIENT_STOPS, MOTION_LONGEST, SHADOW_LEVELS, SceneCounter, drawnPoint, gradientOf, isContainer, motionMs, motionOf, plainFill, shadowOf, symbolTable, unplaced } from './canvas-scene.ts';
export type { CanvasMotion, FillGradient, GradientStop, SceneCount, ShadowLevel, SymbolTable } from './canvas-scene.ts';
export { FORMATTED_TEXT_LIMITS, readFormattedText } from './formatted.ts';
export type { FormattedBlock, FormattedLimits, FormattedRun, FormattedText } from './formatted.ts';
export { DEFAULT_DESIGN, DEFAULT_DESIGN_ID, DEFAULT_DESIGN_RANGE } from './default-design.ts';
export { designInMode } from './design.ts';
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
  NodeError,
  Question,
  Replacement,
  ResolvedDesign,
  ResolvedNavigation,
  ResolvedSurface,
  NavigationGroupItem,
  NavigationSectionItem,
  Section,
  SessionLimits,
  SessionOptions,
  SessionResult,
  DoneMessage,
  ShownView,
  SlotInstance,
  ShadowStyle,
  TypeStyle,
  ViewDiagnostic,
  HostDiagnostic,
  ViewEnd,
  ViewEndReason,
  ViewError,
  ViewNode,
  ViewProblem,
  ViewSession,
} from './types.ts';
