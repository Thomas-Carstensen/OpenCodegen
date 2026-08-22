import type {OpenAPIV3} from 'openapi-types';
import {formatCsharpStringLiteral} from './identifiers.js';
import {getNonNullTypes} from '../../parser/resolver.js';

/**
 * Query/header/cookie parameter serialization for the C# generator, matching the TS
 * generator's `style`/`explode` rules: `form`+`explode:true` (default) appends each
 * array item as its own query entry; `form`+`explode:false` joins with `,`;
 * `spaceDelimited` joins with ` `; `pipeDelimited` joins with `|`; `deepObject` and
 * unrecognized styles throw, naming the operation. Header/cookie arrays only ever join
 * with `,`.
 *
 * Every function here expects `param.schema` to already be resolved (not a `$ref`) —
 * `walkOperations` resolves a `$ref` parameter object but not a `$ref` at
 * `param.schema`, so callers must `resolveIfRef` the schema first.
 */

/**
 * True when a parameter's schema is declared as an array — via the OAS 3.0 scalar
 * `type: 'array'` or the OAS 3.1 type-array form. Uses `getNonNullTypes` rather than a
 * bare `schema.type === 'array'` check so the 3.1 form is recognized too; missing it
 * silently mis-serializes the value at runtime rather than failing to compile.
 */
const isArraySchema = (param: OpenAPIV3.ParameterObject): boolean => {
  const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
  if (!schema) return false;
  return getNonNullTypes(schema).includes('array');
};

/**
 * Determine the join separator for a non-default query array style.
 * Returns null when the param uses the OAS default (form + explode=true) — the
 * generated code appends each item as its own query entry instead of pre-joining.
 */
export const getQueryArrayJoin = (param: OpenAPIV3.ParameterObject, operationId: string): string | null => {
  if (!isArraySchema(param)) return null;

  const style = param.style ?? 'form';
  const explode = param.explode ?? true;

  if (style === 'form' && explode) return null;
  if (style === 'form' && !explode) return ',';
  if (style === 'spaceDelimited') return ' ';
  if (style === 'pipeDelimited') return '|';

  if (style === 'deepObject') {
    throw new Error(
      `Operation '${operationId}': query parameter "${param.name}" uses 'deepObject' style, which ` +
        `OpenCodegen does not support for C# generation.`,
    );
  }

  throw new Error(
    `Operation '${operationId}': query parameter "${param.name}" uses unrecognized style "${style}", which ` +
      `OpenCodegen does not support for C# generation.`,
  );
};

/**
 * The `.ToString(...)` call that renders a value for the wire. Never a bare `.ToString()`:
 * that uses `CurrentCulture`, so on a da-DK machine a double serializes as "1,5" and a
 * DateTimeOffset as "22-08-2026 12:00:00 +02:00" — both rejected or misparsed by the server.
 * Dates get their ISO-8601 round-trip formats; booleans lower-case to JSON's `true`/`false`.
 */
/** The parameter's own schema (already `$ref`-resolved by method.ts before it reaches here). */
const schemaOf = (param: OpenAPIV3.ParameterObject): OpenAPIV3.SchemaObject | undefined =>
  param.schema as OpenAPIV3.SchemaObject | undefined;

/** The element schema of an array parameter, for per-item wire formatting. */
const itemSchemaOf = (param: OpenAPIV3.ParameterObject): OpenAPIV3.SchemaObject | undefined => {
  const schema = schemaOf(param);
  return schema && 'items' in schema ? (schema.items as OpenAPIV3.SchemaObject | undefined) : undefined;
};

export const wireToStringCall = (schema?: OpenAPIV3.SchemaObject): string => {
  if (schema?.type === 'string' && schema.format === 'date-time') return '.ToString("O", CultureInfo.InvariantCulture)';
  if (schema?.type === 'string' && schema.format === 'date') return '.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)';
  if (schema?.type === 'boolean') return '.ToString().ToLowerInvariant()';
  if (schema?.type === 'string') return '.ToString()';
  return '.ToString(CultureInfo.InvariantCulture)';
};

/**
 * `x.ToString()` expression for a single (non-array) value. Qualifies with `?.` based on
 * whether the *emitted C# type* is nullable, not `param.required` — a required param can
 * still be schema-nullable, and `?.` on a non-nullable value type is a compile error.
 */
const scalarStringExpr = (varName: string, nullable: boolean, schema?: OpenAPIV3.SchemaObject): string => {
  const call = wireToStringCall(schema);
  return nullable ? `${varName}?${call}` : `${varName}${call}`;
};

/** `string.Join(sep, items.Select(...))` expression, or a null-propagating ternary when nullable. */
const arrayJoinExpr = (varName: string, sep: string, nullable: boolean, itemSchema?: OpenAPIV3.SchemaObject): string => {
  const call = wireToStringCall(itemSchema);
  const joined = `string.Join(${formatCsharpStringLiteral(sep)}, ${varName}.Select(x => x?${call} ?? string.Empty))`;
  return nullable ? `(${varName} is null ? null : ${joined})` : joined;
};

/** `items.Select(...)` expression (each item stringified) for the default explode-per-item case. */
const arraySelectExpr = (varName: string, nullable: boolean, itemSchema?: OpenAPIV3.SchemaObject): string =>
  `${varName}${nullable ? '?' : ''}.Select(x => x?${wireToStringCall(itemSchema)} ?? string.Empty)`;

/**
 * Build the statement appending one query parameter to the `query` list-builder. Always
 * a single unconditional call — `AppendQueryParam`/`AppendQueryParams` on `BaseClient`
 * silently skip a null value, so a nullable param just passes a `?.`-qualified expression.
 *
 * @param nullable - Whether the parameter's *emitted C# type* is nullable.
 */
export const buildQueryAppendLines = (
  param: OpenAPIV3.ParameterObject,
  varName: string,
  operationId: string,
  nullable: boolean,
): string[] => {
  const wireName = formatCsharpStringLiteral(param.name);

  if (isArraySchema(param)) {
    const join = getQueryArrayJoin(param, operationId);
    if (join === null) {
      return [`AppendQueryParams(query, ${wireName}, ${arraySelectExpr(varName, nullable, itemSchemaOf(param))});`];
    }
    return [`AppendQueryParam(query, ${wireName}, ${arrayJoinExpr(varName, join, nullable, itemSchemaOf(param))});`];
  }

  return [`AppendQueryParam(query, ${wireName}, ${scalarStringExpr(varName, nullable, schemaOf(param))});`];
};

/**
 * Build the statement(s) adding one header parameter to the outgoing request.
 * Array header values only ever join with `,` (the only style OAS allows for headers).
 */
export const buildHeaderAppendLines = (param: OpenAPIV3.ParameterObject, varName: string, nullable: boolean): string[] => {
  const wireName = formatCsharpStringLiteral(param.name);
  // Inside the `if (varName is not null)` guard below (emitted whenever nullable),
  // varName is known non-null — build the non-nullable form either way.
  const valueExpr = isArraySchema(param)
    ? arrayJoinExpr(varName, ',', false, itemSchemaOf(param))
    : scalarStringExpr(varName, false, schemaOf(param));
  const line = `request.Headers.TryAddWithoutValidation(${wireName}, ${valueExpr});`;
  return nullable ? [`if (${varName} is not null) ${line}`] : [line];
};

/**
 * Build the statement(s) pushing one cookie parameter's `name=value` fragment onto a
 * `cookieParts` list, later joined with `; ` into a single `Cookie` header — same wire
 * shape as the TS generator. Array cookie values only ever join with `,`.
 */
export const buildCookiePartLines = (param: OpenAPIV3.ParameterObject, varName: string, nullable: boolean): string[] => {
  const wireName = param.name;
  const valueExpr = isArraySchema(param)
    ? arrayJoinExpr(varName, ',', false, itemSchemaOf(param))
    : scalarStringExpr(varName, false, schemaOf(param));
  const line = `cookieParts.Add($"${wireName}={${valueExpr}}");`;
  return nullable ? [`if (${varName} is not null) ${line}`] : [line];
};
