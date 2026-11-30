import type {CodegenConfig} from '../../../config/schema.js';
import {assertEnumVarNamesAreIdentifiers} from '../../schema-extensions.js';
import {uniqueMemberNames} from '../../naming.js';
import {enumValueToKey, formatEnumValue, isPlainIdentifier, toPascalCase} from './identifiers.js';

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

/** A non-null enum value with its index in the declared `enum` array, which `x-enum-varnames` is aligned to. */
interface IndexedValue {
  v: string | number;
  i: number;
}

const nonNullValues = (values: (string | number | null)[]): IndexedValue[] =>
  values.map((v, i) => ({v, i})).filter((x): x is IndexedValue => x.v !== null);

/**
 * The key of each value, in order: from `varNames` when provided (used as written), else by the shared member rule
 * (`enumValueToKey`). Two values that become one key (`a b`, `a-b`, `a_b`; `d`, `D`) are told apart, the later in
 * value order taking `_2`, `_3`, with one warning.
 */
const keysFor = (name: string, indexed: IndexedValue[], varNames?: string[]): string[] => {
  if (varNames) return indexed.map(({i}) => varNames[i]!);
  const {names, renamed} = uniqueMemberNames(
    indexed.map(({v}) => ({wireName: String(v), name: enumValueToKey(v)})),
    '_',
  );
  if (renamed.length > 0) {
    const listed = renamed.map((member) => `${JSON.stringify(member.wireName)} -> ${member.name}`).join(', ');
    console.warn(`Warning: values of enum '${name}' become the same key, so a numeral suffix was added: ${listed}.`);
  }
  return names;
};

/**
 * Generate enum as constObject style.
 * null values are excluded from the const object but included in the type union.
 */
const generateConstObjectEnum = (
  name: string,
  values: (string | number | null)[],
  openEnums: boolean,
  varNames?: string[],
): string => {
  const hasNull = values.includes(null);
  const indexed = nonNullValues(values);
  const keys = keysFor(name, indexed, varNames);
  const entries = indexed.map(({v}, k) => `  ${keys[k]}: ${formatEnumValue(v)}`).join(',\n');
  const constPart = `export const ${name} = {\n${entries},\n} as const;`;
  const members = [`typeof ${name}[keyof typeof ${name}]`, ...openMembers(values, openEnums), ...(hasNull ? ['null'] : [])];
  return `${constPart}\n\nexport type ${name} = ${members.join(' | ')};`;
};

/** Generates enum as a union type — varNames are ignored, since a value-only union has no place for names. */
const generateUnionEnum = (name: string, values: (string | number | null)[], openEnums: boolean): string => {
  const literals = values.map((v) => (v === null ? 'null' : formatEnumValue(v)));
  return `export type ${name} = ${[...literals, ...openMembers(values, openEnums)].join(' | ')};`;
};

/**
 * The members that widen an open enum's type to every value of its kind. `(string & {})` rather than `string`, which
 * would absorb the declared literals and lose their autocompletion. Empty for a closed enum.
 */
const openMembers = (values: (string | number | null)[], openEnums: boolean): string[] => {
  if (!openEnums) return [];
  const members: string[] = [];
  if (values.some((v) => typeof v === 'string')) members.push('(string & {})');
  if (values.some((v) => typeof v === 'number')) members.push('(number & {})');
  return members;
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
  const indexed = nonNullValues(values);
  const keys = keysFor(name, indexed, varNames);
  const entries = indexed.map(({v}, k) => `  ${keys[k]} = ${formatEnumValue(v)}`).join(',\n');
  return `export enum ${name} {\n${entries},\n}`;
};

/**
 * Generates enum code per `config.enumType`. `varNames` (from `x-enum-varnames`) is used by `constObject`/`enum`,
 * ignored by `union`, and must hold plain identifiers in every style, since it is a contract with the spec's producer.
 * `openEnums` widens the `constObject` and `union` types; the loader refuses it beside `enum`, a closed declaration.
 */
export const generateEnum = (
  name: string,
  values: (string | number | null)[],
  config: CodegenConfig,
  varNames?: string[],
): string => {
  if (varNames) assertEnumVarNamesAreIdentifiers(varNames, name, 'TypeScript', isPlainIdentifier);
  switch (config.enumType) {
    case 'constObject':
      return generateConstObjectEnum(name, values, config.openEnums === true, varNames);
    case 'union':
      return generateUnionEnum(name, values, config.openEnums === true);
    case 'enum':
      return generateTsEnum(name, values, varNames);
  }
};

export {toPascalCase};
