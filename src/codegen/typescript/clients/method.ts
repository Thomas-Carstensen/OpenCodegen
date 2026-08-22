import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase, formatPropertyName} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';
import {generateParamsType, getQueryArrayJoin} from './params.js';
import {toSafeVarName, type ParsedOperation} from './operations.js';

/**
 * Request options that can be passed to each method.
 */
export const REQUEST_OPTIONS_TYPE = '{ headers?: Record<string, string>; signal?: AbortSignal }';

/**
 * Generate a single method for an operation.
 */
export const generateMethod = (
  op: ParsedOperation,
  config: CodegenConfig,
  generics: GenericsClassification,
): string => {
  const methodName = op.operationId;

  // Collect parameters by location
  const pathParams = op.parameters.filter((p) => p.in === 'path');
  const queryParams = op.parameters.filter((p) => p.in === 'query');
  const headerParams = op.parameters.filter((p) => p.in === 'header');
  const cookieParams = op.parameters.filter((p) => p.in === 'cookie');

  // Separate required vs optional header params
  const requiredHeaderParams = headerParams.filter((p) => p.required);
  const optionalHeaderParams = headerParams.filter((p) => !p.required);

  // Separate required vs optional cookie params
  const requiredCookieParams = cookieParams.filter((p) => p.required);
  const optionalCookieParams = cookieParams.filter((p) => !p.required);

  // Build method arguments
  const args: string[] = [];

  // Path parameters first (required)
  for (const param of pathParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    args.push(`${name}: ${type}`);
  }

  // Required header params (required scalar args, right after path params)
  for (const param of requiredHeaderParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = toSafeVarName(param.name);
    args.push(`${name}: ${type}`);
  }

  // Required cookie params
  for (const param of requiredCookieParams) {
    const type = param.schema ? getTypeFromSchema(param.schema, config, generics) : 'unknown';
    const name = toSafeVarName(param.name);
    args.push(`${name}: ${type}`);
  }

  const bodyType = op.resolvedBodyType ?? null;
  if (bodyType) {
    args.push(`body: ${bodyType}`);
  }

  // Query parameters (optional object)
  const paramsType = generateParamsType(op.parameters, config, generics);
  if (paramsType) {
    args.push(`params?: ${paramsType}`);
  }

  // Optional header params (optional object)
  if (optionalHeaderParams.length > 0) {
    const props = optionalHeaderParams.map((p) => {
      const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
      const key = formatPropertyName(p.name);
      return `${key}?: ${type}`;
    });
    args.push(`headerParams?: { ${props.join('; ')} }`);
  }

  // Optional cookie params (optional object)
  if (optionalCookieParams.length > 0) {
    const props = optionalCookieParams.map((p) => {
      const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
      const key = formatPropertyName(p.name);
      return `${key}?: ${type}`;
    });
    args.push(`cookieParams?: { ${props.join('; ')} }`);
  }

  // Per-request options (always last, always optional)
  args.push(`requestOptions?: ${REQUEST_OPTIONS_TYPE}`);

  // Build path with interpolation
  let pathExpr = op.path;
  for (const param of pathParams) {
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    pathExpr = pathExpr.replace(`{${param.name}}`, `\${${name}}`);
  }

  // Use template literal if path has parameters
  const pathString = pathParams.length > 0 ? `\`${pathExpr}\`` : `'${op.path}'`;

  // Build a simple-style serialization expression for a required positional param.
  // Arrays join with comma (the only style allowed on headers and cookies).
  const requiredParamValueExpr = (param: OpenAPIV3.ParameterObject): string => {
    const varName = toSafeVarName(param.name);
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
    return schema?.type === 'array'
      ? `${varName}.map(String).join(',')`
      : `String(${varName})`;
  };

  // Build a serialization expression for an optional param accessed via an object property.
  // Returns an expression that evaluates to a string when present and `undefined` when absent.
  const optionalParamValueExpr = (param: OpenAPIV3.ParameterObject, accessor: string): string => {
    const key = formatPropertyName(param.name);
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
    const present = `${accessor}?.[${key}] !== undefined`;
    if (schema?.type === 'array') {
      return `${present} ? (${accessor}[${key}] as unknown[]).map(String).join(',') : undefined`;
    }
    return `${present} ? String(${accessor}[${key}]) : undefined`;
  };

  // Build spec-declared headers object (header params → headers map)
  // Spec headers come before per-request headers; per-request overrides win.
  const specHeaderLines: string[] = [
    ...requiredHeaderParams.map((p) => `'${p.name}': ${requiredParamValueExpr(p)}`),
    ...optionalHeaderParams.map((p) => `'${p.name}': ${optionalParamValueExpr(p, 'headerParams')}`),
  ];

  // Build spec-declared Cookie header from cookie params
  const cookieLines: string[] = [
    ...requiredCookieParams.map((p) => `\`${p.name}=\${${requiredParamValueExpr(p)}}\``),
    ...optionalCookieParams.map((p) => {
      const key = formatPropertyName(p.name);
      const schema = p.schema as OpenAPIV3.SchemaObject | undefined;
      const valueExpr =
        schema?.type === 'array'
          ? `(cookieParams?.[${key}] as unknown[] | undefined)?.map(String).join(',')`
          : `cookieParams?.[${key}]`;
      return `cookieParams?.[${key}] !== undefined ? \`${p.name}=\${${valueExpr}}\` : ''`;
    }),
  ];

  // Check which query params need non-default serialization (pre-serialize at codegen time)
  const nonDefaultQueryParams = queryParams
    .map((p) => {
      const join = getQueryArrayJoin(p);
      return join !== null ? {param: p, join} : null;
    })
    .filter((x): x is {param: OpenAPIV3.ParameterObject; join: string} => x !== null);

  // Build request options
  const requestOpts: string[] = [];
  if (paramsType) {
    if (nonDefaultQueryParams.length > 0) {
      // Build a query expression that pre-serializes non-default array params
      const overrides = nonDefaultQueryParams.map(({param, join}) => {
        const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
        const joinLiteral = JSON.stringify(join);
        // The param may be optional; only override if it exists
        return `...(params?.${name} !== undefined ? { ${formatPropertyName(name)}: (params.${name} as unknown[]).map(String).join(${joinLiteral}) } : {})`;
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

  // Build headers expression — merge spec headers + cookie header + per-request headers
  if (specHeaderLines.length > 0 || cookieLines.length > 0) {
    const specHeadersObjEntries = specHeaderLines.join(', ');
    const specHeadersObj = specHeaderLines.length > 0 ? `{ ${specHeadersObjEntries} }` : '{}';

    let cookieHeaderExpr = '';
    if (cookieLines.length > 0) {
      // Filter out empty strings (from optional cookies that are absent)
      const cookieJoinExpr = `[${cookieLines.join(', ')}].filter(Boolean).join('; ')`;
      cookieHeaderExpr = `, 'Cookie': ${cookieJoinExpr} || undefined`;
    }

    requestOpts.push(`headers: { ...${specHeadersObj}${cookieHeaderExpr}, ...requestOptions?.headers }`);
  } else {
    requestOpts.push('headers: requestOptions?.headers');
  }
  requestOpts.push('signal: requestOptions?.signal');

  const optsArg = `, { ${requestOpts.join(', ')} }`;

  // Build JSDoc comment
  const jsDocLines: string[] = ['  /**'];

  // Add summary or description
  const mainDescription = op.summary ?? op.description;
  if (mainDescription) {
    jsDocLines.push(`   * ${mainDescription}`);
  }

  // Add @deprecated if operation is deprecated
  if (op.deprecated) {
    jsDocLines.push('   * @deprecated');
  }

  // Add @param tags for path parameters
  for (const param of pathParams) {
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(param.name) : param.name;
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${name}${desc}`);
    // Add @example for parameter — prefer examples[0] (OAS 3.1) over example (OAS 3.0)
    const paramAny = param as unknown as {example?: unknown; examples?: unknown[]};
    const paramExample =
      Array.isArray(paramAny.examples) && paramAny.examples.length > 0
        ? paramAny.examples[0]
        : paramAny.example;
    if (paramExample !== undefined) {
      jsDocLines.push(`   * @example ${JSON.stringify(paramExample)}`);
    }
  }

  // Add @param for body
  if (bodyType) {
    const bodyDesc = op.requestBody?.description ? ` - ${op.requestBody.description}` : '';
    jsDocLines.push(`   * @param body${bodyDesc}`);
  }

  // Add @param for query params
  if (paramsType && queryParams.length > 0) {
    jsDocLines.push('   * @param params - Query parameters');
  }

  // Add @param for required header params
  for (const param of requiredHeaderParams) {
    const varName = toSafeVarName(param.name);
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${varName}${desc}`);
  }

  // Add @param for required cookie params
  for (const param of requiredCookieParams) {
    const varName = toSafeVarName(param.name);
    const desc = param.description ? ` - ${param.description}` : '';
    jsDocLines.push(`   * @param ${varName}${desc}`);
  }

  // Add @param for optional header params object
  if (optionalHeaderParams.length > 0) {
    jsDocLines.push('   * @param headerParams - Optional header parameters');
  }

  // Add @param for optional cookie params object
  if (optionalCookieParams.length > 0) {
    jsDocLines.push('   * @param cookieParams - Optional cookie parameters');
  }

  // Add @param for requestOptions
  jsDocLines.push('   * @param requestOptions - Optional request configuration');

  // Add @returns
  if (op.responseType !== 'void') {
    jsDocLines.push(`   * @returns ${op.responseType}`);
  }

  jsDocLines.push('   */');

  // Build method
  const lines: string[] = [
    ...jsDocLines,
    `  async ${methodName}(${args.join(', ')}): Promise<${op.responseType}> {`,
    `    return this.request<${op.responseType}>('${op.method.toUpperCase()}', ${pathString}${optsArg});`,
    '  }',
  ];

  return lines.join('\n');
};
