import type {OpenAPIV3} from 'openapi-types';
import {toCamelCase, isValidIdentifier, type GenerationContext} from '../types.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {TS_BASE_CLIENT_MEMBERS} from '../base.js';
import {methodNamesForTag, operationBaseName, operationScope, type NameTable} from '../../naming.js';
import {
  findSuccessContent,
  lastPathSegment,
  successResponseDescription,
  templateFallbackName,
  type HttpMethod,
  type RawOperation,
  type RawParameter,
} from '../../operations.js';
import {acceptedContentTypes, declaredRequestContentType, resolveContentType} from '../../content-types.js';
import {resolveParameterType} from './params.js';
import {getMultipartBodyType} from './multipart.js';
import {findSuccessResponse, getRequestBodyType, getResponseType} from './type-resolution.js';
import type {DateAnalysis} from '../dates.js';
import {resolveOperationDates, type OperationDates} from './operation-dates.js';

/** A parsed operation with all info needed to generate its client method. */
export interface ParsedOperation {
  method: HttpMethod;
  path: string;
  /** The generated method name. Each client renames it for its own tag with `nameOperationsForTag`. */
  operationId: string;
  /** The shared walk's operation this was parsed from, for the per-tag renaming. */
  source: RawOperation;
  tags: string[];
  parameters: RawParameter[];
  /** Each parameter's type, resolved once, since resolving names the parameter's inline types. */
  paramTypes: Map<RawParameter, string>;
  requestBody?: OpenAPIV3.RequestBodyObject;
  /** Whether the spec marks the request body `required`; otherwise the caller may leave it out. */
  bodyRequired: boolean;
  responseType: string;
  /** The `Accept` value from the declared success response (see `acceptedContentTypes`); absent without content. */
  accept?: string;
  /** Operation summary (short description) */
  summary?: string;
  /** Operation description (detailed) */
  description?: string;
  /** The success response's description, which documents the return value; absent when it has none. */
  returnsDescription?: string;
  /** Whether the operation is deprecated */
  deprecated?: boolean;
  /** Whether the request body is multipart/form-data */
  isMultipart?: boolean;
  /** Pre-resolved request body type string (used when isMultipart=true) */
  resolvedBodyType?: string;
  /** Each multipart field's type string; the imports come from these, as `resolvedBodyType` is an inline object type. */
  multipartFieldTypes?: string[];
  /** The request content type the client sends itself (see `declaredRequestContentType`). */
  bodyContentType?: string;
  /** How `request()` reads a success body declared as text or binary, whatever content type the server sends. */
  responseKind?: 'text' | 'blob';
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
const lastPathSegmentToMethodName = (path: string): string | null => {
  const last = lastPathSegment(path);
  if (last === null) return null;
  if (/[-_]/.test(last)) {
    return toCamelCase(last);
  }
  return last.charAt(0).toLowerCase() + last.slice(1);
};

/**
 * The camelCased method name for an operation, given its base name (see `operationBaseName`: the `operationName`
 * hook's, else the operationId, stripped of its client's `{Tag}_` prefix; `undefined` when there is neither). A base
 * name is always camelCased, so `GetFaculties` and `get-faculties` both give `getFaculties`. Without one the name
 * falls back to the last path segment, which is passed through when it is already a valid identifier and sanitized
 * otherwise.
 */
export const resolveMethodName = (raw: Pick<RawOperation, 'method' | 'path'>, baseName: string | undefined): string => {
  const rawName = baseName ?? lastPathSegmentToMethodName(raw.path) ?? templateFallbackName(raw.method, raw.path);
  const safe = baseName === undefined && isValidIdentifier(rawName) ? rawName : toSafeVarName(rawName);
  // `toSafeVarName` keeps a leading digit (`2024Summary`), which no JS method name may start with.
  const name = /^[0-9]/.test(safe) ? `_${safe}` : safe;
  if (!name) {
    throw new Error(
      `Operation '${raw.method.toUpperCase()} ${raw.path}' has an operationId (${JSON.stringify(rawName)}) with no ` +
        `alphanumeric characters to build a method name from. Rename it in the OpenAPI spec.`,
    );
  }
  return name;
};

/** One client's operations as that client names them: each method name drops the `{Tag}_` prefix (see `methodNamesForTag`). */
export const nameOperationsForTag = (ops: ParsedOperation[], tag: string, names: NameTable): ParsedOperation[] => {
  const methodNames = methodNamesForTag(
    ops.map((op) => op.source),
    tag,
    names,
    resolveMethodName,
    TS_BASE_CLIENT_MEMBERS,
  );
  return ops.map((op, i) => ({...op, operationId: methodNames[i]!}));
};

/**
 * Parses all operations, layering TypeScript type strings (`responseType`, `resolvedBodyType`, multipart detection)
 * on top of the shared walk in `analysis.operations`, plus each operation's date positions when a date analysis is given.
 */
export const parseOperations = (
  ctx: GenerationContext,
  analysis: DocumentAnalysis,
  dateAnalysis: DateAnalysis | undefined,
): ParsedOperation[] => {
  const {doc} = ctx;
  return analysis.operations.map((raw) => {
    // Named without a tag here, which is what diagnostics use; each client renames it for its own tag.
    // `pets.list` / `get-pet` are legal operationIds but not legal JS method names, so a declared id is always
    // camelCased rather than emitted verbatim (which would fail later as a Prettier "invalid syntax" error).
    const operationId = resolveMethodName(raw, operationBaseName(analysis.names, raw));
    const scope = operationScope(analysis.names, raw);

    const paramTypes = new Map(
      raw.parameters.map((param) => [
        param,
        resolveParameterType(param, ctx, operationId, operationScope(analysis.names, raw, 'parameters', param.in)),
      ]),
    );

    // The body's content type is classified once, by the same rule the C# generator uses; a type nobody supports throws here.
    const body = resolveContentType(raw.requestBody?.content, operationId, 'request');
    const multipartBodyType =
      body?.family === 'multipart'
        ? getMultipartBodyType(body.mediaType, operationId, ctx, operationScope(analysis.names, raw, 'multipart'))
        : null;
    const isMultipart = multipartBodyType !== null;

    // Resolved once here — reused by both generateMethod and generateClientClass.
    const resolvedBodyType = multipartBodyType ? multipartBodyType.type : getRequestBodyType(body, ctx, scope);

    const success = findSuccessResponse(raw.responses, doc, operationId);
    const responseType = getResponseType(success, ctx, scope);

    return {
      method: raw.method,
      path: raw.path,
      operationId,
      source: raw,
      tags: raw.tags,
      parameters: raw.parameters,
      paramTypes,
      requestBody: raw.requestBody,
      bodyRequired: raw.requestBody?.required === true,
      responseType,
      accept: acceptedContentTypes(findSuccessContent(doc, raw.responses)),
      summary: raw.summary,
      description: raw.description,
      returnsDescription: successResponseDescription(doc, raw.responses),
      deprecated: raw.deprecated,
      isMultipart,
      resolvedBodyType: resolvedBodyType ?? undefined,
      multipartFieldTypes: multipartBodyType?.fieldTypes,
      bodyContentType: declaredRequestContentType(body),
      responseKind: success.kind === 'text' || success.kind === 'blob' ? success.kind : undefined,
      dates: dateAnalysis && resolveOperationDates(raw, operationId, dateAnalysis, doc, body),
    };
  });
};
