import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../config/schema.js';
import {getNonNullTypes, resolveIfRef} from '../../../parser/resolver.js';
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

  // `getNonNullTypes` rather than `type === 'array'`: OAS 3.1 writes a nullable array as `type: ['array', 'null']`.
  const arrayItemsOf = (schema: OpenAPIV3.SchemaObject): OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined =>
    getNonNullTypes(schema).includes('array') ? (schema as OpenAPIV3.ArraySchemaObject).items : undefined;

  // Objects without a `properties` list are not nested objects, so they stay unflagged.
  const isNestedObject = (schema: OpenAPIV3.SchemaObject): boolean =>
    getNonNullTypes(schema).includes('object') && schema.format !== 'binary' && schema.properties !== undefined;

  // A field that is a `$ref` keeps its name (an enum stays the enum, not its `string`); `fieldTypeOf` is that rule.
  const fieldTypeOf = (field: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject): string => {
    const resolvedField = resolveIfRef<OpenAPIV3.SchemaObject>(doc, field);
    return resolvedField.format === 'binary' ? 'Blob' : getTypeFromSchema(field, config, generics);
  };

  for (const [propName, propSchema] of Object.entries(resolvedSchema.properties)) {
    const resolvedPropSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, propSchema);

    if (isNestedObject(resolvedPropSchema)) {
      throw new Error(
        `Multipart upload endpoint ${operationId} has nested object property '${propName}'.
` +
          `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
      );
    }

    let tsType = fieldTypeOf(propSchema);

    const items = arrayItemsOf(resolvedPropSchema);
    if (items) {
      const resolvedItems = resolveIfRef<OpenAPIV3.SchemaObject>(doc, items);

      if (isNestedObject(resolvedItems)) {
        throw new Error(
          `Multipart upload endpoint ${operationId} has nested object property '${propName}' (array of objects).
` +
            `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
        );
      }

      tsType = `${fieldTypeOf(items)}[]`;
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
