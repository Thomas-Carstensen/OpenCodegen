import type {OpenAPIV3} from 'openapi-types';

/**
 * Narrow type for schemas that may use OAS 3.1 array-typed `type` field.
 * openapi-types declares `type` as a scalar string; we cast locally to handle both.
 */
interface SchemaWith31Type {
  type?: string | string[];
  nullable?: boolean;
}

/**
 * Check if a schema is nullable.
 * Handles both OAS 3.0 (`nullable: true`) and OAS 3.1 (`type` array containing "null").
 */
export const isNullable = (schema: OpenAPIV3.SchemaObject): boolean => {
  const s = schema as unknown as SchemaWith31Type;

  // OAS 3.0 form
  if (s.nullable === true) return true;

  // OAS 3.1 form: type is an array containing "null"
  if (Array.isArray(s.type) && s.type.includes('null')) return true;

  return false;
};

/**
 * Return the non-null type members of a schema's `type` field.
 * For a scalar type string, returns a single-element array with that string.
 * For an array type (OAS 3.1), filters out "null" and returns the rest.
 * Returns an empty array if `type` is not defined.
 */
export const getNonNullTypes = (schema: OpenAPIV3.SchemaObject): string[] => {
  const s = schema as unknown as SchemaWith31Type;

  if (!s.type) return [];

  if (Array.isArray(s.type)) {
    return s.type.filter((t) => t !== 'null');
  }

  return [s.type];
};

/**
 * Resolve a $ref pointer to its target in the document.
 * Only handles internal references (starting with #/).
 *
 * @param doc - The OpenAPI document
 * @param ref - The $ref string (e.g., "#/components/schemas/Pet")
 * @returns The resolved object
 */
export const resolveRef = <T>(doc: OpenAPIV3.Document, ref: string): T => {
  if (!ref.startsWith('#/')) {
    // Detect URL refs (http:// or https://)
    if (ref.startsWith('http://') || ref.startsWith('https://')) {
      throw new Error(
        `URL $ref not supported: ${ref}\n` +
          `  OpenCodegen currently only supports internal references (#/components/...).\n` +
          `  Consider inlining the referenced schema into your OpenAPI document.`
      );
    }

    // Detect external file refs (anything else without #/ prefix)
    throw new Error(
      `External file $ref not supported: ${ref}\n` +
        `  OpenCodegen currently only supports internal references (#/components/...).\n` +
        `  Consider merging your OpenAPI files into a single document.`
    );
  }

  const path = ref.slice(2).split('/'); // Remove "#/" and split
  let current: unknown = doc;

  for (const segment of path) {
    if (current === null || typeof current !== 'object') {
      throw new Error(`Invalid $ref path "${ref}": segment "${segment}" is not navigable.`);
    }
    current = (current as Record<string, unknown>)[segment];
  }

  if (current === undefined) {
    const schemaMatch = ref.match(/^#\/components\/schemas\/(.+)$/);
    if (schemaMatch) {
      throw new Error(
        `$ref not found: ${ref}\n` +
          `  Schema "${schemaMatch[1]}" is not defined under components.schemas. ` +
          `Check for typos or a missing schema definition.`,
      );
    }
    throw new Error(`$ref not found: ${ref}`);
  }

  return current as T;
};

/**
 * Check if an object is a reference object.
 */
export const isRef = (obj: unknown): obj is OpenAPIV3.ReferenceObject => {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    '$ref' in obj &&
    typeof (obj as Record<string, unknown>)['$ref'] === 'string'
  );
};

/**
 * Extract the schema name from a $ref string pointing to components/schemas.
 * Returns null if the ref does not match the expected pattern.
 *
 * @param ref - The $ref string (e.g., "#/components/schemas/Pet")
 * @returns The schema name (e.g., "Pet"), or null if not a schemas ref
 */
export const extractRefName = (ref: string): string | null => {
  const match = ref.match(/^#\/components\/schemas\/(.+)$/);
  return match ? match[1] : null;
};

/**
 * Resolve a value that might be a reference or a direct value.
 */
export const resolveIfRef = <T>(doc: OpenAPIV3.Document, value: T | OpenAPIV3.ReferenceObject): T => {
  if (isRef(value)) {
    return resolveRef<T>(doc, value.$ref);
  }
  return value;
};
