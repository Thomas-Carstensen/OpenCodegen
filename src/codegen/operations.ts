import type {OpenAPIV3} from 'openapi-types';
import {isArraySchema, resolveIfRef} from '../parser/resolver.js';

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** 2xx response codes an operation is checked for, in precedence order. Shared by both generators since this is a property of OpenAPI, not of a target language. */
export const SUCCESS_CODES = ['200', '201', '202', '203', '204'] as const;

/** True for 4xx, 5xx, or `default` — same "shared, language-neutral" reasoning as `SUCCESS_CODES`. */
export const isErrorCode = (code: string): boolean =>
  code.startsWith('4') || code.startsWith('5') || code === 'default';

/**
 * A parameter as declared, plus its `schema` with a `$ref` looked through. The original `schema` stays because a
 * named type is emitted from the reference (`PetStatus`), while what the parameter is (an array, a date, a
 * `pipeDelimited` list) can only be read from the resolved one.
 */
export interface RawParameter extends OpenAPIV3.ParameterObject {
  resolvedSchema?: OpenAPIV3.SchemaObject;
}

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

/**
 * Strips a leading `<tag>_` (compared case-insensitively) from an operationId. NSwag and ASP.NET controllers name
 * operations `{Controller}_{Action}` so the ids stay unique document-wide, but inside the `{Controller}Client` the
 * prefix only repeats the class name. Nothing is stripped when nothing non-empty would remain.
 */
export const stripTagPrefix = (operationId: string, tag: string): string => {
  const prefixLength = tag.length + 1;
  if (operationId.length <= prefixLength) return operationId;
  const remainder = operationId.slice(prefixLength);
  // A remainder starting with a digit (`Reports_2024Summary`) or holding no letter or digit at all (`Pets__`) is no
  // method name; the full id is (`reports2024Summary`, `pets`).
  if (/^[0-9]/.test(remainder) || !/[a-zA-Z0-9]/.test(remainder)) return operationId;
  return operationId.slice(0, prefixLength).toLowerCase() === `${tag}_`.toLowerCase() ? remainder : operationId;
};

/**
 * The method names of one client's operations, in order: the name `resolveName` gives each stripped operationId,
 * except where stripping is what causes a clash. A stripped name that is a member of the generated base class
 * (`Messages_Send` would hide C#'s `SendAsync`), or that two operations of the client share (`Pets_Get` and `Get`),
 * falls back to the full id's name. Stripping is a convenience and never turns a working spec into a failing one;
 * a clash the full ids have too is left for `assertUniqueMethodNames` to report.
 */
export const methodNamesForTag = <T extends Pick<RawOperation, 'operationId' | 'untagged'>>(
  ops: T[],
  tag: string,
  resolveName: (op: T, operationId: string | undefined) => string,
  baseMembers: ReadonlySet<string>,
): string[] => {
  const full = ops.map((op) => resolveName(op, op.operationId));
  const names = ops.map((op, i) => {
    const name = resolveName(op, operationIdForTag(op, tag));
    return baseMembers.has(name) ? full[i]! : name;
  });
  // A fallback can clash with another operation's stripped name (`Pets_List` -> `petsList` next to `Pets_PetsList`),
  // so repeat until stable. Each operation falls back at most once, so this ends.
  for (let changed = true; changed; ) {
    changed = false;
    const uses = new Map<string, number>();
    for (const name of names) uses.set(name, (uses.get(name) ?? 0) + 1);
    names.forEach((name, i) => {
      if (uses.get(name)! > 1 && name !== full[i]) {
        names[i] = full[i]!;
        changed = true;
      }
    });
  }
  return names;
};

/**
 * The operationId an operation is named from inside the client of `tag`, language-neutral and not yet cased.
 * An untagged operation lives in the default client, which is not named after a tag, so nothing is stripped.
 */
export const operationIdForTag = (
  op: Pick<RawOperation, 'operationId' | 'untagged'>,
  tag: string,
): string | undefined => (op.operationId === undefined || op.untagged ? op.operationId : stripTagPrefix(op.operationId, tag));

/** Last non-template path segment (skips `{param}` segments), uncased. Null for "/" or a template-only/empty path; each language applies its own casing. */
export const lastPathSegment = (path: string): string | null => {
  const segments = path.split('/').filter((s) => s && !s.startsWith('{'));
  if (segments.length === 0) return null;
  return segments[segments.length - 1]!;
};

/** Last-resort operationId fallback when `lastPathSegment` returns null. Uncased — callers use it as-is (TS) or sanitize it (C#). */
export const templateFallbackName = (method: HttpMethod, path: string): string =>
  `${method}${path.replace(/[^a-zA-Z0-9]/g, '_')}`;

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

/** Keys a resolved parameter by (name, in), per OpenAPI's own uniqueness rule. */
const paramKey = (param: OpenAPIV3.ParameterObject): string => `${param.in}:${param.name}`;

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
      const opParams = [...mergedParams.values()].map(
        (param): RawParameter => ({
          ...param,
          resolvedSchema: param.schema ? resolveIfRef<OpenAPIV3.SchemaObject>(doc, param.schema) : undefined,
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
        responses: operation.responses,
        summary: operation.summary,
        description: operation.description,
        deprecated: operation.deprecated,
      });
    }
  }

  return operations;
};

/**
 * The operations whose generated method returns nothing although a 200-203 response is declared without `content`.
 * A 204 is bodyless by definition and never counts. Any success response that does declare content makes the method
 * return it, so the operation is not listed. A server that sends a body here (a PDF, say) has it dropped unseen,
 * which only the spec can fix, so generation reports these rather than guessing. A HEAD response never has a body.
 */
export const findBodylessSuccessOperations = (doc: OpenAPIV3.Document, operations: RawOperation[]): RawOperation[] =>
  operations.filter((op) => {
    if (op.method === 'head') return false;
    let declaresEmptySuccess = false;
    for (const code of SUCCESS_CODES) {
      const rawResponse = op.responses?.[code];
      if (!rawResponse) continue;
      const content = resolveIfRef<OpenAPIV3.ResponseObject>(doc, rawResponse).content;
      if (Object.keys(content ?? {}).length > 0) return false;
      if (code !== '204') declaresEmptySuccess = true;
    }
    return declaresEmptySuccess;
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

/**
 * Throws when two tags map to the same generated client file, which would otherwise make the later
 * one silently overwrite the earlier (`pets` and `Pets`, `user-profile` and `user_profile`).
 * Returns each tag's file name so the caller does not derive it a second time.
 */
export const resolveClientFileNames = (tags: Iterable<string>, fileNameOf: (tag: string) => string): Map<string, string> => {
  const tagByFile = new Map<string, string>();
  const fileByTag = new Map<string, string>();
  for (const tag of tags) {
    const fileName = fileNameOf(tag);
    const first = tagByFile.get(fileName);
    if (first !== undefined) {
      throw new Error(
        `Tags '${first}' and '${tag}' both map to the generated client file '${fileName}', so one would overwrite the other. ` +
          `Rename one of the tags in the OpenAPI spec.`,
      );
    }
    tagByFile.set(fileName, tag);
    fileByTag.set(tag, fileName);
  }
  return fileByTag;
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
