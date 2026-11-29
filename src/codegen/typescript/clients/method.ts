import type {CodegenConfig} from '../../../config/schema.js';
import {isArraySchema} from '../../../parser/resolver.js';
import type {RawParameter} from '../../operations.js';
import {toCamelCase, formatPropertyName, quotedKey, isValidIdentifier} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';
import {generateParamsType, getQueryArrayJoin} from './params.js';
import {toSafeVarName, type ParsedOperation} from './operations.js';
import type {ParamDateFormat} from './operation-dates.js';
import type {LayoutPool} from './layouts.js';

/** Request options that can be passed to each method. */
const REQUEST_OPTIONS_TYPE = '{ headers?: Record<string, string>; signal?: AbortSignal }';

/** Argument names every generated method declares itself, after the spec's positional params. */
const RESERVED_ARG_NAMES = new Set(['body', 'params', 'headerParams', 'cookieParams', 'requestOptions', 'cookieHeader']);

/**
 * Words JavaScript forbids as a parameter name in strict code, which class bodies and modules always are. A path
 * parameter named `new` or `class` would otherwise be emitted as an argument and fail to parse.
 */
const JS_RESERVED_WORDS = [
  'arguments', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'eval', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
];

/**
 * Hands out positional argument names in signature order. A name that matches one of the
 * method's own arguments, a reserved word or an earlier positional one gets a `Param` suffix
 * (`Param2`, ...), since either is a compile error in the generated client.
 */
const createArgNamer = (): ((preferred: string) => string) => {
  const taken = new Set([...RESERVED_ARG_NAMES, ...JS_RESERVED_WORDS]);
  return (preferred) => {
    let name = taken.has(preferred) ? `${preferred}Param` : preferred;
    for (let n = 2; taken.has(name); n++) name = `${preferred}Param${n}`;
    taken.add(name);
    return name;
  };
};

/** The wire string of one parameter value: a date through the base's `formatDateParam`, anything else through `String`. */
const wireValue = (expr: string, date: ParamDateFormat | undefined): string =>
  date ? `formatDateParam(${expr}, '${date.kind}')` : `String(${expr})`;

/** The same, as a function expression to map an array's items with. */
const wireMapper = (date: ParamDateFormat | undefined): string =>
  date ? `(v) => formatDateParam(v, '${date.kind}')` : 'String';

/**
 * Build the generated path expression. Each `{name}` occurrence becomes the
 * percent-encoded value, so a `/`, `?` or space in a value cannot change which resource is
 * requested. Literal pieces are emitted as JSON string literals, so no spec text can end up
 * interpreted inside a template literal.
 */
const buildPathExpression = (
  path: string,
  operationName: string,
  pathParams: RawParameter[],
  argNames: Map<RawParameter, string>,
  paramDates: Map<RawParameter, ParamDateFormat>,
): string => {
  const pieces = path.split(/(\{[^}]+\})/).filter((piece) => piece !== '');
  const parts = pieces.map((piece) => {
    const template = /^\{([^}]+)\}$/.exec(piece);
    if (!template) return JSON.stringify(piece);
    const param = pathParams.find((p) => p.name === template[1]);
    if (!param) {
      throw new Error(
        `Operation '${operationName}': path "${path}" uses {${template[1]}}, but no path parameter with that name is declared.`,
      );
    }
    const arg = argNames.get(param)!;
    const date = paramDates.get(param);
    // OAS `simple` style: array items are comma-separated, each item encoded on its own.
    return isArraySchema(param.resolvedSchema)
      ? `${arg}.map((v) => encodeURIComponent(${wireValue('v', date)})).join(',')`
      : `encodeURIComponent(${wireValue(arg, date)})`;
  });
  return parts.length > 0 ? parts.join(' + ') : "''";
};

/** Generates a single client method for an operation; its date layouts are declared once through `layouts`, not inlined. */
export const generateMethod = (
  op: ParsedOperation,
  config: CodegenConfig,
  generics: GenericsClassification,
  layouts: LayoutPool,
): string => {
  const methodName = op.operationId;

  const pathParams = op.parameters.filter((p) => p.in === 'path');
  const queryParams = op.parameters.filter((p) => p.in === 'query');
  const headerParams = op.parameters.filter((p) => p.in === 'header');
  const cookieParams = op.parameters.filter((p) => p.in === 'cookie');

  const requiredHeaderParams = headerParams.filter((p) => p.required);
  const optionalHeaderParams = headerParams.filter((p) => !p.required);

  const requiredCookieParams = cookieParams.filter((p) => p.required);
  const optionalCookieParams = cookieParams.filter((p) => !p.required);

  // Fixed argument order (breaking change if reordered): path params, required header params,
  // required cookie params, body, params (required when any query param is), headerParams?, cookieParams?, requestOptions? (always last).
  const args: string[] = [];
  const argName = createArgNamer();

  // Positional args, keyed by the parameter object so the body below uses the same claimed name.
  const positionalNames = new Map<RawParameter, string>();

  for (const param of pathParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const preferred = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    const name = argName(isValidIdentifier(preferred) ? preferred : toSafeVarName(param.name));
    positionalNames.set(param, name);
    args.push(`${name}: ${type}`);
  }

  for (const param of [...requiredHeaderParams, ...requiredCookieParams]) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = argName(toSafeVarName(param.name));
    positionalNames.set(param, name);
    args.push(`${name}: ${type}`);
  }

  const bodyType = op.resolvedBodyType ?? null;
  if (bodyType) {
    args.push(`body: ${bodyType}`);
  }

  // The grouped query object is only optional when every query parameter is: a required one the caller can leave out
  // compiles and is rejected by the server instead.
  const paramsType = generateParamsType(op.parameters, config, generics);
  if (paramsType) {
    args.push(`params${queryParams.some((p) => p.required) ? '' : '?'}: ${paramsType}`);
  }

  if (optionalHeaderParams.length > 0) {
    const props = optionalHeaderParams.map((p) => {
      const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
      const key = formatPropertyName(p.name);
      return `${key}?: ${type}`;
    });
    args.push(`headerParams?: { ${props.join('; ')} }`);
  }

  if (optionalCookieParams.length > 0) {
    const props = optionalCookieParams.map((p) => {
      const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
      const key = formatPropertyName(p.name);
      return `${key}?: ${type}`;
    });
    args.push(`cookieParams?: { ${props.join('; ')} }`);
  }

  args.push(`requestOptions?: ${REQUEST_OPTIONS_TYPE}`);

  const paramDates = op.dates?.params ?? new Map<RawParameter, ParamDateFormat>();
  const pathString = buildPathExpression(op.path, op.operationId, pathParams, positionalNames, paramDates);

  // Serializes a required positional param; arrays join with comma (the only style OAS allows for headers/cookies).
  const requiredParamValueExpr = (param: RawParameter): string => {
    const varName = positionalNames.get(param)!;
    const date = paramDates.get(param);
    return (date ? date.array : isArraySchema(param.resolvedSchema))
      ? `${varName}.map(${wireMapper(date)}).join(',')`
      : wireValue(varName, date);
  };

  // A date param inside a grouped object, read where the caller already checked it is present, so its type is narrowed.
  const presentDateValueExpr = (accessor: string, key: string, date: ParamDateFormat): string =>
    date.array ? `${accessor}[${key}].map(${wireMapper(date)}).join(',')` : wireValue(`${accessor}[${key}]`, date);

  // Serializes an optional param accessed via an object property, for use where the caller has checked it is present.
  // Quoted keys: this is computed access, where a bare identifier would reference an undeclared variable.
  const optionalParamValueExpr = (param: RawParameter, accessor: string): string => {
    const key = quotedKey(param.name);
    const date = paramDates.get(param);
    if (date) return presentDateValueExpr(accessor, key, date);
    if (isArraySchema(param.resolvedSchema)) return `(${accessor}[${key}] as unknown[]).map(String).join(',')`;
    return `String(${accessor}[${key}])`;
  };

  // An absent optional header adds no key, so the object stays a Record<string, string> under `strict`.
  const optionalHeaderEntry = (param: RawParameter): string =>
    `...(headerParams?.[${quotedKey(param.name)}] !== undefined ? { '${param.name}': ${optionalParamValueExpr(param, 'headerParams')} } : {})`;

  // Spec-declared headers come before per-request headers, so per-request overrides win.
  const specHeaderLines: string[] = [
    ...requiredHeaderParams.map((p) => `'${p.name}': ${requiredParamValueExpr(p)}`),
    ...optionalHeaderParams.map(optionalHeaderEntry),
  ];

  // Cookie values are percent-encoded (an array's joined string as one value), matching the C# generator's `Uri.EscapeDataString`.
  const cookieLines: string[] = [
    ...requiredCookieParams.map((p) => `\`${p.name}=\${encodeURIComponent(${requiredParamValueExpr(p)})}\``),
    ...optionalCookieParams.map((p) => {
      const key = quotedKey(p.name);
      const date = paramDates.get(p);
      const rawValueExpr =
        isArraySchema(p.resolvedSchema)
          ? `(cookieParams?.[${key}] as unknown[] | undefined)?.map(String).join(',')`
          : `cookieParams?.[${key}]`;
      const valueExpr = date ? presentDateValueExpr('cookieParams', key, date) : `String(${rawValueExpr})`;
      return `cookieParams?.[${key}] !== undefined ? \`${p.name}=\${encodeURIComponent(${valueExpr})}\` : ''`;
    }),
  ];

  // Non-default query array styles and date params are serialized in the method, by overriding their keys in the
  // query object; the base only knows the OAS default (form + explode=true) and has no schema to tell a date by.
  const queryOverride = (param: RawParameter): string | null => {
    const join = getQueryArrayJoin(param);
    const date = paramDates.get(param);
    if (join === null && !date) return null;

    // Computed access throughout — a wire name like `page-size` is not a valid identifier.
    const key = quotedKey(param.name);
    const value = `params[${key}]`;
    const joined = join === null ? '' : `.join(${JSON.stringify(join)})`;
    let serialized: string;
    if (!date) serialized = `(${value} as unknown[]).map(String)${joined}`;
    else if (date.array) serialized = `${value}.map(${wireMapper(date)})${joined}`;
    else serialized = wireValue(value, date);

    // Only override when the (possibly optional) param is actually present.
    return `...(params?.[${key}] !== undefined ? { [${key}]: ${serialized} } : {})`;
  };

  const requestOpts: string[] = [];
  if (paramsType) {
    const overrides = queryParams.map(queryOverride).filter((override) => override !== null);
    requestOpts.push(overrides.length > 0 ? `query: params ? { ...params, ${overrides.join(', ')} } : undefined` : 'query: params');
  }
  if (bodyType) {
    requestOpts.push('body');
  }
  if (op.isMultipart) {
    requestOpts.push('multipart: true');
  }
  if (op.bodyContentType) {
    requestOpts.push(`contentType: ${JSON.stringify(op.bodyContentType)}`);
  }
  if (op.responseKind) {
    requestOpts.push(`responseKind: '${op.responseKind}'`);
  }
  // Layouts are data the base's walker reads, declared once at module level by the pool.
  if (op.dates?.response) requestOpts.push(`responseLayout: ${layouts.reference(op.dates.response)}`);
  if (op.dates?.body) requestOpts.push(`bodyLayout: ${layouts.reference(op.dates.body)}`);
  if (op.dates?.error) requestOpts.push(`errorLayout: ${layouts.reference(op.dates.error)}`);

  // Merges spec headers + cookie header + per-request headers, in that precedence order.
  let cookieStatement: string | null = null;
  if (specHeaderLines.length > 0 || cookieLines.length > 0) {
    const specHeadersObjEntries = specHeaderLines.join(', ');
    const specHeadersObj = specHeaderLines.length > 0 ? `{ ${specHeadersObjEntries} }` : '{}';

    let cookieHeaderExpr = '';
    if (cookieLines.length > 0) {
      // filter(Boolean) drops empty strings from optional cookies that are absent; an empty list adds no header.
      cookieStatement = `    const cookieHeader = [${cookieLines.join(', ')}].filter(Boolean).join('; ');`;
      cookieHeaderExpr = ", ...(cookieHeader ? { 'Cookie': cookieHeader } : {})";
    }

    requestOpts.push(`headers: { ...${specHeadersObj}${cookieHeaderExpr}, ...requestOptions?.headers }`);
  } else {
    requestOpts.push('headers: requestOptions?.headers');
  }
  requestOpts.push('signal: requestOptions?.signal');

  const optsArg = `, { ${requestOpts.join(', ')} }`;

  const jsDocLines: string[] = ['  /**'];

  const mainDescription = op.summary ?? op.description;
  if (mainDescription) {
    jsDocLines.push(`   * ${mainDescription}`);
  }

  if (op.deprecated) {
    jsDocLines.push('   * @deprecated');
  }

  for (const param of pathParams) {
    const name = positionalNames.get(param)!;
    // A `@param` with no description says nothing the signature does not, so it is left out.
    if (param.description) jsDocLines.push(`   * @param ${name} - ${param.description}`);
    // Prefer examples[0] (OAS 3.1) over example (OAS 3.0).
    const paramAny = param as unknown as {example?: unknown; examples?: unknown[]};
    const paramExample =
      Array.isArray(paramAny.examples) && paramAny.examples.length > 0
        ? paramAny.examples[0]
        : paramAny.example;
    if (paramExample !== undefined) {
      jsDocLines.push(`   * @example ${JSON.stringify(paramExample)}`);
    }
  }

  if (bodyType && op.requestBody?.description) {
    jsDocLines.push(`   * @param body - ${op.requestBody.description}`);
  }

  if (paramsType && queryParams.length > 0) {
    jsDocLines.push('   * @param params - Query parameters');
  }

  for (const param of [...requiredHeaderParams, ...requiredCookieParams]) {
    const varName = positionalNames.get(param)!;
    if (param.description) jsDocLines.push(`   * @param ${varName} - ${param.description}`);
  }

  if (optionalHeaderParams.length > 0) {
    jsDocLines.push('   * @param headerParams - Optional header parameters');
  }

  if (optionalCookieParams.length > 0) {
    jsDocLines.push('   * @param cookieParams - Optional cookie parameters');
  }

  jsDocLines.push('   * @param requestOptions - Optional request configuration');

  if (op.responseType !== 'void') {
    jsDocLines.push(`   * @returns ${op.responseType}`);
  }

  jsDocLines.push('   */');

  const lines: string[] = [
    ...jsDocLines,
    `  async ${methodName}(${args.join(', ')}): Promise<${op.responseType}> {`,
    ...(cookieStatement ? [cookieStatement] : []),
    `    return this.request<${op.responseType}>('${op.method.toUpperCase()}', ${pathString}${optsArg});`,
    '  }',
  ];

  return lines.join('\n');
};
