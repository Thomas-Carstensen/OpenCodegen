import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase, isValidIdentifier} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {
  HTTP_METHODS,
  groupOperationsByTag as sharedGroupOperationsByTag,
  lastPathSegment,
  templateFallbackName,
  walkOperations,
  type HttpMethod,
  type RawParameter,
} from '../../operations.js';
import {resolveContentType} from '../../content-types.js';
import {getMultipartBodyType} from './multipart.js';
import {getRequestBodyType, getResponseType} from './type-resolution.js';
import type {DateAnalysis} from '../dates.js';
import {resolveOperationDates, type OperationDates} from './operation-dates.js';

export {HTTP_METHODS, type HttpMethod};

/** A parsed operation with all info needed to generate its client method. */
export interface ParsedOperation {
  method: HttpMethod;
  path: string;
  operationId: string;
  tags: string[];
  parameters: RawParameter[];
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
  /** Each multipart field's type string; the imports come from these, as `resolvedBodyType` is an inline object type. */
  multipartFieldTypes?: string[];
  /** Where the operation's payloads and parameters hold dates; absent for dateType 'string'. */
  dates?: OperationDates;
}

/** Converts a string (hyphens, dots, etc.) to a valid JS identifier, e.g. "X-Tenant-Id" → "xTenantId". */
export const toSafeVarName = (name: string): string => {
  const parts = name.split(/[^a-zA-Z0-9]+/);
  return parts
    .map((part, i) => {
      if (!part) return '';
      return i === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join('');
};

/**
 * Derives a method name from a path when operationId is missing — the last non-template segment, camelCased.
 * C# specs without operationIds typically follow `[Route("api/[controller]/[action]")]`, so that segment is the action name.
 * Null when no usable segment exists (e.g. "/" or template-only paths).
 */
export const lastPathSegmentToMethodName = (path: string): string | null => {
  const last = lastPathSegment(path);
  if (last === null) return null;
  if (/[-_]/.test(last)) {
    return toCamelCase(last);
  }
  return last.charAt(0).toLowerCase() + last.slice(1);
};

/** Thin re-export of the shared `groupOperationsByTag`, kept here so existing imports of `./operations.js` keep working. */
export const groupOperationsByTag = (operations: ParsedOperation[]): Map<string, ParsedOperation[]> =>
  sharedGroupOperationsByTag(operations);

/**
 * Parses all operations, layering TypeScript type strings (`responseType`, `resolvedBodyType`, multipart detection)
 * on top of the shared `walkOperations` walk, plus each operation's date positions when a date analysis is given.
 */
export const parseOperations = (
  doc: OpenAPIV3.Document,
  config: CodegenConfig,
  generics: GenericsClassification,
  dateAnalysis?: DateAnalysis,
): ParsedOperation[] => {
  const rawOperations = walkOperations(doc);

  return rawOperations.map((raw) => {
    // Sanitized only when needed: `pets.list` / `get-pet` are legal operationIds but not legal
    // JS method names, and emitting one verbatim fails later as a Prettier "invalid syntax"
    // error pointing at generated code instead of at the spec. An already-valid identifier
    // (including the method+slug path fallback) passes through untouched.
    const rawName =
      raw.operationId ?? lastPathSegmentToMethodName(raw.path) ?? templateFallbackName(raw.method, raw.path);
    const operationId = isValidIdentifier(rawName) ? rawName : toSafeVarName(rawName);
    if (!operationId) {
      throw new Error(
        `Operation '${raw.method.toUpperCase()} ${raw.path}' has an operationId (${JSON.stringify(rawName)}) with no ` +
          `alphanumeric characters to build a method name from. Rename it in the OpenAPI spec.`,
      );
    }

    // The body's content type is classified once, by the same rule the C# generator uses; a type nobody supports throws here.
    const body = resolveContentType(raw.requestBody?.content, operationId, 'request');
    const multipartBodyType =
      body?.family === 'multipart' ? getMultipartBodyType(body.mediaType, operationId, config, generics, doc) : null;
    const isMultipart = multipartBodyType !== null;

    // Resolved once here — reused by both generateMethod and generateClientClass.
    const resolvedBodyType = multipartBodyType ? multipartBodyType.type : getRequestBodyType(body, config, generics);

    const responseType = getResponseType(raw.responses, config, generics, doc, operationId);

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
      multipartFieldTypes: multipartBodyType?.fieldTypes,
      dates: dateAnalysis && resolveOperationDates(raw, operationId, dateAnalysis, doc, body),
    };
  });
};
