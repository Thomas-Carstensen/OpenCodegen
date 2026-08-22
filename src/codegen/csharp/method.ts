import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName, resolveIfRef} from '../../parser/resolver.js';
import {SUCCESS_CODES, isErrorCode, lastPathSegment, templateFallbackName, type RawOperation} from '../operations.js';
import {formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier, toParamName} from './identifiers.js';
import {resolveContentType} from './content-types.js';
import {buildCookiePartLines, buildHeaderAppendLines, buildQueryAppendLines} from './params.js';
import {
  resolveCsharpNullability,
  resolveNullableType,
  resolveRequiredNullableType,
  schemaToCsharpType,
  type CsharpGenerationContext,
  type SchemaOrRef,
} from './type-map.js';



/** The C# shape of an operation's success response. */
type ResponseShape =
  | {kind: 'bodyless'}
  | {kind: 'json'; type: string; nullable: boolean}
  | {kind: 'text'}
  | {kind: 'binary'};

/**
 * Resolve the PascalCase, `Async`-suffixed method name for an operation. Every path
 * (real `operationId` or fallback) is sanitized the same way — unlike the TS
 * generator, which only cases the fallback and passes a real `operationId` through
 * verbatim, C# always PascalCases (method names must be valid, conventionally-cased
 * C# identifiers regardless of the spec's own casing).
 */
export const resolveCsharpMethodName = (raw: RawOperation): string => {
  const rawName = raw.operationId ?? lastPathSegment(raw.path) ?? templateFallbackName(raw.method, raw.path);
  return `${sanitizeIdentifier(rawName)}Async`;
};

/**
 * Resolve the success-response shape for an operation, scanning the same fixed
 * `200`..`204` code list as the TS generator (see `type-resolution.ts#getResponseType`).
 * A `204` with no `content` (or no responses at all, or no success code with a usable
 * content) resolves to `bodyless` — a plain `Task` return, never `Task<void>`. A `$ref`'d
 * success response is resolved before inspecting its content — never skipped.
 */
const resolveResponseShape = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
): ResponseShape => {
  if (!responses) return {kind: 'bodyless'};

  for (const code of SUCCESS_CODES) {
    const rawResponse = responses[code];
    if (!rawResponse) continue;
    const response = resolveIfRef<OpenAPIV3.ResponseObject>(ctx.doc, rawResponse);

    const content = response.content;
    if (!content) {
      if (code === '204') return {kind: 'bodyless'};
      continue;
    }

    const resolved = resolveContentType(content, methodName, 'response');
    if (!resolved) continue;

    if (resolved.family === 'json') {
      const schema = resolved.mediaType.schema;
      // A response body is always "optional" in the required/nullable sense — the server
      // may legitimately send nothing — so `nullable` here reflects the *schema's* own
      // nullability, which is what decides whether a null body is a contract violation.
      if (!schema) return {kind: 'json', type: 'object?', nullable: true};
      const {nullable} = resolveCsharpNullability(schema, ctx);
      return {kind: 'json', type: resolveNullableType(schema, ctx, methodName, 'Response'), nullable};
    }
    if (resolved.family === 'text') return {kind: 'text'};
    return {kind: 'binary'};
  }

  return {kind: 'bodyless'};
};

/**
 * Resolve whether an operation's declared error responses (4xx/5xx/`default`) all
 * reference exactly one schema by `$ref` (same target, not structural equality) — the
 * case that gets a typed `ApiException<TError>`. Any error response with an inline
 * schema, a non-JSON content type, or a different `$ref` breaks uniformity and falls
 * back to a plain `ApiException`. A `$ref`'d error response is resolved first (internal
 * `#/components/...` only), then the same schema-ref uniformity check runs on the
 * resolved response — it is never treated as an automatic uniformity break.
 */
const resolveErrorRefName = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  ctx: CsharpGenerationContext,
): string | null => {
  if (!responses) return null;

  const refNames = new Set<string>();
  let sawAny = false;
  let uniform = true;

  for (const [code, rawResponse] of Object.entries(responses)) {
    if (!isErrorCode(code)) continue;
    sawAny = true;

    const response = resolveIfRef<OpenAPIV3.ResponseObject>(ctx.doc, rawResponse);
    const jsonEntry = Object.entries(response.content ?? {}).find(
      ([ct]) => ct === 'application/json' || ct.endsWith('+json'),
    );
    const schema = jsonEntry?.[1].schema;
    if (!schema || !isRef(schema)) {
      uniform = false;
      continue;
    }
    const refName = extractRefName(schema.$ref);
    if (!refName) {
      uniform = false;
      continue;
    }
    refNames.add(refName);
  }

  return sawAny && uniform && refNames.size === 1 ? [...refNames][0]! : null;
};

/** One flattened parameter derived from a multipart/form-data schema's properties. */
interface MultipartField {
  wireName: string;
  varName: string;
  csType: string;
  isFile: boolean;
  isArray: boolean;
  required: boolean;
  /** Whether the *emitted* C# type is nullable — set where `csType` is decided, never
   *  re-derived by sniffing `csType` for a trailing `?`. */
  nullable: boolean;
}

/**
 * Flatten a multipart/form-data schema's properties into individual fields — "no
 * grouped options objects" applies to multipart the same as query/header/cookie
 * params. Mirrors `typescript/clients/multipart.ts`'s nested-object rejection.
 */
const resolveMultipartFields = (
  schema: SchemaOrRef | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
): MultipartField[] => {
  if (!schema) return [];
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, schema);
  if (!resolved.properties) return [];

  const required = new Set(resolved.required ?? []);
  const fields: MultipartField[] = [];

  for (const [propName, propSchemaRaw] of Object.entries(resolved.properties)) {
    const propSchema = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchemaRaw);
    const isRequired = required.has(propName);
    const varName = toParamName(propName);

    if (propSchema.type === 'array' && propSchema.items) {
      const itemSchema = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchema.items);
      if (itemSchema.type === 'object' && itemSchema.format !== 'binary' && itemSchema.properties) {
        throw new Error(
          `Operation '${methodName}': multipart field '${propName}' is an array of nested objects. ` +
            `FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
        );
      }
      const isFile = itemSchema.format === 'binary';
      const itemType = isFile ? 'Stream' : schemaToCsharpType(propSchema.items, ctx, methodName, propName);
      fields.push({
        wireName: propName,
        varName,
        csType: `List<${itemType}>`,
        isFile,
        isArray: true,
        required: isRequired,
        nullable: !isRequired,
      });
      continue;
    }

    if (propSchema.type === 'object' && propSchema.format !== 'binary' && propSchema.properties) {
      throw new Error(
        `Operation '${methodName}': multipart field '${propName}' is a nested object. ` +
          `FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
      );
    }

    const isFile = propSchema.format === 'binary';
    if (isFile) {
      fields.push({
        wireName: propName,
        varName,
        csType: 'Stream',
        isFile: true,
        isArray: false,
        required: isRequired,
        nullable: !isRequired,
      });
      continue;
    }
    const {type, nullable} = resolveRequiredNullableType(propSchemaRaw, ctx, isRequired, methodName, propName);
    fields.push({wireName: propName, varName, csType: type, isFile: false, isArray: false, required: isRequired, nullable});
  }

  // Required fields first so the flattened parameter list stays valid C# (all
  // non-defaulted parameters before any defaulted one) regardless of spec declaration
  // order. Partitioned rather than sorted, matching how every other parameter group in
  // `generateCsharpMethod` achieves the same required-first ordering.
  return [...fields.filter((f) => f.required), ...fields.filter((f) => !f.required)];
};

/** `Type name` (required) or `Type? name = null` (optional), the latter always nullable. */
const formatParam = (csType: string, varName: string, required: boolean): string => {
  if (required) return `${csType} ${varName}`;
  const nullableType = csType.endsWith('?') ? csType : `${csType}?`;
  return `${nullableType} ${varName} = null`;
};

const HTTP_METHOD_PROPERTY: Record<string, string> = {
  get: 'Get',
  post: 'Post',
  put: 'Put',
  patch: 'Patch',
  delete: 'Delete',
  head: 'Head',
  options: 'Options',
};

/**
 * Generate one C# client method from a raw operation. Consumes the shared
 * `walkOperations` result and this file's own C#-specific type/content-type/param
 * resolution — mirrors `typescript/clients/method.ts`'s role, but the parameter list
 * is flattened (no grouped options objects) and error/content-type handling is
 * considerably more involved per the design's decision table.
 */
export const generateCsharpMethod = (raw: RawOperation, ctx: CsharpGenerationContext): string => {
  const methodName = resolveCsharpMethodName(raw);

  const pathParams = raw.parameters.filter((p) => p.in === 'path');
  const queryParams = raw.parameters.filter((p) => p.in === 'query');
  const headerParams = raw.parameters.filter((p) => p.in === 'header');
  const cookieParams = raw.parameters.filter((p) => p.in === 'cookie');

  const requiredHeaderParams = headerParams.filter((p) => p.required);
  const optionalHeaderParams = headerParams.filter((p) => !p.required);
  const requiredCookieParams = cookieParams.filter((p) => p.required);
  const optionalCookieParams = cookieParams.filter((p) => !p.required);
  const requiredQueryParams = queryParams.filter((p) => p.required);
  const optionalQueryParams = queryParams.filter((p) => !p.required);

  const paramVarName = (p: OpenAPIV3.ParameterObject) => toParamName(p.name);

  // Resolve each parameter's type + nullability exactly once and cache it, keyed by
  // parameter identity (`raw.parameters` entries are stable references, filtered — not
  // copied — into the path/query/header/cookie arrays above). Resolving a schema is not
  // idempotent when it contains an inline enum: `schemaToCsharpType` synthesizes a fresh
  // `ctx.inlineEnums` entry (and its JsonConverter) on every call with no dedup, so
  // calling it twice for the same required parameter — once for `argList`, again for
  // `paramNullable`'s old `.endsWith('?')` re-derivation — emitted the enum and converter
  // twice into the same `{Tag}Client.cs`, a C# CS0101 redefinition error. `paramNullable`
  // now reads the real `nullable` boolean threaded out of `resolveCsharpNullability`
  // (the same pattern `types.ts`'s `generatePropertyDeclaration` already uses) rather
  // than sniffing an already-formatted type string.
  const resolvedParams = new Map<OpenAPIV3.ParameterObject, {type: string; nullable: boolean}>();
  const resolveParam = (p: OpenAPIV3.ParameterObject): {type: string; nullable: boolean} => {
    const cached = resolvedParams.get(p);
    if (cached) return cached;

    const resolved: {type: string; nullable: boolean} = p.schema
      ? resolveRequiredNullableType(p.schema, ctx, p.required === true, methodName, p.name)
      : {type: 'object?', nullable: true};

    resolvedParams.set(p, resolved);
    return resolved;
  };
  const paramType = (p: OpenAPIV3.ParameterObject) => resolveParam(p).type;
  // Whether the *emitted* parameter type is nullable — true for every optional
  // parameter (forced by `formatParam`) and also for a required-but-schema-nullable
  // one. This, not `param.required`, is what decides whether a `.ToString()`/append
  // expression needs a null guard (see params.ts's docstring on `scalarStringExpr`).
  const paramNullable = (p: OpenAPIV3.ParameterObject) => resolveParam(p).nullable;

  // params.ts's array-vs-scalar serialization check inspects `p.schema` directly and
  // expects it to already be resolved — `walkOperations` resolves a `$ref` *parameter*
  // itself, but a `$ref` living at `param.schema` (e.g. a named array schema reused
  // across several query params) is untouched by that. Resolve it once here, at the
  // params.ts call boundary, rather than threading `ctx.doc` into every params.ts
  // function signature.
  const paramForSerialization = (p: OpenAPIV3.ParameterObject): OpenAPIV3.ParameterObject =>
    p.schema ? {...p, schema: resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, p.schema)} : p;

  // --- Response & error shape -------------------------------------------------------
  const responseShape = resolveResponseShape(raw.responses, ctx, methodName);
  const errorRefName = resolveErrorRefName(raw.responses, ctx);
  const returnType = responseShape.kind === 'bodyless' ? 'Task' : `Task<${responseTypeString(responseShape)}>`;

  // --- Request body ------------------------------------------------------------------
  const requestBody = raw.requestBody;
  const contentResolution = requestBody ? resolveContentType(requestBody.content, methodName, 'request') : null;
  const bodyRequired = requestBody?.required === true;
  let multipartFields: MultipartField[] = [];
  let jsonBody: {type: string; nullable: boolean} | null = null;
  let binaryBody = false;

  if (contentResolution?.family === 'json') {
    const schema = contentResolution.mediaType.schema;
    // `nullable` comes out of the resolver, not from sniffing the formatted type string.
    jsonBody = schema
      ? resolveRequiredNullableType(schema, ctx, bodyRequired, methodName, 'Body')
      : {type: 'object?', nullable: true};
  } else if (contentResolution?.family === 'binary') {
    binaryBody = true;
  } else if (contentResolution?.family === 'multipart') {
    multipartFields = resolveMultipartFields(contentResolution.mediaType.schema, ctx, methodName);
  }

  // --- Parameter list, in the fixed order ---------------------------------------------
  const argList: string[] = [];
  for (const p of pathParams) argList.push(formatParam(paramType(p), paramVarName(p), true));
  for (const p of requiredHeaderParams) argList.push(formatParam(paramType(p), paramVarName(p), true));
  for (const p of requiredCookieParams) argList.push(formatParam(paramType(p), paramVarName(p), true));
  for (const p of requiredQueryParams) argList.push(formatParam(paramType(p), paramVarName(p), true));

  if (jsonBody !== null) {
    argList.push(formatParam(jsonBody.type, 'body', bodyRequired));
  } else if (binaryBody) {
    argList.push(formatParam('Stream', 'body', bodyRequired));
  } else if (multipartFields.length > 0) {
    for (const f of multipartFields) argList.push(formatParam(f.csType, f.varName, f.required));
  }

  for (const p of optionalQueryParams) argList.push(formatParam(paramType(p), paramVarName(p), false));
  for (const p of optionalHeaderParams) argList.push(formatParam(paramType(p), paramVarName(p), false));
  for (const p of optionalCookieParams) argList.push(formatParam(paramType(p), paramVarName(p), false));
  argList.push('CancellationToken cancellationToken = default');

  // --- Method body ---------------------------------------------------------------------
  const lines: string[] = [];

  let pathExpr = raw.path;
  for (const p of pathParams) pathExpr = pathExpr.replace(`{${p.name}}`, `{${paramVarName(p)}}`);
  const pathLiteral = pathParams.length > 0 ? `$"${pathExpr}"` : `"${raw.path}"`;
  lines.push(`var path = ${pathLiteral};`);

  if (queryParams.length > 0) {
    lines.push('var query = new List<string>();');
    for (const p of requiredQueryParams)
      lines.push(...buildQueryAppendLines(paramForSerialization(p), paramVarName(p), methodName, paramNullable(p)));
    for (const p of optionalQueryParams)
      lines.push(...buildQueryAppendLines(paramForSerialization(p), paramVarName(p), methodName, paramNullable(p)));
    lines.push('path = BuildPath(path, query);');
  }

  lines.push(`using var request = new HttpRequestMessage(HttpMethod.${HTTP_METHOD_PROPERTY[raw.method]}, path);`);

  for (const p of requiredHeaderParams) lines.push(...buildHeaderAppendLines(paramForSerialization(p), paramVarName(p), paramNullable(p)));
  for (const p of optionalHeaderParams) lines.push(...buildHeaderAppendLines(paramForSerialization(p), paramVarName(p), paramNullable(p)));

  if (cookieParams.length > 0) {
    lines.push('var cookieParts = new List<string>();');
    for (const p of requiredCookieParams) lines.push(...buildCookiePartLines(paramForSerialization(p), paramVarName(p), paramNullable(p)));
    for (const p of optionalCookieParams) lines.push(...buildCookiePartLines(paramForSerialization(p), paramVarName(p), paramNullable(p)));
    lines.push('if (cookieParts.Count > 0) request.Headers.TryAddWithoutValidation("Cookie", string.Join("; ", cookieParts));');
  }

  const binaryBodyNullable = !bodyRequired;

  if (jsonBody !== null) {
    const create = 'JsonContent.Create(body, options: JsonOptions)';
    lines.push(jsonBody.nullable ? `if (body is not null) request.Content = ${create};` : `request.Content = ${create};`);
  } else if (binaryBody) {
    const content = 'new StreamContent(body)';
    lines.push(binaryBodyNullable ? `if (body is not null) request.Content = ${content};` : `request.Content = ${content};`);
  } else if (multipartFields.length > 0) {
    lines.push('using var form = new MultipartFormDataContent();');
    for (const f of multipartFields) lines.push(...buildMultipartFieldLines(f));
    lines.push('request.Content = form;');
  }

  const completionOption =
    responseShape.kind === 'binary' ? 'HttpCompletionOption.ResponseHeadersRead' : 'HttpCompletionOption.ResponseContentRead';
  const responseDecl = responseShape.kind === 'binary' ? 'var response' : 'using var response';
  lines.push(`${responseDecl} = await SendAsync(request, ${completionOption}, cancellationToken).ConfigureAwait(false);`);

  lines.push(
    errorRefName
      ? `await EnsureSuccessAsync<${sanitizeIdentifier(errorRefName)}>(response, cancellationToken).ConfigureAwait(false);`
      : 'await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);',
  );

  if (responseShape.kind === 'json') {
    // A nullable response schema permits an empty/null body; a non-nullable one treats it
    // as a contract violation and throws inside ReadJsonAsync rather than returning null.
    const reader = responseShape.nullable ? 'ReadJsonOrDefaultAsync' : 'ReadJsonAsync';
    const readType = responseShape.type.endsWith('?') ? responseShape.type.slice(0, -1) : responseShape.type;
    lines.push(`return await ${reader}<${readType}>(response, cancellationToken).ConfigureAwait(false);`);
  } else if (responseShape.kind === 'text') {
    lines.push('return await ReadTextAsync(response, cancellationToken).ConfigureAwait(false);');
  } else if (responseShape.kind === 'binary') {
    lines.push('return ReadFileResponse(response);');
  }

  const bodyStr = lines.map((l) => `        ${l}`).join('\n');

  const mainDescription = raw.summary ?? raw.description;
  const jsDoc = formatXmlDoc(mainDescription, '    ');
  const obsolete = raw.deprecated ? '    [Obsolete]\n' : '';

  return [
    jsDoc + obsolete + `    public async ${returnType} ${methodName}(${argList.join(', ')})`,
    '    {',
    bodyStr,
    '    }',
  ].join('\n');
};

const responseTypeString = (shape: ResponseShape): string => {
  if (shape.kind === 'json') return shape.type;
  if (shape.kind === 'text') return 'string';
  if (shape.kind === 'binary') return 'FileResponse';
  throw new Error('responseTypeString: bodyless has no type — check kind !== "bodyless" before calling.');
};

/**
 * Statement(s) adding one flattened multipart field to the `form` builder. The guard
 * is keyed on the field's *type* nullability (an optional field's `csType` is always
 * forced nullable by `formatParam`; a required-but-schema-nullable field's `csType`
 * independently ends in `?`) — not on `field.required` alone, for the same reason
 * `params.ts`'s helpers key on emitted-type nullability rather than requiredness.
 */
const buildMultipartFieldLines = (field: MultipartField): string[] => {
  const wireName = formatCsharpStringLiteral(field.wireName);
  const nullable = field.nullable;
  const addOne = field.isFile
    ? (v: string) => `form.Add(new StreamContent(${v}), ${wireName}, ${wireName});`
    : (v: string) => `form.Add(new StringContent(${v}.ToString() ?? string.Empty), ${wireName});`;

  if (field.isArray) {
    // The item type resolved for `List<T>` (via `schemaToCsharpType`, not
    // `resolveNullableType`) is never nullable-annotated, so `?.` here would be a
    // compile error whenever T is a non-nullable value type (e.g. `List<int>`) — use
    // a plain `.ToString()` instead.
    const loop = `foreach (var item in ${field.varName}) form.Add(${
      field.isFile ? 'new StreamContent(item)' : 'new StringContent(item.ToString() ?? string.Empty)'
    }, ${wireName}${field.isFile ? `, ${wireName}` : ''});`;
    return nullable ? [`if (${field.varName} is not null) ${loop}`] : [loop];
  }

  const line = addOne(field.varName);
  return nullable ? [`if (${field.varName} is not null) ${line}`] : [line];
};
