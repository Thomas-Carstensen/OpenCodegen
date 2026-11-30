import type {OpenAPIV3} from 'openapi-types';
import {getQueryArrayEncoding, isOpaqueObjectParameter, type RawParameter} from '../../operations.js';
import type {InlineScope} from '../../naming.js';
import {formatPropertyName, type GenerationContext} from '../types.js';
import {getTypeFromSchema} from './type-resolution.js';

/**
 * The type of one path, query or header parameter, its inline types named at `scope`. An object that declares nothing
 * is `string` and one with properties stops generation (`isOpaqueObjectParameter`), since `String(value)` would send
 * `[object Object]`.
 */
export const resolveParameterType = (
  param: RawParameter,
  ctx: GenerationContext,
  operationName: string,
  scope: InlineScope,
): string => {
  if (isOpaqueObjectParameter(param, ctx.doc, operationName)) return 'string';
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
