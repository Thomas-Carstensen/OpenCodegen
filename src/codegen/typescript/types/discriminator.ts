import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName} from '../../../parser/resolver.js';

/**
 * Discriminator literal info - maps schema to its discriminator property and literal value.
 */
export interface DiscriminatorLiteral {
  property: string;
  value: string;
}

/**
 * Collect discriminator literals from schemas with oneOf/anyOf + discriminator.
 * Maps each variant schema to its discriminator property and literal value.
 */
export const collectDiscriminatorLiterals = (
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject>,
): Map<string, DiscriminatorLiteral> => {
  const literals = new Map<string, DiscriminatorLiteral>();

  for (const [_name, schema] of Object.entries(schemas)) {
    if (isRef(schema)) continue;

    const schemaObj = schema as OpenAPIV3.SchemaObject;
    const variants = schemaObj.oneOf ?? schemaObj.anyOf;
    const discriminator = schemaObj.discriminator;

    if (!variants || !discriminator?.propertyName) continue;

    const propertyName = discriminator.propertyName;
    const mapping = discriminator.mapping ?? {};

    // Build reverse mapping: schema name -> discriminator value
    const reverseMapping = new Map<string, string>();
    for (const [value, ref] of Object.entries(mapping)) {
      const name = extractRefName(ref);
      if (name) reverseMapping.set(name, value);
    }

    // Process each variant
    for (const variant of variants) {
      if (!isRef(variant)) continue;

      const schemaName = extractRefName(variant.$ref);
      if (!schemaName) continue;
      // Use mapping if available, otherwise use schema name in lowercase
      const literalValue = reverseMapping.get(schemaName) ?? schemaName.toLowerCase();

      literals.set(schemaName, {
        property: propertyName,
        value: literalValue,
      });
    }
  }

  return literals;
};
