import type {OpenAPIV3} from 'openapi-types';
import {
  getNullableWrapperBranch,
  hasAdditionalProperties,
  hasFixedProperties,
  isArraySchema,
  isObjectShaped,
  resolveIfRef,
} from '../parser/resolver.js';

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/**
 * The success response codes an operation declares, in the order a method looks for its body: explicit 2xx codes
 * ascending, then the `2XX` range. `default` counts only when it is the one response declared, since it then
 * describes every outcome; beside any other code it stays an error response. Shared by both generators and the
 * bodyless warning, since this is a property of OpenAPI, not of a target language.
 */
export const successResponseCodes = (responses: OpenAPIV3.ResponsesObject | undefined): string[] => {
  const codes = Object.keys(responses ?? {});
  const explicit = codes.filter((code) => /^2\d\d$/.test(code)).sort((a, b) => Number(a) - Number(b));
  const range = codes.filter((code) => code.toUpperCase() === '2XX');
  const onlyDefault = codes.length === 1 && codes[0] === 'default' ? ['default'] : [];
  return [...explicit, ...range, ...onlyDefault];
};

/** The content map a declared response carries; undefined when it has none. A `$ref`'d response is resolved. */
const responseContent = (
  doc: OpenAPIV3.Document,
  responses: OpenAPIV3.ResponsesObject | undefined,
  code: string,
): Record<string, OpenAPIV3.MediaTypeObject> | undefined => {
  const rawResponse = responses?.[code];
  if (!rawResponse) return undefined;
  const content = resolveIfRef<OpenAPIV3.ResponseObject>(doc, rawResponse).content;
  return content && Object.keys(content).length > 0 ? content : undefined;
};

/** The success response an operation's method returns. */
export interface SuccessResponse {
  code: string;
  content: Record<string, OpenAPIV3.MediaTypeObject>;
  /** What the response is, which documents the return value in both languages; absent when empty. */
  description?: string;
  /**
   * Another success code is declared without content (`200: Pet` beside `204: No pet`), so the server may answer with
   * no body, and the method's result is nullable in both languages whatever the schema says.
   */
  mayBeEmpty: boolean;
}

/**
 * The success response an operation's method returns: the first of `successResponseCodes` that declares content.
 * Undefined when the method returns nothing. Shared, so the document analysis names the inline response type of the
 * same response a generator types.
 */
export const findSuccessResponse = (
  doc: OpenAPIV3.Document,
  responses: OpenAPIV3.ResponsesObject | undefined,
): SuccessResponse | undefined => {
  const codes = successResponseCodes(responses);
  for (const code of codes) {
    const content = responseContent(doc, responses, code);
    if (!content) continue;
    const description = resolveIfRef<OpenAPIV3.ResponseObject>(doc, responses![code]!).description;
    const mayBeEmpty = codes.some((other) => !responseContent(doc, responses, other));
    return {code, content, description: description === '' ? undefined : description, mayBeEmpty};
  }
  return undefined;
};

/**
 * True for 4xx, 5xx, or `default`, same "shared, language-neutral" reasoning as `successResponseCodes`. A `default`
 * declared alone is both: it types the result and the error body.
 */
export const isErrorCode = (code: string): boolean =>
  code.startsWith('4') || code.startsWith('5') || code === 'default';

/**
 * A parameter as declared, plus its `schema` with a `$ref` looked through. The original `schema` stays because a
 * named type is emitted from the reference (`PetStatus`), while what the parameter is (an array, a date, a
 * `pipeDelimited` list) can only be read from the resolved one.
 */
export interface RawParameter extends OpenAPIV3.ParameterObject {
  resolvedSchema?: OpenAPIV3.SchemaObject;
  /** The value to show as the parameter's example: its first `examples` entry's (a `$ref` resolved), else `example`. */
  exampleValue?: unknown;
}

/**
 * A parameter's example for documentation. A parameter's `examples` is a map of name to Example Object (or a `$ref` to
 * one under `components.examples`), not the array a 3.1 schema declares, so the first entry with a `value` is taken.
 * An entry with only an `externalValue` has nothing to show, so `example` is the fallback, as when `examples` is absent.
 */
const parameterExample = (doc: OpenAPIV3.Document, param: OpenAPIV3.ParameterObject): unknown => {
  const values = Object.values(param.examples ?? {}).map((entry) => resolveIfRef<OpenAPIV3.ExampleObject>(doc, entry).value);
  return values.find((value) => value !== undefined) ?? param.example;
};

/**
 * Raw, language-neutral per-operation data for a language generator to derive its own method signature, naming, and body from.
 * Deliberately does NOT resolve an `operationId` fallback name — the fallback's casing is language-specific (TS camelCases, C# PascalCases + `Async`),
 * so baking a cased name in here would make this module not-neutral. `lastPathSegment`/`templateFallbackName` let each language compose its own.
 */
export interface RawOperation {
  method: HttpMethod;
  path: string;
  /** Exactly as declared in the spec; `undefined` when absent (fallback is the caller's job). */
  operationId?: string;
  tags: string[];
  /** True when the spec declares no tag, so `tags` is the `default` stand-in rather than a tag the spec named. */
  untagged: boolean;
  parameters: RawParameter[];
  requestBody?: OpenAPIV3.RequestBodyObject;
  responses?: OpenAPIV3.ResponsesObject;
  summary?: string;
  description?: string;
  deprecated?: boolean;
}

/** Last non-template path segment (skips `{param}` segments), uncased. Null for "/" or a template-only/empty path; each language applies its own casing. */
export const lastPathSegment = (path: string): string | null => {
  const segments = path.split('/').filter((s) => s && !s.startsWith('{'));
  if (segments.length === 0) return null;
  return segments[segments.length - 1]!;
};

/** Last-resort operationId fallback when `lastPathSegment` returns null. Uncased — callers use it as-is (TS) or sanitize it (C#). */
export const templateFallbackName = (method: HttpMethod, path: string): string =>
  `${method}${path.replace(/[^a-zA-Z0-9]/g, '_')}`;

/**
 * The name an operation is named from, uncased: its base name (the `operationName` hook's, else its operationId),
 * else its last path segment (cased by `caseSegment`, for a language whose fallback keeps it close to the path), else
 * its method and path.
 */
export const operationNameSource = (
  op: Pick<RawOperation, 'method' | 'path'>,
  baseName: string | undefined,
  caseSegment: (segment: string) => string = (segment) => segment,
): string => {
  if (baseName !== undefined) return baseName;
  const segment = lastPathSegment(op.path);
  return segment === null ? templateFallbackName(op.method, op.path) : caseSegment(segment);
};

/** An operation's key: `GET /pets`, unique in a document, and how messages name an operation. */
export const operationKey = (op: Pick<RawOperation, 'method' | 'path'>): string => `${op.method.toUpperCase()} ${op.path}`;

/** How a query parameter's array is put on the wire, read from its `style`/`explode`. */
export type QueryArrayEncoding =
  /** The OAS default (`form` + `explode: true`), or a value that is not an array: one entry per item, nothing joined. */
  | {kind: 'explode'}
  /** The items are joined into one value with this separator. */
  | {kind: 'join'; separator: string}
  /** A style no generator supports (`deepObject` among them); each language words its own error. */
  | {kind: 'unsupported'; style: string};

/** The one reading of a query array's `style`/`explode`, shared so both languages join with the same separator. */
export const getQueryArrayEncoding = (param: RawParameter): QueryArrayEncoding => {
  // The resolved schema, so a `$ref` to a named array schema is read as the array it is.
  if (!isArraySchema(param.resolvedSchema)) return {kind: 'explode'};

  const style = param.style ?? 'form';
  const explode = param.explode ?? true;

  if (style === 'form') return explode ? {kind: 'explode'} : {kind: 'join', separator: ','};
  if (style === 'spaceDelimited') return {kind: 'join', separator: ' '};
  if (style === 'pipeDelimited') return {kind: 'join', separator: '|'};
  return {kind: 'unsupported', style};
};

/** An object schema, with or without `type: object`, read through a nullable wrapper and a `$ref`. */
const objectSchemaOf = (schema: OpenAPIV3.SchemaObject, doc: OpenAPIV3.Document): OpenAPIV3.SchemaObject | null => {
  const branch = getNullableWrapperBranch(schema);
  const effective = branch ? resolveIfRef<OpenAPIV3.SchemaObject>(doc, branch) : schema;
  return isObjectShaped(effective) ? effective : null;
};

/**
 * Whether a path, query or header parameter is an object schema that declares nothing, which both languages type as
 * a string: such a value goes on the wire as a string, and Dalux declares `Content-Disposition` as `type: object`. An
 * object with properties or extra keys stops generation, naming the operation and the parameter, since no wire form
 * exists for it. Cookie parameters keep their declared type, so they are never one.
 */
export const isOpaqueObjectParameter = (param: RawParameter, doc: OpenAPIV3.Document, operationName: string): boolean => {
  const objectSchema = param.in === 'cookie' || !param.resolvedSchema ? null : objectSchemaOf(param.resolvedSchema, doc);
  if (!objectSchema) return false;
  if (!hasFixedProperties(objectSchema) && !hasAdditionalProperties(objectSchema)) return true;
  throw new Error(
    `Operation '${operationName}': the ${param.in} parameter '${param.name}' is an object with properties, which ` +
      `cannot be sent as a ${param.in} value. Declare it as a string, a primitive or an array in the OpenAPI spec.`,
  );
};

/** Keys a resolved parameter by (name, in), per OpenAPI's own uniqueness rule. */
const paramKey = (param: OpenAPIV3.ParameterObject): string => `${param.in}:${param.name}`;

/** Header parameters OpenAPI says are ignored: the client sets these itself, from the content types and the auth setup. */
const RESERVED_HEADER_NAMES: ReadonlySet<string> = new Set(['accept', 'content-type', 'authorization']);

/** A header parameter named `Accept`, `Content-Type` or `Authorization` (any case), which generates no argument. */
const isReservedHeader = (param: OpenAPIV3.ParameterObject): boolean =>
  param.in === 'header' && RESERVED_HEADER_NAMES.has(param.name.toLowerCase());

/**
 * A HEAD operation's responses with their `content` dropped: a HEAD response never has a body (RFC 9110), whatever
 * the spec declares for it (ASP.NET lists a GET action's JSON for its HEAD twin), so neither language reads one.
 */
const withoutContent = (doc: OpenAPIV3.Document, responses: OpenAPIV3.ResponsesObject): OpenAPIV3.ResponsesObject =>
  Object.fromEntries(
    Object.entries(responses).map(([code, response]) => {
      const {content: _dropped, ...rest} = resolveIfRef<OpenAPIV3.ResponseObject>(doc, response);
      return [code, rest];
    }),
  );

/**
 * Walks every operation, merging path-level and operation-level parameters (operation-level wins on a `name`+`in` match, per OpenAPI's merge semantics).
 * Resolves `$ref` parameters, `$ref` request bodies, and whole-path-item `$ref`s (internal `#/components/...` only; throws via `resolveRef` otherwise).
 * No type resolution happens here — that's each language generator's job.
 */
export const walkOperations = (doc: OpenAPIV3.Document): RawOperation[] => {
  const operations: RawOperation[] = [];

  for (const [path, rawPathItem] of Object.entries(doc.paths ?? {})) {
    if (!rawPathItem) continue;
    const pathItem = resolveIfRef<OpenAPIV3.PathItemObject>(doc, rawPathItem);

    const pathParams: OpenAPIV3.ParameterObject[] = [];
    if (pathItem.parameters) {
      for (const param of pathItem.parameters) {
        pathParams.push(resolveIfRef<OpenAPIV3.ParameterObject>(doc, param));
      }
    }

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!operation) continue;

      const mergedParams = new Map<string, OpenAPIV3.ParameterObject>();
      for (const param of pathParams) {
        mergedParams.set(paramKey(param), param);
      }
      if (operation.parameters) {
        for (const param of operation.parameters) {
          const resolved = resolveIfRef<OpenAPIV3.ParameterObject>(doc, param);
          mergedParams.set(paramKey(resolved), resolved);
        }
      }
      const opParams = [...mergedParams.values()].filter((param) => !isReservedHeader(param)).map(
        (param): RawParameter => ({
          ...param,
          resolvedSchema: param.schema ? resolveIfRef<OpenAPIV3.SchemaObject>(doc, param.schema) : undefined,
          exampleValue: parameterExample(doc, param),
        }),
      );

      const requestBody = operation.requestBody
        ? resolveIfRef<OpenAPIV3.RequestBodyObject>(doc, operation.requestBody)
        : undefined;

      operations.push({
        method,
        path,
        operationId: operation.operationId,
        // An explicit empty list means untagged, same as an absent one.
        tags: operation.tags?.length ? operation.tags : ['default'],
        untagged: !operation.tags?.length,
        parameters: opParams,
        requestBody,
        responses: method === 'head' ? withoutContent(doc, operation.responses) : operation.responses,
        summary: operation.summary,
        description: operation.description,
        deprecated: operation.deprecated,
      });
    }
  }

  return operations;
};

/**
 * The operations whose generated method returns nothing although a success response (by `successResponseCodes`)
 * other than 204 is declared without `content`. A 204 is bodyless by definition and never counts. Any success
 * response that does declare content makes the method return it, so the operation is not listed. A server that sends
 * a body here (a PDF, say) has it dropped unseen, which only the spec can fix, so generation reports these rather than
 * guessing. A HEAD response never has a body, so `walkOperations` drops its content and it is never listed.
 */
export const findBodylessSuccessOperations = (doc: OpenAPIV3.Document, operations: RawOperation[]): RawOperation[] =>
  operations.filter((op) => {
    if (op.method === 'head') return false;
    const codes = successResponseCodes(op.responses);
    if (codes.some((code) => responseContent(doc, op.responses, code))) return false;
    return codes.some((code) => code !== '204');
  });

/** Groups operations by tag; generic over the operation shape so both languages' representations can share it. */
export const groupOperationsByTag = <T extends {tags: string[]}>(operations: T[]): Map<string, T[]> => {
  const groups = new Map<string, T[]>();

  for (const op of operations) {
    for (const tag of op.tags) {
      const existing = groups.get(tag) ?? [];
      existing.push(op);
      groups.set(tag, existing);
    }
  }

  return groups;
};

/** One operation's resolved method name, with what identifies it in an error message. */
export interface NamedOperation {
  name: string;
  method: HttpMethod;
  path: string;
}

/**
 * Throws when two operations in one client class resolve to the same method name, or to the name of a member the
 * generated base class declares (`baseMembers`), which would otherwise emit a method the consumer's compiler rejects
 * or one that silently hides the base's. The usual cause is the no-`operationId` fallback: `GET /pets` and `POST /pets`
 * both fall back to the last path segment, and `POST /messages/send` falls back to a name the base already uses.
 * Shared by both generators since the fallback rule is, even though the casing differs.
 */
export const assertUniqueMethodNames = (
  clientName: string,
  operations: NamedOperation[],
  baseMembers: ReadonlySet<string>,
  baseClassName: string,
): void => {
  const seen = new Map<string, NamedOperation>();
  for (const op of operations) {
    if (baseMembers.has(op.name)) {
      throw new Error(
        `Client '${clientName}': operation '${op.method.toUpperCase()} ${op.path}' resolves to the method name ` +
          `'${op.name}', which is a member of the generated base class '${baseClassName}'. ` +
          `Give it a different operationId in the OpenAPI spec.`,
      );
    }
    const first = seen.get(op.name);
    if (first) {
      throw new Error(
        `Client '${clientName}': operations '${first.method.toUpperCase()} ${first.path}' and ` +
          `'${op.method.toUpperCase()} ${op.path}' both resolve to the method name '${op.name}'. ` +
          `Add a unique operationId to each of them in the OpenAPI spec.`,
      );
    }
    seen.set(op.name, op);
  }
};
