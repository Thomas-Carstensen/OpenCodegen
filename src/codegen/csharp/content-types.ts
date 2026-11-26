import type {OpenAPIV3} from 'openapi-types';

/**
 * The four content-type families the C# generator distinguishes: `json` -> typed `T`
 * both directions, `text` -> `string` (responses only), `binary` -> `FileResponse`
 * (responses) / `Stream` (requests), `multipart` -> `MultipartFormDataContent` (requests only).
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

/** Bare media type, lower-cased, with any parameters stripped (`application/json; charset=utf-8`). */
const bare = (contentType: string): string => contentType.split(';')[0]!.trim().toLowerCase();

/** JSON family: `application/json` or any `+json` suffix, whatever its case or parameters. */
export const isJson = (contentType: string): boolean => bare(contentType) === 'application/json' || bare(contentType).endsWith('+json');
const isText = (contentType: string): boolean => bare(contentType).startsWith('text/');

/** `application/x-www-form-urlencoded` and `text/event-stream` are rejected in both directions, unconditionally. */
const rejectUnconditionally = (contentType: string, operationId: string, direction: ContentDirection): void => {
  if (bare(contentType) === FORM_URLENCODED) {
    throw new Error(
      `Operation '${operationId}' declares an '${FORM_URLENCODED}' ${direction} body. ` +
        `OpenCodegen does not support form-urlencoded bodies for C# generation.`,
    );
  }
  if (bare(contentType) === EVENT_STREAM) {
    throw new Error(
      `Operation '${operationId}' declares a '${EVENT_STREAM}' ${direction}. ` +
        `OpenCodegen does not support SSE (Server-Sent Events) for C# generation.`,
    );
  }
};

/**
 * Resolve the content-type family governing an operation's request body or response,
 * per a fixed precedence: JSON (`application/json` or `+json`, checked first so
 * `application/vnd.api+json` is JSON, not binary) -> `text/*` -> `multipart/form-data`
 * (requests only) -> binary catch-all. Returns `null` when `content` is undefined/empty
 * (the bodyless case). Every throw names the operation.
 */
export const resolveContentType = (
  content: Record<string, OpenAPIV3.MediaTypeObject> | undefined,
  operationId: string,
  direction: ContentDirection,
): ResolvedContentType | null => {
  if (!content) return null;
  const entries = Object.entries(content);
  if (entries.length === 0) return null;

  // Unsupported-in-both-directions types never participate in precedence matching — otherwise
  // `text/event-stream` would match the `text/*` branch and be generated as a string body.
  const isUnconditionallyUnsupported = (contentType: string): boolean =>
    bare(contentType) === FORM_URLENCODED || bare(contentType) === EVENT_STREAM;
  const candidates = entries.filter(([contentType]) => !isUnconditionallyUnsupported(contentType));

  if (candidates.length === 0) {
    for (const [contentType] of entries) {
      rejectUnconditionally(contentType, operationId, direction);
    }
  }

  const jsonEntry = candidates.find(([contentType]) => isJson(contentType));
  if (jsonEntry) {
    return {contentType: jsonEntry[0], family: 'json', mediaType: jsonEntry[1]};
  }

  const textEntry = candidates.find(([contentType]) => isText(contentType));
  if (textEntry) {
    if (direction === 'request') {
      throw new Error(
        `Operation '${operationId}' declares a 'text/*' request body ('${textEntry[0]}'). ` +
          `OpenCodegen does not support text/* request bodies for C# generation — use JSON or a binary content type.`,
      );
    }
    return {contentType: textEntry[0], family: 'text', mediaType: textEntry[1]};
  }

  const multipartEntry = candidates.find(([contentType]) => bare(contentType) === MULTIPART_FORM_DATA);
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
  const [contentType, mediaType] = candidates[0]!;
  return {contentType, family: 'binary', mediaType};
};
