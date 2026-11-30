import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {normalizeInlinedUnionVariants} from '../../src/codegen/discriminated-unions.js';
import {generateCode} from '../../src/codegen/index.js';

const cat: OpenAPIV3.SchemaObject = {type: 'object', required: ['kind'], properties: {kind: {type: 'string'}, meows: {type: 'boolean'}}};
const dog: OpenAPIV3.SchemaObject = {type: 'object', required: ['kind'], properties: {kind: {type: 'string'}, barks: {type: 'boolean'}}};

/** The shape Microsoft.AspNetCore.OpenApi emits: inline copies as members, references in the mapping. */
const microsoftUnion = (mapping: Record<string, string>): OpenAPIV3.SchemaObject => ({
  oneOf: [structuredClone(cat), structuredClone(dog)],
  discriminator: {propertyName: 'kind', mapping},
});

const docWith = (pet: OpenAPIV3.SchemaObject): OpenAPIV3.Document => ({
  openapi: '3.1.0',
  info: {title: 'Test', version: '1'},
  paths: {
    '/pets/{id}': {
      get: {
        tags: ['Pets'],
        operationId: 'getPet',
        parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string'}}],
        responses: {'200': {description: 'OK', content: {'application/json': {schema: {$ref: '#/components/schemas/Pet'}}}}},
      },
    },
  },
  components: {schemas: {Pet: pet, Cat: cat, Dog: dog}},
});

const pet = (doc: OpenAPIV3.Document): OpenAPIV3.SchemaObject => doc.components!.schemas!.Pet as OpenAPIV3.SchemaObject;

describe('normalizeInlinedUnionVariants', () => {
  test('replaces inline members with the mapping references', () => {
    const result = normalizeInlinedUnionVariants(docWith(microsoftUnion({Cat: '#/components/schemas/Cat', Dog: '#/components/schemas/Dog'})));

    expect(pet(result).oneOf).toEqual([{$ref: '#/components/schemas/Cat'}, {$ref: '#/components/schemas/Dog'}]);
  });

  test('accepts bare schema names as mapping values', () => {
    const result = normalizeInlinedUnionVariants(docWith(microsoftUnion({cat: 'Cat', dog: 'Dog'})));

    expect(pet(result).oneOf).toEqual([{$ref: '#/components/schemas/Cat'}, {$ref: '#/components/schemas/Dog'}]);
  });

  test('does not modify the document it was given', () => {
    const doc = docWith(microsoftUnion({Cat: '#/components/schemas/Cat', Dog: '#/components/schemas/Dog'}));
    normalizeInlinedUnionVariants(doc);

    expect(pet(doc).oneOf![0]).not.toHaveProperty('$ref');
  });

  test('leaves a union whose members are already references', () => {
    const union: OpenAPIV3.SchemaObject = {
      anyOf: [{$ref: '#/components/schemas/Cat'}, {$ref: '#/components/schemas/Dog'}],
      discriminator: {propertyName: 'kind', mapping: {x: '#/components/schemas/Dog'}},
    };

    expect(pet(normalizeInlinedUnionVariants(docWith(union))).anyOf).toEqual(union.anyOf!);
  });

  test('rewrites a union that sits in a components section other than schemas', () => {
    const base = docWith(microsoftUnion({cat: 'Cat', dog: 'Dog'}));
    const doc: OpenAPIV3.Document = {
      ...base,
      components: {
        ...base.components,
        responses: {PetResponse: {description: 'OK', content: {'application/json': {schema: microsoftUnion({cat: 'Cat', dog: 'Dog'})}}}},
      },
    };

    const result = normalizeInlinedUnionVariants(doc);
    const response = result.components!.responses!.PetResponse as OpenAPIV3.ResponseObject;

    expect((response.content!['application/json']!.schema as OpenAPIV3.SchemaObject).oneOf).toEqual([
      {$ref: '#/components/schemas/Cat'},
      {$ref: '#/components/schemas/Dog'},
    ]);
  });

  test('throws when the mapping and the members describe different variant counts', () => {
    const doc = docWith(microsoftUnion({Cat: '#/components/schemas/Cat'}));

    expect(() => normalizeInlinedUnionVariants(doc)).toThrow(/'Pet': its oneOf has 2 members.*references 1 schemas/);
  });

  test('throws when a mapping target does not exist', () => {
    const doc = docWith(microsoftUnion({Cat: '#/components/schemas/Cat', Fish: '#/components/schemas/Fish'}));

    expect(() => normalizeInlinedUnionVariants(doc)).toThrow(/references 'Fish', which is not in components.schemas/);
  });

  test('throws for a mapping value outside components.schemas', () => {
    const doc = docWith(microsoftUnion({Cat: 'other.yaml#/Cat', Dog: '#/components/schemas/Dog'}));

    expect(() => normalizeInlinedUnionVariants(doc)).toThrow(/does not point into components.schemas/);
  });
});

describe('inline union members through both generators', () => {
  const doc = docWith(microsoftUnion({cat: '#/components/schemas/Cat', dog: '#/components/schemas/Dog'}));

  test('TypeScript types the union over the mapped variants and narrows their discriminators', () => {
    const types = generateCode(doc, {
      source: 'x',
      target: 'x',
      codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'},
    }).get('types.ts')!;

    expect(types).toMatch(/export type Pet = Cat \| Dog;/);
    expect(types).toContain('kind: "cat"');
    expect(types).toContain('kind: "dog"');
  });

  test('C# emits a polymorphic base with one derived type per mapped variant', () => {
    const types = generateCode(doc, {source: 'x', target: 'x', language: 'csharp', codegen: {namespace: 'Test'}}).get('Types.cs')!;

    expect(types).toContain('[global::System.Text.Json.Serialization.JsonDerivedType(typeof(Cat), "cat")]');
    expect(types).toContain('[global::System.Text.Json.Serialization.JsonDerivedType(typeof(Dog), "dog")]');
  });
});
