import type {OpenAPIV3} from 'openapi-types';
import {
  hasAdditionalProperties,
  hasFixedProperties,
  isPureDictionary,
  isRef,
  resolveIfRef,
  getNonNullTypes,
  extractRefName,
  isNumericSchema,
  schemaRef,
  unwrapNullable,
  withType,
  type MergedPropertiesOf,
  type NullableUnwrap,
} from '../../parser/resolver.js';
import {bindingToSchema, tryParseInstantiation, type GenericsClassification, type TypeParamBinding} from '../generics.js';
import {escapeReservedKeyword, verbatimIdentifier} from './identifiers.js';
import {
  enumCompanionName,
  inlineObjectScope,
  inlineTypeName as settledInlineName,
  schemaTypeName,
  type InlineScope,
  type NameTable,
} from '../naming.js';
import type {DocumentAnalysis} from '../document-analysis.js';
import type {ResolvedCSharpCodegenConfig} from '../../config/schema.js';
import {dictionaryKeyEnumOf} from '../dictionary-keys.js';
import {numericStringPairType, readEnumVarNames} from '../schema-extensions.js';
import {DICTIONARY, JSON_ELEMENT, LIST} from './bcl.js';
import type {InlineEnum} from './enums.js';

export type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** The C# list type of `itemType`. */
export const csharpList = (itemType: string): string => `${LIST}<${itemType}>`;

/** The C# dictionary type from `keyType` to `valueType`. */
export const csharpDictionary = (keyType: string, valueType: string): string => `${DICTIONARY}<${keyType}, ${valueType}>`;

/**
 * An inline object schema (fixed `properties`, no `$ref`/name in `components.schemas`)
 * synthesized into a named type. See `registerInlineObjectType` for the naming rule.
 */
export interface InlineObjectType {
  /** The synthesized C# type name, as emitted (`AssetData`). */
  name: string;
  schema: OpenAPIV3.SchemaObject;
  /** The scope its own properties are named in, so a nested inline type is `AssetDataMeta`. */
  scope: InlineScope;
}

/**
 * Context threaded through `schemaToCsharpType`. Smaller than the TS `GenerationContext`
 * since C#'s `dateType`/`int64Type`/`propertyNameStyle` knobs dissolve into fixed mappings.
 */
export interface CsharpGenerationContext {
  doc: OpenAPIV3.Document;
  /** The run's options, defaults applied; the type mapping reads `numberType` and `dateTimeType`. */
  config: ResolvedCSharpCodegenConfig;
  /** Inline enums synthesized during type resolution, collected for emission in Types.cs. */
  inlineEnums: InlineEnum[];
  /** Inline object schemas synthesized into named types — see `registerInlineObjectType`. */
  inlineObjects: InlineObjectType[];
  /** Every synthesized name already queued for emission, so a site resolved twice, or a shared enum, is emitted once. */
  synthesizedNames: Set<string>;
  /** The run's settled names: every schema's type name, and the name of every inline type. */
  names: NameTable;
  /** Every component schema's properties through its `allOf`, merged once per run. */
  mergedProperties: MergedPropertiesOf;
  /** The validated key enums by component name, the only ones a dictionary is keyed by. */
  dictionaryKeys: DocumentAnalysis['dictionaryKeys'];
  genericTemplates: Set<string>;
  concreteInstantiations: GenericsClassification['concreteInstantiations'];
  templateAnchors: Map<string, string[]>;
}

/** Build a fresh context from the run's analysis (generics classified and names settled once per run). */
export const createCsharpContext = (
  doc: OpenAPIV3.Document,
  analysis: DocumentAnalysis,
  config: ResolvedCSharpCodegenConfig,
): CsharpGenerationContext => {
  const {genericTemplates, concreteInstantiations, templateAnchors} = analysis.generics;
  return {
    doc,
    config,
    inlineEnums: [],
    inlineObjects: [],
    synthesizedNames: new Set(),
    names: analysis.names,
    mergedProperties: analysis.mergedProperties,
    dictionaryKeys: analysis.dictionaryKeys,
    genericTemplates,
    concreteInstantiations,
    templateAnchors,
  };
};

/** The C# type name of a `components.schemas` key: the settled name, `@`-escaped when it is a keyword. */
export const csharpSchemaName = (ctx: CsharpGenerationContext, key: string): string =>
  escapeReservedKeyword(schemaTypeName(ctx.names, key));

/** The C# type name settled for an inline enum or object at `scope.property` (`Asset.data` -> `AssetData`). */
const inlineTypeName = (ctx: CsharpGenerationContext, scope: InlineScope, property: string): string =>
  escapeReservedKeyword(settledInlineName(ctx.names, scope, property));

/** Human-readable location for error messages, e.g. "Pet.owner" or just "Pet". */
const describeLocation = (scope?: InlineScope, propertyName?: string): string =>
  scope && propertyName ? `${scope.name}.${propertyName}` : scope?.name ?? propertyName ?? '<unnamed schema>';

/**
 * Resolve nullability for a schema through the shared `unwrapNullable`: the ASP.NET nullable-wrapper shape
 * (`oneOf`/`anyOf`: `[{type: "null"}, {$ref: X}]`) becomes `{nullable: true, effective: X}` rather than a union,
 * and so does a `$ref` to a named wrapper. More than one non-null branch remaining is a true union, left for
 * `schemaToCsharpType` to reject.
 */
export const resolveCsharpNullability = (schema: SchemaOrRef, ctx: CsharpGenerationContext): NullableUnwrap =>
  unwrapNullable(schema, ctx.doc);

/**
 * Resolve a schema to its C# type string, unwrapping nullability first and appending
 * `?` when nullable. Used where there's no "required" concept to fold in (array items,
 * dictionary values, generic bindings) — property emission uses the fuller
 * required/nullable cross-product instead.
 */
export const resolveNullableType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  scope?: InlineScope,
  propertyName?: string,
): string => resolveRequiredNullableType(schema, ctx, true, scope, propertyName).type;

/**
 * Emitted C# type plus its nullability, applying the required/nullable cross-product: C# can't
 * distinguish "absent" from "null", so optional-and-non-nullable collapses to nullable.
 * Single source of that rule for both DTO properties and method parameters.
 */
export const resolveRequiredNullableType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  required: boolean,
  scope?: InlineScope,
  propertyName?: string,
): {type: string; nullable: boolean} => {
  const {nullable, effective} = resolveCsharpNullability(schema, ctx);
  const typeStr = schemaToCsharpType(effective, ctx, scope, propertyName);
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
  scope?: InlineScope,
): string => {
  const parts = typeParams.map((binding) => resolveNullableType(bindingToSchema(binding), ctx, scope));
  return `${csharpSchemaName(ctx, template)}<${parts.join(', ')}>`;
};

/**
 * Claims a synthesized name for emission. The name table already settled it unique (suffixed on a clash, shared by
 * identical enums), so a name claimed before is the same type: a site resolved again, or an enum several locations
 * share. Returns `true` then, so the caller does not queue it twice (CS0101), and `false` the first time.
 */
const claimSynthesizedName = (name: string, ctx: CsharpGenerationContext): boolean => {
  if (ctx.synthesizedNames.has(name)) return true;
  ctx.synthesizedNames.add(name);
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
  if (hasFixedProperties(schema) || hasAdditionalProperties(schema)) return false;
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
 * `scope`/`propertyName` locate the schema, so an inline enum or object takes the name the
 * name table settled there (e.g. `PetStatus` for `Pet.status`), and name it in error messages.
 */
export const schemaToCsharpType = (
  schema: SchemaOrRef,
  ctx: CsharpGenerationContext,
  scope?: InlineScope,
  propertyName?: string,
): string => {
  // $dynamicRef — inside a generic template body, this is the type parameter itself.
  const dynSchema = schema as unknown as {$dynamicRef?: string};
  if (dynSchema.$dynamicRef && typeof dynSchema.$dynamicRef === 'string') {
    // Must match the template's own <T> declaration exactly (see generateGenericTemplateType).
    return verbatimIdentifier(dynSchema.$dynamicRef.slice(1), '$dynamicRef target');
  }

  // Inline generic binding at a use site: { allOf: [{$ref: Template}], $defs: {...} }
  if (!isRef(schema)) {
    const inlineInst = tryParseInstantiation(schema, ctx.genericTemplates, ctx.templateAnchors);
    if (inlineInst) {
      return resolveInstantiation(inlineInst.template, inlineInst.typeParams, ctx, scope);
    }
  }

  // $ref — plain reference, or a named generic instantiation substituted inline.
  if (isRef(schema)) {
    const name = extractRefName(schema.$ref);
    if (!name) throw new Error(`Unsupported $ref format: ${schema.$ref}`);
    const inst = ctx.concreteInstantiations.get(name);
    if (inst) {
      return resolveInstantiation(inst.template, inst.typeParams, ctx, scope);
    }

    // A $ref to a bare-primitive-alias or any-JSON schema (see `isResolvedThroughRef`)
    // resolves straight through to its C# type — `types.ts` never emits a class for it.
    const targetSchema = ctx.doc.components?.schemas?.[name];
    if (targetSchema && !isRef(targetSchema) && !ctx.genericTemplates.has(name) && isResolvedThroughRef(targetSchema)) {
      return schemaToCsharpType(targetSchema, ctx, scope, propertyName);
    }

    return csharpSchemaName(ctx, name);
  }

  const schemaObj = schema;
  const location = describeLocation(scope, propertyName);

  // OAS 3.1 type array: derive the base type(s) from the non-null members.
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    const nonNullTypes = getNonNullTypes(schemaObj);
    if (nonNullTypes.length === 0) {
      throw new Error(`Schema '${location}' has type [null] with no other type — nothing to generate.`);
    }
    if (nonNullTypes.length === 1) {
      return schemaToCsharpType(withType(schemaObj, nonNullTypes[0]!), ctx, scope, propertyName);
    }

    // Safe to collapse: the generated BaseClient uses JsonSerializerDefaults.Web, whose
    // AllowReadingFromString is the same setting that made ASP.NET emit the pair.
    const numericType = numericStringPairType(schemaObj);
    if (numericType) {
      return schemaToCsharpType(withType(schemaObj, numericType), ctx, scope, propertyName);
    }

    throw new Error(
      `Schema '${location}' declares a multi-type array (type: [${nonNullTypes.join(', ')}]). ` +
        `C# has no union types, so a schema that can be more than one type at once cannot be generated. ` +
        `If this is ASP.NET's quoted-number shape, it needs a numeric 'format' (int32/int64/double/float/decimal) ` +
        `for OpenCodegen to recognize it as such; otherwise narrow the schema to a single type.`,
    );
  }

  // OAS 3.1 `const` shorthand, when no sibling `type` narrows it already — informational
  // only (no runtime validation is emitted, matching the project's treatment of
  // pattern/minimum/maximum constraints); just infer the underlying primitive.
  if (schemaObj.type === undefined) {
    const constValue = (schemaObj as unknown as {const?: unknown}).const;
    if (typeof constValue === 'string') return 'string';
    if (typeof constValue === 'number') return Number.isInteger(constValue) ? 'int' : ctx.config.numberType;
    if (typeof constValue === 'boolean') return 'bool';
  }

  // Enum — always synthesized with a name; top-level named enums never reach this path
  // (types.ts intercepts them before calling schemaToCsharpType).
  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    if (!scope || !propertyName) {
      throw new Error(
        `Inline enum at '${location}' has no naming context. Give this schema a name in components.schemas.`,
      );
    }
    const values: (string | number | null)[] = schemaObj.enum;
    const settledName = settledInlineName(ctx.names, scope, propertyName);
    const enumName = escapeReservedKeyword(settledName);

    // Queued once: a site resolved again, or another location sharing this enum, would re-emit it and its converter.
    if (claimSynthesizedName(enumName, ctx)) {
      return enumName;
    }

    const varNames = readEnumVarNames(schemaObj, enumName, values.length);
    const isNumeric = isNumericSchema(schemaObj);
    const converter = isNumeric ? undefined : enumCompanionName(ctx.names, settledName);
    ctx.inlineEnums.push({name: enumName, values, isNumeric, converter, varNames, description: schemaObj.description});
    return enumName;
  }

  switch (schemaObj.type) {
    case 'string':
      if (schemaObj.format === 'date-time') return `global::System.${ctx.config.dateTimeType}`;
      if (schemaObj.format === 'date') return 'global::System.DateOnly';
      if (isGuidSchema(schemaObj)) return 'global::System.Guid';
      if (isTimeSpanSchema(schemaObj)) return 'global::System.TimeSpan';
      return 'string';

    case 'number':
      return numberTypeOf(schemaObj, ctx);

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
      const itemType = resolveNullableType(schemaObj.items, ctx, scope, propertyName);
      return csharpList(itemType);
    }

    case 'object':
      return handleObjectType(schemaObj, ctx, location, scope, propertyName);

    default: {
      // No `type`, but has properties — treat as an object shape.
      if (schemaObj.properties !== undefined) {
        return handleObjectType(schemaObj, ctx, location, scope, propertyName);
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
      if (hasAdditionalProperties(schemaObj)) {
        return handleObjectType(schemaObj, ctx, location, scope, propertyName);
      }

      if (isAnyJsonSchema(schemaObj)) return JSON_ELEMENT;

      throw new Error(
        `Schema '${location}' has no recognized shape (no type, properties, enum, allOf, or oneOf/anyOf). Cannot generate a C# type.`,
      );
    }
  }
};

/** The C# type of a `number`: its `format`'s type when it names one, else the `numberType` option's. */
const numberTypeOf = (schema: OpenAPIV3.SchemaObject, ctx: CsharpGenerationContext): string => {
  if (schema.format === 'float' || schema.format === 'double' || schema.format === 'decimal') return schema.format;
  return ctx.config.numberType;
};

/** Whether a string schema is a `Guid`: `format: uuid`, or `guid` as NSwag and Swashbuckle write it. */
const isGuidSchema = (schema: OpenAPIV3.SchemaObject): boolean => schema.format === 'uuid' || schema.format === 'guid';

/** The `pattern` ASP.NET emits for a `TimeSpan`, matched exactly: a similar pattern is not recognised. */
const ASPNET_TIMESPAN_PATTERN = String.raw`^-?(\d+\.)?\d{2}:\d{2}:\d{2}(\.\d{1,7})?$`;

/** Whether a string schema is ASP.NET's `TimeSpan`, recognised by its exact pattern. TypeScript keeps it a string. */
const isTimeSpanSchema = (schema: OpenAPIV3.SchemaObject): boolean => schema.pattern === ASPNET_TIMESPAN_PATTERN;

/**
 * Get the C# type for an `additionalProperties` value schema. `true` (or an empty
 * schema) maps to `object?` — the nearest C# equivalent of "unknown".
 */
const getAdditionalPropertiesType = (
  additionalProps: OpenAPIV3.SchemaObject['additionalProperties'],
  ctx: CsharpGenerationContext,
  scope?: InlineScope,
): string => {
  if (additionalProps === true) return 'object?';
  if (typeof additionalProps === 'object') {
    return resolveNullableType(additionalProps, ctx, scope);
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
  scope?: InlineScope,
): string => {
  const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx, scope);
  const keyEnum = dictionaryKeyEnumOf(schema, location, ctx.dictionaryKeys);
  const keyType = keyEnum ? schemaToCsharpType({$ref: schemaRef(keyEnum)}, ctx) : 'string';
  return csharpDictionary(keyType, valueType);
};

/**
 * The type name the name table settled for an inline object at `scope.propertyName` (`Asset.data` -> `AssetData`,
 * `AssetData2` when that is taken), registered on `ctx.inlineObjects` for emission the first time it is reached.
 *
 * An array-of-inline-objects property (`Asset.items[]`) gets the same derived name the
 * property would get if it weren't an array (`AssetItems`), wrapped in `List<...>` by the
 * caller — there's no separate singularization rule.
 */
const registerInlineObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: CsharpGenerationContext,
  scope: InlineScope,
  propertyName: string,
): string => {
  const name = inlineTypeName(ctx, scope, propertyName);
  if (!claimSynthesizedName(name, ctx)) {
    ctx.inlineObjects.push({name, schema, scope: inlineObjectScope(ctx.names, scope, propertyName)});
  }
  return name;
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
  scope?: InlineScope,
  propertyName?: string,
): string => {
  if (hasFixedProperties(schema)) {
    if (!scope || !propertyName) {
      throw new Error(
        `Inline object schema with properties at '${location}' has no naming context (no enclosing schema/operation ` +
          `and property name) for OpenCodegen to synthesize a C# type name from. Give this schema a name in ` +
          `components.schemas instead.`,
      );
    }
    return registerInlineObjectType(schema, ctx, scope, propertyName);
  }

  if (isPureDictionary(schema)) {
    return dictionaryType(schema, ctx, location, scope);
  }

  // Empty object, no properties, no additionalProperties.
  return csharpDictionary('string', 'object?');
};

/** How a non-enum value is rendered to its wire string. `object` is a value with no usable schema type. */
export type ScalarWireFormat = 'string' | 'date-time' | 'date' | 'uuid' | 'timespan' | 'boolean' | 'number' | 'object';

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
    types.length === 1 ? types[0] : numericStringPairType(schema);
  if (type === 'string') {
    if (schema.format === 'date-time') return 'date-time';
    if (schema.format === 'date') return 'date';
    if (isGuidSchema(schema)) return 'uuid';
    if (isTimeSpanSchema(schema)) return 'timespan';
    return 'string';
  }
  if (type === 'integer' || type === 'number') return 'number';
  if (type === 'boolean') return 'boolean';
  return 'object';
};

/**
 * The settled name of the enum a parameter's value is, which its converter is named from: the referenced schema's,
 * or the one settled for the inline enum.
 */
const wireEnumName = (schema: SchemaOrRef, ctx: CsharpGenerationContext, scope: InlineScope, propertyName: string): string => {
  if (!isRef(schema)) return settledInlineName(ctx.names, scope, propertyName);
  const refName = extractRefName(schema.$ref);
  if (!refName) throw new Error(`Unsupported $ref format: ${schema.$ref}`);
  return schemaTypeName(ctx.names, refName);
};

/**
 * Resolve how a value of `schema` is rendered to its wire string. Nothing is registered —
 * type resolution (`schemaToCsharpType`) already synthesized any inline enum, and this derives
 * the same name from the same `scope`/`propertyName` rather than re-running it.
 * An array schema yields its element's wire value (the element is what gets rendered).
 */
export const resolveParamWire = (
  schema: SchemaOrRef | undefined,
  ctx: CsharpGenerationContext,
  scope: InlineScope,
  propertyName: string,
): ParamWire => {
  if (!schema) return {value: {kind: 'scalar', format: 'object'}, itemNullable: false};

  const {effective} = resolveCsharpNullability(schema, ctx);
  const resolved = resolveIfRef<OpenAPIV3.SchemaObject>(ctx.doc, effective);

  // `'items' in` narrows to the array schema; the type check covers OAS 3.1's `type: ['array', 'null']`.
  if (getNonNullTypes(resolved).includes('array') && 'items' in resolved) {
    return {
      value: resolveParamWire(resolved.items, ctx, scope, propertyName).value,
      itemNullable: resolveCsharpNullability(resolved.items, ctx).nullable,
    };
  }

  if (resolved.enum && Array.isArray(resolved.enum)) {
    const value: WireValue = isNumericSchema(resolved)
      ? {kind: 'int-enum'}
      : {kind: 'string-enum', converter: enumCompanionName(ctx.names, wireEnumName(effective, ctx, scope, propertyName))};
    return {value, itemNullable: false};
  }

  return {value: {kind: 'scalar', format: scalarWireFormat(resolved)}, itemNullable: false};
};
