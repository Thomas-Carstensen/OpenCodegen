import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode} from '../../../src/codegen/index.js';
import type {CodegenConfig} from '../../../src/config/schema.js';

// Operation schemas go through the type emitter, and the inline ones are named and declared in types.ts (T3).
// These read the whole TypeScript output, since a named type lives in types.ts and its use in a client file.

const config: CodegenConfig = {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'};

const generate = (paths: OpenAPIV3.PathsObject, schemas: Record<string, OpenAPIV3.SchemaObject> = {}, codegen: Partial<CodegenConfig> = {}) => {
  const doc: OpenAPIV3.Document = {openapi: '3.0.3', info: {title: 'T', version: '1'}, paths, components: {schemas}};
  const files = generateCode(doc, {source: 's', target: 't', codegen: {...config, ...codegen}});
  return {types: files.get('types.ts')!, client: files.get('contacts-client.ts')!, base: files.get('base.ts')!};
};

const json = (schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject) => ({'application/json': {schema}});

describe('inline operation schemas are named in types.ts', () => {
  test('a body with properties but no type (Dalux postContactPersons) is a named interface the method takes', () => {
    const {types, client} = generate({
      '/contacts': {
        post: {
          tags: ['contacts'],
          operationId: 'postContactPersons',
          requestBody: {required: true, content: json({properties: {name: {type: 'string'}, role: {type: 'string', enum: ['owner', 'tenant']}}, required: ['name']})},
          responses: {'204': {description: 'OK'}},
        },
      },
    });

    expect(types).toContain('export interface PostContactPersonsBody {\n  name: string;\n  role?: PostContactPersonsBodyRole;\n}');
    expect(types).toContain('export const PostContactPersonsBodyRole = {');
    expect(client).toContain('async postContactPersons(body: PostContactPersonsBody,');
    expect(client).toContain("import type { PostContactPersonsBody } from './types.js';");
  });

  test('an array of inline objects is an array of the named item, and a union is a named alias', () => {
    const {types, client} = generate(
      {
        '/contacts': {
          get: {tags: ['contacts'], operationId: 'listContacts', responses: {'200': {description: 'OK', content: json({type: 'array', items: {type: 'object', properties: {id: {type: 'string'}}}})}}},
          put: {
            tags: ['contacts'],
            operationId: 'replaceContact',
            requestBody: {required: true, content: json({oneOf: [{$ref: '#/components/schemas/Person'}, {$ref: '#/components/schemas/Company'}]})},
            responses: {'204': {description: 'OK'}},
          },
        },
      },
      {Person: {type: 'object', properties: {name: {type: 'string'}}}, Company: {type: 'object', properties: {vat: {type: 'string'}}}},
    );

    expect(types).toContain('export interface ListContactsResponse {\n  id?: string;\n}');
    expect(types).toContain('export type ReplaceContactBody = Person | Company;');
    expect(client).toContain('Promise<ListContactsResponse[]>');
    expect(client).toContain('async replaceContact(body: ReplaceContactBody,');
  });

  test('enum query parameters use one shared enum type, and a free-form object keeps Record<string, unknown>', () => {
    const measureType: OpenAPIV3.SchemaObject = {type: 'string', enum: ['ELECTRICITY', 'HEAT']};
    const {types, client} = generate({
      '/contacts': {
        get: {
          tags: ['contacts'],
          operationId: 'getReports',
          parameters: [{name: 'measureType', in: 'query', required: true, schema: measureType}],
          responses: {'200': {description: 'OK', content: json({type: 'object'})}},
        },
        delete: {
          tags: ['contacts'],
          operationId: 'deleteReports',
          parameters: [{name: 'measureType', in: 'query', schema: structuredClone(measureType)}],
          responses: {'204': {description: 'OK'}},
        },
      },
    });

    expect(types.match(/export const \w+MeasureType = /g)).toEqual(['export const DeleteReportsMeasureType = ']);
    expect(client).toContain('params: { measureType: DeleteReportsMeasureType }');
    expect(client).toContain('params?: { measureType?: DeleteReportsMeasureType }');
    expect(client).toContain('Promise<Record<string, unknown>>');
  });

  test('an inline error body has no site to be named at, so it stays untyped rather than unimportable', () => {
    const {base} = generate({
      '/contacts': {
        get: {
          tags: ['contacts'],
          operationId: 'getContact',
          responses: {'200': {description: 'OK'}, '400': {description: 'Bad', content: json({type: 'object', properties: {code: {type: 'string'}}})}},
        },
      },
    });

    expect(base).toContain('body?: unknown;');
    expect(base).not.toContain('ApiErrorBody');
  });
});

describe('a binary component schema (T19)', () => {
  test('is a Blob alias, as the body using it is typed', () => {
    const {types} = generate({}, {FilePart: {type: 'string', format: 'binary'}});

    expect(types).toContain('export type FilePart = Blob;');
  });
});

describe('object-typed parameters (S6)', () => {
  const withHeader = (schema: OpenAPIV3.SchemaObject) =>
    generate({
      '/contacts': {
        post: {
          tags: ['contacts'],
          operationId: 'upload',
          parameters: [{name: 'Content-Disposition', in: 'header', required: true, schema}],
          responses: {'204': {description: 'OK'}},
        },
      },
    });

  test('an object with no properties (Dalux Content-Disposition) is typed string', () => {
    expect(withHeader({type: 'object', format: 'free text'} as OpenAPIV3.SchemaObject).client).toContain('contentDisposition: string');
  });

  test('an object with properties stops generation naming the operation and the parameter', () => {
    expect(() => withHeader({type: 'object', properties: {name: {type: 'string'}}})).toThrow(
      "Operation 'upload': the header parameter 'Content-Disposition' is an object with properties",
    );
  });
});

describe('an optional request body (T9)', () => {
  test('is `body?`, or `body: T | undefined` when the required params after it rule out an optional argument', () => {
    const {client} = generate({
      '/contacts': {
        patch: {tags: ['contacts'], operationId: 'patchContact', requestBody: {content: json({type: 'string'})}, responses: {'204': {description: 'OK'}}},
        put: {
          tags: ['contacts'],
          operationId: 'putContact',
          parameters: [{name: 'id', in: 'query', required: true, schema: {type: 'string'}}],
          requestBody: {content: json({type: 'string'})},
          responses: {'204': {description: 'OK'}},
        },
      },
    });

    expect(client).toContain('async patchContact(body?: string,');
    expect(client).toContain('async putContact(body: string | undefined, params: { id: string },');
  });
});

describe('the Accept a method passes (S5)', () => {
  test('is the declared JSON types beside XML, and absent without response content', () => {
    const {client} = generate({
      '/contacts': {
        get: {
          tags: ['contacts'],
          operationId: 'getContacts',
          responses: {'200': {description: 'OK', content: {'application/xml': {schema: {type: 'string'}}, 'application/json': {schema: {type: 'string'}}}}},
        },
        delete: {tags: ['contacts'], operationId: 'deleteContacts', responses: {'204': {description: 'OK'}}},
      },
    });

    expect(client).toContain('accept: "application/json"');
    expect(client.match(/accept:/g)).toHaveLength(1);
  });
});

describe('a property name collision under camelCase', () => {
  test('stops generation naming both properties and pointing at propertyNameStyle original', () => {
    const schemas = {Report: {type: 'object', properties: {user_id: {type: 'string'}, userId: {type: 'string'}}} as OpenAPIV3.SchemaObject};

    expect(() => generate({}, schemas, {propertyNameStyle: 'camelCase'})).toThrow(
      "'Report' has the properties 'user_id' and 'userId', which both become 'userId' under propertyNameStyle 'camelCase'",
    );
    expect(() => generate({}, schemas)).not.toThrow();
  });
});

describe('two extended allOf refs that declare one property', () => {
  const schemasWith = (otherType: OpenAPIV3.SchemaObject) => ({
    A: {type: 'object', properties: {id: {type: 'string'}}} as OpenAPIV3.SchemaObject,
    B: {type: 'object', properties: {id: otherType}} as OpenAPIV3.SchemaObject,
    C: {allOf: [{$ref: '#/components/schemas/A'}, {$ref: '#/components/schemas/B'}]} as OpenAPIV3.SchemaObject,
  });

  test('throws naming both refs and the property when the types differ, which interface extends cannot compile', () => {
    expect(() => generate({}, schemasWith({type: 'integer'}))).toThrow("C extends 'A' and 'B', which declare the property 'id' differently");
  });

  test('extends both when the declarations agree', () => {
    expect(generate({}, schemasWith({type: 'string'})).types).toContain('export interface C extends A, B {}');
  });
});
