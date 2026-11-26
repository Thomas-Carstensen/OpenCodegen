import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase, formatPropertyName, quotedKey} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';
import {generateParamsType, getQueryArrayJoin} from './params.js';
import {toSafeVarName, type ParsedOperation} from './operations.js';

/** Request options that can be passed to each method. */
export const REQUEST_OPTIONS_TYPE = '{ headers?: Record<string, string>; signal?: AbortSignal }';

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

  for (const param of pathParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    args.push(`${name}: ${type}`);
  }

  for (const param of requiredHeaderParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = toSafeVarName(param.name);
    args.push(`${name}: ${type}`);
  }

  for (const param of requiredCookieParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = toSafeVarName(param.name);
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

  let pathExpr = op.path;
  for (const param of pathParams) {
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    pathExpr = pathExpr.replace(`{${param.name}}`, `\${${name}}`);
  }

  const pathString = pathParams.length > 0 ? `\`${pathExpr}\`` : `'${op.path}'`;

  // Serializes a required positional param; arrays join with comma (the only style OAS allows for headers/cookies).
  const requiredParamValueExpr = (param: OpenAPIV3.ParameterObject): string => {
    const varName = toSafeVarName(param.name);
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
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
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

  for (const param of requiredHeaderParams) {
    const varName = toSafeVarName(param.name);
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${varName}${desc}`);
  }

  for (const param of requiredCookieParams) {
    const varName = toSafeVarName(param.name);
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
