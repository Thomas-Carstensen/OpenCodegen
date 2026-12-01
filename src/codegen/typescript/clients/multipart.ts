import type {OpenAPIV3} from 'openapi-types';
import {getNonNullTypes, isNestedObjectSchema, resolveIfRef} from '../../../parser/resolver.js';
import type {InlineScope} from '../../naming.js';
import {formatPropertyName, type GenerationContext} from '../types.js';
import {getTypeFromSchema} from './type-resolution.js';

/** A multipart body as an inline object type, with each field's own type string so imports are collected from data, not from parsing `type`. */
export interface MultipartBodyType {
  type: string;
  fieldTypes: string[];
}

const UNSTRUCTURED_BODY: MultipartBodyType = {type: '{ [key: string]: unknown }', fieldTypes: []};

/**
 * Parses the media type of a multipart/form-data body into an inline TypeScript object type.
 * Throws a codegen-time error if any property resolves to a nested object (FormData can't represent it).
 * Every schema-level $ref goes through `resolveIfRef`, so an unresolvable one surfaces `resolveRef`'s own error rather than degrading to `unknown`.
 */
export const getMultipartBodyType = (
  multipartContent: OpenAPIV3.MediaTypeObject,
  operationId: string,
  ctx: GenerationContext,
  scope: InlineScope,
): MultipartBodyType => {
  const {doc} = ctx;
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

  // A field that is a `$ref` keeps its name (an enum stays the enum, not its `string`); `fieldTypeOf` is that rule.
  const fieldTypeOf = (field: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject, propName: string): string => {
    const resolvedField = resolveIfRef<OpenAPIV3.SchemaObject>(doc, field);
    return resolvedField.format === 'binary' ? 'Blob' : getTypeFromSchema(field, ctx, {scope, property: propName});
  };

  for (const [propName, propSchema] of Object.entries(resolvedSchema.properties)) {
    const resolvedPropSchema = resolveIfRef<OpenAPIV3.SchemaObject>(doc, propSchema);

    if (isNestedObjectSchema(resolvedPropSchema)) {
      throw new Error(
        `Multipart upload endpoint ${operationId} has nested object property '${propName}'.
` +
          `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
      );
    }

    const items = arrayItemsOf(resolvedPropSchema);
    let tsType: string;
    if (!items) {
      tsType = fieldTypeOf(propSchema, propName);
    } else {
      const resolvedItems = resolveIfRef<OpenAPIV3.SchemaObject>(doc, items);

      if (isNestedObjectSchema(resolvedItems)) {
        throw new Error(
          `Multipart upload endpoint ${operationId} has nested object property '${propName}' (array of objects).
` +
            `  FormData cannot represent nested objects; flatten the schema or use application/json instead.`,
        );
      }

      tsType = `${fieldTypeOf(items, propName)}[]`;
    }

    const opt = required.has(propName) ? '' : '?';
    propParts.push(`${formatPropertyName(propName)}${opt}: ${tsType}`);
    fieldTypes.push(tsType);
  }

  if (propParts.length === 0) {
    return UNSTRUCTURED_BODY;
  }

  return {type: `{ ${propParts.join('; ')} }`, fieldTypes};
};
