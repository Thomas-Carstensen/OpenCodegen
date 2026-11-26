import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName} from '../../../parser/resolver.js';
import {mappingTargetName} from '../../discriminated-unions.js';

/** Maps a schema to its discriminator property and literal value. */
export interface DiscriminatorLiteral {
  property: string;
  value: string;
}

/** A `oneOf`/`anyOf` with a discriminator, read as the wire values that select each variant. */
export interface DiscriminatedUnion {
  property: string;
  /** Wire value to variant schema name, in mapping order, then the implicitly mapped variants. */
  branches: Map<string, string>;
  /** Names of the variants listed in `oneOf`/`anyOf` as references. */
  referencedVariants: Set<string>;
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

  return {property, branches, referencedVariants};
};

/** Collects discriminator literals from schemas with oneOf/anyOf + discriminator, keyed by variant schema name. */
export const collectDiscriminatorLiterals = (
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject>,
): Map<string, DiscriminatorLiteral> => {
  const literals = new Map<string, DiscriminatorLiteral>();

  for (const schema of Object.values(schemas)) {
    if (isRef(schema)) continue;

    const union = readDiscriminatedUnion(schema);
    if (!union) continue;

    // A variant several mapping keys alias keeps the last one, as a literal type holds one value.
    for (const [value, name] of union.branches) {
      if (union.referencedVariants.has(name)) {
        literals.set(name, {property: union.property, value});
      }
    }
  }

  return literals;
};
