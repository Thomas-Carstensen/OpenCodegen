import type {OpenAPIV3} from 'openapi-types';
import {isRef} from '../../../parser/resolver.js';
import {readDiscriminatedUnion} from '../../discriminated-unions.js';

/** Maps a schema to its discriminator property and literal value. */
export interface DiscriminatorLiteral {
  property: string;
  value: string;
}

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
