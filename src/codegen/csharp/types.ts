import type {OpenAPIV3} from 'openapi-types';
import {applyCSharpCodegenDefaults, type CSharpCodegenConfig} from '../../config/schema.js';
import {isRef, resolveIfRef, extractRefName, getNonNullTypes} from '../../parser/resolver.js';
import {classifyGenerics, type GenericsClassification} from '../generics.js';
import {escapeReservedKeyword, formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier} from './identifiers.js';
import {readEnumVarNames} from '../schema-extensions.js';
import {generateCsharpEnum} from './enums.js';
import {classifyPolymorphism, generatePolymorphicAttributes, type PolymorphismClassification, type VariantInfo} from './polymorphism.js';
import {
  createCsharpContext,
  dictionaryType,
  isNumericSchema,
  isResolvedThroughRef,
  resolveRequiredNullableType,
  type CsharpGenerationContext,
  type SchemaOrRef,
} from './type-map.js';

type FullCSharpConfig = Required<CSharpCodegenConfig>;

/**
 * Merge properties/required from every entry of an `allOf` array (resolving `$ref`s).
 * Later entries win on a property-name collision — an edge case, not a documented
 * contract, since well-formed specs don't declare the same property twice.
 */
const mergeAllOfProperties = (
  allOfArr: SchemaOrRef[],
  doc: OpenAPIV3.Document,
): {properties: Record<string, SchemaOrRef>; required: string[]} => {
  const properties: Record<string, SchemaOrRef> = {};
  const required: string[] = [];
  for (const entry of allOfArr) {
    const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(doc, entry);
    Object.assign(properties, resolved.properties ?? {});
    required.push(...(resolved.required ?? []));
  }
  return {properties, required: [...new Set(required)]};
};

/**
 * Generate one property declaration (XML doc, `[JsonPropertyName]` when the wire name
 * differs, `[Obsolete]`, the required/nullable cross-product, and the setter style).
 */
const generatePropertyDeclaration = (
  propName: string,
  csName: string,
  propSchema: SchemaOrRef,
  isRequired: boolean,
  ctx: CsharpGenerationContext,
  parentName: string,
  config: FullCSharpConfig,
): string => {
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchema);
  // Shared with method.ts's parameter resolution so the required/nullable cross-product
  // is stated in exactly one place.
  const {type: fullType} = resolveRequiredNullableType(propSchema, ctx, isRequired, parentName, propName);

  const requiredModifier = isRequired ? 'required ' : '';
  const accessor = config.setterStyle === 'set' ? 'get; set;' : 'get; init;';

  const description = resolved.description;
  const isDeprecated = resolved.deprecated === true;

  const jsDoc = formatXmlDoc(description, '    ');
  const obsolete = isDeprecated ? '    [Obsolete]\n' : '';
  const jsonAttr = csName !== propName ? `    [JsonPropertyName(${formatCsharpStringLiteral(propName)})]\n` : '';

  return `${jsDoc}${obsolete}${jsonAttr}    public ${requiredModifier}${fullType} ${csName} { ${accessor} }`;
};

/**
 * Generate every property declaration for an object schema, in spec declaration order,
 * optionally excluding names (used to drop the discriminator property from a
 * polymorphic variant — System.Text.Json's `[JsonDerivedType]` handles it, so declaring
 * it again as a regular member would be redundant).
 */
const generateProperties = (
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  parentName: string,
  config: FullCSharpConfig,
  excludeProps?: Set<string>,
): string[] => {
  if (!schema.properties) return [];
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(schema.properties).filter(([propName]) => !excludeProps?.has(propName));
  const csNames = resolveMemberNames(
    entries.map(([propName]) => propName),
    parentName,
  );
  return entries.map(([propName, propSchema], i) =>
    generatePropertyDeclaration(propName, csNames[i]!, propSchema, required.has(propName), ctx, parentName, config),
  );
};

/**
 * The C# member name of each property, in order. A member may not share its enclosing type's
 * name (CS0542), so such a property becomes `{Type}Value`; its `[JsonPropertyName]` keeps the
 * wire name. Throws when `{Type}Value` is itself a member of the type.
 */
const resolveMemberNames = (propNames: string[], typeName: string): string[] => {
  const typeCsName = sanitizeIdentifier(typeName);
  const csNames = propNames.map(sanitizeIdentifier);
  const clashing = csNames.indexOf(typeCsName);
  if (clashing === -1) return csNames;

  const renamed = `${typeCsName}Value`;
  const taken = csNames.indexOf(renamed);
  if (taken !== -1) {
    throw new Error(
      `Type '${typeCsName}' has a property '${propNames[clashing]}' that would be a member named like its own type (CS0542), ` +
        `so it is renamed '${renamed}', but property '${propNames[taken]}' already claims that name. Rename one of them in the spec.`,
    );
  }
  csNames[clashing] = renamed;
  return csNames;
};

/** The STJ extension-data member added when an object has both fixed properties and additionalProperties. */
const EXTENSION_DATA_PROPERTY =
  '    [JsonExtensionData]\n    public Dictionary<string, object?> AdditionalProperties { get; set; } = new();';

/** `class` or `record`, per `objectStyle`. */
const typeKeyword = (config: FullCSharpConfig): string => (config.objectStyle === 'record' ? 'record' : 'class');

/** `abstract` for a discriminated-union base, plain for a single-$ref `allOf` base, `sealed` otherwise. */
const classModifier = (
  name: string,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  if (polymorphism.bases.has(name)) return 'abstract';
  if (allOfBaseNames.has(name)) return '';
  return 'sealed';
};

/** Assemble one type declaration. Takes the raw schema `description` and formats the
 *  XML doc itself, so no caller repeats `formatXmlDoc(schema.description)`. */
const wrapDeclaration = (
  description: string | undefined,
  extraAttrLines: string[],
  modifier: string,
  keyword: string,
  name: string,
  extendsClause: string,
  body: string[],
  typeParams?: string,
): string => {
  const jsDoc = formatXmlDoc(description);
  const attrs = extraAttrLines.length ? `${extraAttrLines.join('\n')}\n` : '';
  const modStr = modifier ? `${modifier} ` : '';
  const bodyStr = body.length ? `${body.join('\n\n')}\n` : '';
  const generics = typeParams ? `<${typeParams}>` : '';
  // `partial` on every class/record so a consumer can extend a generated type from a file of
  // their own. `sealed`/`abstract` stay: they apply to the type as a whole across all parts.
  return `${jsDoc}${attrs}public ${modStr}partial ${keyword} ${sanitizeIdentifier(name)}${generics}${extendsClause}\n{\n${bodyStr}}`;
};

/** Generic template: `public sealed class PagedResult<T> { ... }`. Always sealed (never a base). */
const generateGenericTemplateType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
): string => {
  // Anchor names are emitted verbatim (matching $dynamicAnchor exactly, e.g. "T"), not
  // PascalCased like member names — only escaped for a reserved-keyword collision.
  const anchors = (ctx.templateAnchors.get(name) ?? []).map(escapeReservedKeyword);
  const props = generateProperties(schema, ctx, name, config);
  return wrapDeclaration(schema.description, [], 'sealed', typeKeyword(config), name, '', props, anchors.join(', '));
};

/** Abstract polymorphic base: `[JsonPolymorphic]`/`[JsonDerivedType]` + `public abstract class Pet { ... }`. */
const generatePolymorphicBaseType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
  polymorphism: PolymorphismClassification,
): string => {
  const base = polymorphism.bases.get(name)!;
  const attrLines = generatePolymorphicAttributes(base);
  // Exclude the discriminator property here too, for the same reason as on each
  // variant: [JsonPolymorphic]/[JsonDerivedType] own it entirely.
  const props = generateProperties(schema, ctx, name, config, new Set([base.discriminatorProperty]));
  return wrapDeclaration(schema.description, attrLines, 'abstract', typeKeyword(config), name, '', props);
};

/** A discriminated variant: `public sealed class Cat : Pet { ... }`, discriminator property excluded. */
const generateVariantType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
  variantInfo: VariantInfo,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  let workingSchema = schema;
  if (schema.allOf) {
    const refs = schema.allOf.filter(isRef);
    // A $ref to the variant's own base (the canonical OAS idiom, e.g. Cat: allOf:
    // [{$ref: Pet}, {...}]) is redundant, not a conflict — only a $ref to a *different*
    // schema is a genuine C# single-inheritance conflict.
    const otherBaseRefs = [...new Set(refs.map((r) => extractRefName(r.$ref)).filter((n): n is string => n !== null))].filter(
      (refName) => refName !== variantInfo.base,
    );
    if (otherBaseRefs.length > 0) {
      throw new Error(
        `Schema '${name}' is a discriminated variant of '${variantInfo.base}' but its 'allOf' also references ` +
          `'${otherBaseRefs.join("', '")}'. C# supports single inheritance only, and '${name}' already derives from '${variantInfo.base}'.`,
      );
    }
    // Only inline (non-$ref) allOf fragments merge into the body — the self-ref to the
    // base would duplicate members already provided by `: Pet` inheritance.
    const inlineSchemas = schema.allOf.filter((s): s is OpenAPIV3.SchemaObject => !isRef(s));
    const merged = mergeAllOfProperties(inlineSchemas, ctx.doc);
    workingSchema = {
      ...schema,
      properties: {...merged.properties, ...schema.properties},
      required: [...new Set([...merged.required, ...(schema.required ?? [])])],
    };
  }

  const props = generateProperties(workingSchema, ctx, name, config, new Set([variantInfo.discriminatorProperty]));
  const modifier = classModifier(name, allOfBaseNames, polymorphism);
  return wrapDeclaration(schema.description, [], modifier, typeKeyword(config), name, ` : ${sanitizeIdentifier(variantInfo.base)}`, props);
};

/** `allOf` with exactly one $ref: real inheritance. More than one $ref: warn + flatten. */
const generateAllOfType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  const allOfArr = schema.allOf!;
  const refs = allOfArr.filter(isRef);

  // Exactly one $ref is real C# inheritance: the base contributes its members through
  // `: Base`, so only the inline fragments merge into this type's own body. Anything
  // else flattens every entry (a multi-$ref intersection has no C# equivalent).
  let extendsClause = '';
  let mergeSource: SchemaOrRef[] = allOfArr;

  if (refs.length === 1) {
    const baseName = extractRefName(refs[0]!.$ref);
    if (!baseName) throw new Error(`Unsupported $ref format in '${name}'.allOf: ${refs[0]!.$ref}`);
    extendsClause = ` : ${sanitizeIdentifier(baseName)}`;
    mergeSource = allOfArr.filter((entry): entry is OpenAPIV3.SchemaObject => !isRef(entry));
  } else if (refs.length > 1) {
    console.warn(
      `Warning: '${name}' uses multiple $refs in allOf. C# has no intersection types — flattening all referenced and inline properties into a single type.`,
    );
  }

  const merged = mergeAllOfProperties(mergeSource, ctx.doc);
  const props = generateProperties({properties: merged.properties, required: merged.required}, ctx, name, config);
  const modifier = classModifier(name, allOfBaseNames, polymorphism);
  return wrapDeclaration(schema.description, [], modifier, typeKeyword(config), name, extendsClause, props);
};

/** Plain object: fixed properties and/or additionalProperties (including the pure-dictionary shape). */
const generateObjectType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  const hasProperties = schema.properties && Object.keys(schema.properties).length > 0;
  const hasAdditionalProps = schema.additionalProperties !== undefined && schema.additionalProperties !== false;
  const modifier = classModifier(name, allOfBaseNames, polymorphism);

  if (!hasProperties && hasAdditionalProps) {
    // Always `class`, never `record`, regardless of `objectStyle`: C# records may only
    // inherit from `object` or another record (CS8864), and `Dictionary<,>` is neither.
    return wrapDeclaration(schema.description, [], modifier, 'class', name, ` : ${dictionaryType(schema, ctx, name)}`, []);
  }

  const props = generateProperties(schema, ctx, name, config);
  if (hasAdditionalProps) {
    console.warn(
      `Warning: '${name}' has fixed properties and additionalProperties. Extra wire fields are captured via [JsonExtensionData] as untyped values rather than a precisely typed intersection (C# has no intersection types).`,
    );
    props.push(EXTENSION_DATA_PROPERTY);
  }

  return wrapDeclaration(schema.description, [], modifier, typeKeyword(config), name, '', props);
};

/**
 * Emit a synthesized inline object type (registered via `type-map.ts`'s
 * `registerInlineObjectType`). Always `sealed` — a synthesized type is never a
 * polymorphic base or an allOf base, since nothing in the spec can `$ref` it.
 *
 * Exported so `clients.ts` can emit the same shape for an inline request/response body —
 * those are discovered while walking operations, not `components.schemas`, so they're
 * emitted alongside the `{Tag}Client.cs` that referenced them instead of in Types.cs.
 */
export const generateInlineObjectType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
): string => {
  const hasAdditionalProps = schema.additionalProperties !== undefined && schema.additionalProperties !== false;
  const props = generateProperties(schema, ctx, name, config);

  if (hasAdditionalProps) {
    console.warn(
      `Warning: synthesized inline type '${sanitizeIdentifier(name)}' has fixed properties and additionalProperties. ` +
        `Extra wire fields are captured via [JsonExtensionData] as untyped values rather than a precisely typed intersection.`,
    );
    props.push(EXTENSION_DATA_PROPERTY);
  }

  return wrapDeclaration(schema.description, [], 'sealed', typeKeyword(config), name, '', props);
};

/** Named top-level enum. */
const generateNamedEnumType = (name: string, schema: OpenAPIV3.SchemaObject): string => {
  const values = schema.enum as (string | number | null)[];
  const varNames = readEnumVarNames(schema, name, values.length);
  const isNumeric = isNumericSchema(schema);
  return generateCsharpEnum({
    name,
    values,
    isNumeric,
    varNames,
    description: schema.description,
    deprecated: schema.deprecated === true,
  });
};

/** What is unsupported about a top-level schema, in the schema's own terms, for the error message. */
const describeUnsupportedShape = (schema: OpenAPIV3.SchemaObject): string => {
  const types = getNonNullTypes(schema);
  return types.length > 0 ? `type: ${types.map((t) => `'${t}'`).join(' | ')}` : 'no recognized type, properties or composition';
};

/** Pre-scan: names that are the single-$ref base of some other schema's `allOf` — emitted unsealed. */
const collectAllOfBaseNames = (schemas: Record<string, SchemaOrRef>): Set<string> => {
  const bases = new Set<string>();
  for (const schema of Object.values(schemas)) {
    if (isRef(schema) || !schema.allOf) continue;
    const refs = schema.allOf.filter(isRef);
    if (refs.length === 1) {
      const baseName = extractRefName(refs[0]!.$ref);
      if (baseName) bases.add(baseName);
    }
  }
  return bases;
};

/**
 * Generate the full contents of `Types.cs`: usings, namespace, every DTO/enum/generic
 * template/polymorphic hierarchy, and any inline types synthesized along the way.
 *
 * @param classification - Pre-computed generics classification; pass the result already
 *   computed by `generateCode` so `classifyGenerics`'s warnings aren't printed twice.
 */
export const generateCsharpTypes = (
  doc: OpenAPIV3.Document,
  config: CSharpCodegenConfig,
  classification?: GenericsClassification,
): string => {
  const fullConfig = applyCSharpCodegenDefaults(config);
  const schemas = doc.components?.schemas;

  const header = [
    '// <auto-generated>',
    '//     Generated by OpenCodegen - do not edit manually.',
    '// </auto-generated>',
    '',
    '#nullable enable',
    '',
    'using System;',
    'using System.Collections.Generic;',
    'using System.Text.Json;',
    'using System.Text.Json.Serialization;',
    '',
    `namespace ${fullConfig.namespace};`,
    '',
  ];

  if (!schemas || Object.keys(schemas).length === 0) {
    return [...header, '// No schemas found in the OpenAPI spec.', ''].join('\n');
  }

  const ctx = createCsharpContext(doc, classification ?? classifyGenerics(doc));
  const polymorphism = classifyPolymorphism(schemas);
  const allOfBaseNames = collectAllOfBaseNames(schemas);

  const declarations: string[] = [];

  for (const [name, schema] of Object.entries(schemas)) {
    if (ctx.concreteInstantiations.has(name)) continue; // substituted inline at call sites, never emitted

    if (ctx.genericTemplates.has(name)) {
      if (isRef(schema)) throw new Error(`Generic template '${name}' cannot be a bare $ref.`);
      declarations.push(generateGenericTemplateType(name, schema, ctx, fullConfig));
      continue;
    }

    if (polymorphism.bases.has(name)) {
      if (isRef(schema)) throw new Error(`Polymorphic base '${name}' cannot be a bare $ref.`);
      declarations.push(generatePolymorphicBaseType(name, schema, ctx, fullConfig, polymorphism));
      continue;
    }

    const variantInfo = polymorphism.variantOf.get(name);
    if (variantInfo) {
      if (isRef(schema)) throw new Error(`Discriminated variant '${name}' cannot be a bare $ref.`);
      declarations.push(generateVariantType(name, schema, ctx, fullConfig, variantInfo, allOfBaseNames, polymorphism));
      continue;
    }

    if (isRef(schema)) {
      throw new Error(
        `Top-level schema '${name}' is a bare $ref. C# has no type-alias equivalent — inline the referenced schema or remove the indirection.`,
      );
    }

    if (schema.enum && Array.isArray(schema.enum)) {
      declarations.push(generateNamedEnumType(name, schema));
      continue;
    }

    if (schema.allOf) {
      declarations.push(generateAllOfType(name, schema, ctx, fullConfig, allOfBaseNames, polymorphism));
      continue;
    }

    const unionVariants = schema.oneOf ?? schema.anyOf;
    if (unionVariants) {
      throw new Error(
        `Schema '${name}' uses an undiscriminated oneOf/anyOf with ${unionVariants.length} branches. ` +
          `C# has no union types, and OpenCodegen does not generate a union-wrapper type. ` +
          `Add a 'discriminator' (for a real polymorphic hierarchy) or restructure the schema.`,
      );
    }

    const isObjectShaped =
      schema.type === 'object' ||
      (schema.type === undefined &&
        (schema.properties !== undefined ||
          (schema.additionalProperties !== undefined && schema.additionalProperties !== false)));

    if (isObjectShaped) {
      declarations.push(generateObjectType(name, schema, ctx, fullConfig, allOfBaseNames, polymorphism));
      continue;
    }

    if (isResolvedThroughRef(schema)) {
      // Resolve-through alias (a bare primitive, or the any-JSON `{}`): nothing is emitted;
      // every $ref to it resolves straight to its C# type at the reference site instead
      // (type-map.ts's $ref branch).
      continue;
    }

    throw new Error(
      `Schema '${name}' has an unsupported top-level shape for C# generation (${describeUnsupportedShape(schema)}). ` +
        `C# has no type-alias construct, so only an object, enum, allOf, discriminated union, bare primitive or ` +
        `any-JSON ({}) schema can be a top-level schema. Give an array or other shape a home as a property ` +
        `of a named object, or inline it where it is used.`,
    );
  }

  // Drain synthesized inline object types. Re-reads `.length` each iteration (not
  // `for...of`) because emitting one can discover further nested inline objects.
  const inlineObjectDeclarations: string[] = [];
  for (let i = 0; i < ctx.inlineObjects.length; i++) {
    const obj = ctx.inlineObjects[i]!;
    inlineObjectDeclarations.push(generateInlineObjectType(obj.name, obj.schema, ctx, fullConfig));
  }

  const parts = [...header, '// Schemas', ...declarations.flatMap((d) => [d, ''])];

  if (inlineObjectDeclarations.length > 0) {
    parts.push('// Inline object types (synthesized from inline schemas with no home in components.schemas)');
    for (const decl of inlineObjectDeclarations) {
      parts.push(decl);
      parts.push('');
    }
  }

  if (ctx.inlineEnums.length > 0) {
    parts.push('// Inline enums');
    for (const enumInfo of ctx.inlineEnums) {
      parts.push(generateCsharpEnum(enumInfo));
      parts.push('');
    }
  }

  return parts.join('\n');
};
