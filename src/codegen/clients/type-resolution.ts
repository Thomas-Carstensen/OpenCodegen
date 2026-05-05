import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../config/schema.js';
import {isRef, extractRefName, getNonNullTypes} from '../../parser/resolver.js';
import {tryParseInstantiation, type GenericsClassification} from '../generics.js';

const CONTENT_TYPE_JSON = 'application/json';
const CONTENT_TYPE_OCTET_STREAM = 'application/octet-stream';

/**
 * Resolve an instantiation (named or inline) to a TypeScript type string like
 * "Template<X, Y>". Each binding is recursively converted: refs go through
 * getTypeFromSchema (which handles named instantiations and primitive types),
 * inline shapes are recursed into directly.
 */
export const resolveInstantiation = (
  template: string,
  typeParams: import('../generics.js').TypeParamBinding[],
  config: CodegenConfig,
  generics: GenericsClassification,
): string => {
  const parts = typeParams.map((binding) => {
    if (binding.kind === 'ref') {
      return getTypeFromSchema({$ref: `#/components/schemas/${binding.name}`}, config, generics);
    }
    return getTypeFromSchema(binding.schema, config, generics);
  });
  return `${template}<${parts.join(', ')}>`;
};

/**
 * Get the TypeScript type for a schema, returning a type reference string.
 * Recognizes:
 *   - $refs to named schemas (resolved through concreteInstantiations if applicable)
 *   - inline allOf+$defs bindings (e.g. at operation response/parameter positions)
 *   - OAS 3.1 type arrays, primitives, arrays, objects with additionalProperties
 */
export const getTypeFromSchema = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined,
  config: CodegenConfig,
  generics: GenericsClassification,
): string => {
  if (!schema) return 'unknown';

  if (isRef(schema)) {
    const name = extractRefName(schema.$ref);
    if (!name) return 'unknown';
    const inst = generics.concreteInstantiations.get(name);
    if (inst) {
      return resolveInstantiation(inst.template, inst.typeParams, config, generics);
    }
    return name;
  }

  // Inline binding at use site: { allOf: [{$ref: 'Template'}], $defs: {...} }
  const inlineInst = tryParseInstantiation(schema, generics.genericTemplates, generics.templateAnchors);
  if (inlineInst) {
    return resolveInstantiation(inlineInst.template, inlineInst.typeParams, config, generics);
  }

  // Tolerate `allOf: [{$ref}]` wrapping at use sites — same shape Microsoft.OpenApi
  // emits inside $defs (see buildBinding in generics.ts). When the schema carries
  // no other shape-defining fields, treat as a direct ref.
  const allOfWrap = (schema as {allOf?: unknown}).allOf;
  if (Array.isArray(allOfWrap) && allOfWrap.length === 1 && isRef(allOfWrap[0])) {
    const decorative = new Set([
      'allOf', 'description', 'title', 'deprecated', 'example', 'examples',
      'readOnly', 'writeOnly', 'nullable',
    ]);
    const hasShapeFields = Object.keys(schema as Record<string, unknown>).some(
      (k) => !decorative.has(k),
    );
    if (!hasShapeFields) {
      return getTypeFromSchema(allOfWrap[0], config, generics);
    }
  }

  const schemaObj = schema as OpenAPIV3.SchemaObject;

  // Handle OAS 3.1 type array (e.g. { type: ['string', 'null'] })
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    const nonNullTypes = getNonNullTypes(schemaObj);
    if (nonNullTypes.length === 0) return 'null';
    if (nonNullTypes.length === 1) {
      const singleTypeSchema = {...schemaObj, type: nonNullTypes[0]} as unknown as OpenAPIV3.SchemaObject;
      return getTypeFromSchema(singleTypeSchema, config, generics);
    }
    // Multi non-null types → union
    return nonNullTypes
      .map((t) => getTypeFromSchema({...schemaObj, type: t} as unknown as OpenAPIV3.SchemaObject, config, generics))
      .join(' | ');
  }

  // Handle arrays
  if (schemaObj.type === 'array' && schemaObj.items) {
    const itemType = getTypeFromSchema(schemaObj.items, config, generics);
    return `${itemType}[]`;
  }

  // Handle primitives
  switch (schemaObj.type) {
    case 'string':
      if (schemaObj.format === 'date' || schemaObj.format === 'date-time') {
        return config.dateType;
      }
      return 'string';
    case 'integer':
      if (schemaObj.format === 'int64' && config.int64Type && config.int64Type !== 'number') {
        return config.int64Type;
      }
      return 'number';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object': {
      // Dictionary form: { type: 'object', additionalProperties: <schema> } → Record<string, T>
      const additional = schemaObj.additionalProperties;
      if (!schemaObj.properties && additional !== undefined && additional !== false) {
        const valueType =
          additional === true
            ? 'unknown'
            : getTypeFromSchema(additional, config, generics);
        return `Record<string, ${valueType}>`;
      }
      // Inline object without ref or additionalProperties — fall back
      if (!schemaObj.properties) {
        return 'Record<string, unknown>';
      }
      return 'unknown';
    }
    default:
      return 'unknown';
  }
};

/**
 * Extract all named types that need to be imported from a type string.
 * Handles: plain names ("User"), array forms ("User[]"), and generic forms ("PagedResult<User>").
 * Ignores primitives and built-in types.
 */
export const extractImportedTypes = (typeStr: string): string[] => {
  const primitives = new Set([
    'string', 'number', 'boolean', 'void', 'unknown', 'null', 'undefined', 'bigint', 'Blob',
    // Built-in TS utility types — never imported from generated types
    'Record', 'Array', 'Map', 'Set', 'Promise', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'Exclude', 'Extract',
  ]);
  const found: string[] = [];

  // Strip array suffixes
  const stripped = typeStr.replace(/\[\]/g, '');

  // Match outer generic: Template<...> or plain name
  const genericMatch = stripped.match(/^([A-Za-z_$][A-Za-z0-9_$]*)<(.+)>$/);
  if (genericMatch) {
    // Add the template name (e.g. "PagedResult")
    const outer = genericMatch[1];
    if (!primitives.has(outer)) {
      found.push(outer);
    }
    // Recursively extract type params — split on top-level commas only
    const params = splitTopLevelCommas(genericMatch[2]);
    for (const param of params) {
      found.push(...extractImportedTypes(param.trim()));
    }
    return found;
  }

  // Plain name
  if (!primitives.has(stripped) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(stripped)) {
    found.push(stripped);
  }

  return found;
};

/**
 * Split a comma-separated string at the top level (not inside angle brackets).
 */
export const splitTopLevelCommas = (str: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (const ch of str) {
    if (ch === '<') {
      depth++;
      current += ch;
    } else if (ch === '>') {
      depth--;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);

  return parts;
};

/**
 * Check if a status code is an error code (4xx or 5xx).
 */
export const isErrorCode = (code: string): boolean => {
  return code.startsWith('4') || code.startsWith('5') || code === 'default';
};

/**
 * Get error response type from a response object.
 */
export const getErrorResponseType = (
  response: OpenAPIV3.ResponseObject | OpenAPIV3.ReferenceObject,
  config: CodegenConfig,
  generics: GenericsClassification,
): string | null => {
  if (isRef(response)) return null;

  const responseObj = response as OpenAPIV3.ResponseObject;
  const content = responseObj.content;

  if (!content) return null;

  const jsonContent = content[CONTENT_TYPE_JSON];
  if (jsonContent?.schema) {
    return getTypeFromSchema(jsonContent.schema, config, generics);
  }

  return null;
};

/**
 * Get the response type for an operation.
 */
export const getResponseType = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  config: CodegenConfig,
  generics: GenericsClassification,
): string => {
  if (!responses) return 'void';

  // Look for success responses (2xx)
  const successCodes = ['200', '201', '202', '203', '204'];
  for (const code of successCodes) {
    const response = responses[code];
    if (!response) continue;

    // Handle $ref to response
    if (isRef(response)) continue; // Skip ref responses for now

    const responseObj = response as OpenAPIV3.ResponseObject;
    const content = responseObj.content;

    if (!content) {
      // No content (e.g., 204 No Content)
      if (code === '204') return 'void';
      continue;
    }

    // Prefer application/json
    const jsonContent = content[CONTENT_TYPE_JSON];
    if (jsonContent?.schema) {
      return getTypeFromSchema(jsonContent.schema, config, generics);
    }

    // Binary response
    if (content[CONTENT_TYPE_OCTET_STREAM] !== undefined) {
      return 'Blob';
    }
  }

  return 'void';
};

/**
 * Get the request body type for an operation.
 * Returns null if there is no recognized request body.
 */
export const getRequestBodyType = (
  requestBody: OpenAPIV3.RequestBodyObject | OpenAPIV3.ReferenceObject | undefined,
  config: CodegenConfig,
  generics: GenericsClassification,
): string | null => {
  if (!requestBody) return null;

  // Skip ref request bodies for now
  if (isRef(requestBody)) return 'unknown';

  const bodyObj = requestBody as OpenAPIV3.RequestBodyObject;
  const content = bodyObj.content;

  if (!content) return null;

  // Prefer application/json
  const jsonContent = content[CONTENT_TYPE_JSON];
  if (jsonContent?.schema) {
    return getTypeFromSchema(jsonContent.schema, config, generics);
  }

  return null;
};
