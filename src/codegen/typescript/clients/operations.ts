import type {OpenAPIV3} from 'openapi-types';
import type {ResolvedCodegenConfig} from '../../../config/schema.js';
import {unwrapNullable} from '../../../parser/resolver.js';
import {toCamelCase, isValidIdentifier, type GenerationContext} from '../types.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {TS_BASE_CLIENT_MEMBERS} from '../base.js';
import {methodNamesForTag, operationBaseName, operationScope, toCamelIdentifier, type NameTable} from '../../naming.js';
import {
  findSuccessResponse,
  operationKey,
  operationNameSource,
  type HttpMethod,
  type RawOperation,
  type RawParameter,
} from '../../operations.js';
import {acceptedContentTypes, declaredRequestContentType, resolveContentType} from '../../content-types.js';
import {resolveParameterType} from './params.js';
import {getMultipartBodyType} from './multipart.js';
import {getRequestBodyType, getResponseType, resolveSuccessBody, type SuccessBody} from './type-resolution.js';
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
  /** What `request()` makes of an empty JSON success body (see `emptyJsonBody`); absent means `undefined`. */
  emptyBody?: 'null' | 'error';
  /** Where the operation's payloads and parameters hold dates; absent for dateType 'string'. */
  dates?: OperationDates;
}

/**
 * A path segment as a method name, kept close to the path: camelCased when it holds `-` or `_`, else with its first
 * letter lower-cased. C# specs without operationIds typically follow `[Route("api/[controller]/[action]")]`, so the
 * last segment is the action name.
 */
const pathSegmentToMethodName = (segment: string): string =>
  /[-_]/.test(segment) ? toCamelCase(segment) : segment.charAt(0).toLowerCase() + segment.slice(1);

/**
 * The camelCased method name for an operation, given its base name (see `operationBaseName`: the `operationName`
 * hook's, else the operationId, stripped of its client's `{Tag}_` prefix; `undefined` when there is neither). A base
 * name always goes through the shared identifier rule, so `GetFaculties` and `get-faculties` both give `getFaculties`.
 * Without one the name falls back to the last path segment (else the method and path), which is passed through when
 * it is already a valid identifier and made one otherwise.
 */
export const resolveMethodName = (raw: Pick<RawOperation, 'method' | 'path'>, baseName: string | undefined): string => {
  const rawName = operationNameSource(raw, baseName, pathSegmentToMethodName);
  if (baseName === undefined && isValidIdentifier(rawName)) return rawName;
  return toCamelIdentifier(rawName, `the operation '${operationKey(raw)}', named`);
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
 * What `request()` makes of an empty JSON success body, as the C# client does: an `ApiError` when the response schema
 * is not nullable (`unwrapNullable`, the C# reading too), since its type admits no `undefined`, else the empty value
 * `nullableType` types it with (`null`, or `undefined`, which needs nothing passed). A JSON response without a schema
 * is nullable, as in C#. Absent for a response that is not JSON. Called after the response type is resolved, which
 * reports a broken `$ref` first.
 */
const emptyJsonBody = (
  success: SuccessBody,
  doc: OpenAPIV3.Document,
  nullableType: ResolvedCodegenConfig['nullableType'],
): 'null' | 'error' | undefined => {
  if (success.kind !== 'json') return undefined;
  if (success.schema !== undefined && !unwrapNullable(success.schema, doc).nullable) return 'error';
  return nullableType === 'null' ? 'null' : undefined;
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
        resolveParameterType(param, ctx, operationId, operationScope(analysis.names, raw, {kind: 'parameters', in: param.in})),
      ]),
    );

    // The body's content type is classified once, by the same rule the C# generator uses; a type nobody supports throws here.
    const body = resolveContentType(raw.requestBody?.content, operationId, 'request');
    const multipartBodyType =
      body?.family === 'multipart'
        ? getMultipartBodyType(body.mediaType, operationId, ctx, operationScope(analysis.names, raw, {kind: 'multipart'}))
        : null;
    const isMultipart = multipartBodyType !== null;

    // Resolved once here — reused by both generateMethod and generateClientClass.
    const resolvedBodyType = multipartBodyType ? multipartBodyType.type : getRequestBodyType(body, ctx, scope);

    const success = resolveSuccessBody(raw.responses, doc, operationId);
    const responseType = getResponseType(success, ctx, scope);
    const successResponse = findSuccessResponse(doc, raw.responses);

    return {
      method: raw.method,
      path: raw.path,
      operationId,
      source: raw,
      tags: raw.tags,
      parameters: raw.parameters,
      paramTypes,
      requestBody: raw.requestBody,
      responseType,
      accept: acceptedContentTypes(successResponse?.content),
      summary: raw.summary,
      description: raw.description,
      returnsDescription: successResponse?.description,
      deprecated: raw.deprecated,
      isMultipart,
      resolvedBodyType: resolvedBodyType ?? undefined,
      multipartFieldTypes: multipartBodyType?.fieldTypes,
      bodyContentType: declaredRequestContentType(body),
      responseKind: success.kind === 'text' || success.kind === 'blob' ? success.kind : undefined,
      emptyBody: emptyJsonBody(success, doc, ctx.config.nullableType),
      dates: dateAnalysis && resolveOperationDates(raw, operationId, dateAnalysis, doc, body),
    };
  });
};
