import type {OpenAPIV3} from 'openapi-types';
import {isPlainObject, isRef, extractRefName, schemaRef} from '../parser/resolver.js';

/** A schema object as this pass sees it: possibly a discriminated union, possibly anything else. */
interface UnionCandidate {
  oneOf?: unknown[];
  anyOf?: unknown[];
  discriminator?: {propertyName?: string; mapping?: Record<string, string>};
}

const isRefObject = (value: unknown): boolean => isPlainObject(value) && typeof value.$ref === 'string';

/**
 * OAS lets a mapping value be a full reference or a bare schema name. Returns the schema name,
 * or null for anything that does not point into `components.schemas`.
 */
const mappingTargetName = (value: string): string | null => {
  const name = extractRefName(value);
  if (name) return name;
  return !value.includes('/') && !value.includes('#') ? value : null;
};

/** A `oneOf`/`anyOf` with a discriminator, read as the wire values that select each variant. */
export interface DiscriminatedUnion {
  property: string;
  /** Wire value to variant schema name, in mapping order, then the implicitly mapped variants. */
  branches: Map<string, string>;
  /** Names of the variants listed in `oneOf`/`anyOf` as references. */
  referencedVariants: Set<string>;
  /**
   * Variant schema name to the wire value that selects it, in `oneOf`/`anyOf` order. A variant several mapping keys
   * alias keeps the last one, since a literal type or a derived-type attribute holds one value.
   */
  valueOf: Map<string, string>;
}

/**
 * Reads a discriminated union, or returns null when the schema is not one. An explicit mapping
 * wins; a referenced variant it does not cover is selected by its exact schema name, which is
 * OpenAPI's implicit mapping rule.
 */
export const readDiscriminatedUnion = (schema: OpenAPIV3.SchemaObject): DiscriminatedUnion | null => {
  const variants = schema.oneOf ?? schema.anyOf;
  const property = schema.discriminator?.propertyName;
  if (!variants || !property) return null;

  const branches = new Map<string, string>();
  for (const [value, target] of Object.entries(schema.discriminator?.mapping ?? {})) {
    const name = mappingTargetName(target);
    if (name) branches.set(value, name);
  }

  const mapped = new Set(branches.values());
  const referencedVariants = new Set<string>();
  for (const variant of variants) {
    if (!isRef(variant)) continue;
    const name = extractRefName(variant.$ref);
    if (!name) continue;
    referencedVariants.add(name);
    if (!mapped.has(name)) branches.set(name, name);
  }

  const lastValue = new Map<string, string>();
  for (const [value, name] of branches) lastValue.set(name, value);
  const valueOf = new Map<string, string>();
  for (const name of referencedVariants) {
    const value = lastValue.get(name);
    if (value !== undefined) valueOf.set(name, value);
  }

  return {property, branches, referencedVariants, valueOf};
};

/** The schema name of a mapping value, or throws for anything that does not point into `components.schemas`. */
const toTargetName = (value: string, location: string): string => {
  const name = mappingTargetName(value);
  if (name !== null) return name;
  throw new Error(
    `Schema '${location}': discriminator mapping value "${value}" does not point into components.schemas. ` +
      `Only internal references and bare schema names are supported.`,
  );
};

/** Whether a discriminated union lists a member inline while its mapping names the variants, which is what gets rewritten. */
const hasInlinedMembers = (union: UnionCandidate, key: 'oneOf' | 'anyOf'): boolean => {
  const members = union[key];
  const mapping = union.discriminator?.mapping;
  return Array.isArray(members) && mapping !== undefined && Object.keys(mapping).length > 0 && !members.every(isRefObject);
};

/**
 * Rewrites one union in place when its members are inline copies of the schemas its
 * discriminator mapping references.
 */
const normalizeUnion = (
  union: UnionCandidate,
  key: 'oneOf' | 'anyOf',
  schemas: Record<string, unknown>,
  location: string,
): void => {
  if (!hasInlinedMembers(union, key)) return;
  const members = union[key]!;
  const mapping = union.discriminator!.mapping!;

  // Several mapping keys may alias one schema; the variant set is the distinct targets.
  const targets = [...new Set(Object.values(mapping).map((value) => toTargetName(value, location)))];

  for (const name of targets) {
    if (!(name in schemas)) {
      throw new Error(`Schema '${location}': discriminator mapping references '${name}', which is not in components.schemas.`);
    }
  }

  if (targets.length !== members.length) {
    throw new Error(
      `Schema '${location}': its ${key} has ${members.length} members, some inline, but its discriminator mapping ` +
        `references ${targets.length} schemas. OpenCodegen resolves inline union members through the mapping, ` +
        `so the two must describe the same variants.`,
    );
  }

  union[key] = targets.map((name) => ({$ref: schemaRef(name)}));
};

/** Read-only: whether anything below `node` is a union `normalizeUnion` would rewrite. */
const containsInlinedUnion = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(containsInlinedUnion);
  if (!isPlainObject(node)) return false;

  const candidate = node as UnionCandidate;
  if (candidate.discriminator && (hasInlinedMembers(candidate, 'oneOf') || hasInlinedMembers(candidate, 'anyOf'))) return true;
  return Object.values(node).some(containsInlinedUnion);
};

const walk = (node: unknown, schemas: Record<string, unknown>, location: string): void => {
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, schemas, `${location}[${index}]`));
    return;
  }
  if (!isPlainObject(node)) return;

  const candidate = node as UnionCandidate;
  if (candidate.discriminator) {
    if (Array.isArray(candidate.oneOf)) normalizeUnion(candidate, 'oneOf', schemas, location);
    if (Array.isArray(candidate.anyOf)) normalizeUnion(candidate, 'anyOf', schemas, location);
  }

  for (const [key, value] of Object.entries(node)) {
    walk(value, schemas, `${location}.${key}`);
  }
};

/**
 * `Microsoft.AspNetCore.OpenApi` writes a discriminated union's `oneOf`/`anyOf` members as
 * inline copies of the variant schemas while its discriminator mapping still references them
 * by name. Both generators identify a variant only through a reference, so this returns a copy
 * of the document in which such members are replaced by the mapping's references.
 *
 * A union whose members are all references, or which has no mapping, is left as it is, and a document with none
 * to rewrite is returned untouched, not copied.
 */
export const normalizeInlinedUnionVariants = (doc: OpenAPIV3.Document): OpenAPIV3.Document => {
  // Most documents have no such union, so they are returned as given instead of being cloned.
  if (!containsInlinedUnion(doc.components) && !containsInlinedUnion(doc.paths)) return doc;

  const copy = structuredClone(doc);
  const schemas: Record<string, unknown> = copy.components?.schemas ?? {};
  // Every components section (responses, requestBodies, parameters, headers, ...) can hold an inline union.
  for (const [section, entries] of Object.entries(copy.components ?? {})) {
    if (!isPlainObject(entries)) continue;
    for (const [name, entry] of Object.entries(entries)) {
      walk(entry, schemas, section === 'schemas' ? name : `components.${section}.${name}`);
    }
  }
  walk(copy.paths, schemas, 'paths');
  return copy;
};
