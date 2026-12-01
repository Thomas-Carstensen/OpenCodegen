import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../src/config/schema.js';
import {generateBase, generateClients, generateTypes} from '../../helpers/generators.js';
import {TS_BASE_CLIENT_MEMBERS, tsGeneratedTypeNames} from '../../../src/codegen/typescript/base.js';
import {TS_GLOBAL_TYPE_NAMES} from '../../../src/codegen/typescript/clients/type-resolution.js';

const config: CodegenConfig = {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'};

const createDoc = (paths: object, schemas: object = {}): OpenAPIV3.Document =>
  ({openapi: '3.1.0', info: {title: 'T', version: '1'}, paths, components: {schemas}}) as unknown as OpenAPIV3.Document;

const OK = {'204': {description: 'ok'}};

/** The one client file of a single-tag document. */
const client = (doc: OpenAPIV3.Document): string => [...generateClients(doc, config).values()][0]!;

const post = (operationId: string, content: object) =>
  createDoc({'/a': {post: {tags: ['A'], operationId, requestBody: {required: true, content}, responses: OK}}});

describe('request body content types', () => {
  test.each(['application/json; charset=utf-8', 'application/vnd.api+json', 'Application/JSON'])(
    'a JSON-family body %p is typed by its schema',
    (contentType) => {
      expect(client(post('make', {[contentType]: {schema: {type: 'string'}}}))).toContain('make(body: string');
    },
  );

  test('a concrete JSON type is sent in preference to a wildcard one, which is never sent', () => {
    const schema = {schema: {type: 'string'}};
    const preferred = client(post('make', {'application/*+json': schema, 'application/merge-patch+json': schema}));
    expect(preferred).toContain('contentType: "application/merge-patch+json"');

    expect(client(post('make', {'application/*+json': schema}))).not.toContain('contentType:');
  });

  test('a binary body becomes a Blob parameter', () => {
    const code = client(post('upload', {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}));

    expect(code).toContain('upload(body: Blob');
  });

  test('JSON offered next to an unsupported type is used', () => {
    const code = client(
      post('make', {'application/x-www-form-urlencoded': {schema: {type: 'object'}}, 'application/json': {schema: {type: 'string'}}}),
    );

    expect(code).toContain('make(body: string');
  });

  test.each(['text/plain', 'application/x-www-form-urlencoded', 'text/event-stream'])(
    'a %p request body throws, naming the operation',
    (contentType) => {
      expect(() => client(post('createNote', {[contentType]: {schema: {type: 'string'}}}))).toThrow(/createNote/);
    },
  );

  test('a text/event-stream response throws, naming the operation, unless something else is offered', () => {
    const respond = (content: object) =>
      createDoc({'/s': {get: {tags: ['S'], operationId: 'streamThings', responses: {'200': {description: 'ok', content}}}}});

    expect(() => client(respond({'text/event-stream': {schema: {type: 'string'}}}))).toThrow(/streamThings/);
    expect(client(respond({'text/event-stream': {}, 'application/json': {schema: {type: 'integer'}}}))).toContain(
      'Promise<number>',
    );
  });
});

describe('dictionary shapes at a client call site', () => {
  test('`properties: {}` plus additionalProperties is a Record there, as it is in types.ts', () => {
    const schema = {type: 'object', properties: {}, additionalProperties: {type: 'integer'}};
    const doc = createDoc(
      {'/b': {get: {tags: ['B'], operationId: 'get', responses: {'200': {description: 'ok', content: {'application/json': {schema}}}}}}},
      {Bag: schema},
    );

    expect(client(doc)).toContain('Promise<Record<string, number>>');
    expect(generateTypes(doc, config)).toContain('export type Bag = Record<string, number>');
  });

  test('a typeless schema with `properties: {}` plus additionalProperties is a Record in types.ts too', () => {
    const doc = createDoc(
      {},
      {
        Bag: {properties: {}, additionalProperties: {type: 'integer'}},
        Holder: {type: 'object', properties: {bag: {properties: {}, additionalProperties: {type: 'string'}}}},
      },
    );

    const types = generateTypes(doc, config);

    expect(types).toContain('export type Bag = Record<string, number>');
    expect(types).toContain('bag?: Record<string, string>');
  });
});

describe('inline enum names', () => {
  const enumProp = {type: 'string', enum: ['a', 'b']};

  test('one whose name a components.schemas entry holds is suffixed, the component keeps its name', () => {
    const doc = createDoc({}, {Pet: {type: 'object', properties: {status: enumProp}}, PetStatus: {type: 'string', enum: ['x']}});

    const types = generateTypes(doc, config);
    expect(types).toContain('status?: PetStatus2;');
    expect(types).toContain('export const PetStatus2 = {');
    expect(types).toContain('export const PetStatus = {');
  });

  test('two different enums synthesized to one name are suffixed in location order', () => {
    const doc = createDoc({}, {AB: {type: 'object', properties: {c: {type: 'string', enum: ['x']}}}, A: {type: 'object', properties: {bC: enumProp}}});

    const types = generateTypes(doc, config);
    expect(types).toContain('bC?: ABC;');
    expect(types).toContain('c?: ABC2;');
  });

  test('identical enums synthesized under one property name are emitted once, named after the property', () => {
    const doc = createDoc({}, {B: {type: 'object', properties: {kind: enumProp}}, A: {type: 'object', properties: {kind: enumProp}}});

    const types = generateTypes(doc, config);
    expect(types.match(/export const \w*Kind/g)).toEqual(['export const Kind']);
    expect(types).toContain('export interface B {\n  kind?: Kind;');
  });

  test('an enum inside an inline object is named under that object, as in C#', () => {
    const doc = createDoc({}, {Pet: {type: 'object', properties: {status: enumProp, owner: {type: 'object', properties: {status: {type: 'string', enum: ['x']}}}}}});

    const types = generateTypes(doc, config);
    expect(types).toContain('status?: PetStatus;');
    expect(types).toContain('owner?: { status?: PetOwnerStatus }');
  });

  test('a distinct name is emitted once', () => {
    const doc = createDoc({}, {Pet: {type: 'object', properties: {status: enumProp}}});

    expect(generateTypes(doc, config).match(/export const PetStatus/g)).toHaveLength(1);
  });
});

describe('method names against the generated base class', () => {
  test.each(['request', 'config', 'constructor'])('an operationId %p throws, naming the operation and the base member', (operationId) => {
    const doc = createDoc({'/c': {get: {tags: ['C'], operationId, responses: OK}}});

    expect(() => client(doc)).toThrow(new RegExp(`GET /c.*'${operationId}'.*BaseClient.*operationId`, 's'));
  });

  test('a {Tag}_ prefix is kept when stripping it would give a base member name', () => {
    const doc = createDoc({'/c': {get: {tags: ['Approvals'], operationId: 'Approvals_Request', responses: OK}}});

    expect(client(doc)).toContain('async approvalsRequest(');
  });

  test('a {Tag}_ prefix is kept when what remains has no letter or digit', () => {
    const doc = createDoc({'/p': {get: {tags: ['Pets'], operationId: 'Pets_-', responses: OK}}});

    expect(client(doc)).toContain('async pets(');
  });

  test('a method name never starts with a digit: the prefix is kept, and a bare id gets an underscore', () => {
    const doc = createDoc({
      '/a': {get: {tags: ['Reports'], operationId: 'Reports_2024Summary', responses: OK}},
      '/b': {get: {tags: ['Reports'], operationId: '2025Totals', responses: OK}},
    });

    const code = client(doc);
    expect(code).toContain('async reports2024Summary(');
    expect(code).toContain('async _2025Totals(');
  });

  test('every member the emitted base class declares is in TS_BASE_CLIENT_MEMBERS', () => {
    const base = generateBase(config);
    const body = base.slice(base.indexOf('export class BaseClient {'));
    const declared = [...body.matchAll(/^ {2}(?:(?:protected|private|public|readonly|async) )*([A-Za-z_]\w*)\s*[(<:]/gm)].map((m) => m[1]!);

    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared)).toEqual(new Set(TS_BASE_CLIENT_MEMBERS));
  });

  test.each(['string', 'Date', 'dayjs'] as const)(
    'every type name the emitted base declares or imports with dateType %p is reserved by tsGeneratedTypeNames',
    (dateType) => {
      const options = {config: {...config, dateType, clientSuffix: 'Api' as const}, errorTypes: new Set(['Problem']), hasDateLayouts: true};
      const base = generateBase(options);
      // Only a name the shared identifier rule can produce (no inner `_`) could ever collide with a schema's.
      const declared = [
        ...base.matchAll(/^(?:export )?(?:type|interface|class|const|function|enum) ([A-Z][A-Za-z0-9]*)\b/gm),
        ...base.matchAll(/^import (?:\w+, )?\{ (?:type )?([A-Z]\w*) \} from '(?!\.\/types)/gm),
        // `ApiErrorBody` is declared in types.ts and re-exported here.
        ...base.matchAll(/^export type \{ ([A-Z]\w*) \};/gm),
      ].map((m) => m[1]!);

      // The reserved names are exactly what the base declares, plus the global types the generated code names bare.
      const globals = new Set(TS_GLOBAL_TYPE_NAMES);
      const reserved = tsGeneratedTypeNames({clientSuffix: 'Api', dateType}).filter((name) => !globals.has(name));
      expect(declared.length).toBeGreaterThan(0);
      expect([...new Set(declared)].sort()).toEqual([...new Set(reserved)].sort());
    },
  );
});

describe('multipart field names', () => {
  test('a name that is not an identifier is quoted', () => {
    const code = client(
      post('up', {'multipart/form-data': {schema: {type: 'object', properties: {'file-name': {type: 'string'}, ok: {type: 'string'}}}}}),
    );

    expect(code).toContain('"file-name"?: string');
    expect(code).toContain('ok?: string');
  });
});

describe('parameter schemas', () => {
  const op = (parameters: object[], schemas: object = {}) =>
    createDoc({'/p': {get: {tags: ['P'], operationId: 'list', parameters, responses: OK}}}, schemas);

  test('a $ref to a named array schema is read as an array: pipeDelimited joins with a pipe', () => {
    const code = client(
      op([{name: 'ids', in: 'query', style: 'pipeDelimited', schema: {$ref: '#/components/schemas/Ids'}}], {
        Ids: {type: 'array', items: {type: 'string'}},
      }),
    );

    expect(code).toContain('.join("|")');
  });

  test("a required header declared as type: ['array', 'null'] is comma-joined", () => {
    const code = client(op([{name: 'X-Ids', in: 'header', required: true, schema: {type: ['array', 'null'], items: {type: 'string'}}}]));

    expect(code).toContain("xIds.map(String).join(',')");
  });

  test('an optional header and cookie in the 3.1 array form are comma-joined', () => {
    const schema = {type: ['array', 'null'], items: {type: 'string'}};
    const code = client(
      op([
        {name: 'X-Ids', in: 'header', schema},
        {name: 'ids', in: 'cookie', schema},
      ]),
    );

    expect(code).toContain(`(headerParams["X-Ids"] as unknown[]).map(String).join(',')`);
    expect(code).toContain('cookieParams?.["ids"] as unknown[] | undefined');
  });
});

describe('an unsupported $ref', () => {
  test('in a response schema throws instead of degrading to unknown', () => {
    const doc = createDoc({
      '/r': {
        get: {
          tags: ['R'],
          operationId: 'get',
          responses: {'200': {description: 'ok', content: {'application/json': {schema: {$ref: '#/components/responses/Thing'}}}}},
        },
      },
    });

    expect(() => client(doc)).toThrow(/Unsupported \$ref format: #\/components\/responses\/Thing/);
  });
});
