import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {generateCsharpBase, generateCsharpCode} from '../../helpers/generators.js';
import type {CSharpCodegenConfig} from '../../../src/config/schema.js';
import {openApiDoc} from '../../helpers/documents.js';

// What a consumer sees of the C# clients beyond their methods: the interfaces and the aggregate client, the partial
// hooks of BaseClient and the XML documentation. The C# smoke project compiles and runs them.

const createDoc = (paths: OpenAPIV3.PathsObject, overrides: Partial<OpenAPIV3.Document> = {}): OpenAPIV3.Document =>
  openApiDoc({Pet: {type: 'object', properties: {name: {type: 'string'}}}}, paths, {info: {title: 'Petstore', version: '1.0.0'}, ...overrides});

const config: CSharpCodegenConfig = {namespace: 'Test.Api'};

describe('interfaces and aggregate (C12)', () => {
  const doc = createDoc({
    '/pets': {
      get: {
        tags: ['Pets'],
        operationId: 'listPets',
        responses: {'200': {description: 'OK', content: {'application/json': {schema: {type: 'array', items: {$ref: '#/components/schemas/Pet'}}}}}},
      },
    },
    '/stock': {get: {tags: ['Store'], operationId: 'getStock', responses: {'204': {description: 'Done'}}}},
  });
  const withInterfaces: CSharpCodegenConfig = {...config, clientInterfaces: true};

  test('off: no interface and no aggregate file', () => {
    const files = generateCsharpCode(doc, config);
    expect([...files.keys()].sort()).toEqual(['BaseClient.cs', 'PetsClient.cs', 'StoreClient.cs', 'Types.cs']);
    expect(files.get('PetsClient.cs')).toContain('public sealed partial class PetsClient : BaseClient\n');
    expect(files.get('PetsClient.cs')).not.toContain('interface');
  });

  test('on: each client implements an interface of its methods, with the same signatures', () => {
    const pets = generateCsharpCode(doc, withInterfaces).get('PetsClient.cs')!;
    expect(pets).toContain('public partial interface IPetsClient\n{');
    expect(pets).toContain(
      '    global::System.Threading.Tasks.Task<global::System.Collections.Generic.List<Pet>> ListPetsAsync(global::System.Threading.CancellationToken cancellationToken = default);',
    );
    expect(pets).toContain('public sealed partial class PetsClient : BaseClient, IPetsClient');
  });

  test('on: the aggregate is named from info.title and the suffix, and builds each client from one HttpClient when first read', () => {
    const aggregate = generateCsharpCode(doc, withInterfaces).get('PetstoreClient.cs')!;
    expect(aggregate).toContain('public partial interface IPetstoreClient\n{');
    expect(aggregate).toContain('    IPetsClient Pets { get; }');
    expect(aggregate).toContain('public sealed partial class PetstoreClient : IPetstoreClient');
    expect(aggregate).toContain(
      '    public PetstoreClient(global::System.Net.Http.HttpClient httpClient, global::System.Text.Json.JsonSerializerOptions? options = null)',
    );
    expect(aggregate).toContain('        _httpClient = httpClient;\n        _options = options;');
    expect(aggregate).toContain('    private StoreClient? _store;');
    expect(aggregate).toContain('    public IStoreClient Store => _store ??= new StoreClient(_httpClient, _options);');
  });

  test('a tag whose client field would hold a constructor argument stops generation naming the field', () => {
    const httpTag = createDoc({'/x': {get: {tags: ['Http'], operationId: 'x', responses: {'204': {description: 'Done'}}}}});
    expect(() => generateCsharpCode(httpTag, {...withInterfaces, clientSuffix: 'Client'})).not.toThrow();
    const clientTag = createDoc({'/x': {get: {tags: ['HttpClient'], operationId: 'x', responses: {'204': {description: 'Done'}}}}});
    expect(() => generateCsharpCode(clientTag, {...withInterfaces, clientSuffix: 'Api'})).toThrow("in the field '_httpClient'");
  });

  test('aggregateClientName names the aggregate and its interface', () => {
    const files = generateCsharpCode(doc, {...withInterfaces, aggregateClientName: 'ShopClient'});
    expect(files.get('ShopClient.cs')).toContain('public sealed partial class ShopClient : IShopClient');
  });

  test('a schema taking an interface or aggregate name stops generation naming both', () => {
    const withSchema = (name: string): OpenAPIV3.Document => ({
      ...doc,
      components: {schemas: {...doc.components!.schemas, [name]: {type: 'object'}}},
    });
    expect(() => generateCsharpCode(withSchema('IPetsClient'), withInterfaces)).toThrow(
      "Schema 'IPetsClient' and tag 'Pets' both become the type name 'IPetsClient'",
    );
    expect(() => generateCsharpCode(withSchema('PetstoreClient'), withInterfaces)).toThrow(
      "Schema 'PetstoreClient' and aggregate client 'PetstoreClient' both become the type name 'PetstoreClient'",
    );
    // Without the option the names are free.
    expect(generateCsharpCode(withSchema('IPetsClient'), config).get('Types.cs')).toContain('class IPetsClient');
  });

  test('an aggregate that differs from a client only in case stops generation, since their files would collide', () => {
    expect(() => generateCsharpCode(doc, {...withInterfaces, aggregateClientName: 'PETSClient'})).toThrow(
      "The client of the tag 'Pets' and the aggregate client 'PETSClient' are written to the files 'PetsClient.cs' and " +
        "'PETSClient.cs', one file on a case-insensitive file system, so one would overwrite the other. Rename the client " +
        "of the tag 'Pets' with the `tagName` hook, or the aggregate client 'PETSClient' with `aggregateClientName`, in the config.",
    );
  });

  test('an aggregate named Types stops generation rather than overwrite the types file', () => {
    expect(() => generateCsharpCode(doc, {...withInterfaces, aggregateClientName: 'Types'})).toThrow(
      "The aggregate client 'Types' and the types file are both written to the file 'Types.cs', so one would overwrite " +
        "the other. Rename the aggregate client 'Types' with `aggregateClientName` in the config.",
    );
  });
});

describe('partial hooks (C13)', () => {
  const base = generateCsharpBase(config);

  test('BaseClient declares the NSwag hooks with their parameter lists', () => {
    expect(base).toContain(
      '    partial void PrepareRequest(global::System.Net.Http.HttpClient client, global::System.Net.Http.HttpRequestMessage request, string url);',
    );
    expect(base).toContain(
      '    partial void ProcessResponse(global::System.Net.Http.HttpClient client, global::System.Net.Http.HttpResponseMessage response);',
    );
    expect(base).toContain('    static partial void UpdateJsonSerializerSettings(global::System.Text.Json.JsonSerializerOptions settings);');
  });

  test('the request hook runs before sending, the response hook before anything reads the response', () => {
    const send = base.slice(base.indexOf('SendAsync(\n'), base.indexOf('return response;'));
    expect(send.indexOf('PrepareRequest(HttpClient, request,')).toBeGreaterThan(0);
    expect(send.indexOf('PrepareRequest(HttpClient, request,')).toBeLessThan(send.indexOf('HttpClient.SendAsync('));
    expect(send.indexOf('HttpClient.SendAsync(')).toBeLessThan(send.indexOf('ProcessResponse(HttpClient, response);'));
  });

  test('the settings hook runs last on every derived options instance', () => {
    expect(base).toMatch(/UpdateJsonSerializerSettings\(options\);\n {8}return options;/);
  });
});

describe('XML docs (C15)', () => {
  const doc = createDoc(
    {
      '/pets/{id}': {
        get: {
          tags: ['Pets'],
          operationId: 'getPet',
          summary: 'Get a pet',
          description: 'Reads one pet.\nIncludes <details>.',
          parameters: [
            {name: 'id', in: 'path', required: true, description: 'The pet id', schema: {type: 'string'}},
            {name: 'verbose', in: 'query', schema: {type: 'boolean'}},
          ],
          responses: {'200': {description: 'The pet', content: {'application/json': {schema: {type: 'string'}}}}},
        },
      },
      '/pets': {get: {tags: ['Pets'], operationId: 'listPets', description: 'Every pet', responses: {'204': {description: 'Done'}}}},
    },
    {tags: [{name: 'Pets', description: 'Pet operations'}]},
  );
  const client = generateCsharpCode(doc, config).get('PetsClient.cs')!;

  test('summary, then the description as remarks, every parameter and the success description as returns', () => {
    expect(client).toContain(
      [
        '    /// <summary>',
        '    /// Get a pet',
        '    /// </summary>',
        '    /// <remarks>',
        '    /// Reads one pet.',
        '    /// Includes &lt;details&gt;.',
        '    /// </remarks>',
        '    /// <param name="id">The pet id</param>',
        "    /// <param name=\"verbose\">The query parameter 'verbose'.</param>",
        '    /// <param name="cancellationToken">A token that cancels the request.</param>',
        '    /// <returns>The pet</returns>',
      ].join('\n'),
    );
  });

  test('a description alone is the summary, and nothing is documented that the spec does not describe', () => {
    const list = client.slice(client.indexOf('    /// Every pet') - 20, client.indexOf('ListPetsAsync('));
    expect(list).toContain('    /// <summary>\n    /// Every pet\n    /// </summary>\n');
    expect(list).not.toContain('<param');
    expect(list).not.toContain('<returns>');
  });

  test('the client class carries the tag description', () => {
    expect(client).toContain('/// <summary>\n/// Pet operations\n/// </summary>\npublic sealed partial class PetsClient');
  });
});
