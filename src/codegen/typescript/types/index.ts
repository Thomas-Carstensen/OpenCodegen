import type {OpenAPIV3} from 'openapi-types';
import {hasAdditionalProperties, hasFixedProperties, isPureDictionary, isRef, extractRefName, mergeAllOf, schemaRef} from '../../../parser/resolver.js';
import type {ResolvedCodegenConfig} from '../../../config/schema.js';
import type {DictionaryKeyEnum} from '../../dictionary-keys.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {schemaScope, schemaTypeName} from '../../naming.js';
import {readEnumVarNames} from '../../schema-extensions.js';
import {dictionaryKeyTypeName, formatJsDoc, quotedKey, verbatimIdentifier} from './identifiers.js';
import {generateEnum} from './enums.js';
import {collectDiscriminatorLiterals} from './discriminator.js';
import {
  schemaToTypeString,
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
  typeName: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
): string => {
  // The template's type parameters, in declaration order, as `classifyGenerics` found them.
  const typeParams = (ctx.templateAnchors.get(name) ?? [])
    .map((anchor) => verbatimIdentifier(anchor, `Generic template '${name}' has the $dynamicAnchor`))
    .join(', ');
  const description = schema.description;
  const jsDoc = formatJsDoc(description);

  if (!hasFixedProperties(schema)) {
    return `${jsDoc}export interface ${typeName}<${typeParams}> {}`;
  }

  const props = generateProperties(schema, ctx, schemaScope(ctx.names, name), name);
  const lines: string[] = [`${jsDoc}export interface ${typeName}<${typeParams}> {`];
  for (const prop of props) {
    lines.push(`  ${prop};`);
  }
  lines.push('}');
  return lines.join('\n');
};

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** Keywords that make an inline `allOf` member more than a list of properties. */
const NON_FRAGMENT_KEYWORDS = ['allOf', 'oneOf', 'anyOf', 'enum', 'const', 'items', 'not', '$dynamicRef'];

/** An inline `allOf` member that only declares properties, so it merges into the schema's own body. */
const isPropertyFragment = (member: SchemaOrRef): member is OpenAPIV3.SchemaObject =>
  !isRef(member) &&
  (member.type === undefined || member.type === 'object') &&
  !hasAdditionalProperties(member) &&
  NON_FRAGMENT_KEYWORDS.every((keyword) => !(keyword in member));

/** The members of an `allOf` that are not property fragments, and which of them an interface cannot extend. */
interface AllOfMembers {
  fragments: OpenAPIV3.SchemaObject[];
  members: SchemaOrRef[];
  /** Inline members, and refs to schemas not emitted as an interface. */
  notExtendable: SchemaOrRef[];
}

const splitAllOf = (allOf: SchemaOrRef[], ctx: GenerationContext, seen: Set<string>): AllOfMembers => {
  const members = allOf.filter((member) => !isPropertyFragment(member));
  return {
    fragments: allOf.filter(isPropertyFragment),
    members,
    notExtendable: members.filter((member) => {
      const refName = isRef(member) ? extractRefName(member.$ref) : null;
      return refName === null || !emitsInterface(refName, ctx, seen);
    }),
  };
};

/**
 * Whether `generateInterface` emits the named schema as an `interface` (or, for a concrete generic instantiation,
 * names an interface template), so another interface can extend it. Mirrors `generateInterface`'s dispatch.
 */
const emitsInterface = (name: string, ctx: GenerationContext, seen: Set<string>): boolean => {
  if (ctx.concreteInstantiations.has(name)) return true;
  const schema = ctx.doc.components?.schemas?.[name];
  // A generic template needs type arguments, which a plain `$ref` does not supply.
  if (!schema || isRef(schema) || ctx.genericTemplates.has(name)) return false;
  if (schema.enum || schema.oneOf || schema.anyOf) return false;
  if (schema.allOf) {
    return !seen.has(name) && splitAllOf(schema.allOf, ctx, new Set([...seen, name])).notExtendable.length === 0;
  }
  if (schema.type !== 'object' && !schema.properties) return false;
  if (isPureDictionary(schema)) return false;
  return !hasAdditionalProperties(schema) || getAdditionalPropertiesType(schema.additionalProperties, ctx) === 'unknown';
};

/**
 * Generates an `allOf` schema. Property-only inline members and the schema's own `properties` are its own body, and
 * an own property replaces a member's of the same name (`Omit<Member, 'name'>`). The other members are extended
 * (`interface X extends A, B`) when every one is a ref to an interface, else intersected with one warning.
 */
const generateAllOfInterface = (name: string, typeName: string, schema: OpenAPIV3.SchemaObject, ctx: GenerationContext): string => {
  const {fragments, members, notExtendable} = splitAllOf(schema.allOf!, ctx, new Set([name]));
  const own = mergeAllOf(ctx.doc, name, {allOf: fragments, properties: schema.properties, required: schema.required});

  // The discriminator literal narrows the member's property rather than replacing it, so it needs no Omit.
  const discriminator = ctx.discriminatorLiterals.get(name)?.property;
  const replacing = new Set(own.map((property) => property.name).filter((property) => property !== discriminator));
  const required = new Set(own.filter((property) => property.required).map((property) => property.name));

  const memberTypes = members.map((member) => {
    const type = schemaToTypeString(member, ctx);
    if (!isRef(member)) return type;
    const replaced = mergeAllOf(ctx.doc, '', member).filter((property) => replacing.has(property.name));
    // A property the member requires stays required when the own declaration replaces it.
    for (const property of replaced) if (property.required) required.add(property.name);
    return replaced.length > 0 ? `Omit<${type}, ${replaced.map((property) => quotedKey(property.name)).join(' | ')}>` : type;
  });

  const ownSchema: OpenAPIV3.SchemaObject = {
    properties: Object.fromEntries(own.map((property) => [property.name, property.schema])),
    required: [...required],
  };
  const props = generateProperties(ownSchema, ctx, schemaScope(ctx.names, name), name);

  if (notExtendable.length > 0) {
    const described = notExtendable.map((member) => (isRef(member) ? `'${extractRefName(member.$ref) ?? member.$ref}'` : 'an inline schema'));
    console.warn(
      `Warning: ${name} uses allOf with ${described.join(', ')}, which an interface cannot extend, using an intersection type`,
    );
    const parts = props.length > 0 ? [...memberTypes, `{ ${props.join('; ')} }`] : memberTypes;
    return `export type ${typeName} = ${parts.join(' & ')};`;
  }

  const extendsClause = memberTypes.length > 0 ? ` extends ${memberTypes.join(', ')}` : '';
  if (props.length === 0) return `export interface ${typeName}${extendsClause} {}`;
  return [`export interface ${typeName}${extendsClause} {`, ...props.map((prop) => `  ${prop};`), '}'].join('\n');
};

/**
 * Generates the declaration of one `components.schemas` entry. `name` is its key, which the spec's references,
 * discriminators and generics use; the declaration carries the type name the name table settled for it.
 */
export const generateInterface = (
  name: string,
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
): string => {
  const typeName = schemaTypeName(ctx.names, name);
  if (ctx.genericTemplates.has(name) && !isRef(schema)) {
    return generateGenericTemplate(name, typeName, schema as OpenAPIV3.SchemaObject, ctx);
  }

  if (isRef(schema)) {
    const refType = schemaToTypeString(schema, ctx);
    return `export type ${typeName} = ${refType};`;
  }

  const schemaObj = schema as OpenAPIV3.SchemaObject;
  const description = schemaObj.description;

  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const jsDoc = formatJsDoc(description);
    const values: (string | number | null)[] = schemaObj.enum;
    const varNames = readEnumVarNames(schemaObj, name, values.length);
    return `${jsDoc}${generateEnum(typeName, values, ctx.config, varNames)}`;
  }

  if (schemaObj.allOf) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}${generateAllOfInterface(name, typeName, schemaObj, ctx)}`;
  }

  if (schemaObj.oneOf) {
    const jsDoc = formatJsDoc(description);
    const unionType = handleUnionType(schemaObj.oneOf, ctx);
    return `${jsDoc}export type ${typeName} = ${unionType};`;
  }
  if (schemaObj.anyOf) {
    const jsDoc = formatJsDoc(description);
    const unionType = handleUnionType(schemaObj.anyOf, ctx);
    return `${jsDoc}export type ${typeName} = ${unionType};`;
  }

  // Top-level primitive/array alias
  if (schemaObj.type !== 'object' && !schemaObj.properties) {
    const jsDoc = formatJsDoc(description);
    const typeStr = schemaToTypeString(schemaObj, ctx, schemaScope(ctx.names, name));
    return `${jsDoc}export type ${typeName} = ${typeStr};`;
  }

  // Pure dictionary — no fixed properties.
  if (isPureDictionary(schemaObj)) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}export type ${typeName} = ${dictionaryTypeString(schemaObj, ctx, name)};`;
  }

  if (!hasFixedProperties(schemaObj)) {
    const jsDoc = formatJsDoc(description);
    return `${jsDoc}export interface ${typeName} {}`;
  }

  const jsDoc = formatJsDoc(description);
  const props = generateProperties(schemaObj, ctx, schemaScope(ctx.names, name), name);
  const lines: string[] = [`${jsDoc}export interface ${typeName} {`];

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
      return `${jsDoc}export type ${typeName} = {\n${propsBlock}\n} & Record<string, ${valueType}>;`;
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
  const settled = ctx.names.taken.get(keyTypeName);
  if (settled !== undefined) {
    throw new Error(
      `Enum '${keyEnum.name}' is used as a dictionary key, so OpenCodegen generates its key type '${keyTypeName}', ` +
        `which collides with ${settled}. Rename one of them.`,
    );
  }
  const keys =
    ctx.config.enumType === 'union'
      ? keyEnum.memberNames.map(quotedKey).join(' | ')
      : `keyof typeof ${enumTypeName}`;
  return `export type ${keyTypeName} = ${keys};`;
};

/** The type emitter's context for one run, built from the analysis `generateCode` already ran. */
export const createGenerationContext = (
  doc: OpenAPIV3.Document,
  config: ResolvedCodegenConfig,
  analysis: DocumentAnalysis,
): GenerationContext => {
  const {genericTemplates, concreteInstantiations, templateAnchors} = analysis.generics;
  return {
    doc,
    config,
    inlineEnums: [],
    discriminatorLiterals: collectDiscriminatorLiterals(doc.components?.schemas ?? {}),
    usesDayjs: false,
    genericTemplates,
    concreteInstantiations,
    templateAnchors,
    names: analysis.names,
  };
};

/** Generates all TypeScript types from an OpenAPI document. `analysis` is the one `generateCode` already ran: `classifyGenerics` has console.warn side effects, so it is never run again here. */
export const generateTypes = (
  doc: OpenAPIV3.Document,
  config: ResolvedCodegenConfig,
  analysis: DocumentAnalysis,
): string => {
  const schemas = doc.components?.schemas;
  if (!schemas || Object.keys(schemas).length === 0) {
    return '// No schemas found in OpenAPI spec\n';
  }

  const ctx = createGenerationContext(doc, config, analysis);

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
