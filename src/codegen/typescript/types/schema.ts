import type {OpenAPIV3} from 'openapi-types';
import {readDictionaryKeyEnum, readEnumVarNames} from '../../schema-extensions.js';
import {hasAdditionalProperties, hasFixedProperties, isPureDictionary, isRef, resolveIfRef, getNonNullTypes, extractRefName, getNullableWrapperBranch, unwrapNullable} from '../../../parser/resolver.js';
import {classifyGenerics, tryParseInstantiation, type GenericsClassification} from '../../generics.js';
import type {CodegenConfig} from '../../../config/schema.js';
import {toCamelCase, toPascalCase, formatPropertyName, formatJsDoc, formatEnumValue, enumKeyedRecordType} from './identifiers.js';
import type {InlineEnum} from './enums.js';
import type {DiscriminatorLiteral} from './discriminator.js';

/** OAS 3.1 fields not present on OpenAPIV3.SchemaObject, reached via local casts. */
interface DynamicSchema {
  $defs?: Record<string, {$dynamicAnchor?: string}>;
  $dynamicRef?: string;
}

/** Context for type generation; accumulates inline enums found during processing. */
export interface GenerationContext {
  doc: OpenAPIV3.Document;
  config: CodegenConfig;
  inlineEnums: InlineEnum[];
  /** Maps schema name to its discriminator literal info */
  discriminatorLiterals: Map<string, DiscriminatorLiteral>;
  /** Track if Dayjs type is used (for import generation) */
  usesDayjs: boolean;
  /** Names of schemas that are generic templates (emit as interface Foo<T, ...>) */
  genericTemplates: Set<string>;
  /** Maps concrete schema name to its instantiation info (these are skipped during emission) */
  concreteInstantiations: GenericsClassification['concreteInstantiations'];
  /** Maps template name to its anchor names (declaration order). Optional — defaults to empty if absent. */
  templateAnchors?: Map<string, string[]>;
}

/** Resolves a generic instantiation (named via concreteInstantiations or inline) to a TypeScript type string like "Template<X, Y>". */
const resolveInstantiation = (
  template: string,
  typeParams: import('../../generics.js').TypeParamBinding[],
  ctx: GenerationContext,
): string => {
  const parts = typeParams.map((binding) => {
    if (binding.kind === 'ref') {
      return schemaToTypeString({$ref: `#/components/schemas/${binding.name}`}, ctx);
    }
    return schemaToTypeString(binding.schema, ctx);
  });
  return `${template}<${parts.join(', ')}>`;
};

/**
 * Checks a synthesized inline-enum name against `components.schemas` and the enums already synthesized, so two
 * declarations never share a name (`Pet.status` against a schema `PetStatus` would emit two `export const PetStatus`).
 * True when this exact location already registered the name, which is a re-resolution to skip; any other clash throws.
 */
const isSameInlineEnum = (enumName: string, location: string, ctx: GenerationContext): boolean => {
  if (ctx.doc.components?.schemas?.[enumName] !== undefined) {
    throw new Error(
      `Inline enum at '${location}' would synthesize the type name '${enumName}', which collides with the existing ` +
        `components.schemas entry '${enumName}'. Rename the conflicting property, or rename '${enumName}', ` +
        `to avoid the collision. OpenCodegen will not silently disambiguate it.`,
    );
  }
  const existing = ctx.inlineEnums.find((inline) => inline.name === enumName);
  if (existing === undefined) return false;
  if (existing.location === location) return true;
  throw new Error(
    `Inline enum at '${location}' would synthesize the type name '${enumName}', which collides with the enum ` +
      `already synthesized from '${existing.location}'. Rename one of the conflicting properties. ` +
      `OpenCodegen will not silently disambiguate it.`,
  );
};

/** Converts an OpenAPI schema to a TypeScript type string — primitives, arrays, refs, inline objects, and inline generic bindings. */
export const schemaToTypeString = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
  parentName?: string,
  propertyName?: string,
): string => {
  // Inside a generic template, $dynamicRef "#<anchorName>" becomes the type parameter name (e.g. T).
  const dynSchema = schema as unknown as DynamicSchema;
  if (dynSchema.$dynamicRef && typeof dynSchema.$dynamicRef === 'string') {
    const anchorName = dynSchema.$dynamicRef.slice(1);
    return anchorName;
  }

  // Inline binding at use site: { allOf: [{$ref: 'Template'}], $defs: {...} }
  if (!isRef(schema) && ctx.templateAnchors) {
    const inlineInst = tryParseInstantiation(schema, ctx.genericTemplates, ctx.templateAnchors);
    if (inlineInst) {
      return resolveInstantiation(inlineInst.template, inlineInst.typeParams, ctx);
    }
  }

  if (isRef(schema)) {
    const namedInst = ctx.concreteInstantiations.get(extractRefName(schema.$ref) ?? '');
    if (namedInst) {
      return resolveInstantiation(namedInst.template, namedInst.typeParams, ctx);
    }
    const refPath = schema.$ref;
    const name = extractRefName(refPath);
    if (name) return name;
    throw new Error(`Unsupported $ref format: ${refPath}`);
  }

  const schemaObj = schema as OpenAPIV3.SchemaObject;

  // The nullable wrapper `oneOf: [{type: 'null'}, X]` is X; generateProperty adds the nullability.
  const wrapped = getNullableWrapperBranch(schemaObj);
  if (wrapped) return schemaToTypeString(wrapped, ctx, parentName, propertyName);

  // OAS 3.1 type array (e.g. { type: ['string', 'null'] }): nullability is handled by
  // generateProperty via isNullable, so this only derives the non-null base type(s).
  const nonNullTypes = getNonNullTypes(schemaObj);
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    if (nonNullTypes.length === 0) {
      return 'null';
    }
    if (nonNullTypes.length === 1) {
      // Cast via unknown to bypass openapi-types' union constraint on the type field.
      const singleTypeSchema = {...schemaObj, type: nonNullTypes[0]} as unknown as OpenAPIV3.SchemaObject;
      return schemaToTypeString(singleTypeSchema, ctx, parentName, propertyName);
    }
    return nonNullTypes
      .map((t) => {
        const singleTypeSchema = {...schemaObj, type: t} as unknown as OpenAPIV3.SchemaObject;
        return schemaToTypeString(singleTypeSchema, ctx, parentName, propertyName);
      })
      .join(' | ');
  }

  // OAS 3.1 `const` — shorthand for a single-value enum, e.g. { const: 'active' } → 'active'.
  const constValue = (schemaObj as unknown as {const?: unknown}).const;
  if (constValue !== undefined) {
    if (constValue === null) return 'null';
    if (typeof constValue === 'string') return `'${constValue}'`;
    if (typeof constValue === 'number' || typeof constValue === 'boolean') return String(constValue);
    return `'${String(constValue)}'`;
  }

  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const values = schemaObj.enum as (string | number | null)[];

    if (parentName && propertyName) {
      const enumName = `${parentName}${toPascalCase(propertyName)}`;
      const location = `${parentName}.${propertyName}`;
      if (isSameInlineEnum(enumName, location, ctx)) return enumName;
      const varNames = readEnumVarNames(schemaObj, enumName, values.length);
      ctx.inlineEnums.push({name: enumName, values, varNames, location});
      return enumName;
    }

    return values.map((v) => (v === null ? 'null' : formatEnumValue(v))).join(' | ');
  }

  switch (schemaObj.type) {
    case 'string':
      if (schemaObj.format === 'date' || schemaObj.format === 'date-time') {
        if (ctx.config.dateType === 'dayjs') {
          ctx.usesDayjs = true;
          return 'Dayjs';
        }
        return ctx.config.dateType;
      }
      return 'string';

    case 'number':
      return 'number';

    case 'integer':
      if (schemaObj.format === 'int64' && ctx.config.int64Type && ctx.config.int64Type !== 'number') {
        return ctx.config.int64Type;
      }
      return 'number';

    case 'boolean':
      return 'boolean';

    case 'array': {
      // OAS 3.1 tuple: prefixItems defines each positional element's schema.
      const prefixItems = (schemaObj as unknown as {prefixItems?: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[]}).prefixItems;
      if (prefixItems && Array.isArray(prefixItems)) {
        const tupleTypes = prefixItems.map((s) => schemaToTypeString(s, ctx, parentName, propertyName));
        // items: false closes the tuple (OAS 3.1); a schema opens it with a typed rest; absent means unknown rest.
        const items = (schemaObj as unknown as {items?: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | false}).items;
        if (items === false) {
          return `[${tupleTypes.join(', ')}]`;
        }
        if (items && typeof items === 'object') {
          const restType = schemaToTypeString(items, ctx, parentName, propertyName);
          return `[${tupleTypes.join(', ')}, ...${restType}[]]`;
        }
        return `[${tupleTypes.join(', ')}, ...unknown[]]`;
      }
      if (schemaObj.items) {
        const itemType = schemaToTypeString(schemaObj.items, ctx, parentName, propertyName);
        return `${itemType}[]`;
      }
      return 'unknown[]';
    }

    case 'object':
      return handleObjectType(schemaObj, ctx, parentName, propertyName);

    default:
      if (schemaObj.allOf) {
        return handleAllOf(schemaObj.allOf, ctx);
      }

      // oneOf/anyOf both become union types — TS can't distinguish the semantics.
      if (schemaObj.anyOf) {
        return handleUnionType(schemaObj.anyOf, ctx);
      }
      if (schemaObj.oneOf) {
        return handleUnionType(schemaObj.oneOf, ctx);
      }

      // No `type: 'object'`, but properties and/or additionalProperties — an object, as when the type is declared.
      if (schemaObj.properties !== undefined || hasAdditionalProperties(schemaObj)) {
        return handleObjectType(schemaObj, ctx, parentName, propertyName);
      }

      return 'unknown';
  }
};

/** Handles allOf schema composition — returns an intersection type for inline use. */
export const handleAllOf = (
  allOf: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  const parts: string[] = [];

  for (const schema of allOf) {
    if (isRef(schema)) {
      parts.push(schemaToTypeString(schema, ctx));
    } else {
      const typeStr = schemaToTypeString(schema, ctx);
      parts.push(typeStr);
    }
  }

  return parts.join(' & ');
};

/** Handles oneOf/anyOf — returns a union type. */
export const handleUnionType = (
  schemas: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  const parts: string[] = [];

  for (const schema of schemas) {
    parts.push(schemaToTypeString(schema, ctx));
  }

  return parts.join(' | ');
};

/** The TypeScript type for additionalProperties. */
export const getAdditionalPropertiesType = (
  additionalProps: OpenAPIV3.SchemaObject['additionalProperties'],
  ctx: GenerationContext,
): string => {
  if (additionalProps === true) {
    return 'unknown';
  }
  if (typeof additionalProps === 'object') {
    return schemaToTypeString(additionalProps, ctx);
  }
  return 'unknown';
};

/**
 * The type of a pure dictionary (no fixed properties): `Record<string, V>`, or a record over the
 * key enum's key type when the schema carries `x-dictionary-key`. Shared by the inline and the
 * named-schema paths so both emit the same string.
 */
export const dictionaryTypeString = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  location: string,
): string => {
  const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx);
  const keyEnum = readDictionaryKeyEnum(schema, location);
  if (!keyEnum) return `Record<string, ${valueType}>`;
  const enumTypeName = schemaToTypeString({$ref: `#/components/schemas/${keyEnum}`}, ctx);
  return enumKeyedRecordType(enumTypeName, valueType);
};

/** Handles object type schemas, including additionalProperties. */
export const handleObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  parentName?: string,
  propertyName?: string,
): string => {
  // Pure dictionary — no fixed properties.
  if (isPureDictionary(schema)) {
    const location = [parentName, propertyName].filter(Boolean).join('.') || '<inline schema>';
    return dictionaryTypeString(schema, ctx, location);
  }

  if (hasFixedProperties(schema)) {
    const props = generatePropertiesInline(schema, ctx, parentName);

    if (hasAdditionalProperties(schema)) {
      const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx);
      if (valueType === 'unknown') {
        return `{ ${props}; [key: string]: unknown }`;
      } else {
        console.warn(`Warning: Mixed properties with typed additionalProperties may have type conflicts`);
        return `{ ${props} } & Record<string, ${valueType}>`;
      }
    }

    return `{ ${props} }`;
  }

  return 'Record<string, unknown>';
};

/** Options for generating a single property. */
export interface PropertyOptions {
  propName: string;
  propSchema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;
  isRequired: boolean;
  ctx: GenerationContext;
  parentName?: string;
  /** Override type string (e.g., for discriminator literals) */
  overrideType?: string;
  /** Force required even if not in required array (e.g., for discriminators) */
  forceRequired?: boolean;
}

/** Generates a single property declaration with optional JSDoc on the line above. */
export const generateProperty = (opts: PropertyOptions): string => {
  const {propName, propSchema, isRequired, ctx, parentName, overrideType, forceRequired} = opts;

  const resolved = resolveIfRef(ctx.doc, propSchema);
  const {nullable} = unwrapNullable(propSchema, ctx.doc);

  const baseName = ctx.config.propertyNameStyle === 'camelCase' ? toCamelCase(propName) : propName;
  const tsName = formatPropertyName(baseName);

  const typeStr = overrideType ?? schemaToTypeString(propSchema, ctx, parentName, propName);

  const isActuallyRequired = forceRequired || isRequired;
  const optionalMark = isActuallyRequired ? '' : '?';

  // Skip `| undefined` on optional properties — `?:` already implies it under strictNullChecks.
  let fullType = typeStr;
  if (nullable && !overrideType) {
    const nullType = ctx.config.nullableType === 'null' ? 'null' : 'undefined';
    const isRedundantUndefined = nullType === 'undefined' && !isActuallyRequired;
    if (!isRedundantUndefined) {
      fullType = `${typeStr} | ${nullType}`;
    }
  }

  const description = 'description' in resolved ? resolved.description : undefined;
  const isDeprecated = 'deprecated' in resolved ? (resolved as unknown as {deprecated?: boolean}).deprecated === true : false;
  // Prefer examples[0] (OAS 3.1 array) over example (OAS 3.0 scalar).
  const resolvedAny = resolved as unknown as {example?: unknown; examples?: unknown[]};
  const exampleValue =
    Array.isArray(resolvedAny.examples) && resolvedAny.examples.length > 0
      ? resolvedAny.examples[0]
      : resolvedAny.example;
  const hasExample = exampleValue !== undefined;

  let jsDoc = '';
  if (!description && !hasExample && isDeprecated) {
    jsDoc = `/** @deprecated */\n  `;
  } else if (description && !hasExample && !isDeprecated) {
    jsDoc = `/** ${description} */\n  `;
  } else if (description || hasExample || isDeprecated) {
    const parts: string[] = [];
    if (description) parts.push(` * ${description}`);
    if (isDeprecated) parts.push(` * @deprecated`);
    if (hasExample) parts.push(` * @example ${JSON.stringify(exampleValue)}`);
    jsDoc = `/**\n  ${parts.join('\n  ')}\n  */\n  `;
  }

  return `${jsDoc}${tsName}${optionalMark}: ${fullType}`;
};

/** Generates properties for an object schema, as an array of property strings. */
export const generateProperties = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  parentName?: string,
): string[] => {
  if (!schema.properties) return [];

  const required = new Set(schema.required ?? []);
  const discriminatorInfo = parentName ? ctx.discriminatorLiterals.get(parentName) : undefined;

  const props: string[] = [];
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    const isDiscriminator = discriminatorInfo && propName === discriminatorInfo.property;

    props.push(
      generateProperty({
        propName,
        propSchema,
        isRequired: required.has(propName),
        ctx,
        parentName,
        overrideType: isDiscriminator ? `'${discriminatorInfo.value}'` : undefined,
        forceRequired: isDiscriminator,
      }),
    );
  }

  return props;
};

/** Generates properties for inline object types (semicolon-separated). */
export const generatePropertiesInline = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  parentName?: string,
): string => {
  return generateProperties(schema, ctx, parentName).join('; ');
};

// Re-exported from the shared, language-neutral reader so both generators validate
// `x-enum-varnames` identically — this is a backend contract, see schema-extensions.ts.
export {readEnumVarNames};
