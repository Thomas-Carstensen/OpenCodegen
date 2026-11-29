import type {OpenAPIV3} from 'openapi-types';
import {hasAdditionalProperties, hasFixedProperties, isPureDictionary, isRef, extractRefName, schemaRef} from '../../../parser/resolver.js';
import type {CodegenConfig} from '../../../config/schema.js';
import type {DictionaryKeyEnum} from '../../dictionary-keys.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {readEnumVarNames} from '../../schema-extensions.js';
import {dictionaryKeyTypeName, formatJsDoc, quotedKey} from './identifiers.js';
import {generateEnum} from './enums.js';
import {collectDiscriminatorLiterals} from './discriminator.js';
import {
  schemaToTypeString,
  handleAllOf,
  handleUnionType,
  getAdditionalPropertiesType,
  dictionaryTypeString,
  generateProperty,
  generateProperties,
  generatePropertiesInline,
  type GenerationContext,
  type PropertyOptions,
} from './schema.js';

export type {GenerationContext, PropertyOptions};
export {schemaToTypeString, generateProperty, generateProperties, generatePropertiesInline};

/** Generates a generic interface with type parameters, for a schema classified as a generic template. */
const generateGenericTemplate = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
): string => {
  // The template's type parameters, in declaration order, as `classifyGenerics` found them.
  const typeParams = (ctx.templateAnchors.get(name) ?? []).join(', ');
  const description = schema.description;
  const jsDoc = formatJsDoc(description);

  if (!hasFixedProperties(schema)) {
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

/** Generates an interface for an allOf schema — "extends" for a single $ref, intersection for multiple. */
const generateAllOfInterface = (
  name: string,
  allOf: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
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

  // Single ref + inline properties: emit "interface extends" (a common .NET-backend inheritance shape).
  if (refs.length === 1 && inlineSchemas.length <= 1) {
    const baseType = refs[0];
    const inlineSchema = inlineSchemas[0];

    const properties = inlineSchema?.properties ?? {};

    if (Object.keys(properties).length === 0) {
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

  if (refs.length > 1) {
    console.warn(`Warning: ${name} uses multiple $refs in allOf, using intersection type`);
  }

  const intersectionType = handleAllOf(allOf, ctx);
  return `export type ${name} = ${intersectionType};`;
};

/** Generates a single interface from a schema. */
export const generateInterface = (
  name: string,
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
): string => {
  if (ctx.genericTemplates.has(name) && !isRef(schema)) {
    return generateGenericTemplate(name, schema as OpenAPIV3.SchemaObject, ctx);
  }

  if (isRef(schema)) {
    const refType = schemaToTypeString(schema, ctx);
    return `export type ${name} = ${refType};`;
  }

  const schemaObj = schema as OpenAPIV3.SchemaObject;
  const description = schemaObj.description;

  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const jsDoc = formatJsDoc(description);
    const values: (string | number | null)[] = schemaObj.enum;
    const varNames = readEnumVarNames(schemaObj, name, values.length);
    return `${jsDoc}${generateEnum(name, values, ctx.config, varNames)}`;
  }

  if (schemaObj.allOf) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}${generateAllOfInterface(name, schemaObj.allOf, ctx)}`;
  }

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

  // Top-level primitive/array alias
  if (schemaObj.type !== 'object' && !schemaObj.properties) {
    const jsDoc = formatJsDoc(description);
    const typeStr = schemaToTypeString(schemaObj, ctx, name);
    return `${jsDoc}export type ${name} = ${typeStr};`;
  }

  // Pure dictionary — no fixed properties.
  if (isPureDictionary(schemaObj)) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}export type ${name} = ${dictionaryTypeString(schemaObj, ctx, name)};`;
  }

  if (!hasFixedProperties(schemaObj)) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}export interface ${name} {}`;
  }

  const jsDoc = formatJsDoc(description);
  const props = generateProperties(schemaObj, ctx, name);
  const lines: string[] = [`${jsDoc}export interface ${name} {`];

  for (const prop of props) {
    lines.push(`  ${prop};`);
  }

  if (hasAdditionalProperties(schemaObj)) {
    const valueType = getAdditionalPropertiesType(schemaObj.additionalProperties, ctx);
    if (valueType === 'unknown') {
      lines.push(`  [key: string]: unknown;`);
    } else {
      // Typed additionalProperties can't be expressed as an interface — fall back to a type intersection.
      console.warn(`Warning: ${name} has mixed properties with typed additionalProperties, using intersection type`);
      const propsBlock = props.map((p) => `  ${p};`).join('\n');
      return `${jsDoc}export type ${name} = {\n${propsBlock}\n} & Record<string, ${valueType}>;`;
    }
  }

  lines.push('}');
  return lines.join('\n');
};

/**
 * The key type emitted after an enum used as a dictionary key. Its keys are the enum's member
 * names, as they go on the wire. A `union`-style enum has no runtime object to take the keys of,
 * so its names are spelled out instead.
 */
const generateDictionaryKeyType = (keyEnum: DictionaryKeyEnum, ctx: GenerationContext): string => {
  const enumTypeName = schemaToTypeString({$ref: schemaRef(keyEnum.name)}, ctx);
  const keyTypeName = dictionaryKeyTypeName(enumTypeName);
  if (ctx.doc.components?.schemas?.[keyTypeName]) {
    throw new Error(
      `Enum '${keyEnum.name}' is used as a dictionary key, so OpenCodegen generates its key type '${keyTypeName}', ` +
        `which collides with the schema '${keyTypeName}'. Rename one of them.`,
    );
  }
  const keys =
    ctx.config.enumType === 'union'
      ? keyEnum.memberNames.map(quotedKey).join(' | ')
      : `keyof typeof ${enumTypeName}`;
  return `export type ${keyTypeName} = ${keys};`;
};

/** Generates all TypeScript types from an OpenAPI document. `analysis` is the one `generateCode` already ran: `classifyGenerics` has console.warn side effects, so it is never run again here. */
export const generateTypes = (
  doc: OpenAPIV3.Document,
  config: Required<CodegenConfig>,
  analysis: DocumentAnalysis,
): string => {
  const schemas = doc.components?.schemas;
  if (!schemas || Object.keys(schemas).length === 0) {
    return '// No schemas found in OpenAPI spec\n';
  }

  const discriminatorLiterals = collectDiscriminatorLiterals(schemas);

  const {genericTemplates, concreteInstantiations, templateAnchors} = analysis.generics;

  const ctx: GenerationContext = {
    doc,
    config,
    inlineEnums: [],
    discriminatorLiterals,
    usesDayjs: false,
    genericTemplates,
    concreteInstantiations,
    templateAnchors,
  };

  // Generating interfaces here also collects inline enums as a side effect (consumed below).
  const interfaces: string[] = [];
  for (const [name, schema] of Object.entries(schemas)) {
    // Concrete instantiations aren't emitted as top-level types — they're substituted inline (e.g. PagedResult<User>).
    if (ctx.concreteInstantiations.has(name)) continue;
    interfaces.push(generateInterface(name, schema, ctx));

    const keyEnum = analysis.dictionaryKeys.get(name);
    if (keyEnum) interfaces.push(generateDictionaryKeyType(keyEnum, ctx));
  }

  // Build output: imports, inline enums, then interfaces
  const parts: string[] = [];

  parts.push('// Generated by OpenCodegen - do not edit manually');
  parts.push('');

  if (ctx.usesDayjs) {
    parts.push("import type { Dayjs } from 'dayjs';");
    parts.push('');
  }

  if (ctx.inlineEnums.length > 0) {
    parts.push('// Inline enums');
    for (const {name, values, varNames} of ctx.inlineEnums) {
      parts.push(generateEnum(name, values, config, varNames));
      parts.push('');
    }
  }

  parts.push('// Schemas');
  for (const iface of interfaces) {
    parts.push(iface);
    parts.push('');
  }

  return parts.join('\n');
};
