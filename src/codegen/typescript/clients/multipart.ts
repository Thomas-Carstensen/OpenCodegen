import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {resolveIfRef} from '../../../parser/resolver.js';
import type {GenericsClassification} from '../../generics.js';
import {getTypeFromSchema} from './type-resolution.js';

const CONTENT_TYPE_MULTIPART = 'multipart/form-data';

/** A multipart body as an inline object type, with each field's own type string so imports are collected from data, not from parsing `type`. */
export interface MultipartBodyType {
  type: string;
  fieldTypes: string[];
}

const UNSTRUCTURED_BODY: MultipartBodyType = {type: '{ [key: string]: unknown }', fieldTypes: []};

/**
 * Parses a multipart/form-data schema into an inline TypeScript object type; null if there's no multipart content.
 * Throws a codegen-time error if any property resolves to a nested object (FormData can't represent it).
 * Every schema-level $ref goes through `resolveIfRef`, so an unresolvable one surfaces `resolveRef`'s own error rather than degrading to `unknown`.
 */
export const getMultipartBodyType = (
  requestBody: OpenAPIV3.RequestBodyObject | undefined,
  operationId: string,
  config: CodegenConfig,
  generics: GenericsClassification,
  doc: OpenAPIV3.Document,
): MultipartBodyType | null => {
  if (!requestBody) return null;

  const content = requestBody.content;

  if (!content) return null;

  const multipartContent = content[CONTENT_TYPE_MULTIPART];
  if (!multipartContent) return null;

  const schema = multipartContent.schema;
  if (!schema) return UNSTRUCTURED_BODY;

  const resolvedSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, schema);

  if (!resolvedSchema.properties) {
    return UNSTRUCTURED_BODY;
  }

  const required = new Set<string>(resolvedSchema.required ?? []);
  const propParts: string[] = [];
  const fieldTypes: string[] = [];

  for (const [propName, propSchema] of Object.entries(resolvedSchema.properties)) {
    const resolvedPropSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, propSchema);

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

    let tsType: string;
    if (resolvedPropSchema.format === 'binary') {
      tsType = 'Blob';
    } else {
      tsType = getTypeFromSchema(resolvedPropSchema, config, generics);
    }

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
    fieldTypes.push(tsType);
  }

  if (propParts.length === 0) {
    return UNSTRUCTURED_BODY;
  }

  return {type: `{ ${propParts.join('; ')} }`, fieldTypes};
};
