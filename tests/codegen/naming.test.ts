import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import type {OperationNameInput} from '../../src/config/schema.js';
import {stripTagPrefix, toFileStem, toIdentifier} from '../../src/codegen/naming.js';
import {generateClients, generateCsharpCode, generateTypes} from '../helpers/generators.js';

const createDoc = (
  paths: OpenAPIV3.PathsObject,
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject> = {},
): OpenAPIV3.Document => ({openapi: '3.0.3', info: {title: 'Test', version: '1.0.0'}, paths, components: {schemas}});

const ok = {'204': {description: 'OK'}};
const csharp = {namespace: 'Test.Api'};

describe('toIdentifier', () => {
  test.each([
    ['Energy reports', 'EnergyReports'],
    ['v1.0', 'V10'],
    ['Foo/Bar', 'FooBar'],
    ['1st', '_1st'],
    ['Page«List«Item»»', 'PageListItem'],
    ['HTTPRequest', 'HTTPRequest'],
    ['userDTO', 'UserDTO'],
    ['user_id', 'UserId'],
    ['@type', 'Type'],
    ['æbler', 'Æbler'],
    ['日本語', '日本語'],
  ])('%p becomes %p', (text, identifier) => {
    expect(toIdentifier(text, 'the name')).toBe(identifier);
  });

  test('is unchanged by a second application, so a settled name can be read through it again', () => {
    for (const text of ['1st', 'Page«List«Item»»', 'energy_budgets v2']) {
      const once = toIdentifier(text, 'the name');
      expect(toIdentifier(once, 'the name')).toBe(once);
    }
  });

  test('text with no letter or digit throws naming it, rather than collapsing two names into one', () => {
    expect(() => toIdentifier('---', 'the property')).toThrow('the property "---"');
  });
});

describe('toFileStem', () => {
  test.each([
    ['IoTData', 'iot-data'],
    ['HTTPRequest', 'http-request'],
    ['UserProfile', 'user-profile'],
    ['Æbler', 'æbler'],
    ['UserDTO', 'user-dto'],
    ['GetAPIKey', 'get-api-key'],
    ['EnergyBudgetsV2', 'energy-budgets-v2'],
    ['_1st', '1st'],
  ])('%p becomes %p', (identifier, stem) => {
    expect(toFileStem(identifier)).toBe(stem);
  });
});

describe('component name collision', () => {
  const collidingSchemas = createDoc({}, {Page_List_Foo_: {type: 'object'}, PageListFoo: {type: 'object'}});

  test('two schemas with one identifier stop both languages, naming both and the schemaName hook', () => {
    const message = "Schemas 'Page_List_Foo_' and 'PageListFoo' both become the type name 'PageListFoo'";
    expect(() => generateTypes(collidingSchemas, {})).toThrow(message);
    expect(() => generateCsharpCode(collidingSchemas, csharp)).toThrow(message);
    expect(() => generateTypes(collidingSchemas, {})).toThrow('`schemaName` hook');
  });

  test('a schemaName hook renaming one of them lets generation succeed', () => {
    const schemaName = (name: string) => (name === 'Page_List_Foo_' ? 'LegacyPage' : undefined);
    expect(generateTypes(collidingSchemas, {schemaName})).toContain('export interface LegacyPage {}');
    expect(generateCsharpCode(collidingSchemas, {...csharp, schemaName}).get('Types.cs')).toContain('class LegacyPage');
  });

  test('two tags with one client name stop both languages, naming both and the tagName hook', () => {
    const doc = createDoc({
      '/a': {get: {tags: ['energy-reports'], operationId: 'a', responses: ok}},
      '/b': {get: {tags: ['Energy reports'], operationId: 'b', responses: ok}},
    });
    const message = "Tags 'energy-reports' and 'Energy reports' both become the type name 'EnergyReportsClient'";
    expect(() => generateClients(doc, {})).toThrow(message);
    expect(() => generateCsharpCode(doc, csharp)).toThrow(message);
    expect(() => generateClients(doc, {})).toThrow('`tagName` hook');
  });

  const generatedNameError = (name: string) => `Schema '${name}' becomes the type name '${name}', which the generated code declares or relies on`;

  test.each(['ApiException', 'FileResponse', 'BaseClient'])('a schema taking the C# generated type name %p stops C# only', (name) => {
    const doc = createDoc({}, {[name]: {type: 'object'}});
    expect(() => generateCsharpCode(doc, csharp)).toThrow(generatedNameError(name));
    expect(generateTypes(doc, {clientSuffix: 'Api'})).toContain(`export interface ${name} {}`);
  });

  test.each(['ApiError', 'ApiConfig', 'ApiErrorBody', 'BaseClient'])('a schema taking the TypeScript generated type name %p stops TypeScript only', (name) => {
    const doc = createDoc({}, {[name]: {type: 'object'}});
    expect(() => generateTypes(doc, {})).toThrow(generatedNameError(name));
    if (name !== 'BaseClient') expect(generateCsharpCode(doc, csharp).get('Types.cs')).toContain(`class ${name}`);
  });

  test('the TypeScript base class follows the client suffix, and the date names are reserved only with date objects', () => {
    expect(() => generateTypes(createDoc({}, {BaseApi: {type: 'object'}}), {clientSuffix: 'Api'})).toThrow(generatedNameError('BaseApi'));
    const dateLayout = createDoc({}, {DateLayout: {type: 'object'}});
    expect(generateTypes(dateLayout, {})).toContain('export interface DateLayout {}');
    expect(() => generateTypes(dateLayout, {dateType: 'Date'})).toThrow(generatedNameError('DateLayout'));
  });

  test('a schema taking a client class name stops generation naming the schema and the tag', () => {
    const doc = createDoc({'/a': {get: {tags: ['Pets'], operationId: 'a', responses: ok}}}, {PetsClient: {type: 'object'}});
    expect(() => generateCsharpCode(doc, csharp)).toThrow("Schema 'PetsClient' and tag 'Pets' both become the type name 'PetsClient'");
  });

  test("a schema taking a string enum's C# converter name stops C# only, naming both", () => {
    const doc = createDoc({}, {Status: {type: 'string', enum: ['a']}, StatusJsonConverter: {type: 'object'}});
    expect(() => generateCsharpCode(doc, csharp)).toThrow(
      "Enum 'Status' gets the generated converter class 'StatusJsonConverter', which collides with the components.schemas entry 'StatusJsonConverter'",
    );
    expect(generateTypes(doc, {})).toContain('export interface StatusJsonConverter {}');
  });

  test("an inline type that would take a converter's name takes a suffix instead", () => {
    const inline = {type: 'object', properties: {a: {type: 'string'}}} as const;
    const doc = createDoc({}, {Status: {type: 'string', enum: ['a']}, StatusJson: {type: 'object', properties: {converter: inline}}});
    const types = generateCsharpCode(doc, csharp).get('Types.cs')!;
    expect(types).toContain('public sealed class StatusJsonConverter : ');
    expect(types).toContain('public sealed partial class StatusJsonConverter2');
  });
});

describe('naming hooks', () => {
  const reportsDoc = createDoc(
    {
      '/energy/reports': {
        post: {
          operationId: 'getEnergyReportListUsingPOST_1',
          tags: ['Energy reports'],
          requestBody: {
            content: {'application/json': {schema: {type: 'object', properties: {from: {type: 'string'}}}}},
          },
          responses: {'200': {description: 'OK', content: {'application/json': {schema: {$ref: '#/components/schemas/Page«Report»'}}}}},
        },
      },
    },
    {'Page«Report»': {type: 'object', properties: {state: {type: 'string', enum: ['open', 'closed']}}}},
  );
  const hooks = {
    operationName: (op: OperationNameInput) => op.operationId?.replace(/Using(GET|POST)_\d+$/, ''),
    schemaName: (name: string) => (name === 'Page«Report»' ? 'ReportPage' : undefined),
    tagName: (tag: string) => (tag === 'Energy reports' ? 'Reports' : undefined),
  };

  test('the hooks rename the method, the type and the client in TypeScript', () => {
    const client = generateClients(reportsDoc, hooks).get('reports-client.ts')!;
    const types = generateTypes(reportsDoc, hooks);

    expect(client).toContain('export class ReportsClient extends BaseClient {');
    expect(client).toContain('async getEnergyReportList(');
    expect(client).toContain('Promise<ReportPage>');
    expect(types).toContain('export interface ReportPage {');
    // An inline type is synthesised under the renamed schema.
    expect(types).toContain('ReportPageState');
  });

  test('the hooks rename the method, the type and the client in C#, inline types included', () => {
    const files = generateCsharpCode(reportsDoc, {...csharp, ...hooks});
    const client = files.get('ReportsClient.cs')!;

    expect(client).toContain('public sealed partial class ReportsClient : BaseClient');
    expect(client).toContain('global::System.Threading.Tasks.Task<ReportPage> GetEnergyReportListAsync(');
    expect(client).toContain('(GetEnergyReportListBody? body');
    expect(files.get('Types.cs')).toContain('class GetEnergyReportListBody');
    expect(files.get('Types.cs')).toContain('public enum ReportPageState');
  });

  test('a hook returning undefined keeps the default naming', () => {
    const none = {operationName: () => undefined, schemaName: () => undefined, tagName: () => undefined};
    const files = generateCsharpCode(reportsDoc, {...csharp, ...none});

    expect(files.get('EnergyReportsClient.cs')).toContain('GetEnergyReportListUsingPOST1Async(');
    expect(files.get('Types.cs')).toContain('class PageReport');
  });

  test('operationName receives the declared operation, and its name is never stripped of a tag prefix', () => {
    const seen: OperationNameInput[] = [];
    const doc = createDoc({'/pets': {get: {operationId: 'Pets_List', tags: ['Pets'], responses: ok}}});
    const operationName = (op: OperationNameInput) => {
      seen.push(op);
      return 'Pets_Find';
    };

    expect(generateClients(doc, {operationName}).get('pets-client.ts')).toContain('async petsFind(');
    expect(seen).toEqual([{operationId: 'Pets_List', method: 'GET', path: '/pets', tags: ['Pets']}]);
  });

  test('a hook returning something other than a string stops generation naming the hook', () => {
    const tagName = (() => 42) as unknown as (tag: string) => string;
    const doc = createDoc({'/pets': {get: {operationId: 'list', tags: ['Pets'], responses: ok}}});
    expect(() => generateClients(doc, {tagName})).toThrow('The `tagName` hook returned 42');
  });
});

describe('springfox and third-party names', () => {
  test('both languages name a springfox schema and an encoded $ref to it as one identifier', () => {
    const doc = createDoc(
      {
        '/items': {
          get: {
            operationId: 'listItems',
            tags: ['v1.0'],
            responses: {'200': {description: 'OK', content: {'application/json': {schema: {$ref: '#/components/schemas/Page%C2%ABList%C2%ABItem%C2%BB%C2%BB'}}}}},
          },
        },
      },
      {'Page«List«Item»»': {type: 'object', properties: {size: {type: 'integer'}}}},
    );

    expect(generateClients(doc, {}).get('v10-client.ts')).toContain('Promise<PageListItem>');
    expect(generateCsharpCode(doc, csharp).get('V10Client.cs')).toContain('global::System.Threading.Tasks.Task<PageListItem> ListItemsAsync(');
  });
});

describe('inline names (settled once, in location order)', () => {
  const measureType = {type: 'string' as const, enum: ['kWh', 'm3']};
  const queryOp = (operationId: string, schema: OpenAPIV3.SchemaObject, tags?: string[]) => ({
    get: {operationId, tags, parameters: [{name: 'measureType', in: 'query' as const, schema}], responses: ok},
  });
  // `getAMeasureType` would clash with the schema of that name, and `/b`'s inline object with `/a`'s enum.
  const paths = {
    '/b': {post: {operationId: 'getA', tags: ['B'], requestBody: {content: {'application/json': {schema: {type: 'object' as const, properties: {measureType: {type: 'integer' as const, enum: [1]}}}}}}, responses: ok}},
    '/a': queryOp('getA', {type: 'string', enum: ['x']}, ['A']),
  };

  test('reordering the operations of a spec changes no name', () => {
    const reversed = Object.fromEntries(Object.entries(paths).reverse());
    const schemas = {GetAMeasureType: {type: 'object' as const}};
    const names = (doc: OpenAPIV3.Document) => [...generateCsharpCode(doc, csharp).values()].join('\n').match(/(?:enum|partial class) GetA\w*/g)!.sort();

    expect(names(createDoc(paths, schemas))).toEqual(names(createDoc(reversed, schemas)));
    expect(names(createDoc(paths, schemas))).toEqual([
      'enum GetABodyMeasureType',
      'enum GetAMeasureType2',
      'partial class GetABody',
      'partial class GetAMeasureType',
    ]);
  });

  test('generateCode prints one warning listing each suffixed location with its name', async () => {
    const {generateCode} = await import('../../src/codegen/index.js');
    const doc = createDoc({'/a': queryOp('getA', measureType)}, {GetAMeasureType: {type: 'object'}});
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => warnings.push(message);
    try {
      generateCode(doc, {source: '', target: '', language: 'csharp', codegen: csharp});
    } finally {
      console.warn = original;
    }

    const suffixWarnings = warnings.filter((message) => message.includes('numeral suffix'));
    expect(suffixWarnings).toHaveLength(1);
    expect(suffixWarnings[0]).toContain(
      "GET /a query parameter 'measureType': GetAMeasureType2 (GetAMeasureType is the components.schemas entry 'GetAMeasureType')",
    );
  });

  test('identical inline enums under one property name everywhere are emitted once, named after the property', () => {
    const doc = createDoc({'/z': queryOp('listZ', measureType), '/y': queryOp('listY', measureType)});
    const files = generateCsharpCode(doc, csharp);
    expect(files.get('Types.cs')!.match(/public enum \w+/g)).toEqual(['public enum MeasureType']);
    expect(files.get('DefaultClient.cs')).toContain('ListZAsync(MeasureType? measureType = null');
  });

  test('a shared enum is named under its first location when the property name is taken, or the names differ', () => {
    const taken = createDoc({'/z': queryOp('listZ', measureType), '/y': queryOp('listY', measureType)}, {MeasureType: {type: 'object'}});
    const differing = createDoc({
      '/z': queryOp('listZ', measureType),
      '/y': {get: {operationId: 'listY', parameters: [{name: 'unit', in: 'query' as const, schema: measureType}], responses: ok}},
    });

    expect(generateCsharpCode(taken, csharp).get('Types.cs')!.match(/public enum \w+/g)).toEqual(['public enum ListYMeasureType']);
    expect(generateCsharpCode(differing, csharp).get('Types.cs')!.match(/public enum \w+/g)).toEqual(['public enum ListYUnit']);
  });

  test("a shared enum yields the property's name to a site that wants it as its own, whatever the order", () => {
    // `Measure.type` wants `MeasureType` as its own; the shared `measureType` enum falls back to its first location.
    const measure = {Measure: {type: 'object' as const, properties: {type: {type: 'string' as const, enum: ['a']}}}};
    const ops = {'/z': queryOp('listZ', measureType), '/y': queryOp('listY', measureType)};
    const reversed = Object.fromEntries(Object.entries(ops).reverse());
    const enums = (doc: OpenAPIV3.Document) => generateCsharpCode(doc, csharp).get('Types.cs')!.match(/public enum \w+/g)!.sort();

    expect(enums(createDoc(ops, measure))).toEqual(['public enum ListYMeasureType', 'public enum MeasureType']);
    expect(enums(createDoc(reversed, measure))).toEqual(enums(createDoc(ops, measure)));
  });
});

describe('member names that collide after casing', () => {
  test('C# properties: the later in wire-name order gets a numeral suffix, each keeping its wire name', () => {
    const doc = createDoc({}, {User: {type: 'object', properties: {user_id: {type: 'string'}, userId: {type: 'string'}}}});
    const types = generateCsharpCode(doc, csharp).get('Types.cs')!;
    expect(types).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("userId")]\n    public string? UserId { get; init; }');
    expect(types).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("user_id")]\n    public string? UserId2 { get; init; }');
  });

  test('C# enum members: suffixed the same way, and the converter maps each wire value to its own member', () => {
    const doc = createDoc({}, {Kind: {type: 'string', enum: ['a-b', 'a b', 'A_B']}});
    const types = generateCsharpCode(doc, csharp).get('Types.cs')!;
    expect(types).toContain('"A_B" => Kind.AB,');
    expect(types).toContain('"a b" => Kind.AB2,');
    expect(types).toContain('"a-b" => Kind.AB3,');
  });

  test('TypeScript enum keys: later keys get _2, _3; an empty value is Empty; non-ASCII letters are kept', () => {
    const doc = createDoc({}, {
      Spaced: {type: 'string', enum: ['a b', 'a-b', 'a_b']},
      Cased: {type: 'string', enum: ['d', 'D']},
      Other: {type: 'string', enum: ['', 'æble', 'a-B']},
    });
    const types = generateTypes(doc, {});
    expect(types).toContain('AB: "a b",\n  AB_2: "a-b",\n  AB_3: "a_b",');
    expect(types).toContain('D_2: "d",\n  D: "D",');
    expect(types).toContain('Empty: "",\n  Æble: "æble",\n  AB: "a-B",');
  });
});

describe('a $ref written with a literal percent sign', () => {
  const doc = (): OpenAPIV3.Document =>
    createDoc(
      {
        '/discounts': {
          get: {
            operationId: 'getDiscount',
            responses: {'200': {description: 'ok', content: {'application/json': {schema: {$ref: '#/components/schemas/Discount%'}}}}},
          },
        },
      },
      {'Discount%': {type: 'object', properties: {rate: {type: 'number'}}}},
    );

  test('resolves to the key as written, in both languages, as 0.4.0 did', async () => {
    const {generateCode} = await import('../../src/codegen/index.js');

    const ts = generateCode(doc(), {source: '', target: '', codegen: {}});
    const cs = generateCode(doc(), {source: '', target: '', language: 'csharp', codegen: csharp});

    expect(ts.get('types.ts')).toContain('export interface Discount');
    expect(cs.get('Types.cs')).toContain('partial class Discount');
    expect([...cs.values()].join('\n')).toContain('global::System.Threading.Tasks.Task<Discount>');
  });
});

describe('stripTagPrefix', () => {
  test('a remainder of non-ASCII letters is a method name, as the identifier rule keeps them', () => {
    expect(stripTagPrefix('Æbler_æble', 'Æbler')).toBe('æble');
  });

  test('a remainder starting with a digit, in any script, keeps the prefix', () => {
    expect(stripTagPrefix('Reports_2024Summary', 'Reports')).toBe('Reports_2024Summary');
    expect(stripTagPrefix('Reports_٣Summary', 'Reports')).toBe('Reports_٣Summary');
  });
});

describe('TypeScript global type names', () => {
  test('a schema that becomes a global type name the generated code relies on stops generation', () => {
    const doc = createDoc({'/r': {get: {operationId: 'getR', responses: ok}}}, {record: {type: 'object', properties: {id: {type: 'string'}}}});

    expect(() => generateTypes(doc, {})).toThrow(
      "Schema 'record' becomes the type name 'Record', which the generated code declares or relies on",
    );
  });
});
