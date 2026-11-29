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
  /** The `Parent.property` the enum was synthesized from, for collision errors and to tell a re-resolution from a clash. */
  location: string;
}

/** Pairs a value with its identifier key — from `varNames` when provided, else derived via `enumValueToKey`. */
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

/** Generates enum as a union type — varNames are ignored, since a value-only union has no place for names. */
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

/** Generates enum code per `config.enumType`. `varNames` (from `x-enum-varnames`) is used by `constObject`/`enum`, ignored by `union`. */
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

export {toPascalCase};
