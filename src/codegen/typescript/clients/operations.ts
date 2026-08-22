import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {
  HTTP_METHODS,
  groupOperationsByTag as sharedGroupOperationsByTag,
  lastPathSegment,
  templateFallbackName,
  walkOperations,
  type HttpMethod,
} from '../../operations.js';
import {getMultipartBodyType} from './multipart.js';
import {getRequestBodyType, getResponseType} from './type-resolution.js';

export {HTTP_METHODS, type HttpMethod};

/**
 * Represents a parsed operation with all relevant info.
 */
export interface ParsedOperation {
  method: HttpMethod;
  path: string;
  operationId: string;
  tags: string[];
  parameters: OpenAPIV3.ParameterObject[];
  requestBody?: OpenAPIV3.RequestBodyObject;
  responseType: string;
  hasRequestBody: boolean;
  /** Operation summary (short description) */
  summary?: string;
  /** Operation description (detailed) */
  description?: string;
  /** Whether the operation is deprecated */
  deprecated?: boolean;
  /** Whether the request body is multipart/form-data */
  isMultipart?: boolean;
  /** Pre-resolved request body type string (used when isMultipart=true) */
  resolvedBodyType?: string;
}

/**
 * Convert a string (potentially containing hyphens, dots, etc.) to a valid JS identifier.
 * E.g. "X-Tenant-Id" → "xTenantId"
 */
export const toSafeVarName = (name: string): string => {
  // Split on any non-alphanumeric character, capitalise each segment, join
  const parts = name.split(/[^a-zA-Z0-9]+/);
  return parts
    .map((part, i) => {
      if (!part) return '';
      return i === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join('');
};

/**
 * Derive a method name from a path when operationId is missing. Takes the last
 * non-template segment, camelCased. C# specs without operationIds typically
 * follow [Route("api/[controller]/[action]")], so the last segment is the
 * action name.
 *
 * Returns null when no usable segment exists (e.g. "/" or template-only paths).
 */
export const lastPathSegmentToMethodName = (path: string): string | null => {
  const last = lastPathSegment(path);
  if (last === null) return null;
  if (/[-_]/.test(last)) {
    return toCamelCase(last);
  }
  return last.charAt(0).toLowerCase() + last.slice(1);
};

/**
 * Group operations by tag. Thin re-export of the shared, shape-generic implementation —
 * kept here (rather than requiring every call site to import from `../../operations.js`)
 * so existing imports of `./operations.js` keep working.
 */
export const groupOperationsByTag = (operations: ParsedOperation[]): Map<string, ParsedOperation[]> =>
  sharedGroupOperationsByTag(operations);

/**
 * Parse all operations from an OpenAPI document. Layers TypeScript type strings
 * (`responseType`, `resolvedBodyType`, multipart detection) on top of the shared,
 * language-neutral `walkOperations` walk.
 */
export const parseOperations = (
  doc: OpenAPIV3.Document,
  config: CodegenConfig,
  generics: GenericsClassification,
): ParsedOperation[] => {
  const rawOperations = walkOperations(doc);

  return rawOperations.map((raw) => {
    // Use spec operationId if present; otherwise derive from the last path segment.
    // Falls back to method+slugified-path for template-only or empty paths.
    const operationId =
      raw.operationId ?? lastPathSegmentToMethodName(raw.path) ?? templateFallbackName(raw.method, raw.path);

    // Detect multipart/form-data
    const multipartBodyType = getMultipartBodyType(raw.requestBody, operationId, config, generics, doc);
    const isMultipart = multipartBodyType !== null;

    // Resolve body type once — used by both generateMethod and generateClientClass.
    const resolvedBodyType = isMultipart ? multipartBodyType : getRequestBodyType(raw.requestBody, config, generics);

    // Get response type
    const responseType = getResponseType(raw.responses, config, generics, doc);

    return {
      method: raw.method,
      path: raw.path,
      operationId,
      tags: raw.tags,
      parameters: raw.parameters,
      requestBody: raw.requestBody,
      responseType,
      hasRequestBody: raw.requestBody !== undefined,
      summary: raw.summary,
      description: raw.description,
      deprecated: raw.deprecated,
      isMultipart,
      resolvedBodyType: resolvedBodyType ?? undefined,
    };
  });
};
