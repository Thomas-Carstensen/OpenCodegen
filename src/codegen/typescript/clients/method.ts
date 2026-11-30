import type {CodegenConfig} from '../../../config/schema.js';
import {isArraySchema, type Schema31} from '../../../parser/resolver.js';
import {firstFreeName, toCamelIdentifier} from '../../naming.js';
import type {RawParameter} from '../../operations.js';
import {toCamelCase, formatPropertyName, quotedKey, isValidIdentifier, jsDocLines, jsDocText, JS_RESERVED_WORDS} from '../types.js';
import {generateParamsType, getQueryArrayJoin} from './params.js';
import type {ParsedOperation} from './operations.js';
import type {ParamDateFormat} from './operation-dates.js';
import type {LayoutPool} from './layouts.js';

/** Argument names every generated method declares itself, after the spec's positional params. */
const RESERVED_ARG_NAMES = new Set(['body', 'params', 'headerParams', 'cookieParams', 'requestOptions', 'cookieHeader']);

/**
 * Hands out positional argument names in signature order. A name that matches one of the
 * method's own arguments, a reserved word or an earlier positional one gets a `Param` suffix
 * (`Param2`, ...), since either is a compile error in the generated client.
 */
const createArgNamer = (): ((preferred: string) => string) => {
  const taken = new Set([...RESERVED_ARG_NAMES, ...JS_RESERVED_WORDS]);
  return (preferred) => {
    const name = taken.has(preferred) ? firstFreeName(`${preferred}Param`, taken) : preferred;
    taken.add(name);
    return name;
  };
};

/** A parameter's wire name as an argument name: `X-Tenant-Id` -> `xTenantId`. */
const argumentName = (param: RawParameter): string => toCamelIdentifier(param.name, `the ${param.in} parameter name`);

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
export const generateMethod = (op: ParsedOperation, config: CodegenConfig, layouts: LayoutPool): string => {
  const methodName = op.operationId;
  const typeOf = (param: RawParameter): string => op.paramTypes.get(param)!;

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
    const preferred = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    const name = argName(isValidIdentifier(preferred) ? preferred : argumentName(param));
    positionalNames.set(param, name);
    args.push(`${name}: ${typeOf(param)}`);
  }

  for (const param of [...requiredHeaderParams, ...requiredCookieParams]) {
    const name = argName(argumentName(param));
    positionalNames.set(param, name);
    args.push(`${name}: ${typeOf(param)}`);
  }

  // The grouped query object is only optional when every query parameter is: a required one the caller can leave out
  // compiles and is rejected by the server instead.
  const paramsType = generateParamsType(op.parameters, op.paramTypes);
  const paramsRequired = queryParams.some((p) => p.required);

  // A body the spec does not require may be left out: `body?`, or `body: T | undefined` when the required `params`
  // after it rules out an optional argument.
  const bodyType = op.resolvedBodyType ?? null;
  if (bodyType) {
    if (op.requestBody?.required === true) args.push(`body: ${bodyType}`);
    else args.push(paramsType && paramsRequired ? `body: ${bodyType} | undefined` : `body?: ${bodyType}`);
  }

  if (paramsType) {
    args.push(`params${paramsRequired ? '' : '?'}: ${paramsType}`);
  }

  if (optionalHeaderParams.length > 0) {
    const props = optionalHeaderParams.map((p) => `${formatPropertyName(p.name)}?: ${typeOf(p)}`);
    args.push(`headerParams?: { ${props.join('; ')} }`);
  }

  if (optionalCookieParams.length > 0) {
    const props = optionalCookieParams.map((p) => `${formatPropertyName(p.name)}?: ${typeOf(p)}`);
    args.push(`cookieParams?: { ${props.join('; ')} }`);
  }

  args.push('requestOptions?: RequestOptions');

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
    `...(headerParams?.[${quotedKey(param.name)}] !== undefined ? { ${quotedKey(param.name)}: ${optionalParamValueExpr(param, 'headerParams')} } : {})`;

  // Spec-declared headers come before per-request headers, so per-request overrides win.
  const specHeaderLines: string[] = [
    ...requiredHeaderParams.map((p) => `${quotedKey(p.name)}: ${requiredParamValueExpr(p)}`),
    ...optionalHeaderParams.map(optionalHeaderEntry),
  ];

  // Cookie values are percent-encoded (an array's joined string as one value), matching the C# generator's `Uri.EscapeDataString`.
  // The name is a string literal of its own, never spliced into a template literal, where `${` in it would run as code.
  const cookiePair = (p: RawParameter, valueExpr: string): string =>
    `${quotedKey(`${p.name}=`)} + encodeURIComponent(${valueExpr})`;
  const cookieLines: string[] = [
    ...requiredCookieParams.map((p) => cookiePair(p, requiredParamValueExpr(p))),
    ...optionalCookieParams.map((p) => {
      const key = quotedKey(p.name);
      const date = paramDates.get(p);
      const rawValueExpr =
        isArraySchema(p.resolvedSchema)
          ? `(cookieParams?.[${key}] as unknown[] | undefined)?.map(String).join(',')`
          : `cookieParams?.[${key}]`;
      const valueExpr = date ? presentDateValueExpr('cookieParams', key, date) : `String(${rawValueExpr})`;
      return `cookieParams?.[${key}] !== undefined ? ${cookiePair(p, valueExpr)} : ''`;
    }),
  ];

  // Non-default query array styles and date params are serialized in the method, by overriding their keys in the
  // query object; the base only knows the OAS default (form + explode=true) and has no schema to tell a date by.
  const queryOverride = (param: RawParameter): string | null => {
    const join = getQueryArrayJoin(param);
    const date = paramDates.get(param);
    if (join === null && !date) return null;

    // A plain key and member access for an identifier-shaped name, a quoted one for a wire name like `page-size`.
    // This runs inside `params ? {...} : undefined`, so `params` is known to be present.
    const value = isValidIdentifier(param.name) ? `params.${param.name}` : `params[${quotedKey(param.name)}]`;
    const joined = join === null ? '' : `.join(${JSON.stringify(join)})`;
    let serialized: string;
    if (!date) serialized = `(${value} as unknown[]).map(String)${joined}`;
    else if (date.array) serialized = `${value}.map(${wireMapper(date)})${joined}`;
    else serialized = wireValue(value, date);

    // Only override when the (possibly optional) param is actually present.
    return `...(${value} !== undefined ? { ${formatPropertyName(param.name)}: ${serialized} } : {})`;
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
  if (op.accept) {
    requestOpts.push(`accept: ${JSON.stringify(op.accept)}`);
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

  const docLines = methodDocLines(op, {
    positional: [...pathParams, ...requiredHeaderParams, ...requiredCookieParams].map((param) => ({param, name: positionalNames.get(param)!})),
    hasBody: bodyType !== null,
    queryParams: paramsType ? queryParams : [],
    optionalHeaderParams,
    optionalCookieParams,
  });

  const lines: string[] = [
    ...docLines,
    `  async ${methodName}(${args.join(', ')}): Promise<${op.responseType}> {`,
    ...(cookieStatement ? [cookieStatement] : []),
    `    return this.request<${op.responseType}>('${op.method.toUpperCase()}', ${pathString}${optsArg});`,
    '  }',
  ];

  return lines.join('\n');
};

/** The arguments of a method a JSDoc block documents, in signature order. */
interface DocumentedArguments {
  /** Path, required header and required cookie parameters, with the argument names they took. */
  positional: {param: RawParameter; name: string}[];
  hasBody: boolean;
  /** The query parameters of the grouped `params` argument; empty when the method has none. */
  queryParams: RawParameter[];
  optionalHeaderParams: RawParameter[];
  optionalCookieParams: RawParameter[];
}

/** A JSDoc tag line whose text may run over several lines: the first after `head`, the rest on ` * ` lines of their own. */
const tagLines = (head: string, text: string): string[] => {
  const [first = '', ...rest] = jsDocLines(text);
  // The head can hold a wire name (`params["a*/b"]`), so it is made safe too.
  return [`   * ${jsDocText(head)}${first}`, ...rest.map((line) => `   * ${line}`)];
};

/** A grouped argument's member, as a nested `@param` (`params.status`), quoted when its wire name is no identifier. */
const memberName = (group: string, param: RawParameter): string =>
  isValidIdentifier(param.name) ? `${group}.${param.name}` : `${group}[${quotedKey(param.name)}]`;

/**
 * A method's JSDoc block: the summary, then the description, `@deprecated`, an `@param` for every argument (the
 * spec's description, else what the argument is) with the described members of the grouped arguments nested under
 * them, and `@returns` with the success response's description when it has one. Every piece of spec text goes
 * through `jsDocLines`, so a `*\/` in it cannot end the comment and each of its lines keeps its ` * `.
 */
const methodDocLines = (op: ParsedOperation, args: DocumentedArguments): string[] => {
  const lines: string[] = [];
  const paragraphs = [op.summary, op.description].filter((text, i, all): text is string => !!text && all.indexOf(text) === i);
  paragraphs.forEach((text, i) => {
    if (i > 0) lines.push('   *');
    lines.push(...jsDocLines(text).map((line) => `   * ${line}`));
  });
  if (op.deprecated) lines.push('   * @deprecated');

  for (const {param, name} of args.positional) {
    lines.push(...tagLines(`@param ${name} - `, param.description || `The ${param.in} parameter '${param.name}'.`));
    // Prefer examples[0] (OAS 3.1) over example (OAS 3.0).
    const declared: Schema31 = param;
    const example = Array.isArray(declared.examples) && declared.examples.length > 0 ? declared.examples[0] : declared.example;
    if (example !== undefined) lines.push(...tagLines('@example ', JSON.stringify(example)));
  }
  if (args.hasBody) lines.push(...tagLines('@param body - ', op.requestBody?.description || 'The request body.'));

  const grouped: [string, string, RawParameter[]][] = [
    ['params', 'Query parameters', args.queryParams],
    ['headerParams', 'Optional header parameters', args.optionalHeaderParams],
    ['cookieParams', 'Optional cookie parameters', args.optionalCookieParams],
  ];
  for (const [group, text, params] of grouped) {
    if (params.length === 0) continue;
    lines.push(`   * @param ${group} - ${text}`);
    for (const param of params) {
      if (param.description) lines.push(...tagLines(`@param ${memberName(group, param)} - `, param.description));
    }
  }
  lines.push('   * @param requestOptions - Optional request configuration');

  if (op.returnsDescription) lines.push(...tagLines('@returns ', op.returnsDescription));
  return ['  /**', ...lines, '   */'];
};
