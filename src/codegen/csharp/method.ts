import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName, getNonNullTypes, isArraySchema, isNestedObjectSchema, resolveIfRef, schemaRef} from '../../parser/resolver.js';
import {
  findSuccessResponse,
  isErrorCode,
  isOpaqueObjectParameter,
  operationNameSource,
  type RawOperation,
  type RawParameter,
  type SuccessResponse,
} from '../operations.js';
import {formatCsharpStringLiteral, formatXmlDocElements, sanitizeIdentifier, toParamName, type XmlDocElement} from './identifiers.js';
import {firstFreeName, operationBaseName, operationScope, type InlineScope} from '../naming.js';
import {JSON_CONTENT, STREAM, STREAM_CONTENT, STRING_CONTENT, TASK} from './bcl.js';
import {acceptedContentTypes, declaredRequestContentType, isJsonContentType, resolveContentType} from '../content-types.js';
import {
  buildContentHeaderLines,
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
  resolveParamWire,
  resolveRequiredNullableType,
  schemaToCsharpType,
  type CsharpGenerationContext,
  type ParamWire,
  type SchemaOrRef,
} from './type-map.js';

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

/** A parameter's name as declared (`@`-escaped when it is a keyword), and as its XML doc names it. */
interface ParamName {
  declared: string;
  name: string;
}

/**
 * Allocate a unique C# parameter name per spec name: the usual camelCase name when free, and
 * `{name}Param` (then `{name}Param2`, ...) when it would collide with a generated identifier
 * or an earlier parameter (e.g. query `id` and path `id`, or two headers that camelCase alike).
 */
const createParamNamer = (): ((wireName: string) => ParamName) => {
  const taken = new Set(RESERVED_METHOD_NAMES);
  return (wireName) => {
    const {name, declared} = toParamName(wireName);
    const suffix = taken.has(declared) ? firstFreeName(`${declared}Param`, taken).slice(declared.length) : '';
    taken.add(`${declared}${suffix}`);
    return {declared: `${declared}${suffix}`, name: `${name}${suffix}`};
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
export const resolveCsharpMethodName = (raw: Pick<RawOperation, 'method' | 'path'>, baseName: string | undefined): string =>
  `${sanitizeIdentifier(operationNameSource(raw, baseName))}Async`;

/**
 * Resolve the success-response shape for an operation from the shared `findSuccessResponse` (explicit 2xx codes
 * ascending, then `2XX`, then a `default` declared alone), as the TS generator does. No usable success content
 * resolves to `bodyless` — a plain `Task` return, never `Task<void>`.
 */
const resolveResponseShape = (
  success: SuccessResponse | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
  scope: InlineScope,
): ResponseShape => {
  const resolved = resolveContentType(success?.content, methodName, 'response');
  if (!success || !resolved) return {kind: 'bodyless'};

  if (resolved.family === 'json') {
    const schema = resolved.mediaType.schema;
    if (!schema) return {kind: 'json', type: 'object?', nullable: true};
    // An empty body is a contract violation only when the schema is not nullable and no success code is declared
    // without content (`200: Pet` beside `204`). A body that may be empty is "not required", so the one
    // required/nullable rule makes the type nullable and the decision travels with it.
    const {type, nullable} = resolveRequiredNullableType(schema, ctx, !success.mayBeEmpty, scope, 'Response');
    return {kind: 'json', type, nullable};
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
  /** The parameter's name in its XML doc, without an `@` escape. */
  docName: string;
  /** The emitted C# type, `?`-suffixed exactly when `nullable`. */
  csType: string;
  isFile: boolean;
  isArray: boolean;
  required: boolean;
  /** How the value (the element, for an array field) renders to its wire string; null for a file part. */
  wire: ParamWire | null;
  /** Whether the *emitted* C# type is nullable — decided where `csType` is built. */
  nullable: boolean;
  /** The field's schema description, which documents its parameter. */
  description?: string;
}

/** Flatten a multipart/form-data schema's properties into individual fields; nested objects are rejected. */
const resolveMultipartFields = (
  schema: SchemaOrRef | undefined,
  ctx: CsharpGenerationContext,
  methodName: string,
  scope: InlineScope,
  claimName: (wireName: string) => ParamName,
): MultipartField[] => {
  if (!schema) return [];
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, schema);
  if (!resolved.properties) return [];

  const required = new Set(resolved.required ?? []);
  const fields: MultipartField[] = [];

  for (const [propName, propSchemaRaw] of Object.entries(resolved.properties)) {
    const propSchema = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchemaRaw);
    const isRequired = required.has(propName);
    const {declared: varName, name: docName} = claimName(propName);
    const description = propSchema.description;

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
        docName,
        description,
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
        docName,
        description,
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
      docName,
      description,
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

/** How a `string` value goes on the wire: as it is. */
const STRING_WIRE: ParamWire = {value: {kind: 'scalar', format: 'string'}, itemNullable: false};

/** A parameter `isOpaqueObjectParameter` types as `string`, with the required/nullable cross-product applied. */
const opaqueObjectType = (param: RawParameter, ctx: CsharpGenerationContext): EmittedType => {
  const nullable = !param.required || (param.schema !== undefined && resolveCsharpNullability(param.schema, ctx).nullable);
  return {type: nullable ? 'string?' : 'string', nullable};
};

/** One parameter's resolved emission data, computed once per parameter. */
interface ParamEmission extends EmittedType {
  varName: string;
  /** The parameter's name in its XML doc, without an `@` escape. */
  docName: string;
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
 * One generated client method, before it is rendered: as a method of its client class, and with `clientInterfaces`
 * as a member of the client's interface, which shares its documentation and signature.
 */
export interface CsharpMethod {
  /** The XML doc comment, indented for a member, or empty. */
  doc: string;
  deprecated: boolean;
  /** `Task`, or `Task<T>`. */
  returnType: string;
  name: string;
  /** Each parameter as declared, a default value included. */
  parameters: string[];
  /** The statements of the body, unindented. */
  body: string[];
}

/** A method as a member of its client class. */
export const renderCsharpMethod = (method: CsharpMethod): string =>
  [
    method.doc + obsoleteAttribute(method) + `    public async ${method.returnType} ${method.name}(${method.parameters.join(', ')})`,
    '    {',
    method.body.map((line) => `        ${line}`).join('\n'),
    '    }',
  ].join('\n');

/** A method as a member of its client's interface. */
export const renderInterfaceMember = (method: CsharpMethod): string =>
  method.doc + obsoleteAttribute(method) + `    ${method.returnType} ${method.name}(${method.parameters.join(', ')});`;

const obsoleteAttribute = (method: CsharpMethod): string => (method.deprecated ? '    [global::System.Obsolete]\n' : '');

/**
 * Build one C# client method from a raw operation. The parameter list is flattened
 * (no grouped options objects, unlike the TS generator).
 *
 * @param raw - The operation as declared. Diagnostics name it by its full base name (the `operationName` hook's,
 *   else the operationId, which is unique document-wide), and its inline types take the names the name table settled
 *   from that base name, without `Async` (`PostContactPersonsBody`).
 * @param methodName - The emitted method name, by default the full one. `clients.ts` derives it after stripping the
 *   client's `{Tag}_` prefix, so two clients can share one (`Orders_Create` and `Invoices_Create` are both `CreateAsync`).
 */
export const buildCsharpMethod = (raw: RawOperation, ctx: CsharpGenerationContext, methodName?: string): CsharpMethod => {
  // Diagnostics name the operation by its full method name; its inline types are named by the name table.
  const operationName = resolveCsharpMethodName(raw, operationBaseName(ctx.names, raw));
  const operationTypes = operationScope(ctx.names, raw);
  const paramScope = (location: string): InlineScope => operationScope(ctx.names, raw, {kind: 'parameters', in: location});

  const pathParams = raw.parameters.filter((p) => p.in === 'path');
  const queryParams = raw.parameters.filter((p) => p.in === 'query');
  const headerParams = raw.parameters.filter((p) => p.in === 'header');
  const cookieParams = raw.parameters.filter((p) => p.in === 'cookie');

  const contentHeaderParams = headerParams.filter(isContentHeader);
  if (contentHeaderParams.length > 0 && !raw.requestBody) {
    throw new Error(
      `Operation '${operationName}' declares the header '${contentHeaderParams[0]!.name}', which .NET sends with the request ` +
        'body, but the operation has no request body to carry it. Declare the request body, or remove the header.',
    );
  }
  const requiredHeaderParams = headerParams.filter((p) => p.required);
  const optionalHeaderParams = headerParams.filter((p) => !p.required);
  const requiredCookieParams = cookieParams.filter((p) => p.required);
  const optionalCookieParams = cookieParams.filter((p) => !p.required);
  const requiredQueryParams = queryParams.filter((p) => p.required);
  const optionalQueryParams = queryParams.filter((p) => !p.required);

  // Names are claimed in parameter-list order (see below), so an earlier parameter keeps its
  // natural name when a later one collides with it.
  const claimName = createParamNamer();

  const claimed = (p: RawParameter): Pick<ParamEmission, 'varName' | 'docName'> => {
    const {declared, name} = claimName(p.name);
    return {varName: declared, docName: name};
  };

  // Each parameter is resolved exactly once, by identity: re-resolving a schema containing an
  // inline enum re-synthesizes it, which would emit a duplicate enum/converter (CS0101).
  const emissions = new Map<RawParameter, ParamEmission>();
  const emissionOf = (p: RawParameter): ParamEmission => {
    const cached = emissions.get(p);
    if (cached) return cached;

    const resolved: ParamEmission = isOpaqueObjectParameter(p, ctx.doc, operationName)
      ? {...opaqueObjectType(p, ctx), ...claimed(p), wire: STRING_WIRE}
      : {
          ...(p.schema
            ? resolveRequiredNullableType(p.schema, ctx, p.required === true, paramScope(p.in), p.name)
            : {type: 'object?', nullable: true}),
          ...claimed(p),
          wire: resolveParamWire(p.schema, ctx, paramScope(p.in), p.name),
        };
    emissions.set(p, resolved);
    return resolved;
  };

  // --- Response & error shape -------------------------------------------------------
  const successResponse = findSuccessResponse(ctx.doc, raw.responses);
  const responseShape = resolveResponseShape(successResponse, ctx, operationName, operationTypes);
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
  const args: MethodArgument[] = [];
  const addParam = (p: RawParameter, required: boolean) =>
    args.push({declaration: formatParam(emissionOf(p), emissionOf(p).varName, required), name: emissionOf(p).docName, doc: parameterDoc(p)});
  for (const p of pathParams) addParam(p, true);
  for (const p of requiredHeaderParams) addParam(p, true);
  for (const p of requiredCookieParams) addParam(p, true);
  for (const p of requiredQueryParams) addParam(p, true);

  const bodyDoc: ArgumentDoc = {text: requestBody?.description, fallback: 'The request body.'};
  if (contentResolution?.family === 'json') {
    const schema = contentResolution.mediaType.schema;
    jsonBody = schema
      ? resolveRequiredNullableType(schema, ctx, bodyRequired, operationTypes, 'Body')
      : {type: 'object?', nullable: true};
    args.push({declaration: formatParam(jsonBody, 'body', bodyRequired), name: 'body', doc: bodyDoc});
  } else if (contentResolution?.family === 'binary') {
    binaryBody = true;
    const stream = {type: bodyRequired ? STREAM : `${STREAM}?`, nullable: !bodyRequired};
    args.push({declaration: formatParam(stream, 'body', bodyRequired), name: 'body', doc: bodyDoc});
  } else if (contentResolution?.family === 'multipart') {
    const fieldScope = operationScope(ctx.names, raw, {kind: 'multipart'});
    multipartFields = resolveMultipartFields(contentResolution.mediaType.schema, ctx, operationName, fieldScope, claimName);
    for (const f of multipartFields) {
      const declaration = formatParam({type: f.csType, nullable: f.nullable}, f.varName, f.required);
      args.push({declaration, name: f.docName, doc: {text: f.description, fallback: `The form field '${f.wireName}'.`}});
    }
  }

  for (const p of optionalQueryParams) addParam(p, false);
  for (const p of optionalHeaderParams) addParam(p, false);
  for (const p of optionalCookieParams) addParam(p, false);
  args.push({
    declaration: 'global::System.Threading.CancellationToken cancellationToken = default',
    name: 'cancellationToken',
    doc: {fallback: 'A token that cancels the request.'},
  });

  // --- Method body ---------------------------------------------------------------------
  const lines: string[] = [];

  for (const p of pathParams) lines.push(...pathGuardLines(p, emissionOf(p)));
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

  const accept = acceptedContentTypes(successResponse?.content);
  if (accept) lines.push(`request.Headers.TryAddWithoutValidation("Accept", ${formatCsharpStringLiteral(accept)});`);

  const buildHeader = (e: ParamEmission, p: RawParameter) => buildHeaderAppendLines(p, e.varName, e.nullable, e.wire);
  const requestHeaders = (params: RawParameter[]) => params.filter((p) => !isContentHeader(p));
  lines.push(...paramLines(buildHeader, requestHeaders(requiredHeaderParams)), ...paramLines(buildHeader, requestHeaders(optionalHeaderParams)));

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

  // After the body: a content header lives on `request.Content`, which exists only once the body is set.
  const buildContentHeader = (e: ParamEmission, p: RawParameter) => buildContentHeaderLines(p, e.varName, e.nullable, e.wire);
  lines.push(...paramLines(buildContentHeader, contentHeaderParams));

  const completionOption =
    responseShape.kind === 'binary'
      ? 'global::System.Net.Http.HttpCompletionOption.ResponseHeadersRead'
      : 'global::System.Net.Http.HttpCompletionOption.ResponseContentRead';
  const responseDecl = responseShape.kind === 'binary' ? 'var response' : 'using var response';
  lines.push(`${responseDecl} = await SendAsync(request, ${completionOption}, cancellationToken).ConfigureAwait(false);`);

  const describeStatus = statusDescriptionsExpr(raw.responses, ctx.doc);
  const ensureCall = errorType
    ? `await EnsureSuccessAsync<${errorType}>(response, ${describeStatus}, cancellationToken).ConfigureAwait(false);`
    : `await EnsureSuccessAsync(response, ${describeStatus}, cancellationToken).ConfigureAwait(false);`;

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

  return {
    doc: formatXmlDocElements(methodDocElements(raw, args, successResponse?.description), '    '),
    deprecated: raw.deprecated === true,
    returnType,
    name: methodName ?? operationName,
    parameters: args.map((arg) => arg.declaration),
    body: lines,
  };
};

/** One argument of a method: its declaration, its name (as its XML doc names it), and the text that documents it. */
interface MethodArgument {
  declaration: string;
  name: string;
  doc: ArgumentDoc;
}

/** The spec's description of an argument, and what documents it when the spec has none. */
interface ArgumentDoc {
  text?: string;
  fallback: string;
}

const parameterDoc = (p: RawParameter): ArgumentDoc => ({text: p.description, fallback: `The ${p.in} parameter '${p.name}'.`});

/**
 * A method's documentation: the summary, the description as remarks when a summary exists (else as the summary), a
 * `param` per argument and the success response's description as `returns`. Parameters are documented only when the
 * spec describes one, and then all of them, since a project that builds documentation warns about a parameter left
 * out (CS1573) once another is documented.
 */
const methodDocElements = (raw: RawOperation, args: MethodArgument[], returns: string | undefined): XmlDocElement[] => {
  const summary = raw.summary || raw.description;
  const remarks = raw.summary && raw.description && raw.description !== raw.summary ? raw.description : undefined;
  const documented = args.some((arg) => arg.doc.text);
  return [
    ...(summary ? [{tag: 'summary' as const, text: summary}] : []),
    ...(remarks ? [{tag: 'remarks' as const, text: remarks}] : []),
    ...(documented ? args.map((arg) => ({tag: 'param' as const, name: arg.name, text: arg.doc.text || arg.doc.fallback})) : []),
    ...(returns ? [{tag: 'returns' as const, text: returns}] : []),
  ];
};

/** A header parameter .NET sends with the body (`Content-Disposition`, `Content-Range`), any case. */
const isContentHeader = (param: RawParameter): boolean => param.in === 'header' && param.name.toLowerCase().startsWith('content-');

/**
 * The guard a path value passes before it is rendered, since it has no segment to render otherwise: a string must be
 * neither null nor empty (`/files/` would reach another endpoint), and any other nullable value must not be null.
 * Both throws also flip the compiler's null-state, so the value expression needs no `!`.
 */
const pathGuardLines = (param: RawParameter, e: ParamEmission): string[] => {
  const isString = !isArraySchema(param.resolvedSchema) && e.wire.value.kind === 'scalar' && e.wire.value.format === 'string';
  if (isString) return [`global::System.ArgumentException.ThrowIfNullOrEmpty(${e.varName});`];
  return e.nullable ? [`global::System.ArgumentNullException.ThrowIfNull(${e.varName});`] : [];
};

/**
 * A static lambda from a failed response's status code to its declared response description, which `ApiException`
 * makes its message when the response body is empty: an explicit code first, then its `4XX`/`5XX` range, then
 * `default`. `null` when no error response has a description.
 */
const statusDescriptionsExpr = (responses: OpenAPIV3.ResponsesObject | undefined, doc: OpenAPIV3.Document): string => {
  const described = Object.entries(responses ?? {})
    .filter(([code]) => isErrorCode(code))
    .map(([code, response]) => ({code: code.toUpperCase(), description: resolveIfRef<OpenAPIV3.ResponseObject>(doc, response).description}))
    .filter((entry): entry is {code: string; description: string} => typeof entry.description === 'string' && entry.description !== '');
  if (described.length === 0) return 'null';

  const literal = (description: string) => formatCsharpStringLiteral(description);
  const explicit = described.filter(({code}) => /^\d{3}$/.test(code));
  const ranges = described.filter(({code}) => /^\dXX$/.test(code));
  const fallback = described.find(({code}) => code === 'DEFAULT');
  const arms = [
    ...explicit.map(({code, description}) => `${code} => ${literal(description)}`),
    ...ranges.map(({code, description}) => `>= ${code[0]}00 and <= ${code[0]}99 => ${literal(description)}`),
    `_ => ${fallback ? literal(fallback.description) : 'null'}`,
  ];
  return `static x => x switch { ${arms.join(', ')} }`;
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
