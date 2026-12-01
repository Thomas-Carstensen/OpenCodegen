import {extractRefName, isPlainObject, type Schema31} from '../parser/resolver.js';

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

/**
 * The extensions that name a dictionary's key enum, in precedence order: ours, a reference string, then NSwag's
 * `x-dictionaryKey`, a `{$ref}` object. Ours wins when a schema carries both.
 */
const DICTIONARY_KEY_EXTENSIONS = ['x-dictionary-key', 'x-dictionaryKey'] as const;

export type DictionaryKeyExtension = (typeof DICTIONARY_KEY_EXTENSIONS)[number];

/** The dictionary-key extension a schema carries, ours before NSwag's, or `undefined` when it carries neither. */
export const dictionaryKeyExtensionOf = (schema: object): DictionaryKeyExtension | undefined =>
  DICTIONARY_KEY_EXTENSIONS.find((extension) => extension in schema);

/** Where swagger2openapi may leave an NSwag `x-dictionaryKey` pointing, since it does not own the extension. */
const SWAGGER2_DEFINITIONS_PREFIX = '#/definitions/';

/** A reference to a schema, with Swagger 2.0's `#/definitions/X` read as the component it became. */
const componentNameOf = (ref: string): string | null =>
  extractRefName(
    ref.startsWith(SWAGGER2_DEFINITIONS_PREFIX)
      ? `#/components/schemas/${ref.slice(SWAGGER2_DEFINITIONS_PREFIX.length)}`
      : ref,
  );

/** Our `x-dictionary-key`: a reference string, never a `{$ref}` object, which a bundler may dereference. */
const readDictionaryKeyString = (raw: unknown, location: string): string => {
  const name = typeof raw === 'string' ? extractRefName(raw) : null;
  if (!name) {
    throw new Error(
      `Dictionary at '${location}': 'x-dictionary-key' must be a reference string of the form ` +
        `"#/components/schemas/Name", got ${JSON.stringify(raw)}.`,
    );
  }
  return name;
};

/**
 * NSwag's `x-dictionaryKey`: a `{$ref}` object. When a dereferencing step has replaced the reference with the enum
 * itself, the enum has no name a key type could be written as, so this stops rather than guess one.
 */
const readNswagDictionaryKey = (raw: unknown, location: string): string => {
  const fail = (reason: string): Error => new Error(`Dictionary at '${location}': 'x-dictionaryKey' ${reason}`);
  if (!isPlainObject(raw)) {
    throw fail(`must be an object {"$ref": "#/components/schemas/Name"}, got ${JSON.stringify(raw)}.`);
  }
  const ref = raw['$ref'];
  if (ref === undefined) {
    throw fail(
      'holds an inline schema instead of a $ref, so the key enum has no name. Keep the reference in the spec (a ' +
        'bundling or dereferencing step may have replaced it), or use "x-dictionary-key": "#/components/schemas/Name".',
    );
  }
  const name = typeof ref === 'string' ? componentNameOf(ref) : null;
  if (!name) throw fail(`must reference "#/components/schemas/Name", got ${JSON.stringify(ref)}.`);
  return name;
};

/**
 * The component name of a dictionary's key enum from `x-dictionary-key` or NSwag's `x-dictionaryKey`, or `undefined`
 * when the schema carries neither. A malformed value throws naming `location`. Whether the target is a usable key
 * enum is checked once per run by `resolveDictionaryKeys`, not here.
 */
export const readDictionaryKeyEnum = (schema: object, location: string): string | undefined => {
  const extension = dictionaryKeyExtensionOf(schema);
  if (extension === undefined || !isPlainObject(schema)) return undefined;
  const raw = schema[extension];
  return extension === 'x-dictionary-key' ? readDictionaryKeyString(raw, location) : readNswagDictionaryKey(raw, location);
};

/** The extensions that name enum members, in precedence order: `x-enum-varnames`, then NSwag's `x-enumNames`. */
const ENUM_NAME_EXTENSIONS = ['x-enum-varnames', 'x-enumNames'] as const;

/** The enum-name extension a schema carries with its value, `x-enum-varnames` before `x-enumNames`. */
const enumNamesEntry = (schema: Schema31): {extension: string; raw: unknown} | undefined => {
  const extension = ENUM_NAME_EXTENSIONS.find((key) => schema[key] !== undefined);
  return extension === undefined ? undefined : {extension, raw: schema[extension]};
};

/** The unvalidated value of the enum-name extension that applies to a schema, for comparing two enums. */
export const declaredEnumNames = (schema: Schema31): unknown => enumNamesEntry(schema)?.raw;

/**
 * Enum member names from `x-enum-varnames`, or NSwag's `x-enumNames` when that is absent, or `undefined` when the
 * schema carries neither. A backend contract (paired with an API-side schema transformer), so no silent recovery:
 * a malformed or misaligned array throws, naming the extension it read.
 */
export const readEnumVarNames = (schemaObj: Schema31, enumName: string, enumLength: number): string[] | undefined => {
  const entry = enumNamesEntry(schemaObj);
  if (entry === undefined) return undefined;
  const {extension, raw} = entry;
  if (!Array.isArray(raw) || !raw.every((v): v is string => typeof v === 'string')) {
    throw new Error(`Schema '${enumName}': '${extension}' must be an array of strings, got ${JSON.stringify(raw)}`);
  }
  if (raw.length !== enumLength) {
    throw new Error(
      `Schema '${enumName}': '${extension}' length (${raw.length}) does not match 'enum' length (${enumLength}). The arrays must be positionally aligned.`,
    );
  }
  return raw;
};

/**
 * Throws naming the first enum member name (from `x-enum-varnames` or `x-enumNames`) that is not a plain identifier
 * in the target language. The names are emitted verbatim: sanitising them could merge two, and spec text is never
 * written into code unchecked.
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
    `Schema '${enumName}': the enum member name ${JSON.stringify(invalid)} (from 'x-enum-varnames' or 'x-enumNames') ` +
      `is not a valid ${language} identifier (or is a reserved word). Each name is used as written, so fix it in the spec.`,
  );
};
