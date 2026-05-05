import type {OpenAPIV3} from 'openapi-types';
import {isRef, resolveIfRef, isNullable as checkNullable, getNonNullTypes, extractRefName} from '../../parser/resolver.js';
import {classifyGenerics, tryParseInstantiation, type GenericsClassification} from '../generics.js';
import type {CodegenConfig} from '../../config/schema.js';
import {toCamelCase, toPascalCase, formatPropertyName, formatJsDoc, formatEnumValue} from './identifiers.js';
import type {InlineEnum} from './enums.js';
import type {DiscriminatorLiteral} from './discriminator.js';

/**
 * Narrow interface for OAS 3.1 fields not present on OpenAPIV3.SchemaObject.
 * Used via local casts to access $dynamicAnchor, $dynamicRef, and $defs.
 */
interface DynamicSchema {
  $defs?: Record<string, {$dynamicAnchor?: string}>;
  $dynamicRef?: string;
}

/**
 * Context for type generation, accumulates inline enums found during processing.
 */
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

/**
 * Read and validate `x-enum-varnames` from an enum schema.
 * Returns the names array if present and well-formed, undefined otherwise.
 * Throws on length mismatch — a contract violation worth surfacing rather than silently
 * truncating or padding.
 */
export const readEnumVarNames = (
  schemaObj: OpenAPIV3.SchemaObject,
  enumName: string,
  enumLength: number,
): string[] | undefined => {
  const raw = (schemaObj as unknown as {'x-enum-varnames'?: unknown})['x-enum-varnames'];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.every((v): v is string => typeof v === 'string')) {
    throw new Error(
      `Schema '${enumName}': 'x-enum-varnames' must be an array of strings, got ${JSON.stringify(raw)}`,
    );
  }
  if (raw.length !== enumLength) {
    throw new Error(
      `Schema '${enumName}': 'x-enum-varnames' length (${raw.length}) does not match 'enum' length (${enumLength}). The arrays must be positionally aligned.`,
    );
  }
  return raw;
};

/**
 * Resolve a generic instantiation (named via concreteInstantiations or inline)
 * to a TypeScript type string like "Template<X, Y>".
 */
const resolveInstantiation = (
  template: string,
  typeParams: import('../generics.js').TypeParamBinding[],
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
 * Convert an OpenAPI schema to a TypeScript type string.
 * Handles primitives, arrays, refs, inline objects, and inline generic bindings.
 */
export const schemaToTypeString = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
  parentName?: string,
  propertyName?: string,
): string => {
  // Handle $dynamicRef — inside generic templates, this becomes the type parameter name (e.g. T)
  const dynSchema = schema as unknown as DynamicSchema;
  if (dynSchema.$dynamicRef && typeof dynSchema.$dynamicRef === 'string') {
    // $dynamicRef format is "#<anchorName>" — strip the leading "#"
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

  // Handle $ref (named instantiation substitution + plain refs)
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

  // Handle OAS 3.1 type array (e.g. { type: ['string', 'null'] })
  // The nullability is already handled by generateProperty via isNullable; here we just
  // derive the base type(s) from the non-null members so that schemaToTypeString always
  // returns a scalar-like type string (without the null part).
  const nonNullTypes = getNonNullTypes(schemaObj);
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    // type is an array — emit union of non-null types (null appended by caller)
    if (nonNullTypes.length === 0) {
      return 'null';
    }
    if (nonNullTypes.length === 1) {
      // Delegate to the normal single-type path by synthesising a scalar-type schema
      // Cast via unknown to bypass openapi-types' union constraint on the type field
      const singleTypeSchema = {...schemaObj, type: nonNullTypes[0]} as unknown as OpenAPIV3.SchemaObject;
      return schemaToTypeString(singleTypeSchema, ctx, parentName, propertyName);
    }
    // Multi-type union: each non-null type becomes its own branch
    return nonNullTypes
      .map((t) => {
        const singleTypeSchema = {...schemaObj, type: t} as unknown as OpenAPIV3.SchemaObject;
        return schemaToTypeString(singleTypeSchema, ctx, parentName, propertyName);
      })
      .join(' | ');
  }

  // Handle OAS 3.1 `const` — shorthand for a single-value enum.
  // e.g. { const: 'active' } → 'active'
  const constValue = (schemaObj as unknown as {const?: unknown}).const;
  if (constValue !== undefined) {
    if (constValue === null) return 'null';
    if (typeof constValue === 'string') return `'${constValue}'`;
    if (typeof constValue === 'number' || typeof constValue === 'boolean') return String(constValue);
    // Fallback for unexpected const types
    return `'${String(constValue)}'`;
  }

  // Handle enum
  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const values = schemaObj.enum as (string | number | null)[];

    // If this is an inline enum (has parent and property), extract it
    if (parentName && propertyName) {
      const enumName = `${parentName}${toPascalCase(propertyName)}`;
      const varNames = readEnumVarNames(schemaObj, enumName, values.length);
      ctx.inlineEnums.push({name: enumName, values, varNames});
      return enumName;
    }

    // For top-level enums without a name, return union directly
    return values.map((v) => (v === null ? 'null' : formatEnumValue(v))).join(' | ');
  }

  // Handle by type
  switch (schemaObj.type) {
    case 'string':
      // Check for date formats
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
      // OAS 3.1 tuple: prefixItems defines each positional element's schema
      const prefixItems = (schemaObj as unknown as {prefixItems?: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[]}).prefixItems;
      if (prefixItems && Array.isArray(prefixItems)) {
        const tupleTypes = prefixItems.map((s) => schemaToTypeString(s, ctx, parentName, propertyName));
        // In OAS 3.1, items can be false (boolean) to close the tuple — cast to access it
        const items = (schemaObj as unknown as {items?: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | false}).items;
        // items: false → closed tuple (no rest element)
        if (items === false) {
          return `[${tupleTypes.join(', ')}]`;
        }
        // items: <schema> → open tuple with typed rest
        if (items && typeof items === 'object') {
          const restType = schemaToTypeString(items, ctx, parentName, propertyName);
          return `[${tupleTypes.join(', ')}, ...${restType}[]]`;
        }
        // items absent → open tuple with unknown rest
        return `[${tupleTypes.join(', ')}, ...unknown[]]`;
      }
      if (schemaObj.items) {
        const itemType = schemaToTypeString(schemaObj.items, ctx, parentName, propertyName);
        return `${itemType}[]`;
      }
      return 'unknown[]';
    }

    case 'object':
      return handleObjectType(schemaObj, ctx, parentName);

    default:
      // Handle allOf
      if (schemaObj.allOf) {
        return handleAllOf(schemaObj.allOf, ctx);
      }

      // Handle anyOf, oneOf - both become union types
      if (schemaObj.anyOf) {
        return handleUnionType(schemaObj.anyOf, ctx);
      }
      if (schemaObj.oneOf) {
        return handleUnionType(schemaObj.oneOf, ctx);
      }

      // No type specified but has properties - treat as object
      if (schemaObj.properties) {
        const props = generatePropertiesInline(schemaObj, ctx, parentName);
        return `{ ${props} }`;
      }

      return 'unknown';
  }
};

/**
 * Handle allOf schema composition - returns intersection type for inline use.
 */
export const handleAllOf = (
  allOf: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  const parts: string[] = [];

  for (const schema of allOf) {
    if (isRef(schema)) {
      parts.push(schemaToTypeString(schema, ctx));
    } else {
      // Inline schema - generate inline type
      const typeStr = schemaToTypeString(schema, ctx);
      parts.push(typeStr);
    }
  }

  return parts.join(' & ');
};

/**
 * Handle oneOf/anyOf - returns union type.
 */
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

/**
 * Get the TypeScript type for additionalProperties.
 */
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
 * Handle object type schemas, including additionalProperties.
 */
export const handleObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  parentName?: string,
): string => {
  const hasProperties = schema.properties && Object.keys(schema.properties).length > 0;
  const hasAdditionalProps = schema.additionalProperties !== undefined && schema.additionalProperties !== false;

  // Pure dictionary - no fixed properties
  if (!hasProperties && hasAdditionalProps) {
    const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx);
    return `Record<string, ${valueType}>`;
  }

  // Object with fixed properties
  if (hasProperties) {
    const props = generatePropertiesInline(schema, ctx, parentName);

    // Mixed: fixed properties + additionalProperties
    if (hasAdditionalProps) {
      const valueType = getAdditionalPropertiesType(schema.additionalProperties, ctx);
      if (valueType === 'unknown') {
        // additionalProperties: true - add index signature
        return `{ ${props}; [key: string]: unknown }`;
      } else {
        // Typed additionalProperties - use intersection (warn about potential issues)
        console.warn(`Warning: Mixed properties with typed additionalProperties may have type conflicts`);
        return `{ ${props} } & Record<string, ${valueType}>`;
      }
    }

    return `{ ${props} }`;
  }

  // Empty object
  return 'Record<string, unknown>';
};

/**
 * Options for generating a single property.
 */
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

/**
 * Generate a single property declaration with optional JSDoc.
 * Returns the property with optional JSDoc comment on the line above.
 */
export const generateProperty = (opts: PropertyOptions): string => {
  const {propName, propSchema, isRequired, ctx, parentName, overrideType, forceRequired} = opts;

  const resolved = resolveIfRef(ctx.doc, propSchema);
  const nullable = checkNullable(resolved);

  // Format property name (quote if needed, apply camelCase if configured)
  const baseName = ctx.config.propertyNameStyle === 'camelCase' ? toCamelCase(propName) : propName;
  const tsName = formatPropertyName(baseName);

  // Get type string
  const typeStr = overrideType ?? schemaToTypeString(propSchema, ctx, parentName, propName);

  // Determine if optional
  const isActuallyRequired = forceRequired || isRequired;
  const optionalMark = isActuallyRequired ? '' : '?';

  // Build full type with nullable. Skip `| undefined` on optional properties since
  // the `?:` modifier already implies undefined under strictNullChecks — emitting both
  // is just noise. `| null` is always kept (null and undefined are distinct values).
  let fullType = typeStr;
  if (nullable && !overrideType) {
    const nullType = ctx.config.nullableType === 'null' ? 'null' : 'undefined';
    const isRedundantUndefined = nullType === 'undefined' && !isActuallyRequired;
    if (!isRedundantUndefined) {
      fullType = `${typeStr} | ${nullType}`;
    }
  }

  // Get description and example for JSDoc
  const description = 'description' in resolved ? resolved.description : undefined;
  const isDeprecated = 'deprecated' in resolved ? (resolved as unknown as {deprecated?: boolean}).deprecated === true : false;
  // Prefer examples[0] (OAS 3.1 array) over example (OAS 3.0 scalar)
  const resolvedAny = resolved as unknown as {example?: unknown; examples?: unknown[]};
  const exampleValue =
    Array.isArray(resolvedAny.examples) && resolvedAny.examples.length > 0
      ? resolvedAny.examples[0]
      : resolvedAny.example;
  const hasExample = exampleValue !== undefined;

  let jsDoc = '';
  if (!description && !hasExample && isDeprecated) {
    // Deprecated only — compact form
    jsDoc = `/** @deprecated */\n  `;
  } else if (description && !hasExample && !isDeprecated) {
    // Description only — keep the existing compact single-line format
    jsDoc = `/** ${description} */\n  `;
  } else if (description || hasExample || isDeprecated) {
    // Any combination requiring multi-line JSDoc
    const parts: string[] = [];
    if (description) parts.push(` * ${description}`);
    if (isDeprecated) parts.push(` * @deprecated`);
    if (hasExample) parts.push(` * @example ${JSON.stringify(exampleValue)}`);
    jsDoc = `/**\n  ${parts.join('\n  ')}\n  */\n  `;
  }

  return `${jsDoc}${tsName}${optionalMark}: ${fullType}`;
};

/**
 * Generate properties for an object schema.
 * Returns array of property strings.
 */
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
    // Check if this is a discriminator property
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

/**
 * Generate properties for inline object types (semicolon-separated).
 */
export const generatePropertiesInline = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  parentName?: string,
): string => {
  return generateProperties(schema, ctx, parentName).join('; ');
};
