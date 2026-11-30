import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName, getNonNullTypes, isNestedObjectSchema, resolveIfRef, schemaRef} from '../../parser/resolver.js';
import {findSuccessContent, isErrorCode, lastPathSegment, templateFallbackName, type RawOperation, type RawParameter} from '../operations.js';
import {formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier, toParamName} from './identifiers.js';
import {operationBaseName, operationScope, type InlineScope} from '../naming.js';
import {declaredRequestContentType, isJsonContentType, resolveContentType} from '../content-types.js';
import {
  buildCookiePartLines,
  buildHeaderAppendLines,
  buildQueryAppendLines,
  pathSegmentExpr,
  wireExprNonNull,
  wireExprNullable,
} from './params.js';
import {
  csharpList,
  resolveCsharpNullability,
  resolveNullableType,
  resolveParamWire,
  resolveRequiredNullableType,
  schemaToCsharpType,
  type CsharpGenerationContext,
  type ParamWire,
  type SchemaOrRef,
} from './type-map.js';

// The BCL types a method names more than once, `global::`-qualified like every BCL reference (see `csharpList`).
const TASK = 'global::System.Threading.Tasks.Task';
const STREAM = 'global::System.IO.Stream';
const JSON_CONTENT = 'global::System.Net.Http.Json.JsonContent';
const STREAM_CONTENT = 'global::System.Net.Http.StreamContent';
const STRING_CONTENT = 'global::System.Net.Http.StringContent';

/** A C# type string together with whether it is nullable — the decision travels with the string. */
interface EmittedType {
  type: string;
  nullable: boolean;
}

/**
 * Every identifier a generated method body declares itself (locals, lambda/loop variables)
 * plus the two parameters it always owns (`body`, `cancellationToken`). A spec parameter
 * whose name matches one is renamed by `createParamNamer`, since a clash is a compile error
 * (CS0136/CS0100). Add to this set whenever the emitted body below declares a new name —
 * `tests/codegen/csharp/clients.test.ts` fails if a declared local is missing from it.
 */
export const RESERVED_METHOD_NAMES: ReadonlySet<string> = new Set([
  'path',
  'query',
  'request',
  'response',
  'form',
  'cookieParts',
  'body',
  'cancellationToken',
  'item',
  'x',
]);

/**
 * Allocate a unique C# parameter name per spec name: the usual camelCase name when free, and
 * `{name}Param` (then `{name}Param2`, ...) when it would collide with a generated identifier
 * or an earlier parameter (e.g. query `id` and path `id`, or two headers that camelCase alike).
 */
const createParamNamer = (): ((wireName: string) => string) => {
  const taken = new Set(RESERVED_METHOD_NAMES);
  return (wireName) => {
    const base = toParamName(wireName);
    let candidate = base;
    for (let n = 1; taken.has(candidate); n++) candidate = n === 1 ? `${base}Param` : `${base}Param${n}`;
    taken.add(candidate);
    return candidate;
  };
};


/** The C# shape of an operation's success response. */
type ResponseShape =
  | {kind: 'bodyless'}
  | {kind: 'json'; type: string; nullable: boolean}
  | {kind: 'text'}
  | {kind: 'binary'};

/**
 * Resolve the PascalCase, `Async`-suffixed method name for an operation from its base name (see
 * `operationBaseName`), always PascalCased (real and fallback names alike) since method names must be
 * conventionally-cased C# identifiers regardless of the spec's own casing. Called with the full base name for the
 * names of its inline types, and with the one stripped of the client's `{Tag}_` prefix for the emitted method name.
 */
export const resolveCsharpMethodName = (raw: Pick<RawOperation, 'method' | 'path'>, baseName: string | undefined): string => {
  const rawName = baseName ?? lastPathSegment(raw.path) ?? templateFallbackName(raw.method, raw.path);
  return `${sanitizeIdentifier(rawName)}Async`;
};

/**
 * Resolve the success-response shape for an operation from the shared `findSuccessContent` (explicit 2xx codes
 * ascending, then `2XX`, then a `default` declared alone), as the TS generator does. No usable success content
 * resolves to `bodyless` — a plain `Task` return, never `Task<void>`.
 */
const resolveResponseShape = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
  scope: InlineScope,
): ResponseShape => {
  const resolved = resolveContentType(findSuccessContent(ctx.doc, responses), methodName, 'response');
  if (!resolved) return {kind: 'bodyless'};

  if (resolved.family === 'json') {
    const schema = resolved.mediaType.schema;
    // A response body is always "optional" in the required/nullable sense — the server
    // may legitimately send nothing — so `nullable` here reflects the *schema's* own
    // nullability, which is what decides whether a null body is a contract violation.
    if (!schema) return {kind: 'json', type: 'object?', nullable: true};
    const {nullable} = resolveCsharpNullability(schema, ctx);
    return {kind: 'json', type: resolveNullableType(schema, ctx, scope, 'Response'), nullable};
  }
  if (resolved.family === 'text') return {kind: 'text'};
  return {kind: 'binary'};
};

/**
 * Resolve the C# type of an operation's declared error responses (4xx/5xx/`default`) when
 * they all reference exactly one schema by `$ref` — the case that gets a typed
 * `ApiException<TError>`. An inline schema, non-JSON content type, or differing `$ref`
 * breaks uniformity and falls back to a plain `ApiException` (null here). The type comes
 * from the shared resolver, not the schema's name, so a `$ref` to an alias or `{}` schema
 * substitutes the type it resolves to.
 */
const resolveErrorType = (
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
    const jsonEntry = Object.entries(response.content ?? {}).find(([ct]) => isJsonContentType(ct));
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

  if (!(sawAny && uniform && refNames.size === 1)) return null;
  return schemaToCsharpType({$ref: schemaRef([...refNames][0]!)}, ctx);
};

/** One flattened parameter derived from a multipart/form-data schema's properties. */
interface MultipartField {
  wireName: string;
  varName: string;
  /** The emitted C# type, `?`-suffixed exactly when `nullable`. */
  csType: string;
  isFile: boolean;
  isArray: boolean;
  required: boolean;
  /** How the value (the element, for an array field) renders to its wire string; null for a file part. */
  wire: ParamWire | null;
  /** Whether the *emitted* C# type is nullable — decided where `csType` is built. */
  nullable: boolean;
}

/** Flatten a multipart/form-data schema's properties into individual fields; nested objects are rejected. */
const resolveMultipartFields = (
  schema: SchemaOrRef | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
  scope: InlineScope,
  claimName: (wireName: string) => string,
): MultipartField[] => {
  if (!schema) return [];
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, schema);
  if (!resolved.properties) return [];

  const required = new Set(resolved.required ?? []);
  const fields: MultipartField[] = [];

  for (const [propName, propSchemaRaw] of Object.entries(resolved.properties)) {
    const propSchema = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchemaRaw);
    const isRequired = required.has(propName);
    const varName = claimName(propName);

    if (getNonNullTypes(propSchema).includes('array') && 'items' in propSchema && propSchema.items) {
      const itemSchema = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchema.items);
      if (isNestedObjectSchema(itemSchema)) {
        throw new Error(
          `Operation '${methodName}': multipart field '${propName}' is an array of nested objects. ` +
            `FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
        );
      }
      const isFile = itemSchema.format === 'binary';
      const itemType = isFile ? STREAM : schemaToCsharpType(propSchema.items, ctx, scope, propName);
      fields.push({
        wireName: propName,
        varName,
        csType: isRequired ? csharpList(itemType) : `${csharpList(itemType)}?`,
        isFile,
        isArray: true,
        required: isRequired,
        nullable: !isRequired,
        // `itemType` above is the non-null element type, so elements are never nullable.
        wire: isFile
          ? null
          : {value: resolveParamWire(propSchema.items, ctx, scope, propName).value, itemNullable: false},
      });
      continue;
    }

    if (isNestedObjectSchema(propSchema)) {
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
        csType: isRequired ? STREAM : `${STREAM}?`,
        isFile: true,
        isArray: false,
        required: isRequired,
        nullable: !isRequired,
        wire: null,
      });
      continue;
    }
    const {type, nullable} = resolveRequiredNullableType(propSchemaRaw, ctx, isRequired, scope, propName);
    fields.push({
      wireName: propName,
      varName,
      csType: type,
      isFile: false,
      isArray: false,
      required: isRequired,
      nullable,
      wire: resolveParamWire(propSchemaRaw, ctx, scope, propName),
    });
  }

  // Required fields first so the flattened parameter list stays valid C# regardless of
  // spec declaration order.
  return [...fields.filter((f) => f.required), ...fields.filter((f) => !f.required)];
};

/**
 * `Type name` (required) or `Type? name = null` (optional). An optional parameter's emitted
 * type is nullable by construction (the required/nullable cross-product collapses it), so
 * `= null` is always legal; a non-nullable optional would be a bug in the caller.
 */
const formatParam = (emitted: EmittedType, varName: string, required: boolean): string => {
  if (required) return `${emitted.type} ${varName}`;
  if (!emitted.nullable) {
    throw new Error(`Internal error: optional parameter '${varName}' has the non-nullable type '${emitted.type}'.`);
  }
  return `${emitted.type} ${varName} = null`;
};

/** One parameter's resolved emission data, computed once per parameter. */
interface ParamEmission extends EmittedType {
  varName: string;
  wire: ParamWire;
}

/**
 * The C# expression for a path template: literal pieces as escaped string literals, each
 * `{name}` (every occurrence) as the invariantly formatted, percent-encoded value. A value is
 * escaped whole (an array item by item), so `a/b?c` can't change the URL's structure.
 */
const buildPathExpression = (
  operation: RawOperation,
  pathParams: RawParameter[],
  emissionOf: (p: RawParameter) => ParamEmission,
): string => {
  const pieces = operation.path.split(/(\{[^}]*\})/).filter((piece) => piece !== '');
  const exprs = pieces.map((piece) => {
    if (!(piece.startsWith('{') && piece.endsWith('}'))) return formatCsharpStringLiteral(piece);

    const name = piece.slice(1, -1);
    const param = pathParams.find((p) => p.name === name);
    if (!param) {
      throw new Error(
        `Operation '${operation.method.toUpperCase()} ${operation.path}': the path template uses '{${name}}' but no ` +
          `path parameter named '${name}' is declared.`,
      );
    }
    const e = emissionOf(param);
    return pathSegmentExpr(param, e.varName, e.nullable, e.wire);
  });
  return exprs.length > 0 ? exprs.join(' + ') : '""';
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
 * Generate one C# client method from a raw operation. The parameter list is flattened
 * (no grouped options objects, unlike the TS generator).
 *
 * @param raw - The operation as declared. Diagnostics name it by its full base name (the `operationName` hook's,
 *   else the operationId, which is unique document-wide), and its inline types take the names the name table settled
 *   from that base name, without `Async` (`PostContactPersonsBody`).
 * @param methodName - The emitted method name. `clients.ts` derives it after stripping the client's `{Tag}_`
 *   prefix, so two clients can share one (`Orders_Create` and `Invoices_Create` are both `CreateAsync`).
 */
export const generateCsharpMethod = (
  raw: RawOperation,
  ctx: CsharpGenerationContext,
  methodName: string = resolveCsharpMethodName(raw, operationBaseName(ctx.names, raw)),
): string => {
  // Diagnostics name the operation by its full method name; its inline types are named by the name table.
  const operationName = resolveCsharpMethodName(raw, operationBaseName(ctx.names, raw));
  const operationTypes = operationScope(ctx.names, raw);
  const paramScope = (location: string): InlineScope => operationScope(ctx.names, raw, 'parameters', location);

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

  // Names are claimed in parameter-list order (see below), so an earlier parameter keeps its
  // natural name when a later one collides with it.
  const claimName = createParamNamer();

  // Each parameter is resolved exactly once, by identity: re-resolving a schema containing an
  // inline enum re-synthesizes it, which would emit a duplicate enum/converter (CS0101).
  const emissions = new Map<RawParameter, ParamEmission>();
  const emissionOf = (p: RawParameter): ParamEmission => {
    const cached = emissions.get(p);
    if (cached) return cached;

    const emitted: EmittedType = p.schema
      ? resolveRequiredNullableType(p.schema, ctx, p.required === true, paramScope(p.in), p.name)
      : {type: 'object?', nullable: true};
    const resolved: ParamEmission = {
      ...emitted,
      varName: claimName(p.name),
      wire: resolveParamWire(p.schema, ctx, paramScope(p.in), p.name),
    };
    emissions.set(p, resolved);
    return resolved;
  };

  // --- Response & error shape -------------------------------------------------------
  const responseShape = resolveResponseShape(raw.responses, ctx, operationName, operationTypes);
  const errorType = resolveErrorType(raw.responses, ctx);
  const returnType = responseShape.kind === 'bodyless' ? TASK : `${TASK}<${responseTypeString(responseShape)}>`;

  // --- Request body ------------------------------------------------------------------
  const requestBody = raw.requestBody;
  const contentResolution = requestBody ? resolveContentType(requestBody.content, operationName, 'request') : null;
  const bodyRequired = requestBody?.required === true;
  let multipartFields: MultipartField[] = [];
  let jsonBody: EmittedType | null = null;
  let binaryBody = false;

  // --- Parameter list, in the fixed order ---------------------------------------------
  // Resolution and name claiming happen here, in list order, so the body (whose name `body`
  // is always reserved) and multipart fields take their names in the position they appear.
  const argList: string[] = [];
  for (const p of pathParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, true));
  for (const p of requiredHeaderParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, true));
  for (const p of requiredCookieParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, true));
  for (const p of requiredQueryParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, true));

  if (contentResolution?.family === 'json') {
    const schema = contentResolution.mediaType.schema;
    jsonBody = schema
      ? resolveRequiredNullableType(schema, ctx, bodyRequired, operationTypes, 'Body')
      : {type: 'object?', nullable: true};
    argList.push(formatParam(jsonBody, 'body', bodyRequired));
  } else if (contentResolution?.family === 'binary') {
    binaryBody = true;
    argList.push(formatParam({type: bodyRequired ? STREAM : `${STREAM}?`, nullable: !bodyRequired}, 'body', bodyRequired));
  } else if (contentResolution?.family === 'multipart') {
    const fieldScope = operationScope(ctx.names, raw, 'multipart');
    multipartFields = resolveMultipartFields(contentResolution.mediaType.schema, ctx, operationName, fieldScope, claimName);
    for (const f of multipartFields) argList.push(formatParam({type: f.csType, nullable: f.nullable}, f.varName, f.required));
  }

  for (const p of optionalQueryParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, false));
  for (const p of optionalHeaderParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, false));
  for (const p of optionalCookieParams) argList.push(formatParam(emissionOf(p), emissionOf(p).varName, false));
  argList.push('global::System.Threading.CancellationToken cancellationToken = default');

  // --- Method body ---------------------------------------------------------------------
  const lines: string[] = [];

  // A nullable path value has no segment to render; fail loudly rather than send `/files/`.
  // ThrowIfNull also flips the compiler's null-state, so the value expression needs no `!`.
  for (const p of pathParams) {
    const e = emissionOf(p);
    if (e.nullable) lines.push(`global::System.ArgumentNullException.ThrowIfNull(${e.varName});`);
  }
  lines.push(`var path = ${buildPathExpression(raw, pathParams, emissionOf)};`);

  const paramLines = (
    build: (e: ParamEmission, p: RawParameter) => string[],
    params: RawParameter[],
  ): string[] => params.flatMap((p) => build(emissionOf(p), p));

  if (queryParams.length > 0) {
    lines.push(`var query = new ${csharpList('string')}();`);
    const buildQuery = (e: ParamEmission, p: RawParameter) => buildQueryAppendLines(p, e.varName, operationName, e.nullable, e.wire);
    lines.push(...paramLines(buildQuery, requiredQueryParams), ...paramLines(buildQuery, optionalQueryParams));
    lines.push('path = BuildPath(path, query);');
  }

  lines.push(
    `using var request = new global::System.Net.Http.HttpRequestMessage(global::System.Net.Http.HttpMethod.${HTTP_METHOD_PROPERTY[raw.method]}, BuildUri(path));`,
  );

  const buildHeader = (e: ParamEmission, p: RawParameter) => buildHeaderAppendLines(p, e.varName, e.nullable, e.wire);
  lines.push(...paramLines(buildHeader, requiredHeaderParams), ...paramLines(buildHeader, optionalHeaderParams));

  if (cookieParams.length > 0) {
    lines.push(`var cookieParts = new ${csharpList('string')}();`);
    const buildCookie = (e: ParamEmission, p: RawParameter) => buildCookiePartLines(p, e.varName, e.nullable, e.wire);
    lines.push(...paramLines(buildCookie, requiredCookieParams), ...paramLines(buildCookie, optionalCookieParams));
    lines.push('if (cookieParts.Count > 0) request.Headers.TryAddWithoutValidation("Cookie", string.Join("; ", cookieParts));');
  }

  // `JsonContent` defaults to `application/json` and `StreamContent` sends no type, so a declared type that says more is set.
  const declaredType = declaredRequestContentType(contentResolution);
  const mediaTypeExpr = declaredType && `global::System.Net.Http.Headers.MediaTypeHeaderValue.Parse(${formatCsharpStringLiteral(declaredType)})`;
  if (jsonBody !== null) {
    const create = mediaTypeExpr
      ? `${JSON_CONTENT}.Create(body, ${mediaTypeExpr}, JsonOptions)`
      : `${JSON_CONTENT}.Create(body, options: JsonOptions)`;
    lines.push(jsonBody.nullable ? `if (body is not null) request.Content = ${create};` : `request.Content = ${create};`);
  } else if (binaryBody) {
    const content = mediaTypeExpr ? `new ${STREAM_CONTENT}(body) { Headers = { ContentType = ${mediaTypeExpr} } }` : `new ${STREAM_CONTENT}(body)`;
    lines.push(!bodyRequired ? `if (body is not null) request.Content = ${content};` : `request.Content = ${content};`);
  } else if (multipartFields.length > 0) {
    lines.push('using var form = new global::System.Net.Http.MultipartFormDataContent();');
    for (const f of multipartFields) lines.push(...buildMultipartFieldLines(f));
    lines.push('request.Content = form;');
  }

  const completionOption =
    responseShape.kind === 'binary'
      ? 'global::System.Net.Http.HttpCompletionOption.ResponseHeadersRead'
      : 'global::System.Net.Http.HttpCompletionOption.ResponseContentRead';
  const responseDecl = responseShape.kind === 'binary' ? 'var response' : 'using var response';
  lines.push(`${responseDecl} = await SendAsync(request, ${completionOption}, cancellationToken).ConfigureAwait(false);`);

  const ensureCall = errorType
    ? `await EnsureSuccessAsync<${errorType}>(response, cancellationToken).ConfigureAwait(false);`
    : 'await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);';

  if (responseShape.kind === 'binary') {
    // `response` is deliberately not `using` — FileResponse takes ownership. But ownership
    // only transfers on success, and EnsureSuccessAsync throws for any non-2xx, so without
    // this the response (read with ResponseHeadersRead, holding a pooled connection) leaks.
    lines.push('try', '{', `    ${ensureCall}`, '}', 'catch', '{', '    response.Dispose();', '    throw;', '}');
  } else {
    lines.push(ensureCall);
  }

  if (responseShape.kind === 'json') {
    // A nullable response schema permits an empty/null body; a non-nullable one treats it
    // as a contract violation and throws inside ReadJsonAsync rather than returning null.
    // The nullable form (`int?`) is the type argument, not its stripped base: with an
    // unconstrained `T`, `T?` is only a nullable annotation for a value type, so reading `int`
    // would hand back 0 for an empty body instead of null.
    const reader = responseShape.nullable ? 'ReadJsonOrDefaultAsync' : 'ReadJsonAsync';
    lines.push(`return await ${reader}<${responseShape.type}>(response, cancellationToken).ConfigureAwait(false);`);
  } else if (responseShape.kind === 'text') {
    lines.push('return await ReadTextAsync(response, cancellationToken).ConfigureAwait(false);');
  } else if (responseShape.kind === 'binary') {
    lines.push('return await ReadFileResponseAsync(response, cancellationToken).ConfigureAwait(false);');
  }

  const bodyStr = lines.map((l) => `        ${l}`).join('\n');

  const mainDescription = raw.summary ?? raw.description;
  const jsDoc = formatXmlDoc(mainDescription, '    ');
  const obsolete = raw.deprecated ? '    [global::System.Obsolete]\n' : '';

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
 * Statement(s) adding one flattened multipart field to the `form` builder. The guard is
 * keyed on the field's emitted-type nullability, not `field.required` alone — same
 * reasoning as `params.ts`'s helpers.
 */
const buildMultipartFieldLines = (field: MultipartField): string[] => {
  const wireName = formatCsharpStringLiteral(field.wireName);
  const guard = field.nullable ? `if (${field.varName} is not null) ` : '';

  if (field.isArray) {
    // The wire value renders per element (`item`), never from the list itself.
    const addItem = field.wire
      ? `new ${STRING_CONTENT}(${field.wire.itemNullable ? `${wireExprNullable('item', field.wire.value)} ?? string.Empty` : wireExprNonNull('item', field.wire.value, false)}), ${wireName}`
      : `new ${STREAM_CONTENT}(item), ${wireName}, ${wireName}`;
    return [`${guard}foreach (var item in ${field.varName}) form.Add(${addItem});`];
  }

  if (field.wire) {
    return [`${guard}form.Add(new ${STRING_CONTENT}(${wireExprNonNull(field.varName, field.wire.value, field.nullable)}), ${wireName});`];
  }
  return [`${guard}form.Add(new ${STREAM_CONTENT}(${field.varName}), ${wireName}, ${wireName});`];
};
