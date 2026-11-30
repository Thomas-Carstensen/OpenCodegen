import type {OpenAPIV3} from 'openapi-types';
import {getNonNullTypes, hasAdditionalProperties, hasFixedProperties, isPureDictionary, isRef, extractRefName, mergeAllOf, schemaRef} from '../../../parser/resolver.js';
import type {ResolvedCodegenConfig} from '../../../config/schema.js';
import type {DictionaryKeyEnum} from '../../dictionary-keys.js';
import type {DocumentAnalysis} from '../../document-analysis.js';
import {schemaScope, schemaTypeName, type InlineScope} from '../../naming.js';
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
  propertySignature,
  type GenerationContext,
  type PropertyOptions,
} from './schema.js';
import {TS_HEADER_LINE} from '../../file-headers.js';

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
 * Throws when two extended members declare one property differently, which `interface X extends A, B` cannot compile
 * (TS2320). A property the schema's own body replaces is left out, as its `Omit` takes it from every member, and so
 * is any property of a generic instantiation, whose types depend on its arguments.
 */
const assertExtendedMembersAgree = (
  label: string,
  members: SchemaOrRef[],
  replacing: ReadonlySet<string>,
  ctx: GenerationContext,
): void => {
  const declared = new Map<string, {member: string; signature: string}>();
  for (const member of members) {
    const memberName = isRef(member) ? extractRefName(member.$ref) : null;
    if (memberName === null || ctx.concreteInstantiations.has(memberName)) continue;
    for (const property of mergeAllOf(ctx.doc, memberName, member)) {
      if (replacing.has(property.name)) continue;
      const {optional, type} = propertySignature({
        propName: property.name,
        propSchema: property.schema,
        isRequired: property.required,
        ctx,
        scope: schemaScope(ctx.names, property.owner),
      });
      const signature = `${optional ? '?' : ''}: ${type}`;
      const first = declared.get(property.name);
      if (first && first.signature !== signature) {
        throw new Error(
          `${label} extends '${first.member}' and '${memberName}', which declare the property '${property.name}' ` +
            `differently ('${property.name}${first.signature}' and '${property.name}${signature}'), so the interface ` +
            `cannot extend both. Declare '${property.name}' in ${label}'s own properties to settle its type.`,
        );
      }
      if (!first) declared.set(property.name, {member: memberName, signature});
    }
  }
};

/**
 * Generates an `allOf` schema. Property-only inline members and the schema's own `properties` are its own body, and
 * an own property replaces a member's of the same name (`Omit<Member, 'name'>`). The other members are extended
 * (`interface X extends A, B`) when every one is a ref to an interface, else intersected with one warning. `label`
 * names the schema in messages, and `schemaKey` is its `components.schemas` key, absent for an operation's schema.
 */
const generateAllOfInterface = (
  typeName: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  scope: InlineScope,
  schemaKey: string | undefined,
): string => {
  const label = schemaKey ?? typeName;
  const {fragments, members, notExtendable} = splitAllOf(schema.allOf!, ctx, new Set(schemaKey === undefined ? [] : [schemaKey]));
  const own = mergeAllOf(ctx.doc, label, {allOf: fragments, properties: schema.properties, required: schema.required});

  // The discriminator literal narrows the member's property rather than replacing it, so it needs no Omit.
  const discriminator = schemaKey === undefined ? undefined : ctx.discriminatorLiterals.get(schemaKey)?.property;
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
  const props = generateProperties(ownSchema, ctx, scope, schemaKey);

  if (notExtendable.length > 0) {
    const described = notExtendable.map((member) => (isRef(member) ? `'${extractRefName(member.$ref) ?? member.$ref}'` : 'an inline schema'));
    console.warn(
      `Warning: ${label} uses allOf with ${described.join(', ')}, which an interface cannot extend, using an intersection type`,
    );
    const parts = props.length > 0 ? [...memberTypes, `{ ${props.join('; ')} }`] : memberTypes;
    return `export type ${typeName} = ${parts.join(' & ')};`;
  }

  assertExtendedMembersAgree(label, members, replacing, ctx);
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

  return generateDeclaration(typeName, schema, ctx, schemaScope(ctx.names, name), name);
};

/** A `string` with `format: binary`, which TypeScript holds as a `Blob`, as the bodies and form fields using it do. */
const isBinaryString = (schema: OpenAPIV3.SchemaObject): boolean => {
  const types = getNonNullTypes(schema);
  return types.length === 1 && types[0] === 'string' && schema.format === 'binary';
};

/**
 * Generates a named declaration from a schema: a component (`schemaKey` is its key) or an inline operation schema
 * (`schemaKey` is absent). `scope` names the inline enums of its properties.
 */
export const generateDeclaration = (
  typeName: string,
  schemaObj: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  scope: InlineScope,
  schemaKey: string | undefined,
): string => {
  const label = schemaKey ?? typeName;
  const jsDoc = formatJsDoc(schemaObj.description);

  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const values: (string | number | null)[] = schemaObj.enum;
    const varNames = readEnumVarNames(schemaObj, label, values.length);
    return `${jsDoc}${generateEnum(typeName, values, ctx.config, varNames)}`;
  }

  if (schemaObj.allOf) {
    return `${jsDoc}${generateAllOfInterface(typeName, schemaObj, ctx, scope, schemaKey)}`;
  }

  const variants = schemaObj.oneOf ?? schemaObj.anyOf;
  if (variants) {
    return `${jsDoc}export type ${typeName} = ${handleUnionType(variants, ctx)};`;
  }

  // Top-level primitive/array alias
  if (schemaObj.type !== 'object' && !schemaObj.properties) {
    const typeStr = isBinaryString(schemaObj) ? 'Blob' : schemaToTypeString(schemaObj, ctx, scope);
    return `${jsDoc}export type ${typeName} = ${typeStr};`;
  }

  // Pure dictionary — no fixed properties.
  if (isPureDictionary(schemaObj)) {
    return `${jsDoc}export type ${typeName} = ${dictionaryTypeString(schemaObj, ctx, label)};`;
  }

  if (!hasFixedProperties(schemaObj)) {
    return `${jsDoc}export interface ${typeName} {}`;
  }

  const props = generateProperties(schemaObj, ctx, scope, schemaKey);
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
      console.warn(`Warning: ${label} has mixed properties with typed additionalProperties, using intersection type`);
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

/**
 * The type emitter's context for one run, built from the analysis `generateCode` already ran. One context serves the
 * component schemas and every operation, so an inline type named at an operation is declared once in `types.ts`.
 */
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
    operationTypes: new Map(),
  };
};

/**
 * The declarations of every component schema, each enum used as a dictionary key followed by its key type. Inline
 * enums found on the way are collected in `ctx`, for `renderTypesFile`.
 */
export const declareSchemas = (ctx: GenerationContext, analysis: DocumentAnalysis): string[] => {
  const declarations: string[] = [];
  for (const [name, schema] of Object.entries(ctx.doc.components?.schemas ?? {})) {
    // Concrete instantiations aren't emitted as top-level types — they're substituted inline (e.g. PagedResult<User>).
    if (ctx.concreteInstantiations.has(name)) continue;
    declarations.push(generateInterface(name, schema, ctx));

    const keyEnum = analysis.dictionaryKeys.get(name);
    if (keyEnum) declarations.push(generateDictionaryKeyType(keyEnum, ctx));
  }
  return declarations;
};

/**
 * The generated `types.ts`: the inline enums, the component declarations, then the inline operation schemas named so
 * far. Rendered once every operation is resolved, so each type an operation named is in it.
 */
export const renderTypesFile = (ctx: GenerationContext, schemaDeclarations: string[]): string => {
  if (schemaDeclarations.length === 0 && ctx.inlineEnums.length === 0 && ctx.operationTypes.size === 0) {
    return '// No schemas found in OpenAPI spec\n';
  }

  const parts: string[] = [TS_HEADER_LINE, ''];

  if (ctx.usesDayjs) {
    parts.push("import type { Dayjs } from 'dayjs';", '');
  }

  if (ctx.inlineEnums.length > 0) {
    parts.push('// Inline enums');
    for (const {name, values, varNames} of ctx.inlineEnums) {
      parts.push(generateEnum(name, values, ctx.config, varNames), '');
    }
  }

  if (schemaDeclarations.length > 0) {
    parts.push('// Schemas');
    for (const declaration of schemaDeclarations) parts.push(declaration, '');
  }

  if (ctx.operationTypes.size > 0) {
    parts.push('// Operation schemas');
    for (const declaration of ctx.operationTypes.values()) parts.push(declaration, '');
  }

  return parts.join('\n');
};

/** The `types.ts` of the component schemas alone, with no operation resolved: for a caller that needs no client. */
export const generateTypes = (doc: OpenAPIV3.Document, config: ResolvedCodegenConfig, analysis: DocumentAnalysis): string => {
  const ctx = createGenerationContext(doc, config, analysis);
  return renderTypesFile(ctx, declareSchemas(ctx, analysis));
};

