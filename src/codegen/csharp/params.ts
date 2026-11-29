import {formatCsharpStringLiteral} from './identifiers.js';
import {isArraySchema} from '../../parser/resolver.js';
import {getQueryArrayEncoding, type RawParameter} from '../operations.js';
import {isValueTypeWire, type ParamWire, type WireValue} from './type-map.js';

/**
 * Query/header/cookie parameter serialization for the C# generator, matching the TS
 * generator's `style`/`explode` rules: `form`+`explode:true` (default) appends each
 * array item as its own query entry; `form`+`explode:false` joins with `,`;
 * `spaceDelimited` joins with ` `; `pipeDelimited` joins with `|`; `deepObject` and
 * unrecognized styles throw, naming the operation. Header/cookie arrays only ever join
 * with `,`.
 *
 * The array checks read `param.resolvedSchema`, the schema with a `$ref` looked through by `walkOperations`.
 */

/**
 * Determine the join separator for a non-default query array style.
 * Returns null when the param uses the OAS default (form + explode=true) — the
 * generated code appends each item as its own query entry instead of pre-joining.
 */
export const getQueryArrayJoin = (param: RawParameter, operationId: string): string | null => {
  const encoding = getQueryArrayEncoding(param);
  if (encoding.kind === 'explode') return null;
  if (encoding.kind === 'join') return encoding.separator;

  if (encoding.style === 'deepObject') {
    throw new Error(
      `Operation '${operationId}': query parameter "${param.name}" uses 'deepObject' style, which ` +
        `OpenCodegen does not support for C# generation.`,
    );
  }

  throw new Error(
    `Operation '${operationId}': query parameter "${param.name}" uses unrecognized style "${encoding.style}", which ` +
      `OpenCodegen does not support for C# generation.`,
  );
};

/**
 * The null-conditional-safe call suffix that renders a non-enum value for the wire. Never a
 * bare `.ToString()`: that uses `CurrentCulture`, so on a da-DK machine a double serializes
 * as "1,5" and a DateTimeOffset as "22-08-2026 12:00:00 +02:00" — both rejected or misparsed
 * by the server. Dates get their ISO-8601 round-trip formats. A boolean is no call at all: it is rendered as JSON's
 * `true`/`false` by `booleanWire`, which neither allocates nor depends on the culture.
 */
const scalarCall = (format: Exclude<Extract<WireValue, {kind: 'scalar'}>['format'], 'object' | 'boolean'>): string => {
  switch (format) {
    case 'date-time':
      return '.ToString("O", CultureInfo.InvariantCulture)';
    case 'date':
      return '.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)';
    case 'uuid':
      // "D" (hyphenated lowercase) is the wire format; it is culture-independent, and spelled out so a change of default cannot alter it.
      return '.ToString("D")';
    case 'string':
      return '.ToString()';
    case 'number':
      return '.ToString(CultureInfo.InvariantCulture)';
  }
};

/** A non-null `bool` as its wire string. */
const booleanWire = (value: string): string => `(${value} ? "true" : "false")`;

/**
 * Wire-string expression for `value`, which the generated code has already established is
 * not null (or whose type is not nullable at all).
 *
 * @param declaredNullable - Whether `value`'s *declared* C# type is nullable. A nullable value
 *   type (`int?`, an enum) is `Nullable<T>`, which has no `ToString(IFormatProvider)` and no
 *   implicit conversion to `T`, so it must be unwrapped with `.Value` even after a null check.
 */
export const wireExprNonNull = (value: string, wire: WireValue, declaredNullable: boolean): string => {
  const unwrapped = declaredNullable && isValueTypeWire(wire) ? `${value}.Value` : value;
  switch (wire.kind) {
    case 'int-enum':
      return `((int)${unwrapped}).ToString(CultureInfo.InvariantCulture)`;
    case 'string-enum':
      return `${wire.converter}.ToWire(${unwrapped})`;
    case 'scalar':
      if (wire.format === 'object') return `(Convert.ToString(${value}, CultureInfo.InvariantCulture) ?? string.Empty)`;
      if (wire.format === 'boolean') return booleanWire(unwrapped);
      return `${unwrapped}${scalarCall(wire.format)}`;
  }
};

/** Wire-string expression for a nullable `value`: `null` when `value` is null, never throws. */
export const wireExprNullable = (value: string, wire: WireValue): string => {
  switch (wire.kind) {
    case 'int-enum':
    case 'string-enum':
      return `(${value} is null ? null : ${wireExprNonNull(value, wire, true)})`;
    case 'scalar':
      // `Convert.ToString(null, ...)` is "", not null, which would send an omitted parameter as `name=`.
      if (wire.format === 'object') return `(${value} is null ? null : Convert.ToString(${value}, CultureInfo.InvariantCulture))`;
      if (wire.format === 'boolean') return `(${value} is null ? null : ${wireExprNonNull(value, wire, true)})`;
      return `${value}?${scalarCall(wire.format)}`;
  }
};

/** Expression rendering one array element `x` to its wire string, honouring the element type's nullability. */
const elementExpr = (wire: ParamWire): string =>
  wire.itemNullable ? `${wireExprNullable('x', wire.value)} ?? string.Empty` : wireExprNonNull('x', wire.value, false);

/** Lambda rendering one array element to its wire string. */
const elementLambda = (wire: ParamWire): string => `x => ${elementExpr(wire)}`;

/** `string.Join(sep, items.Select(...))` expression; `value` must be non-null here. */
const arrayJoinExpr = (varName: string, sep: string, wire: ParamWire): string =>
  `string.Join(${formatCsharpStringLiteral(sep)}, ${varName}.Select(${elementLambda(wire)}))`;

/** `items.Select(...)` expression (each item stringified) for the default explode-per-item case. */
const arraySelectExpr = (varName: string, nullable: boolean, wire: ParamWire): string =>
  `${varName}${nullable ? '?' : ''}.Select(${elementLambda(wire)})`;

/**
 * Wire-string expression for a header or cookie value that is already past its null guard:
 * arrays comma-join (the only style OAS allows there), scalars render directly.
 *
 * @param declaredNullable - Whether the parameter's *emitted C# type* is nullable.
 */
export const paramWireExpr = (
  param: RawParameter,
  varName: string,
  declaredNullable: boolean,
  wire: ParamWire,
): string => (isArraySchema(param.resolvedSchema) ? arrayJoinExpr(varName, ',', wire) : wireExprNonNull(varName, wire.value, declaredNullable));

/**
 * Percent-encoded path segment for a value past its null guard. An array's items are encoded one by one and joined
 * with a literal comma (OAS `simple` style), so a comma inside an item stays distinguishable from the separator.
 */
export const pathSegmentExpr = (
  param: RawParameter,
  varName: string,
  declaredNullable: boolean,
  wire: ParamWire,
): string =>
  isArraySchema(param.resolvedSchema)
    ? `string.Join(",", ${varName}.Select(x => Uri.EscapeDataString(${elementExpr(wire)})))`
    : `Uri.EscapeDataString(${wireExprNonNull(varName, wire.value, declaredNullable)})`;

/**
 * Build the statement appending one query parameter to the `query` list-builder. Always
 * a single unconditional call — `AppendQueryParam`/`AppendQueryParams` on `BaseClient`
 * silently skip a null value, so a nullable param just passes a null-propagating expression.
 *
 * @param nullable - Whether the parameter's *emitted C# type* is nullable.
 */
export const buildQueryAppendLines = (
  param: RawParameter,
  varName: string,
  operationId: string,
  nullable: boolean,
  wire: ParamWire,
): string[] => {
  const wireName = formatCsharpStringLiteral(param.name);

  if (isArraySchema(param.resolvedSchema)) {
    const join = getQueryArrayJoin(param, operationId);
    if (join === null) return [`AppendQueryParams(query, ${wireName}, ${arraySelectExpr(varName, nullable, wire)});`];
    const joined = arrayJoinExpr(varName, join, wire);
    return [`AppendQueryParam(query, ${wireName}, ${nullable ? `(${varName} is null ? null : ${joined})` : joined});`];
  }

  const valueExpr = nullable ? wireExprNullable(varName, wire.value) : wireExprNonNull(varName, wire.value, false);
  return [`AppendQueryParam(query, ${wireName}, ${valueExpr});`];
};

/**
 * Build the statement(s) adding one header parameter to the outgoing request.
 * Array header values only ever join with `,` (the only style OAS allows for headers).
 */
export const buildHeaderAppendLines = (
  param: RawParameter,
  varName: string,
  nullable: boolean,
  wire: ParamWire,
): string[] => {
  const line = `request.Headers.TryAddWithoutValidation(${formatCsharpStringLiteral(param.name)}, ${paramWireExpr(param, varName, nullable, wire)});`;
  return nullable ? [`if (${varName} is not null) ${line}`] : [line];
};

/**
 * Build the statement(s) pushing one cookie parameter's `name=value` fragment onto a
 * `cookieParts` list, later joined with `; ` into a single `Cookie` header — same wire
 * shape as the TS generator, value percent-encoded. Array cookie values only ever join
 * with `,` (the joined string is encoded as one value, as on the TS side).
 */
export const buildCookiePartLines = (
  param: RawParameter,
  varName: string,
  nullable: boolean,
  wire: ParamWire,
): string[] => {
  const namePrefix = formatCsharpStringLiteral(`${param.name}=`);
  const line = `cookieParts.Add(${namePrefix} + Uri.EscapeDataString(${paramWireExpr(param, varName, nullable, wire)}));`;
  return nullable ? [`if (${varName} is not null) ${line}`] : [line];
};
