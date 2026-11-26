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
