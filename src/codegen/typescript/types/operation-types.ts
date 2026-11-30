import type {OpenAPIV3} from 'openapi-types';
import {isRef, withType} from '../../../parser/resolver.js';
import {classifyInlineSchema} from '../../inline-sites.js';
import {inlineObjectScope, inlineTypeName, type InlineScope} from '../../naming.js';
import {generateDeclaration} from './index.js';
import {schemaToTypeString, type GenerationContext} from './schema.js';

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/**
 * The type of an operation's parameter, body, response or form field at `scope.property`. It is resolved by the
 * same emitter as a component schema, and an inline object, union or intersection there (or as an array's items) is
 * declared in `types.ts` under the name the name table settled for the site (`PostContactPersonsBody`), since a
 * client file can only import a name. Inline enums are named by the emitter itself. The shape comes from
 * `classifyInlineSchema`, the classification `collectInlineSites` walks an operation by, so every name asked for has
 * been settled.
 */
export const operationTypeString = (
  schema: SchemaOrRef,
  ctx: GenerationContext,
  scope: InlineScope,
  property: string,
): string => {
  if (isRef(schema)) return schemaToTypeString(schema, ctx);

  const shape = classifyInlineSchema(schema, ctx, true);
  switch (shape.kind) {
    case 'wrapper':
      return operationTypeString(shape.branch, ctx, scope, property);
    case 'typeArray':
      return shape.types.length === 1
        ? operationTypeString(withType(schema, shape.types[0]!), ctx, scope, property)
        : schemaToTypeString(schema, ctx, scope, property);
    case 'composition':
    case 'object':
      return declareOperationType(schema, ctx, scope, property);
    case 'array':
      return shape.tuple === undefined && shape.items
        ? `${operationTypeString(shape.items, ctx, scope, property)}[]`
        : schemaToTypeString(schema, ctx, scope, property);
    case 'generic':
    case 'enum':
    case 'other':
      return schemaToTypeString(schema, ctx, scope, property);
  }
};

/** Declares the inline schema at `scope.property` once, under its settled name, and returns the name. */
const declareOperationType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  scope: InlineScope,
  property: string,
): string => {
  const name = inlineTypeName(ctx.names, scope, property);
  if (ctx.operationTypes.has(name)) return name;
  // Claimed before it is generated, so a schema that reaches itself again is not declared twice.
  ctx.operationTypes.set(name, '');
  ctx.operationTypes.set(
    name,
    generateDeclaration(name, schema, ctx, inlineObjectScope(ctx.names, scope, property), undefined),
  );
  return name;
};

/**
 * Whether `operationTypeString` would declare a type for this schema, which only a site the name table knows can
 * name. Error responses have no such site, so an error schema of this shape stays untyped.
 */
export const needsOperationTypeName = (schema: SchemaOrRef, ctx: GenerationContext): boolean => {
  if (isRef(schema)) return false;
  const shape = classifyInlineSchema(schema, ctx, true);
  switch (shape.kind) {
    case 'wrapper':
      return needsOperationTypeName(shape.branch, ctx);
    case 'typeArray':
      return shape.types.length === 1 && needsOperationTypeName(withType(schema, shape.types[0]!), ctx);
    case 'composition':
    case 'object':
      return true;
    case 'array':
      return shape.tuple === undefined && shape.items !== undefined && needsOperationTypeName(shape.items, ctx);
    case 'generic':
    case 'enum':
    case 'other':
      return false;
  }
};
