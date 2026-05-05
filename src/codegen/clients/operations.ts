import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../config/schema.js';
import {isRef} from '../../parser/resolver.js';
import {toCamelCase} from '../types.js';
import type {GenericsClassification} from '../generics.js';
import {getMultipartBodyType} from './multipart.js';
import {getRequestBodyType, getResponseType} from './type-resolution.js';

/**
 * HTTP methods supported by OpenAPI.
 */
export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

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
  const segments = path.split('/').filter((s) => s && !s.startsWith('{'));
  if (segments.length === 0) return null;
  const last = segments[segments.length - 1];
  if (/[-_]/.test(last)) {
    return toCamelCase(last);
  }
  return last.charAt(0).toLowerCase() + last.slice(1);
};

/**
 * Group operations by tag.
 */
export const groupOperationsByTag = (operations: ParsedOperation[]): Map<string, ParsedOperation[]> => {
  const groups = new Map<string, ParsedOperation[]>();

  for (const op of operations) {
    // Operations can have multiple tags; add to each
    for (const tag of op.tags) {
      const existing = groups.get(tag) ?? [];
      existing.push(op);
      groups.set(tag, existing);
    }
  }

  return groups;
};

/**
 * Parse all operations from an OpenAPI document.
 */
export const parseOperations = (
  doc: OpenAPIV3.Document,
  config: CodegenConfig,
  generics: GenericsClassification,
): ParsedOperation[] => {
  const operations: ParsedOperation[] = [];

  for (const [path, pathItem] of Object.entries(doc.paths ?? {})) {
    if (!pathItem) continue;

    // Get path-level parameters
    const pathParams: OpenAPIV3.ParameterObject[] = [];
    if (pathItem.parameters) {
      for (const param of pathItem.parameters) {
        if (!isRef(param)) {
          pathParams.push(param);
        }
      }
    }

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method] as OpenAPIV3.OperationObject | undefined;
      if (!operation) continue;

      // Get operation-level parameters
      const opParams: OpenAPIV3.ParameterObject[] = [...pathParams];
      if (operation.parameters) {
        for (const param of operation.parameters) {
          if (!isRef(param)) {
            opParams.push(param);
          }
        }
      }

      // Use spec operationId if present; otherwise derive from the last path segment.
      // Falls back to method+slugified-path for template-only or empty paths.
      const operationId =
        operation.operationId ??
        lastPathSegmentToMethodName(path) ??
        `${method}${path.replace(/[^a-zA-Z0-9]/g, '_')}`;

      // Get tags (default to 'default' if none)
      const tags = operation.tags ?? ['default'];

      // Get request body
      let requestBody: OpenAPIV3.RequestBodyObject | undefined;
      let hasRequestBody = false;
      if (operation.requestBody && !isRef(operation.requestBody)) {
        requestBody = operation.requestBody;
        hasRequestBody = true;
      }

      // Detect multipart/form-data
      const multipartBodyType = getMultipartBodyType(requestBody, operationId, config, generics, doc);
      const isMultipart = multipartBodyType !== null;

      // Resolve body type once — used by both generateMethod and generateClientClass.
      const resolvedBodyType = isMultipart
        ? multipartBodyType
        : getRequestBodyType(requestBody, config, generics);

      // Get response type
      const responseType = getResponseType(operation.responses, config, generics);

      operations.push({
        method,
        path,
        operationId,
        tags,
        parameters: opParams,
        requestBody,
        responseType,
        hasRequestBody,
        summary: operation.summary,
        description: operation.description,
        deprecated: operation.deprecated,
        isMultipart,
        resolvedBodyType: resolvedBodyType ?? undefined,
      });
    }
  }

  return operations;
};
