import type {OpenAPIV3} from 'openapi-types';
import {extractRefName} from '../parser/resolver.js';

// Language-neutral readers for schema extensions and OAS 3.1 keywords `openapi-types`
// doesn't declare. Shared so the two generators can't drift on what a spec means.

const NUMERIC_FORMATS = new Set(['int32', 'int64', 'double', 'float', 'decimal']);

/**
 * ASP.NET's quoted-number shape — `type: ["number"|"integer", "string"]` — means "may arrive quoted", not a union. Returns the numeric member, or `null` otherwise.
 * A numeric `format` is required as corroboration, since a non-.NET spec could genuinely mean "number or string".
 * A `pattern` does not count: in JSON Schema it constrains only the string member, which is exactly what a real union looks like.
 */
export const numericStringPairType = (schema: {type?: unknown; format?: unknown}): 'number' | 'integer' | null => {
  if (!Array.isArray(schema.type)) return null;

  const nonNull = schema.type.filter((t) => t !== 'null');
  if (nonNull.length !== 2 || !nonNull.includes('string')) return null;

  const numeric = nonNull.find((t) => t === 'number' || t === 'integer');
  if (numeric !== 'number' && numeric !== 'integer') return null;

  const corroborated = typeof schema.format === 'string' && NUMERIC_FORMATS.has(schema.format);
  return corroborated ? numeric : null;
};

const DICTIONARY_KEY_EXTENSION = 'x-dictionary-key';

/**
 * The component name of a dictionary's key enum from `x-dictionary-key`, or `undefined` when
 * absent. A backend contract like `x-enum-varnames`: the value must be a reference string
 * (`#/components/schemas/Name`), anything else throws naming `location`. Whether the target is a
 * usable key enum is checked once per run by `resolveDictionaryKeys`, not here.
 */
export const readDictionaryKeyEnum = (schema: object, location: string): string | undefined => {
  if (!(DICTIONARY_KEY_EXTENSION in schema)) return undefined;
  const raw = schema[DICTIONARY_KEY_EXTENSION];
  const name = typeof raw === 'string' ? extractRefName(raw) : null;
  if (!name) {
    throw new Error(
      `Dictionary at '${location}': '${DICTIONARY_KEY_EXTENSION}' must be a reference string of the form ` +
        `"#/components/schemas/Name", got ${JSON.stringify(raw)}.`,
    );
  }
  return name;
};

/**
 * Enum member names from `x-enum-varnames`, or `undefined` when absent. A backend contract
 * (paired with an API-side schema transformer), so no fallback alias and no silent recovery:
 * a malformed or misaligned array throws.
 */
export const readEnumVarNames = (
  schemaObj: OpenAPIV3.SchemaObject,
  enumName: string,
  enumLength: number,
): string[] | undefined => {
  const raw = (schemaObj as unknown as {'x-enum-varnames'?: unknown})['x-enum-varnames'];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.every((v): v is string => typeof v === 'string')) {
    throw new Error(
      `Schema '${enumName}': 'x-enum-varnames' must be an array of strings, got ${JSON.stringify(raw)}`,
    );
  }
  if (raw.length !== enumLength) {
    throw new Error(
      `Schema '${enumName}': 'x-enum-varnames' length (${raw.length}) does not match 'enum' length (${enumLength}). The arrays must be positionally aligned.`,
    );
  }
  return raw;
};

/**
 * Throws naming the first `x-enum-varnames` entry that is not a plain identifier in the target
 * language. The entries are emitted verbatim as member names: sanitising them could merge two
 * names, and spec text is never written into code unchecked.
 */
export const assertEnumVarNamesAreIdentifiers = (
  varNames: string[],
  enumName: string,
  language: string,
  isIdentifier: (name: string) => boolean,
): void => {
  const invalid = varNames.find((name) => !isIdentifier(name));
  if (invalid === undefined) return;
  throw new Error(
    `Schema '${enumName}': the 'x-enum-varnames' entry ${JSON.stringify(invalid)} is not a valid ${language} identifier ` +
      `(or is a reserved word). Each entry becomes an enum member name as written, so fix it in the spec.`,
  );
};
