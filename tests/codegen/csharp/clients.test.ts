import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import type {OpenAPIV3} from 'openapi-types';
import {parseOpenApiSpec} from '../../../src/parser/index.js';
import {generateCsharpCode} from '../../../src/codegen/csharp/index.js';
import {generateCsharpClients} from '../../../src/codegen/csharp/clients.js';
import {generateCsharpMethod, resolveCsharpMethodName} from '../../../src/codegen/csharp/method.js';
import {resolveContentType} from '../../../src/codegen/csharp/content-types.js';
import {getQueryArrayJoin} from '../../../src/codegen/csharp/params.js';
import {createCsharpContext} from '../../../src/codegen/csharp/type-map.js';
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
  const arrayParam = (style?: string, explode?: boolean): OpenAPIV3.ParameterObject =>
    ({name: 'ids', in: 'query', schema: {type: 'array', items: {type: 'string'}}, style, explode}) as OpenAPIV3.ParameterObject;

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
    const scalar = {name: 'q', in: 'query', schema: {type: 'string'}} as OpenAPIV3.ParameterObject;
    expect(getQueryArrayJoin(scalar, 'op')).toBeNull();
  });

  test('an OAS 3.1 type-array-form schema ("type: [\'array\', \'null\']") is recognized as an array', () => {
    // Regression coverage: a bare `schema.type === 'array'` comparison misses this
    // form entirely, so `getQueryArrayJoin` used to fall through the "not an array"
    // short-circuit and return null even for a non-default style like pipeDelimited.
    const param = {
      name: 'ids',
      in: 'query',
      style: 'pipeDelimited',
      schema: {type: ['array', 'null'], items: {type: 'string'}},
    } as OpenAPIV3.ParameterObject;
    expect(getQueryArrayJoin(param, 'op')).toBe('|');
  });
});

describe('method: resolveCsharpMethodName', () => {
  test('a real operationId is PascalCased and gets the Async suffix, regardless of its own casing', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'list_pets', responses: {'200': {description: 'OK'}}}}});
    expect(resolveCsharpMethodName(soleOperation(doc))).toBe('ListPetsAsync');
  });

  test('missing operationId falls back to the last path segment, PascalCased', () => {
    const doc = createDoc({'/api/Dalux/GetMeters': {get: {responses: {'200': {description: 'OK'}}}}});
    expect(resolveCsharpMethodName(soleOperation(doc))).toBe('GetMetersAsync');
  });

  test('a template-only path falls back to the method+slug template, sanitized', () => {
    // lastPathSegment("/{id}") is null (the only segment is a template param), so this
    // falls all the way through to templateFallbackName("get", "/{id}") = "get__id_",
    // which sanitizeIdentifier PascalCases into "GetId".
    const doc = createDoc({'/{id}': {get: {responses: {'200': {description: 'OK'}}}}});
    expect(resolveCsharpMethodName(soleOperation(doc))).toBe('GetIdAsync');
  });
});

describe('method: generateCsharpMethod', () => {
  const ctxFor = (doc: OpenAPIV3.Document) => createCsharpContext(doc);

  test('bodyless 204 returns plain Task, not Task<T>', () => {
    const doc = createDoc({'/pets/{id}': {delete: {operationId: 'deletePet', parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}], responses: {'204': {description: 'No Content'}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('public async Task DeletePetAsync(int id, CancellationToken cancellationToken = default)');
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
    // path, required header, required cookie, required query, body, optional query, optional header, cancellationToken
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
    expect(code).toContain('EnsureSuccessAsync<Err>(response, cancellationToken)');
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
    expect(code).toMatch(/EnsureSuccessAsync\(response, cancellationToken\)/);
    expect(code).not.toContain('EnsureSuccessAsync<');
  });

  test('an operation with no error responses declared still gets plain error handling', () => {
    const doc = createDoc({'/pets': {get: {operationId: 'listPets', responses: {'200': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('EnsureSuccessAsync(response, cancellationToken)');
  });

  test('a binary response returns Task<FileResponse> and sends with ResponseHeadersRead, without disposing the response', () => {
    const doc = createDoc({'/files/{id}': {get: {operationId: 'downloadFile', parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}], responses: {'200': {description: 'OK', content: {'application/pdf': {schema: {type: 'string', format: 'binary'}}}}}}}});
    const code = generateCsharpMethod(soleOperation(doc), ctxFor(doc));
    expect(code).toContain('Task<FileResponse> DownloadFileAsync');
    expect(code).toContain('HttpCompletionOption.ResponseHeadersRead');
    expect(code).not.toContain('using var response');
    expect(code).toContain('return ReadFileResponse(response);');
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
    // "required: true" only means the argument is always passed; "nullable: true" is
    // an independent axis. A naive "required -> no null guard needed" rule would emit
    // `AppendQueryParam(query, "count", count?.ToString())` where `count` is a plain
    // (non-nullable) `int` parameter unless nullability is threaded through separately
    // — `?.` on a non-nullable value type is a C# compile error.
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
    expect(code).toContain('AppendQueryParam(query, "count", count?.ToString());');
  });

  test('a required query parameter with an inline enum schema emits the enum and its JsonConverter exactly once', () => {
    // Regression test: `paramType(p)` used to be called a second time inside
    // `paramNullable` for every *required* parameter (the `!p.required` short-circuit
    // only skipped it for optional ones), and each call re-resolved the schema via
    // `schemaToCsharpType`, which pushes a fresh, undeduplicated entry onto
    // `ctx.inlineEnums` for an inline enum. Two pushes -> the enum declaration and its
    // JsonConverter class both got emitted twice into the same file, a C# CS0101/CS0111
    // redefinition error. Presence alone ("toContain") would have passed while broken —
    // only an occurrence count catches the duplication.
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;

    expect((content.match(/public enum ListPetsAsyncStatus\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsAsyncStatusJsonConverter\b/g) ?? []).length).toBe(1);
    expect((content.match(/public override ListPetsAsyncStatus Read\(/g) ?? []).length).toBe(1);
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;

    expect((content.match(/public enum ListPetsAsyncXPriority\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsAsyncXPriorityJsonConverter\b/g) ?? []).length).toBe(1);
  });

  test('an optional parameter with an inline enum schema still emits exactly once (the pre-existing short-circuit path)', () => {
    // The optional case never doubled up (`!p.required` short-circuits before the second
    // `paramType(p)` call), but keep it under test so the resolve-once refactor can't
    // silently break the path that was already correct.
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;

    expect((content.match(/public enum ListPetsAsyncStatus\b/g) ?? []).length).toBe(1);
    expect((content.match(/class ListPetsAsyncStatusJsonConverter\b/g) ?? []).length).toBe(1);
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
    expect(code).toContain('Task UploadFileAsync(Stream file,');
    expect(code).toContain('new MultipartFormDataContent()');
  });

  describe('OAS 3.1 type-array-form ("type: [\'array\', \'null\']") parameters (bug fix regression coverage)', () => {
    // A bare `schema.type === 'array'` comparison in params.ts's isArraySchema missed
    // this form entirely, so it fell through to the scalar `.ToString()` path — which
    // compiles (List<T> has a ToString()) but emits the CLR collection's own
    // ToString() (e.g. "System.Collections.Generic.List`1[System.String]") into the
    // wire value instead of a real serialized list. Silently wrong at runtime, not a
    // compile error, so only asserting the exact emitted expression (not just
    // "doesn't throw") would have caught it.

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
      expect(code).toContain('AppendQueryParams(query, "ids", ids?.Select(x => x?.ToString() ?? string.Empty));');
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
        'AppendQueryParam(query, "ids", (ids is null ? null : string.Join(",", ids.Select(x => x?.ToString() ?? string.Empty))));',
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
        'if (ids is not null) request.Headers.TryAddWithoutValidation("ids", string.Join(",", ids.Select(x => x?.ToString() ?? string.Empty)));',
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
        'if (ids is not null) cookieParts.Add($"ids={string.Join(",", ids.Select(x => x?.ToString() ?? string.Empty))}");',
      );
    });

    test('a $ref-typed array query parameter schema is also recognized as an array, not just an inline one', () => {
      // walkOperations resolves a $ref *parameter object*, but not a $ref living at
      // param.schema — method.ts must resolveIfRef it before params.ts's isArraySchema
      // check runs, or a named array schema reused across query params would silently
      // fall back to the scalar .ToString() path.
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
      expect(code).toContain('AppendQueryParams(query, "ids", ids?.Select(x => x?.ToString() ?? string.Empty));');
      expect(code).not.toContain('ids?.ToString()');
    });
  });
});

describe('walkOperations: $ref parameters (bug fix regression coverage)', () => {
  // Path-item-level $ref path parameter + operation-level $ref query parameter —
  // the exact shape that used to vanish silently (see src/codegen/operations.ts).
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
    expect(code).toContain('var path = $"/widgets/{widgetId}";'); // interpolated, not the literal template
  });

  test('an operation-level $ref query parameter is serialized', () => {
    const doc = docWithRefParams();
    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('bool? includeArchived');
    expect(code).toContain('AppendQueryParam(query, "includeArchived", includeArchived?.ToString());');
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
    // Deduped to one entry, not both concatenated.
    expect(ops[0]!.parameters.length).toBe(1);
    // The operation-level schema (integer) wins over the path-item-level one (string).
    expect(ops[0]!.parameters[0]!.schema).toEqual({type: 'integer'});

    const code = generateCsharpMethod(soleOperation(doc), createCsharpContext(doc));
    expect(code).toContain('GetWidgetAsync(int id'); // integer, from the operation-level override — not string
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
    expect(code).toContain('request.Content = JsonContent.Create(body, options: JsonOptions);');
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
    expect(code).toContain('UploadWidgetFileAsync(int id, Stream file,');
    expect(code).toContain('new MultipartFormDataContent()');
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
    expect(code).toContain('UploadWidgetAvatarAsync(int id, Stream body');
    expect(code).toContain('request.Content = new StreamContent(body);');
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
    expect(code).toContain('Task<Widget> GetWidgetAsync');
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
    expect(code).toContain('EnsureSuccessAsync<Err>(response, cancellationToken)');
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
    expect(files.get('PetsClient.cs')).toContain('public sealed class PetsClient : BaseClient');
  });

  test('honors the Api client suffix', () => {
    const doc = createDoc({'/pets': {get: {tags: ['Pets'], operationId: 'listPets', responses: {'200': {description: 'OK'}}}}});
    const files = generateCsharpClients(doc, {...defaultConfig, clientSuffix: 'Api'});
    expect(files.has('PetsApi.cs')).toBe(true);
    expect(files.get('PetsApi.cs')).toContain('public sealed class PetsApi : BaseClient');
  });

  test('an inline (unnamed) request body object is synthesized as {MethodAsync}Body and emitted in the same client file', () => {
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;
    expect(content).toContain('CreateThingAsyncBody body');
    expect(content).toContain('public sealed class CreateThingAsyncBody');
    expect(content).toMatch(/required string Name \{ get; init; \}/);
  });

  test('an inline (unnamed) response body object is synthesized as {MethodAsync}Response', () => {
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;
    expect(content).toContain('Task<GetThingAsyncResponse> GetThingAsync');
    expect(content).toContain('public sealed class GetThingAsyncResponse');
    expect(content).toMatch(/required string Status \{ get; init; \}/);
  });

  test('a client file carrying a synthesized inline type imports System.Text.Json.Serialization', () => {
    // A synthesized inline DTO emits [JsonPropertyName]/[JsonExtensionData] attributes
    // (and a synthesized inline string enum would emit a JsonConverter<T>) — all of
    // which live in System.Text.Json.Serialization. Types.cs already imports it for
    // exactly the same reason; {Tag}Client.cs files didn't need it before they could
    // carry a synthesized type, so this is a string-level regression guard for that gap
    // (dotnet build is the real gate, via test:smoke:csharp, but that needs a local SDK).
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
    const files = generateCsharpClients(doc, defaultConfig);
    const content = files.get('DefaultClient.cs')!;
    expect(content).toContain('public sealed class CreateThingAsyncBody');
    expect(content).toContain('using System.Text.Json.Serialization;');
  });

  test('a client file with no synthesized inline type still imports System.Text.Json.Serialization (unconditional, per the design note)', () => {
    const doc = createDoc({'/pets': {get: {tags: ['Pets'], operationId: 'listPets', responses: {'200': {description: 'OK'}}}}});
    const files = generateCsharpClients(doc, defaultConfig);
    expect(files.get('PetsClient.cs')).toContain('using System.Text.Json.Serialization;');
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
    expect(widgets).toContain('Task<FileResponse> DownloadWidgetPhotoAsync');
    expect(widgets).toContain('Task<string> GetWidgetReadmeAsync');
    expect(widgets).toContain('Task UploadWidgetAvatarAsync'); // 204 -> bodyless
    expect(widgets).toContain('Task<PagedResult<Widget>> ListWidgetsAsync'); // generic instantiation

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

  // JsonSerializer.Deserialize<T> genuinely returns null for an empty body or a literal
  // JSON `null`. Which reader is emitted is what decides whether that null is a contract
  // violation or a legitimate value — it must follow the schema, not a blanket `!`.

  test('a non-nullable response schema reads through ReadJsonAsync, which rejects a null body', () => {
    const doc = specDoc({$ref: '#/components/schemas/Widget'});
    const content = generateCsharpClients(doc, {namespace: 'Test.Api'}).get('WidgetsClient.cs')!;
    expect(content).toContain('await ReadJsonAsync<Widget>(response, cancellationToken)');
    expect(content).not.toContain('ReadJsonOrDefaultAsync');
  });

  test('a nullable response schema reads through ReadJsonOrDefaultAsync, which permits a null body', () => {
    const doc = specDoc({oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Widget'}]});
    const content = generateCsharpClients(doc, {namespace: 'Test.Api'}).get('WidgetsClient.cs')!;
    expect(content).toContain('await ReadJsonOrDefaultAsync<Widget>(response, cancellationToken)');
  });
});
