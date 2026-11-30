import type {OpenAPIV3} from 'openapi-types';
import {
  hasAdditionalProperties,
  isNumericSchema,
  isObjectShaped,
  isPureDictionary,
  isRef,
  resolveIfRef,
  extractRefName,
  getNonNullTypes,
  mergeAllOf,
  type MergedProperty,
} from '../../parser/resolver.js';
import {formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier, verbatimIdentifier} from './identifiers.js';
import {readEnumVarNames} from '../schema-extensions.js';
import {JSON_ELEMENT} from './bcl.js';
import {generateCsharpEnum} from './enums.js';
import {
  classifyPolymorphism,
  generatePolymorphicAttributes,
  type PolymorphismClassification,
  type VariantInfo,
} from './polymorphism.js';
import {
  csharpDictionary,
  csharpSchemaName,
  dictionaryType,
  isResolvedThroughRef,
  resolveRequiredNullableType,
  type CsharpGenerationContext,
  type InlineObjectType,
  type SchemaOrRef,
} from './type-map.js';
import {enumCompanionName, schemaScope, schemaTypeName, uniqueNamesWithWarning, type InlineScope} from '../naming.js';
import {CSHARP_FILE_HEADER} from '../file-headers.js';

/** A schema's own `properties`, owned by the schema itself. */
const ownProperties = (owner: string, schema: OpenAPIV3.SchemaObject, doc: OpenAPIV3.Document): MergedProperty[] =>
  mergeAllOf(doc, owner, {properties: schema.properties, required: schema.required});

/** The first `$ref` member of an `allOf`, the base class as NSwag keeps it, and the schema it names (null when none). */
const allOfBase = (allOf: SchemaOrRef[]): {ref: OpenAPIV3.ReferenceObject; name: string | null} | undefined => {
  const ref = allOf.find(isRef);
  return ref && {ref, name: extractRefName(ref.$ref)};
};

/** What an `allOf` type is made of: the base it derives from, and the properties it declares itself. */
interface AllOfMembers {
  /** The first `$ref` member, as NSwag keeps it, or null when every member is inline. */
  baseName: string | null;
  /** Every other member flattened through its own `allOf`, then the schema's own properties, which win a clash. */
  declared: MergedProperty[];
}

const splitAllOfMembers = (name: string, schema: OpenAPIV3.SchemaObject, doc: OpenAPIV3.Document): AllOfMembers => {
  const allOf = schema.allOf ?? [];
  const base = allOfBase(allOf);
  if (base && !base.name) throw new Error(`Unsupported $ref format in '${name}'.allOf: ${base.ref.$ref}`);
  const flattened = allOf.filter((member) => member !== base?.ref);
  return {
    baseName: base?.name ?? null,
    declared: mergeAllOf(doc, name, {allOf: flattened, properties: schema.properties, required: schema.required}),
  };
};

/** Every property a base chain declares, by name, for the `allOf` types of one run; each chain is walked once. */
type InheritedProperties = (baseName: string) => ReadonlyMap<string, MergedProperty>;

/** Every property a base chain declares, by name: the base's own declarations first, then its base's, and so on. */
const memoizeInheritedProperties = (doc: OpenAPIV3.Document): InheritedProperties => {
  const chains = new Map<string, Map<string, MergedProperty>>();
  return (baseName) => {
    const known = chains.get(baseName);
    if (known) return known;
    const inherited = new Map<string, MergedProperty>();
    const seen = new Set<string>();
    let current: string | null = baseName;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const schema: SchemaOrRef | undefined = doc.components?.schemas?.[current];
      if (!schema || isRef(schema)) break;
      const members: AllOfMembers = schema.allOf
        ? splitAllOfMembers(current, schema, doc)
        : {baseName: null, declared: ownProperties(current, schema, doc)};
      for (const property of members.declared) {
        if (!inherited.has(property.name)) inherited.set(property.name, property);
      }
      current = members.baseName;
    }
    chains.set(baseName, inherited);
    return inherited;
  };
};

/**
 * Whether a property the type declares is already declared by its base chain, and so left out. Redeclaring it
 * would hide the inherited member, which `TreatWarningsAsErrors` turns into a build failure, so the two
 * declarations must resolve to the same C# type, or generation stops naming both.
 */
const isDeclaredByBase = (
  typeName: string,
  property: MergedProperty,
  inherited: MergedProperty | undefined,
  ctx: CsharpGenerationContext,
): boolean => {
  if (!inherited) return false;
  const typeOf = (p: MergedProperty): string =>
    resolveRequiredNullableType(p.schema, ctx, p.required, schemaScope(ctx.names, p.owner), p.name).type;
  const declaredType = typeOf(property);
  const inheritedType = typeOf(inherited);
  if (declaredType === inheritedType) return true;
  throw new Error(
    `Schema '${typeName}' declares property '${property.name}' (from '${property.owner}') as '${declaredType}', but its base ` +
      `class already declares it (from '${inherited.owner}') as '${inheritedType}'. C# cannot redeclare an inherited ` +
      `member with another type. Make the two declarations agree in the spec.`,
  );
};

/**
 * Generate one property declaration (XML doc, `[Obsolete]`, `[JsonPropertyName]` with the wire name, the
 * required/nullable cross-product, and the setter style). The wire name is always written, so a naming policy in
 * the serializer options cannot change it: `OuterPolygon` stays `OuterPolygon` under the web defaults' camelCase.
 * `scope` is the schema (or inline object) that owns the property, which names any inline type synthesised from it.
 */
const generatePropertyDeclaration = (
  propName: string,
  csName: string,
  propSchema: SchemaOrRef,
  isRequired: boolean,
  ctx: CsharpGenerationContext,
  scope: InlineScope,
): string => {
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, propSchema);
  // Shared with method.ts's parameter resolution so the required/nullable cross-product
  // is stated in exactly one place.
  const {type: fullType} = resolveRequiredNullableType(propSchema, ctx, isRequired, scope, propName);

  const requiredModifier = isRequired ? 'required ' : '';
  const accessor = ctx.config.setterStyle === 'set' ? 'get; set;' : 'get; init;';

  const description = resolved.description;
  const isDeprecated = resolved.deprecated === true;

  const jsDoc = formatXmlDoc(description, '    ');
  const obsolete = isDeprecated ? '    [global::System.Obsolete]\n' : '';
  const jsonAttr = `    [global::System.Text.Json.Serialization.JsonPropertyName(${formatCsharpStringLiteral(propName)})]\n`;

  return `${jsDoc}${obsolete}${jsonAttr}    public ${requiredModifier}${fullType} ${csName} { ${accessor} }`;
};

/** How `generateProperties` treats a property list beyond emitting every member. */
interface PropertyOptions {
  /** Names left out (the discriminator of a polymorphic type, which `[JsonPolymorphic]` owns). */
  exclude?: Set<string>;
  /** The scope every property is named in. Absent, each is named under the schema that declares it (`owner`). */
  scope?: InlineScope;
}

/**
 * Generate every property declaration of the type `typeName` (its emitted C# name), in the given order,
 * optionally excluding names (used to drop the discriminator property from a
 * polymorphic variant — System.Text.Json's `[JsonDerivedType]` handles it, so declaring
 * it again as a regular member would be redundant).
 */
const generateProperties = (
  properties: MergedProperty[],
  ctx: CsharpGenerationContext,
  typeName: string,
  {exclude, scope}: PropertyOptions = {},
): string[] => {
  const entries = properties.filter((property) => !exclude?.has(property.name));
  const csNames = resolveMemberNames(
    entries.map((property) => property.name),
    typeName,
  );
  const clash = entries.find((_, i) => csNames[i] === EXTENSION_DATA_NAME);
  if (clash && ctx.config.additionalProperties === 'extensionData') {
    throw new Error(
      `Schema '${typeName}' has the property '${clash.name}', which becomes '${EXTENSION_DATA_NAME}', the member ` +
        `additionalProperties: 'extensionData' adds for unknown fields. Rename the property in the spec, or use 'ignore'.`,
    );
  }
  return entries.map((property, i) =>
    generatePropertyDeclaration(
      property.name,
      csNames[i]!,
      property.schema,
      property.required,
      ctx,
      scope ?? schemaScope(ctx.names, property.owner),
    ),
  );
};

/**
 * The C# member name of each property, in order. A member may not share its enclosing type's
 * name (CS0542), so such a property becomes `{Type}Value`. Two properties that become one name
 * (`user_id`, `userId`) are told apart by `uniqueMemberNames`, the later in wire-name order taking
 * a numeral suffix, with a warning. `[JsonPropertyName]` keeps every wire name.
 */
const resolveMemberNames = (propNames: string[], typeCsName: string): string[] => {
  const members = propNames.map((wireName) => {
    const name = sanitizeIdentifier(wireName);
    return {wireName, name: name === typeCsName ? `${typeCsName}Value` : name};
  });
  return uniqueNamesWithWarning(
    members,
    '',
    new Set([typeCsName]),
    `properties of '${typeCsName}' become the same C# name`,
  );
};

/** The name of the extension-data member, as NSwag names it. */
const EXTENSION_DATA_NAME = 'AdditionalProperties';

/** The `[JsonExtensionData]` member that keeps the JSON fields a type does not declare, of `type` and initialised by `init`. */
const extensionDataProperty = (type: string, init: string): string =>
  '    [global::System.Text.Json.Serialization.JsonExtensionData]\n' +
  `    public ${type} ${EXTENSION_DATA_NAME} { get; set; } = ${init};`;

/** The STJ extension-data member added when an object has both fixed properties and additionalProperties. */
const UNTYPED_EXTENSION_DATA_PROPERTY = extensionDataProperty(csharpDictionary('string', 'object?'), 'new()');

/** The extension-data member of `additionalProperties: 'extensionData'`, initialised empty. */
const JSON_ELEMENT_EXTENSION_DATA_PROPERTY = extensionDataProperty(
  `global::System.Collections.Generic.IDictionary<string, ${JSON_ELEMENT}>`,
  `new ${csharpDictionary('string', JSON_ELEMENT)}()`,
);

/**
 * The extension-data member of a root type (a type with no generated base) under `additionalProperties:
 * 'extensionData'`, unless its schema forbids additional properties. Only roots get one, since System.Text.Json
 * rejects a second extension-data member in one hierarchy, and a derived type reads its unknown fields into its root's.
 */
const rootExtensionData = (schema: OpenAPIV3.SchemaObject, ctx: CsharpGenerationContext): string[] =>
  ctx.config.additionalProperties === 'extensionData' && schema.additionalProperties !== false
    ? [JSON_ELEMENT_EXTENSION_DATA_PROPERTY]
    : [];

/**
 * The extension-data member of a plain or inline object, which is always a root. With `'ignore'`, an object that
 * declares both fixed properties and `additionalProperties` still keeps its extra fields, as untyped values, with a
 * warning naming `label`, as it did before the option existed.
 */
const objectExtensionData = (label: string, schema: OpenAPIV3.SchemaObject, ctx: CsharpGenerationContext): string[] => {
  if (ctx.config.additionalProperties === 'extensionData') return rootExtensionData(schema, ctx);
  if (!hasAdditionalProperties(schema)) return [];
  console.warn(
    `Warning: ${label} has fixed properties and additionalProperties. Extra wire fields are captured via [JsonExtensionData] as untyped values rather than a precisely typed intersection (C# has no intersection types).`,
  );
  return [UNTYPED_EXTENSION_DATA_PROPERTY];
};

/** `class` or `record`, per `objectStyle`. */
const typeKeyword = (ctx: CsharpGenerationContext): string =>
  ctx.config.objectStyle === 'record' ? 'record' : 'class';

/** `abstract` for a discriminated-union base, plain for an `allOf` base class, `sealed` otherwise. */
const classModifier = (name: string, allOfBaseNames: Set<string>, polymorphism: PolymorphismClassification): string => {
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
  typeName: string,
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
  return `${jsDoc}${attrs}public ${modStr}partial ${keyword} ${typeName}${generics}${extendsClause}\n{\n${bodyStr}}`;
};

/** Generic template: `public sealed class PagedResult<T> { ... }`. Always sealed (never a base). */
const generateGenericTemplateType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
): string => {
  // Anchor names are emitted verbatim (matching $dynamicAnchor exactly, e.g. "T"), not
  // PascalCased like member names — only escaped for a reserved-keyword collision.
  const anchors = (ctx.templateAnchors.get(name) ?? []).map((anchor) =>
    verbatimIdentifier(anchor, `Generic template '${name}' has the $dynamicAnchor`),
  );
  const typeName = csharpSchemaName(ctx, name);
  const props = [
    ...generateProperties(ownProperties(name, schema, ctx.doc), ctx, typeName),
    ...rootExtensionData(schema, ctx),
  ];
  return wrapDeclaration(schema.description, [], 'sealed', typeKeyword(ctx), typeName, '', props, anchors.join(', '));
};

/** Abstract polymorphic base: `[JsonPolymorphic]`/`[JsonDerivedType]` + `public abstract class Pet { ... }`. */
const generatePolymorphicBaseType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  polymorphism: PolymorphismClassification,
): string => {
  const base = polymorphism.bases.get(name)!;
  const attrLines = generatePolymorphicAttributes(base, (variant) => csharpSchemaName(ctx, variant));
  const typeName = csharpSchemaName(ctx, name);
  // Exclude the discriminator property here too, for the same reason as on each
  // variant: [JsonPolymorphic]/[JsonDerivedType] own it entirely.
  const exclude = new Set([base.discriminatorProperty]);
  const props = [
    ...generateProperties(ownProperties(name, schema, ctx.doc), ctx, typeName, {exclude}),
    ...rootExtensionData(schema, ctx),
  ];
  return wrapDeclaration(schema.description, attrLines, 'abstract', typeKeyword(ctx), typeName, '', props);
};

/** A discriminated variant: `public sealed class Cat : Pet { ... }`, discriminator property excluded. */
const generateVariantType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  variantInfo: VariantInfo,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  if (schema.allOf) {
    const refs = schema.allOf.filter(isRef);
    // A $ref to the variant's own base (the canonical OAS idiom, e.g. Cat: allOf:
    // [{$ref: Pet}, {...}]) is redundant, not a conflict — only a $ref to a *different*
    // schema is a genuine C# single-inheritance conflict.
    const otherBaseRefs = [
      ...new Set(refs.map((r) => extractRefName(r.$ref)).filter((n): n is string => n !== null)),
    ].filter((refName) => refName !== variantInfo.base);
    if (otherBaseRefs.length > 0) {
      throw new Error(
        `Schema '${name}' is a discriminated variant of '${variantInfo.base}' but its 'allOf' also references ` +
          `'${otherBaseRefs.join("', '")}'. C# supports single inheritance only, and '${name}' already derives from '${variantInfo.base}'.`,
      );
    }
  }

  // Only inline (non-$ref) allOf fragments merge into the body — the self-ref to the
  // base would duplicate members already provided by `: Pet` inheritance.
  const inlineFragments = (schema.allOf ?? []).filter((member) => !isRef(member));
  const properties = mergeAllOf(ctx.doc, name, {
    allOf: inlineFragments,
    properties: schema.properties,
    required: schema.required,
  });
  const typeName = csharpSchemaName(ctx, name);
  const props = generateProperties(properties, ctx, typeName, {exclude: new Set([variantInfo.discriminatorProperty])});
  const modifier = classModifier(name, allOfBaseNames, polymorphism);
  return wrapDeclaration(
    schema.description,
    [],
    modifier,
    typeKeyword(ctx),
    typeName,
    ` : ${csharpSchemaName(ctx, variantInfo.base)}`,
    props,
  );
};

/**
 * `allOf`: the first $ref is the base class, as NSwag keeps it, and every other member is flattened into this
 * type with its full property set. A property the base chain already declares is left out (see `isDeclaredByBase`).
 */
const generateAllOfType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  inheritedProperties: InheritedProperties,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  const {baseName, declared} = splitAllOfMembers(name, schema, ctx.doc);
  const inherited = baseName ? inheritedProperties(baseName) : new Map<string, MergedProperty>();
  const ownDeclared = declared.filter(
    (property) => !isDeclaredByBase(name, property, inherited.get(property.name), ctx),
  );

  const typeName = csharpSchemaName(ctx, name);
  const props = [
    ...generateProperties(ownDeclared, ctx, typeName),
    ...(baseName ? [] : rootExtensionData(schema, ctx)),
  ];
  const extendsClause = baseName ? ` : ${csharpSchemaName(ctx, baseName)}` : '';
  const modifier = classModifier(name, allOfBaseNames, polymorphism);
  return wrapDeclaration(schema.description, [], modifier, typeKeyword(ctx), typeName, extendsClause, props);
};

/** Plain object: fixed properties and/or additionalProperties (including the pure-dictionary shape). */
const generateObjectType = (
  name: string,
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  allOfBaseNames: Set<string>,
  polymorphism: PolymorphismClassification,
): string => {
  const modifier = classModifier(name, allOfBaseNames, polymorphism);
  const typeName = csharpSchemaName(ctx, name);

  if (isPureDictionary(schema)) {
    // Always `class`, never `record`, regardless of `objectStyle`: C# records may only
    // inherit from `object` or another record (CS8864), and `Dictionary<,>` is neither.
    return wrapDeclaration(
      schema.description,
      [],
      modifier,
      'class',
      typeName,
      ` : ${dictionaryType(schema, ctx, name, schemaScope(ctx.names, name))}`,
      [],
    );
  }

  const props = [
    ...generateProperties(ownProperties(name, schema, ctx.doc), ctx, typeName),
    ...objectExtensionData(`'${name}'`, schema, ctx),
  ];
  return wrapDeclaration(schema.description, [], modifier, typeKeyword(ctx), typeName, '', props);
};

/**
 * Emit a synthesized inline object type (registered via `type-map.ts`'s
 * `registerInlineObjectType`). Always `sealed` — a synthesized type is never a
 * polymorphic base or an allOf base, since nothing in the spec can `$ref` it.
 */
const generateInlineObjectType = ({name, schema, scope}: InlineObjectType, ctx: CsharpGenerationContext): string => {
  const props = [
    ...generateProperties(ownProperties(name, schema, ctx.doc), ctx, name, {scope}),
    ...objectExtensionData(`synthesized inline type '${name}'`, schema, ctx),
  ];
  return wrapDeclaration(schema.description, [], 'sealed', typeKeyword(ctx), name, '', props);
};

/** Named top-level enum, with the converter the name table settled for a string one. */
const generateNamedEnumType = (name: string, schema: OpenAPIV3.SchemaObject, ctx: CsharpGenerationContext): string => {
  const values: (string | number | null)[] = schema.enum!;
  const varNames = readEnumVarNames(schema, name, values.length);
  const isNumeric = isNumericSchema(schema);
  return generateCsharpEnum(
    {
      name: csharpSchemaName(ctx, name),
      values,
      isNumeric,
      converter: isNumeric ? undefined : enumCompanionName(ctx.names, schemaTypeName(ctx.names, name)),
      varNames,
      description: schema.description,
      deprecated: schema.deprecated === true,
    },
    ctx.config.openEnums,
  );
};

/** What is unsupported about a top-level schema, in the schema's own terms, for the error message. */
const describeUnsupportedShape = (schema: OpenAPIV3.SchemaObject): string => {
  const types = getNonNullTypes(schema);
  return types.length > 0
    ? `type: ${types.map((t) => `'${t}'`).join(' | ')}`
    : 'no recognized type, properties or composition';
};

/** Pre-scan: names that are the first $ref of some other schema's `allOf`, so its base class — emitted unsealed. */
const collectAllOfBaseNames = (schemas: Record<string, SchemaOrRef>): Set<string> => {
  const bases = new Set<string>();
  for (const schema of Object.values(schemas)) {
    if (isRef(schema) || !schema.allOf) continue;
    const baseName = allOfBase(schema.allOf)?.name;
    if (baseName) bases.add(baseName);
  }
  return bases;
};

/**
 * One declaration per `components.schemas` entry C# emits, in spec order. An inline type a schema reaches is queued
 * on `ctx`, and declared after them.
 */
const generateSchemaDeclarations = (ctx: CsharpGenerationContext): string[] => {
  const schemas = ctx.doc.components?.schemas ?? {};
  const polymorphism = classifyPolymorphism(schemas);
  const allOfBaseNames = collectAllOfBaseNames(schemas);
  const inheritedProperties = memoizeInheritedProperties(ctx.doc);

  const declarations: string[] = [];
  for (const [name, schema] of Object.entries(schemas)) {
    if (ctx.concreteInstantiations.has(name)) continue; // substituted inline at call sites, never emitted

    if (ctx.genericTemplates.has(name)) {
      if (isRef(schema)) throw new Error(`Generic template '${name}' cannot be a bare $ref.`);
      declarations.push(generateGenericTemplateType(name, schema, ctx));
      continue;
    }

    if (polymorphism.bases.has(name)) {
      if (isRef(schema)) throw new Error(`Polymorphic base '${name}' cannot be a bare $ref.`);
      declarations.push(generatePolymorphicBaseType(name, schema, ctx, polymorphism));
      continue;
    }

    const variantInfo = polymorphism.variantOf.get(name);
    if (variantInfo) {
      if (isRef(schema)) throw new Error(`Discriminated variant '${name}' cannot be a bare $ref.`);
      declarations.push(generateVariantType(name, schema, ctx, variantInfo, allOfBaseNames, polymorphism));
      continue;
    }

    if (isRef(schema)) {
      throw new Error(
        `Top-level schema '${name}' is a bare $ref. C# has no type-alias equivalent — inline the referenced schema or remove the indirection.`,
      );
    }

    if (schema.enum && Array.isArray(schema.enum)) {
      declarations.push(generateNamedEnumType(name, schema, ctx));
      continue;
    }

    if (schema.allOf) {
      declarations.push(generateAllOfType(name, schema, ctx, inheritedProperties, allOfBaseNames, polymorphism));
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

    if (isObjectShaped(schema)) {
      declarations.push(generateObjectType(name, schema, ctx, allOfBaseNames, polymorphism));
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
  return declarations;
};

/**
 * Every inline object queued on `ctx`. Re-reads `.length` each iteration (not `for...of`) because emitting one can
 * queue further nested inline objects and enums, so the enums are declared only after this has run.
 */
const generateInlineObjectDeclarations = (ctx: CsharpGenerationContext): string[] => {
  const declarations: string[] = [];
  for (let i = 0; i < ctx.inlineObjects.length; i++) {
    declarations.push(generateInlineObjectType(ctx.inlineObjects[i]!, ctx));
  }
  return declarations;
};

/**
 * Generate the full contents of `Types.cs`: every DTO, enum, generic template and polymorphic hierarchy of
 * `components.schemas`, then every inline type synthesised in the run. `generateCsharpCode` calls it after the
 * client files, so the inline types of operations are queued on `ctx` too and every type of the run lands here.
 */
export const generateCsharpTypes = (ctx: CsharpGenerationContext): string => {
  const schemaDeclarations = generateSchemaDeclarations(ctx);
  const objectDeclarations = generateInlineObjectDeclarations(ctx);
  const enumDeclarations = ctx.inlineEnums.map((enumInfo) => generateCsharpEnum(enumInfo, ctx.config.openEnums));

  const sections: [string, string[]][] = [
    ['// Schemas', schemaDeclarations],
    ['// Inline object types (synthesized from inline schemas with no home in components.schemas)', objectDeclarations],
    ['// Inline enums', enumDeclarations],
  ];
  const body = sections
    .filter(([, declarations]) => declarations.length > 0)
    .flatMap(([title, declarations]) => [title, ...declarations.flatMap((declaration) => [declaration, ''])]);

  return [
    ...CSHARP_FILE_HEADER,
    '',
    '#nullable enable',
    '',
    `namespace ${ctx.config.namespace};`,
    '',
    ...(body.length > 0 ? body : ['// The OpenAPI spec declares no type to generate.', '']),
  ].join('\n');
};
