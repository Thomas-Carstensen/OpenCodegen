import type {OpenAPIV3} from 'openapi-types';

/**
 * Language-neutral reading of a content-type string, shared by every generator so "is this JSON?" has one
 * answer: `application/json` or any `+json` suffix, whatever its case or parameters. Anything under `text/` is text.
 */

/** Bare media type, lower-cased, with any parameters stripped (`application/json; charset=utf-8`). */
export const bareMediaType = (contentType: string): string => contentType.split(';')[0]!.trim().toLowerCase();

export const isJsonContentType = (contentType: string): boolean => {
  const bare = bareMediaType(contentType);
  return bare === 'application/json' || bare.endsWith('+json');
};

export const isTextContentType = (contentType: string): boolean => bareMediaType(contentType).startsWith('text/');

/** The media type object of the first JSON entry of a `content` map, or undefined when it has none. */
export const findJsonContent = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
): OpenAPIV3.MediaTypeObject | undefined =>
  Object.entries(content ?? {}).find(([contentType]) => isJsonContentType(contentType))?.[1];

/**
 * The four content-type families both generators distinguish. `json` is typed by its schema in both directions,
 * `text` is a `string` (responses only), `binary` is a file (C# `FileResponse`/`Stream`, TypeScript `Blob`), and
 * `multipart` is a form upload (requests only).
 */
export type ContentTypeFamily = 'json' | 'text' | 'binary' | 'multipart';

export type ContentDirection = 'request' | 'response';

/** A resolved content-type choice for one operation's request body or response. */
export interface ResolvedContentType {
  contentType: string;
  family: ContentTypeFamily;
  mediaType: OpenAPIV3.MediaTypeObject;
  /** Every usable entry of the chosen family, in declared order (`application/json` and `text/json`, say). */
  familyEntries: [string, OpenAPIV3.MediaTypeObject][];
}

/**
 * The declared request content type a client must send itself, because its default would be wrong: a JSON-family
 * type other than plain `application/json` (`application/json-patch+json` is answered with 415 when sent as
 * `application/json`), or a concrete binary type. A wildcard (`image/*`, `application/*+json`) names no type to
 * send, so the client's default goes. Undefined otherwise.
 */
export const declaredRequestContentType = (body: ResolvedContentType | null): string | undefined => {
  if (!body || body.contentType.includes('*')) return undefined;
  if (body.family === 'json') return bareMediaType(body.contentType) === 'application/json' ? undefined : body.contentType;
  return body.family === 'binary' ? body.contentType : undefined;
};

const MULTIPART_FORM_DATA = 'multipart/form-data';
const FORM_URLENCODED = 'application/x-www-form-urlencoded';
const EVENT_STREAM = 'text/event-stream';

/** Rejects `application/x-www-form-urlencoded` and `text/event-stream`, the types no generator supports in either direction. */
const rejectUnsupported = (contentType: string, operationId: string, direction: ContentDirection): void => {
  if (bareMediaType(contentType) === FORM_URLENCODED) {
    throw new Error(
      `Operation '${operationId}' declares an '${FORM_URLENCODED}' ${direction} body. ` +
        `OpenCodegen does not support form-urlencoded bodies.`,
    );
  }
  if (bareMediaType(contentType) === EVENT_STREAM) {
    throw new Error(
      `Operation '${operationId}' declares a '${EVENT_STREAM}' ${direction}. ` +
        `OpenCodegen does not support SSE (Server-Sent Events).`,
    );
  }
};

/** The entries of a `content` map no generator rejects: everything except form-urlencoded and event-stream. */
const usableContentEntries = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
): [string, OpenAPIV3.MediaTypeObject][] =>
  Object.entries(content ?? {}).filter(
    ([contentType]) => bareMediaType(contentType) !== FORM_URLENCODED && bareMediaType(contentType) !== EVENT_STREAM,
  );

/**
 * Throws, naming the operation, when a `content` map offers only types no generator supports (form-urlencoded and
 * event-stream). They are rejected only when nothing else is offered, since ASP.NET often lists several content
 * types for one body. An empty or absent map is the bodyless case, and fine.
 */
export const assertSomethingSupported = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
  operationId: string,
  direction: ContentDirection,
): void => {
  const entries = Object.entries(content ?? {});
  if (entries.length === 0 || usableContentEntries(content).length > 0) return;
  for (const [contentType] of entries) rejectUnsupported(contentType, operationId, direction);
};

/** The family of a usable content type: JSON (`application/json` or `+json`), `text/*`, `multipart/form-data`, or binary. */
const familyOf = (contentType: string): ContentTypeFamily => {
  if (isJsonContentType(contentType)) return 'json';
  if (isTextContentType(contentType)) return 'text';
  if (bareMediaType(contentType) === MULTIPART_FORM_DATA) return 'multipart';
  // Binary catch-all: application/octet-stream, image/*, application/pdf, application/vnd.* that is not +json, ...
  return 'binary';
};

/** The families by precedence: JSON first, so `application/vnd.api+json` is JSON, not binary. */
const FAMILY_PRECEDENCE: readonly ContentTypeFamily[] = ['json', 'text', 'multipart', 'binary'];

/**
 * The family of usable `content` entries by the fixed precedence: JSON (`application/json` or `+json`) -> `text/*` ->
 * `multipart/form-data` -> binary catch-all. Checks no direction and never throws, so the document analysis can read
 * which schema a generator will type before any generator has reported a spec error. Null when nothing usable is
 * offered.
 */
export const pickContentType = (content: Record<string, OpenAPIV3.MediaTypeObject> | undefined): ResolvedContentType | null => {
  const candidates = usableContentEntries(content);
  const family = FAMILY_PRECEDENCE.find((candidate) => candidates.some(([contentType]) => familyOf(contentType) === candidate));
  if (!family) return null;

  const familyEntries = candidates.filter(([contentType]) => familyOf(contentType) === family);
  // A concrete type is preferred to a wildcard one (ASP.NET lists `application/*+json` beside `application/json`).
  const [contentType, mediaType] =
    family === 'json' ? (familyEntries.find(([type]) => !type.includes('*')) ?? familyEntries[0]!) : familyEntries[0]!;
  return {contentType, family, mediaType, familyEntries};
};

/**
 * The `Accept` value for a success response: the declared media types of the family the client reads (the JSON types
 * only, when JSON is declared beside XML), comma-joined in declared order with no q-values, and wildcards as declared.
 * Undefined when the response declares no usable content, so no `Accept` is sent.
 */
export const acceptedContentTypes = (content: Record<string, OpenAPIV3.MediaTypeObject> | undefined): string | undefined =>
  pickContentType(content)
    ?.familyEntries.map(([contentType]) => contentType)
    .join(', ');

/**
 * Resolve the content-type family governing an operation's request body or response, by `pickContentType`'s
 * precedence, with `text/*` allowed for responses only and `multipart/form-data` for requests only. Returns `null`
 * when `content` is undefined or empty (the bodyless case).
 *
 * Form-urlencoded and event-stream never take part in the precedence (see `assertSomethingSupported`), so a JSON type
 * offered next to one is used. Every throw names the operation.
 */
export const resolveContentType = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
  operationId: string,
  direction: ContentDirection,
): ResolvedContentType | null => {
  assertSomethingSupported(content, operationId, direction);
  const picked = pickContentType(content);
  if (picked?.family === 'text' && direction === 'request') {
    throw new Error(
      `Operation '${operationId}' declares a 'text/*' request body ('${picked.contentType}'). ` +
        `OpenCodegen does not support text/* request bodies. Use JSON or a binary content type.`,
    );
  }
  if (picked?.family === 'multipart' && direction === 'response') {
    throw new Error(
      `Operation '${operationId}' declares '${MULTIPART_FORM_DATA}' as a response content type. ` +
        `OpenCodegen does not support multipart responses.`,
    );
  }
  return picked;
};
