import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {isRef, resolveIfRef, resolveRef, extractRefName, schemaRef, isNullable, getNonNullTypes, hasFixedProperties, hasAdditionalProperties, isPureDictionary, isArraySchema, unwrapNullable, normalizeLiteralRefs} from '../../src/parser/resolver.js';

const createDoc = (schemas: Record<string, OpenAPIV3.SchemaObject> = {}): OpenAPIV3.Document => ({
  openapi: '3.0.0',
  info: {title: 'Test', version: '1.0.0'},
  paths: {},
  components: {schemas},
});

describe('extractRefName', () => {
  test('extracts schema name from a components/schemas ref', () => {
    expect(extractRefName('#/components/schemas/Pet')).toBe('Pet');
  });

  test('extracts schema name containing slashes or dots (unusual but valid)', () => {
    expect(extractRefName('#/components/schemas/PagedResultOfUser')).toBe('PagedResultOfUser');
  });

  test('returns null for a non-schemas ref', () => {
    expect(extractRefName('#/components/responses/Error')).toBeNull();
  });

  test('returns null for an external ref', () => {
    expect(extractRefName('./other.yaml#/components/schemas/Pet')).toBeNull();
  });

  test.each([
    ['#/components/schemas/Page%C2%ABList%C2%ABItem%C2%BB%C2%BB', 'Page«List«Item»»'],
    ['#/components/schemas/Page«List«Item»»', 'Page«List«Item»»'],
    ['#/components/schemas/a~1b~0c', 'a/b~c'],
    ['#/components/schemas/a%7E1b', 'a/b'],
    ['#/components/schemas/My%20Type', 'My Type'],
  ])('decodes %p to the schema key %p', (ref, key) => {
    expect(extractRefName(ref)).toBe(key);
  });

  test.each(['Page«List«Item»»', 'a/b~c', 'My Type', '100%', 'Pet'])('schemaRef(%p) round-trips through extractRefName and resolveRef', (key) => {
    const doc = createDoc({[key]: {type: 'string', description: key}});
    expect(extractRefName(schemaRef(key))).toBe(key);
    expect(resolveRef<OpenAPIV3.SchemaObject>(doc, schemaRef(key)).description).toBe(key);
  });

  test('an encoded $ref resolves to the key of the decoded name', () => {
    const doc = createDoc({'Page«Item»': {type: 'string', description: 'found'}});
    expect(resolveRef<OpenAPIV3.SchemaObject>(doc, '#/components/schemas/Page%C2%ABItem%C2%BB').description).toBe('found');
  });

  test('malformed percent-encoding throws naming the $ref', () => {
    expect(() => extractRefName('#/components/schemas/Bad%ZZ')).toThrow('#/components/schemas/Bad%ZZ');
  });
});

describe('isRef', () => {
  test('returns true for reference objects', () => {
    expect(isRef({$ref: '#/components/schemas/Pet'})).toBe(true);
  });

  test('returns false for schema objects', () => {
    expect(isRef({type: 'string'})).toBe(false);
    expect(isRef({type: 'object', properties: {}})).toBe(false);
  });

  test('returns false for null', () => {
    expect(isRef(null)).toBe(false);
  });

  test('returns false for undefined', () => {
    expect(isRef(undefined)).toBe(false);
  });

  test('returns false for primitives', () => {
    expect(isRef('string')).toBe(false);
    expect(isRef(123)).toBe(false);
    expect(isRef(true)).toBe(false);
  });

  test('returns false when $ref is not a string', () => {
    expect(isRef({$ref: 123})).toBe(false);
    expect(isRef({$ref: null})).toBe(false);
  });
});

describe('resolveRef', () => {
  test('resolves schema reference', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {name: {type: 'string'}}},
    });

    const result = resolveRef<OpenAPIV3.SchemaObject>(doc, '#/components/schemas/Pet');

    expect(result.type).toBe('object');
    expect(result.properties?.name).toEqual({type: 'string'});
  });

  test('resolves nested path', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {name: {type: 'string'}}},
    });

    const result = resolveRef<OpenAPIV3.SchemaObject>(doc, '#/components/schemas/Pet/properties/name');

    expect(result).toEqual({type: 'string'});
  });

  test('resolves info reference', () => {
    const doc = createDoc({});

    const result = resolveRef<OpenAPIV3.InfoObject>(doc, '#/info');

    expect(result.title).toBe('Test');
    expect(result.version).toBe('1.0.0');
  });

  test('throws for URL references with helpful message', () => {
    const doc = createDoc({});

    expect(() => resolveRef(doc, 'https://example.com/schema.json#/Pet')).toThrow(
      'URL $ref not supported',
    );
  });

  test('throws for relative file references with helpful message', () => {
    const doc = createDoc({});

    expect(() => resolveRef(doc, './common.yaml#/components/schemas/Pet')).toThrow(
      'External file $ref not supported',
    );
  });

  test('throws for non-existent reference', () => {
    const doc = createDoc({});

    expect(() => resolveRef(doc, '#/components/schemas/NonExistent')).toThrow('$ref not found');
  });

  test('throws for invalid path', () => {
    const doc = createDoc({
      Pet: {type: 'string'},
    });

    expect(() => resolveRef(doc, '#/components/schemas/Pet/invalid/path')).toThrow('Invalid $ref path');
  });
});

describe('resolveIfRef', () => {
  test('resolves reference object', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {name: {type: 'string'}}},
    });

    const ref: OpenAPIV3.ReferenceObject = {$ref: '#/components/schemas/Pet'};
    const result = resolveIfRef<OpenAPIV3.SchemaObject>(doc, ref);

    expect(result.type).toBe('object');
  });

  test('returns value directly if not a reference', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {type: 'string'};

    const result = resolveIfRef(doc, schema);

    expect(result).toBe(schema);
  });

  test('returns same object reference for non-refs', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {type: 'object', properties: {}};

    const result = resolveIfRef(doc, schema);

    expect(result).toBe(schema);
  });
});

describe('isNullable', () => {
  test('returns true for OAS 3.0 nullable: true', () => {
    const schema = {type: 'string', nullable: true} as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(true);
  });

  test('returns false for OAS 3.0 nullable: false', () => {
    const schema = {type: 'string', nullable: false} as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(false);
  });

  test('returns false when nullable is absent', () => {
    const schema = {type: 'string'} as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(false);
  });

  test('returns true for OAS 3.1 type array containing "null"', () => {
    const schema = {type: ['string', 'null']} as unknown as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(true);
  });

  test('returns false for OAS 3.1 type array without "null"', () => {
    const schema = {type: ['string', 'number']} as unknown as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(false);
  });

  test('returns true for multi-type array with null (e.g. ["string", "number", "null"])', () => {
    const schema = {type: ['string', 'number', 'null']} as unknown as OpenAPIV3.SchemaObject;
    expect(isNullable(schema)).toBe(true);
  });
});

describe('getNonNullTypes', () => {
  test('returns scalar type in an array', () => {
    const schema = {type: 'string'} as OpenAPIV3.SchemaObject;
    expect(getNonNullTypes(schema)).toEqual(['string']);
  });

  test('returns empty array when type is absent', () => {
    const schema = {} as OpenAPIV3.SchemaObject;
    expect(getNonNullTypes(schema)).toEqual([]);
  });

  test('filters null from OAS 3.1 type array', () => {
    const schema = {type: ['string', 'null']} as unknown as OpenAPIV3.SchemaObject;
    expect(getNonNullTypes(schema)).toEqual(['string']);
  });

  test('returns multiple non-null types from OAS 3.1 type array', () => {
    const schema = {type: ['string', 'number', 'null']} as unknown as OpenAPIV3.SchemaObject;
    expect(getNonNullTypes(schema)).toEqual(['string', 'number']);
  });

  test('returns full array when null is not present', () => {
    const schema = {type: ['string', 'number']} as unknown as OpenAPIV3.SchemaObject;
    expect(getNonNullTypes(schema)).toEqual(['string', 'number']);
  });
});

describe('object shape predicates', () => {
  const dictionary = {additionalProperties: {type: 'integer'}} as OpenAPIV3.SchemaObject;

  test('an empty `properties: {}` declares no fixed properties, so extra keys make a pure dictionary', () => {
    const schema = {properties: {}, additionalProperties: {type: 'integer'}} as OpenAPIV3.SchemaObject;

    expect(hasFixedProperties(schema)).toBe(false);
    expect(isPureDictionary(schema)).toBe(true);
    expect(isPureDictionary(dictionary)).toBe(true);
  });

  test('fixed properties next to additionalProperties is not a dictionary', () => {
    const schema = {properties: {a: {type: 'string'}}, additionalProperties: true} as OpenAPIV3.SchemaObject;

    expect(hasFixedProperties(schema)).toBe(true);
    expect(isPureDictionary(schema)).toBe(false);
  });

  test('additionalProperties false or absent means no extra keys', () => {
    expect(hasAdditionalProperties({additionalProperties: false})).toBe(false);
    expect(hasAdditionalProperties({})).toBe(false);
    expect(hasAdditionalProperties({additionalProperties: true})).toBe(true);
  });
});

describe('isArraySchema', () => {
  test('reads both the OAS 3.0 and the 3.1 nullable form, and nothing for no schema', () => {
    expect(isArraySchema({type: 'array', items: {type: 'string'}})).toBe(true);
    expect(isArraySchema({type: ['array', 'null'], items: {type: 'string'}} as unknown as OpenAPIV3.SchemaObject)).toBe(true);
    expect(isArraySchema({type: 'string'})).toBe(false);
    expect(isArraySchema(undefined)).toBe(false);
  });
});

describe('unwrapNullable', () => {
  const doc = createDoc({
    Owner: {type: 'object'},
    MaybeOwner: {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Owner'}]},
    Name: {type: 'string', nullable: true},
  });

  test('a $ref to a named nullable-wrapper schema is nullable and unwraps to its branch', () => {
    expect(unwrapNullable({$ref: '#/components/schemas/MaybeOwner'}, doc)).toEqual({
      nullable: true,
      effective: {$ref: '#/components/schemas/Owner'},
    });
  });

  test('an inline wrapper, a nullable $ref target and a plain schema', () => {
    const inline = {anyOf: [{$ref: '#/components/schemas/Owner'}, {type: 'null'}]} as OpenAPIV3.SchemaObject;
    expect(unwrapNullable(inline, doc).effective).toEqual({$ref: '#/components/schemas/Owner'});

    const named = {$ref: '#/components/schemas/Name'};
    expect(unwrapNullable(named, doc)).toEqual({nullable: true, effective: named});

    expect(unwrapNullable({type: 'string'}, doc).nullable).toBe(false);
  });
});

describe('normalizeLiteralRefs', () => {
  const withRef = (ref: string, schemas: Record<string, OpenAPIV3.SchemaObject>): OpenAPIV3.Document => ({
    ...createDoc(schemas),
    paths: {'/a': {get: {responses: {'200': {description: 'ok', content: {'application/json': {schema: {$ref: ref}}}}}}}},
  });
  const refOf = (doc: OpenAPIV3.Document): string => {
    const response = doc.paths['/a']!.get!.responses['200'] as OpenAPIV3.ResponseObject;
    return (response.content!['application/json']!.schema as OpenAPIV3.ReferenceObject).$ref;
  };

  test('a key holding a percent sign written unencoded is rewritten to the standard encoding', () => {
    const doc = withRef('#/components/schemas/Discount%', {'Discount%': {type: 'string'}});

    const normalized = normalizeLiteralRefs(doc);

    expect(refOf(normalized)).toBe('#/components/schemas/Discount%25');
    expect(resolveRef<OpenAPIV3.SchemaObject>(normalized, refOf(normalized))).toEqual({type: 'string'});
    expect(refOf(doc)).toBe('#/components/schemas/Discount%');
  });

  test('a key that looks percent-encoded but is meant literally resolves to that key', () => {
    const doc = withRef('#/components/schemas/Rate%25x', {'Rate%25x': {type: 'number'}});

    const normalized = normalizeLiteralRefs(doc);

    expect(extractRefName(refOf(normalized))).toBe('Rate%25x');
  });

  test('a ref that resolves under the standard decoding is left alone, and the document is returned as is', () => {
    const doc = withRef(schemaRef('Page«Item»'), {'Page«Item»': {type: 'object'}});

    expect(normalizeLiteralRefs(doc)).toBe(doc);
  });

  test('a ref that resolves neither way is left for resolveRef to report', () => {
    const doc = withRef('#/components/schemas/Missing%', {});

    expect(refOf(normalizeLiteralRefs(doc))).toBe('#/components/schemas/Missing%');
  });
});
