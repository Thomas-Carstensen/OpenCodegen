import {getNonNullTypes} from '../../../parser/resolver.js';
import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';

/**
 * Generate parameter type for a method.
 */
export const generateParamsType = (
  params: OpenAPIV3.ParameterObject[],
  config: CodegenConfig,
  generics: GenericsClassification,
): string | null => {
  const queryParams = params.filter((p) => p.in === 'query');
  if (queryParams.length === 0) return null;

  const props = queryParams.map((p) => {
    const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
    const name = config.propertyNameStyle === 'camelCase' ? toCamelCase(p.name) : p.name;
    const optional = p.required ? '' : '?';
    return `${name}${optional}: ${type}`;
  });

  return `{ ${props.join('; ')} }`;
};

/**
 * Determine the join separator for a non-default query array style.
 * Returns null when the param uses the OAS default (form + explode=true) — no pre-serialization needed.
 * Throws at codegen time for unsupported styles.
 */
export const getQueryArrayJoin = (param: OpenAPIV3.ParameterObject): string | null => {
  const schema = param.schema as OpenAPIV3.SchemaObject | undefined;
  // `getNonNullTypes`, not `schema.type === 'array'`: OAS 3.1 writes a nullable array as
  // `type: ['array', 'null']`, and the bare comparison missed it — the param fell through
  // to the scalar path, silently dropping its declared `style` (and skipping the
  // `deepObject` rejection) instead of pre-joining with the right separator.
  if (!schema || !getNonNullTypes(schema).includes('array')) return null;

  // OAS defaults: style=form, explode=true
  const style = (param as unknown as {style?: string}).style ?? 'form';
  const explode = (param as unknown as {explode?: boolean}).explode ?? true;

  if (style === 'form' && explode) {
    // Default — runtime handles via append(); no pre-serialization needed
    return null;
  }

  if (style === 'form' && !explode) {
    return ',';
  }

  if (style === 'spaceDelimited') {
    return ' ';
  }

  if (style === 'pipeDelimited') {
    return '|';
  }

  if (style === 'deepObject') {
    throw new Error(
      `Query parameter "${param.name}" uses deepObject style.\n` +
        `  OpenCodegen does not support deepObject style yet. ` +
        `Please file an issue if you need this.`,
    );
  }

  throw new Error(
    `Query parameter "${param.name}" uses unrecognized style "${style}".\n` +
      `  OpenCodegen does not support this style. ` +
      `Please file an issue if you need this.`,
  );
};
