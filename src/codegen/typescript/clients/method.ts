import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {getNonNullTypes} from '../../../parser/resolver.js';
import {toCamelCase, formatPropertyName, quotedKey, isValidIdentifier} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';
import {generateParamsType, getQueryArrayJoin} from './params.js';
import {toSafeVarName, type ParsedOperation} from './operations.js';

/** Request options that can be passed to each method. */
export const REQUEST_OPTIONS_TYPE = '{ headers?: Record<string, string>; signal?: AbortSignal }';

/** Argument names every generated method declares itself, after the spec's positional params. */
const RESERVED_ARG_NAMES = new Set(['body', 'params', 'headerParams', 'cookieParams', 'requestOptions']);

/**
 * Hands out positional argument names in signature order. A name that matches one of the
 * method's own arguments or an earlier positional one gets a `Param` suffix (`Param2`, ...),
 * since a duplicate parameter name is a compile error in the generated client.
 */
const createArgNamer = (): ((preferred: string) => string) => {
  const taken = new Set(RESERVED_ARG_NAMES);
  return (preferred) => {
    let name = taken.has(preferred) ? `${preferred}Param` : preferred;
    for (let n = 2; taken.has(name); n++) name = `${preferred}Param${n}`;
    taken.add(name);
    return name;
  };
};

/**
 * Build the generated path expression. Each `{name}` occurrence becomes the
 * percent-encoded value, so a `/`, `?` or space in a value cannot change which resource is
 * requested. Literal pieces are emitted as JSON string literals, so no spec text can end up
 * interpreted inside a template literal.
 */
const buildPathExpression = (
  path: string,
  operationName: string,
  pathParams: OpenAPIV3.ParameterObject[],
  argNames: Map<OpenAPIV3.ParameterObject, string>,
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
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
    // OAS `simple` style: array items are comma-separated, each item encoded on its own.
    return schema && getNonNullTypes(schema).includes('array')
      ? `${arg}.map((v) => encodeURIComponent(String(v))).join(',')`
      : `encodeURIComponent(String(${arg}))`;
  });
  return parts.length > 0 ? parts.join(' + ') : "''";
};

/** Generates a single client method for an operation. */
export const generateMethod = (
  op: ParsedOperation,
  config: CodegenConfig,
  generics: GenericsClassification,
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
  // required cookie params, body, params?, headerParams?, cookieParams?, requestOptions? (always last).
  const args: string[] = [];
  const argName = createArgNamer();

  // Positional args, keyed by the parameter object so the body below uses the same claimed name.
  const positionalNames = new Map<OpenAPIV3.ParameterObject, string>();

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

  const paramsType = generateParamsType(op.parameters, config, generics);
  if (paramsType) {
    args.push(`params?: ${paramsType}`);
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

  const pathString = buildPathExpression(op.path, op.operationId, pathParams, positionalNames);

  // Serializes a required positional param; arrays join with comma (the only style OAS allows for headers/cookies).
  const requiredParamValueExpr = (param: OpenAPIV3.ParameterObject): string => {
    const varName = positionalNames.get(param)!;
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
    return schema?.type === 'array'
      ? `${varName}.map(String).join(',')`
      : `String(${varName})`;
  };

  // Serializes an optional param accessed via an object property; evaluates to a string when present, `undefined` when absent.
  const optionalParamValueExpr = (param: OpenAPIV3.ParameterObject, accessor: string): string => {
    // Quoted: this is computed access, where a bare identifier would reference an undeclared variable.
    const key = quotedKey(param.name);
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
    const present = `${accessor}?.[${key}] !== undefined`;
    if (schema?.type === 'array') {
      return `${present} ? (${accessor}[${key}] as unknown[]).map(String).join(',') : undefined`;
    }
    return `${present} ? String(${accessor}[${key}]) : undefined`;
  };

  // Spec-declared headers come before per-request headers, so per-request overrides win.
  const specHeaderLines: string[] = [
    ...requiredHeaderParams.map((p) => `'${p.name}': ${requiredParamValueExpr(p)}`),
    ...optionalHeaderParams.map((p) => `'${p.name}': ${optionalParamValueExpr(p, 'headerParams')}`),
  ];

  // Cookie values are percent-encoded (an array's joined string as one value), matching the C# generator's `Uri.EscapeDataString`.
  const cookieLines: string[] = [
    ...requiredCookieParams.map((p) => `\`${p.name}=\${encodeURIComponent(${requiredParamValueExpr(p)})}\``),
    ...optionalCookieParams.map((p) => {
      const key = quotedKey(p.name);
      const schema = p.schema as OpenAPIV3.SchemaObject | undefined;
      const valueExpr =
        schema?.type === 'array'
          ? `(cookieParams?.[${key}] as unknown[] | undefined)?.map(String).join(',')`
          : `cookieParams?.[${key}]`;
      return `cookieParams?.[${key}] !== undefined ? \`${p.name}=\${encodeURIComponent(String(${valueExpr}))}\` : ''`;
    }),
  ];

  // Non-default query array styles are pre-serialized at codegen time rather than at runtime.
  const nonDefaultQueryParams = queryParams
    .map((p) => {
      const join = getQueryArrayJoin(p);
      return join !== null ? {param: p, join} : null;
    })
    .filter((x): x is {param: OpenAPIV3.ParameterObject; join: string} => x !== null);

  const requestOpts: string[] = [];
  if (paramsType) {
    if (nonDefaultQueryParams.length > 0) {
      const overrides = nonDefaultQueryParams.map(({param, join}) => {
        const key = quotedKey(param.name);
        const joinLiteral = JSON.stringify(join);
        // Only override when the (possibly optional) param is actually present. Computed
        // access throughout — a wire name like `page-size` is not a valid identifier.
        return `...(params?.[${key}] !== undefined ? { [${key}]: (params[${key}] as unknown[]).map(String).join(${joinLiteral}) } : {})`;
      });
      requestOpts.push(`query: params ? { ...params, ${overrides.join(', ')} } : undefined`);
    } else {
      requestOpts.push('query: params');
    }
  }
  if (bodyType) {
    requestOpts.push('body');
  }
  if (op.isMultipart) {
    requestOpts.push('multipart: true');
  }

  // Merges spec headers + cookie header + per-request headers, in that precedence order.
  if (specHeaderLines.length > 0 || cookieLines.length > 0) {
    const specHeadersObjEntries = specHeaderLines.join(', ');
    const specHeadersObj = specHeaderLines.length > 0 ? `{ ${specHeadersObjEntries} }` : '{}';

    let cookieHeaderExpr = '';
    if (cookieLines.length > 0) {
      // filter(Boolean) drops empty strings from optional cookies that are absent.
      const cookieJoinExpr = `[${cookieLines.join(', ')}].filter(Boolean).join('; ')`;
      cookieHeaderExpr = `, 'Cookie': ${cookieJoinExpr} || undefined`;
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
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${name}${desc}`);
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

  if (bodyType) {
    const bodyDesc = op.requestBody?.description ? ` - ${op.requestBody.description}` : '';
    jsDocLines.push(`   * @param body${bodyDesc}`);
  }

  if (paramsType && queryParams.length > 0) {
    jsDocLines.push('   * @param params - Query parameters');
  }

  for (const param of [...requiredHeaderParams, ...requiredCookieParams]) {
    const varName = positionalNames.get(param)!;
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${varName}${desc}`);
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
    `    return this.request<${op.responseType}>('${op.method.toUpperCase()}', ${pathString}${optsArg});`,
    '  }',
  ];

  return lines.join('\n');
};
