import type {OpenAPIV3} from 'openapi-types';

/**
 * Language-neutral readers for OpenAPI schema extensions and OAS 3.1 keywords that
 * `openapi-types`' `OpenAPIV3.SchemaObject` does not declare.
 *
 * Both generators consume these: the values they read are properties of the OpenAPI
 * document, not of any target language, so forking the interpretation between languages
 * would let the two drift apart on what the same spec means.
 */

/**
 * Read and validate `x-enum-varnames` (the OpenAPI Generator convention) for an enum
 * schema, returning the member identifiers or `undefined` when the extension is absent.
 *
 * This is a backend contract — it is paired with a schema transformer on the API side
 * (see the root `CLAUDE.md`) — so the validation lives here, in one place, for both
 * languages. There is deliberately no fallback alias (`x-enumNames`/`x-ms-enum` are not
 * recognized) and no silent recovery: a malformed or misaligned array throws.
 */
export const readEnumVarNames = (
  schemaObj: OpenAPIV3.SchemaObject,
  enumName: string,
  enumLength: number,
): string[] | undefined => {
  // `x-enum-varnames` is a vendor extension `openapi-types` doesn't declare. The cast is
  // localized here, in the one place that reads it, rather than repeated at each call
  // site — the same "local cast for undeclared OAS fields" pattern used for OAS 3.1
  // keywords elsewhere in this directory.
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
