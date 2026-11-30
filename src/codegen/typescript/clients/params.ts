import type {OpenAPIV3} from 'openapi-types';
import {getNonNullTypes, getNullableWrapperBranch, hasAdditionalProperties, hasFixedProperties, resolveIfRef} from '../../../parser/resolver.js';
import {getQueryArrayEncoding, type RawParameter} from '../../operations.js';
import type {InlineScope} from '../../naming.js';
import {formatPropertyName, type GenerationContext} from '../types.js';
import {getTypeFromSchema} from './type-resolution.js';

/** An object schema, with or without `type: object`, read through a nullable wrapper and a `$ref`. */
const objectSchemaOf = (schema: OpenAPIV3.SchemaObject, doc: OpenAPIV3.Document): OpenAPIV3.SchemaObject | null => {
  const branch = getNullableWrapperBranch(schema);
  const effective = branch ? resolveIfRef<OpenAPIV3.SchemaObject>(doc, branch) : schema;
  const types = getNonNullTypes(effective);
  const isObject =
    types.includes('object') || (types.length === 0 && (effective.properties !== undefined || hasAdditionalProperties(effective)));
  return isObject ? effective : null;
};

/**
 * The type of one path, query or header parameter, its inline types named at `scope`. Such a value goes on the wire as
 * a string, so an object schema that declares nothing (Dalux declares `Content-Disposition` as `type: object`) is typed
 * `string`, and an object with properties or extra keys stops generation, naming the operation and the parameter,
 * since `String(value)` would send `[object Object]`. Cookie parameters keep their declared type.
 */
export const resolveParameterType = (
  param: RawParameter,
  ctx: GenerationContext,
  operationName: string,
  scope: InlineScope,
): string => {
  const objectSchema = param.in === 'cookie' || !param.resolvedSchema ? null : objectSchemaOf(param.resolvedSchema, ctx.doc);
  if (objectSchema) {
    if (!hasFixedProperties(objectSchema) && !hasAdditionalProperties(objectSchema)) return 'string';
    throw new Error(
      `Operation '${operationName}': the ${param.in} parameter '${param.name}' is an object with properties, which ` +
        `cannot be sent as a ${param.in} value. Declare it as a string, a primitive or an array in the OpenAPI spec.`,
    );
  }
  return getTypeFromSchema(param.schema, ctx, {scope, property: param.name});
};

/** Generates the query-parameters object type for a method, from each parameter's resolved type. */
export const generateParamsType = (params: RawParameter[], paramTypes: ReadonlyMap<RawParameter, string>): string | null => {
  const queryParams = params.filter((p) => p.in === 'query');
  if (queryParams.length === 0) return null;

  // The key IS the wire name: base.ts writes these keys into the query string verbatim, so
  // casing it (propertyNameStyle governs *schema* properties, not wire names) would send
  // `?pageSize=` for a spec's `page-size`. Quoted when it isn't a valid identifier.
  const props = queryParams.map((p) => {
    const optional = p.required ? '' : '?';
    return `${formatPropertyName(p.name)}${optional}: ${paramTypes.get(p)!}`;
  });

  return `{ ${props.join('; ')} }`;
};

/**
 * The join separator for a non-default query array style; null for the OAS default (form + explode=true, no pre-serialization needed).
 * Throws at codegen time for unsupported styles.
 */
export const getQueryArrayJoin = (param: RawParameter): string | null => {
  const encoding = getQueryArrayEncoding(param);
  if (encoding.kind === 'explode') return null;
  if (encoding.kind === 'join') return encoding.separator;

  if (encoding.style === 'deepObject') {
    throw new Error(
      `Query parameter "${param.name}" uses deepObject style.\n` +
        `  OpenCodegen does not support deepObject style yet. ` +
        `Please file an issue if you need this.`,
    );
  }

  throw new Error(
    `Query parameter "${param.name}" uses unrecognized style "${encoding.style}".\n` +
      `  OpenCodegen does not support this style. ` +
      `Please file an issue if you need this.`,
  );
};
