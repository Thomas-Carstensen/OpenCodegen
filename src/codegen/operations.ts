import type {OpenAPIV3} from 'openapi-types';
import {resolveIfRef} from '../parser/resolver.js';

/**
 * HTTP methods supported by OpenAPI.
 */
export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/**
 * 2xx response codes an operation is checked for, in precedence order. Which codes
 * count as "the success response" is a property of OpenAPI, not of any target
 * language, so both generators read it from here.
 */
export const SUCCESS_CODES = ['200', '201', '202', '203', '204'] as const;

/**
 * True for the response codes an operation can fail on — 4xx, 5xx, or `default`. Which
 * codes count as an error is a property of OpenAPI, not of any target language, so both
 * generators read it from here (same reasoning as `SUCCESS_CODES` above).
 */
export const isErrorCode = (code: string): boolean =>
  code.startsWith('4') || code.startsWith('5') || code === 'default';

/**
 * Raw, language-neutral per-operation data — everything a language-specific generator
 * needs to derive its own method signature, naming, and body, but nothing that has
 * already been resolved into a language's type strings.
 *
 * Deliberately does NOT resolve an `operationId` fallback (missing operationId ->
 * last path segment -> method+path template): the fallback's *casing* is
 * language-specific (TypeScript camelCases it, C# PascalCases it and adds an `Async`
 * suffix), so baking a cased fallback in here would make this module not-neutral.
 * `lastPathSegment` and `templateFallbackName` are exported so each language layer can
 * compose its own fallback chain on top of `operationId` staying `undefined`.
 */
export interface RawOperation {
  method: HttpMethod;
  path: string;
  /** Exactly as declared in the spec; `undefined` when absent (fallback is the caller's job). */
  operationId?: string;
  tags: string[];
  parameters: OpenAPIV3.ParameterObject[];
  requestBody?: OpenAPIV3.RequestBodyObject;
  responses?: OpenAPIV3.ResponsesObject;
  summary?: string;
  description?: string;
  deprecated?: boolean;
}

/**
 * Last non-template path segment (skips `{param}` segments), unmodified — no casing
 * applied. Returns null for "/" or a template-only/empty path. Each language layer
 * applies its own casing on top (TS: camelCase; C#: PascalCase via `sanitizeIdentifier`).
 */
export const lastPathSegment = (path: string): string | null => {
  const segments = path.split('/').filter((s) => s && !s.startsWith('{'));
  if (segments.length === 0) return null;
  return segments[segments.length - 1]!;
};

/**
 * Last-resort operationId fallback for template-only/empty paths where
 * `lastPathSegment` returns null. Not cased — callers use it as-is (TS) or sanitize it
 * (C#), matching each language's existing/decided fallback behavior.
 */
export const templateFallbackName = (method: HttpMethod, path: string): string =>
  `${method}${path.replace(/[^a-zA-Z0-9]/g, '_')}`;

/**
 * Key a resolved parameter by (name, in) for merge/dedup purposes, per OpenAPI's own
 * uniqueness rule for parameters within a single path item / operation.
 */
const paramKey = (param: OpenAPIV3.ParameterObject): string => `${param.in}:${param.name}`;

/**
 * Walk every operation in an OpenAPI document, merging path-level and operation-level
 * parameters. `$ref` parameters, `$ref` request bodies, and a whole-path-item `$ref`
 * (OAS 3.1's `paths['/x'] = {$ref: '#/components/pathItems/X'}`) are all resolved
 * (internal `#/components/...` refs only, matching this project's existing
 * internal-$ref-only support; an unresolvable ref throws via `resolveRef`). An
 * operation-level parameter overrides a path-item-level one when `name` AND `in` both
 * match, per OpenAPI's merge semantics. No type resolution happens here; that is each
 * language generator's job.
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
      const operation = pathItem[method] as OpenAPIV3.OperationObject | undefined;
      if (!operation) continue;

      const mergedParams = new Map<string, OpenAPIV3.ParameterObject>();
      for (const param of pathParams) {
        mergedParams.set(paramKey(param), param);
      }
      if (operation.parameters) {
        for (const param of operation.parameters) {
          const resolved = resolveIfRef<OpenAPIV3.ParameterObject>(doc, param);
          mergedParams.set(paramKey(resolved), resolved); // operation-level wins on (name, in) match
        }
      }
      const opParams = [...mergedParams.values()];

      const requestBody = operation.requestBody
        ? resolveIfRef<OpenAPIV3.RequestBodyObject>(doc, operation.requestBody)
        : undefined;

      operations.push({
        method,
        path,
        operationId: operation.operationId,
        tags: operation.tags ?? ['default'],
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
 * Group operations by tag. Generic over the operation shape so both the TypeScript
 * `ParsedOperation` and the C# per-operation representation can share it without either
 * language's shape leaking into this module.
 */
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
