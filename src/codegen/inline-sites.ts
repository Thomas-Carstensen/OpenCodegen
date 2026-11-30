import type {OpenAPIV3} from 'openapi-types';
import {
  extractRefName,
  getNonNullTypes,
  getNullableWrapperBranch,
  hasAdditionalProperties,
  hasFixedProperties,
  isRef,
  mergeAllOf,
  withType,
} from '../parser/resolver.js';
import {pickContentType} from './content-types.js';
import {tryParseInstantiation, type GenericsClassification} from './generics.js';
import {findSuccessContent, type RawOperation} from './operations.js';

type SchemaOrRef = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/**
 * A place in the document where a generator synthesises a named type from an inline schema: an inline enum, or an
 * inline object with properties, under a property (or an operation's parameter, body, response or form field), and
 * at an operation's parameter, body, response or form field also a union or an intersection.
 * Found once, before any generator runs, so every synthesised name can be settled in location order.
 */
export interface InlineSite {
  /** The site's location: its scope's path, then the property. Unique per site, and sorted to order the sites. */
  path: string[];
  /** The path of the scope the site is named from: a schema, an operation role, or the inline object enclosing it. */
  scopePath: string[];
  /** The property (or `Body`/`Response`) the name is formed from, after the scope's name. */
  property: string;
  kind: 'enum' | 'object' | 'union';
  /** For an enum, what decides that two enums are the same one: the ordered values and the `x-enum-varnames`. */
  signature?: string;
}

/**
 * The path of a `components.schemas` entry, the scope of its properties. Every scope path starts with
 * `components` or `paths`, so the schemas' sites sort before the operations'.
 */
export const schemaScopePath = (key: string): string[] => ['components', key];

/**
 * The path of an operation's scope: the operation's own (`Body`, `Response`), or a role under it, which keeps a
 * query parameter named `body` apart from the body (`parameters/query`, `multipart`).
 */
export const operationScopePath = (op: Pick<RawOperation, 'method' | 'path'>, ...role: string[]): string[] => [
  'paths',
  op.path,
  op.method,
  ...role,
];

/** One string per path, so a parent's key is a prefix of its children's (`~` and `/` escaped as in a JSON Pointer). */
export const sitePathKey = (path: readonly string[]): string =>
  path.map((segment) => segment.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');

/** Orders paths segment by segment, a parent before its children. Code-unit order, so no locale decides it. */
export const compareSitePaths = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
};

/**
 * Every inline site in the document, keyed by `sitePathKey`. The walk follows the shapes the generators synthesise
 * through (arrays, 3.1 type arrays, nullable wrappers, a `$ref` to a named nullable wrapper, inline objects'
 * properties) and stops where neither names a type (references, unions, dictionary values, generic bindings).
 * It may find a site one language never asks for, which only takes a name, never changes another one's shape.
 */
export const collectInlineSites = (
  doc: OpenAPIV3.Document,
  operations: RawOperation[],
  generics: GenericsClassification,
): Map<string, InlineSite> => {
  const sites = new Map<string, InlineSite>();

  const addSite = (scopePath: string[], property: string, kind: InlineSite['kind'], signature?: string): string[] => {
    const path = [...scopePath, property];
    const key = sitePathKey(path);
    // A site reached twice (a property merged into several schemas, a tuple's items) is one site.
    if (!sites.has(key)) sites.set(key, {path, scopePath, property, kind, signature});
    return path;
  };

  /**
   * `operationRoot` marks an operation's parameter, body, response or form field itself (and the items of an array
   * one is), where TypeScript also names a union or an intersection, since a client file can only import a name.
   */
  const visit = (schema: SchemaOrRef, scopePath: string[], property: string | undefined, operationRoot = false): void => {
    if (isRef(schema)) {
      // A `$ref` to a named nullable wrapper is its one branch, named here; any other reference names its own type.
      // A reference that does not resolve is left for the generator to report in its own words.
      const target = lookUp(doc, schema);
      const branch = target ? getNullableWrapperBranch(target) : null;
      if (branch) visit(branch, scopePath, property, operationRoot);
      return;
    }
    const branch = getNullableWrapperBranch(schema);
    if (branch) {
      visit(branch, scopePath, property, operationRoot);
      return;
    }
    const s = schema;
    if ((s as {$dynamicRef?: unknown}).$dynamicRef !== undefined) return;
    if (tryParseInstantiation(s, generics.genericTemplates, generics.templateAnchors)) return;

    if (Array.isArray((s as {type?: unknown}).type)) {
      for (const type of getNonNullTypes(s)) visit(withType(s, type), scopePath, property, operationRoot);
      return;
    }
    if ((s as {const?: unknown}).const !== undefined) return;

    if (Array.isArray(s.enum)) {
      if (property !== undefined) addSite(scopePath, property, 'enum', enumSignature(s));
      return;
    }

    if (operationRoot && property !== undefined && isComposition(s)) {
      const path = addSite(scopePath, property, s.allOf ? 'object' : 'union');
      // An intersection's inline members that only add properties are declared in its body, named under it.
      for (const member of s.allOf ?? []) {
        if (isRef(member)) continue;
        for (const [name, propertySchema] of Object.entries(member.properties ?? {})) visit(propertySchema, path, name);
      }
      return;
    }

    if (s.type === 'array') {
      const tuple = (s as {prefixItems?: SchemaOrRef[]}).prefixItems ?? [];
      for (const item of tuple) visit(item, scopePath, property);
      const items = (s as {items?: SchemaOrRef | false}).items;
      if (items) visit(items, scopePath, property, operationRoot);
      return;
    }

    if (!isInlineObject(s)) return;
    // Without a property (a top-level alias), the object is not named and its properties are named from the scope.
    const innerScope = property === undefined ? scopePath : addSite(scopePath, property, 'object');
    for (const [name, propertySchema] of Object.entries(s.properties ?? {})) visit(propertySchema, innerScope, name);
    if (!operationRoot) return;
    // A named operation object is declared like a component, so its inline `allOf` members' properties are its own.
    for (const member of s.allOf ?? []) {
      if (isRef(member)) continue;
      for (const [name, propertySchema] of Object.entries(member.properties ?? {})) visit(propertySchema, innerScope, name);
    }
  };

  for (const [key, schema] of Object.entries(doc.components?.schemas ?? {})) {
    if (generics.concreteInstantiations.has(key) || isRef(schema)) continue;
    // Each property under the schema that declares it, so a flattened `allOf` member names its inline types once.
    for (const property of mergeAllOf(doc, key, schema)) visit(property.schema, schemaScopePath(property.owner), property.name);
    visit(schema, schemaScopePath(key), undefined);
  }

  for (const op of operations) {
    for (const param of op.parameters) {
      if (param.schema) visit(param.schema, operationScopePath(op, 'parameters', param.in), param.name, true);
    }
    visitRequestBody(doc, op, visit);
    const response = pickContentType(findSuccessContent(doc, op.responses));
    const responseSchema = response?.family === 'json' ? response.mediaType.schema : undefined;
    if (responseSchema) visit(responseSchema, operationScopePath(op), 'Response', true);
  }

  return sites;
};

/** An inline object with declared properties, with or without `type: object`: what a generator names. */
export const isInlineObject = (schema: OpenAPIV3.SchemaObject): boolean => {
  const isObject =
    schema.type === 'object' || (schema.type === undefined && (schema.properties !== undefined || hasAdditionalProperties(schema)));
  return isObject && hasFixedProperties(schema);
};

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

/** The ordered values and `x-enum-varnames` of an enum, with whether it is numeric, as one comparable string. */
const enumSignature = (schema: OpenAPIV3.SchemaObject): string => {
  const numeric = getNonNullTypes(schema).some((type) => type === 'integer' || type === 'number');
  const varNames: unknown = (schema as {'x-enum-varnames'?: unknown})['x-enum-varnames'];
  return JSON.stringify([numeric, schema.enum, varNames ?? null]);
};

/** A schema, or the `components.schemas` entry a reference names. Undefined for a reference that does not resolve. */
const lookUp = (doc: OpenAPIV3.Document, schema: SchemaOrRef): OpenAPIV3.SchemaObject | undefined => {
  if (!isRef(schema)) return schema;
  const target = doc.components?.schemas?.[extractRefName(schema.$ref) ?? ''];
  return target && !isRef(target) ? target : undefined;
};

/** A JSON body is named `Body`; a multipart body's fields are flattened, each named from the operation. */
const visitRequestBody = (
  doc: OpenAPIV3.Document,
  op: RawOperation,
  visit: (schema: SchemaOrRef, scopePath: string[], property: string | undefined, operationRoot: boolean) => void,
): void => {
  const body = pickContentType(op.requestBody?.content);
  const schema = body?.mediaType.schema;
  if (!schema) return;
  if (body.family === 'json') {
    visit(schema, operationScopePath(op), 'Body', true);
    return;
  }
  if (body.family !== 'multipart') return;
  for (const [name, rawField] of Object.entries(lookUp(doc, schema)?.properties ?? {})) {
    const field = lookUp(doc, rawField);
    // An array field's items are named from the field, as the generators read them from the resolved field.
    const named = field && getNonNullTypes(field).includes('array') && 'items' in field && field.items ? field.items : rawField;
    visit(named, operationScopePath(op, 'multipart'), name, true);
  }
};
