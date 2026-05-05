import type {CodegenConfig} from '../../config/schema.js';
import {enumValueToKey, formatEnumValue, toPascalCase} from './identifiers.js';

/**
 * Collected inline enum that needs to be generated.
 */
export interface InlineEnum {
  name: string;
  values: (string | number | null)[];
}

/**
 * Generate enum as constObject style.
 * null values are excluded from the const object but included in the type union.
 */
const generateConstObjectEnum = (name: string, values: (string | number | null)[]): string => {
  const hasNull = values.includes(null);
  const nonNullValues = values.filter((v): v is string | number => v !== null);
  const entries = nonNullValues.map((v) => `  ${enumValueToKey(v)}: ${formatEnumValue(v)}`).join(',\n');
  const constPart = `export const ${name} = {\n${entries},\n} as const;`;
  const typePart = hasNull
    ? `export type ${name} = typeof ${name}[keyof typeof ${name}] | null;`
    : `export type ${name} = typeof ${name}[keyof typeof ${name}];`;
  return `${constPart}\n\n${typePart}`;
};

/**
 * Generate enum as union type.
 */
const generateUnionEnum = (name: string, values: (string | number | null)[]): string => {
  const union = values.map((v) => (v === null ? 'null' : formatEnumValue(v))).join(' | ');
  return `export type ${name} = ${union};`;
};

/**
 * Generate enum as TypeScript enum.
 * null values are skipped with a warning (TS enums cannot have null members).
 */
const generateTsEnum = (name: string, values: (string | number | null)[]): string => {
  const hasNull = values.includes(null);
  if (hasNull) {
    console.warn(`Warning: ${name} enum contains null, which is not representable in a TypeScript enum. null member will be skipped.`);
  }
  const nonNullValues = values.filter((v): v is string | number => v !== null);
  const entries = nonNullValues.map((v) => `  ${enumValueToKey(v)} = ${formatEnumValue(v)}`).join(',\n');
  return `export enum ${name} {\n${entries},\n}`;
};

/**
 * Generate enum code based on config.
 */
export const generateEnum = (name: string, values: (string | number | null)[], config: CodegenConfig): string => {
  switch (config.enumType) {
    case 'constObject':
      return generateConstObjectEnum(name, values);
    case 'union':
      return generateUnionEnum(name, values);
    case 'enum':
      return generateTsEnum(name, values);
  }
};

// Re-export toPascalCase for use in other types/ modules that need it
export {toPascalCase};
