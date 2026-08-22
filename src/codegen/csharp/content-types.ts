import type {OpenAPIV3} from 'openapi-types';

/**
 * The four content-type families the C# generator distinguishes. Each maps to a
 * different generated shape (see `csharp-client-target-design.md`'s content-type
 * table): `json` -> typed `T` both directions, `text` -> `string` (responses only),
 * `binary` -> `FileResponse` (responses) / `Stream` (requests), `multipart` ->
 * `MultipartFormDataContent` (requests only).
 */
export type ContentTypeFamily = 'json' | 'text' | 'binary' | 'multipart';

export type ContentDirection = 'request' | 'response';

/** A resolved content-type choice for one operation's request body or response. */
export interface ResolvedContentType {
  contentType: string;
  family: ContentTypeFamily;
  mediaType: OpenAPIV3.MediaTypeObject;
}

const MULTIPART_FORM_DATA = 'multipart/form-data';
const FORM_URLENCODED = 'application/x-www-form-urlencoded';
const EVENT_STREAM = 'text/event-stream';

const isJson = (contentType: string): boolean => contentType === 'application/json' || contentType.endsWith('+json');
const isText = (contentType: string): boolean => contentType.startsWith('text/');

/**
 * Guard clauses that are unconditionally rejected regardless of what else the
 * operation declares — `application/x-www-form-urlencoded` and `text/event-stream`
 * are out of scope in both directions (see design doc's "Out of scope").
 */
const rejectUnconditionally = (contentType: string, operationId: string, direction: ContentDirection): void => {
  if (contentType === FORM_URLENCODED) {
    throw new Error(
      `Operation '${operationId}' declares an '${FORM_URLENCODED}' ${direction} body. ` +
        `OpenCodegen does not support form-urlencoded bodies for C# generation.`,
    );
  }
  if (contentType === EVENT_STREAM) {
    throw new Error(
      `Operation '${operationId}' declares a '${EVENT_STREAM}' ${direction}. ` +
        `OpenCodegen does not support SSE (Server-Sent Events) for C# generation.`,
    );
  }
};

/**
 * Resolve the content-type family that governs an operation's request body or
 * response, from its `content` map, per the design's fixed precedence: JSON
 * (`application/json` or a `+json` suffix, checked first so `application/vnd.api+json`
 * is JSON, not binary) -> `text/*` -> `multipart/form-data` (requests only) -> binary
 * catch-all (`application/octet-stream`, `image/*`, `application/pdf`,
 * `application/vnd.*`, any other non-text type).
 *
 * Returns `null` when `content` is undefined/empty (no body/no content declared —
 * the bodyless case, handled by the caller).
 *
 * Every guard-clause throw names the operation, per the design's acceptance criteria.
 */
export const resolveContentType = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
  operationId: string,
  direction: ContentDirection,
): ResolvedContentType | null => {
  if (!content) return null;
  const entries = Object.entries(content);
  if (entries.length === 0) return null;

  for (const [contentType] of entries) {
    rejectUnconditionally(contentType, operationId, direction);
  }

  const jsonEntry = entries.find(([contentType]) => isJson(contentType));
  if (jsonEntry) {
    return {contentType: jsonEntry[0], family: 'json', mediaType: jsonEntry[1]};
  }

  const textEntry = entries.find(([contentType]) => isText(contentType));
  if (textEntry) {
    if (direction === 'request') {
      throw new Error(
        `Operation '${operationId}' declares a 'text/*' request body ('${textEntry[0]}'). ` +
          `OpenCodegen does not support text/* request bodies for C# generation — use JSON or a binary content type.`,
      );
    }
    return {contentType: textEntry[0], family: 'text', mediaType: textEntry[1]};
  }

  const multipartEntry = entries.find(([contentType]) => contentType === MULTIPART_FORM_DATA);
  if (multipartEntry) {
    if (direction === 'response') {
      throw new Error(
        `Operation '${operationId}' declares '${MULTIPART_FORM_DATA}' as a response content type. ` +
          `OpenCodegen does not support multipart responses for C# generation.`,
      );
    }
    return {contentType: multipartEntry[0], family: 'multipart', mediaType: multipartEntry[1]};
  }

  // Binary catch-all: whatever's left (application/octet-stream, image/*, application/pdf,
  // application/vnd.* that isn't +json, or any other non-text type).
  const [contentType, mediaType] = entries[0]!;
  return {contentType, family: 'binary', mediaType};
};
