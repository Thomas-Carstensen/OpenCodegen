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
import {numericStringPairType, readDictionaryKeyEnum, readEnumVarNames} from '../schema-extensions.js';
import {enumConverterName, type InlineEnum} from './enums.js';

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
 * Context threaded through `schemaToCsharpType`. Smaller than the TS `GenerationContext`
 * since C#'s `dateType`/`int64Type`/`propertyNameStyle` knobs dissolve into fixed mappings.
 */
export interface CsharpGenerationContext {
  doc: OpenAPIV3.Document;
  /** Inline enums synthesized during type resolution, collected for emission in Types.cs. */
  inlineEnums: InlineEnum[];
  /** Inline object schemas synthesized into named types — see `registerInlineObjectType`. */
  inlineObjects: InlineObjectType[];
  /** Sanitized inline-enum name -> the location it was synthesized from, for collision checks. */
  inlineEnumsBySanitized: Map<string, string>;
  /** Sanitized `components.schemas` name -> its original spec name, for collision checks. */
  sanitizedSchemaNames: Map<string, string>;
  /** Sanitized synthesized name -> the inline type registered under it, for collision checks. */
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

/** Raw (unsanitized) name of the enum synthesized for an inline enum at `parentName.propertyName`. */
const inlineEnumName = (parentName: string, propertyName: string): string => `${parentName}${toPascalCase(propertyName)}`;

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

/** Result of nullability resolution: whether the schema is nullable, and the effective
 *  schema to resolve a type from (the unwrapped non-null branch, never the wrapper). */
export interface NullableResolution {
  nullable: boolean;
  effective: SchemaOrRef;
}

/**
 * Resolve nullability for a schema, unwrapping the ASP.NET nullable-wrapper shape
 * (`oneOf`/`anyOf`: `[{type: "null"}, {$ref: X}]`) into `{nullable: true, effective: X}`
 * rather than treating it as a union. Also handles plain OAS 3.0 `nullable: true` and
 * OAS 3.1 `type` array forms via `resolver.ts`'s `isNullable`. More than one non-null
 * branch remaining is a true union, left for `schemaToCsharpType` to reject.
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
 * `?` when nullable. Used where there's no "required" concept to fold in (array items,
 * dictionary values, generic bindings) — property emission uses the fuller
 * required/nullable cross-product instead.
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
 * Emitted C# type plus its nullability, applying the required/nullable cross-product: C# can't
 * distinguish "absent" from "null", so optional-and-non-nullable collapses to nullable.
 * Single source of that rule for both DTO properties and method parameters.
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

/** Whether an enum's values are numbers: `integer`/`number`, including OAS 3.1's `['integer', 'null']`. */
export const isNumericSchema = (schema: OpenAPIV3.SchemaObject): boolean =>
  getNonNullTypes(schema).some((t) => t === 'integer' || t === 'number');

/** What kind of anonymous schema a synthesized name was derived from. */
type SynthesizedKind = 'enum' | 'object';

/**
 * Check a synthesized name against every other name in the same namespace —
 * `components.schemas`, synthesized objects, synthesized enums (an enum colliding with a
 * class is a CS0101 duplicate too). Returns `true` when this exact location already
 * registered the name (a re-resolution to skip); any other clash throws, naming both sources.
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
 * True for a schema shaped like a bare primitive alias — no `properties`,
 * `additionalProperties`, `allOf`/`oneOf`/`anyOf`, or `enum`, whose non-null type set is
 * exactly one of `string`/`number`/`integer`/`boolean`. `object`/`array` are excluded —
 * a top-level bare schema of either shape still has no home to synthesize a name from.
 *
 * This is the only top-level schema shape C# resolves *through* a `$ref` rather than
 * needing its own named type, since C# has no type-alias construct: `types.ts` emits
 * nothing for it, and `schemaToCsharpType`'s `$ref` branch substitutes the primitive
 * type directly at every reference site instead.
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

/** True for a top-level schema that emits no declaration of its own and is substituted at every `$ref` site. */
export const isResolvedThroughRef = (schema: OpenAPIV3.SchemaObject): boolean =>
  isPrimitiveAliasSchema(schema) || isAnyJsonSchema(schema);

/** Schema keys that annotate a schema without constraining what it accepts. */
const ANNOTATION_KEYS = new Set([
  'description',
  'title',
  'example',
  'examples',
  'default',
  'deprecated',
  'nullable',
  'readOnly',
  'writeOnly',
  'externalDocs',
  'xml',
]);

/**
 * True for the "any JSON value" schema: `{}`, or `{}` carrying only annotations (and `x-`
 * extensions) — no type, properties, composition, enum, items or any other constraint.
 * Microsoft.AspNetCore.OpenApi emits a top-level `"JsonElement": {}` for a `JsonElement`
 * property, so it maps back to `System.Text.Json.JsonElement`, the exact type the server used.
 *
 * Like a primitive alias, a top-level schema of this shape is resolved through at every `$ref`
 * site and emits nothing of its own.
 */
export const isAnyJsonSchema = (schema: OpenAPIV3.SchemaObject): boolean =>
  Object.keys(schema).every((key) => ANNOTATION_KEYS.has(key) || key.startsWith('x-'));

/**
 * Convert an OpenAPI schema to a C# type string (never includes a trailing `?` —
 * callers combine that via `resolveCsharpNullability`/`resolveNullableType`).
 * `parentName`/`propertyName` name the enclosing context, used to synthesize inline enum
 * names (e.g. `PetStatus` for `Pet.status`) and in error messages needing a name.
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
    // Must match the template's own <T> declaration exactly (see generateGenericTemplateType).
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

    // A $ref to a bare-primitive-alias or any-JSON schema (see `isResolvedThroughRef`)
    // resolves straight through to its C# type — `types.ts` never emits a class for it.
    const targetSchema = ctx.doc.components?.schemas?.[name];
    if (targetSchema && !isRef(targetSchema) && !ctx.genericTemplates.has(name) && isResolvedThroughRef(targetSchema)) {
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

    // Safe to collapse: the generated BaseClient uses JsonSerializerDefaults.Web, whose
    // AllowReadingFromString is the same setting that made ASP.NET emit the pair.
    const numericType = numericStringPairType(schemaObj as {type?: unknown; format?: unknown; pattern?: unknown});
    if (numericType) {
      const collapsed = {...schemaObj, type: numericType} as unknown as OpenAPIV3.SchemaObject;
      return schemaToCsharpType(collapsed, ctx, parentName, propertyName);
    }

    throw new Error(
      `Schema '${location}' declares a multi-type array (type: [${nonNullTypes.join(', ')}]). ` +
        `C# has no union types, so a schema that can be more than one type at once cannot be generated. ` +
        `If this is ASP.NET's quoted-number shape, it needs a numeric 'format' (int32/int64/double/float/decimal) ` +
        `or a 'pattern' for OpenCodegen to recognize it as such; otherwise narrow the schema to a single type.`,
    );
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
    const enumName = inlineEnumName(parentName, propertyName);
    const sanitizedEnumName = sanitizeIdentifier(enumName);

    // A repeat resolution of this same location dedups rather than pushing a second
    // entry — emission drains `ctx.inlineEnums` with no dedup of its own, so a repeat
    // push would re-emit the enum and its JsonConverter (CS0101).
    if (checkSynthesizedName(sanitizedEnumName, location, 'enum', ctx)) {
      return sanitizedEnumName;
    }

    const varNames = readEnumVarNames(schemaObj, enumName, values.length);
    const isNumeric = isNumericSchema(schemaObj);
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
        // resolveCsharpNullability already unwraps the single-non-null-branch case
        // upstream; reaching here means a true multi-branch union.
        throw undiscriminatedUnionError(location);
      }

      // additionalProperties without an explicit `type: 'object'` wrapper.
      if (schemaObj.additionalProperties !== undefined && schemaObj.additionalProperties !== false) {
        return handleObjectType(schemaObj, ctx, location, parentName, propertyName);
      }

      if (isAnyJsonSchema(schemaObj)) return 'JsonElement';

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
const getAdditionalPropertiesType = (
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
 * The C# type of a pure dictionary: `Dictionary<string, V>`, or keyed by the enum named in
 * `x-dictionary-key`. System.Text.Json writes and reads an integer-enum key by member name, the
 * same wire format the server uses, so no converter is involved. Shared by inline dictionaries
 * and the named dictionary class in `types.ts`.
 */
export const dictionaryType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  location: string,
): string => {
  const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx, location);
  const keyEnum = readDictionaryKeyEnum(schema, location);
  const keyType = keyEnum ? schemaToCsharpType({$ref: `#/components/schemas/${keyEnum}`}, ctx) : 'string';
  return `Dictionary<${keyType}, ${valueType}>`;
};

/**
 * Derive the synthesized type name for an inline object at `parentName.propertyName`
 * (`Asset.data` -> `AssetData`), register it on `ctx.inlineObjects` for later emission,
 * and return the sanitized name to use at the reference site.
 *
 * An array-of-inline-objects property (`Asset.items[]`) gets the same derived name the
 * property would get if it weren't an array (`AssetItems`), wrapped in `List<...>` by the
 * caller — there's no separate singularization rule.
 *
 * Collisions are never silently resolved (no numeric suffix): a synthesized name
 * matching an existing `components.schemas` entry, or one already derived from a
 * *different* location, throws naming both. The same location registering twice is deduped.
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
 * Handle `type: object` schemas reached from `schemaToCsharpType` (inline, not
 * top-level named schemas — those are dispatched in types.ts). The pure-dictionary shape
 * maps to `Dictionary<string, T>`; an inline object with fixed properties synthesizes
 * its own named type (see `registerInlineObjectType`), which requires a naming context —
 * a context-free inline object (e.g. via a generic binding) is rejected.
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
    return dictionaryType(schema, ctx, location);
  }

  // Empty object, no properties, no additionalProperties.
  return 'Dictionary<string, object?>';
};

/** How a non-enum value is rendered to its wire string. `object` is a value with no usable schema type. */
export type ScalarWireFormat = 'string' | 'date-time' | 'date' | 'boolean' | 'number' | 'object';

/**
 * How one value (a parameter, or an array parameter's element) is rendered to its wire string.
 * Enums are their own kinds because the C# member name is never the wire value: an integer
 * enum goes on the wire as its integer, a string enum as its declared string, which only the
 * enum's generated converter knows (`<converter>.ToWire`).
 */
export type WireValue =
  | {kind: 'scalar'; format: ScalarWireFormat}
  | {kind: 'int-enum'}
  | {kind: 'string-enum'; converter: string};

/** A parameter's wire rendering: the value itself, or its element when the schema is an array. */
export interface ParamWire {
  value: WireValue;
  /** For an array, whether its *emitted element type* is nullable (`List<int?>`). Always false for a scalar. */
  itemNullable: boolean;
}

/** True when the C# type behind a wire value is a value type (so a nullable one is `Nullable<T>`). */
export const isValueTypeWire = (wire: WireValue): boolean =>
  wire.kind !== 'scalar' || (wire.format !== 'string' && wire.format !== 'object');

const scalarWireFormat = (schema: OpenAPIV3.SchemaObject): ScalarWireFormat => {
  const types = getNonNullTypes(schema);
  const type =
    types.length === 1 ? types[0] : numericStringPairType(schema as {type?: unknown; format?: unknown; pattern?: unknown});
  if (type === 'string') {
    if (schema.format === 'date-time') return 'date-time';
    if (schema.format === 'date') return 'date';
    return 'string';
  }
  if (type === 'integer' || type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'object';
};

const enumWire = (schema: OpenAPIV3.SchemaObject, sanitizedEnumName: string): WireValue =>
  isNumericSchema(schema)
    ? {kind: 'int-enum'}
    : {kind: 'string-enum', converter: enumConverterName(sanitizedEnumName)};

/**
 * Resolve how a value of `schema` is rendered to its wire string. Nothing is registered —
 * type resolution (`schemaToCsharpType`) already synthesized any inline enum, and this derives
 * the same name from the same `parentName`/`propertyName` rather than re-running it.
 * An array schema yields its element's wire value (the element is what gets rendered).
 */
export const resolveParamWire = (
  schema: SchemaOrRef | undefined,
  ctx: CsharpGenerationContext,
  parentName: string,
  propertyName: string,
): ParamWire => {
  if (!schema) return {value: {kind: 'scalar', format: 'object'}, itemNullable: false};

  const {effective} = resolveCsharpNullability(schema, ctx);
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, effective);

  // `'items' in` narrows to the array schema; the type check covers OAS 3.1's `type: ['array', 'null']`.
  if (getNonNullTypes(resolved).includes('array') && 'items' in resolved) {
    return {
      value: resolveParamWire(resolved.items, ctx, parentName, propertyName).value,
      itemNullable: resolveCsharpNullability(resolved.items, ctx).nullable,
    };
  }

  if (resolved.enum && Array.isArray(resolved.enum)) {
    const enumName = isRef(effective) ? extractRefName(effective.$ref) : inlineEnumName(parentName, propertyName);
    if (!enumName) throw new Error(`Unsupported $ref format: ${(effective as OpenAPIV3.ReferenceObject).$ref}`);
    return {value: enumWire(resolved, sanitizeIdentifier(enumName)), itemNullable: false};
  }

  return {value: {kind: 'scalar', format: scalarWireFormat(resolved)}, itemNullable: false};
};
