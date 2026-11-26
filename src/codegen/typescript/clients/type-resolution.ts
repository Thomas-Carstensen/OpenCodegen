import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {hasFixedProperties, isPureDictionary, isRef, extractRefName, getNonNullTypes, getNullableWrapperBranch, resolveIfRef} from '../../../parser/resolver.js';
import {tryParseInstantiation, type GenericsClassification} from '../../generics.js';
import {SUCCESS_CODES} from '../../operations.js';
import {findJsonContent, isTextContentType, supportedContentEntries, type ResolvedContentType} from '../../content-types.js';
import {readDictionaryKeyEnum} from '../../schema-extensions.js';
import {enumKeyedRecordType} from '../types.js';

/** Primitives and TS built-in generics never imported from the generated `types.ts`. Module-level since `extractImportedTypes` is called once per response/body/param type per operation. */
const NEVER_IMPORTED_TYPES = new Set([
  'string', 'number', 'boolean', 'void', 'unknown', 'null', 'undefined', 'bigint', 'Blob', 'Date',
  'Record', 'Array', 'Map', 'Set', 'Promise', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'Exclude', 'Extract',
]);

/** Resolves an instantiation (named or inline) to a TypeScript type string like "Template<X, Y>", recursing each binding through `getTypeFromSchema`. */
export const resolveInstantiation = (
  template: string,
  typeParams: import('../../generics.js').TypeParamBinding[],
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

/** The TypeScript type for a schema: $refs (incl. concrete instantiations), inline allOf+$defs bindings, OAS 3.1 type arrays, primitives, arrays, and additionalProperties objects. */
export const getTypeFromSchema = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined,
  config: CodegenConfig,
  generics: GenericsClassification,
): string => {
  if (!schema) return 'unknown';

  if (isRef(schema)) {
    const name = extractRefName(schema.$ref);
    if (!name) throw new Error(`Unsupported $ref format: ${schema.$ref}`);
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

  // Tolerate `allOf: [{$ref}]` wrapping at use sites (same shape Microsoft.OpenApi emits inside $defs, see buildBinding in generics.ts).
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

  // The nullable wrapper `oneOf: [{type: 'null'}, X]` is X, as a 3.1 `type: [.., 'null']` is its non-null type here.
  const wrapped = getNullableWrapperBranch(schemaObj);
  if (wrapped) return getTypeFromSchema(wrapped, config, generics);

  // OAS 3.1 type array (e.g. { type: ['string', 'null'] })
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    const nonNullTypes = getNonNullTypes(schemaObj);
    if (nonNullTypes.length === 0) return 'null';
    if (nonNullTypes.length === 1) {
      const singleTypeSchema = {...schemaObj, type: nonNullTypes[0]} as unknown as OpenAPIV3.SchemaObject;
      return getTypeFromSchema(singleTypeSchema, config, generics);
    }
    return nonNullTypes
      .map((t) => getTypeFromSchema({...schemaObj, type: t} as unknown as OpenAPIV3.SchemaObject, config, generics))
      .join(' | ');
  }

  if (schemaObj.type === 'array' && schemaObj.items) {
    const itemType = getTypeFromSchema(schemaObj.items, config, generics);
    return `${itemType}[]`;
  }

  // A dictionary declared with only `additionalProperties` has no `type: 'object'` to switch on.
  const isBareDictionary = schemaObj.type === undefined && isPureDictionary(schemaObj);

  switch (isBareDictionary ? 'object' : schemaObj.type) {
    case 'string':
      if (schemaObj.format === 'date' || schemaObj.format === 'date-time') {
        // `dayjs` is the package name, not a type; the type it exports is `Dayjs`.
        return config.dateType === 'dayjs' ? 'Dayjs' : config.dateType;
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
      if (isPureDictionary(schemaObj)) {
        const valueType = typeof additional === 'object' ? getTypeFromSchema(additional, config, generics) : 'unknown';
        const keyEnum = readDictionaryKeyEnum(schemaObj, '<operation schema>');
        if (!keyEnum) return `Record<string, ${valueType}>`;
        const enumTypeName = getTypeFromSchema({$ref: `#/components/schemas/${keyEnum}`}, config, generics);
        return enumKeyedRecordType(enumTypeName, valueType);
      }
      if (!hasFixedProperties(schemaObj)) {
        return 'Record<string, unknown>';
      }
      return 'unknown';
    }
    default:
      return 'unknown';
  }
};

/**
 * Extracts all named types to import from a type string — plain names, array forms, generic forms — ignoring primitives and built-ins.
 * This is the only place producing the generated file's import list; a new built-in generic used in signatures must be added to `NEVER_IMPORTED_TYPES` or it will be imported and fail to compile.
 */
export const extractImportedTypes = (typeStr: string): string[] => {
  const found: string[] = [];

  const stripped = typeStr.replace(/\[\]/g, '');

  const genericMatch = stripped.match(/^([A-Za-z_$][A-Za-z0-9_$]*)<(.+)>$/);
  if (genericMatch) {
    const outer = genericMatch[1];
    if (!NEVER_IMPORTED_TYPES.has(outer)) {
      found.push(outer);
    }
    // Split on top-level commas only, so nested generics' commas don't split params early.
    const params = splitTopLevelCommas(genericMatch[2]);
    for (const param of params) {
      found.push(...extractImportedTypes(param.trim()));
    }
    return found;
  }

  if (!NEVER_IMPORTED_TYPES.has(stripped) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(stripped)) {
    found.push(stripped);
  }

  return found;
};

/** Splits a comma-separated string at the top level (not inside angle brackets). */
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

type Schema = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** The JSON schema of an error response, or undefined when it has none. A `$ref`'d response is always resolved before inspecting its content. */
export const getErrorResponseSchema = (
  response: OpenAPIV3.ResponseObject | OpenAPIV3.ReferenceObject,
  doc: OpenAPIV3.Document,
): Schema | undefined => findJsonContent(resolveIfRef<OpenAPIV3.ResponseObject>(doc, response).content)?.schema;

/** The error response type from a response object, or null when it has no JSON schema. */
export const getErrorResponseType = (
  response: OpenAPIV3.ResponseObject | OpenAPIV3.ReferenceObject,
  config: CodegenConfig,
  generics: GenericsClassification,
  doc: OpenAPIV3.Document,
): string | null => {
  const schema = getErrorResponseSchema(response, doc);
  return schema ? getTypeFromSchema(schema, config, generics) : null;
};

/** What an operation returns on success: a JSON schema, text, a binary body, or nothing. */
export type SuccessResponse = {kind: 'json'; schema: Schema} | {kind: 'text'} | {kind: 'blob'} | {kind: 'void'};

/**
 * The success response an operation's method returns: the first success code, in precedence order, with declared
 * content. The content type picks the family, in the same fixed precedence as the C# generator: JSON (`application/json`
 * or `+json`) is the schema's type, then `text/*` is a `string`, and any other declared content type is a `Blob`.
 * A JSON response with no schema is `unknown`. A `$ref`'d success response is always resolved, as skipping one would
 * silently degrade it to `void`. A response offering only `text/event-stream` (or form-urlencoded) throws, naming the
 * operation: an event stream never completes, so a `string` would never arrive.
 */
export const findSuccessResponse = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  doc: OpenAPIV3.Document,
  operationName: string,
): SuccessResponse => {
  if (!responses) return {kind: 'void'};

  for (const code of SUCCESS_CODES) {
    const rawResponse = responses[code];
    if (!rawResponse) continue;

    const content = resolveIfRef<OpenAPIV3.ResponseObject>(doc, rawResponse).content;
    if (Object.keys(content ?? {}).length === 0) {
      if (code === '204') return {kind: 'void'};
      continue;
    }

    const supported = supportedContentEntries(content, operationName, 'response');
    const json = findJsonContent(content);
    if (json) return {kind: 'json', schema: json.schema ?? {}};
    if (supported.some(([contentType]) => isTextContentType(contentType))) return {kind: 'text'};
    return {kind: 'blob'};
  }

  return {kind: 'void'};
};

/** The response type for an operation. */
export const getResponseType = (
  responses: OpenAPIV3.ResponsesObject | undefined,
  config: CodegenConfig,
  generics: GenericsClassification,
  doc: OpenAPIV3.Document,
  operationName: string,
): string => {
  const success = findSuccessResponse(responses, doc, operationName);
  switch (success.kind) {
    case 'json':
      return getTypeFromSchema(success.schema, config, generics);
    case 'text':
      return 'string';
    case 'blob':
      return 'Blob';
    case 'void':
      return 'void';
  }
};

/**
 * The request body type for an operation, or null if it has none or is multipart (typed by `getMultipartBodyType`).
 * A JSON-family body is typed by its schema, and any other declared type is a binary `Blob`. `body` comes from the
 * shared `resolveContentType`, which has already rejected the types that are not supported.
 */
export const getRequestBodyType = (
  body: ResolvedContentType | null,
  config: CodegenConfig,
  generics: GenericsClassification,
): string | null => {
  if (!body) return null;
  switch (body.family) {
    case 'json':
      return body.mediaType.schema ? getTypeFromSchema(body.mediaType.schema, config, generics) : null;
    case 'binary':
      return 'Blob';
    case 'text':
    case 'multipart':
      return null;
  }
};
