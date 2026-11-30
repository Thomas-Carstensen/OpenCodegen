import type {OpenAPIV3} from 'openapi-types';
import {getNonNullTypes, getNullableWrapperBranch, isRef, withType} from '../../../parser/resolver.js';
import {tryParseInstantiation} from '../../generics.js';
import {isComposition, isInlineObject} from '../../inline-sites.js';
import {inlineObjectScope, inlineTypeName, type InlineScope} from '../../naming.js';
import {generateDeclaration} from './index.js';
import {schemaToTypeString, type GenerationContext} from './schema.js';

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** OAS 3.1 fields the dispatch reads that `OpenAPIV3.SchemaObject` does not declare. */
interface Schema31 {
  $dynamicRef?: string;
  const?: unknown;
  type?: string | string[];
  prefixItems?: unknown;
}

/**
 * The type of an operation's parameter, body, response or form field at `scope.property`. It is resolved by the
 * same emitter as a component schema, and an inline object, union or intersection there (or as an array's items) is
 * declared in `types.ts` under the name the name table settled for the site (`PostContactPersonsBody`), since a
 * client file can only import a name. Inline enums are named by the emitter itself. The dispatch follows the order
 * `collectInlineSites` walks an operation in, so every name asked for has been settled.
 */
export const operationTypeString = (schema: SchemaOrRef, ctx: GenerationContext, scope: InlineScope, property: string): string => {
  if (isRef(schema)) return schemaToTypeString(schema, ctx);

  const branch = getNullableWrapperBranch(schema);
  if (branch) return operationTypeString(branch, ctx, scope, property);

  const s31 = schema as Schema31;
  if (s31.$dynamicRef !== undefined || tryParseInstantiation(schema, ctx.genericTemplates, ctx.templateAnchors)) {
    return schemaToTypeString(schema, ctx, scope, property);
  }

  if (Array.isArray(s31.type)) {
    const nonNull = getNonNullTypes(schema);
    if (nonNull.length === 1) return operationTypeString(withType(schema, nonNull[0]!), ctx, scope, property);
    return schemaToTypeString(schema, ctx, scope, property);
  }

  if (s31.const !== undefined || schema.enum) return schemaToTypeString(schema, ctx, scope, property);
  if (isComposition(schema)) return declareOperationType(schema, ctx, scope, property);

  if (schema.type === 'array') {
    if (s31.prefixItems !== undefined || !schema.items) return schemaToTypeString(schema, ctx, scope, property);
    return `${operationTypeString(schema.items, ctx, scope, property)}[]`;
  }

  if (isInlineObject(schema)) return declareOperationType(schema, ctx, scope, property);
  return schemaToTypeString(schema, ctx, scope, property);
};

/** Declares the inline schema at `scope.property` once, under its settled name, and returns the name. */
const declareOperationType = (schema: OpenAPIV3.SchemaObject, ctx: GenerationContext, scope: InlineScope, property: string): string => {
  const name = inlineTypeName(ctx.names, scope, property);
  if (ctx.operationTypes.has(name)) return name;
  // Claimed before it is generated, so a schema that reaches itself again is not declared twice.
  ctx.operationTypes.set(name, '');
  ctx.operationTypes.set(name, generateDeclaration(name, schema, ctx, inlineObjectScope(ctx.names, scope, property), undefined));
  return name;
};

/**
 * Whether `operationTypeString` would declare a type for this schema, which only a site the name table knows can
 * name. Error responses have no such site, so an error schema of this shape stays untyped.
 */
export const needsOperationTypeName = (schema: SchemaOrRef): boolean => {
  if (isRef(schema)) return false;
  const branch = getNullableWrapperBranch(schema);
  if (branch) return needsOperationTypeName(branch);
  if (schema.enum) return false;
  if (isComposition(schema) || isInlineObject(schema)) return true;
  return schema.type === 'array' && schema.items !== undefined && needsOperationTypeName(schema.items);
};
