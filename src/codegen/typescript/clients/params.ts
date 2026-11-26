import {isArraySchema} from '../../../parser/resolver.js';
import type {RawParameter} from '../../operations.js';
import type {CodegenConfig} from '../../../config/schema.js';
import {formatPropertyName} from '../types.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';

/** Generates the query-parameters object type for a method. */
export const generateParamsType = (
  params: RawParameter[],
  config: CodegenConfig,
  generics: GenericsClassification,
): string | null => {
  const queryParams = params.filter((p) => p.in === 'query');
  if (queryParams.length === 0) return null;

  // The key IS the wire name: base.ts writes these keys into the query string verbatim, so
  // casing it (propertyNameStyle governs *schema* properties, not wire names) would send
  // `?pageSize=` for a spec's `page-size`. Quoted when it isn't a valid identifier.
  const props = queryParams.map((p) => {
    const type = p.schema ? getTypeFromSchema(p.schema, config, generics) : 'unknown';
    const optional = p.required ? '' : '?';
    return `${formatPropertyName(p.name)}${optional}: ${type}`;
  });

  return `{ ${props.join('; ')} }`;
};

/**
 * The join separator for a non-default query array style; null for the OAS default (form + explode=true, no pre-serialization needed).
 * Throws at codegen time for unsupported styles.
 */
export const getQueryArrayJoin = (param: RawParameter): string | null => {
  // The resolved schema, so a `$ref` to a named array schema is read as the array it is.
  if (!isArraySchema(param.resolvedSchema)) return null;

  const style = (param as unknown as {style?: string}).style ?? 'form';
  const explode = (param as unknown as {explode?: boolean}).explode ?? true;

  if (style === 'form' && explode) {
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
