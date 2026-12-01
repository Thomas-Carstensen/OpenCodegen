import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import type {OpenAPIV3} from 'openapi-types';
import {parseOpenApiSpec} from '../../../src/parser/index.js';
import {createCsharpContext, generateCsharpBase, generateCsharpClients, generateCsharpCode, generateCsharpMethod} from '../../helpers/generators.js';
import {resolveCsharpMethodName, RESERVED_METHOD_NAMES} from '../../../src/codegen/csharp/method.js';
import {resolveContentType} from '../../../src/codegen/content-types.js';
import type {RawParameter} from '../../../src/codegen/operations.js';
import {getQueryArrayJoin} from '../../../src/codegen/csharp/params.js';
import {walkOperations, type RawOperation} from '../../../src/codegen/operations.js';
import type {CSharpCodegenConfig} from '../../../src/config/schema.js';

const fixturesDir = join(import.meta.dir, '../../fixtures');

const createDoc = (paths: OpenAPIV3.PathsObject, schemas: Record<string, OpenAPIV3.SchemaObject> = {}): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths,
    components: {schemas},
  }) as unknown as OpenAPIV3.Document;

/** Parse a doc's first (only) operation into a RawOperation, for method.ts unit tests. */
const soleOperation = (doc: OpenAPIV3.Document): RawOperation => {
  const ops = walkOperations(doc);
  expect(ops.length).toBe(1);
  return ops[0]!;
};

const defaultConfig: CSharpCodegenConfig = {namespace: 'Test.Api'};

describe('content-types: resolveContentType', () => {
  test('precedence: JSON is chosen over a co-declared binary type', () => {
    const resolved = resolveContentType(
      {
        'application/octet-stream': {schema: {type: 'string', format: 'binary'}},
        'application/json': {schema: {type: 'string'}},
      },
      'op',
      'response',
    );
    expect(resolved?.family).toBe('json');
  });

  test('a +json suffix is recognized as JSON, not binary', () => {
    const resolved = resolveContentType({'application/vnd.api+json': {schema: {type: 'string'}}}, 'op', 'response');
    expect(resolved?.family).toBe('json');
  });

  test('an unrecognized content type falls into the binary catch-all', () => {
    const resolved = resolveContentType({'application/pdf': {schema: {type: 'string', format: 'binary'}}}, 'op', 'response');
    expect(resolved?.family).toBe('binary');
  });

  test('returns null when no content is declared', () => {
    expect(resolveContentType(undefined, 'op', 'request')).toBeNull();
  });

  test('rejects application/x-www-form-urlencoded, naming the operation', () => {
    expect(() =>
      resolveContentType({'application/x-www-form-urlencoded': {schema: {type: 'object'}}}, 'createThing', 'request'),
    ).toThrow(/createThing/);
  });

  test('rejects text/event-stream, naming the operation', () => {
    expect(() => resolveContentType({'text/event-stream': {schema: {type: 'string'}}}, 'streamThings', 'response')).toThrow(
      /streamThings/,
    );
  });

  test('rejects a text/* request body, naming the operation', () => {
    expect(() => resolveContentType({'text/plain': {schema: {type: 'string'}}}, 'createNote', 'request')).toThrow(
      /createNote/,
    );
  });

  test('a text/* response is fine', () => {
    const resolved = resolveContentType({'text/plain': {schema: {type: 'string'}}}, 'op', 'response');
    expect(resolved?.family).toBe('text');
  });

  test('rejects multipart/form-data as a response, naming the operation', () => {
    expect(() =>
      resolveContentType({'multipart/form-data': {schema: {type: 'object'}}}, 'downloadForm', 'response'),
    ).toThrow(/downloadForm/);
  });

  test('multipart/form-data is fine as a request', () => {
    const resolved = resolveContentType({'multipart/form-data': {schema: {type: 'object'}}}, 'op', 'request');
    expect(resolved?.family).toBe('multipart');
  });
});

describe('params: getQueryArrayJoin', () => {
  const arraySchema: OpenAPIV3.SchemaObject = {type: 'array', items: {type: 'string'}};
  const arrayParam = (style?: string, explode?: boolean): RawParameter =>
    ({name: 'ids', in: 'query', schema: arraySchema, resolvedSchema: arraySchema, style, explode}) as RawParameter;

  test('default (form + explode:true) needs no pre-join', () => {
    expect(getQueryArrayJoin(arrayParam(), 'op')).toBeNull();
  });

  test('form + explode:false joins with a comma', () => {
    expect(getQueryArrayJoin(arrayParam('form', false), 'op')).toBe(',');
  });

  test('spaceDelimited joins with a space', () => {
    expect(getQueryArrayJoin(arrayParam('spaceDelimited'), 'op')).toBe(' ');
  });

  test('pipeDelimited joins with a pipe', () => {
    expect(getQueryArrayJoin(arrayParam('pipeDelimited'), 'op')).toBe('|');
  });

  test('deepObject throws, naming the operation', () => {
    expect(() => getQueryArrayJoin(arrayParam('deepObject'), 'listThings')).toThrow(/listThings/);
  });

  test('a non-array parameter never needs a join', () => {
    const scalar: RawParameter = {name: 'q', in: 'query', schema: {type: 'string'}, resolvedSchema: {type: 'string'}};
    expect(getQueryArrayJoin(scalar, 'op')).toBeNull();
  });

  test('an OAS 3.1 type-array-form schema ("type: [\'array\', \'null\']") is recognized as an array', () => {
    // Regression: a bare `schema.type === 'array'` check missed this form.
    const schema = {type: ['array', 'null'], items: {type: 'string'}} as unknown as OpenAPIV3.SchemaObject;
    const param: RawParameter = {name: 'ids', in: 'query', style: 'pipeDelimited', schema, resolvedSchema: schema};
    expect(getQueryArrayJoin(param, 'op')).toBe('|');
  });
});

describe('method: resolveCsharpMethodName', () => {
  const methodNameOf = (doc: OpenAPIV3.Document): string => {
    const op = soleOperation(doc);
    return resolveCsharpMethodName(op, op.operationId);
  };

  test('a real operationId is PascalCased and gets the Async suffix, regardless of its own casing', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'list_pets', responses: {'200': {description: 'OK'}}}}});
    expect(methodNameOf(doc)).toBe('ListPetsAsync');
  });

  test('missing operationId falls back to the last path segment, PascalCased', () => {
    const doc = createDoc({'/api/Dalux/GetMeters': {get: {responses: {'200': {description: 'OK'}}}}});
    expect(methodNameOf(doc)).toBe('GetMetersAsync');
  });

  test('a template-only path falls back to the method+slug template, sanitized', () => {
    // lastPathSegment("/{id}") is null, so this falls through to templateFallbackName("get", "/{id}") = "get__id_", PascalCased.
    const doc = createDoc({'/{id}': {get: {responses: {'200': {description: 'OK'}}}}});
    expect(methodNameOf(doc)).toBe('GetIdAsync');
  });
});

describe('method: generateCsharpMethod', () => {
  const ctxFor = (doc: OpenAPIV3.Document) => createCsharpContext(doc);

  test('bodyless 204 returns plain Task, not Task<T>', () => {
    const doc = createDoc({'/pets/{id}': {delete: {operationId: 'deletePet', parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}], responses: {'204': {description: 'No Content'}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('public async global::System.Threading.Tasks.Task DeletePetAsync(int id, global::System.Threading.CancellationToken cancellationToken = default)');
    expect(code).not.toContain('return');
  });

  test('flattened parameter order: path, required header, required cookie, required query, body, then optional groups', () => {
    const doc = createDoc({
      '/widgets/{id}': {
        post: {
          operationId: 'updateWidget',
          parameters: [
            {name: 'q', in: 'query', required: false, schema: {type: 'string'}},
            {name: 'h2', in: 'header', required: false, schema: {type: 'string'}},
            {name: 'id', in: 'path', required: true, schema: {type: 'integer'}},
            {name: 'h1', in: 'header', required: true, schema: {type: 'string'}},
            {name: 'c1', in: 'cookie', required: true, schema: {type: 'string'}},
            {name: 'q1', in: 'query', required: true, schema: {type: 'string'}},
          ],
          requestBody: {required: true, content: {'application/json': {schema: {type: 'string'}}}},
          responses: {'200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}}},
        },
      },
    });
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    const sigMatch = code.match(/UpdateWidgetAsync\(([^)]*)\)/);
    expect(sigMatch).not.toBeNull();
    const params = sigMatch![1]!.split(',').map((p) => p.trim());
    expect(params[0]).toContain('id');
    expect(params[1]).toContain('h1');
    expect(params[2]).toContain('c1');
    expect(params[3]).toContain('q1');
    expect(params[4]).toContain('body');
    expect(params[5]).toContain('q =');
    expect(params[6]).toContain('h2 =');
    expect(params[7]).toContain('cancellationToken');
  });

  test('an operation whose error responses all reference one schema throws ApiException<TError>', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}},
              '404': {description: 'Not found', content: {'application/json': {schema: {$ref: '#/components/schemas/Err'}}}},
              '500': {description: 'Error', content: {'application/json': {schema: {$ref: '#/components/schemas/Err'}}}},
            },
          },
        },
      },
      {Err: {type: 'object', properties: {message: {type: 'string'}}}},
    );
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain(
      'EnsureSuccessAsync<Err>(response, static x => x switch { 404 => "Not found", 500 => "Error", _ => null }, cancellationToken)',
    );
  });

  test('mixed error schemas fall back to plain ApiException', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}},
              '404': {description: 'Not found', content: {'application/json': {schema: {$ref: '#/components/schemas/A'}}}},
              '500': {description: 'Error', content: {'application/json': {schema: {$ref: '#/components/schemas/B'}}}},
            },
          },
        },
      },
      {A: {type: 'object'}, B: {type: 'object'}},
    );
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('EnsureSuccessAsync(response, static x => x switch { 404 => "Not found", 500 => "Error", _ => null }, cancellationToken)');
    expect(code).not.toContain('EnsureSuccessAsync<');
  });

  test('an operation with no error responses declared still gets plain error handling', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'listPets', responses: {'200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('EnsureSuccessAsync(response, null, cancellationToken)');
  });

  test('a binary response returns Task<FileResponse> and sends with ResponseHeadersRead, without disposing the response', () => {
    const doc = createDoc({'/files/{id}': {get: {operationId: 'downloadFile', parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}], responses: {'200': {description: 'OK', content: {'application/pdf': {schema: {type: 'string', format: 'binary'}}}}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('global::System.Threading.Tasks.Task<FileResponse> DownloadFileAsync');
    expect(code).toContain('global::System.Net.Http.HttpCompletionOption.ResponseHeadersRead');
    expect(code).not.toContain('using var response');
    expect(code).toContain('return await ReadFileResponseAsync(response, cancellationToken).ConfigureAwait(false);');
  });

  test('a non-default query array style is pre-joined at codegen time', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'listPets', parameters: [{name: 'tags', in: 'query', required: true, style: 'pipeDelimited', schema: {type: 'array', items: {type: 'string'}}} as OpenAPIV3.ParameterObject], responses: {'200': {description: 'OK'}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('string.Join("|"');
  });

  test('deepObject query style throws at codegen time, naming the method', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'listPets', parameters: [{name: 'filter', in: 'query', required: true, style: 'deepObject', schema: {type: 'array', items: {type: 'string'}}} as OpenAPIV3.ParameterObject], responses: {'200': {description: 'OK'}}}}});
    expect(() => generateCsharpMethod(soleOperation(doc), ctxFor(doc))).toThrow(/ListPetsAsync/);
  });

  test('a nested object inside a multipart field is rejected at codegen time, naming the operation', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          operationId: 'uploadThing',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    meta: {type: 'object', properties: {a: {type: 'string'}}},
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    expect(() => generateCsharpMethod(soleOperation(doc), ctxFor(doc))).toThrow(/UploadThingAsync/);
  });

  test('a required-but-nullable query parameter guards its append with a null check instead of using "?." on a value type', () => {
    // "required" and "nullable" are independent axes; naively treating required as never-null would emit `?.` on a non-nullable value type, a C# compile error.
    const doc = createDoc({
      '/pets': {
        get: {
          operationId: 'listPets',
          parameters: [{name: 'count', in: 'query', required: true, schema: {type: 'integer', nullable: true}} as OpenAPIV3.ParameterObject],
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('int? count,');
    expect(code).toContain('AppendQueryParam(query, "count", count?.ToString(global::System.Globalization.CultureInfo.InvariantCulture));');
  });

  test('a required query parameter with an inline enum schema emits the enum and its JsonConverter exactly once', () => {
    // Regression: required params used to resolve the schema twice, double-emitting the enum+converter (CS0101/CS0111). Needs an occurrence count, not just toContain.
    const doc = createDoc({
      '/pets': {
        get: {
          operationId: 'listPets',
          parameters: [
            {name: 'status', in: 'query', required: true, schema: {type: 'string', enum: ['active', 'inactive']}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const content = generateCsharpCode(doc, defaultConfig).get('Types.cs')!;

    expect((content.match(/public enum ListPetsStatus\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsStatusJsonConverter\b/g) ?? []).length).toBe(1);
    expect((content.match(/public override ListPetsStatus Read\(/g) ?? []).length).toBe(1);
  });

  test('a required header parameter with an inline enum schema also emits exactly once', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          operationId: 'listPets',
          parameters: [
            {name: 'X-Priority', in: 'header', required: true, schema: {type: 'string', enum: ['low', 'high']}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const content = generateCsharpCode(doc, defaultConfig).get('Types.cs')!;

    expect((content.match(/public enum ListPetsXPriority\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsXPriorityJsonConverter\b/g) ?? []).length).toBe(1);
  });

  test('an optional parameter with an inline enum schema still emits exactly once (the pre-existing short-circuit path)', () => {
    // Kept under test so the resolve-once refactor can't regress the path that was already correct.
    const doc = createDoc({
      '/pets': {
        get: {
          operationId: 'listPets',
          parameters: [
            {name: 'status', in: 'query', required: false, schema: {type: 'string', enum: ['active', 'inactive']}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const content = generateCsharpCode(doc, defaultConfig).get('Types.cs')!;

    expect((content.match(/public enum ListPetsStatus\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsStatusJsonConverter\b/g) ?? []).length).toBe(1);
  });

  test('a multipart file field becomes a Stream parameter', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {type: 'object', required: ['file'], properties: {file: {type: 'string', format: 'binary'}}},
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('global::System.Threading.Tasks.Task UploadFileAsync(global::System.IO.Stream file,');
    expect(code).toContain('new global::System.Net.Http.MultipartFormDataContent()');
  });

  describe('OAS 3.1 type-array-form ("type: [\'array\', \'null\']") parameters (bug fix regression coverage)', () => {
    // A missed type-array-array check falls through to the scalar `.ToString()` path, which compiles but emits the CLR collection's own ToString() into the wire value instead of a serialized list — silently wrong at runtime, so exact-expression assertions matter here, not just "doesn't throw".

    test('a query parameter with the default style/explode appends each item, not .ToString()', () => {
      const doc = createDoc({
        '/pets': {
          get: {
            operationId: 'listPets',
            parameters: [
              {name: 'ids', in: 'query', required: false, schema: {type: ['array', 'null'], items: {type: 'string'}}} as OpenAPIV3.ParameterObject,
            ],
            responses: {'200': {description: 'OK'}},
          },
        },
      });
      const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
      expect(code).toContain('AppendQueryParams(query, "ids", ids);');
      expect(code).not.toContain('ids?.ToString()');
      expect(code).not.toContain('ids.ToString()');
    });

    test('a query parameter with a non-default style/explode is pre-joined at codegen time, not .ToString()', () => {
      const doc = createDoc({
        '/pets': {
          get: {
            operationId: 'listPets',
            parameters: [
              {
                name: 'ids',
                in: 'query',
                required: true,
                style: 'form',
                explode: false,
                schema: {type: ['array', 'null'], items: {type: 'string'}},
              } as OpenAPIV3.ParameterObject,
            ],
            responses: {'200': {description: 'OK'}},
          },
        },
      });
      const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
      expect(code).toContain(
        'AppendQueryParam(query, "ids", (ids is null ? null : string.Join(",", ids)));',
      );
    });

    test('a header parameter comma-joins its array value, not .ToString()', () => {
      const doc = createDoc({
        '/pets': {
          get: {
            operationId: 'listPets',
            parameters: [
              {name: 'ids', in: 'header', required: false, schema: {type: ['array', 'null'], items: {type: 'string'}}} as OpenAPIV3.ParameterObject,
            ],
            responses: {'200': {description: 'OK'}},
          },
        },
      });
      const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
      expect(code).toContain(
        'if (ids is not null) request.Headers.TryAddWithoutValidation("ids", string.Join(",", ids));',
      );
    });

    test('a cookie parameter comma-joins its array value, not .ToString()', () => {
      const doc = createDoc({
        '/pets': {
          get: {
            operationId: 'listPets',
            parameters: [
              {name: 'ids', in: 'cookie', required: false, schema: {type: ['array', 'null'], items: {type: 'string'}}} as OpenAPIV3.ParameterObject,
            ],
            responses: {'200': {description: 'OK'}},
          },
        },
      });
      const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
      expect(code).toContain(
        'if (ids is not null) cookieParts.Add("ids=" + global::System.Uri.EscapeDataString(string.Join(",", ids)));',
      );
    });

    test('a $ref-typed array query parameter schema is also recognized as an array, not just an inline one', () => {
      // method.ts must resolveIfRef param.schema before the isArraySchema check, or a named array schema falls back to the scalar .ToString() path.
      const doc = createDoc(
        {
          '/pets': {
            get: {
              operationId: 'listPets',
              parameters: [{name: 'ids', in: 'query', required: false, schema: {$ref: '#/components/schemas/IdsArray'}} as OpenAPIV3.ParameterObject],
              responses: {'200': {description: 'OK'}},
            },
          },
        },
        {IdsArray: {type: 'array', items: {type: 'string'}}},
      );
      const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
      expect(code).toContain('AppendQueryParams(query, "ids", ids);');
      expect(code).not.toContain('ids?.ToString()');
    });
  });
});

describe('walkOperations: $ref parameters (bug fix regression coverage)', () => {
  // Path-item-level + operation-level $ref parameters used to vanish silently (see src/codegen/operations.ts).
  const docWithRefParams = (): OpenAPIV3.Document =>
    ({
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{widgetId}': {
          parameters: [{$ref: '#/components/parameters/widgetId'}],
          get: {
            operationId: 'getWidget',
            parameters: [{$ref: '#/components/parameters/includeArchived'}],
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {
        schemas: {},
        parameters: {
          widgetId: {name: 'widgetId', in: 'path', required: true, schema: {type: 'integer'}},
          includeArchived: {name: 'includeArchived', in: 'query', required: false, schema: {type: 'boolean'}},
        },
      },
    }) as unknown as OpenAPIV3.Document;

  test('a path-item-level $ref path parameter appears in the method signature and is interpolated into the path', () => {
    const doc = docWithRefParams();
    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('GetWidgetAsync(int widgetId');
    expect(code).toContain('var path = "/widgets/" + global::System.Uri.EscapeDataString(widgetId.ToString(global::System.Globalization.CultureInfo.InvariantCulture));');
  });

  test('an operation-level $ref query parameter is serialized', () => {
    const doc = docWithRefParams();
    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('bool? includeArchived');
    expect(code).toContain('AppendQueryParam(query, "includeArchived", (includeArchived is null ? null : (includeArchived.Value ? "true" : "false")));');
  });

  test('an operation-level parameter overrides a path-item-level one with the same name and in', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}': {
          parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string'}}],
          get: {
            operationId: 'getWidget',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    const ops = walkOperations(doc);
    expect(ops.length).toBe(1);
    expect(ops[0]!.parameters.length).toBe(1);
    expect(ops[0]!.parameters[0]!.schema).toEqual({type: 'integer'});

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('GetWidgetAsync(int id');
  });

  test('an unresolvable $ref parameter throws, naming the ref', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}': {
          get: {
            operationId: 'getWidget',
            parameters: [{$ref: '#/components/parameters/doesNotExist'}],
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => walkOperations(doc)).toThrow(/doesNotExist/);
  });
});

describe('walkOperations: $ref request bodies (bug fix regression coverage)', () => {
  const docWithRefJsonBody = (): OpenAPIV3.Document =>
    ({
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {
          post: {
            operationId: 'createWidget',
            requestBody: {$ref: '#/components/requestBodies/WidgetBody'},
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      components: {
        schemas: {Widget: {type: 'object', properties: {name: {type: 'string'}}}},
        requestBodies: {
          WidgetBody: {required: true, content: {'application/json': {schema: {$ref: '#/components/schemas/Widget'}}}},
        },
      },
    }) as unknown as OpenAPIV3.Document;

  test('a $ref JSON request body produces a body parameter of the right type and is sent as JsonContent', () => {
    const doc = docWithRefJsonBody();
    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('CreateWidgetAsync(Widget body');
    expect(code).toContain('request.Content = global::System.Net.Http.Json.JsonContent.Create(body, options: JsonOptions);');
  });

  test('a $ref multipart request body produces the flattened field parameters and is sent as MultipartFormDataContent', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}/files': {
          post: {
            operationId: 'uploadWidgetFile',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            requestBody: {$ref: '#/components/requestBodies/UploadBody'},
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      components: {
        schemas: {},
        requestBodies: {
          UploadBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {type: 'object', required: ['file'], properties: {file: {type: 'string', format: 'binary'}}},
              },
            },
          },
        },
      },
    } as unknown as OpenAPIV3.Document;

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('UploadWidgetFileAsync(int id, global::System.IO.Stream file,');
    expect(code).toContain('new global::System.Net.Http.MultipartFormDataContent()');
    expect(code).toContain('request.Content = form;');
  });

  test('a $ref binary (application/octet-stream) request body produces a Stream body parameter and is sent as StreamContent', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}/avatar': {
          post: {
            operationId: 'uploadWidgetAvatar',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            requestBody: {$ref: '#/components/requestBodies/AvatarBody'},
            responses: {'204': {description: 'No Content'}},
          },
        },
      },
      components: {
        schemas: {},
        requestBodies: {
          AvatarBody: {required: true, content: {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}},
        },
      },
    } as unknown as OpenAPIV3.Document;

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('UploadWidgetAvatarAsync(int id, global::System.IO.Stream body');
    expect(code).toContain(
      'request.Content = new global::System.Net.Http.StreamContent(body) { Headers = { ContentType = ' +
        'global::System.Net.Http.Headers.MediaTypeHeaderValue.Parse("application/octet-stream") } };',
    );
  });

  const bodyMethod = (contentType: string, schema: OpenAPIV3.SchemaObject): string => {
    const doc = createDoc({
      '/w': {post: {operationId: 'send', requestBody: {required: true, content: {[contentType]: {schema}}}, responses: {'204': {description: 'OK'}}}},
    });
    return generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
  };

  test('a JSON body declared with another JSON type is sent with that type, plain JSON keeps the default', () => {
    expect(bodyMethod('application/json-patch+json', {type: 'array', items: {type: 'string'}})).toContain(
      'global::System.Net.Http.Json.JsonContent.Create(body, global::System.Net.Http.Headers.MediaTypeHeaderValue.Parse("application/json-patch+json"), JsonOptions)',
    );
    expect(bodyMethod('application/json; charset=utf-8', {type: 'string'})).toContain('global::System.Net.Http.Json.JsonContent.Create(body, options: JsonOptions)');
  });

  test('a binary body declared with a wildcard type sets no content type', () => {
    expect(bodyMethod('image/*', {type: 'string', format: 'binary'})).toContain('request.Content = new global::System.Net.Http.StreamContent(body);');
  });

  test('an unresolvable $ref request body throws', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {
          post: {
            operationId: 'createWidget',
            requestBody: {$ref: '#/components/requestBodies/DoesNotExist'},
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => walkOperations(doc)).toThrow(/DoesNotExist/);
  });
});

describe('walkOperations / method: $ref responses and $ref path items (bug fix regression coverage)', () => {
  test('a $ref success response resolves to the typed Task<T>, not a plain Task', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}': {
          get: {
            operationId: 'getWidget',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            responses: {'200': {$ref: '#/components/responses/WidgetResponse'}},
          },
        },
      },
      components: {
        schemas: {Widget: {type: 'object', properties: {name: {type: 'string'}}}},
        responses: {
          WidgetResponse: {description: 'OK', content: {'application/json': {schema: {$ref: '#/components/schemas/Widget'}}}},
        },
      },
    } as unknown as OpenAPIV3.Document;

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('global::System.Threading.Tasks.Task<Widget> GetWidgetAsync');
    expect(code).toContain('return await ReadJsonAsync<Widget>(response, cancellationToken).ConfigureAwait(false);');
  });

  test('$ref error responses that all target the same schema still yield ApiException<TError>', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {
          get: {
            operationId: 'listWidgets',
            responses: {
              '200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}},
              '404': {$ref: '#/components/responses/ErrorResponse'},
              '500': {$ref: '#/components/responses/ErrorResponse'},
            },
          },
        },
      },
      components: {
        schemas: {Err: {type: 'object', properties: {message: {type: 'string'}}}},
        responses: {
          ErrorResponse: {description: 'Error', content: {'application/json': {schema: {$ref: '#/components/schemas/Err'}}}},
        },
      },
    } as unknown as OpenAPIV3.Document;

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('EnsureSuccessAsync<Err>(response, static x => x switch { 404 => "Error", 500 => "Error", _ => null }, cancellationToken)');
  });

  test('a $ref path item contributes its operations', () => {
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {$ref: '#/components/pathItems/WidgetsPathItem'},
      },
      components: {
        schemas: {},
        pathItems: {
          WidgetsPathItem: {
            get: {operationId: 'listWidgets', responses: {'200': {description: 'OK'}}},
          },
        },
      },
    } as unknown as OpenAPIV3.Document;

    const ops = walkOperations(doc);
    expect(ops.length).toBe(1);
    expect(ops[0]!.operationId).toBe('listWidgets');
    expect(ops[0]!.path).toBe('/widgets');
  });
});

describe('generateCsharpClients', () => {
  test('one file per tag, named {Tag}Client.cs', () => {
    const doc = createDoc({
      '/pets': {get: {tags: ['Pets'], operationId: 'listPets', responses: {'200': {description: 'OK'}}}},
      '/orders': {get: {tags: ['Orders'], operationId: 'listOrders', responses: {'200': {description: 'OK'}}}},
    });
    const files = generateCsharpClients(doc, defaultConfig);
    expect(files.has('PetsClient.cs')).toBe(true);
    expect(files.has('OrdersClient.cs')).toBe(true);
    expect(files.get('PetsClient.cs')).toContain('public sealed partial class PetsClient : BaseClient');
  });

  test('honors the Api client suffix', () => {
    const doc = createDoc({'/pets': {get: {tags: ['Pets'], operationId: 'listPets', responses: {'200': {description: 'OK'}}}}});
    const files = generateCsharpClients(doc, {...defaultConfig, clientSuffix: 'Api'});
    expect(files.has('PetsApi.cs')).toBe(true);
    expect(files.get('PetsApi.cs')).toContain('public sealed partial class PetsApi : BaseClient');
  });

  test('an inline (unnamed) request body object is synthesized as {Method}Body, without Async, and declared in Types.cs', () => {
    const doc = createDoc({
      '/things': {
        post: {
          operationId: 'createThing',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {type: 'object', required: ['name'], properties: {name: {type: 'string'}}},
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const files = generateCsharpCode(doc, defaultConfig);
    const client = files.get('DefaultClient.cs')!;
    const types = files.get('Types.cs')!;
    expect(client).toContain('CreateThingBody body');
    expect(client).not.toContain('class CreateThingBody');
    expect(types).toContain('public sealed partial class CreateThingBody');
    expect(types).toMatch(/required string Name \{ get; init; \}/);
  });

  test('an inline (unnamed) response body object is synthesized as {Method}Response', () => {
    const doc = createDoc({
      '/things/{id}': {
        get: {
          operationId: 'getThing',
          parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {type: 'object', required: ['status'], properties: {status: {type: 'string'}}},
                },
              },
            },
          },
        },
      },
    });
    const files = generateCsharpCode(doc, defaultConfig);
    expect(files.get('DefaultClient.cs')!).toContain('global::System.Threading.Tasks.Task<GetThingResponse> GetThingAsync');
    expect(files.get('Types.cs')!).toContain('public sealed partial class GetThingResponse');
    expect(files.get('Types.cs')!).toMatch(/required string Status \{ get; init; \}/);
  });

  test('a client file holds the client class alone, with no using directive', () => {
    const doc = createDoc({
      '/things': {
        post: {
          operationId: 'createThing',
          requestBody: {
            required: true,
            content: {'application/json': {schema: {type: 'object', properties: {name: {type: 'string'}}}}},
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    const content = generateCsharpCode(doc, defaultConfig).get('DefaultClient.cs')!;
    expect(content.match(/^public .*(?:class|record|enum) \w+/gm)).toEqual(['public sealed partial class DefaultClient']);
    expect(content).not.toMatch(/^using /m);
  });
});

describe('generateCsharpCode (end-to-end against the fixture spec)', () => {
  test('produces Types.cs, BaseClient.cs, and one {Tag}Client.cs per tag', async () => {
    const doc = (await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'))) as OpenAPIV3.Document;
    const files = generateCsharpCode(doc, {namespace: 'Contoso.Api.Client'});

    expect(files.has('Types.cs')).toBe(true);
    expect(files.has('BaseClient.cs')).toBe(true);
    expect(files.has('WidgetsClient.cs')).toBe(true);
    expect(files.has('MetersClient.cs')).toBe(true);
    expect(files.has('DefaultClient.cs')).toBe(true);

    const widgets = files.get('WidgetsClient.cs')!;
    expect(widgets).toContain('EnsureSuccessAsync<ApiError>'); // getWidget: uniform error schema
    expect(widgets).toContain('global::System.Threading.Tasks.Task<FileResponse> DownloadWidgetPhotoAsync');
    expect(widgets).toContain('global::System.Threading.Tasks.Task<string> GetWidgetReadmeAsync');
    expect(widgets).toContain('Task UploadWidgetAvatarAsync'); // 204 -> bodyless
    expect(widgets).toContain('global::System.Threading.Tasks.Task<PagedResult<Widget>> ListWidgetsAsync'); // generic instantiation

    const meters = files.get('MetersClient.cs')!;
    expect(meters).toContain('GetMetersAsync'); // missing operationId fallback

    // Mixed error schemas on createWidget -> plain ApiException (no <TError> for that method)
    const createWidgetMethod = widgets.slice(widgets.indexOf('CreateWidgetAsync'));
    const nextMethodStart = createWidgetMethod.indexOf('\n\n    ', 10);
    const createWidgetBody = nextMethodStart === -1 ? createWidgetMethod : createWidgetMethod.slice(0, nextMethodStart);
    expect(createWidgetBody).not.toContain('EnsureSuccessAsync<');
  });
});

describe('null response bodies', () => {
  // Which reader is emitted decides whether a null body is a contract violation or a legitimate value — it must follow the schema, not a blanket `!`.
  const specDoc = (responseSchema: unknown) =>
    ({
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widget': {
          get: {
            tags: ['widgets'],
            operationId: 'getWidget',
            responses: {
              '200': {description: 'OK', content: {'application/json': {schema: responseSchema}}},
            },
          },
        },
      },
      components: {schemas: {Widget: {type: 'object', properties: {id: {type: 'integer'}}}}},
    }) as unknown as OpenAPIV3.Document;

  test('a non-nullable response schema reads through ReadJsonAsync, which rejects a null body', () => {
    const doc = specDoc({$ref: '#/components/schemas/Widget'});
    const content = generateCsharpClients(doc, {namespace: 'Test.Api'}).get('WidgetsClient.cs')!;
    expect(content).toContain('await ReadJsonAsync<Widget>(response, cancellationToken)');
    expect(content).not.toContain('ReadJsonOrDefaultAsync');
  });

  test('a nullable response schema reads through ReadJsonOrDefaultAsync, which permits a null body', () => {
    const doc = specDoc({oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Widget'}]});
    const content = generateCsharpClients(doc, {namespace: 'Test.Api'}).get('WidgetsClient.cs')!;
    expect(content).toContain('await ReadJsonOrDefaultAsync<Widget?>(response, cancellationToken)');
  });
});

describe('wire serialization is culture-invariant', () => {
  const doc = (schema: unknown, name = 'value') =>
    ({
      openapi: '3.0.3',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/x': {
          get: {
            tags: ['t'],
            operationId: 'getX',
            parameters: [{name, in: 'query', required: true, schema}],
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {schemas: {}},
    }) as unknown as OpenAPIV3.Document;

  const clientFor = (schema: unknown, name?: string) =>
    generateCsharpClients(doc(schema, name), {namespace: 'Test.Api'}).get('TClient.cs')!;

  // A bare .ToString() uses CurrentCulture: on da-DK a double renders as "1,5" and a
  // DateTimeOffset as "22-08-2026 12:00:00 +02:00", which the server rejects or misparses.

  test('numbers use InvariantCulture', () => {
    expect(clientFor({type: 'number', format: 'double'})).toContain('value.ToString(global::System.Globalization.CultureInfo.InvariantCulture)');
  });

  test('date-time uses the ISO-8601 round-trip format', () => {
    expect(clientFor({type: 'string', format: 'date-time'})).toContain('value.ToString("O", global::System.Globalization.CultureInfo.InvariantCulture)');
  });

  test('date uses yyyy-MM-dd', () => {
    expect(clientFor({type: 'string', format: 'date'})).toContain('value.ToString("yyyy-MM-dd", global::System.Globalization.CultureInfo.InvariantCulture)');
  });

  test('uuid renders as the "D" format, and a nullable one is unwrapped before it is formatted', () => {
    const required = clientFor({type: 'string', format: 'uuid'});
    const nullable = clientFor({type: 'string', format: 'uuid', nullable: true});

    expect(required).toContain('global::System.Guid value');
    expect(required).toContain('value.ToString("D")');
    expect(nullable).toContain('global::System.Guid? value');
    expect(nullable).toContain('value?.ToString("D")');
  });

  test('format: guid, as NSwag writes it, is a Guid on the wire too', () => {
    const client = clientFor({type: 'string', format: 'guid'});

    expect(client).toContain('global::System.Guid value');
    expect(client).toContain('value.ToString("D")');
  });

  test('booleans lower-case to JSON true/false rather than .NET True/False', () => {
    expect(clientFor({type: 'boolean'})).toContain('(value ? "true" : "false")');
  });

  test('a string value is sent as it is, with no .ToString()', () => {
    expect(clientFor({type: 'string'})).not.toContain('.ToString()');
  });
});

describe('binary responses and BaseAddress prefixes', () => {
  const binaryDoc = {
    openapi: '3.0.3',
    info: {title: 'Test', version: '1.0.0'},
    paths: {
      '/file': {
        get: {
          tags: ['t'],
          operationId: 'download',
          responses: {'200': {description: 'OK', content: {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}}},
        },
      },
    },
    components: {schemas: {}},
  } as unknown as OpenAPIV3.Document;

  test('a binary response disposes the HttpResponseMessage when EnsureSuccessAsync throws', () => {
    // `response` is intentionally not `using` (FileResponse takes ownership), but ownership
    // only transfers on success — without this the pooled connection leaks on every error.
    const content = generateCsharpClients(binaryDoc, {namespace: 'Test.Api'}).get('TClient.cs')!;
    expect(content).toContain('response.Dispose();');
    expect(content).toContain('throw;');
  });

  test('requests resolve through BuildUri so a BaseAddress path prefix survives', () => {
    const content = generateCsharpClients(binaryDoc, {namespace: 'Test.Api'}).get('TClient.cs')!;
    expect(content).toContain('new global::System.Net.Http.HttpRequestMessage(global::System.Net.Http.HttpMethod.Get, BuildUri(path))');
  });
});

describe('content-type classification', () => {
  const withContent = (content: Record<string, unknown>) =>
    ({
      openapi: '3.0.3',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/x': {
          post: {
            tags: ['t'],
            operationId: 'transmit',
            requestBody: {required: true, content},
            responses: {'200': {description: 'OK', content}},
          },
        },
      },
      components: {schemas: {Widget: {type: 'object', properties: {id: {type: 'integer'}}}}},
    }) as unknown as OpenAPIV3.Document;

  test('a media type carrying parameters is still classified as JSON', () => {
    // `application/json; charset=utf-8` is legal; matching the raw key sent it to the binary
    // catch-all, generating FileResponse for what is really a typed JSON body.
    const content = generateCsharpClients(
      withContent({'application/json; charset=utf-8': {schema: {$ref: '#/components/schemas/Widget'}}}),
      {namespace: 'Test.Api'},
    ).get('TClient.cs')!;

    expect(content).toContain('global::System.Threading.Tasks.Task<Widget>');
    expect(content).not.toContain('FileResponse');
  });

  test('an unsupported entry alongside a supported one does not abort generation', () => {
    // ASP.NET [FromForm] endpoints declare multipart/form-data AND x-www-form-urlencoded;
    // rejecting before precedence aborted a request body that multipart can express.
    // Request body only — multipart as a *response* is a separate, legitimate rejection.
    const doc = {
      openapi: '3.0.3',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/x': {
          post: {
            tags: ['t'],
            operationId: 'transmit',
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {schema: {type: 'object', properties: {file: {type: 'string', format: 'binary'}}}},
                'application/x-www-form-urlencoded': {schema: {type: 'object', properties: {file: {type: 'string'}}}},
              },
            },
            responses: {'204': {description: 'No Content'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => generateCsharpClients(doc, {namespace: 'Test.Api'})).not.toThrow();
  });

  test('text/event-stream is still rejected rather than matching the text/* branch', () => {
    const doc = withContent({'text/event-stream': {schema: {type: 'string'}}});
    expect(() => generateCsharpClients(doc, {namespace: 'Test.Api'})).toThrow(/SSE|event-stream/);
  });
});

describe('reserved output file names', () => {
  test('a tag that would overwrite BaseClient.cs throws instead of silently replacing it', () => {
    const doc = {
      openapi: '3.0.3',
      info: {title: 'Test', version: '1.0.0'},
      paths: {'/x': {get: {tags: ['Base'], operationId: 'getX', responses: {'200': {description: 'OK'}}}}},
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => generateCsharpCode(doc, {namespace: 'Test.Api'})).toThrow(
      "Tag 'Base' becomes the type name 'BaseClient', which the generated code declares or relies on.",
    );
  });
});

describe('wire formatting of parameters', () => {
  const methodFor = (
    parameters: unknown[],
    schemas: Record<string, OpenAPIV3.SchemaObject> = {},
    path = '/things',
  ): string => {
    const doc = createDoc(
      {[path]: {get: {operationId: 'op', parameters: parameters as OpenAPIV3.ParameterObject[], responses: {'204': {description: 'OK'}}}}},
      schemas,
    );
    return generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
  };

  const statusEnum: OpenAPIV3.SchemaObject = {type: 'string', enum: ['active', 'on-hold']};
  const levelEnum = {type: 'integer', enum: [10, 20], 'x-enum-varnames': ['Low', 'High']} as OpenAPIV3.SchemaObject;

  test('a string enum parameter sends its declared wire string through the enum converter, never the member name', () => {
    const code = methodFor([{name: 'status', in: 'query', required: true, schema: {$ref: '#/components/schemas/Status'}}], {Status: statusEnum});
    expect(code).toContain('AppendQueryParam(query, "status", StatusJsonConverter.ToWire(status));');
  });

  test('an integer enum parameter sends its integer value, not the member name or the obsolete Enum.ToString(IFormatProvider)', () => {
    const code = methodFor([{name: 'level', in: 'query', required: true, schema: {$ref: '#/components/schemas/Level'}}], {Level: levelEnum});
    expect(code).toContain('AppendQueryParam(query, "level", ((int)level).ToString(global::System.Globalization.CultureInfo.InvariantCulture));');
    expect(code).not.toContain('level.ToString(');
  });

  test('an optional enum parameter unwraps the Nullable<T> instead of calling members on it', () => {
    const code = methodFor([{name: 'level', in: 'query', required: false, schema: {$ref: '#/components/schemas/Level'}}], {Level: levelEnum});
    expect(code).toContain('(level is null ? null : ((int)level.Value).ToString(global::System.Globalization.CultureInfo.InvariantCulture))');
  });

  test('an inline enum parameter uses the converter of the enum synthesized for it', () => {
    const code = methodFor([{name: 'kind', in: 'query', required: true, schema: {type: 'string', enum: ['a-b', 'c']}}]);
    expect(code).toContain('OpKindJsonConverter.ToWire(kind)');
  });

  test('enum array items render per element through the same converter', () => {
    const code = methodFor([{name: 'statuses', in: 'query', required: true, schema: {type: 'array', items: {$ref: '#/components/schemas/Status'}}}], {Status: statusEnum});
    expect(code).toContain('AppendQueryParams(query, "statuses", global::System.Linq.Enumerable.Select(statuses, x => StatusJsonConverter.ToWire(x)));');
  });

  test('a value-type array item is stringified without ?. (CS0023), a nullable one with it', () => {
    const plain = methodFor([{name: 'ids', in: 'query', required: true, schema: {type: 'array', items: {type: 'integer'}}}]);
    expect(plain).toContain('global::System.Linq.Enumerable.Select(ids, x => x.ToString(global::System.Globalization.CultureInfo.InvariantCulture))');
    expect(plain).not.toContain('x?.');

    const nullable = methodFor([{name: 'ids', in: 'query', required: true, schema: {type: 'array', items: {type: ['integer', 'null']}}}]);
    expect(nullable).toContain('global::System.Linq.Enumerable.Select(ids, x => x?.ToString(global::System.Globalization.CultureInfo.InvariantCulture) ?? string.Empty)');
  });

  test('an omitted optional any-JSON query parameter is null, so it is left out rather than sent as name=', () => {
    const code = methodFor([{name: 'filter', in: 'query', required: false, schema: {}}]);
    expect(code).toContain(
      'AppendQueryParam(query, "filter", (filter is null ? null : global::System.Convert.ToString(filter, global::System.Globalization.CultureInfo.InvariantCulture)));',
    );
  });

  test('a nullable value-type header is unwrapped with .Value after its null guard', () => {
    const code = methodFor([{name: 'X-Count', in: 'header', required: false, schema: {type: 'integer'}}]);
    expect(code).toContain('if (xCount is not null) request.Headers.TryAddWithoutValidation("X-Count", xCount.Value.ToString(global::System.Globalization.CultureInfo.InvariantCulture));');
  });

  test('a cookie value is percent-encoded and its name is a string literal, not interpolated', () => {
    const code = methodFor([{name: 'a"{b}', in: 'cookie', required: true, schema: {type: 'string'}}]);
    expect(code).toContain('cookieParts.Add("a\\"{b}=" + global::System.Uri.EscapeDataString(');
    expect(code).not.toContain('cookieParts.Add($');
  });

  test('every local a method body declares is in RESERVED_METHOD_NAMES', async () => {
    // Guards the "clash is impossible" claim: a new local added to a method body without
    // updating the reserved set would let a spec parameter of that name break the build.
    const doc = (await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'))) as OpenAPIV3.Document;
    const ctx = createCsharpContext(doc);
    const declared = new Set<string>();
    for (const op of walkOperations(doc)) {
      const code = generateCsharpMethod(op, ctx);
      // A lambda parameter starts with a letter; the arms of a status switch (`404 =>`, `_ =>`) declare nothing.
      for (const m of code.matchAll(/(?:\bvar|\busing var) (\w+) =|foreach \(var (\w+) in|\b([A-Za-z]\w*) =>/g)) {
        declared.add((m[1] ?? m[2] ?? m[3])!);
      }
    }
    expect(declared.size).toBeGreaterThan(0);
    for (const name of declared) expect(RESERVED_METHOD_NAMES.has(name)).toBe(true);
  });

  test('a parameter named like a generated local or an earlier parameter is renamed, others keep their name', () => {
    const code = methodFor(
      [
        {name: 'id', in: 'path', required: true, schema: {type: 'integer'}},
        {name: 'Id', in: 'query', required: true, schema: {type: 'integer'}},
        {name: 'query', in: 'query', required: false, schema: {type: 'string'}},
        {name: 'cancellationToken', in: 'query', required: false, schema: {type: 'string'}},
        {name: 'limit', in: 'query', required: false, schema: {type: 'integer'}},
      ],
      {},
      '/things/{id}',
    );
    expect(code).toContain('(int id, int idParam, string? queryParam = null, string? cancellationTokenParam = null, int? limit = null, global::System.Threading.CancellationToken cancellationToken = default)');
  });
});

describe('path templates', () => {
  const methodFor = (path: string, parameters: unknown[]): string => {
    const doc = createDoc({[path]: {get: {operationId: 'op', parameters: parameters as OpenAPIV3.ParameterObject[], responses: {'204': {description: 'OK'}}}}});
    return generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
  };

  test('a path value is percent-encoded as one unit, so it cannot change the URL structure', () => {
    const code = methodFor('/files/{name}', [{name: 'name', in: 'path', required: true, schema: {type: 'string'}}]);
    expect(code).toContain('var path = "/files/" + global::System.Uri.EscapeDataString(name);');
  });

  test('an array path value is encoded item by item and joined with a literal comma', () => {
    const code = methodFor('/t/{ids}', [{name: 'ids', in: 'path', required: true, schema: {type: 'array', items: {type: 'string'}}}]);
    expect(code).toContain('var path = "/t/" + string.Join(",", global::System.Linq.Enumerable.Select(ids, x => global::System.Uri.EscapeDataString(x)));');
  });

  test('every occurrence of a repeated path parameter is replaced', () => {
    const code = methodFor('/a/{id}/b/{id}', [{name: 'id', in: 'path', required: true, schema: {type: 'string'}}]);
    expect(code).toContain('var path = "/a/" + global::System.Uri.EscapeDataString(id) + "/b/" + global::System.Uri.EscapeDataString(id);');
  });

  test('a non-string path value is formatted culture-invariantly before it is encoded', () => {
    const code = methodFor('/m/{v}', [{name: 'v', in: 'path', required: true, schema: {type: 'number', format: 'double'}}]);
    expect(code).toContain('global::System.Uri.EscapeDataString(v.ToString(global::System.Globalization.CultureInfo.InvariantCulture))');
  });

  test('literal path text is escaped as C# string content', () => {
    const code = methodFor('/a"b\\c', []);
    expect(code).toContain('var path = "/a\\"b\\\\c";');
  });

  test('a template variable with no declared path parameter throws, naming the operation', () => {
    expect(() => methodFor('/a/{missing}', [])).toThrow(/GET \/a\/\{missing\}.*'missing'/);
  });
});

describe('operationId naming: the {Tag}_ prefix stripped', () => {
  const clientFor = (operations: Array<{id?: string; tags?: string[]; path?: string}>, tag = 'AuditLog') =>
    generateCsharpClients(
      createDoc(
        Object.fromEntries(
          operations.map((op, i) => [
            op.path ?? `/x${i}`,
            {get: {tags: op.tags ?? [tag], operationId: op.id, responses: {'200': {description: 'OK'}}}},
          ]),
        ),
      ),
      defaultConfig,
    );

  test('Controller_Action gives ActionAsync, the tag compared case-insensitively', () => {
    const content = clientFor([{id: 'AuditLog_Query'}, {id: 'auditlog_Export'}]).get('AuditLogClient.cs')!;
    expect(content).toContain(' QueryAsync(');
    expect(content).toContain(' ExportAsync(');
  });

  test('nothing is stripped when nothing would remain, or when the prefix is another tag', () => {
    const content = clientFor([{id: 'AuditLog_', path: '/a'}, {id: 'Other_Query', path: '/b'}]).get('AuditLogClient.cs')!;
    expect(content).toContain(' AuditLogAsync(');
    expect(content).toContain(' OtherQueryAsync(');
  });

  test('an untagged operation is not stripped, even when its id starts with the default client tag', () => {
    const content = clientFor([{id: 'default_Query', tags: []}]).get('DefaultClient.cs')!;
    expect(content).toContain(' DefaultQueryAsync(');
  });

  test('an operation with two tags is named for the client it is generated in', () => {
    const files = clientFor([{id: 'Pets_List', tags: ['Pets', 'Admin']}]);
    expect(files.get('PetsClient.cs')!).toContain(' ListAsync(');
    expect(files.get('AdminClient.cs')!).toContain(' PetsListAsync(');
  });

  test('two ids that collide only once stripped keep their full names', () => {
    const content = clientFor([
      {id: 'AuditLog_Query', path: '/a'},
      {id: 'query', path: '/b'},
    ]).get('AuditLogClient.cs')!;
    expect(content).toContain(' AuditLogQueryAsync(');
    expect(content).toContain(' QueryAsync(');
  });

  test('two ids that collide in full too throw, naming both operations and the name', () => {
    expect(() =>
      clientFor([
        {id: 'query', path: '/a'},
        {id: 'Query', path: '/b'},
      ]),
    ).toThrow(/GET \/a.*GET \/b.*'QueryAsync'/);
  });

  const inlineBodyPost = (operationId: string | undefined, tags: string[], field: string) => ({
    post: {
      tags,
      operationId,
      requestBody: {
        required: true,
        content: {'application/json': {schema: {type: 'object' as const, properties: {[field]: {type: 'string' as const}}}}},
      },
      responses: {'200': {description: 'OK'}},
    },
  });

  test('two clients sharing an action name each keep their own inline body type', () => {
    const files = generateCsharpCode(
      createDoc({
        '/orders': inlineBodyPost('Orders_Create', ['Orders'], 'orderNo'),
        '/invoices': inlineBodyPost('Invoices_Create', ['Invoices'], 'invoiceNo'),
      }),
      defaultConfig,
    );
    const types = files.get('Types.cs')!;
    expect(files.get('OrdersClient.cs')!).toContain(' CreateAsync(OrdersCreateBody body');
    expect(files.get('InvoicesClient.cs')!).toContain(' CreateAsync(InvoicesCreateBody body');
    expect(types).toMatch(/class OrdersCreateBody\s*\{[^}]*public string\? OrderNo/);
    expect(types).toMatch(/class InvoicesCreateBody\s*\{[^}]*public string\? InvoiceNo/);
  });

  test('an operation with two tags and an inline body declares the type once', () => {
    const files = generateCsharpCode(createDoc({'/orders': inlineBodyPost('Orders_Create', ['Orders', 'Admin'], 'orderNo')}), defaultConfig);
    const declarations = [...files.values()].join('\n').match(/class OrdersCreateBody\b/g);
    expect(declarations).toHaveLength(1);
    expect(files.get('AdminClient.cs')!).toContain(' OrdersCreateAsync(OrdersCreateBody body');
  });

  test('two clients whose fallback names match each get their own inline type, suffixed in path order', () => {
    const doc = createDoc({
      '/orders/create': inlineBodyPost(undefined, ['Orders'], 'orderNo'),
      '/invoices/create': inlineBodyPost(undefined, ['Invoices'], 'invoiceNo'),
    });
    const files = generateCsharpClients(doc, defaultConfig);
    expect(files.get('InvoicesClient.cs')!).toContain(' CreateAsync(CreateBody body');
    expect(files.get('OrdersClient.cs')!).toContain(' CreateAsync(CreateBody2 body');
  });
});

describe('duplicate method names within one client', () => {
  test('two operations falling back to the same path segment throw, naming both operations and the name', () => {
    const doc = createDoc({
      '/pets': {
        get: {tags: ['Pets'], responses: {'200': {description: 'OK'}}},
        post: {tags: ['Pets'], responses: {'200': {description: 'OK'}}},
      },
    });
    expect(() => generateCsharpClients(doc, defaultConfig)).toThrow(/GET \/pets.*POST \/pets.*'PetsAsync'.*operationId/);
  });

  test('the same name in different clients is fine', () => {
    const doc = createDoc({
      '/pets': {get: {tags: ['Pets'], responses: {'200': {description: 'OK'}}}},
      '/users/pets': {get: {tags: ['Users'], responses: {'200': {description: 'OK'}}}},
    });
    expect(() => generateCsharpClients(doc, defaultConfig)).not.toThrow();
  });
});

describe('generated BaseClient runtime behaviour (text assertions on the emitted C#)', () => {
  const base = generateCsharpBase({namespace: 'Test.Api'});

  test('an empty body reads as default for a nullable response and throws for a non-nullable one', () => {
    const orDefault = base.slice(base.indexOf('Task<T?> ReadJsonOrDefaultAsync<T>'), base.indexOf('ReadTextAsync'));
    expect(orDefault).toContain('bytes.Length == 0 ? default');
    const strict = base.slice(base.indexOf('Task<T> ReadJsonAsync<T>'), base.indexOf('Task<T?> ReadJsonOrDefaultAsync<T>'));
    expect(strict).toContain('the response body was empty, but the response is declared non-nullable');
    expect(strict).toContain('the response body was JSON null, but the response is declared non-nullable');
    expect(strict).not.toContain('throw new global::System.Text.Json.JsonException');
  });

  test('ReadBodyAs reads an empty, blank, non-JSON or discriminator-less body as default instead of throwing', () => {
    const readBodyAs = base.slice(base.indexOf('public T? ReadBodyAs<T>'), base.indexOf('public class ApiException<TError>'));
    expect(readBodyAs).toContain('if (string.IsNullOrWhiteSpace(ResponseBody)) return default;');
    expect(readBodyAs).toContain(
      'when (exception is global::System.Text.Json.JsonException or global::System.NotSupportedException)',
    );
  });

  test('a typed error body that cannot be read still throws the ApiException for the HTTP error', () => {
    const typed = base.slice(base.indexOf('Task EnsureSuccessAsync<TError>'));
    expect(typed).toContain(
      'when (exception is global::System.Text.Json.JsonException or global::System.NotSupportedException)',
    );
    expect(typed).toContain('throw new ApiException<TError>(');
  });

  test('a body System.Text.Json cannot place, a NotSupportedException included, becomes an ApiException', () => {
    const deserialize = base.slice(base.indexOf('private T? DeserializeResponse<T>'), base.indexOf('ReadTextAsync'));
    expect(deserialize).toContain(
      'when (exception is global::System.Text.Json.JsonException or global::System.NotSupportedException)',
    );
  });

  test('the file response is read asynchronously and disposes the response when that fails', () => {
    const fileRead = base.slice(base.indexOf('ReadFileResponseAsync'));
    expect(fileRead).toContain('ReadAsStreamAsync(cancellationToken)');
    expect(fileRead).toContain('response.Dispose();');
    expect(base).not.toContain('ReadAsStream()');
  });
});

describe('client file names', () => {
  test.each([
    ['pets', 'Pets'],
    ['user-profile', 'user_profile'],
  ])('throws, naming both tags, when %p and %p map to one file', (first, second) => {
    const doc = createDoc({
      '/a': {get: {tags: [first], operationId: 'a', responses: {'204': {description: 'OK'}}}},
      '/b': {get: {tags: [second], operationId: 'b', responses: {'204': {description: 'OK'}}}},
    });

    expect(() => generateCsharpClients(doc, defaultConfig)).toThrow(`'${first}' and '${second}'`);
  });

  test('two tags whose files differ only in case throw, since they are one file on a case-insensitive file system', () => {
    const doc = createDoc({
      '/a': {get: {tags: ['PetStore'], operationId: 'a', responses: {'204': {description: 'OK'}}}},
      '/b': {get: {tags: ['Petstore'], operationId: 'b', responses: {'204': {description: 'OK'}}}},
    });

    expect(() => generateCsharpClients(doc, defaultConfig)).toThrow(
      "The client of the tag 'PetStore' and the client of the tag 'Petstore' are written to the files " +
        "'PetStoreClient.cs' and 'PetstoreClient.cs', one file on a case-insensitive file system",
    );
  });

  test('an explicit empty tags list is untagged, like an absent one', () => {
    const doc = createDoc({'/x': {get: {tags: [], operationId: 'x', responses: {'204': {description: 'OK'}}}}});

    expect([...generateCsharpClients(doc, defaultConfig).keys()]).toEqual(['DefaultClient.cs']);
  });
});

describe('error content types and 3.1 nullable multipart fields', () => {
  test.each(['application/json; charset=utf-8', 'Application/JSON', 'application/problem+json'])(
    'error content type %p still yields the typed ApiException<TError>',
    (contentType) => {
      const doc = createDoc(
        {
          '/pets': {
            get: {
              operationId: 'listPets',
              responses: {
                '200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}},
                '404': {description: 'Nope', content: {[contentType]: {schema: {$ref: '#/components/schemas/Err'}}}},
              },
            },
          },
        },
        {Err: {type: 'object', properties: {message: {type: 'string'}}}},
      );

      expect(generateCsharpMethod(soleOperation(doc), createCsharpContext(doc))).toContain('EnsureSuccessAsync<Err>(');
    },
  );

  test('a type: [array, null] multipart field is a list, and an array of nested objects is rejected', () => {
    const multipart = (properties: Record<string, unknown>) =>
      createDoc({
        '/up': {
          post: {
            operationId: 'upload',
            requestBody: {content: {'multipart/form-data': {schema: {type: 'object', properties}}}},
            responses: {'204': {description: 'OK'}},
          },
        },
      });

    const ok = multipart({tags: {type: ['array', 'null'], items: {type: 'string'}}});
    expect(generateCsharpMethod(soleOperation(ok), createCsharpContext(ok))).toContain('global::System.Collections.Generic.List<string>? tags = null');

    const nested = multipart({rows: {type: ['array', 'null'], items: {type: 'object', properties: {a: {type: 'string'}}}}});
    expect(() => generateCsharpMethod(soleOperation(nested), createCsharpContext(nested))).toThrow('array of nested objects');
  });
});

describe('the request a method sends', () => {
  const methodOf = (operation: Partial<OpenAPIV3.OperationObject>, path = '/files/{id}'): string => {
    const doc = createDoc({[path]: {post: {operationId: 'send', responses: {'204': {description: 'OK'}}, ...operation}}});
    return generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
  };
  const idParam = {name: 'id', in: 'path', required: true, schema: {type: 'string'}} satisfies OpenAPIV3.ParameterObject;
  const binaryBody = {required: true, content: {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}} satisfies OpenAPIV3.RequestBodyObject;

  test('Accept lists the JSON types when JSON is declared beside XML (S5), and is not sent with no response content', () => {
    const json = methodOf({
      parameters: [idParam],
      responses: {'200': {description: 'OK', content: {'application/xml': {schema: {type: 'string'}}, 'application/json': {schema: {type: 'string'}}}}},
    });
    expect(json).toContain('request.Headers.TryAddWithoutValidation("Accept", "application/json");');
    expect(methodOf({parameters: [idParam]})).not.toContain('"Accept"');
  });

  test('a Content-* header goes to the body once it is set, and an object header that declares nothing is a string (C4, S6)', () => {
    const code = methodOf({
      parameters: [
        idParam,
        {name: 'Content-Disposition', in: 'header', required: true, schema: {type: 'object'}},
        {name: 'content-range', in: 'header', schema: {type: 'object'}},
      ],
      requestBody: binaryBody,
    });
    expect(code).toContain('string contentDisposition, global::System.IO.Stream body, string? contentRange = null');
    expect(code).toContain('AddContentHeader(request, "Content-Disposition", contentDisposition);');
    expect(code).toContain('if (contentRange is not null) AddContentHeader(request, "content-range", contentRange);');
    expect(code.indexOf('request.Content = ')).toBeLessThan(code.indexOf('AddContentHeader('));
    expect(code).not.toContain('request.Headers.TryAddWithoutValidation("Content-');
  });

  test('a Content-* header on an operation without a body stops generation, naming the operation and the header', () => {
    expect(() => methodOf({parameters: [idParam, {name: 'Content-Range', in: 'header', schema: {type: 'string'}}]})).toThrow(
      "Operation 'SendAsync' declares the header 'Content-Range'",
    );
  });

  test('an object parameter with properties stops generation, naming the operation and the parameter (S6)', () => {
    const objectQuery = {name: 'filter', in: 'query', schema: {type: 'object', properties: {a: {type: 'string'}}}};
    expect(() => methodOf({parameters: [idParam, objectQuery]})).toThrow("Operation 'SendAsync': the query parameter 'filter' is an object");
  });

  test('a string path value must be neither null nor empty, any other nullable one not null (C18)', () => {
    expect(methodOf({parameters: [idParam]})).toContain('global::System.ArgumentException.ThrowIfNullOrEmpty(id);');
    const nullableInt = methodOf({parameters: [{name: 'id', in: 'path', required: true, schema: {type: ['integer', 'null']}}]});
    expect(nullableInt).toContain('global::System.ArgumentNullException.ThrowIfNull(id);');
    const plainInt = methodOf({parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}]});
    expect(plainInt).not.toContain('ThrowIf');
  });

  test('the error descriptions map explicit codes, then their range, then default (C14)', () => {
    const code = methodOf({
      parameters: [idParam],
      responses: {
        '204': {description: 'OK'},
        default: {description: 'Anything else'},
        '4XX': {description: 'Client "error"'},
        '404': {description: 'Not found'},
        '500': {description: ''},
      },
    });
    expect(code).toContain(
      'EnsureSuccessAsync(response, static x => x switch { 404 => "Not found", >= 400 and <= 499 => "Client \\"error\\"", _ => "Anything else" }, cancellationToken)',
    );
  });
});
