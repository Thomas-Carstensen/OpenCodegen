import type {OpenAPIV3} from 'openapi-types';
import {applyCSharpCodegenDefaults, type CSharpCodegenConfig} from '../../config/schema.js';
import {isRef, resolveIfRef, extractRefName} from '../../parser/resolver.js';
import {classifyGenerics, type GenericsClassification} from '../generics.js';
import {escapeReservedKeyword, formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier} from './identifiers.js';
import {readEnumVarNames} from '../schema-extensions.js';
import {generateCsharpEnum} from './enums.js';
import {classifyPolymorphism, generatePolymorphicAttributes, type PolymorphismClassification, type VariantInfo} from './polymorphism.js';
import {
  createCsharpContext,
  getAdditionalPropertiesType,
  isPrimitiveAliasSchema,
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

  const csName = sanitizeIdentifier(propName);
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
  const lines: string[] = [];
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    if (excludeProps?.has(propName)) continue;
    lines.push(generatePropertyDeclaration(propName, propSchema, required.has(propName), ctx, parentName, config));
  }
  return lines;
};

/** The STJ extension-data member added when an object has both fixed properties and additionalProperties. */
const EXTENSION_DATA_PROPERTY =
  '    [JsonExtensionData]\n    public Dictionary<string, object?> AdditionalProperties { get; set; } = new();';

/** `class` or `record`, per `objectStyle`. */
const typeKeyword = (config: FullCSharpConfig): string => (config.objectStyle === 'record' ? 'record' : 'class');

/**
 * `abstract` for a discriminated-union base, `` (plain) for a schema that's the target
 * of a single-$ref `allOf` inheritance elsewhere, `sealed` otherwise. Computed the same
 * way for every emission path so the sealed-unless-derived-from rule can't drift
 * between object/allOf/variant emission.
 */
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
  return `${jsDoc}${attrs}public ${modStr}${keyword} ${sanitizeIdentifier(name)}${generics}${extendsClause}\n{\n${bodyStr}}`;
};

/** Generic template: `public sealed class PagedResult<T> { ... }`. Always sealed (never a base). */
const generateGenericTemplateType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  config: FullCSharpConfig,
): string => {
  // Anchor names are emitted verbatim as generic type parameters (matching the spec's
  // $dynamicAnchor exactly, e.g. "T"/"TKey") — not PascalCased like member names, just
  // defensively escaped in case one happens to collide with a reserved keyword.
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
    // A $ref to the variant's own base (the canonical OAS polymorphism idiom — the base
    // is both the discriminator's oneOf branch AND the allOf parent, e.g. Cat: allOf:
    // [{$ref: Pet}, {...}]) is redundant, not a conflict: real inheritance already
    // carries Pet's members. Only a $ref to a *different* schema is a genuine C#
    // single-inheritance conflict.
    const otherBaseRefs = [...new Set(refs.map((r) => extractRefName(r.$ref)).filter((n): n is string => n !== null))].filter(
      (refName) => refName !== variantInfo.base,
    );
    if (otherBaseRefs.length > 0) {
      throw new Error(
        `Schema '${name}' is a discriminated variant of '${variantInfo.base}' but its 'allOf' also references ` +
          `'${otherBaseRefs.join("', '")}'. C# supports single inheritance only, and '${name}' already derives from '${variantInfo.base}'.`,
      );
    }
    // Only inline (non-$ref) allOf fragments merge into the variant's own body. The
    // self-ref to the base contributes nothing here — merging the base's own resolved
    // properties would duplicate members already provided by `: Pet` inheritance.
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
    const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx, name);
    // Always `class`, never `record`, regardless of `objectStyle`: C# records may only
    // inherit from `object` or another record (CS8864), and `Dictionary<,>` is neither.
    // This is the only declaration the emitter derives from a BCL type — every other
    // `extends` clause here targets a generated type, which follows `objectStyle` and so
    // stays keyword-consistent with its base on its own.
    return wrapDeclaration(schema.description, [], modifier, 'class', name, ` : Dictionary<string, ${valueType}>`, []);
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
 * `registerInlineObjectType`). Reuses the same property-emission logic as a plain named
 * object — the guard clause in `type-map.ts` only synthesizes for the plain
 * "object with fixed properties" shape (inline `allOf`, oneOf/discriminator, and generics
 * on an inline schema all stay unsupported), so there's no base-class/polymorphism
 * concern to thread through here: every synthesized type is `sealed`, never a
 * polymorphic base, and never an allOf base (nothing can `$ref` it — it has no name in
 * the spec, only a generated one).
 *
 * Exported so `clients.ts` can emit the identical declaration shape for an inline
 * request/response body: those are discovered while walking operations, not while
 * walking `components.schemas`, so Types.cs has no natural place for them — they're
 * emitted alongside the `{Tag}Client.cs` file that referenced them instead.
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
  const isNumeric = schema.type === 'integer' || schema.type === 'number';
  return generateCsharpEnum({
    name,
    values,
    isNumeric,
    varNames,
    description: schema.description,
    deprecated: schema.deprecated === true,
  });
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
 * template/polymorphic hierarchy, and any inline enums synthesized along the way.
 *
 * @param classification - Pre-computed generics classification. Pass the result already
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

    if (isPrimitiveAliasSchema(schema)) {
      // Resolve-through alias (C# has no type-alias construct): nothing is emitted for
      // the schema itself, referenced or not — every $ref to it resolves straight to
      // the primitive C# type at the reference site instead (see
      // `schemaToCsharpType`'s $ref branch in type-map.ts).
      continue;
    }

    throw new Error(
      `Schema '${name}' has an unsupported top-level shape for C# generation (type: '${String(schema.type)}'). ` +
        `C# has no direct equivalent of a top-level type alias for a bare array — give it a home ` +
        `as a property of a named object, or define it as an object/enum/allOf/discriminated schema instead.`,
    );
  }

  // Drain synthesized inline object types discovered while walking the schemas above.
  // A `for` re-reading `.length` each iteration (not `for...of`) because emitting one
  // inline object's own properties can discover further nested inline objects — pushed
  // onto this same `ctx.inlineObjects` array — that must also be emitted here.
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
