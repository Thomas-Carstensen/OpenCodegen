import type {OpenAPIV3} from 'openapi-types';
import {formatCsharpStringLiteral} from './identifiers.js';
import {getNonNullTypes} from '../../parser/resolver.js';

/**
 * Query/header/cookie parameter serialization for the C# generator. Ports the TS
 * generator's `style`/`explode` rules unchanged (see `typescript/clients/params.ts`):
 * `form`+`explode:true` (default) appends each array item as its own query entry;
 * `form`+`explode:false` joins with `,`; `spaceDelimited` joins with ` `;
 * `pipeDelimited` joins with `|`; `deepObject` and unrecognized styles throw at codegen
 * time. Header and cookie arrays only ever join with `,` — OAS doesn't allow any other
 * style there.
 *
 * Unlike the TS version, every throw here names the operation (not just the
 * parameter), per this phase's guard-clause requirement.
 *
 * Every function here expects `param.schema` to already be fully resolved (not a
 * `$ref`) — `walkOperations` resolves a `$ref` *parameter object* itself, but not a
 * `$ref` living at `param.schema`, so callers (currently only `method.ts`) must
 * `resolveIfRef` the schema before calling in here.
 */

/**
 * True when a parameter's schema is declared as an array — via the OAS 3.0 scalar
 * `type: 'array'` or the OAS 3.1 type-array form (`type: ['array', 'null']`). Checking
 * `getNonNullTypes` rather than a bare `schema.type === 'array'` comparison is what
 * makes the 3.1 form recognized; missing it here previously fell through to the scalar
 * `.ToString()` path, which compiles but emits the CLR collection's `ToString()` (e.g.
 * `System.Collections.Generic.List\`1[System.String]`) into the wire value instead of a
 * real serialized list — silently wrong at runtime, not a compile error.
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
 * `x.ToString()` expression for a single (non-array) value. The decision to qualify
 * with `?.` depends on whether the *emitted C# type* is nullable, not on whether the
 * parameter is required — a required parameter can still be declared nullable (e.g. an
 * OAS `nullable: true` parameter schema), and `?.` on a non-nullable value type
 * (`int`, `bool`, ...) is a compile error, so getting this from `param.required` alone
 * would be wrong in that combination.
 */
const scalarStringExpr = (varName: string, nullable: boolean): string =>
  nullable ? `${varName}?.ToString()` : `${varName}.ToString()`;

/** `string.Join(sep, items.Select(...))` expression, or a null-propagating ternary when nullable. */
const arrayJoinExpr = (varName: string, sep: string, nullable: boolean): string => {
  const joined = `string.Join(${formatCsharpStringLiteral(sep)}, ${varName}.Select(x => x?.ToString() ?? string.Empty))`;
  return nullable ? `(${varName} is null ? null : ${joined})` : joined;
};

/** `items.Select(...)` expression (each item stringified) for the default explode-per-item case. */
const arraySelectExpr = (varName: string, nullable: boolean): string =>
  `${varName}${nullable ? '?' : ''}.Select(x => x?.ToString() ?? string.Empty)`;

/**
 * Build the statement appending one query parameter to the `query` list-builder.
 * Always a single unconditional call — `AppendQueryParam`/`AppendQueryParams` (on
 * `BaseClient`) silently skip a null value/collection, so a nullable param doesn't need
 * a generated `if` guard; it just passes a `?.`-qualified expression.
 *
 * @param nullable - Whether the parameter's *emitted C# type* is nullable (true for
 *   every optional parameter, and also true for a required-but-schema-nullable one).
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
      return [`AppendQueryParams(query, ${wireName}, ${arraySelectExpr(varName, nullable)});`];
    }
    return [`AppendQueryParam(query, ${wireName}, ${arrayJoinExpr(varName, join, nullable)});`];
  }

  return [`AppendQueryParam(query, ${wireName}, ${scalarStringExpr(varName, nullable)});`];
};

/**
 * Build the statement(s) adding one header parameter to the outgoing request.
 * Array header values only ever join with `,` (the only style OAS allows for headers).
 */
export const buildHeaderAppendLines = (param: OpenAPIV3.ParameterObject, varName: string, nullable: boolean): string[] => {
  const wireName = formatCsharpStringLiteral(param.name);
  // Inside the `if (varName is not null)` guard below (emitted whenever nullable),
  // varName is known non-null — build the non-nullable form either way.
  const valueExpr = isArraySchema(param) ? arrayJoinExpr(varName, ',', false) : scalarStringExpr(varName, false);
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
  const valueExpr = isArraySchema(param) ? arrayJoinExpr(varName, ',', false) : scalarStringExpr(varName, false);
  const line = `cookieParts.Add($"${wireName}={${valueExpr}}");`;
  return nullable ? [`if (${varName} is not null) ${line}`] : [line];
};
