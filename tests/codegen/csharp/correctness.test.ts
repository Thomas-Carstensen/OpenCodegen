import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {createCsharpContext, generateCsharpBase, generateCsharpClients, generateCsharpTypes} from '../../helpers/generators.js';
import {CSHARP_BASE_CLIENT_MEMBERS, CSHARP_GENERATED_TYPE_NAMES} from '../../../src/codegen/csharp/base.js';
import {resolveCsharpNullability, schemaToCsharpType} from '../../../src/codegen/csharp/type-map.js';
import {numericStringPairType} from '../../../src/codegen/schema-extensions.js';

const config = {namespace: 'Test.Api'};

const createDoc = (paths: object, schemas: object = {}): OpenAPIV3.Document =>
  ({openapi: '3.1.0', info: {title: 'T', version: '1'}, paths, components: {schemas}}) as unknown as OpenAPIV3.Document;

const OK = {'204': {description: 'ok'}};

describe('dictionary shapes', () => {
  test('`properties: {}` plus additionalProperties is a dictionary class, inline and named', () => {
    const doc = createDoc(
      {},
      {
        Bag: {type: 'object', properties: {}, additionalProperties: {type: 'integer'}},
        Holder: {type: 'object', properties: {bag: {properties: {}, additionalProperties: {type: 'string'}}}},
      },
    );

    const types = generateCsharpTypes(doc, config);

    expect(types).toContain('class Bag : global::System.Collections.Generic.Dictionary<string, int>');
    expect(types).toContain('global::System.Collections.Generic.Dictionary<string, string>? Bag');
  });
});

describe('method names against BaseClient', () => {
  test('the fallback name of POST /messages/send, SendAsync, throws naming the operation and the base member', () => {
    const doc = createDoc({'/messages/send': {post: {tags: ['M'], responses: OK}}});

    expect(() => generateCsharpClients(doc, config)).toThrow(/POST \/messages\/send.*'SendAsync'.*BaseClient.*operationId/s);
  });

  test('a {Tag}_ prefix is kept when stripping it would give a base member name', () => {
    const doc = createDoc({'/messages/send': {post: {tags: ['Messages'], operationId: 'Messages_Send', responses: OK}}});

    expect(generateCsharpClients(doc, config).get('MessagesClient.cs')!).toContain(' MessagesSendAsync(');
  });

  test('a {Tag}_ prefix is kept when what remains has no letter or digit', () => {
    const doc = createDoc({'/p': {get: {tags: ['Pets'], operationId: 'Pets__', responses: OK}}});

    expect(generateCsharpClients(doc, config).get('PetsClient.cs')!).toContain(' PetsAsync(');
  });

  test('a {Tag}_ prefix is kept when what remains starts with a digit', () => {
    const doc = createDoc({'/r': {get: {tags: ['Reports'], operationId: 'Reports_2024Summary', responses: OK}}});

    expect(generateCsharpClients(doc, config).get('ReportsClient.cs')!).toContain(' Reports2024SummaryAsync(');
  });

  test('every member the emitted BaseClient declares is in CSHARP_BASE_CLIENT_MEMBERS', () => {
    const base = generateCsharpBase(config);
    const body = base.slice(base.indexOf('public abstract partial class BaseClient'));
    const declared = [
      ...body.matchAll(
        /^ {4}(?:public|protected|private|internal)\s+(?:(?:internal|static|readonly|async|abstract)\s+)*(?:(?:[\w<>?.:[\]]|,\s*)+\s+)?(\w+)\s*(?:<\w+>)?\s*(?:\(|;|=|\{)/gm,
      ),
      // The partial hooks have no access modifier.
      ...body.matchAll(/^ {4}(?:static\s+)?partial\s+void\s+(\w+)\(/gm),
    ]
      .map((m) => m[1]!)
      .filter((name) => name !== 'BaseClient');

    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared)).toEqual(new Set(CSHARP_BASE_CLIENT_MEMBERS));
  });

  test('every type BaseClient.cs declares is reserved by CSHARP_GENERATED_TYPE_NAMES', () => {
    const declared = [...generateCsharpBase(config).matchAll(/^public (?:\w+ )*(?:class|record|struct|interface|enum) (\w+)/gm)].map((m) => m[1]!);
    expect(new Set(declared)).toEqual(new Set(CSHARP_GENERATED_TYPE_NAMES));
  });
});

describe('parameter schemas', () => {
  test('a $ref to a named array schema is read as an array: pipeDelimited joins with a pipe', () => {
    const doc = createDoc(
      {
        '/p': {
          get: {
            tags: ['P'],
            operationId: 'list',
            parameters: [{name: 'ids', in: 'query', required: true, style: 'pipeDelimited', schema: {$ref: '#/components/schemas/Ids'}}],
            responses: OK,
          },
        },
      },
      {Ids: {type: 'array', items: {type: 'string'}}},
    );

    const [client] = [...generateCsharpClients(doc, config).values()];

    expect(client).toContain('string.Join("|"');
  });
});

describe('the ASP.NET quoted-number pair', () => {
  test('only a numeric format corroborates it, a pattern does not', () => {
    expect(numericStringPairType({type: ['number', 'string'], format: 'double'})).toBe('number');
    expect(numericStringPairType({type: ['number', 'string']})).toBeNull();
    expect(numericStringPairType({type: ['number', 'string'], pattern: '^\\d+$'} as {type: string[]})).toBeNull();
  });

  test('the multi-type error asks for a numeric format and does not offer a pattern', () => {
    const doc = createDoc({}, {});
    const ctx = createCsharpContext(doc);
    const schema = {type: ['number', 'string'], pattern: '^\\d+$'} as unknown as OpenAPIV3.SchemaObject;

    let message = '';
    try {
      schemaToCsharpType(schema, ctx, {path: ['components', 'Pet'], name: 'Pet'}, 'age');
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("numeric 'format'");
    expect(message).not.toContain('pattern');
  });
});

describe('nullability through a $ref', () => {
  test('a $ref to a named nullable-wrapper schema is nullable and resolves to its branch', () => {
    const doc = createDoc(
      {},
      {Owner: {type: 'object'}, MaybeOwner: {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Owner'}]}},
    );
    const ctx = createCsharpContext(doc);

    const {nullable, effective} = resolveCsharpNullability({$ref: '#/components/schemas/MaybeOwner'}, ctx);

    expect(nullable).toBe(true);
    expect(effective).toEqual({$ref: '#/components/schemas/Owner'});
  });
});
