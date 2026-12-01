import type {OpenAPIV3} from 'openapi-types';
import {
  escapePointerSegment,
  extractRefName,
  getNonNullTypes,
  getNullableWrapperBranch,
  hasFixedProperties,
  isNumericSchema,
  isObjectShaped,
  isRef,
  withType,
  type MergedPropertiesOf,
  type Schema31,
} from '../parser/resolver.js';
import {pickContentType} from './content-types.js';
import {declaredEnumNames} from './schema-extensions.js';
import {tryParseInstantiation, type GenericsClassification} from './generics.js';
import {findSuccessResponse, operationKey, type HttpMethod, type RawOperation} from './operations.js';

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/**
 * The part of an operation an inline type is named under: the operation itself (its `Body` and `Response`), its
 * parameters of one location (which keeps a query parameter named `body` apart from the body), or its form fields.
 */
export type OperationRole = {kind: 'operation'} | {kind: 'parameters'; in: string} | {kind: 'multipart'};

/**
 * What an inline type is named under: a `components.schemas` entry, a role of an operation, or the inline object at
 * `parent`'s `property`, whose own inline types are named under it.
 */
export type SiteScope =
  | {kind: 'schema'; key: string}
  | {kind: 'operation'; method: HttpMethod; path: string; role: OperationRole}
  | {kind: 'inline'; parent: SiteScope; property: string};

/**
 * A place in the document where a generator synthesises a named type from an inline schema: an inline enum, or an
 * inline object with properties, under a property (or an operation's parameter, body, response or form field), and
 * where the language names them (TypeScript), at an operation's parameter, body, response or form field also a union
 * or an intersection. Found once, before any generator runs, so every synthesised name can be settled in location
 * order.
 */
export type InlineSite = {
  /** What the site is named under. */
  scope: SiteScope;
  /** The property (or `Body`/`Response`) the name is formed from, after the scope's name. */
  property: string;
} & (
  | {
      kind: 'enum';
      /** What decides that two enums are the same one: the ordered values and the member names (`x-enum-varnames`, `x-enumNames`). */
      signature: string;
      numeric: boolean;
    }
  | {kind: 'object' | 'union'}
);

/** The location of a scope as path segments: `components/<key>`, then `paths/<path>/<method>` and the role's. */
const scopeSegments = (scope: SiteScope): string[] => {
  switch (scope.kind) {
    case 'schema':
      return ['components', scope.key];
    case 'inline':
      return [...scopeSegments(scope.parent), scope.property];
    case 'operation': {
      const role =
        scope.role.kind === 'parameters'
          ? ['parameters', scope.role.in]
          : scope.role.kind === 'multipart'
            ? ['multipart']
            : [];
      return ['paths', scope.path, scope.method, ...role];
    }
  }
};

/**
 * The key of the site at `scope.property`, for the maps sites and names are kept in: one string per location, a
 * parent's a prefix of its children's, each segment escaped as in a JSON Pointer.
 */
export const siteKey = (scope: SiteScope, property: string): string =>
  [...scopeSegments(scope), property].map(escapePointerSegment).join('/');

/**
 * Orders sites segment by segment, a parent before its children, every schema's before any operation's
 * (`components` sorts before `paths`). Code-unit order, so no locale decides it.
 */
export const compareSites = (a: InlineSite, b: InlineSite): number => {
  const [x, y] = [
    [...scopeSegments(a.scope), a.property],
    [...scopeSegments(b.scope), b.property],
  ];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  }
  return x.length - y.length;
};

/** How the site at `scope.property` reads in a message: `Pet.status`, `GET /reports query parameter 'measureType'`. */
export const describeSite = (scope: SiteScope, property: string): string => {
  switch (scope.kind) {
    case 'schema':
      return `${scope.key}.${property}`;
    case 'inline':
      return `${describeSite(scope.parent, scope.property)}.${property}`;
    case 'operation': {
      const operation = operationKey(scope);
      switch (scope.role.kind) {
        case 'parameters':
          return `${operation} ${scope.role.in} parameter '${property}'`;
        case 'multipart':
          return `${operation} form field '${property}'`;
        case 'operation':
          return `${operation} ${property === 'Body' ? 'request body' : 'response'}`;
      }
    }
  }
};

/**
 * What an inline (non-`$ref`) schema is, as far as naming its inline types goes, in the order every reader checks it:
 * an ASP.NET nullable wrapper (its one branch), a generic (`$dynamicRef` or an inline instantiation), an OAS 3.1 type
 * array (its non-null types), an enum, a union or intersection (only when the caller names those), an array, an
 * inline object with properties, or something that holds no inline type (`const`, a primitive, a dictionary).
 */
export type InlineSchemaShape =
  | {kind: 'wrapper'; branch: SchemaOrRef}
  | {kind: 'generic'}
  | {kind: 'typeArray'; types: string[]}
  | {kind: 'enum'}
  | {kind: 'composition'}
  | {kind: 'array'; tuple?: SchemaOrRef[]; items?: SchemaOrRef}
  | {kind: 'object'}
  | {kind: 'other'};

/**
 * The one classification of an inline schema's shape that the inline-site walk and TypeScript's operation types both
 * switch on, so the sites found and the names asked for cannot drift. `compositions` says whether the caller names a
 * union or intersection here; when it does not, such a schema is classified by what else it is.
 */
export const classifyInlineSchema = (
  schema: OpenAPIV3.SchemaObject,
  generics: Pick<GenericsClassification, 'genericTemplates' | 'templateAnchors'>,
  compositions: boolean,
): InlineSchemaShape => {
  const branch = getNullableWrapperBranch(schema);
  if (branch) return {kind: 'wrapper', branch};
  const s: Schema31 = schema;
  if (
    s.$dynamicRef !== undefined ||
    tryParseInstantiation(schema, generics.genericTemplates, generics.templateAnchors)
  ) {
    return {kind: 'generic'};
  }
  if (Array.isArray(s.type)) return {kind: 'typeArray', types: getNonNullTypes(schema)};
  if (s.const !== undefined) return {kind: 'other'};
  if (Array.isArray(schema.enum)) return {kind: 'enum'};
  if (compositions && isComposition(schema)) return {kind: 'composition'};
  if (schema.type === 'array') return {kind: 'array', tuple: s.prefixItems, items: s.items || undefined};
  if (isInlineObject(schema)) return {kind: 'object'};
  return {kind: 'other'};
};

/**
 * Every inline site in the document, keyed by `siteKey`. The walk follows the shapes the generators synthesise
 * through (arrays, 3.1 type arrays, nullable wrappers, a `$ref` to a named nullable wrapper, inline objects'
 * properties) and stops where neither names a type (references, dictionary values, generic bindings), and at a
 * union unless `nameCompositionsAtOperations` (TypeScript) names one at an operation.
 * It may find a site one language never asks for, which only takes a name, never changes another one's shape.
 */
export const collectInlineSites = (
  doc: OpenAPIV3.Document,
  operations: RawOperation[],
  generics: GenericsClassification,
  mergedProperties: MergedPropertiesOf,
  nameCompositionsAtOperations: boolean,
): Map<string, InlineSite> => {
  const sites = new Map<string, InlineSite>();

  /** Records the site, once: a site reached twice (a property merged into several schemas, a tuple's items) is one site. */
  const addSite = (site: InlineSite): SiteScope => {
    const key = siteKey(site.scope, site.property);
    if (!sites.has(key)) sites.set(key, site);
    return {kind: 'inline', parent: site.scope, property: site.property};
  };

  const visitProperties = (properties: Record<string, SchemaOrRef> | undefined, scope: SiteScope): void => {
    for (const [name, propertySchema] of Object.entries(properties ?? {})) visit(propertySchema, scope, name);
  };

  /** The properties of an `allOf`'s inline members, which a named type declares in its own body. */
  const visitMemberProperties = (allOf: SchemaOrRef[] | undefined, scope: SiteScope): void => {
    for (const member of allOf ?? []) {
      if (!isRef(member)) visitProperties(member.properties, scope);
    }
  };

  /**
   * `operationRoot` marks an operation's parameter, body, response or form field itself (and the items of an array
   * one is), where TypeScript also names a union or an intersection, since a client file can only import a name.
   */
  function visit(schema: SchemaOrRef, scope: SiteScope, property: string | undefined, operationRoot = false): void {
    if (isRef(schema)) {
      // A `$ref` to a named nullable wrapper is its one branch, named here; any other reference names its own type.
      // A reference that does not resolve is left for the generator to report in its own words.
      const target = lookUp(doc, schema);
      const branch = target ? getNullableWrapperBranch(target) : null;
      if (branch) visit(branch, scope, property, operationRoot);
      return;
    }

    const namesComposition = nameCompositionsAtOperations && operationRoot && property !== undefined;
    const shape = classifyInlineSchema(schema, generics, namesComposition);
    switch (shape.kind) {
      case 'wrapper':
        visit(shape.branch, scope, property, operationRoot);
        return;
      case 'typeArray':
        for (const type of shape.types) visit(withType(schema, type), scope, property, operationRoot);
        return;
      case 'enum':
        if (property !== undefined) addSite({scope, property, kind: 'enum', ...enumIdentity(schema)});
        return;
      case 'composition':
        // An intersection's inline members that only add properties are declared in its body, named under it.
        visitMemberProperties(
          schema.allOf,
          addSite({scope, property: property!, kind: schema.allOf ? 'object' : 'union'}),
        );
        return;
      case 'array':
        for (const item of shape.tuple ?? []) visit(item, scope, property);
        if (shape.items) visit(shape.items, scope, property, operationRoot);
        return;
      case 'object': {
        // Without a property (a top-level alias), the object is not named and its properties are named from the scope.
        const inner = property === undefined ? scope : addSite({scope, property, kind: 'object'});
        visitProperties(schema.properties, inner);
        // A named operation object is declared like a component, so its inline `allOf` members' properties are its own.
        if (operationRoot) visitMemberProperties(schema.allOf, inner);
        return;
      }
      case 'generic':
      case 'other':
        return;
    }
  }

  for (const [key, schema] of Object.entries(doc.components?.schemas ?? {})) {
    if (generics.concreteInstantiations.has(key) || isRef(schema)) continue;
    // Each property under the schema that declares it, so a flattened `allOf` member names its inline types once.
    for (const property of mergedProperties(key))
      visit(property.schema, {kind: 'schema', key: property.owner}, property.name);
    visit(schema, {kind: 'schema', key}, undefined);
  }

  for (const op of operations) {
    const at = (role: OperationRole): SiteScope => ({kind: 'operation', method: op.method, path: op.path, role});
    for (const param of op.parameters) {
      if (param.schema) visit(param.schema, at({kind: 'parameters', in: param.in}), param.name, true);
    }
    visitRequestBody(doc, op, at, visit);
    const response = pickContentType(findSuccessResponse(doc, op.responses)?.content);
    const responseSchema = response?.family === 'json' ? response.mediaType.schema : undefined;
    if (responseSchema) visit(responseSchema, at({kind: 'operation'}), 'Response', true);
  }

  return sites;
};

/** An inline object with declared properties, with or without `type: object`: what a generator names. */
export const isInlineObject = (schema: OpenAPIV3.SchemaObject): boolean =>
  isObjectShaped(schema) && hasFixedProperties(schema);

/**
 * A union (`oneOf`/`anyOf`) or an intersection (`allOf`) with no properties of its own, which TypeScript names at an
 * operation. An `allOf` holding one reference and nothing else is that reference, not an intersection.
 */
export const isComposition = (schema: OpenAPIV3.SchemaObject): boolean => {
  if (hasFixedProperties(schema)) return false;
  if (schema.oneOf || schema.anyOf) return true;
  const members = schema.allOf;
  return members !== undefined && !(members.length === 1 && isRef(members[0]));
};

/** Whether an enum is numeric, and its ordered values and member names with that, as one comparable string. */
const enumIdentity = (schema: OpenAPIV3.SchemaObject): {signature: string; numeric: boolean} => {
  const numeric = isNumericSchema(schema);
  return {signature: JSON.stringify([numeric, schema.enum, declaredEnumNames(schema) ?? null]), numeric};
};

/**
 * A schema, or the `components.schemas` entry a reference names. Undefined for a reference that does not resolve.
 * Not `resolveIfRef`, which throws for such a reference: this walk runs before any generator, and a broken `$ref` is
 * the generator's to report, naming where it is used.
 */
const lookUp = (doc: OpenAPIV3.Document, schema: SchemaOrRef): OpenAPIV3.SchemaObject | undefined => {
  if (!isRef(schema)) return schema;
  const target = doc.components?.schemas?.[extractRefName(schema.$ref) ?? ''];
  return target && !isRef(target) ? target : undefined;
};

/** A JSON body is named `Body`; a multipart body's fields are flattened, each named from the operation. */
const visitRequestBody = (
  doc: OpenAPIV3.Document,
  op: RawOperation,
  at: (role: OperationRole) => SiteScope,
  visit: (schema: SchemaOrRef, scope: SiteScope, property: string | undefined, operationRoot: boolean) => void,
): void => {
  const body = pickContentType(op.requestBody?.content);
  const schema = body?.mediaType.schema;
  if (!schema) return;
  if (body.family === 'json') {
    visit(schema, at({kind: 'operation'}), 'Body', true);
    return;
  }
  if (body.family !== 'multipart') return;
  for (const [name, rawField] of Object.entries(lookUp(doc, schema)?.properties ?? {})) {
    const field = lookUp(doc, rawField);
    // An array field's items are named from the field, as the generators read them from the resolved field.
    const named =
      field && getNonNullTypes(field).includes('array') && 'items' in field && field.items ? field.items : rawField;
    visit(named, at({kind: 'multipart'}), name, true);
  }
};
