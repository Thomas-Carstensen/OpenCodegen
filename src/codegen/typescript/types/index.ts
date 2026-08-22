import type {OpenAPIV3} from 'openapi-types';
import {applyCodegenDefaults} from '../../../config/schema.js';
import {isRef, extractRefName} from '../../../parser/resolver.js';
import {classifyGenerics} from '../../generics.js';
import type {CodegenConfig} from '../../../config/schema.js';
import {formatJsDoc} from './identifiers.js';
import {generateEnum, type InlineEnum} from './enums.js';
import {collectDiscriminatorLiterals} from './discriminator.js';
import {
  schemaToTypeString,
  handleAllOf,
  handleUnionType,
  getAdditionalPropertiesType,
  generateProperty,
  generateProperties,
  generatePropertiesInline,
  readEnumVarNames,
  type GenerationContext,
  type PropertyOptions,
} from './schema.js';

export type {GenerationContext, PropertyOptions};
export {schemaToTypeString, generateProperty, generateProperties, generatePropertiesInline};

/**
 * Generate a generic interface with type parameters from a template schema.
 * Called when the schema is classified as a generic template (has $defs with $dynamicAnchor).
 */
const generateGenericTemplate = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
): string => {
  // Collect anchor names in $defs declaration order (only anchor-only entries, no $ref)
  const dynSchema = schema as unknown as {$defs?: Record<string, {$dynamicAnchor?: string}>};
  const anchors = Object.entries(dynSchema.$defs ?? {})
    .filter(([key, entry]) => entry.$dynamicAnchor === key)
    .map(([key]) => key);

  const typeParams = anchors.join(', ');
  const description = schema.description;
  const jsDoc = formatJsDoc(description);

  if (!schema.properties || Object.keys(schema.properties).length === 0) {
    return `${jsDoc}export interface ${name}<${typeParams}> {}`;
  }

  const props = generateProperties(schema, ctx, name);
  const lines: string[] = [`${jsDoc}export interface ${name}<${typeParams}> {`];
  for (const prop of props) {
    lines.push(`  ${prop};`);
  }
  lines.push('}');
  return lines.join('\n');
};

/**
 * Generate interface for allOf schema (inheritance pattern).
 * Uses "extends" for single $ref, intersection for multiple.
 */
export const generateAllOfInterface = (
  name: string,
  allOf: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  // Separate refs from inline schemas
  const refs: string[] = [];
  const inlineSchemas: OpenAPIV3.SchemaObject[] = [];

  for (const schema of allOf) {
    if (isRef(schema)) {
      const name = extractRefName(schema.$ref);
      if (name) refs.push(name);
    } else {
      inlineSchemas.push(schema);
    }
  }

  // Single ref + inline properties = interface extends (common C# inheritance pattern)
  if (refs.length === 1 && inlineSchemas.length <= 1) {
    const baseType = refs[0];
    const inlineSchema = inlineSchemas[0];

    // Merge properties from inline schema
    const properties = inlineSchema?.properties ?? {};

    if (Object.keys(properties).length === 0) {
      // No additional properties, just extend
      return `export interface ${name} extends ${baseType} {}`;
    }

    const props = generateProperties(inlineSchema!, ctx, name);
    const lines: string[] = [`export interface ${name} extends ${baseType} {`];
    for (const prop of props) {
      lines.push(`  ${prop};`);
    }
    lines.push('}');
    return lines.join('\n');
  }

  // Multiple refs or complex case - use intersection type
  if (refs.length > 1) {
    console.warn(`Warning: ${name} uses multiple $refs in allOf, using intersection type`);
  }

  const intersectionType = handleAllOf(allOf, ctx);
  return `export type ${name} = ${intersectionType};`;
};

/**
 * Generate a single interface from a schema.
 */
export const generateInterface = (
  name: string,
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
): string => {
  // Handle generic templates — emit as interface Foo<T, ...>
  if (ctx.genericTemplates.has(name) && !isRef(schema)) {
    return generateGenericTemplate(name, schema as OpenAPIV3.SchemaObject, ctx);
  }

  // Handle $ref - just re-export the referenced type
  if (isRef(schema)) {
    const refType = schemaToTypeString(schema, ctx);
    return `export type ${name} = ${refType};`;
  }

  const schemaObj = schema as OpenAPIV3.SchemaObject;
  const description = schemaObj.description;

  // Handle enum at top level
  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const jsDoc = formatJsDoc(description);
    const values = schemaObj.enum as (string | number | null)[];
    const varNames = readEnumVarNames(schemaObj, name, values.length);
    return `${jsDoc}${generateEnum(name, values, ctx.config, varNames)}`;
  }

  // Handle allOf (inheritance)
  if (schemaObj.allOf) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}${generateAllOfInterface(name, schemaObj.allOf, ctx)}`;
  }

  // Handle oneOf/anyOf (union types)
  if (schemaObj.oneOf) {
    const jsDoc = formatJsDoc(description);
    const unionType = handleUnionType(schemaObj.oneOf, ctx);
    return `${jsDoc}export type ${name} = ${unionType};`;
  }
  if (schemaObj.anyOf) {
    const jsDoc = formatJsDoc(description);
    const unionType = handleUnionType(schemaObj.anyOf, ctx);
    return `${jsDoc}export type ${name} = ${unionType};`;
  }

  // Handle non-object types at top level
  if (schemaObj.type !== 'object' && !schemaObj.properties) {
    const jsDoc = formatJsDoc(description);
    const typeStr = schemaToTypeString(schemaObj, ctx, name);
    return `${jsDoc}export type ${name} = ${typeStr};`;
  }

  const hasProperties = schemaObj.properties && Object.keys(schemaObj.properties).length > 0;
  const hasAdditionalProps = schemaObj.additionalProperties !== undefined && schemaObj.additionalProperties !== false;

  // Pure dictionary - no fixed properties, just additionalProperties
  if (!hasProperties && hasAdditionalProps) {
    const jsDoc = formatJsDoc(description);
    const valueType = getAdditionalPropertiesType(schemaObj.additionalProperties, ctx);
    return `${jsDoc}export type ${name} = Record<string, ${valueType}>;`;
  }

  // Empty object without properties
  if (!hasProperties) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}export interface ${name} {}`;
  }

  // Object with fixed properties
  const jsDoc = formatJsDoc(description);
  const props = generateProperties(schemaObj, ctx, name);
  const lines: string[] = [`${jsDoc}export interface ${name} {`];

  for (const prop of props) {
    lines.push(`  ${prop};`);
  }

  // Handle additionalProperties with fixed properties
  if (hasAdditionalProps) {
    const valueType = getAdditionalPropertiesType(schemaObj.additionalProperties, ctx);
    if (valueType === 'unknown') {
      // additionalProperties: true - add index signature
      lines.push(`  [key: string]: unknown;`);
    } else {
      // Typed additionalProperties - can't use interface, fall back to type
      console.warn(`Warning: ${name} has mixed properties with typed additionalProperties, using intersection type`);
      const propsBlock = props.map((p) => `  ${p};`).join('\n');
      return `${jsDoc}export type ${name} = {\n${propsBlock}\n} & Record<string, ${valueType}>;`;
    }
  }

  lines.push('}');
  return lines.join('\n');
};

/**
 * Generate all TypeScript types from an OpenAPI document.
 *
 * @param classification - Pre-computed generics classification. If omitted, classifyGenerics
 *   is called internally — pass the cached result when generateTypes is part of a larger
 *   pipeline that already classified the doc.
 */
export const generateTypes = (
  doc: OpenAPIV3.Document,
  config: Partial<CodegenConfig>,
  classification?: import('../../generics.js').GenericsClassification,
): string => {
  const schemas = doc.components?.schemas;
  if (!schemas || Object.keys(schemas).length === 0) {
    return '// No schemas found in OpenAPI spec\n';
  }

  const fullConfig = applyCodegenDefaults(config);

  // Collect discriminator literals before generating interfaces
  const discriminatorLiterals = collectDiscriminatorLiterals(schemas);

  const {genericTemplates, concreteInstantiations, templateAnchors} = classification ?? classifyGenerics(doc);

  const ctx: GenerationContext = {
    doc,
    config: fullConfig,
    inlineEnums: [],
    discriminatorLiterals,
    usesDayjs: false,
    genericTemplates,
    concreteInstantiations,
    templateAnchors,
  };

  // First pass: generate all interfaces (this collects inline enums)
  const interfaces: string[] = [];
  for (const [name, schema] of Object.entries(schemas)) {
    // Concrete instantiations are not emitted as top-level types — they're substituted
    // inline in client method signatures as generic forms (e.g. PagedResult<User>).
    if (ctx.concreteInstantiations.has(name)) continue;
    interfaces.push(generateInterface(name, schema, ctx));
  }

  // Build output: imports, inline enums, then interfaces
  const parts: string[] = [];

  parts.push('// Generated by OpenCodegen - do not edit manually');
  parts.push('');

  // Add dayjs import if used
  if (ctx.usesDayjs) {
    parts.push("import type { Dayjs } from 'dayjs';");
    parts.push('');
  }

  // Add inline enums
  if (ctx.inlineEnums.length > 0) {
    parts.push('// Inline enums');
    for (const {name, values, varNames} of ctx.inlineEnums) {
      parts.push(generateEnum(name, values, fullConfig, varNames));
      parts.push('');
    }
  }

  // Add interfaces
  parts.push('// Schemas');
  for (const iface of interfaces) {
    parts.push(iface);
    parts.push('');
  }

  return parts.join('\n');
};
