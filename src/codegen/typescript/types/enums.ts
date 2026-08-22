import type {CodegenConfig} from '../../../config/schema.js';
import {enumValueToKey, formatEnumValue, toPascalCase} from './identifiers.js';

/**
 * Collected inline enum that needs to be generated.
 * `varNames`, when present, supplies member identifiers (from `x-enum-varnames`)
 * positionally aligned with `values`. Lengths must match.
 */
export interface InlineEnum {
  name: string;
  values: (string | number | null)[];
  varNames?: string[];
}

/**
 * Pair each value with its identifier key. When varNames is provided, names come
 * from the spec; otherwise we derive a key from the value via enumValueToKey.
 * null values get key 'Null' when paired with varNames (only used by callers that
 * filter null first — kept defensive here).
 */
const keyFor = (value: string | number | null, index: number, varNames?: string[]): string => {
  if (varNames) return varNames[index]!;
  if (value === null) return 'Null';
  return enumValueToKey(value);
};

/**
 * Generate enum as constObject style.
 * null values are excluded from the const object but included in the type union.
 */
const generateConstObjectEnum = (
  name: string,
  values: (string | number | null)[],
  varNames?: string[],
): string => {
  const hasNull = values.includes(null);
  const indexed = values.map((v, i) => ({v, i})).filter((x): x is {v: string | number; i: number} => x.v !== null);
  const entries = indexed.map(({v, i}) => `  ${keyFor(v, i, varNames)}: ${formatEnumValue(v)}`).join(',\n');
  const constPart = `export const ${name} = {\n${entries},\n} as const;`;
  const typePart = hasNull
    ? `export type ${name} = typeof ${name}[keyof typeof ${name}] | null;`
    : `export type ${name} = typeof ${name}[keyof typeof ${name}];`;
  return `${constPart}\n\n${typePart}`;
};

/**
 * Generate enum as union type.
 * Note: union style emits only value literals — varNames have no representation here
 * and are intentionally ignored (the names cannot survive into a value-only union).
 */
const generateUnionEnum = (name: string, values: (string | number | null)[]): string => {
  const union = values.map((v) => (v === null ? 'null' : formatEnumValue(v))).join(' | ');
  return `export type ${name} = ${union};`;
};

/**
 * Generate enum as TypeScript enum.
 * null values are skipped with a warning (TS enums cannot have null members).
 */
const generateTsEnum = (
  name: string,
  values: (string | number | null)[],
  varNames?: string[],
): string => {
  const hasNull = values.includes(null);
  if (hasNull) {
    console.warn(`Warning: ${name} enum contains null, which is not representable in a TypeScript enum. null member will be skipped.`);
  }
  const indexed = values.map((v, i) => ({v, i})).filter((x): x is {v: string | number; i: number} => x.v !== null);
  const entries = indexed.map(({v, i}) => `  ${keyFor(v, i, varNames)} = ${formatEnumValue(v)}`).join(',\n');
  return `export enum ${name} {\n${entries},\n}`;
};

/**
 * Generate enum code based on config.
 *
 * @param varNames Optional member identifiers from `x-enum-varnames`, positionally
 *   aligned with `values`. Used by `constObject` and `enum` styles; ignored by `union`.
 */
export const generateEnum = (
  name: string,
  values: (string | number | null)[],
  config: CodegenConfig,
  varNames?: string[],
): string => {
  switch (config.enumType) {
    case 'constObject':
      return generateConstObjectEnum(name, values, varNames);
    case 'union':
      return generateUnionEnum(name, values);
    case 'enum':
      return generateTsEnum(name, values, varNames);
  }
};

// Re-export toPascalCase for use in other types/ modules that need it
export {toPascalCase};
