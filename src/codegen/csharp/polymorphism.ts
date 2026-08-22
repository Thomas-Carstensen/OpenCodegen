import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName} from '../../parser/resolver.js';
import {formatCsharpStringLiteral, sanitizeIdentifier} from './identifiers.js';

/** One branch of a discriminated oneOf/anyOf: a $ref variant plus its wire discriminator value. */
export interface PolymorphicVariant {
  schemaName: string;
  discriminatorValue: string;
}

/** A schema that is the abstract root of a discriminated union (`oneOf`/`anyOf` + `discriminator`). */
export interface PolymorphicBase {
  baseName: string;
  discriminatorProperty: string;
  variants: PolymorphicVariant[];
}

/** What a discriminated variant needs to know about the base it derives from. */
export interface VariantInfo {
  base: string;
  discriminatorProperty: string;
  discriminatorValue: string;
}

export interface PolymorphismClassification {
  /** base schema name -> its polymorphic info */
  bases: Map<string, PolymorphicBase>;
  /** variant schema name -> the base it derives from */
  variantOf: Map<string, VariantInfo>;
}

/**
 * Classify every schema with `oneOf`/`anyOf` + `discriminator.propertyName` (both
 * keywords get identical handling, mirroring the TS generator's
 * `collectDiscriminatorLiterals`) into abstract bases and their derived variants.
 *
 * Unlike the TS generator — which only rewrites the discriminator property's type to a
 * literal and needs no real inheritance — the C# side must establish actual class
 * inheritance so `[JsonDerivedType]`/pattern matching (`pet is Cat`) work. A schema
 * that would end up a discriminated variant of two different bases is a genuine C#
 * single-inheritance conflict and throws immediately, naming both bases, rather than
 * silently picking one.
 */
export const classifyPolymorphism = (
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject>,
): PolymorphismClassification => {
  const bases = new Map<string, PolymorphicBase>();
  const variantOf = new Map<string, VariantInfo>();

  for (const [name, schema] of Object.entries(schemas)) {
    if (isRef(schema)) continue;

    const variantsArr = schema.oneOf ?? schema.anyOf;
    const discriminator = schema.discriminator;
    if (!variantsArr || !discriminator?.propertyName) continue;

    const propertyName = discriminator.propertyName;
    const mapping = discriminator.mapping ?? {};
    const reverseMapping = new Map<string, string>();
    for (const [value, ref] of Object.entries(mapping)) {
      const refName = extractRefName(ref);
      if (refName) reverseMapping.set(refName, value);
    }

    const variants: PolymorphicVariant[] = [];
    for (const variant of variantsArr) {
      if (!isRef(variant)) continue;
      const schemaName = extractRefName(variant.$ref);
      if (!schemaName) continue;

      const discriminatorValue = reverseMapping.get(schemaName) ?? schemaName.toLowerCase();
      variants.push({schemaName, discriminatorValue});

      const existing = variantOf.get(schemaName);
      if (existing && existing.base !== name) {
        throw new Error(
          `Schema '${schemaName}' is a discriminated variant of both '${existing.base}' and '${name}'. ` +
            `C# supports single inheritance only — a schema cannot derive from two abstract bases.`,
        );
      }
      variantOf.set(schemaName, {base: name, discriminatorProperty: propertyName, discriminatorValue});
    }

    bases.set(name, {baseName: name, discriminatorProperty: propertyName, variants});
  }

  return {bases, variantOf};
};

/**
 * Build the `[JsonPolymorphic]` + `[JsonDerivedType]` attribute lines for an abstract
 * base class declaration — the exact attributes `Microsoft.AspNetCore.OpenApi` consumed
 * on the server, so internal specs round-trip.
 */
export const generatePolymorphicAttributes = (base: PolymorphicBase): string[] => {
  const lines = [`[JsonPolymorphic(TypeDiscriminatorPropertyName = ${formatCsharpStringLiteral(base.discriminatorProperty)})]`];
  for (const variant of base.variants) {
    lines.push(
      `[JsonDerivedType(typeof(${sanitizeIdentifier(variant.schemaName)}), ${formatCsharpStringLiteral(variant.discriminatorValue)})]`,
    );
  }
  return lines;
};
