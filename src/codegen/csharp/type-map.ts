import type {OpenAPIV3} from 'openapi-types';
import {
  isRef,
  resolveIfRef,
  isNullable as checkNullable,
  getNonNullTypes,
  extractRefName,
} from '../../parser/resolver.js';
import {classifyGenerics, tryParseInstantiation, type GenericsClassification, type TypeParamBinding} from '../generics.js';
import {escapeReservedKeyword, sanitizeIdentifier, toPascalCase} from './identifiers.js';
import {readEnumVarNames} from '../schema-extensions.js';
import {type InlineEnum} from './enums.js';

export type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/**
 * An inline object schema (fixed `properties`, no `$ref`/name in `components.schemas`)
 * synthesized into a named type. See `registerInlineObjectType` for the naming rule.
 */
export interface InlineObjectType {
  /** Raw synthesized name (PascalCase already) — `sanitizeIdentifier` is applied at
   *  reference/emission points, same pattern as `InlineEnum.name`. */
  name: string;
  schema: OpenAPIV3.SchemaObject;
  /** Where this was derived from (`Asset.data`, `GetPetAsync.Body`, ...) — collision
   *  error messages only. */
  location: string;
}

/**
 * Context threaded through `schemaToCsharpType`. Deliberately smaller than the TS
 * `GenerationContext` — C# has no `dateType`/`int64Type`/`propertyNameStyle` knobs
 * (they dissolve into fixed mappings), so nothing here needs a `CSharpCodegenConfig`.
 */
export interface CsharpGenerationContext {
  doc: OpenAPIV3.Document;
  /** Inline enums synthesized during type resolution, collected for emission in Types.cs. */
  inlineEnums: InlineEnum[];
  /** Inline object schemas (fixed properties) synthesized into named types during type
   *  resolution, collected for emission — see `registerInlineObjectType`. */
  inlineObjects: InlineObjectType[];
  /** Sanitized inline-enum name -> the location it was synthesized from. Mirrors
   *  `inlineObjectsBySanitized`'s dedup-vs-collision role for `inlineEnums` (see the
   *  enum branch of `schemaToCsharpType`) — inline enums have no dedicated registration
   *  helper of their own, so this map is threaded directly rather than via a second
   *  `InlineEnum[]`-keyed structure. */
  inlineEnumsBySanitized: Map<string, string>;
  /** Sanitized `components.schemas` name -> its original spec name. Built once, because
   *  every synthesized inline type name has to be checked against all of them for a
   *  collision, and the schema names never change during a run. */
  sanitizedSchemaNames: Map<string, string>;
  /** Sanitized synthesized name -> the inline type registered under it. Kept alongside
   *  `inlineObjects` so a collision check is a lookup rather than a re-sanitizing scan. */
  inlineObjectsBySanitized: Map<string, InlineObjectType>;
  genericTemplates: Set<string>;
  concreteInstantiations: GenericsClassification['concreteInstantiations'];
  templateAnchors: Map<string, string[]>;
}

/** Build a fresh context (classification pre-computed once per generation run). */
export const createCsharpContext = (
  doc: OpenAPIV3.Document,
  classification?: GenericsClassification,
): CsharpGenerationContext => {
  const {genericTemplates, concreteInstantiations, templateAnchors} = classification ?? classifyGenerics(doc);
  const sanitizedSchemaNames = new Map<string, string>();
  for (const name of Object.keys(doc.components?.schemas ?? {})) {
    sanitizedSchemaNames.set(sanitizeIdentifier(name), name);
  }
  return {
    doc,
    inlineEnums: [],
    inlineObjects: [],
    inlineEnumsBySanitized: new Map(),
    sanitizedSchemaNames,
    inlineObjectsBySanitized: new Map(),
    genericTemplates,
    concreteInstantiations,
    templateAnchors,
  };
};

/** Human-readable location for error messages, e.g. "Pet.owner" or just "Pet". */
const describeLocation = (parentName?: string, propertyName?: string): string =>
  parentName && propertyName ? `${parentName}.${propertyName}` : parentName ?? propertyName ?? '<unnamed schema>';

/** True for the OAS 3.1 explicit-null-branch shape: `{type: "null"}` (bare or as a singleton array). */
const isNullBranch = (schema: SchemaOrRef): boolean => {
  if (isRef(schema)) return false;
  const t = (schema as unknown as {type?: string | string[]}).type;
  if (t === 'null') return true;
  if (Array.isArray(t) && t.length === 1 && t[0] === 'null') return true;
  return false;
};

/**
 * Result of nullability resolution: whether the schema is nullable, and the schema to
 * actually resolve a type from (the ASP.NET nullable-wrapper shape's non-null branch,
 * once unwrapped — never the wrapper itself).
 */
export interface NullableResolution {
  nullable: boolean;
  effective: SchemaOrRef;
}

/**
 * Resolve nullability for a schema, unwrapping the ASP.NET nullable-wrapper shape
 * (`oneOf: [{type: "null"}, {$ref: X}]` — both `oneOf` and `anyOf`) into `{nullable:
 * true, effective: X}` rather than treating it as a union. Also handles the plain OAS
 * 3.0 (`nullable: true`) and OAS 3.1 (`type` array containing `"null"`) forms via
 * `resolver.ts`'s `isNullable`.
 *
 * Detection rule for the wrapper shape: after filtering out `{type: "null"}` branches,
 * exactly one branch remains. More than one remaining branch is a true (unsupported)
 * union and is left for `schemaToCsharpType` to reject with a named error.
 */
export const resolveCsharpNullability = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
): NullableResolution => {
  const resolved = resolveIfRef(ctx.doc, schema);
  if (checkNullable(resolved)) {
    return {nullable: true, effective: schema};
  }

  if (!isRef(schema)) {
    const variants = schema.oneOf ?? schema.anyOf;
    if (variants && variants.length > 1) {
      const nonNull = variants.filter((v) => !isNullBranch(v));
      const hasNullBranch = nonNull.length < variants.length;
      if (hasNullBranch && nonNull.length === 1) {
        return {nullable: true, effective: nonNull[0]!};
      }
    }
  }

  return {nullable: false, effective: schema};
};

/**
 * Resolve a schema to its C# type string, unwrapping nullability first and appending
 * `?` when nullable. Used everywhere nullability matters but there is no separate
 * "required" concept to fold in (array items, dictionary values, generic type
 * parameter bindings) — property emission (types.ts) applies the fuller
 * required/nullable cross-product instead of calling this directly.
 */
export const resolveNullableType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  parentName?: string,
  propertyName?: string,
): string => {
  const {nullable, effective} = resolveCsharpNullability(schema, ctx);
  const typeStr = schemaToCsharpType(effective, ctx, parentName, propertyName);
  return nullable ? `${typeStr}?` : typeStr;
};

/**
 * Resolve a schema to its emitted C# type plus whether that emitted type is nullable,
 * applying the required/nullable cross-product the root `CLAUDE.md` documents: C# can't
 * distinguish "absent" from "null" on a member, so optional-and-non-nullable collapses
 * into a bare nullable member.
 *
 * Single source of that rule for both member kinds that need it — DTO properties
 * (`types.ts`) and method parameters (`method.ts`) — so the two can't drift. `nullable`
 * is returned as a real boolean; never re-derive it by sniffing `type` for a trailing
 * `?` (doing so previously caused a double schema resolution that double-emitted an
 * inline enum, a CS0101 error).
 */
export const resolveRequiredNullableType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  required: boolean,
  parentName?: string,
  propertyName?: string,
): {type: string; nullable: boolean} => {
  const {nullable, effective} = resolveCsharpNullability(schema, ctx);
  const typeStr = schemaToCsharpType(effective, ctx, parentName, propertyName);
  // The `?` is part of the returned type, so a caller never has to reconstruct it:
  // optional-and-non-nullable collapses to nullable here, once, for every consumer.
  const isNullable = nullable || !required;
  return {type: isNullable ? `${typeStr}?` : typeStr, nullable: isNullable};
};

/**
 * Resolve a generic instantiation's bindings to a C# type string like "Template<X, Y>".
 */
const resolveInstantiation = (
  template: string,
  typeParams: TypeParamBinding[],
  ctx: CsharpGenerationContext,
  parentName?: string,
): string => {
  const parts = typeParams.map((binding) => {
    if (binding.kind === 'ref') {
      return resolveNullableType({$ref: `#/components/schemas/${binding.name}`}, ctx, parentName);
    }
    return resolveNullableType(binding.schema, ctx, parentName);
  });
  return `${sanitizeIdentifier(template)}<${parts.join(', ')}>`;
};

/** What kind of anonymous schema a synthesized name was derived from. */
type SynthesizedKind = 'enum' | 'object';

/**
 * Guard a synthesized inline type name against *every* other name that will land in the
 * same C# namespace: `components.schemas` entries, synthesized inline objects, and
 * synthesized inline enums. All three are checked for both kinds — an enum and an object
 * colliding is a CS0101 duplicate exactly like two enums colliding, so neither path may
 * check only its own kind.
 *
 * Re-registering the *same* location is a dedup, not a collision (a schema can legitimately
 * be resolved more than once in a run), and returns `true` so the caller can return the
 * existing name without pushing a second emission entry. Any other clash throws, naming
 * both sources — OpenCodegen never silently disambiguates a synthesized name.
 */
const checkSynthesizedName = (
  sanitized: string,
  location: string,
  kind: SynthesizedKind,
  ctx: CsharpGenerationContext,
): boolean => {
  const schemaCollision = ctx.sanitizedSchemaNames.get(sanitized);
  if (schemaCollision) {
    throw new Error(
      `Inline ${kind} schema at '${location}' would synthesize the C# type name '${sanitized}', which collides ` +
        `with the existing components.schemas entry '${schemaCollision}'. Rename the conflicting property, or ` +
        `rename '${schemaCollision}', to avoid the collision — OpenCodegen will not silently disambiguate it.`,
    );
  }

  const enumLocation = ctx.inlineEnumsBySanitized.get(sanitized);
  const objectLocation = ctx.inlineObjectsBySanitized.get(sanitized)?.location;

  // Same kind AND same origin -> this is a re-resolution of one schema, not a clash.
  const sameKindLocation = kind === 'enum' ? enumLocation : objectLocation;
  if (sameKindLocation === location) return true;

  const clashLocation = sameKindLocation ?? (kind === 'enum' ? objectLocation : enumLocation);
  if (clashLocation !== undefined) {
    throw new Error(
      `Inline ${kind} schema at '${location}' would synthesize the C# type name '${sanitized}', which collides ` +
        `with the type already synthesized from '${clashLocation}'. Rename one of the conflicting ` +
        `properties — OpenCodegen will not silently disambiguate it.`,
    );
  }

  return false;
};

/** Build the "true undiscriminated union" guard-clause error, naming the schema/property. */
const undiscriminatedUnionError = (location: string): Error =>
  new Error(
    `Schema '${location}' uses an undiscriminated oneOf/anyOf with more than one branch. ` +
      `C# has no union types, and OpenCodegen does not generate a union-wrapper type. ` +
      `Add a 'discriminator' (for a real polymorphic hierarchy) or restructure the schema.`,
  );

/**
 * True for a schema shaped like a bare primitive alias — no `properties`, no
 * `additionalProperties`, no `allOf`/`oneOf`/`anyOf`, no `enum`, and whose non-null
 * type set (OAS 3.0 scalar `type` or OAS 3.1 array-form `type`) is exactly one of
 * `string`/`number`/`integer`/`boolean`. `object` and `array` are deliberately
 * excluded — they have deterministic C# types too (`Dictionary<...>`/`List<...>`), but
 * a top-level bare schema of either shape still has no home to synthesize a name from
 * and is not covered by this deviation; only the primitive case is.
 *
 * This is the only top-level schema shape C# can resolve *through* a `$ref` instead of
 * needing its own named type — C# has no type-alias construct. A real-world example:
 * Dalux FM's `FilePart = {type: "string", format: "binary", nullable: true}`. `types.ts`
 * emits nothing for a schema matching this shape; `schemaToCsharpType`'s `$ref` branch
 * substitutes the primitive type directly at every reference site instead, exactly as
 * if the referencing site had declared the schema inline.
 */
export const isPrimitiveAliasSchema = (schema: OpenAPIV3.SchemaObject): boolean => {
  if (schema.properties && Object.keys(schema.properties).length > 0) return false;
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) return false;
  if (schema.allOf || schema.oneOf || schema.anyOf) return false;
  if (schema.enum && Array.isArray(schema.enum)) return false;

  const nonNullTypes = getNonNullTypes(schema);
  if (nonNullTypes.length !== 1) return false;
  const soleType = nonNullTypes[0];
  return soleType === 'string' || soleType === 'number' || soleType === 'integer' || soleType === 'boolean';
};

/**
 * Convert an OpenAPI schema to a C# type string (never includes a trailing `?` —
 * callers combine that via `resolveCsharpNullability`/`resolveNullableType`).
 *
 * `parentName`/`propertyName` name the enclosing context, used both to synthesize
 * inline enum names (e.g. `PetStatus` for `Pet.status`) and in error messages for
 * schema shapes that require a name C# can't provide anonymously (inline objects,
 * inline allOf, true unions).
 */
export const schemaToCsharpType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  parentName?: string,
  propertyName?: string,
): string => {
  // $dynamicRef — inside a generic template body, this is the type parameter itself.
  const dynSchema = schema as unknown as {$dynamicRef?: string};
  if (dynSchema.$dynamicRef && typeof dynSchema.$dynamicRef === 'string') {
    // Verbatim anchor name, escaped the same way the template's own <T> declaration is
    // (see generateGenericTemplateType) — the two must agree exactly.
    return escapeReservedKeyword(dynSchema.$dynamicRef.slice(1));
  }

  // Inline generic binding at a use site: { allOf: [{$ref: Template}], $defs: {...} }
  if (!isRef(schema)) {
    const inlineInst = tryParseInstantiation(schema, ctx.genericTemplates, ctx.templateAnchors);
    if (inlineInst) {
      return resolveInstantiation(inlineInst.template, inlineInst.typeParams, ctx, parentName);
    }
  }

  // $ref — plain reference, or a named generic instantiation substituted inline.
  if (isRef(schema)) {
    const name = extractRefName(schema.$ref);
    if (!name) throw new Error(`Unsupported $ref format: ${schema.$ref}`);
    const inst = ctx.concreteInstantiations.get(name);
    if (inst) {
      return resolveInstantiation(inst.template, inst.typeParams, ctx, parentName);
    }

    // A $ref to a bare-primitive-alias schema (see `isPrimitiveAliasSchema`) resolves
    // straight through to the primitive C# type — `types.ts` never emits a class for
    // it, so `sanitizeIdentifier(name)` below would otherwise reference a type that
    // doesn't exist. Nullability of the reference site is unaffected by this branch:
    // it was already decided by `resolveCsharpNullability`, which reads the alias
    // target's own `nullable`/OAS 3.1 type-array shape before this function ever runs.
    const targetSchema = ctx.doc.components?.schemas?.[name];
    if (targetSchema && !isRef(targetSchema) && !ctx.genericTemplates.has(name) && isPrimitiveAliasSchema(targetSchema)) {
      return schemaToCsharpType(targetSchema, ctx, parentName, propertyName);
    }

    return sanitizeIdentifier(name);
  }

  const schemaObj = schema;
  const location = describeLocation(parentName, propertyName);

  // OAS 3.1 type array: derive the base type(s) from the non-null members.
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    const nonNullTypes = getNonNullTypes(schemaObj);
    if (nonNullTypes.length === 0) {
      throw new Error(`Schema '${location}' has type [null] with no other type — nothing to generate.`);
    }
    if (nonNullTypes.length === 1) {
      const singleTypeSchema = {...schemaObj, type: nonNullTypes[0]} as unknown as OpenAPIV3.SchemaObject;
      return schemaToCsharpType(singleTypeSchema, ctx, parentName, propertyName);
    }
    throw undiscriminatedUnionError(location);
  }

  // OAS 3.1 `const` shorthand, when no sibling `type` narrows it already — informational
  // only (no runtime validation is emitted, matching the project's treatment of
  // pattern/minimum/maximum constraints); just infer the underlying primitive.
  if (schemaObj.type === undefined) {
    const constValue = (schemaObj as unknown as {const?: unknown}).const;
    if (typeof constValue === 'string') return 'string';
    if (typeof constValue === 'number') return Number.isInteger(constValue) ? 'int' : 'double';
    if (typeof constValue === 'boolean') return 'bool';
  }

  // Enum — always synthesized with a name; top-level named enums never reach this path
  // (types.ts intercepts them before calling schemaToCsharpType).
  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    if (!parentName || !propertyName) {
      throw new Error(
        `Inline enum at '${location}' has no naming context. Give this schema a name in components.schemas.`,
      );
    }
    const values = schemaObj.enum as (string | number | null)[];
    const enumName = `${parentName}${toPascalCase(propertyName)}`;
    const sanitizedEnumName = sanitizeIdentifier(enumName);

    // Same guard the inline-object path uses (see `checkSynthesizedName`): the name is
    // checked against components.schemas, synthesized objects, and synthesized enums
    // alike. A repeat resolution of this same location dedups rather than pushing a
    // second entry — emission (`clients.ts`/`types.ts`) just drains `ctx.inlineEnums` in
    // order with no dedup of its own, so a repeat push would re-emit the enum and its
    // JsonConverter, a CS0101 redefinition.
    if (checkSynthesizedName(sanitizedEnumName, location, 'enum', ctx)) {
      return sanitizedEnumName;
    }

    const varNames = readEnumVarNames(schemaObj, enumName, values.length);
    const isNumeric = schemaObj.type === 'integer' || schemaObj.type === 'number';
    ctx.inlineEnums.push({name: enumName, values, isNumeric, varNames, description: schemaObj.description});
    ctx.inlineEnumsBySanitized.set(sanitizedEnumName, location);
    return sanitizedEnumName;
  }

  switch (schemaObj.type) {
    case 'string':
      if (schemaObj.format === 'date-time') return 'DateTimeOffset';
      if (schemaObj.format === 'date') return 'DateOnly';
      return 'string';

    case 'number':
      return 'double';

    case 'integer':
      return schemaObj.format === 'int64' ? 'long' : 'int';

    case 'boolean':
      return 'bool';

    case 'array': {
      const prefixItems = (schemaObj as unknown as {prefixItems?: SchemaOrRef[]}).prefixItems;
      if (prefixItems) {
        throw new Error(
          `Schema '${location}' uses 'prefixItems' (OAS 3.1 tuple). C# tuple generation is not supported.`,
        );
      }
      if (!schemaObj.items) {
        throw new Error(`Schema '${location}' is an array with no 'items' schema. Cannot infer an element type.`);
      }
      const itemType = resolveNullableType(schemaObj.items, ctx, parentName, propertyName);
      return `List<${itemType}>`;
    }

    case 'object':
      return handleObjectType(schemaObj, ctx, location, parentName, propertyName);

    default: {
      // No `type`, but has properties — treat as an object shape.
      if (schemaObj.properties) {
        return handleObjectType(schemaObj, ctx, location, parentName, propertyName);
      }

      if (schemaObj.allOf) {
        throw new Error(
          `Inline allOf schema at '${location}' is not supported for C# generation. Give this schema a name in components.schemas.`,
        );
      }

      const variants = schemaObj.oneOf ?? schemaObj.anyOf;
      if (variants) {
        // resolveCsharpNullability already unwrapped the single-non-null-branch case
        // before this function is reached in the normal property/array/dict flow; a
        // multi-branch oneOf/anyOf reaching here (including via a direct call) is a
        // true union.
        throw undiscriminatedUnionError(location);
      }

      // additionalProperties without an explicit `type: 'object'` wrapper.
      if (schemaObj.additionalProperties !== undefined && schemaObj.additionalProperties !== false) {
        return handleObjectType(schemaObj, ctx, location, parentName, propertyName);
      }

      throw new Error(
        `Schema '${location}' has no recognized shape (no type, properties, enum, allOf, or oneOf/anyOf). Cannot generate a C# type.`,
      );
    }
  }
};

/**
 * Get the C# type for an `additionalProperties` value schema. `true` (or an empty
 * schema) maps to `object?` — the nearest C# equivalent of "unknown".
 */
export const getAdditionalPropertiesType = (
  additionalProps: OpenAPIV3.SchemaObject['additionalProperties'],
  ctx: CsharpGenerationContext,
  parentName?: string,
): string => {
  if (additionalProps === true) return 'object?';
  if (typeof additionalProps === 'object') {
    return resolveNullableType(additionalProps, ctx, parentName);
  }
  return 'object?';
};

/**
 * Derive the synthesized type name for an inline object at `parentName.propertyName`
 * (`Asset.data` -> `AssetData`), register it on `ctx.inlineObjects` for later emission
 * (Types.cs for a schema-level inline object, the referencing `{Tag}Client.cs` for an
 * operation-level one — see `types.ts`/`clients.ts`), and return the sanitized name to
 * use at the reference site. Mirrors the inline-enum naming/registration pattern in
 * `schemaToCsharpType` above (raw name pushed, `sanitizeIdentifier` applied at both the
 * reference and the eventual emission point) so the two synthesis paths stay consistent.
 *
 * An array-of-inline-objects property (`Asset.items[]`) reaches this function with the
 * *same* `parentName`/`propertyName` the array property itself would use — the array
 * case in `schemaToCsharpType` resolves `items` via `resolveNullableType(schemaObj.items,
 * ctx, parentName, propertyName)`, unchanged. So the item type gets the same derived name
 * the property would get if it weren't an array (`AssetItems`, wrapped in `List<...>` by
 * the caller) — the enclosing `List<T>` already signals "array of", so there's no
 * separate singularization rule to invent (and no way to do so without guessing).
 *
 * Collisions are never silently resolved (no numeric suffix): a synthesized name that
 * matches an existing `components.schemas` entry, or a synthesized name already derived
 * from a *different* location, throws naming both. The same location registering twice
 * (e.g. the same property resolved more than once during a single generation run) is not
 * a collision — it's deduped.
 */
const registerInlineObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  location: string,
  parentName: string,
  propertyName: string,
): string => {
  const rawName = `${parentName}${toPascalCase(propertyName)}`;
  const sanitized = sanitizeIdentifier(rawName);

  // Same guard the inline-enum path uses — checked against components.schemas,
  // synthesized enums, and synthesized objects alike.
  if (checkSynthesizedName(sanitized, location, 'object', ctx)) {
    return sanitized;
  }

  const registered: InlineObjectType = {name: rawName, schema, location};
  ctx.inlineObjects.push(registered);
  ctx.inlineObjectsBySanitized.set(sanitized, registered);

  return sanitized;
};

/**
 * Handle `type: object` schemas reached from `schemaToCsharpType` (i.e. inline, not
 * top-level named schemas — those are dispatched in types.ts). The pure-dictionary shape
 * (no fixed properties) maps to `Dictionary<string, T>`. An inline object *with* fixed
 * properties is synthesized into its own named type (see `registerInlineObjectType`) —
 * this requires a `parentName`/`propertyName` naming context; a genuinely
 * context-free inline object (reached, e.g., via a generic type-param binding or an
 * `additionalProperties` value schema, neither of which thread a property name through)
 * still has no C# nominal-type home and is rejected.
 */
const handleObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  location: string,
  parentName?: string,
  propertyName?: string,
): string => {
  const hasProperties = schema.properties && Object.keys(schema.properties).length > 0;
  const hasAdditionalProps = schema.additionalProperties !== undefined && schema.additionalProperties !== false;

  if (hasProperties) {
    if (!parentName || !propertyName) {
      throw new Error(
        `Inline object schema with properties at '${location}' has no naming context (no enclosing schema/operation ` +
          `and property name) for OpenCodegen to synthesize a C# type name from. Give this schema a name in ` +
          `components.schemas instead.`,
      );
    }
    return registerInlineObjectType(schema, ctx, location, parentName, propertyName);
  }

  if (hasAdditionalProps) {
    const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx, location);
    return `Dictionary<string, ${valueType}>`;
  }

  // Empty object, no properties, no additionalProperties.
  return 'Dictionary<string, object?>';
};
