import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {resolveDictionaryKeys} from '../../src/codegen/dictionary-keys.js';

const BILLING_TYPE = {
  type: 'integer',
  enum: [0, 1],
  'x-enum-varnames': ['Billing', 'Bi'],
};

const createDoc = (schemas: Record<string, unknown>, paths: Record<string, unknown> = {}): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths,
    components: {schemas: {MeterBillingType: BILLING_TYPE, ...schemas}},
  }) as unknown as OpenAPIV3.Document;

const keyedBy = (ref: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  'x-dictionary-key': ref,
  additionalProperties: {type: 'integer'},
  ...extra,
});

const BILLING_REF = '#/components/schemas/MeterBillingType';

/** A document whose only dictionary is the property `Summary.counts`. */
const propertyDoc = (dictionary: unknown, schemas: Record<string, unknown> = {}): OpenAPIV3.Document =>
  createDoc({...schemas, Summary: {type: 'object', properties: {counts: dictionary}}});

const keyEnumsOf = (doc: OpenAPIV3.Document) => resolveDictionaryKeys(doc).keyEnums;

/** A dictionary keyed by NSwag's `x-dictionaryKey` object. */
const nswagKeyedBy = (ref: string) => ({type: 'object', 'x-dictionaryKey': {$ref: ref}, additionalProperties: {type: 'integer'}});

describe('resolveDictionaryKeys', () => {
  describe('valid extension', () => {
    test('resolves the key enum by name with its member names', () => {
      const keys = keyEnumsOf(propertyDoc(keyedBy(BILLING_REF)));

      expect([...keys.values()]).toEqual([{name: 'MeterBillingType', memberNames: ['Billing', 'Bi']}]);
    });

    test('a null enum member is not a key', () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Level'), {
        Level: {type: ['integer', 'null'], enum: [0, null, 1], 'x-enum-varnames': ['Low', 'None', 'High']},
      });

      expect(keyEnumsOf(doc).get('Level')?.memberNames).toEqual(['Low', 'High']);
    });

    test('additionalProperties: true counts as a dictionary', () => {
      const doc = propertyDoc(keyedBy(BILLING_REF, {additionalProperties: true}));

      expect(keyEnumsOf(doc).has('MeterBillingType')).toBe(true);
    });

    test('the 3.1 nullable form type: [object, null] keeps the extension', () => {
      const doc = propertyDoc(keyedBy(BILLING_REF, {type: ['object', 'null']}));

      expect(keyEnumsOf(doc).has('MeterBillingType')).toBe(true);
    });

    test('finds dictionaries in every position: named schema, array items, dictionary values, parameters, bodies and responses', () => {
      const dictionary = (enumName: string) => keyedBy(`#/components/schemas/${enumName}`);
      const intEnum = {type: 'integer', enum: [0], 'x-enum-varnames': ['Only']};
      const doc = createDoc(
        {
          Named: dictionary('A'),
          Lists: {type: 'object', properties: {list: {type: 'array', items: dictionary('B')}}},
          Nested: {type: 'object', additionalProperties: dictionary('C')},
          A: intEnum,
          B: intEnum,
          C: intEnum,
          D: intEnum,
          E: intEnum,
          F: intEnum,
        },
        {
          '/x': {
            post: {
              parameters: [{name: 'filter', in: 'query', schema: dictionary('D')}],
              requestBody: {content: {'application/json': {schema: dictionary('E')}}},
              responses: {'200': {description: 'OK', content: {'application/json': {schema: dictionary('F')}}}},
            },
          },
        },
      );

      expect([...keyEnumsOf(doc).keys()].sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    });

    test("NSwag's x-dictionaryKey object resolves like ours, from a components or a Swagger 2.0 definitions reference", () => {
      for (const ref of [BILLING_REF, '#/definitions/MeterBillingType']) {
        expect([...keyEnumsOf(propertyDoc(nswagKeyedBy(ref))).keys()]).toEqual(['MeterBillingType']);
      }
    });

    test('x-dictionary-key wins when a schema carries both', () => {
      const doc = propertyDoc(
        keyedBy('#/components/schemas/Level', {'x-dictionaryKey': {$ref: BILLING_REF}}),
        {Level: {type: 'integer', enum: [0], 'x-enum-varnames': ['Low']}},
      );

      expect([...keyEnumsOf(doc).keys()]).toEqual(['Level']);
    });

    test("a key enum named by NSwag's x-enumNames gives its member names", () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Status'), {
        Status: {type: 'integer', enum: [0, 1], 'x-enumNames': ['Online', 'Offline']},
      });

      expect(keyEnumsOf(doc).get('Status')?.memberNames).toEqual(['Online', 'Offline']);
    });

    test("an NSwag x-dictionaryKey whose enum cannot key a dictionary is left unused, with its location and reason", () => {
      const doc = propertyDoc(nswagKeyedBy('#/components/schemas/Status'), {Status: {type: 'string', enum: ['active']}});

      const {keyEnums, ignored} = resolveDictionaryKeys(doc);

      expect(keyEnums.size).toBe(0);
      expect(ignored).toEqual([
        {
          location: 'Summary.properties.counts',
          reason: "key enum 'Status' is a string enum. String-enum dictionary keys are not supported yet, only integer enums.",
        },
      ]);
    });

    test('a document without the extension resolves to no key enums', () => {
      const doc = propertyDoc({type: 'object', additionalProperties: {type: 'integer'}});

      expect(keyEnumsOf(doc).size).toBe(0);
    });
  });

  describe('errors name the location and the reason', () => {
    test('a schema with no additionalProperties is not a dictionary', () => {
      const doc = propertyDoc({type: 'object', 'x-dictionary-key': BILLING_REF});

      expect(() => resolveDictionaryKeys(doc)).toThrow(
        "Dictionary at 'Summary.properties.counts': carries x-dictionary-key but is not a dictionary",
      );
    });

    test('additionalProperties: false is not a dictionary', () => {
      const doc = propertyDoc(keyedBy(BILLING_REF, {additionalProperties: false}));

      expect(() => resolveDictionaryKeys(doc)).toThrow(/Summary\.properties\.counts.*not a dictionary/);
    });

    test('an allOf member carrying the extension is an unsupported position', () => {
      const doc = createDoc({Wrapper: {allOf: [keyedBy(BILLING_REF)]}});

      expect(() => resolveDictionaryKeys(doc)).toThrow(/Wrapper\.allOf\[0\].*not supported on an allOf member/);
    });

    test('fixed properties alongside the extension are refused', () => {
      const doc = propertyDoc(keyedBy(BILLING_REF, {properties: {total: {type: 'integer'}}}));

      expect(() => resolveDictionaryKeys(doc)).toThrow(/Summary\.properties\.counts.*fixed properties/);
    });

    test('a value not of the form #/components/schemas/Name names the value', () => {
      expect(() => resolveDictionaryKeys(propertyDoc(keyedBy('MeterBillingType')))).toThrow(
        /Summary\.properties\.counts.*#\/components\/schemas\/Name.*"MeterBillingType"/,
      );
      expect(() => resolveDictionaryKeys(propertyDoc(keyedBy({$ref: BILLING_REF})))).toThrow(/must be a reference string/);
    });

    test('a dereferenced x-dictionaryKey (the enum inlined, no $ref) stops, saying the key enum has no name', () => {
      const dictionary = {type: 'object', 'x-dictionaryKey': BILLING_TYPE, additionalProperties: {type: 'integer'}};

      expect(() => resolveDictionaryKeys(propertyDoc(dictionary))).toThrow(
        /Dictionary at 'Summary\.properties\.counts': 'x-dictionaryKey' holds an inline schema.*no name/,
      );
    });

    test('a missing target names the target', () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Missing'));

      expect(() => resolveDictionaryKeys(doc)).toThrow(
        "Dictionary at 'Summary.properties.counts': key enum 'Missing' is not in components.schemas.",
      );
    });

    test('a target that is not an integer enum is refused', () => {
      const notIntegerEnums: Record<string, unknown> = {
        NoEnum: {type: 'integer'},
        NotInteger: {type: 'number', enum: [0, 1], 'x-enum-varnames': ['A', 'B']},
        Chained: {$ref: BILLING_REF},
        Composed: {allOf: [{$ref: BILLING_REF}]},
        Mixed: {enum: [0, 'one'], 'x-enum-varnames': ['Zero', 'One']},
      };
      for (const name of Object.keys(notIntegerEnums)) {
        const doc = propertyDoc(keyedBy(`#/components/schemas/${name}`), notIntegerEnums);
        expect(() => resolveDictionaryKeys(doc)).toThrow(`key enum '${name}'`);
      }
    });

    test('a string enum target says string-enum keys are not supported yet', () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Status'), {Status: {type: 'string', enum: ['active']}});

      expect(() => resolveDictionaryKeys(doc)).toThrow(/key enum 'Status' is a string enum.*not supported yet/);
    });

    test('an integer enum without x-enum-varnames says the key names cannot be known', () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Bare'), {Bare: {type: 'integer', enum: [0, 1]}});

      expect(() => resolveDictionaryKeys(doc)).toThrow(/key enum 'Bare' has no x-enum-varnames.*cannot be known/);
    });

    test('malformed x-enum-varnames on the target is reported by the existing reader', () => {
      const doc = propertyDoc(keyedBy('#/components/schemas/Short'), {
        Short: {type: 'integer', enum: [0, 1], 'x-enum-varnames': ['Only']},
      });

      expect(() => resolveDictionaryKeys(doc)).toThrow(/Short.*x-enum-varnames.*length/);
    });

    test('an operation-level dictionary is located by its operationId, or method and path without one', () => {
      const response = {'200': {description: 'OK', content: {'application/json': {schema: keyedBy('#/components/schemas/Missing')}}}};

      expect(() => resolveDictionaryKeys(createDoc({}, {'/rooms': {get: {operationId: 'getRooms', responses: response}}}))).toThrow(
        "Dictionary at 'operation getRooms.responses.200.content.application/json.schema'",
      );
      expect(() => resolveDictionaryKeys(createDoc({}, {'/rooms': {get: {responses: response}}}))).toThrow(
        "Dictionary at 'operation GET /rooms.responses",
      );
    });
  });
});
