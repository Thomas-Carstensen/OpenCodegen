import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../config/schema.js';
import {isRef, extractRefName} from '../../parser/resolver.js';
import type {GenericsClassification} from '../generics.js';
import {getTypeFromSchema} from './type-resolution.js';

const CONTENT_TYPE_MULTIPART = 'multipart/form-data';

/**
 * Parse a multipart/form-data schema into an inline TypeScript object type.
 * Throws a codegen-time error if any property resolves to a nested object.
 * Returns null if there is no multipart/form-data content.
 */
export const getMultipartBodyType = (
  requestBody: OpenAPIV3.RequestBodyObject | OpenAPIV3.ReferenceObject | undefined,
  operationId: string,
  config: CodegenConfig,
  generics: GenericsClassification,
  doc: OpenAPIV3.Document,
): string | null => {
  if (!requestBody || isRef(requestBody)) return null;

  const bodyObj = requestBody as OpenAPIV3.RequestBodyObject;
  const content = bodyObj.content;

  if (!content) return null;

  const multipartContent = content[CONTENT_TYPE_MULTIPART];
  if (!multipartContent) return null;

  const schema = multipartContent.schema;
  if (!schema) return '{ [key: string]: unknown }';

  // Resolve $ref if needed
  let resolvedSchema: OpenAPIV3.SchemaObject;
  if (isRef(schema)) {
    const refName = extractRefName((schema as OpenAPIV3.ReferenceObject).$ref);
    const componentSchema = doc.components?.schemas?.[refName ?? ''];
    if (!componentSchema || isRef(componentSchema)) {
      return '{ [key: string]: unknown }';
    }
    resolvedSchema = componentSchema as OpenAPIV3.SchemaObject;
  } else {
    resolvedSchema = schema as OpenAPIV3.SchemaObject;
  }

  if (!resolvedSchema.properties) {
    return '{ [key: string]: unknown }';
  }

  const required = new Set<string>(resolvedSchema.required ?? []);
  const propParts: string[] = [];

  for (const [propName, propSchema] of Object.entries(resolvedSchema.properties)) {
    // Resolve $ref for property
    let resolvedPropSchema: OpenAPIV3.SchemaObject;
    if (isRef(propSchema)) {
      const refName = extractRefName((propSchema as OpenAPIV3.ReferenceObject).$ref);
      const componentSchema = doc.components?.schemas?.[refName ?? ''];
      if (!componentSchema || isRef(componentSchema)) {
        // Unknown ref — treat as unknown
        const opt = required.has(propName) ? '' : '?';
        propParts.push(`${propName}${opt}: unknown`);
        continue;
      }
      resolvedPropSchema = componentSchema as OpenAPIV3.SchemaObject;
    } else {
      resolvedPropSchema = propSchema as OpenAPIV3.SchemaObject;
    }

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
      const items = resolvedPropSchema.items;
      let resolvedItems: OpenAPIV3.SchemaObject;
      if (isRef(items)) {
        const refName = extractRefName((items as OpenAPIV3.ReferenceObject).$ref);
        const componentSchema = doc.components?.schemas?.[refName ?? ''];
        if (!componentSchema || isRef(componentSchema)) {
          resolvedItems = {} as OpenAPIV3.SchemaObject;
        } else {
          resolvedItems = componentSchema as OpenAPIV3.SchemaObject;
        }
      } else {
        resolvedItems = items as OpenAPIV3.SchemaObject;
      }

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
