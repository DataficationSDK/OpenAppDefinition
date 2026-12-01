/**
 * @openappdefinition/authoring: what a person or a model needs to write an
 * app and see it: a guide in topics whose every example is checked, and a
 * way to look at an app's screens without a browser.
 */
export * from './guide.ts';
export * from './look.ts';
export * from './drafts.ts';
export * from './server.ts';
export * from './serve.ts';
export { DEFAULT_DEFINITION_BYTES, DEFAULT_SIZES, definitionLimitProblem, limitWords, sizeBounds, sizeWords } from './sizes.ts';
export type { SizeBounds } from './sizes.ts';
export { CALLS_FILE, KEPT_CALLS_FILE, MAX_CALLS_FILE_BYTES } from './server-journal.ts';
export type { CallRecord, StartRecord } from './server-journal.ts';
export { SCREEN_SENTENCE } from './server-text.ts';
export { MAX_SCREEN_CONTENT_CHARS, SCREEN_TOOLS, SCREEN_WAIT_MS } from './server-screen.ts';
export type { ScreenBuilder } from './server-screen.ts';
export { SCREEN_EXTENSION, SCREEN_MIME_TYPE, SCREEN_SERVER_CAPABILITIES, MAX_SCREEN_DEPTH, clientDrawsScreens, screenResource, isScreenUri, screenToolMeta, screenContent, fallbackScreenHtml } from './screen-server.ts';
export type { ScreenResource, ScreenResourceEntry, ScreenResourceRead, ScreenContentInput } from './screen-server.ts';
export type { ScreenData, ScreenLine } from './screen/types.ts';
export { screenPage } from './screen-page.ts';
export type { ScreenPage, ScreenPageOptions } from './screen-page.ts';
export { FETCH_ACCEPT, FETCH_IDLE_MS, FETCH_MAX_ADDRESS, FETCH_MAX_ATTEMPTS, FETCH_MAX_REDIRECTS, FETCH_TOTAL_MS, FETCH_USER_AGENT, fetchBytes, isPublicAddress } from './fetch-bytes.ts';
export type { FetchBytesOptions, FetchConnect, FetchResolve } from './fetch-bytes.ts';
export { readFileBytes } from './read-bytes.ts';
export { DEFAULT_FETCH_HOSTS, MAX_CREDIT_CHARS, MAX_SOURCE_CHARS, PICTURE_ENDINGS } from './add-asset.ts';
export type { PictureFetch } from './add-asset.ts';
export { FIT_JPEG_QUALITY, FIT_RUN_MS, FIT_SIDES, FIT_TOTAL_MS, MAX_FIT_INPUT_BYTES, MAX_FIT_PIXELS, PICTURE_TOOL, PNG_SMALLEST_SIDE, SUGGESTED_SIDE, fitAvailable, fitPicture, fitRefusal, fitRefusalSentence, isHeif, needsFitting, unfitRefusal } from './fit-picture.ts';
export type { FitOutcome, FitRefusal, FitSettings, FitWhyNot } from './fit-picture.ts';
export { MAX_KEPT_BYTES, MAX_KEPT_PICTURES, MAX_KEPT_PICTURE_BYTES, PICTURE_GRACE_MS, PICTURES_FOLDER, PictureStore, pictureFileName } from './pictures.ts';
export type { Kept, PictureStoreOptions } from './pictures.ts';
export type { BytesRefusalCode, BytesRefused, BytesResult, BytesTaken } from './bytes-result.ts';
export { memoryHost } from './memory-host.ts';
export type { MemoryHost, MemoryHostOptions, MemoryPerson, MemorySource, AskedRequest, Decided, SentNotification } from './memory-host.ts';
