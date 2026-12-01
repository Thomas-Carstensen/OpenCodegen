import type {OpenAPIV3} from 'openapi-types';
import {dictionaryKeyEnumOf, type DictionaryKeyEnum} from '../../dictionary-keys.js';
import {readEnumVarNames} from '../../schema-extensions.js';
import {
  hasAdditionalProperties,
  hasFixedProperties,
  isObjectShaped,
  isPureDictionary,
  isRef,
  isUntypedAdditionalProperties,
  resolveIfRef,
  getNonNullTypes,
  extractRefName,
  getNullableWrapperBranch,
  schemaRef,
  unwrapNullable,
  withType,
  type MergedPropertiesOf,
  type Schema31,
} from '../../../parser/resolver.js';
import {bindingToSchema, tryParseInstantiation, type GenericsClassification, type TypeParamBinding} from '../../generics.js';
import type {ResolvedCodegenConfig} from '../../../config/schema.js';
import {enumCompanionName, inlineObjectScope, inlineTypeName, schemaTypeName, type InlineScope, type NameTable} from '../../naming.js';
import {
  toCamelCase,
  formatPropertyName,
  formatEnumValue,
  enumKeyedRecordType,
  jsDocText,
  quotedKey,
  verbatimIdentifier,
} from './identifiers.js';
import type {InlineEnum} from './enums.js';
import type {DiscriminatorLiteral} from './discriminator.js';
import type {DeclarationKind} from './index.js';

/** OAS 3.1 fields not present on OpenAPIV3.SchemaObject, reached via local casts. */
interface DynamicSchema {
  $defs?: Record<string, {$dynamicAnchor?: string}>;
  $dynamicRef?: string;
}

/** Context for type generation; accumulates inline enums found during processing. */
export interface GenerationContext {
  doc: OpenAPIV3.Document;
  config: ResolvedCodegenConfig;
  inlineEnums: InlineEnum[];
  /** Maps schema name to its discriminator literal info */
  discriminatorLiterals: Map<string, DiscriminatorLiteral>;
  /** Track if Dayjs type is used (for import generation) */
  usesDayjs: boolean;
  /** Names of schemas that are generic templates (emit as interface Foo<T, ...>) */
  genericTemplates: Set<string>;
  /** Maps concrete schema name to its instantiation info (these are skipped during emission) */
  concreteInstantiations: GenericsClassification['concreteInstantiations'];
  /** Maps template name to its anchor names (declaration order). */
  templateAnchors: Map<string, string[]>;
  /** The run's settled names: every schema's type name, and every type name a synthesised one must not take. */
  names: NameTable;
  /** Every component schema's properties through its `allOf`, merged once per run. */
  mergedProperties: MergedPropertiesOf;
  /** The validated key enums by component name, the only ones a dictionary is keyed by. */
  dictionaryKeys: ReadonlyMap<string, DictionaryKeyEnum>;
  /** The declarations of inline operation schemas named so far (`PostContactPersonsBody`), by type name, for `types.ts`. */
  operationTypes: Map<string, string>;
  /** How each component schema is declared, classified once per name. */
  declarationKinds: Map<string, DeclarationKind>;
}

/** Resolves a generic instantiation (named via concreteInstantiations or inline) to a TypeScript type string like "Template<X, Y>". */
const resolveInstantiation = (
  template: string,
  typeParams: TypeParamBinding[],
  ctx: GenerationContext,
): string => {
  const parts = typeParams.map((binding) => schemaToTypeString(bindingToSchema(binding), ctx));
  return `${schemaTypeName(ctx.names, template)}<${parts.join(', ')}>`;
};

/** Converts an OpenAPI schema to a TypeScript type string — primitives, arrays, refs, inline objects, and inline generic bindings. */
export const schemaToTypeString = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ctx: GenerationContext,
  scope?: InlineScope,
  propertyName?: string,
): string => {
  // Inside a generic template, $dynamicRef "#<anchorName>" becomes the type parameter name (e.g. T).
  const dynSchema = schema as unknown as DynamicSchema;
  if (dynSchema.$dynamicRef && typeof dynSchema.$dynamicRef === 'string') {
    return verbatimIdentifier(dynSchema.$dynamicRef.slice(1), '$dynamicRef target');
  }

  // Inline binding at use site: { allOf: [{$ref: 'Template'}], $defs: {...} }
  if (!isRef(schema)) {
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
    if (name) return schemaTypeName(ctx.names, name);
    throw new Error(`Unsupported $ref format: ${refPath}`);
  }

  const schemaObj = schema;

  // The nullable wrapper `oneOf: [{type: 'null'}, X]` is X; generateProperty adds the nullability.
  const wrapped = getNullableWrapperBranch(schemaObj);
  if (wrapped) return schemaToTypeString(wrapped, ctx, scope, propertyName);

  // OAS 3.1 type array (e.g. { type: ['string', 'null'] }): nullability is handled by
  // generateProperty via isNullable, so this only derives the non-null base type(s).
  const nonNullTypes = getNonNullTypes(schemaObj);
  if (Array.isArray((schemaObj as unknown as {type?: unknown}).type)) {
    if (nonNullTypes.length === 0) {
      return 'null';
    }
    if (nonNullTypes.length === 1) {
      return schemaToTypeString(withType(schemaObj, nonNullTypes[0]!), ctx, scope, propertyName);
    }
    return nonNullTypes
      .map((t) => schemaToTypeString(withType(schemaObj, t), ctx, scope, propertyName))
      .join(' | ');
  }

  // OAS 3.1 `const` — shorthand for a single-value enum, e.g. { const: 'active' } → 'active'.
  const constValue = (schemaObj as unknown as {const?: unknown}).const;
  if (constValue !== undefined) {
    if (constValue === null) return 'null';
    if (typeof constValue === 'number' || typeof constValue === 'boolean') return String(constValue);
    return quotedKey(String(constValue));
  }

  if (schemaObj.enum && Array.isArray(schemaObj.enum)) {
    const values: (string | number | null)[] = schemaObj.enum;

    if (scope && propertyName) {
      // Settled once for the whole document: unique, or shared by every location holding the same enum.
      const enumName = inlineTypeName(ctx.names, scope, propertyName);
      if (ctx.inlineEnums.some((inline) => inline.name === enumName)) return enumName;
      const varNames = readEnumVarNames(schemaObj, enumName, values.length);
      ctx.inlineEnums.push({name: enumName, values, varNames});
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
        const tupleTypes = prefixItems.map((s) => schemaToTypeString(s, ctx, scope, propertyName));
        // items: false closes the tuple (OAS 3.1); a schema opens it with a typed rest; absent means unknown rest.
        const items = (schemaObj as unknown as {items?: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | false}).items;
        if (items === false) {
          return `[${tupleTypes.join(', ')}]`;
        }
        if (items && typeof items === 'object') {
          const restType = schemaToTypeString(items, ctx, scope, propertyName);
          return `[${tupleTypes.join(', ')}, ...${restType}[]]`;
        }
        return `[${tupleTypes.join(', ')}, ...unknown[]]`;
      }
      if (schemaObj.items) {
        const itemType = schemaToTypeString(schemaObj.items, ctx, scope, propertyName);
        return `${itemType}[]`;
      }
      return 'unknown[]';
    }

    case 'object':
      return handleObjectType(schemaObj, ctx, scope, propertyName);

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
      if (isObjectShaped(schemaObj)) {
        return handleObjectType(schemaObj, ctx, scope, propertyName);
      }

      return 'unknown';
  }
};

/** Handles allOf schema composition — returns an intersection type for inline use. */
export const handleAllOf = (
  allOf: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  return allOf.map((schema) => schemaToTypeString(schema, ctx)).join(' & ');
};

/** Handles oneOf/anyOf — returns a union type. */
export const handleUnionType = (
  schemas: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[],
  ctx: GenerationContext,
): string => {
  return schemas.map((schema) => schemaToTypeString(schema, ctx)).join(' | ');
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
  const keyEnum = dictionaryKeyEnumOf(schema, location, ctx.dictionaryKeys);
  if (!keyEnum) return `Record<string, ${valueType}>`;
  const enumTypeName = schemaToTypeString({$ref: schemaRef(keyEnum)}, ctx);
  return enumKeyedRecordType(enumCompanionName(ctx.names, enumTypeName), valueType);
};

/** Handles object type schemas, including additionalProperties. */
export const handleObjectType = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  scope?: InlineScope,
  propertyName?: string,
): string => {
  // Pure dictionary — no fixed properties.
  if (isPureDictionary(schema)) {
    const location = [scope?.name, propertyName].filter(Boolean).join('.') || '<inline schema>';
    return dictionaryTypeString(schema, ctx, location);
  }

  if (hasFixedProperties(schema)) {
    // Its properties are named under the object's own location (`Pet.owner.status` -> `PetOwnerStatus`), as in C#.
    const innerScope = scope && propertyName !== undefined ? inlineObjectScope(ctx.names, scope, propertyName) : scope;
    const props = generatePropertiesInline(schema, ctx, innerScope);

    if (isUntypedAdditionalProperties(schema)) return `{ ${props}; [key: string]: unknown }`;
    if (hasAdditionalProperties(schema)) {
      console.warn(`Warning: Mixed properties with typed additionalProperties may have type conflicts`);
      return `{ ${props} } & Record<string, ${getAdditionalPropertiesType(schema.additionalProperties, ctx)}>`;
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
  /** Where the property sits, which names an inline enum synthesised from it. */
  scope?: InlineScope;
  /** Override type string (e.g., for discriminator literals) */
  overrideType?: string;
  /** Force required even if not in required array (e.g., for discriminators) */
  forceRequired?: boolean;
}

/** A property's name as declared: its wire name, or its camelCase under `propertyNameStyle: 'camelCase'`. */
const declaredPropertyName = (propName: string, ctx: GenerationContext): string =>
  ctx.config.propertyNameStyle === 'camelCase' ? toCamelCase(propName) : propName;

/** One property as it is declared, without its JSDoc: what two declarations of one property must agree on. */
export interface PropertySignature {
  name: string;
  optional: boolean;
  type: string;
}

/**
 * A property's declared name, optionality and type. Under `nullableType: 'undefined'` a nullable property is optional
 * even when required, since `undefined` is how its null arrives and `?:` already holds it; with `'null'` it is typed
 * `| null` and keeps its required mark.
 */
export const propertySignature = (opts: PropertyOptions): PropertySignature => {
  const {propName, propSchema, isRequired, ctx, scope, overrideType, forceRequired} = opts;
  const {nullable} = unwrapNullable(propSchema, ctx.doc);
  const type = overrideType ?? schemaToTypeString(propSchema, ctx, scope, propName);
  const nullableValue = nullable && !overrideType;
  const required = (forceRequired || isRequired) && !(nullableValue && ctx.config.nullableType === 'undefined');
  return {
    name: formatPropertyName(declaredPropertyName(propName, ctx)),
    optional: !required,
    type: nullableValue && ctx.config.nullableType === 'null' ? `${type} | null` : type,
  };
};

/** Generates a single property declaration with optional JSDoc on the line above. */
export const generateProperty = (opts: PropertyOptions): string => {
  const resolved = resolveIfRef(opts.ctx.doc, opts.propSchema);
  const {name, optional, type} = propertySignature(opts);

  const description = resolved.description;
  const isDeprecated = resolved.deprecated === true;
  // Prefer examples[0] (OAS 3.1 array) over example (OAS 3.0 scalar).
  const declared: Schema31 = resolved;
  const exampleValue =
    Array.isArray(declared.examples) && declared.examples.length > 0 ? declared.examples[0] : declared.example;
  const hasExample = exampleValue !== undefined;

  // Spec text goes through `jsDocText`, so a `*/` in it cannot end the comment.
  let jsDoc = '';
  if (!description && !hasExample && isDeprecated) {
    jsDoc = `/** @deprecated */\n  `;
  } else if (description && !hasExample && !isDeprecated) {
    jsDoc = `/** ${jsDocText(description)} */\n  `;
  } else if (description || hasExample || isDeprecated) {
    const parts: string[] = [];
    if (description) parts.push(` * ${jsDocText(description)}`);
    if (isDeprecated) parts.push(` * @deprecated`);
    if (hasExample) parts.push(` * @example ${jsDocText(JSON.stringify(exampleValue))}`);
    jsDoc = `/**\n  ${parts.join('\n  ')}\n  */\n  `;
  }

  return `${jsDoc}${name}${optional ? '?' : ''}: ${type}`;
};

/**
 * Throws when two properties of one declaration take one name under `propertyNameStyle: 'camelCase'` (`user_id` and
 * `userId`). A suffix would type a key the server never sends, so the only fix is to keep the wire names.
 */
const assertDistinctPropertyNames = (propNames: string[], ctx: GenerationContext, declaration: string): void => {
  if (ctx.config.propertyNameStyle !== 'camelCase') return;
  const byName = new Map<string, string>();
  for (const propName of propNames) {
    const name = declaredPropertyName(propName, ctx);
    const first = byName.get(name);
    if (first !== undefined) {
      throw new Error(
        `${declaration} has the properties '${first}' and '${propName}', which both become '${name}' under ` +
          `propertyNameStyle 'camelCase'. Set codegen.propertyNameStyle to 'original' to keep the wire names.`,
      );
    }
    byName.set(name, propName);
  }
};

/**
 * Generates properties for an object schema, as an array of property strings. `scope` names the inline enums of its
 * properties, and `schemaKey` is the `components.schemas` key of a named schema, whose discriminator property (as a
 * union's variant) is narrowed to its literal. An inline object has no key, so nothing of it is narrowed.
 */
export const generateProperties = (
  schema: OpenAPIV3.SchemaObject,
  ctx: GenerationContext,
  scope?: InlineScope,
  schemaKey?: string,
): string[] => {
  if (!schema.properties) return [];

  const required = new Set(schema.required ?? []);
  const discriminatorInfo = schemaKey ? ctx.discriminatorLiterals.get(schemaKey) : undefined;
  assertDistinctPropertyNames(Object.keys(schema.properties), ctx, scope ? `'${scope.name}'` : 'An inline object');

  const props: string[] = [];
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    const isDiscriminator = discriminatorInfo && propName === discriminatorInfo.property;

    props.push(
      generateProperty({
        propName,
        propSchema,
        isRequired: required.has(propName),
        ctx,
        scope,
        overrideType: isDiscriminator ? quotedKey(discriminatorInfo.value) : undefined,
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
  scope?: InlineScope,
): string => {
  return generateProperties(schema, ctx, scope).join('; ');
};
