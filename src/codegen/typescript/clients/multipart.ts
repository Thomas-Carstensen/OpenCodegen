import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {resolveIfRef} from '../../../parser/resolver.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';

const CONTENT_TYPE_MULTIPART = 'multipart/form-data';

/**
 * Parse a multipart/form-data schema into an inline TypeScript object type.
 * Throws a codegen-time error if any property resolves to a nested object.
 * Returns null if there is no multipart/form-data content.
 *
 * `requestBody` is always pre-resolved by the shared `walkOperations` (internal `$ref`
 * request bodies are resolved there) — this never sees a `ReferenceObject`. Every
 * *schema*-level `$ref` below (the body schema itself, a property, an array's items)
 * goes through `resolveIfRef`, so an unresolvable ref surfaces `resolveRef`'s own error
 * rather than silently degrading to `unknown`.
 */
export const getMultipartBodyType = (
  requestBody: OpenAPIV3.RequestBodyObject | undefined,
  operationId: string,
  config: CodegenConfig,
  generics: GenericsClassification,
  doc: OpenAPIV3.Document,
): string | null => {
  if (!requestBody) return null;

  const content = requestBody.content;

  if (!content) return null;

  const multipartContent = content[CONTENT_TYPE_MULTIPART];
  if (!multipartContent) return null;

  const schema = multipartContent.schema;
  if (!schema) return '{ [key: string]: unknown }';

  const resolvedSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, schema);

  if (!resolvedSchema.properties) {
    return '{ [key: string]: unknown }';
  }

  const required = new Set<string>(resolvedSchema.required ?? []);
  const propParts: string[] = [];

  for (const [propName, propSchema] of Object.entries(resolvedSchema.properties)) {
    const resolvedPropSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, propSchema);

    // Detect nested objects (non-binary, non-Date objects with properties)
    if (
      resolvedPropSchema.type === 'object' &&
      resolvedPropSchema.format !== 'binary' &&
      resolvedPropSchema.properties
    ) {
      throw new Error(
        `Multipart upload endpoint ${operationId} has nested object property '${propName}'.\n` +
          `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
      );
    }

    // Map binary format to Blob
    let tsType: string;
    if (resolvedPropSchema.format === 'binary') {
      tsType = 'Blob';
    } else {
      tsType = getTypeFromSchema(resolvedPropSchema, config, generics);
    }

    // Handle array items — check each item for nested objects
    if (resolvedPropSchema.type === 'array' && resolvedPropSchema.items) {
      const resolvedItems = resolveIfRef<OpenAPIV3.SchemaObject>(doc, resolvedPropSchema.items);

      if (resolvedItems.type === 'object' && resolvedItems.format !== 'binary' && resolvedItems.properties) {
        throw new Error(
          `Multipart upload endpoint ${operationId} has nested object property '${propName}' (array of objects).\n` +
            `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
        );
      }

      const itemType = resolvedItems.format === 'binary' ? 'Blob' : getTypeFromSchema(resolvedItems, config, generics);
      tsType = `${itemType}[]`;
    }

    const opt = required.has(propName) ? '' : '?';
    propParts.push(`${propName}${opt}: ${tsType}`);
  }

  if (propParts.length === 0) {
    return '{ [key: string]: unknown }';
  }

  return `{ ${propParts.join('; ')} }`;
};
