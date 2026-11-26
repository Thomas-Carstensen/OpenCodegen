import type {OpenAPIV3} from 'openapi-types';

/**
 * Narrow type for schemas that may use OAS 3.1 array-typed `type` field.
 * openapi-types declares `type` as a scalar string; we cast locally to handle both.
 */
interface SchemaWith31Type {
  type?: string | string[];
  nullable?: boolean;
}

/** Nullable per OAS 3.0 (`nullable: true`) or 3.1 (`type` array containing "null"). */
export const isNullable = (schema: OpenAPIV3.SchemaObject): boolean => {
  const s = schema as unknown as SchemaWith31Type;

  if (s.nullable === true) return true;
  if (Array.isArray(s.type) && s.type.includes('null')) return true;

  return false;
};

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** `{type: 'null'}`, or its type-array form. A `$ref` is never a null branch. */
export const isNullBranch = (schema: SchemaOrRef): boolean => {
  if (isRef(schema)) return false;
  const type = (schema as unknown as SchemaWith31Type).type;
  return Array.isArray(type) ? type.length > 0 && type.every((t) => t === 'null') : type === 'null';
};

/**
 * The branch of the ASP.NET nullable wrapper (`oneOf`/`anyOf`: `[{type: 'null'}, X]`, a `$ref` cannot carry a type
 * array, so this is how a nullable reference is written), or null when the schema is not that shape: exactly one
 * non-null branch next to at least one null branch. A union of several non-null branches is a real union.
 */
export const getNullableWrapperBranch = (schema: SchemaOrRef): SchemaOrRef | null => {
  if (isRef(schema)) return null;
  const variants = schema.oneOf ?? schema.anyOf;
  if (!variants || variants.length < 2) return null;
  const nonNull = variants.filter((variant) => !isNullBranch(variant));
  return nonNull.length === 1 && nonNull.length < variants.length ? nonNull[0]! : null;
};

/** Non-null members of a schema's `type` field (empty array if `type` is undefined). */
export const getNonNullTypes = (schema: OpenAPIV3.SchemaObject): string[] => {
  const s = schema as unknown as SchemaWith31Type;

  if (!s.type) return [];

  if (Array.isArray(s.type)) {
    return s.type.filter((t) => t !== 'null');
  }

  return [s.type];
};

/**
 * A copy of the schema with `type` replaced, for splitting an OAS 3.1 type array into one schema per member.
 * `openapi-types` models `type` as a closed set of scalars, so the one cast lives here and not at every call site.
 */
export const withType = (schema: OpenAPIV3.SchemaObject, type: string): OpenAPIV3.SchemaObject =>
  ({...schema, type}) as unknown as OpenAPIV3.SchemaObject;

/**
 * A `multipart/form-data` field FormData cannot hold: an object with declared properties. An object without a
 * `properties` list is not nested, and a binary `format` is a file.
 */
export const isNestedObjectSchema = (schema: OpenAPIV3.SchemaObject): boolean =>
  getNonNullTypes(schema).includes('object') && schema.format !== 'binary' && schema.properties !== undefined;

/** A JSON object node: not null, not an array. */
export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An array schema, in OAS 3.0 (`type: 'array'`) or 3.1 (`type: ['array', 'null']`) form. False for no schema. */
export const isArraySchema = (schema: OpenAPIV3.SchemaObject | undefined): boolean =>
  schema !== undefined && getNonNullTypes(schema).includes('array');

/** The two keys that decide whether an object is a dictionary, read from either a typed schema or a raw JSON node. */
interface ObjectShape {
  properties?: unknown;
  additionalProperties?: unknown;
}

/** Declares at least one property. An empty `properties: {}` declares none. */
export const hasFixedProperties = (schema: ObjectShape): boolean =>
  typeof schema.properties === 'object' && schema.properties !== null && Object.keys(schema.properties).length > 0;

/** `additionalProperties` is `true` or a schema; absent and `false` both mean no extra keys. */
export const hasAdditionalProperties = (schema: ObjectShape): boolean =>
  schema.additionalProperties !== undefined && schema.additionalProperties !== false;

/** A dictionary: extra keys and no fixed properties. */
export const isPureDictionary = (schema: ObjectShape): boolean =>
  !hasFixedProperties(schema) && hasAdditionalProperties(schema);

/**
 * Resolve a $ref pointer to its target. Only internal `#/...` references are
 * supported - external file refs and URL refs throw.
 */
export const resolveRef = <T>(doc: OpenAPIV3.Document, ref: string): T => {
  if (!ref.startsWith('#/')) {
    if (ref.startsWith('http://') || ref.startsWith('https://')) {
      throw new Error(
        `URL $ref not supported: ${ref}\n` +
          `  OpenCodegen currently only supports internal references (#/components/...).\n` +
          `  Consider inlining the referenced schema into your OpenAPI document.`
      );
    }

    throw new Error(
      `External file $ref not supported: ${ref}\n` +
        `  OpenCodegen currently only supports internal references (#/components/...).\n` +
        `  Consider merging your OpenAPI files into a single document.`
    );
  }

  const path = ref.slice(2).split('/');
  let current: unknown = doc;

  for (const segment of path) {
    if (current === null || typeof current !== 'object') {
      throw new Error(`Invalid $ref path "${ref}": segment "${segment}" is not navigable.`);
    }
    current = (current as Record<string, unknown>)[segment];
  }

  if (current === undefined) {
    const schemaName = extractRefName(ref);
    if (schemaName) {
      throw new Error(
        `$ref not found: ${ref}\n` +
          `  Schema "${schemaName}" is not defined under components.schemas. ` +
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

const SCHEMA_REF_PREFIX = '#/components/schemas/';

/** The `$ref` string of a `components.schemas` entry; the inverse of `extractRefName`. */
export const schemaRef = (name: string): string => `${SCHEMA_REF_PREFIX}${name}`;

/** Schema name from a `#/components/schemas/...` $ref, or null if it doesn't match. */
export const extractRefName = (ref: string): string | null =>
  ref.startsWith(SCHEMA_REF_PREFIX) && ref.length > SCHEMA_REF_PREFIX.length ? ref.slice(SCHEMA_REF_PREFIX.length) : null;

/**
 * Resolve a value that might be a reference or a direct value.
 */
export const resolveIfRef = <T>(doc: OpenAPIV3.Document, value: T | OpenAPIV3.ReferenceObject): T => {
  if (isRef(value)) {
    return resolveRef<T>(doc, value.$ref);
  }
  return value;
};

/** Whether a schema can be null, and the schema its type comes from once the nullability is taken out. */
export interface NullableUnwrap {
  nullable: boolean;
  /** The schema as given, or the one non-null branch of an ASP.NET nullable wrapper. */
  effective: SchemaOrRef;
}

/**
 * The one reading of nullability for both generators: `nullable: true`, a 3.1 `type` array holding `"null"`, or the
 * ASP.NET wrapper (`oneOf`/`anyOf`: `[{type: 'null'}, X]`). A `$ref` is looked through, so a reference to a named
 * nullable schema or a named wrapper is as nullable as the schema it points at.
 */
export const unwrapNullable = (schema: SchemaOrRef, doc: OpenAPIV3.Document): NullableUnwrap => {
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(doc, schema);
  if (isNullable(resolved)) return {nullable: true, effective: schema};

  const wrapped = getNullableWrapperBranch(resolved);
  if (wrapped) return {nullable: true, effective: wrapped};

  return {nullable: false, effective: schema};
};
