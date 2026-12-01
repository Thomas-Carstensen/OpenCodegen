import type {OpenAPIV3} from 'openapi-types';
import {isRef} from '../../parser/resolver.js';
import {readDiscriminatedUnion} from '../discriminated-unions.js';
import {formatCsharpStringLiteral} from './identifiers.js';

/** One branch of a discriminated oneOf/anyOf: a $ref variant plus its wire discriminator value. */
export interface PolymorphicVariant {
  schemaName: string;
  discriminatorValue: string;
}

/** A schema that is the abstract root of a discriminated union (`oneOf`/`anyOf` + `discriminator`). */
export interface PolymorphicBase {
  discriminatorProperty: string;
  variants: PolymorphicVariant[];
}

/** What a discriminated variant needs to know about the base it derives from. */
export interface VariantInfo {
  base: string;
  discriminatorProperty: string;
}

export interface PolymorphismClassification {
  /** base schema name -> its polymorphic info */
  bases: Map<string, PolymorphicBase>;
  /** variant schema name -> the base it derives from */
  variantOf: Map<string, VariantInfo>;
}

/**
 * Classify every schema with `oneOf`/`anyOf` + `discriminator.propertyName` into
 * abstract bases and their derived variants. Unlike the TS generator, which only
 * rewrites the discriminator property's type to a literal, the C# side must establish
 * real class inheritance for `[JsonDerivedType]`/pattern matching to work — a schema
 * that would end up a variant of two different bases is a genuine single-inheritance
 * conflict and throws, naming both.
 */
export const classifyPolymorphism = (
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject>,
): PolymorphismClassification => {
  const bases = new Map<string, PolymorphicBase>();
  const variantOf = new Map<string, VariantInfo>();

  for (const [name, schema] of Object.entries(schemas)) {
    if (isRef(schema)) continue;

    // The same reader the TypeScript side uses, so both languages agree on every wire value.
    const union = readDiscriminatedUnion(schema);
    if (!union) continue;

    const propertyName = union.property;

    // `valueOf` holds exactly the referenced variants, in order, with the value that selects each.
    const variants: PolymorphicVariant[] = [];
    for (const [schemaName, discriminatorValue] of union.valueOf) {
      variants.push({schemaName, discriminatorValue});

      const existing = variantOf.get(schemaName);
      if (existing && existing.base !== name) {
        throw new Error(
          `Schema '${schemaName}' is a discriminated variant of both '${existing.base}' and '${name}'. ` +
            `C# supports single inheritance only — a schema cannot derive from two abstract bases.`,
        );
      }
      variantOf.set(schemaName, {base: name, discriminatorProperty: propertyName});
    }

    bases.set(name, {discriminatorProperty: propertyName, variants});
  }

  return {bases, variantOf};
};

/**
 * Build the `[JsonPolymorphic]` + `[JsonDerivedType]` attribute lines for an abstract
 * base class declaration — the exact attributes `Microsoft.AspNetCore.OpenApi` consumed
 * on the server, so internal specs round-trip.
 */
export const generatePolymorphicAttributes = (base: PolymorphicBase, typeNameOf: (schemaName: string) => string): string[] => {
  const lines = [
    `[global::System.Text.Json.Serialization.JsonPolymorphic(TypeDiscriminatorPropertyName = ${formatCsharpStringLiteral(base.discriminatorProperty)})]`,
  ];
  for (const variant of base.variants) {
    lines.push(
      `[global::System.Text.Json.Serialization.JsonDerivedType(typeof(${typeNameOf(variant.schemaName)}), ${formatCsharpStringLiteral(variant.discriminatorValue)})]`,
    );
  }
  return lines;
};
