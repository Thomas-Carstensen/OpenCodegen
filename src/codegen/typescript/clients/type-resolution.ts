import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {hasFixedProperties, isPureDictionary, isRef, extractRefName, getNonNullTypes, getNullableWrapperBranch, resolveIfRef, schemaRef, withType} from '../../../parser/resolver.js';
import {bindingToSchema, tryParseInstantiation, type TypeParamBinding} from '../../generics.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {schemaTypeName} from '../../naming.js';
import {SUCCESS_CODES} from '../../operations.js';
import {findJsonContent, isTextContentType, supportedContentEntries, type ResolvedContentType} from '../../content-types.js';
import {readDictionaryKeyEnum} from '../../schema-extensions.js';
import {enumKeyedRecordType} from '../types.js';

/** The type the `dayjs` package exports. It is imported from there, never from the generated `types.ts`. */
const DAYJS_TYPE = 'Dayjs';

/** Primitives, TS built-in generics and `Dayjs`, never imported from the generated `types.ts`. Module-level since `extractImportedTypes` is called once per response/body/param type per operation. */
const NEVER_IMPORTED_TYPES = new Set([
  'string', 'number', 'boolean', 'void', 'unknown', 'null', 'undefined', 'bigint', 'Blob', 'Date', DAYJS_TYPE,
  'Record', 'Array', 'Map', 'Set', 'Promise', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'Exclude', 'Extract',
]);

/** Resolves an instantiation (named or inline) to a TypeScript type string like "Template<X, Y>", recursing each binding through `getTypeFromSchema`. */
export const resolveInstantiation = (
  template: string,
  typeParams: TypeParamBinding[],
  config: CodegenConfig,
  analysis: DocumentAnalysis,
): string => {
  const parts = typeParams.map((binding) => getTypeFromSchema(bindingToSchema(binding), config, analysis));
  return `${schemaTypeName(analysis.names, template)}<${parts.join(', ')}>`;
};

/** Keys that annotate a schema without shaping it, so an `allOf: [{$ref}]` carrying only these is the reference itself. */
const DECORATIVE_KEYS = new Set([
  'allOf', 'description', 'title', 'deprecated', 'example', 'examples',
  'readOnly', 'writeOnly', 'nullable',
]);

/** The TypeScript type for a schema: $refs (incl. concrete instantiations), inline allOf+$defs bindings, OAS 3.1 type arrays, primitives, arrays, and additionalProperties objects. */
export const getTypeFromSchema = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined,
  config: CodegenConfig,
  analysis: DocumentAnalysis,
): string => {
  if (!schema) return 'unknown';

  if (isRef(schema)) {
    const name = extractRefName(schema.$ref);
    if (!name) throw new Error(`Unsupported $ref format: ${schema.$ref}`);
    const inst = analysis.generics.concreteInstantiations.get(name);
    if (inst) {
      return resolveInstantiation(inst.template, inst.typeParams, config, analysis);
    }
    return schemaTypeName(analysis.names, name);
  }

  // Inline binding at use site: { allOf: [{$ref: 'Template'}], $defs: {...} }
  const {genericTemplates, templateAnchors} = analysis.generics;
  const inlineInst = tryParseInstantiation(schema, genericTemplates, templateAnchors);
  if (inlineInst) {
    return resolveInstantiation(inlineInst.template, inlineInst.typeParams, config, analysis);
  }

  // Tolerate `allOf: [{$ref}]` wrapping at use sites (same shape Microsoft.OpenApi emits inside $defs, see buildBinding in generics.ts).
  const allOfWrap = schema.allOf;
  if (allOfWrap?.length === 1 && isRef(allOfWrap[0])) {
    const hasShapeFields = Object.keys(schema).some((k) => !DECORATIVE_KEYS.has(k));
    if (!hasShapeFields) {
      return getTypeFromSchema(allOfWrap[0], config, analysis);
    }
  }

  const schemaObj = schema;

  // The nullable wrapper `oneOf: [{type: 'null'}, X]` is X, as a 3.1 `type: [.., 'null']` is its non-null type here.
  const wrapped = getNullableWrapperBranch(schemaObj);
  if (wrapped) return getTypeFromSchema(wrapped, config, analysis);

  // OAS 3.1 type array (e.g. { type: ['string', 'null'] })
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    const nonNullTypes = getNonNullTypes(schemaObj);
    if (nonNullTypes.length === 0) return 'null';
    if (nonNullTypes.length === 1) {
      return getTypeFromSchema(withType(schemaObj, nonNullTypes[0]!), config, analysis);
    }
    return nonNullTypes.map((t) => getTypeFromSchema(withType(schemaObj, t), config, analysis)).join(' | ');
  }

  if (schemaObj.type === 'array' && schemaObj.items) {
    const itemType = getTypeFromSchema(schemaObj.items, config, analysis);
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
        const valueType = typeof additional === 'object' ? getTypeFromSchema(additional, config, analysis) : 'unknown';
        const keyEnum = readDictionaryKeyEnum(schemaObj, '<operation schema>');
        if (!keyEnum) return `Record<string, ${valueType}>`;
        const enumTypeName = getTypeFromSchema({$ref: schemaRef(keyEnum)}, config, analysis);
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
export const extractImportedTypes = (typeStr: string): string[] =>
  typeNames(typeStr).filter((name) => !NEVER_IMPORTED_TYPES.has(name));

/**
 * Whether a type string names `Dayjs`, which the file holding it must then import from `dayjs`. The one place that
 * decides it, so no import list has to special-case the name after `extractImportedTypes` skips it.
 */
export const mentionsDayjs = (typeStr: string): boolean => typeNames(typeStr).includes(DAYJS_TYPE);

/** A generic type, and a plain type name. The shared identifier rule keeps letters of every script, so `Æbler` is a name too. */
const GENERIC_TYPE = /^([\p{L}_$][\p{L}\p{Nd}\p{Mn}\p{Mc}_$]*)<(.+)>$/u;
const PLAIN_TYPE = /^[\p{L}_$][\p{L}\p{Nd}\p{Mn}\p{Mc}_$]*$/u;

/** Every plain name in a type string — plain names, array forms, generic forms — built-ins included. */
const typeNames = (typeStr: string): string[] => {
  const stripped = typeStr.replace(/\[\]/g, '');

  const genericMatch = stripped.match(GENERIC_TYPE);
  if (genericMatch) {
    // Split on top-level commas only, so nested generics' commas don't split params early.
    const params = splitTopLevelCommas(genericMatch[2]);
    return [genericMatch[1], ...params.flatMap((param) => typeNames(param.trim()))];
  }

  return PLAIN_TYPE.test(stripped) ? [stripped] : [];
};

/** Splits a comma-separated string at the top level (not inside angle brackets). */
const splitTopLevelCommas = (str: string): string[] => {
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
  analysis: DocumentAnalysis,
  doc: OpenAPIV3.Document,
): string | null => {
  const schema = getErrorResponseSchema(response, doc);
  return schema ? getTypeFromSchema(schema, config, analysis) : null;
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

/** The response type for an operation's success response (from `findSuccessResponse`). */
export const getResponseType = (success: SuccessResponse, config: CodegenConfig, analysis: DocumentAnalysis): string => {
  switch (success.kind) {
    case 'json':
      return getTypeFromSchema(success.schema, config, analysis);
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
  analysis: DocumentAnalysis,
): string | null => {
  if (!body) return null;
  switch (body.family) {
    case 'json':
      // A JSON body with no schema is still sent, typed `unknown` as the C# generator types it `object?`.
      return getTypeFromSchema(body.mediaType.schema, config, analysis);
    case 'binary':
      return 'Blob';
    case 'text':
    case 'multipart':
      return null;
  }
};
