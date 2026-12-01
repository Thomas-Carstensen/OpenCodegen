import {describe, test, expect, beforeAll, afterAll, afterEach} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';
import type {CodegenConfig, OpenCodegenConfig} from '../../src/config/schema.js';

// Generates a client from a small inline spec through the real write path, imports it and drives it against a stubbed
// fetch: how a response is read by its content type, what an empty body returns, what `nullableType: 'undefined'` does
// to a parsed null, and what an error's message carries. Generated text cannot show any of this running.

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const spec: OpenAPIV3.Document = {
  openapi: '3.0.3',
  info: {title: 'Runtime', version: '1'},
  paths: {
    '/sheet': {get: {tags: ['things'], operationId: 'getSheet', responses: {'200': {description: 'OK', content: {[XLSX]: {schema: {type: 'string', format: 'binary'}}}}}}},
    '/note': {get: {tags: ['things'], operationId: 'getNote', responses: {'200': {description: 'OK', content: {'text/plain': {schema: {type: 'string'}}}}}}},
    '/upload': {
      post: {
        tags: ['things'],
        operationId: 'upload',
        requestBody: {required: true, content: {'application/octet-stream': {schema: {type: 'string', format: 'binary'}}}},
        responses: {'204': {description: 'OK'}},
      },
    },
    '/search': {
      get: {
        tags: ['things'],
        operationId: 'search',
        parameters: [
          {name: 'q', in: 'query', schema: {type: 'string'}},
          {name: 'ids', in: 'query', schema: {type: 'array', items: {type: 'integer'}}},
        ],
        responses: {'204': {description: 'OK'}},
      },
    },
    '/ping': {get: {tags: ['things'], operationId: 'ping', responses: {'200': {description: 'OK'}}}},
    '/image': {
      post: {
        tags: ['things'],
        operationId: 'uploadImage',
        requestBody: {required: true, content: {'image/*': {schema: {type: 'string', format: 'binary'}}}},
        responses: {'204': {description: 'OK'}},
      },
    },
    '/report': {
      get: {
        tags: ['things'],
        operationId: 'getReport',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/xml': {schema: {$ref: '#/components/schemas/Owner'}},
              'application/json': {schema: {$ref: '#/components/schemas/Owner'}},
              'application/problem+json': {schema: {$ref: '#/components/schemas/Owner'}},
            },
          },
        },
      },
    },
    '/maybe': {
      get: {
        tags: ['things'],
        operationId: 'getMaybe',
        responses: {'200': {description: 'OK', content: {'application/json': {schema: {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Owner'}]} as OpenAPIV3.SchemaObject}}}},
      },
    },
    '/partial': {get: {tags: ['things'], operationId: 'getPartial', responses: {'206': {description: 'Partial', content: {'application/json': {schema: {$ref: '#/components/schemas/Owner'}}}}}}},
    '/ranged': {get: {tags: ['things'], operationId: 'getRanged', responses: {'2XX': {description: 'OK', content: {'application/json': {schema: {$ref: '#/components/schemas/Owner'}}}}}}},
    '/fallback': {get: {tags: ['things'], operationId: 'getFallback', responses: {default: {description: 'Any', content: {'application/json': {schema: {$ref: '#/components/schemas/Owner'}}}}}}},
    '/notes': {
      patch: {
        tags: ['things'],
        operationId: 'patchNote',
        requestBody: {content: {'application/json': {schema: {$ref: '#/components/schemas/Owner'}}}},
        responses: {'204': {description: 'OK'}},
      },
    },
    '/forms': {
      post: {
        tags: ['things'],
        operationId: 'postForm',
        requestBody: {
          required: true,
          content: {'multipart/form-data': {schema: {type: 'object', properties: {day: {type: 'string', format: 'date'}, at: {type: 'string', format: 'date-time'}}}}},
        },
        responses: {'204': {description: 'OK'}},
      },
    },
    '/pets/{new}': {
      patch: {
        tags: ['things'],
        operationId: 'patchPet',
        parameters: [{name: 'new', in: 'path', required: true, schema: {type: 'string'}}],
        requestBody: {
          required: true,
          content: {'application/json-patch+json': {schema: {type: 'array', items: {type: 'object', properties: {op: {type: 'string'}}}}}},
        },
        responses: {'204': {description: 'OK'}},
      },
    },
    '/pet': {
      get: {
        tags: ['things'],
        operationId: 'getPet',
        responses: {
          '200': {description: 'OK', content: {'application/json; charset=utf-8': {schema: {$ref: '#/components/schemas/Pet'}}}},
          '400': {description: 'Bad', content: {'application/problem+json': {schema: {$ref: '#/components/schemas/Problem'}}}},
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        properties: {
          name: {type: 'string', nullable: true},
          tags: {type: 'array', items: {type: 'string', nullable: true}},
          owner: {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Owner'}]},
          born: {type: 'string', format: 'date-time', nullable: true},
        },
      },
      Owner: {type: 'object', properties: {name: {type: 'string', nullable: true}}},
      Problem: {type: 'object', properties: {title: {type: 'string', nullable: true}, at: {type: 'string', format: 'date-time'}}},
    },
  },
};

interface ThingsClient {
  getSheet(): Promise<Blob | undefined>;
  getNote(): Promise<string | undefined>;
  ping(): Promise<undefined>;
  search(params?: {q?: string; ids?: number[]}): Promise<undefined>;
  upload(body: Blob): Promise<undefined>;
  patchPet(newParam: string, body: Array<{op?: string}>, requestOptions?: {headers?: Record<string, string>}): Promise<undefined>;
  getPet(): Promise<Record<string, unknown>>;
  uploadImage(body: Blob): Promise<undefined>;
  getReport(requestOptions?: {headers?: Record<string, string>; signal?: AbortSignal}): Promise<Record<string, unknown>>;
  getMaybe(): Promise<Record<string, unknown> | null | undefined>;
  getPartial(): Promise<Record<string, unknown>>;
  getRanged(): Promise<Record<string, unknown>>;
  getFallback(): Promise<Record<string, unknown>>;
  patchNote(body?: Record<string, unknown>): Promise<undefined>;
  postForm(body: {day?: unknown; at?: unknown}): Promise<undefined>;
}
type ThingsClientClass = new (config: {
  baseUrl: string;
  headers?: Record<string, string>;
  reviver?: (key: string, value: unknown) => unknown;
  fetch?: typeof fetch;
  requestInit?: RequestInit;
}) => ThingsClient;

interface CaughtError extends Error {
  status: number;
  headers: Headers;
  body?: Record<string, unknown>;
}

const realFetch = globalThis.fetch;

/** Answers every request with one response. */
const stubFetch = (body: BodyInit | null, init: ResponseInit): void => {
  globalThis.fetch = (async () => new Response(body, init)) as unknown as typeof fetch;
};

const stubJson = (body: unknown, status = 200, contentType = 'application/json'): void =>
  stubFetch(JSON.stringify(body), {status, statusText: status === 400 ? 'Bad Request' : 'OK', headers: {'content-type': contentType}});

const workDirs: string[] = [];

const generateClient = async (codegen: Partial<CodegenConfig>): Promise<ThingsClientClass> => {
  const dir = mkdtempSync(join(tmpdir(), 'opencodegen-runtime-'));
  workDirs.push(dir);
  const config: OpenCodegenConfig = {
    source: 'spec',
    target: dir,
    codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null', ...codegen},
  };
  await writeGeneratedFiles(generateCode(structuredClone(spec), config), dir);
  const module = (await import(join(dir, 'things-client.ts'))) as {ThingsClient: ThingsClientClass};
  return module.ThingsClient;
};

const caught = async (call: Promise<unknown>): Promise<CaughtError> => (await call.catch((error: unknown) => error)) as CaughtError;

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  for (const dir of workDirs) rmSync(dir, {recursive: true, force: true});
});

describe('reading a success response by its content type', () => {
  let client: ThingsClient;

  // Generating, formatting and importing a client outlasts bun's 5s hook default on a loaded machine.
  beforeAll(async () => {
    client = new (await generateClient({}))({baseUrl: 'https://api.test'});
  }, 60_000);

  test('a declared binary type such as .xlsx is returned as a Blob, not parsed as JSON', async () => {
    stubFetch(new Uint8Array([80, 75, 3, 4]), {headers: {'content-type': XLSX}});

    const sheet = (await client.getSheet()) as Blob;

    expect(sheet).toBeInstanceOf(Blob);
    expect(new Uint8Array(await sheet.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
  });

  test.each([
    ['no content type', {}],
    ['a JSON content type', {'content-type': 'application/json'}],
  ])('a declared binary response served with %s is still a Blob', async (_label, headers) => {
    stubFetch(new Uint8Array([123, 125]), {headers});

    const sheet = await client.getSheet();

    expect(sheet).toBeInstanceOf(Blob);
  });

  test('a declared text response served as JSON is still the text', async () => {
    stubFetch('"quoted"', {headers: {'content-type': 'application/json'}});

    expect(await client.getNote()).toBe('"quoted"');
  });

  describe('a binary response with a Content-Disposition file name', () => {
    const download = async (contentDisposition: string | null): Promise<Blob> => {
      const headers: Record<string, string> = {'content-type': XLSX};
      if (contentDisposition !== null) headers['content-disposition'] = contentDisposition;
      stubFetch(new Uint8Array([80, 75, 3, 4]), {headers});
      return (await client.getSheet()) as Blob;
    };

    test('is a File carrying the name, with the bytes and the type kept', async () => {
      const sheet = await download('attachment; filename="report.xlsx"');

      expect(sheet).toBeInstanceOf(File);
      expect((sheet as File).name).toBe('report.xlsx');
      expect(sheet.type).toBe(XLSX);
      expect(new Uint8Array(await sheet.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
    });

    test('filename* wins over filename, percent-decoded as UTF-8', async () => {
      const sheet = await download(`attachment; filename="fallback.xlsx"; filename*=UTF-8''Rapport%20%C3%A5r.xlsx`);

      expect((sheet as File).name).toBe('Rapport år.xlsx');
    });

    test('an unquoted name is read, and so is one that follows filename*', async () => {
      const unquoted = await download('attachment; filename=plain.xlsx');
      const afterStar = await download(`attachment; filename*=UTF-8''a.xlsx; filename=b.xlsx`);

      expect([(unquoted as File).name, (afterStar as File).name]).toEqual(['plain.xlsx', 'a.xlsx']);
    });

    test('a quoted name keeps a semicolon and unescapes a backslash-escaped quote', async () => {
      const sheet = await download('attachment; filename="a;b \\"c\\".xlsx"');

      expect((sheet as File).name).toBe('a;b "c".xlsx');
    });

    test('filename* with malformed percent-encoding falls back to filename', async () => {
      const sheet = await download(`attachment; filename*=UTF-8''%E0%A4%A; filename="ok.xlsx"`);

      expect((sheet as File).name).toBe('ok.xlsx');
    });

    test('no header, or a header with no name, stays a plain Blob', async () => {
      const none = await download(null);
      const inline = await download('inline');
      const empty = await download('attachment; filename=""');

      expect([none, inline, empty].map((blob) => blob instanceof File)).toEqual([false, false, false]);
      expect(none.type).toBe(XLSX);
    });
  });

  test('text/* is returned as a string, and an empty one as the empty string its type promises', async () => {
    stubFetch('hello', {headers: {'content-type': 'text/plain; charset=utf-8'}});
    const note = await client.getNote();

    stubFetch('', {headers: {'content-type': 'text/plain'}});
    const empty = await client.getNote();

    stubFetch(null, {status: 204});
    const noContent = await client.getNote();

    expect(note).toBe('hello');
    expect(empty).toBe('');
    expect(noContent).toBe('');
  });

  test('an empty declared file is an empty Blob, not undefined', async () => {
    stubFetch(null, {status: 200, headers: {'content-length': '0'}});

    const sheet = await client.getSheet();

    expect(sheet).toBeInstanceOf(Blob);
    expect(sheet!.size).toBe(0);
  });

  test('a 2xx without a body returns undefined whether it sends content-length 0, an empty JSON body or no content type', async () => {
    stubFetch(null, {status: 200, headers: {'content-length': '0'}});
    const noContent = await client.ping();

    stubFetch('', {status: 200, headers: {'content-type': 'application/json'}});
    const emptyJson = await client.ping();

    stubFetch('', {status: 200});
    const bare = await client.ping();

    expect([noContent, emptyJson, bare]).toEqual([undefined, undefined, undefined]);
  });

  test('an empty body for a JSON response declared non-nullable is an ApiError carrying the status, as in C#', async () => {
    stubFetch(null, {status: 204});
    const noContent = await caught(client.getPet());

    stubFetch('', {status: 200, headers: {'content-type': 'application/json'}});
    const emptyJson = await caught(client.getPet());

    expect(noContent.name).toBe('ApiError');
    expect(noContent.status).toBe(204);
    expect(noContent.message).toBe('HTTP 204: the response body was empty, but the response is declared non-nullable.');
    expect(emptyJson.status).toBe(200);
  });

  test("an empty body for a nullable JSON response is null under nullableType 'null'", async () => {
    stubFetch(null, {status: 204});

    expect(await client.getMaybe()).toBeNull();
  });

  test('a JSON content type with parameters, or a +json suffix, is parsed', async () => {
    stubJson({name: 'rex'}, 200, 'application/json; charset=utf-8');
    const plain = await client.getPet();

    stubJson({name: 'tom'}, 200, 'application/vnd.api+json');
    const suffixed = await client.getPet();

    expect([plain.name, suffixed.name]).toEqual(['rex', 'tom']);
  });
});

describe('nullableType', () => {
  const wire = {name: null, tags: ['a', null], owner: {name: null}, born: '2026-11-26T10:30:00Z'};

  test("'undefined' turns every parsed null into undefined, in success and error bodies", async () => {
    const client = new (await generateClient({nullableType: 'undefined'}))({baseUrl: 'https://api.test'});

    stubJson(wire);
    const pet = await client.getPet();
    stubJson({title: null, at: 'x'}, 400, 'application/problem+json');
    const error = await caught(client.getPet());

    expect(pet.name).toBeUndefined();
    expect(pet.tags).toEqual(['a', undefined]);
    expect((pet.owner as Record<string, unknown>).name).toBeUndefined();
    expect(error.body!.title).toBeUndefined();
  });

  test("'undefined' reads an empty body for a nullable JSON response as undefined", async () => {
    const client = new (await generateClient({nullableType: 'undefined'}))({baseUrl: 'https://api.test'});

    stubFetch(null, {status: 204});

    expect(await client.getMaybe()).toBeUndefined();
  });

  test("'null' leaves a parsed null as it is", async () => {
    const client = new (await generateClient({nullableType: 'null'}))({baseUrl: 'https://api.test'});

    stubJson(wire);
    const pet = await client.getPet();

    expect(pet.name).toBeNull();
    expect(pet.tags).toEqual(['a', null]);
  });

  test("'undefined' still lets the reviver see the raw null, and still converts dates", async () => {
    const seen: unknown[] = [];
    const client = new (await generateClient({nullableType: 'undefined', dateType: 'Date'}))({
      baseUrl: 'https://api.test',
      reviver: (key, value) => {
        if (key === 'name') seen.push(value);
        return value;
      },
    });

    stubJson(wire);
    const pet = await client.getPet();

    // `name` is read on the pet and on its owner.
    expect(seen).toEqual([null, null]);
    expect(pet.name).toBeUndefined();
    expect(pet.born).toBeInstanceOf(Date);
  });
});

describe('a reviver that returns objects', () => {
  test("'undefined' leaves a Date the reviver made as it is, and walks the plain objects around it", async () => {
    const client = new (await generateClient({nullableType: 'undefined'}))({
      baseUrl: 'https://api.test',
      reviver: (key, value) => (key === 'born' && typeof value === 'string' ? new Date(value) : value),
    });

    stubJson({name: null, owner: {name: null}, born: '2026-11-26T10:30:00Z'});
    const pet = await client.getPet();

    expect(pet.born).toBeInstanceOf(Date);
    expect((pet.born as Date).toISOString()).toBe('2026-11-26T10:30:00.000Z');
    expect(pet.name).toBeUndefined();
    expect((pet.owner as Record<string, unknown>).name).toBeUndefined();
  });
});

describe('the request URL', () => {
  const requestedUrl = async (baseUrl: string): Promise<string> => {
    const client = new (await generateClient({}))({baseUrl});
    let requested = '';
    globalThis.fetch = (async (url: unknown) => {
      requested = String(url);
      return new Response(null, {status: 204});
    }) as unknown as typeof fetch;

    await client.search({q: 'a b', ids: [1, 2]});
    return requested;
  };

  test('a relative baseUrl with a path prefix keeps the prefix and one entry per array item', async () => {
    expect(await requestedUrl('/api/v1/')).toBe('/api/v1/search?q=a+b&ids=1&ids=2');
  });

  test('an empty baseUrl gives a same-origin path, and an absolute one with a prefix is unchanged in shape', async () => {
    expect(await requestedUrl('')).toBe('/search?q=a+b&ids=1&ids=2');
    expect(await requestedUrl('https://api.test/v1')).toBe('https://api.test/v1/search?q=a+b&ids=1&ids=2');
  });
});

/** Answers every request with `response` (a 204 by default) and records what was sent. */
const recordRequests = (response: () => Response = () => new Response(null, {status: 204})): {url: string; init: RequestInit}[] => {
  const sent: {url: string; init: RequestInit}[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    sent.push({url: String(url), init: init ?? {}});
    return response();
  }) as unknown as typeof fetch;
  return sent;
};

const sentHeaders = (request: {init: RequestInit}): Record<string, string> => request.init.headers as Record<string, string>;

describe('fetch and requestInit in the config', () => {
  test('requests go through the configured fetch, with the requestInit defaults such as credentials', async () => {
    const globalCalls = recordRequests();
    const sent: RequestInit[] = [];
    const client = new (await generateClient({}))({
      baseUrl: 'https://api.test',
      fetch: (async (_url: unknown, init?: RequestInit) => {
        sent.push(init ?? {});
        return new Response('{}', {headers: {'content-type': 'application/json'}});
      }) as typeof fetch,
      requestInit: {credentials: 'include', cache: 'no-store', method: 'POST', headers: {'X-Ignored': '1'}},
    });

    await client.getReport();

    expect(globalCalls).toEqual([]);
    expect(sent[0]!.credentials).toBe('include');
    expect(sent[0]!.cache).toBe('no-store');
    expect(sent[0]!.method).toBe('GET');
    expect(sent[0]!.headers).not.toHaveProperty('X-Ignored');
  });

  test("a request's own signal wins over the requestInit one, which applies when the request passes none", async () => {
    const sent = recordRequests(() => new Response('{}', {headers: {'content-type': 'application/json'}}));
    const configured = new AbortController().signal;
    const own = new AbortController().signal;
    const client = new (await generateClient({}))({baseUrl: 'https://api.test', requestInit: {signal: configured}});

    await client.getReport({signal: own});
    await client.getReport();

    expect(sent.map((request) => request.init.signal)).toEqual([own, configured]);
  });
});

describe('a binary request body', () => {
  let client: ThingsClient;

  beforeAll(async () => {
    client = new (await generateClient({}))({baseUrl: 'https://api.test'});
  }, 60_000);

  test('is sent as the Blob itself, with the declared content type rather than its own', async () => {
    const sent = recordRequests();
    const file = new Blob([new Uint8Array([1, 2, 3])], {type: 'application/pdf'});

    await client.upload(file);

    expect(sent[0]!.init.body).toBe(file);
    expect(sentHeaders(sent[0]!)['Content-Type']).toBe('application/octet-stream');
  });

  test('declared as a wildcard, is sent with its own type, and with none when it has none', async () => {
    const sent = recordRequests();

    await client.uploadImage(new Blob([new Uint8Array([1])], {type: 'image/png'}));
    await client.uploadImage(new Blob([new Uint8Array([1])]));

    expect(sentHeaders(sent[0]!)['Content-Type']).toBe('image/png');
    expect(Object.keys(sentHeaders(sent[1]!)).some((name) => name.toLowerCase() === 'content-type')).toBe(false);
  });
});

describe('a JSON request body with a declared content type', () => {
  const sendPatch = async (requestOptions?: {headers: Record<string, string>}) => {
    const client = new (await generateClient({}))({baseUrl: 'https://api.test'});
    let sent: RequestInit | undefined;
    let requested = '';
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      sent = init;
      requested = String(url);
      return new Response(null, {status: 204});
    }) as unknown as typeof fetch;

    await client.patchPet('a,b', [{op: 'replace'}], requestOptions);
    return {contentType: (sent!.headers as Record<string, string>)['Content-Type'], requested};
  };

  test('is sent as declared, through a path parameter named like a reserved word', async () => {
    const {contentType, requested} = await sendPatch();
    expect(contentType).toBe('application/json-patch+json');
    expect(requested).toBe('https://api.test/pets/a%2Cb');
  });

  test('keeps a Content-Type the caller set', async () => {
    const {contentType} = await sendPatch({headers: {'Content-Type': 'application/merge-patch+json'}});
    expect(contentType).toBe('application/merge-patch+json');
  });
});

describe('a Content-Type set in the config', () => {
  const headersSentBy = async (call: (client: ThingsClient) => Promise<unknown>): Promise<Record<string, string>> => {
    const client = new (await generateClient({}))({baseUrl: 'https://api.test', headers: {'content-type': 'application/json'}});
    let sent: RequestInit | undefined;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent = init;
      return new Response(null, {status: 204});
    }) as unknown as typeof fetch;
    await call(client);
    return sent!.headers as Record<string, string>;
  };

  test('gives way to a declared JSON type, leaving one Content-Type header', async () => {
    const headers = await headersSentBy((client) => client.patchPet('a', [{op: 'replace'}]));
    expect(Object.keys(headers).filter((name) => name.toLowerCase() === 'content-type')).toEqual(['Content-Type']);
    expect(headers['Content-Type']).toBe('application/json-patch+json');
  });

  test("gives way to a declared binary type, and to a Blob's own type under a wildcard", async () => {
    const declared = await headersSentBy((client) => client.upload(new Blob([new Uint8Array([1])], {type: 'image/png'})));
    const wildcard = await headersSentBy((client) => client.uploadImage(new Blob([new Uint8Array([1])], {type: 'image/png'})));
    expect([declared['Content-Type'], wildcard['Content-Type']]).toEqual(['application/octet-stream', 'image/png']);
  });
});

describe('the Accept header', () => {
  let client: ThingsClient;

  beforeAll(async () => {
    client = new (await generateClient({}))({baseUrl: 'https://api.test'});
  }, 60_000);

  const acceptOf = (request: {init: RequestInit}): string | undefined => sentHeaders(request)['Accept'];

  test('lists only the JSON types of a response that also offers XML, in declared order', async () => {
    const sent = recordRequests(() => new Response('{}', {headers: {'content-type': 'application/json'}}));

    await client.getReport();

    expect(acceptOf(sent[0]!)).toBe('application/json, application/problem+json');
  });

  test('is the declared type of a binary or text response, and absent when nothing is declared', async () => {
    const sent = recordRequests();

    await client.getSheet();
    await client.getNote();
    await client.ping();

    expect(sent.map(acceptOf)).toEqual([XLSX, 'text/plain', undefined]);
  });

  test('a per-request Accept, and one from the config, override the declared one', async () => {
    const sent = recordRequests(() => new Response('{}', {headers: {'content-type': 'application/json'}}));
    const configured = new (await generateClient({}))({baseUrl: 'https://api.test', headers: {accept: 'application/xml'}});

    await client.getReport({headers: {Accept: 'text/csv'}});
    await configured.getReport();

    expect(acceptOf(sent[0]!)).toBe('text/csv');
    expect(sentHeaders(sent[1]!)).toEqual({accept: 'application/xml'});
  });
});

describe('success codes', () => {
  let client: ThingsClient;

  beforeAll(async () => {
    client = new (await generateClient({}))({baseUrl: 'https://api.test'});
  }, 60_000);

  test('a body declared under 206, under 2XX, or under a default declared alone is returned', async () => {
    recordRequests(() => new Response('{"name":"rex"}', {status: 206, headers: {'content-type': 'application/json'}}));
    const partial = await client.getPartial();
    recordRequests(() => new Response('{"name":"tom"}', {status: 201, headers: {'content-type': 'application/json'}}));
    const ranged = await client.getRanged();
    recordRequests(() => new Response('{"name":"bo"}', {status: 200, headers: {'content-type': 'application/json'}}));
    const fallback = await client.getFallback();

    expect([partial.name, ranged.name, fallback.name]).toEqual(['rex', 'tom', 'bo']);
  });
});

describe('an optional request body', () => {
  test('may be left out, and then nothing is sent and no Content-Type is set', async () => {
    const client = new (await generateClient({}))({baseUrl: 'https://api.test'});
    const sent = recordRequests();

    await client.patchNote();
    await client.patchNote({name: 'rex'});

    expect(sent[0]!.init.body).toBeUndefined();
    expect(Object.keys(sentHeaders(sent[0]!))).toEqual([]);
    expect(sent[1]!.init.body).toBe('{"name":"rex"}');
  });
});

describe('a multipart body with dates', () => {
  test("sends a format: date field as its local YYYY-MM-DD and a date-time field as ISO (dateType 'Date')", async () => {
    const client = new (await generateClient({dateType: 'Date'}))({baseUrl: 'https://api.test'});
    const sent = recordRequests();
    const at = new Date(Date.UTC(2026, 10, 30, 23, 30));

    await client.postForm({day: new Date(2026, 10, 30, 23, 30), at});

    const form = sent[0]!.init.body as FormData;
    expect([form.get('day'), form.get('at')]).toEqual(['2026-11-30', at.toISOString()]);
  });
});

describe('an error carries the server text', () => {
  let client: ThingsClient;

  beforeAll(async () => {
    client = new (await generateClient({}))({baseUrl: 'https://api.test'});
  }, 60_000);

  test('the message ends with the response text and the typed body is still parsed', async () => {
    stubJson({title: 'Name is required'}, 400, 'application/problem+json');

    const error = await caught(client.getPet());

    expect(error.message).toBe('HTTP 400: Bad Request - {"title":"Name is required"}');
    expect(error.status).toBe(400);
    expect(error.body).toEqual({title: 'Name is required'});
  });

  test('the error body goes through the reviver, as a success body does', async () => {
    const shouting = new (await generateClient({}))({
      baseUrl: 'https://api.test',
      reviver: (key, value) => (key === 'title' && typeof value === 'string' ? value.toUpperCase() : value),
    });
    stubJson({title: 'Name is required'}, 400, 'application/problem+json');

    const error = await caught(shouting.getPet());

    expect(error.body).toEqual({title: 'NAME IS REQUIRED'});
  });

  test('a response that is not JSON still puts its text in the message and leaves the body absent', async () => {
    stubFetch('<html>upstream down</html>', {status: 502, statusText: 'Bad Gateway', headers: {'content-type': 'text/html'}});

    const error = await caught(client.getPet());

    expect(error.message).toBe('HTTP 502: Bad Gateway - <html>upstream down</html>');
    expect(error.body).toBeUndefined();
  });

  test('the text is cut at 500 characters, and an empty body leaves the message as it was', async () => {
    stubFetch('x'.repeat(2000), {status: 500, statusText: 'Server Error'});
    const long = await caught(client.getPet());

    stubFetch('', {status: 401, statusText: 'Unauthorized'});
    const empty = await caught(client.getPet());

    expect(long.message).toBe(`HTTP 500: Server Error - ${'x'.repeat(500)}...`);
    expect(empty.message).toBe('HTTP 401: Unauthorized');
  });

  test('an empty status text, as over HTTP/2, leaves no dangling colon, with or without a body', async () => {
    stubFetch('', {status: 401, statusText: ''});
    const bare = await caught(client.getPet());

    stubFetch('denied', {status: 403, statusText: ''});
    const withText = await caught(client.getPet());

    expect(bare.message).toBe('HTTP 401');
    expect(withText.message).toBe('HTTP 403 - denied');
  });

  test('the response headers are exposed on the error', async () => {
    stubFetch('', {status: 429, statusText: 'Too Many Requests', headers: {'retry-after': '30'}});

    const error = await caught(client.getPet());

    expect(error.headers.get('Retry-After')).toBe('30');
  });
});
