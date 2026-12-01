import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../../src/config/schema.js';
import {generateClients, collectErrorTypes} from '../../helpers/generators.js';

const createDoc = (
  paths: OpenAPIV3.PathsObject,
  schemas: Record<string, OpenAPIV3.SchemaObject> = {},
): OpenAPIV3.Document => ({
  openapi: '3.0.0',
  info: {title: 'Test', version: '1.0.0'},
  paths,
  components: {schemas},
});

const defaultConfig: CodegenConfig = {
  dateType: 'string',
  enumType: 'constObject',
  propertyNameStyle: 'original',
  nullableType: 'null',
};

describe('generateClients', () => {
  test('generates client class per tag', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
      '/users': {
        get: {
          tags: ['users'],
          operationId: 'listUsers',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);

    expect(files.has('pets-client.ts')).toBe(true);
    expect(files.has('users-client.ts')).toBe(true);
  });

  test('uses Client suffix by default', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('export class PetsClient extends BaseClient');
  });

  test('uses Api suffix when configured', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const config: CodegenConfig = {...defaultConfig, clientSuffix: 'Api'};
    const files = generateClients(doc, config);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('export class PetsApi extends BaseApi');
  });

  test('generates method from operationId', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
        post: {
          tags: ['pets'],
          operationId: 'createPet',
          responses: {'201': {description: 'Created'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('async listPets(requestOptions?:');
    expect(content).toContain('async createPet(requestOptions?:');
  });

  test('handles path parameters', () => {
    const doc = createDoc({
      '/pets/{petId}': {
        get: {
          tags: ['pets'],
          operationId: 'getPet',
          parameters: [
            {
              name: 'petId',
              in: 'path',
              required: true,
              schema: {type: 'integer'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('async getPet(petId: number, requestOptions?:');
    expect(content).toContain(`"/pets/" + encodeURIComponent(String(petId))`);
  });

  test('handles query parameters', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: {type: 'integer'},
            },
            {
              name: 'offset',
              in: 'query',
              schema: {type: 'integer'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('params?: { limit?: number; offset?: number }');
    expect(content).toContain('query: params');
  });

  test('handles request body', () => {
    const doc = createDoc(
      {
        '/pets': {
          post: {
            tags: ['pets'],
            operationId: 'createPet',
            requestBody: {
              content: {
                'application/json': {
                  schema: {$ref: '#/components/schemas/Pet'},
                },
              },
            },
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('async createPet(body?: Pet, requestOptions?:');
    expect(content).toContain('body, headers: requestOptions?.headers');
    expect(content).toContain('signal: requestOptions?.signal');
  });

  test('extracts response type from 200 response', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'array',
                      items: {$ref: '#/components/schemas/Pet'},
                    },
                  },
                },
              },
            },
          },
        },
      },
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('Promise<Pet[]>');
    expect(content).toContain("import type { Pet } from './types.js'");
  });

  test('uses void for 204 No Content', () => {
    const doc = createDoc({
      '/pets/{petId}': {
        delete: {
          tags: ['pets'],
          operationId: 'deletePet',
          parameters: [{name: 'petId', in: 'path', required: true, schema: {type: 'integer'}}],
          responses: {
            '204': {description: 'No Content'},
          },
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('Promise<void>');
  });

  test('uses default tag when none specified', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);

    expect(files.has('default-client.ts')).toBe(true);
  });

  test('imports types used in client', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {type: 'array', items: {$ref: '#/components/schemas/Pet'}},
                  },
                },
              },
            },
          },
          post: {
            tags: ['pets'],
            operationId: 'createPet',
            requestBody: {
              content: {
                'application/json': {
                  schema: {$ref: '#/components/schemas/CreatePetRequest'},
                },
              },
            },
            responses: {
              '201': {
                description: 'Created',
                content: {
                  'application/json': {
                    schema: {$ref: '#/components/schemas/Pet'},
                  },
                },
              },
            },
          },
        },
      },
      {
        Pet: {type: 'object', properties: {name: {type: 'string'}}},
        CreatePetRequest: {type: 'object', properties: {name: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain("import type { CreatePetRequest, Pet } from './types.js'");
  });

  test('includes generated header comment', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('// Generated by OpenCodegen - do not edit manually');
  });

  test('all methods support per-request headers', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('requestOptions?: RequestOptions');
    expect(content).toContain('headers: requestOptions?.headers');
    expect(content).toContain('signal: requestOptions?.signal');
  });

  test('generates JSDoc from operation summary', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          summary: 'List all pets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('/**');
    expect(content).toContain('* List all pets');
    expect(content).toContain('*/');
  });

  test('generates JSDoc with @param for path parameters', () => {
    const doc = createDoc({
      '/pets/{petId}': {
        get: {
          tags: ['pets'],
          operationId: 'getPetById',
          summary: 'Get a pet by ID',
          parameters: [
            {
              name: 'petId',
              in: 'path',
              required: true,
              description: 'The unique pet identifier',
              schema: {type: 'integer'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('* Get a pet by ID');
    expect(content).toContain('@param petId - The unique pet identifier');
  });

  test('every argument has an @param, from its description or else what it is (T6)', () => {
    const doc = createDoc({
      '/pets/{petId}': {
        put: {
          tags: ['pets'],
          operationId: 'putPet',
          parameters: [{name: 'petId', in: 'path', required: true, schema: {type: 'integer'}}],
          requestBody: {required: true, content: {'application/json': {schema: {type: 'object', properties: {name: {type: 'string'}}}}}},
          responses: {'204': {description: 'OK'}},
        },
      },
      '/described': {
        put: {
          tags: ['pets'],
          operationId: 'putDescribed',
          requestBody: {description: 'The pet to store', required: true, content: {'application/json': {schema: {type: 'object', properties: {name: {type: 'string'}}}}}},
          responses: {'204': {description: 'OK'}},
        },
      },
    });

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain("@param petId - The path parameter 'petId'.");
    expect(content).toContain('@param body - The request body.');
    expect(content).toContain('@param body - The pet to store');
    expect(content).toContain('@param requestOptions - Optional request configuration');
  });

  test('summary then description, multi-line text keeps its asterisks, and query members are nested (T6)', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          summary: 'List pets',
          description: 'Every pet.\nPaged.',
          parameters: [
            {name: 'limit', in: 'query', description: 'At most\nthis many', schema: {type: 'integer'}},
            {name: 'page-size', in: 'query', description: 'Page size', schema: {type: 'integer'}},
            {name: 'quiet', in: 'query', schema: {type: 'boolean'}},
          ],
          responses: {'204': {description: 'OK'}},
        },
      },
    });

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain(
      [
        '  /**',
        '   * List pets',
        '   *',
        '   * Every pet.',
        '   * Paged.',
        '   * @param params - Query parameters',
        '   * @param params.limit - At most',
        '   * this many',
        '   * @param params["page-size"] - Page size',
        '   * @param requestOptions - Optional request configuration',
        '   */',
      ].join('\n'),
    );
  });

  test('@returns carries the success response description, and is left out without one (T6)', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'Every pet in the store',
                content: {'application/json': {schema: {type: 'array', items: {$ref: '#/components/schemas/Pet'}}}},
              },
            },
          },
        },
        '/pets/{id}': {delete: {tags: ['pets'], operationId: 'deletePet', parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string'}}], responses: {'204': {description: 'Deleted'}}}},
      },
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain('@returns Every pet in the store');
    expect(content).not.toContain('@returns Deleted');
    expect(content.match(/@returns/g)).toHaveLength(1);
  });
});

describe('collectErrorTypes', () => {
  test('collects error types from 4xx responses', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK'},
              '400': {
                description: 'Bad Request',
                content: {'application/json': {schema: {$ref: '#/components/schemas/ValidationError'}}},
              },
            },
          },
        },
      },
      {ValidationError: {type: 'object', properties: {message: {type: 'string'}}}},
    );

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    expect(errorTypes.has('ValidationError')).toBe(true);
  });

  test('collects error types from 5xx responses', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK'},
              '500': {
                description: 'Server Error',
                content: {'application/json': {schema: {$ref: '#/components/schemas/ServerError'}}},
              },
            },
          },
        },
      },
      {ServerError: {type: 'object', properties: {code: {type: 'string'}}}},
    );

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    expect(errorTypes.has('ServerError')).toBe(true);
  });

  test('collects error types from default response', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK'},
              default: {
                description: 'Error',
                content: {'application/json': {schema: {$ref: '#/components/schemas/ProblemDetails'}}},
              },
            },
          },
        },
      },
      {ProblemDetails: {type: 'object', properties: {title: {type: 'string'}}}},
    );

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    expect(errorTypes.has('ProblemDetails')).toBe(true);
  });

  test('returns empty set when no error responses', () => {
    const doc = createDoc({
      '/pets': {
        get: {
          tags: ['pets'],
          operationId: 'listPets',
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    expect(errorTypes.size).toBe(0);
  });

  test('resolves a $ref error response before extracting its schema, instead of skipping it (bug fix regression coverage)', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK'},
              '404': {$ref: '#/components/responses/NotFoundResponse'},
            },
          },
        },
      },
      components: {
        schemas: {NotFoundError: {type: 'object', properties: {message: {type: 'string'}}}},
        responses: {
          NotFoundResponse: {
            description: 'Not found',
            content: {'application/json': {schema: {$ref: '#/components/schemas/NotFoundError'}}},
          },
        },
      },
    } as unknown as OpenAPIV3.Document;

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    // Regression: a $ref error response used to be skipped, silently dropping it from base.ts's ApiErrorBody union.
    expect(errorTypes.has('NotFoundError')).toBe(true);
  });

  test('deduplicates error types across operations', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {description: 'OK'},
              '400': {
                description: 'Bad Request',
                content: {'application/json': {schema: {$ref: '#/components/schemas/ValidationError'}}},
              },
            },
          },
          post: {
            tags: ['pets'],
            operationId: 'createPet',
            responses: {
              '201': {description: 'Created'},
              '400': {
                description: 'Bad Request',
                content: {'application/json': {schema: {$ref: '#/components/schemas/ValidationError'}}},
              },
            },
          },
        },
      },
      {ValidationError: {type: 'object', properties: {message: {type: 'string'}}}},
    );

    const errorTypes = collectErrorTypes(doc, defaultConfig);

    expect(errorTypes.size).toBe(1);
    expect(errorTypes.has('ValidationError')).toBe(true);
  });
});

describe('generics substitution', () => {
  // createDoc only accepts OpenAPIV3.SchemaObject; use unknown cast for OAS 3.1 schemas
  const createGenericDoc = (
    paths: OpenAPIV3.PathsObject,
    schemas: Record<string, unknown>,
  ): OpenAPIV3.Document =>
    ({
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths,
      components: {schemas},
    }) as unknown as OpenAPIV3.Document;

  test('response type PagedResultOfUser becomes Promise<PagedResult<User>>', () => {
    const doc = createGenericDoc(
      {
        '/users': {
          get: {
            tags: ['users'],
            operationId: 'listUsers',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {$ref: '#/components/schemas/PagedResultOfUser'},
                  },
                },
              },
            },
          },
        },
      },
      {
        PagedResult: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        User: {type: 'object', properties: {id: {type: 'integer'}}},
        PagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'}},
        },
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('users-client.ts')!;

    expect(content).toContain('Promise<PagedResult<User>>');
    expect(content).not.toContain('PagedResultOfUser');
  });

  test('imports include PagedResult and User but not PagedResultOfUser', () => {
    const doc = createGenericDoc(
      {
        '/users': {
          get: {
            tags: ['users'],
            operationId: 'listUsers',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {$ref: '#/components/schemas/PagedResultOfUser'},
                  },
                },
              },
            },
          },
        },
      },
      {
        PagedResult: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        User: {type: 'object', properties: {id: {type: 'integer'}}},
        PagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'}},
        },
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('users-client.ts')!;

    expect(content).toContain('PagedResult');
    expect(content).toContain('User');
    expect(content).not.toContain('PagedResultOfUser');
  });

  test('request body of a concrete type becomes the generic form', () => {
    const doc = createGenericDoc(
      {
        '/bulk': {
          post: {
            tags: ['bulk'],
            operationId: 'bulkCreate',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {$ref: '#/components/schemas/PagedResultOfUser'},
                },
              },
            },
            responses: {'204': {description: 'No Content'}},
          },
        },
      },
      {
        PagedResult: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        User: {type: 'object', properties: {id: {type: 'integer'}}},
        PagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'}},
        },
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('bulk-client.ts')!;

    expect(content).toContain('body: PagedResult<User>');
    expect(content).not.toContain('PagedResultOfUser');
  });

  test('nested instantiation produces nested generics', () => {
    const doc = createGenericDoc(
      {
        '/nested': {
          get: {
            tags: ['nested'],
            operationId: 'getNested',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {$ref: '#/components/schemas/PagedResultOfPagedResultOfUser'},
                  },
                },
              },
            },
          },
        },
      },
      {
        PagedResult: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        User: {type: 'object', properties: {id: {type: 'integer'}}},
        PagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'}},
        },
        PagedResultOfPagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/PagedResultOfUser'}},
        },
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('nested-client.ts')!;

    expect(content).toContain('Promise<PagedResult<PagedResult<User>>>');
  });

  test('non-generic schemas are unaffected', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {$ref: '#/components/schemas/Pet'},
                  },
                },
              },
            },
          },
        },
      },
      {
        Pet: {type: 'object', properties: {name: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('Promise<Pet>');
    expect(content).toContain("import type { Pet } from './types.js'");
  });
});

describe('OAS 3.1 nullable via type array in clients', () => {
  test('OAS 3.1 type array ["string", "null"] path parameter resolves to string', () => {
    const doc = createDoc({
      '/pets/{id}': {
        get: {
          tags: ['pets'],
          operationId: 'getPet',
          parameters: [
            {
              in: 'path',
              name: 'id',
              required: true,
              schema: {type: ['string', 'null']} as unknown as import('openapi-types').OpenAPIV3.SchemaObject,
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('id: string');
  });

  test('OAS 3.1 type array response resolves correctly', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {type: ['string', 'null']} as unknown as import('openapi-types').OpenAPIV3.SchemaObject,
                  },
                },
              },
            },
          },
        },
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('Promise<string>');
  });
});

describe('OAS examples preference in method JSDoc', () => {
  const docWithIdExamples = (
    examples: Record<string, OpenAPIV3.ExampleObject | OpenAPIV3.ReferenceObject>,
    componentExamples: Record<string, OpenAPIV3.ExampleObject> = {},
  ): OpenAPIV3.Document => {
    const doc = createDoc({
      '/pets/{id}': {
        get: {
          tags: ['pets'],
          operationId: 'getPet',
          parameters: [{in: 'path', name: 'id', required: true, schema: {type: 'string'}, example: 'old-example', examples}],
          responses: {'200': {description: 'OK'}},
        },
      },
    });
    return {...doc, components: {...doc.components, examples: componentExamples}};
  };

  test('the first entry of a parameter examples map is preferred over example', () => {
    const doc = docWithIdExamples({short: {value: 'preferred-example'}, long: {value: 'second-example'}});

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain('@example "preferred-example"');
    expect(content).not.toContain('@example "old-example"');
    expect(content).not.toContain('second-example');
  });

  test('an examples entry that is a $ref is resolved under components.examples', () => {
    const doc = docWithIdExamples({shared: {$ref: '#/components/examples/PetId'}}, {PetId: {value: 'pet-from-components'}});

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain('@example "pet-from-components"');
  });

  test('an examples map whose entries have only an externalValue falls back to example', () => {
    const doc = docWithIdExamples({remote: {externalValue: 'https://example.test/pet.json'}});

    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain('@example "old-example"');
  });

  test('example used when examples absent in path parameter JSDoc', () => {
    const doc = createDoc({
      '/pets/{id}': {
        get: {
          tags: ['pets'],
          operationId: 'getPet',
          parameters: [
            {
              in: 'path',
              name: 'id',
              required: true,
              schema: {type: 'string'},
              example: 'pet-123',
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('@example "pet-123"');
  });
});

describe('deprecated flag on operations', () => {
  test('deprecated: true emits @deprecated in method JSDoc', () => {
    const doc = createDoc({
      '/old-endpoint': {
        get: {
          tags: ['items'],
          operationId: 'oldList',
          deprecated: true,
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('@deprecated');
    expect(content).toContain('async oldList(');
  });
});

describe('application/octet-stream → Blob', () => {
  test('response with application/octet-stream returns Promise<Blob>', () => {
    const doc = createDoc({
      '/files/{id}': {
        get: {
          tags: ['files'],
          operationId: 'downloadFile',
          parameters: [{in: 'path', name: 'id', required: true, schema: {type: 'string'}}],
          responses: {
            '200': {
              description: 'Binary file',
              content: {'application/octet-stream': {}},
            },
          },
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).toContain('Promise<Blob>');
  });

  test('Blob is not included in types import from types.js', () => {
    const doc = createDoc({
      '/files/{id}': {
        get: {
          tags: ['files'],
          operationId: 'downloadFile',
          parameters: [{in: 'path', name: 'id', required: true, schema: {type: 'string'}}],
          responses: {
            '200': {
              description: 'Binary file',
              content: {'application/octet-stream': {}},
            },
          },
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    // Blob is a browser/runtime global, not a generated type
    expect(content).not.toContain("types.js");
  });

  test('existing JSON behavior is unchanged when content is application/json', () => {
    const doc = createDoc(
      {
        '/pets': {
          get: {
            tags: ['pets'],
            operationId: 'listPets',
            responses: {
              '200': {
                description: 'OK',
                content: {'application/json': {schema: {$ref: '#/components/schemas/Pet'}}},
              },
            },
          },
        },
      },
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('Promise<Pet>');
    expect(content).toContain("import type { Pet } from './types.js'");
  });
});

describe('int64Type config in clients', () => {
  test('int64Type: number (default) keeps format:int64 path param as number', () => {
    const doc = createDoc({
      '/items/{id}': {
        get: {
          tags: ['items'],
          operationId: 'getItem',
          parameters: [
            {
              in: 'path',
              name: 'id',
              required: true,
              schema: {type: 'integer', format: 'int64'},
            },
          ],
          responses: {
            '200': {
              description: 'OK',
              content: {'application/json': {schema: {type: 'integer', format: 'int64'}}},
            },
          },
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('id: number');
    expect(content).toContain('Promise<number>');
  });

  test('int64Type: bigint maps format:int64 path param and response to bigint', () => {
    const doc = createDoc({
      '/items/{id}': {
        get: {
          tags: ['items'],
          operationId: 'getItem',
          parameters: [
            {
              in: 'path',
              name: 'id',
              required: true,
              schema: {type: 'integer', format: 'int64'},
            },
          ],
          responses: {
            '200': {
              description: 'OK',
              content: {'application/json': {schema: {type: 'integer', format: 'int64'}}},
            },
          },
        },
      },
    });

    const config: CodegenConfig = {...defaultConfig, int64Type: 'bigint'};
    const files = generateClients(doc, config);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('id: bigint');
    expect(content).toContain('Promise<bigint>');
  });
});

describe('query array style/explode serialization', () => {
  test('default form+explode=true passes array through unchanged (runtime handles it)', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              schema: {type: 'array', items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('query: params');
    expect(content).not.toContain('.join(');
  });

  test('form+explode=false emits explicit join(",")', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              style: 'form',
              explode: false,
              schema: {type: 'array', items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('.join(",")');
  });

  test('spaceDelimited emits explicit join(" ")', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              style: 'spaceDelimited',
              explode: false,
              schema: {type: 'array', items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('.join(" ")');
  });

  test('pipeDelimited emits explicit join("|")', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              style: 'pipeDelimited',
              explode: false,
              schema: {type: 'array', items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('.join("|")');
  });

  test('the override uses a plain key for an identifier-shaped name and a quoted one otherwise, with no params?. inside the params test (T13)', () => {
    const pipe = (name: string) =>
      ({name, in: 'query', style: 'pipeDelimited', schema: {type: 'array', items: {type: 'integer'}}}) satisfies OpenAPIV3.ParameterObject;
    const doc = createDoc({'/items': {get: {tags: ['items'], operationId: 'listItems', parameters: [pipe('ids'), pipe('page-ids')], responses: {'200': {description: 'OK'}}}}});

    const content = generateClients(doc, defaultConfig).get('items-client.ts')!;

    expect(content).toContain('...(params.ids !== undefined ? { ids: (params.ids as unknown[]).map(String).join("|") } : {})');
    expect(content).toContain('...(params["page-ids"] !== undefined ? { "page-ids": (params["page-ids"] as unknown[]).map(String).join("|") } : {})');
    expect(content).not.toContain('params?.');
  });

  test('an OAS 3.1 nullable array (type: [array, null]) still honors its declared style', () => {
    // Regression: a bare `schema.type === 'array'` check missed this form and silently dropped the style.
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              style: 'pipeDelimited',
              explode: false,
              schema: {type: ['array', 'null'], items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    expect(files.get('items-client.ts')!).toContain('.join("|")');
  });

  test('an OAS 3.1 nullable array with deepObject style still throws, rather than silently defaulting', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'filter',
              in: 'query',
              style: 'deepObject',
              explode: true,
              schema: {type: ['array', 'null'], items: {type: 'string'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow('deepObject');
  });

  test('deepObject style throws with descriptive error at codegen time', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'filter',
              in: 'query',
              style: 'deepObject',
              explode: true,
              schema: {type: 'array', items: {type: 'string'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow('deepObject');
  });

  test('unknown style throws with descriptive error at codegen time', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'ids',
              in: 'query',
              style: 'matrix',
              explode: false,
              schema: {type: 'array', items: {type: 'integer'}},
            } as unknown as import('openapi-types').OpenAPIV3.ParameterObject,
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow('unrecognized style');
  });
});

describe('path and header array behavior (pinning existing behavior)', () => {
  test('path array param encodes each item and joins with commas (OAS simple style)', () => {
    const doc = createDoc({
      '/items/{ids}': {
        get: {
          tags: ['items'],
          operationId: 'getItems',
          parameters: [
            {
              name: 'ids',
              in: 'path',
              required: true,
              schema: {type: 'array', items: {type: 'integer'}},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain(`"/items/" + ids.map((v) => encodeURIComponent(String(v))).join(',')`);
    expect(content).toContain('ids: number[]');
  });

  test('header array param (required) joins with comma — same as Phase 1 explicit test (backstop)', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'X-Ids',
              in: 'header',
              required: true,
              schema: {type: 'array', items: {type: 'string'}},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('"X-Ids":');
    expect(content).toContain(".map(String).join(',')");
  });
});

describe('path parameter encoding and naming', () => {
  const pathParam = (name: string): OpenAPIV3.ParameterObject => ({name, in: 'path', required: true, schema: {type: 'string'}});

  test('encodes every occurrence of a repeated path parameter', () => {
    const doc = createDoc({
      '/files/{name}/copies/{name}': {get: {tags: ['Files'], operationId: 'copy', parameters: [pathParam('name')], responses: {'204': {description: 'OK'}}}},
    });
    const content = generateClients(doc, defaultConfig).get('files-client.ts')!;

    expect(content).toContain(`"/files/" + encodeURIComponent(String(name)) + "/copies/" + encodeURIComponent(String(name))`);
  });

  test('throws when the path uses a template no parameter declares', () => {
    const doc = createDoc({'/files/{name}': {get: {tags: ['Files'], operationId: 'get', responses: {'204': {description: 'OK'}}}}});

    expect(() => generateClients(doc, defaultConfig)).toThrow(/uses \{name\}, but no path parameter/);
  });

  test('renames a path parameter that clashes with a generated argument', () => {
    const doc = createDoc({
      '/things/{body}': {
        put: {
          tags: ['Things'],
          operationId: 'put',
          parameters: [pathParam('body')],
          requestBody: {content: {'application/json': {schema: {type: 'string'}}}},
          responses: {'204': {description: 'OK'}},
        },
      },
    });
    const content = generateClients(doc, defaultConfig).get('things-client.ts')!;

    expect(content).toContain('async put(bodyParam: string, body?: string');
    expect(content).toContain('encodeURIComponent(String(bodyParam))');
  });

  test('turns a path parameter name that is not an identifier into a safe argument name', () => {
    const doc = createDoc({'/pets/{pet-id}': {get: {tags: ['Pets'], operationId: 'get', parameters: [pathParam('pet-id')], responses: {'204': {description: 'OK'}}}}});
    const content = generateClients(doc, defaultConfig).get('pets-client.ts')!;

    expect(content).toContain('async get(petId: string');
    expect(content).toContain('encodeURIComponent(String(petId))');
  });
});

describe('walkOperations: $ref parameters (bug fix regression coverage)', () => {
  // Path-item-level + operation-level $ref parameters used to vanish silently (see src/codegen/operations.ts).
  const docWithRefParams = (): OpenAPIV3.Document =>
    ({
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{widgetId}': {
          parameters: [{$ref: '#/components/parameters/widgetId'}],
          get: {
            tags: ['widgets'],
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
    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('getWidget(widgetId: number');
    expect(content).toContain(`"/widgets/" + encodeURIComponent(String(widgetId))`);
  });

  test('an operation-level $ref query parameter is serialized', () => {
    const doc = docWithRefParams();
    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('params?: { includeArchived?: boolean }');
    expect(content).toContain('query: params');
  });

  test('an operation-level parameter overrides a path-item-level one with the same name and in', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}': {
          parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string'}}],
          get: {
            tags: ['widgets'],
            operationId: 'getWidget',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('getWidget(id: number');
    expect(content).not.toContain('id: string');
  });
});

describe('walkOperations: $ref request bodies (bug fix regression coverage)', () => {
  test('a $ref JSON request body produces a body parameter of the right type and is sent', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {
          post: {
            tags: ['widgets'],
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
    } as unknown as OpenAPIV3.Document;

    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('async createWidget(body: Widget, requestOptions?:');
    expect(content).toContain('body, headers: requestOptions?.headers');
  });

  test('a $ref multipart request body produces the typed inline body object and is sent with multipart: true', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}/files': {
          post: {
            tags: ['widgets'],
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

    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('body: { file: Blob }');
    expect(content).toContain('multipart: true');
  });

  test('an unresolvable $ref request body throws', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets': {
          post: {
            tags: ['widgets'],
            operationId: 'createWidget',
            requestBody: {$ref: '#/components/requestBodies/DoesNotExist'},
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => generateClients(doc, defaultConfig)).toThrow(/DoesNotExist/);
  });
});

describe('walkOperations: $ref responses and $ref path items (bug fix regression coverage)', () => {
  test('a $ref success response resolves to the typed Promise<T>, not Promise<void>', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/widgets/{id}': {
          get: {
            tags: ['widgets'],
            operationId: 'getWidget',
            parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'integer'}}],
            responses: {'200': {$ref: '#/components/responses/WidgetResponse'}},
          },
        },
      },
      components: {
        schemas: {Widget: {type: 'object', properties: {name: {type: 'string'}}}},
        responses: {
          WidgetResponse: {
            description: 'OK',
            content: {'application/json': {schema: {$ref: '#/components/schemas/Widget'}}},
          },
        },
      },
    } as unknown as OpenAPIV3.Document;

    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('Promise<Widget>');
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
            get: {tags: ['widgets'], operationId: 'listWidgets', responses: {'200': {description: 'OK'}}},
          },
        },
      },
    } as unknown as OpenAPIV3.Document;

    const files = generateClients(doc, defaultConfig);
    const content = files.get('widgets-client.ts')!;

    expect(content).toContain('listWidgets(');
  });
});

describe('header and cookie parameters', () => {
  test('required header param becomes a required method argument', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'X-Tenant-Id',
              in: 'header',
              required: true,
              schema: {type: 'string'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('"X-Tenant-Id": String(xTenantId)');
    expect(content).toContain('xTenantId: string');
  });

  test('a header name keeps letters of every script in its argument name', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [{name: 'X-Hent-Ørred', in: 'header', required: true, schema: {type: 'string'}}],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    expect(generateClients(doc, defaultConfig).get('items-client.ts')!).toContain('xHentØrred: string');
  });

  test('optional header param goes into headerParams object', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'X-Request-Id',
              in: 'header',
              required: false,
              schema: {type: 'string'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('headerParams?: { "X-Request-Id"?: string }');
  });

  test('header array param joins with comma (simple style)', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'X-Ids',
              in: 'header',
              required: true,
              schema: {type: 'array', items: {type: 'string'}},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('"X-Ids": ');
    expect(content).toContain(".map(String).join(',')");
  });

  test('required cookie param becomes a required method argument', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'session',
              in: 'cookie',
              required: true,
              schema: {type: 'string'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain("'Cookie':");
    expect(content).toContain('session=');
  });

  test('multiple optional cookie params produce semicolon-separated Cookie header', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {name: 'csrfToken', in: 'cookie', required: false, schema: {type: 'string'}},
            {name: 'locale', in: 'cookie', required: false, schema: {type: 'string'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('csrfToken=');
    expect(content).toContain('locale=');
    expect(content).toContain(".join('; ')");
    expect(content).toContain("cookieParams?: { csrfToken?: string; locale?: string }");
  });

  test('JSDoc includes @param for required header param', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {
              name: 'X-Tenant-Id',
              in: 'header',
              required: true,
              description: 'Tenant identifier',
              schema: {type: 'string'},
            },
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('@param xTenantId - Tenant identifier');
  });

  test('JSDoc includes @param for optional headerParams object', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {name: 'X-Request-Id', in: 'header', required: false, schema: {type: 'string'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('@param headerParams - Optional header parameters');
  });

  test('JSDoc includes @param for optional cookieParams object', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {name: 'session', in: 'cookie', required: false, schema: {type: 'string'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('@param cookieParams - Optional cookie parameters');
  });

  test('per-request headers override spec-declared header params', () => {
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {name: 'X-Tenant-Id', in: 'header', required: true, schema: {type: 'string'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    // Spec headers must spread before requestOptions.headers, so user overrides win.
    const specHeaderIdx = content.indexOf('"X-Tenant-Id":');
    const requestOptionsIdx = content.indexOf('...requestOptions?.headers');
    expect(specHeaderIdx).toBeGreaterThan(-1);
    expect(requestOptionsIdx).toBeGreaterThan(-1);
    expect(requestOptionsIdx).toBeGreaterThan(specHeaderIdx);
  });
});

describe('multipart/form-data request body', () => {
  test('binary + string field generates typed inline body object', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          tags: ['files'],
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: {type: 'string', format: 'binary'},
                    description: {type: 'string'},
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).toContain('body: { file: Blob; description?: string }');
  });

  test('binary-only schema generates body: { file: Blob }', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          tags: ['files'],
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: {type: 'string', format: 'binary'},
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).toContain('body: { file: Blob }');
  });

  test('nested object schema throws with descriptive error', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          tags: ['files'],
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    metadata: {
                      type: 'object',
                      properties: {key: {type: 'string'}},
                    },
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow(
      "Multipart upload endpoint uploadFile has nested object property 'metadata'",
    );
  });

  test('a $ref chain (body schema $ref + a property $ref) resolves through the shared resolver to the real types, not unknown (bug fix regression coverage)', () => {
    // Regression: getMultipartBodyType used to hand-roll its own schema lookup instead of going through the shared resolveIfRef.
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/upload': {
          post: {
            tags: ['files'],
            operationId: 'uploadFile',
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {schema: {$ref: '#/components/schemas/UploadForm'}},
              },
            },
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {
        schemas: {
          UploadForm: {
            type: 'object',
            required: ['file', 'tags'],
            properties: {
              file: {type: 'string', format: 'binary'},
              tags: {$ref: '#/components/schemas/TagList'},
            },
          },
          TagList: {type: 'array', items: {type: 'string'}},
        },
      },
    } as unknown as OpenAPIV3.Document;

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).toContain('body: { file: Blob; tags: string[] }');
    expect(content).not.toContain('unknown');
  });

  test('an unresolvable $ref inside a multipart schema throws, naming the ref, instead of silently becoming unknown', () => {
    const doc = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {
        '/upload': {
          post: {
            tags: ['files'],
            operationId: 'uploadFile',
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    required: ['owner'],
                    properties: {owner: {$ref: '#/components/schemas/DoesNotExist'}},
                  },
                },
              },
            },
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      components: {schemas: {}},
    } as unknown as OpenAPIV3.Document;

    expect(() => generateClients(doc, defaultConfig)).toThrow(/DoesNotExist/);
  });

  test('Blob is not in types import for multipart operations', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          tags: ['files'],
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: {type: 'string', format: 'binary'},
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).not.toContain("import { Blob }");
  });

  test('multipart: true is passed in request options', () => {
    const doc = createDoc({
      '/upload': {
        post: {
          tags: ['files'],
          operationId: 'uploadFile',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: {type: 'string', format: 'binary'},
                  },
                },
              },
            },
          },
          responses: {'200': {description: 'OK'}},
        },
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('files-client.ts')!;

    expect(content).toContain('multipart: true');
  });

  test('JSON operations are unaffected by multipart detection', () => {
    const doc = createDoc(
      {
        '/pets': {
          post: {
            tags: ['pets'],
            operationId: 'createPet',
            requestBody: {
              content: {
                'application/json': {
                  schema: {$ref: '#/components/schemas/Pet'},
                },
              },
            },
            responses: {'201': {description: 'Created'}},
          },
        },
      },
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('pets-client.ts')!;

    expect(content).toContain('body?: Pet');
    expect(content).not.toContain('multipart: true');
  });
});

describe('import collection edge cases', () => {
  test('does not import Record from generated types', () => {
    const doc = createDoc({
      '/data': {
        get: {
          tags: ['data'],
          operationId: 'getData',
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: {$ref: '#/components/schemas/Item'},
                  },
                },
              },
            },
          },
        },
      },
    }, {Item: {type: 'object', properties: {id: {type: 'string'}}}});

    const files = generateClients(doc, defaultConfig);
    const content = files.get('data-client.ts')!;

    expect(content).toContain('Record<string, Item>');
    // Imports should include Item but never Record (it's a TS built-in)
    expect(content).toContain('import type { Item } from');
    expect(content).not.toMatch(/import\s*\{[^}]*\bRecord\b/);
  });

  test('imports query parameter ref types', () => {
    // Triggered by query params with $ref schemas — previously dropped from imports.
    const doc = createDoc({
      '/items': {
        get: {
          tags: ['items'],
          operationId: 'listItems',
          parameters: [
            {name: 'kind', in: 'query', schema: {$ref: '#/components/schemas/ItemKind'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    }, {ItemKind: {type: 'string', enum: ['a', 'b']}});

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('kind?: ItemKind');
    expect(content).toContain('import type { ItemKind } from');
  });

  test('imports path parameter ref types', () => {
    const doc = createDoc({
      '/items/{id}': {
        get: {
          tags: ['items'],
          operationId: 'getItem',
          parameters: [
            {name: 'id', in: 'path', required: true, schema: {$ref: '#/components/schemas/ItemId'}},
          ],
          responses: {'200': {description: 'OK'}},
        },
      },
    }, {ItemId: {type: 'string'}});

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('id: ItemId');
    expect(content).toContain('import type { ItemId } from');
  });
});

describe('date-typed parameters', () => {
  const doc = createDoc({
    '/readings': {
      get: {
        tags: ['Readings'],
        parameters: [{name: 'from', in: 'query', schema: {type: 'string', format: 'date-time'}}],
        responses: {'204': {description: 'OK'}},
      },
    },
  });

  test('does not import the built-in Date from types.ts', () => {
    // Regression: `import type { Date } from './types.js'` broke compilation for dateType 'Date'.
    const content = generateClients(doc, {...defaultConfig, dateType: 'Date'}).get('readings-client.ts')!;

    expect(content).toContain('from?: Date');
    expect(content).not.toContain("from './types.js'");
  });

  test('types dayjs params as Dayjs, imported from the dayjs package', () => {
    const content = generateClients(doc, {...defaultConfig, dateType: 'dayjs'}).get('readings-client.ts')!;

    expect(content).toContain('from?: Dayjs');
    expect(content).toContain("import type { Dayjs } from 'dayjs';");
    expect(content).not.toContain("from './types.js'");
  });
});

describe('date layouts passed to request()', () => {
  const dateConfig: CodegenConfig = {...defaultConfig, dateType: 'Date'};
  const schemas: Record<string, OpenAPIV3.SchemaObject> = {
    Event: {type: 'object', properties: {at: {type: 'string', format: 'date-time'}, day: {type: 'string', format: 'date'}}},
    Stamp: {type: 'object', properties: {at: {type: 'string', format: 'date-time'}}},
    Plain: {type: 'object', properties: {name: {type: 'string'}}},
    Problem: {type: 'object', properties: {occurredAt: {type: 'string', format: 'date-time'}}},
  };
  const ref = (name: string) => ({$ref: `#/components/schemas/${name}`});
  const json = (schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject) => ({
    description: 'x',
    content: {'application/json': {schema}},
  });
  const clientFor = (operation: OpenAPIV3.OperationObject, config = dateConfig): string =>
    generateClients(createDoc({'/x': {post: {tags: ['X'], operationId: 'op', ...operation}}}, schemas), config).get('x-client.ts')!;

  test('passes the success layout by schema name, and nothing when the response reaches no date', () => {
    const content = clientFor({responses: {'200': json(ref('Event'))}});

    expect(content).toContain('const dateLayout1: DateLayout = {"kind":"ref","name":"Event"};');
    expect(content).toContain('responseLayout: dateLayout1');
    expect(clientFor({responses: {'200': json(ref('Plain'))}})).not.toContain('Layout:');
  });

  test('an inline operation schema gets an inline layout', () => {
    const content = clientFor({responses: {'200': json({type: 'array', items: ref('Event')})}});

    expect(content).toContain('const dateLayout1: DateLayout = {"kind":"array","items":{"kind":"ref","name":"Event"}};');
    expect(content).toContain('responseLayout: dateLayout1');
  });

  test('passes a body layout only when the body reaches a date position', () => {
    const withDate = clientFor({requestBody: {content: {'application/json': {schema: ref('Event')}}}, responses: {'204': {description: 'x'}}});
    const dateTimeOnly = clientFor({requestBody: {content: {'application/json': {schema: ref('Stamp')}}}, responses: {'204': {description: 'x'}}});

    expect(withDate).toContain('const dateLayout1: DateLayout = {"kind":"ref","name":"Event"};');
    expect(withDate).toContain('bodyLayout: dateLayout1');
    expect(dateTimeOnly).not.toContain('bodyLayout');
  });

  test('passes a multipart body layout for its date fields', () => {
    const content = clientFor({
      requestBody: {
        content: {'multipart/form-data': {schema: {type: 'object', properties: {day: {type: 'string', format: 'date'}}}}},
      },
      responses: {'204': {description: 'x'}},
    });

    expect(content).toContain('const dateLayout1: DateLayout = {"kind":"object","properties":{"day":"date"}};');
    expect(content).toContain('bodyLayout: dateLayout1');
  });

  test('passes an error layout when every error response shares one schema', () => {
    const content = clientFor({responses: {'200': json(ref('Plain')), '400': json(ref('Problem')), default: json(ref('Problem'))}});

    expect(content).toContain('const dateLayout1: DateLayout = {"kind":"ref","name":"Problem"};');
    expect(content).toContain('errorLayout: dateLayout1');
  });

  test('a layout several methods share is declared once, and a bare date kind is not hoisted', () => {
    const doc = createDoc(
      {
        '/a': {post: {tags: ['X'], operationId: 'a', responses: {'200': json(ref('Event'))}}},
        '/b': {post: {tags: ['X'], operationId: 'b', responses: {'200': json(ref('Event'))}}},
        '/c': {post: {tags: ['X'], operationId: 'c', responses: {'200': json({type: 'string', format: 'date-time'})}}},
      },
      schemas,
    );
    const content = generateClients(doc, dateConfig).get('x-client.ts')!;

    expect(content.match(/const dateLayout\d+: DateLayout/g)).toHaveLength(1);
    expect(content.match(/responseLayout: dateLayout1/g)).toHaveLength(2);
    expect(content).toContain('responseLayout: "date-time"');
  });

  test('mixed error schemas with a date warn, naming the operation, and pass no error layout', () => {
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (message: string) => warnings.push(message);
    try {
      const content = clientFor({responses: {'400': json(ref('Plain')), '500': json(ref('Problem'))}});

      expect(content).not.toContain('errorLayout');
      expect(warnings).toEqual([expect.stringContaining('op declares several error response schemas')]);
    } finally {
      console.warn = originalWarn;
    }
  });

  test('dateType string passes no layouts', () => {
    const content = clientFor({responses: {'200': json(ref('Event'))}}, defaultConfig);

    expect(content).not.toContain('Layout');
  });
});

describe('date parameter formatting', () => {
  const dateTime = {type: 'string', format: 'date-time'} as const;
  const date = {type: 'string', format: 'date'} as const;
  const doc = createDoc({
    '/days/{day}': {
      get: {
        tags: ['Days'],
        operationId: 'list',
        parameters: [
          {name: 'day', in: 'path', required: true, schema: date},
          {name: 'X-Since', in: 'header', required: true, schema: dateTime},
          {name: 'seen', in: 'cookie', required: true, schema: {type: 'array', items: date}},
          {name: 'from', in: 'query', schema: dateTime},
          {name: 'days', in: 'query', schema: {type: 'array', items: date}},
          {name: 'stamps', in: 'query', style: 'pipeDelimited', schema: {type: 'array', items: dateTime}},
          {name: 'X-Until', in: 'header', schema: date},
          {name: 'last', in: 'cookie', schema: dateTime},
        ],
        responses: {'204': {description: 'x'}},
      },
    },
  });
  const content = generateClients(doc, {...defaultConfig, dateType: 'Date'}).get('days-client.ts')!;

  test('imports the formatter from the base', () => {
    expect(content).toContain("import { BaseClient, formatDateParam, type RequestOptions } from './base.js';");
  });

  test('formats path, required header and required cookie params, array items one by one', () => {
    expect(content).toContain(`encodeURIComponent(formatDateParam(day, 'date'))`);
    expect(content).toContain(`"X-Since": formatDateParam(xSince, 'date-time')`);
    expect(content).toContain(`encodeURIComponent(seen.map((v) => formatDateParam(v, 'date')).join(','))`);
  });

  test('overrides the date keys in the query object, before the explode or join logic', () => {
    expect(content).toContain(`...(params.from !== undefined ? { from: formatDateParam(params.from, 'date-time') } : {})`);
    expect(content).toContain(`...(params.days !== undefined ? { days: params.days.map((v) => formatDateParam(v, 'date')) } : {})`);
    expect(content).toContain(`{ stamps: params.stamps.map((v) => formatDateParam(v, 'date-time')).join("|") }`);
  });

  test('formats optional params inside the grouped header and cookie objects', () => {
    expect(content).toContain(`...(headerParams?.["X-Until"] !== undefined ? { "X-Until": formatDateParam(headerParams["X-Until"], 'date') } : {})`);
    expect(content).toContain(`encodeURIComponent(formatDateParam(cookieParams["last"], 'date-time'))`);
  });

  test('dateType string leaves date params to String()', () => {
    const plain = generateClients(doc, defaultConfig).get('days-client.ts')!;

    expect(plain).not.toContain('formatDateParam');
    expect(plain).toContain('encodeURIComponent(String(day))');
  });
});

describe('client file names', () => {
  const fileNameFor = (tag: string): string[] => {
    const doc = createDoc({'/x': {get: {tags: [tag], responses: {'204': {description: 'OK'}}}}});
    return [...generateClients(doc, defaultConfig).keys()];
  };

  test('splits PascalCase tags into kebab-case words', () => {
    expect(fileNameFor('AuditLog')).toEqual(['audit-log-client.ts']);
  });

  test('keeps a leading acronym together', () => {
    expect(fileNameFor('HTTPServer')).toEqual(['http-server-client.ts']);
  });

  test('normalizes separators and spaces', () => {
    expect(fileNameFor('energy_budgets v2')).toEqual(['energy-budgets-v2-client.ts']);
  });

  test.each([
    ['IoTData', 'iot-data-client.ts', 'IoTDataClient'],
    ['HTTPRequest', 'http-request-client.ts', 'HTTPRequestClient'],
    ['UserProfile', 'user-profile-client.ts', 'UserProfileClient'],
    ['æbler', 'æbler-client.ts', 'ÆblerClient'],
    ['Energy reports', 'energy-reports-client.ts', 'EnergyReportsClient'],
    ['v1.0', 'v10-client.ts', 'V10Client'],
    ['Foo/Bar', 'foo-bar-client.ts', 'FooBarClient'],
    ['1st', '1st-client.ts', '_1stClient'],
  ])('tag %p gives the file %p holding the class %p', (tag, fileName, className) => {
    const doc = createDoc({'/x': {get: {tags: [tag], responses: {'204': {description: 'OK'}}}}});

    const files = generateClients(doc, defaultConfig);

    expect([...files.keys()]).toEqual([fileName]);
    expect(files.get(fileName)).toContain(`export class ${className} extends BaseClient {`);
  });

  test('two tags with one file name stop generation naming both', () => {
    const doc = createDoc({
      '/a': {get: {tags: ['IoTData'], operationId: 'a', responses: {'204': {description: 'OK'}}}},
      '/b': {get: {tags: ['IOTData'], operationId: 'b', responses: {'204': {description: 'OK'}}}},
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow(
      "The client of the tag 'IoTData' and the client of the tag 'IOTData' are both written to the file 'iot-data-client.ts', " +
        'so one would overwrite the other. Rename one of them with the `tagName` hook in the config.',
    );
  });

  test.each([
    ['pets', 'Pets'],
    ['user-profile', 'user_profile'],
  ])('throws, naming both tags, when %p and %p map to one file', (first, second) => {
    const doc = createDoc({
      '/a': {get: {tags: [first], operationId: 'a', responses: {'204': {description: 'OK'}}}},
      '/b': {get: {tags: [second], operationId: 'b', responses: {'204': {description: 'OK'}}}},
    });

    expect(() => generateClients(doc, defaultConfig)).toThrow(`'${first}' and '${second}'`);
  });

  test('an explicit empty tags list is untagged, like an absent one', () => {
    const doc = createDoc({'/x': {get: {tags: [], operationId: 'x', responses: {'204': {description: 'OK'}}}}});

    expect([...generateClients(doc, defaultConfig).keys()]).toEqual(['default-client.ts']);
  });
});

describe('type resolution at operation call sites', () => {
  test('a dictionary with only additionalProperties is a Record, not unknown', () => {
    const doc = createDoc({
      '/x': {
        get: {
          tags: ['x'],
          operationId: 'getX',
          responses: {
            '200': {
              description: 'OK',
              content: {'application/json': {schema: {additionalProperties: {type: 'integer'}} as OpenAPIV3.SchemaObject}},
            },
          },
        },
      },
    });

    expect(generateClients(doc, defaultConfig).get('x-client.ts')!).toContain('Promise<Record<string, number>>');
  });

  test('multipart fields import the named types and Dayjs they use', () => {
    const doc = createDoc(
      {
        '/upload': {
          post: {
            tags: ['files'],
            operationId: 'upload',
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    properties: {
                      meta: {allOf: [{$ref: '#/components/schemas/Meta'}]},
                      stamp: {type: 'string', format: 'date-time'},
                      file: {type: 'string', format: 'binary'},
                    },
                  },
                },
              },
            },
            responses: {'204': {description: 'OK'}},
          },
        },
      },
      {Meta: {type: 'string', enum: ['a']}},
    );
    const content = generateClients(doc, {...defaultConfig, dateType: 'dayjs'}).get('files-client.ts')!;

    expect(content).toContain("import type { Meta } from './types.js';");
    expect(content).toContain("import type { Dayjs } from 'dayjs';");
  });
});

describe('optional header and cookie params', () => {
  const doc = createDoc({
    '/x': {
      get: {
        tags: ['x'],
        operationId: 'getX',
        parameters: [
          {name: 'X-Opt', in: 'header', schema: {type: 'string'}},
          {name: 'opt', in: 'cookie', schema: {type: 'string'}},
        ],
        responses: {'204': {description: 'OK'}},
      },
    },
  });
  const content = generateClients(doc, defaultConfig).get('x-client.ts')!;

  test('an absent optional header adds no key, so no value is typed string | undefined', () => {
    expect(content).toContain(`...(headerParams?.["X-Opt"] !== undefined ? { "X-Opt": String(headerParams["X-Opt"]) } : {})`);
  });

  test('an empty cookie list adds no Cookie key', () => {
    expect(content).toContain(`...(cookieHeader ? { 'Cookie': cookieHeader } : {})`);
    expect(content).not.toContain('|| undefined');
  });
});

describe('operationId fallback to last path segment', () => {
  test('uses last path segment when operationId is absent', () => {
    const doc = createDoc({
      '/api/Dalux/GetMeters': {
        get: {tags: ['Dalux'], responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('dalux-client.ts')!;

    expect(content).toContain('async getMeters(');
    expect(content).not.toContain('get_api_Dalux_GetMeters');
  });

  test('camelCases kebab-cased segments', () => {
    const doc = createDoc({
      '/api/EnergyBudgets/utility-plant-yearly-pricing': {
        get: {tags: ['EnergyBudgets'], responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('energy-budgets-client.ts')!;

    expect(content).toContain('async utilityPlantYearlyPricing(');
  });

  test('lowercases initial of PascalCase segments', () => {
    const doc = createDoc({
      '/api/Foo/UpsertSomethingLong': {
        put: {tags: ['Foo'], responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('foo-client.ts')!;

    expect(content).toContain('async upsertSomethingLong(');
  });

  test('uses operationId when present, ignoring path', () => {
    const doc = createDoc({
      '/api/Dalux/GetMeters': {
        get: {tags: ['Dalux'], operationId: 'fetchAllMeters', responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('dalux-client.ts')!;

    expect(content).toContain('async fetchAllMeters(');
    expect(content).not.toContain('async getMeters(');
  });

  const idPathParam: OpenAPIV3.ParameterObject = {name: 'id', in: 'path', required: true, schema: {type: 'string'}};

  test('skips template segments and uses last non-template', () => {
    const doc = createDoc({
      '/api/users/{id}/orders': {
        get: {tags: ['users'], parameters: [idPathParam], responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('users-client.ts')!;

    expect(content).toContain('async orders(');
  });

  test('falls back to method+slug for template-only paths', () => {
    const doc = createDoc({
      '/{id}': {
        get: {tags: ['root'], parameters: [idPathParam], responses: {'200': {description: 'OK'}}},
      },
    });

    const files = generateClients(doc, defaultConfig);
    const content = files.get('root-client.ts')!;

    expect(content).toMatch(/async get_/);
  });
});

describe('inline generic bindings at use sites (no ResultOfX schema needed)', () => {
  test('inline binding at response schema → Result<Foo>', () => {
    const doc = createDoc(
      {
        '/foo': {
          get: {
            tags: ['foo'],
            operationId: 'getFoo',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [{$ref: '#/components/schemas/Result'}],
                      $defs: {
                        T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/Foo'},
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        Result: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {data: {$dynamicRef: '#T'}, success: {type: 'boolean'}},
        } as OpenAPIV3.SchemaObject,
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('foo-client.ts')!;

    expect(content).toContain('Promise<Result<Foo>>');
    expect(content).toContain('import {');
    expect(content).toContain('Result');
    expect(content).toContain('Foo');
  });

  test('inline binding with primitive type param → Page<string, Foo>', () => {
    const doc = createDoc(
      {
        '/page': {
          get: {
            tags: ['page'],
            operationId: 'getPage',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [{$ref: '#/components/schemas/Page'}],
                      $defs: {
                        TKey: {$dynamicAnchor: 'TKey', type: 'string'},
                        TValue: {$dynamicAnchor: 'TValue', $ref: '#/components/schemas/Foo'},
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        Page: {
          type: 'object',
          $defs: {
            TKey: {$dynamicAnchor: 'TKey'},
            TValue: {$dynamicAnchor: 'TValue'},
          },
          properties: {
            cursor: {$dynamicRef: '#TKey'},
            items: {type: 'array', items: {$dynamicRef: '#TValue'}},
          },
        } as OpenAPIV3.SchemaObject,
        Foo: {type: 'object'},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('page-client.ts')!;

    expect(content).toContain('Promise<Page<string, Foo>>');
  });

  test('inline binding with array type param → Result<Foo[]>', () => {
    const doc = createDoc(
      {
        '/nested': {
          get: {
            tags: ['nested'],
            operationId: 'getNested',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [{$ref: '#/components/schemas/Result'}],
                      $defs: {
                        T: {
                          $dynamicAnchor: 'T',
                          type: 'array',
                          items: {$ref: '#/components/schemas/Foo'},
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        Result: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {data: {$dynamicRef: '#T'}, success: {type: 'boolean'}},
        } as OpenAPIV3.SchemaObject,
        Foo: {type: 'object'},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('nested-client.ts')!;

    expect(content).toContain('Promise<Result<Foo[]>>');
  });

  test('inline binding in request body', () => {
    const doc = createDoc(
      {
        '/items': {
          post: {
            tags: ['items'],
            operationId: 'createItem',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    allOf: [{$ref: '#/components/schemas/Wrapper'}],
                    $defs: {
                      T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/Item'},
                    },
                  },
                },
              },
            },
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      {
        Wrapper: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {payload: {$dynamicRef: '#T'}},
        } as OpenAPIV3.SchemaObject,
        Item: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('body: Wrapper<Item>');
  });
});

describe('allOf:[{$ref}] unwrap at use sites', () => {
  test('response schema wrapped in allOf:[{$ref}] resolves to the ref name', () => {
    const doc = createDoc(
      {
        '/foo': {
          get: {
            tags: ['foo'],
            operationId: 'getFoo',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [{$ref: '#/components/schemas/Foo'}],
                    } as OpenAPIV3.SchemaObject,
                  },
                },
              },
            },
          },
        },
      },
      {
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('foo-client.ts')!;

    expect(content).toContain('Promise<Foo>');
    expect(content).toContain('Foo');
    expect(content).not.toContain('unknown');
  });

  test('request body wrapped in allOf:[{$ref}] resolves to the ref name', () => {
    const doc = createDoc(
      {
        '/items': {
          post: {
            tags: ['items'],
            operationId: 'createItem',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    allOf: [{$ref: '#/components/schemas/Item'}],
                  } as OpenAPIV3.SchemaObject,
                },
              },
            },
            responses: {'200': {description: 'OK'}},
          },
        },
      },
      {
        Item: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('items-client.ts')!;

    expect(content).toContain('body: Item');
  });

  test('allOf:[{$ref}] with description-only siblings still unwraps', () => {
    const doc = createDoc(
      {
        '/foo': {
          get: {
            tags: ['foo'],
            operationId: 'getFoo',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      description: 'A wrapped Foo',
                      allOf: [{$ref: '#/components/schemas/Foo'}],
                    } as OpenAPIV3.SchemaObject,
                  },
                },
              },
            },
          },
        },
      },
      {
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('foo-client.ts')!;

    expect(content).toContain('Promise<Foo>');
  });

  test('allOf:[{$ref}] with shape-defining siblings does NOT unwrap', () => {
    // Own properties make this a real intersection, not a redundant wrap.
    const doc = createDoc(
      {
        '/foo': {
          get: {
            tags: ['foo'],
            operationId: 'getFoo',
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [{$ref: '#/components/schemas/Foo'}],
                      type: 'object',
                      properties: {extra: {type: 'string'}},
                    } as OpenAPIV3.SchemaObject,
                  },
                },
              },
            },
          },
        },
      },
      {
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
      },
    );

    const files = generateClients(doc, defaultConfig);
    const content = files.get('foo-client.ts')!;

    // Falls through to the inline-object path, not the unwrap — must not shortcut to plain Promise<Foo>.
    expect(content).not.toContain('Promise<Foo>');
  });
});

describe('generated code must reference keys, not undeclared identifiers', () => {
  const doc = () =>
    createDoc({
      '/x': {
        get: {
          tags: ['t'],
          operationId: 'getX',
          parameters: [
            {name: 'Tenant', in: 'header', required: false, schema: {type: 'string'}},
            {name: 'sessionId', in: 'cookie', required: false, schema: {type: 'string'}},
            {name: 'page-size', in: 'query', required: false, schema: {type: 'integer'}},
          ] as unknown as import('openapi-types').OpenAPIV3.ParameterObject[],
          responses: {'200': {description: 'OK'}},
        },
      },
    });

  test('an identifier-shaped optional header/cookie name is quoted inside computed access', () => {
    // Unquoted, `headerParams?.[Tenant]` is a reference to an undeclared variable —
    // syntactically valid, so Prettier passes it and the consumer's tsc fails with TS2304.
    const content = generateClients(doc(), defaultConfig).get('t-client.ts')!;

    expect(content).toContain('headerParams?.["Tenant"]');
    expect(content).toContain('cookieParams?.["sessionId"]');
    expect(content).not.toMatch(/headerParams\?\.\[Tenant\]/);
    expect(content).not.toMatch(/cookieParams\?\.\[sessionId\]/);
  });

  test('a hyphenated query param keeps its wire name as the key, under both propertyNameStyle modes', () => {
    // The key is written into the query string verbatim by base.ts, so camelCasing it would
    // silently send `?pageSize=` for a spec's `page-size`.
    for (const propertyNameStyle of ['original', 'camelCase'] as const) {
      const content = generateClients(doc(), {...defaultConfig, propertyNameStyle}).get('t-client.ts')!;
      expect(content).toContain('"page-size"?: number');
      expect(content).not.toContain('pageSize');
    }
  });

  test('an operationId that is not a valid identifier is sanitized rather than emitted verbatim', () => {
    const d = createDoc({
      '/x': {get: {tags: ['t'], operationId: 'pets.list', responses: {'200': {description: 'OK'}}}},
    });
    expect(generateClients(d, defaultConfig).get('t-client.ts')!).toContain('async petsList(');
  });
});

describe('operationId naming: camelCase, and the {Tag}_ prefix stripped', () => {
  const clientFor = (operations: Array<{id?: string; tags?: string[]; path?: string}>, tag = 'AuditLog') =>
    generateClients(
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

  test('NSwag Controller_Action ids lose the controller prefix, case-insensitively', () => {
    const content = clientFor([{id: 'AuditLog_Query'}, {id: 'auditlog_Export'}]).get('audit-log-client.ts')!;
    expect(content).toContain('async query(');
    expect(content).toContain('async export(');
  });

  test('a declared id is always camelCased, including underscores and hyphens in the remainder', () => {
    const content = clientFor([{id: 'GetFaculties', path: '/a'}, {id: 'AuditLog_Get_by-id', path: '/b'}]).get('audit-log-client.ts')!;
    expect(content).toContain('async getFaculties(');
    expect(content).toContain('async getById(');
  });

  test('a declared id keeps letters of every script, by the identifier rule C# uses (T2)', () => {
    const content = clientFor([{id: 'hent_ørred', path: '/a'}, {id: '_leading_separator', path: '/b'}]).get('audit-log-client.ts')!;
    expect(content).toContain('async hentØrred(');
    expect(content).toContain('async leadingSeparator(');
  });

  test('nothing is stripped when nothing would remain, or when the prefix is another tag', () => {
    const content = clientFor([{id: 'AuditLog_', path: '/a'}, {id: 'Other_Query', path: '/b'}]).get('audit-log-client.ts')!;
    expect(content).toContain('async auditLog(');
    expect(content).toContain('async otherQuery(');
  });

  test('an untagged operation is not stripped, even when its id starts with the default client tag', () => {
    const content = clientFor([{id: 'default_Query', tags: []}]).get('default-client.ts')!;
    expect(content).toContain('async defaultQuery(');
  });

  test('an operation with two tags is named for the client it is generated in', () => {
    const files = clientFor([{id: 'Pets_List', tags: ['Pets', 'Admin']}]);
    expect(files.get('pets-client.ts')!).toContain('async list(');
    expect(files.get('admin-client.ts')!).toContain('async petsList(');
  });

  test('a missing operationId keeps the path fallback, which is not stripped', () => {
    const content = clientFor([{path: '/api/AuditLog/GetMeters'}]).get('audit-log-client.ts')!;
    expect(content).toContain('async getMeters(');
  });

  test('two ids that collide only once stripped keep their full names', () => {
    const content = clientFor([
      {id: 'AuditLog_Query', path: '/a'},
      {id: 'query', path: '/b'},
    ]).get('audit-log-client.ts')!;
    expect(content).toContain('async auditLogQuery(');
    expect(content).toContain('async query(');
  });

  test('two ids that collide in full too throw, naming both operations and the name', () => {
    expect(() =>
      clientFor([
        {id: 'query', path: '/a'},
        {id: 'Query', path: '/b'},
      ]),
    ).toThrow(/GET \/a.*GET \/b.*'query'/);
  });

  test('a full name that clashes with another stripped name falls back too, until every name is distinct', () => {
    const content = clientFor(
      [
        {id: 'Pets_List', path: '/a'},
        {id: 'List', path: '/b'},
        {id: 'Pets_PetsList', path: '/c'},
      ],
      'Pets',
    ).get('pets-client.ts')!;
    expect(content).toContain('async petsList(');
    expect(content).toContain('async list(');
    expect(content).toContain('async petsPetsList(');
  });
});

describe('duplicate method names within one client', () => {
  test('two operations falling back to the same path segment throw, naming both operations and the name', () => {
    const doc = createDoc({
      '/pets': {
        get: {tags: ['pets'], responses: {'200': {description: 'OK'}}},
        post: {tags: ['pets'], responses: {'200': {description: 'OK'}}},
      },
    });
    expect(() => generateClients(doc, defaultConfig)).toThrow(/GET \/pets.*POST \/pets.*'pets'.*operationId/);
  });

  test('the same name in different clients is fine', () => {
    const doc = createDoc({
      '/pets': {get: {tags: ['pets'], responses: {'200': {description: 'OK'}}}},
      '/users/pets': {get: {tags: ['users'], responses: {'200': {description: 'OK'}}}},
    });
    expect(() => generateClients(doc, defaultConfig)).not.toThrow();
  });
});

describe('cookie values are percent-encoded', () => {
  const clientFor = (parameters: OpenAPIV3.ParameterObject[]) =>
    generateClients(
      createDoc({'/x': {get: {tags: ['t'], operationId: 'getX', parameters, responses: {'200': {description: 'OK'}}}}}),
      defaultConfig,
    ).get('t-client.ts')!;

  test('a required and an optional cookie value both go through encodeURIComponent', () => {
    const content = clientFor([
      {name: 'session', in: 'cookie', required: true, schema: {type: 'string'}},
      {name: 'theme', in: 'cookie', required: false, schema: {type: 'string'}},
    ]);
    expect(content).toContain('"session=" + encodeURIComponent(String(session))');
    expect(content).toContain('"theme=" + encodeURIComponent(String(cookieParams?.["theme"]))');
  });

  test('a cookie name is a string literal of its own, so template syntax in it stays text', () => {
    const content = clientFor([{name: 'a${b}`c', in: 'cookie', required: true, schema: {type: 'string'}}]);
    expect(content).toContain('"a${b}`c=" + encodeURIComponent(');
  });
});

describe('enum-keyed dictionaries (x-dictionary-key)', () => {
  const roomCategoryDictionary = {
    type: 'object',
    'x-dictionary-key': '#/components/schemas/RoomCategory',
    additionalProperties: {type: 'string'},
  } as unknown as OpenAPIV3.SchemaObject;

  const doc = createDoc(
    {
      '/rooms/categories': {
        get: {
          tags: ['rooms'],
          operationId: 'getRoomCategoryDictionary',
          responses: {'200': {description: 'OK', content: {'application/json': {schema: roomCategoryDictionary}}}},
        },
        put: {
          tags: ['rooms'],
          operationId: 'putRoomCategoryDictionary',
          requestBody: {content: {'application/json': {schema: roomCategoryDictionary}}},
          responses: {'204': {description: 'No Content'}},
        },
      },
    },
    {RoomCategory: {type: 'integer', enum: [0, 1], 'x-enum-varnames': ['Office', 'Kitchen']} as unknown as OpenAPIV3.SchemaObject},
  );

  test('an operation response and body are typed as the same record over the key type', () => {
    const content = generateClients(doc, defaultConfig).get('rooms-client.ts')!;

    expect(content).toContain('Promise<Partial<Record<RoomCategoryKey, string>>>');
    expect(content).toContain('body?: Partial<Record<RoomCategoryKey, string>>');
  });

  test('the key type is imported from types.js', () => {
    const content = generateClients(doc, defaultConfig).get('rooms-client.ts')!;

    expect(content).toContain("import type { RoomCategoryKey } from './types.js'");
  });

  test('a broken extension at an operation stops generation with its location', () => {
    const broken = createDoc(
      {
        '/rooms': {
          get: {
            tags: ['rooms'],
            operationId: 'getRooms',
            responses: {
              '200': {
                description: 'OK',
                content: {'application/json': {schema: {...roomCategoryDictionary, 'x-dictionary-key': '#/components/schemas/Missing'} as OpenAPIV3.SchemaObject}},
              },
            },
          },
        },
      },
      {},
    );

    expect(() => generateClients(broken, defaultConfig)).toThrow(/Dictionary at 'operation getRooms\.responses\.200.*'Missing' is not in components\.schemas/);
  });
});

describe('success response content types', () => {
  const responseTypeFor = (content: Record<string, OpenAPIV3.MediaTypeObject> | undefined): string => {
    const doc = createDoc(
      {'/x': {get: {tags: ['x'], operationId: 'getX', responses: {'200': {description: 'OK', ...(content ? {content} : {})}}}}},
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );
    const content_ = generateClients(doc, defaultConfig).get('x-client.ts')!;
    return /Promise<([^>]+)> \{/.exec(content_)![1]!;
  };

  test('any declared content type that is neither JSON nor text is a Blob', () => {
    expect(responseTypeFor({'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {schema: {type: 'string', format: 'binary'}}})).toBe('Blob');
    expect(responseTypeFor({'application/pdf': {}})).toBe('Blob');
    expect(responseTypeFor({'image/png': {}})).toBe('Blob');
  });

  test('JSON is the schema type whatever its case, parameters or +json suffix, and wins over text and binary', () => {
    const pet = {schema: {$ref: '#/components/schemas/Pet'}};
    expect(responseTypeFor({'Application/JSON; charset=utf-8': pet})).toBe('Pet');
    expect(responseTypeFor({'application/problem+json': pet})).toBe('Pet');
    expect(responseTypeFor({'text/plain': {schema: {type: 'string'}}, 'application/octet-stream': {}, 'application/json': pet})).toBe('Pet');
  });

  test('text/* is a string, ahead of binary', () => {
    expect(responseTypeFor({'application/octet-stream': {}, 'text/csv': {schema: {type: 'string'}}})).toBe('string');
  });

  test('a bare 200 with no content stays void, and JSON without a schema is unknown', () => {
    expect(responseTypeFor(undefined)).toBe('void');
    expect(responseTypeFor({'application/json': {}})).toBe('unknown');
  });

  test('a JSON request body with no schema is an unknown body parameter that is sent', () => {
    const doc = createDoc({
      '/x': {post: {tags: ['x'], operationId: 'postX', requestBody: {content: {'application/json': {}}}, responses: {'204': {description: 'No Content'}}}},
    });
    const content = generateClients(doc, defaultConfig).get('x-client.ts')!;

    expect(content).toContain('async postX(body?: unknown, requestOptions');
    expect(content).toContain('{ body, headers');
  });

  test('a +json error response types the error body', () => {
    const doc = createDoc(
      {'/x': {get: {tags: ['x'], operationId: 'getX', responses: {'400': {description: 'Bad', content: {'application/problem+json': {schema: {$ref: '#/components/schemas/Problem'}}}}}}}},
      {Problem: {type: 'object', properties: {title: {type: 'string'}}}},
    );

    expect([...collectErrorTypes(doc, defaultConfig)]).toEqual(['Problem']);
  });
});

describe('the nullable wrapper at an operation call site', () => {
  const nullableRef = (key: 'oneOf' | 'anyOf'): OpenAPIV3.SchemaObject => ({[key]: [{type: 'null'}, {$ref: '#/components/schemas/Pet'}]}) as unknown as OpenAPIV3.SchemaObject;
  const returnTypeOf = (schema: OpenAPIV3.SchemaObject): string => {
    const doc = createDoc(
      {'/x': {get: {tags: ['x'], operationId: 'getX', responses: {'200': {description: 'OK', content: {'application/json': {schema}}}}}}},
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
    );
    return /Promise<(.+)> \{/.exec(generateClients(doc, defaultConfig).get('x-client.ts')!)![1]!;
  };

  test('oneOf and anyOf with one non-null branch are that branch', () => {
    expect(returnTypeOf(nullableRef('oneOf'))).toBe('Pet');
    expect(returnTypeOf(nullableRef('anyOf'))).toBe('Pet');
    expect(returnTypeOf({type: 'array', items: nullableRef('oneOf')})).toBe('Pet[]');
  });

  test('a union of several non-null branches is not unwrapped, so it is named as the operation response', () => {
    const union = {oneOf: [{$ref: '#/components/schemas/Pet'}, {type: 'string'}]} as OpenAPIV3.SchemaObject;

    expect(returnTypeOf(union)).toBe('GetXResponse');
  });
});

describe('the grouped query params argument', () => {
  const signatureFor = (parameters: OpenAPIV3.ParameterObject[]): string => {
    const doc = createDoc({'/x': {get: {tags: ['x'], operationId: 'getX', parameters, responses: {'200': {description: 'OK'}}}}});
    return generateClients(doc, defaultConfig).get('x-client.ts')!;
  };

  test('is required when any query parameter is, and optional when none is', () => {
    const required = signatureFor([
      {in: 'query', name: 'building', required: true, schema: {type: 'string'}},
      {in: 'query', name: 'page', schema: {type: 'integer'}},
    ]);
    const optional = signatureFor([{in: 'query', name: 'page', schema: {type: 'integer'}}]);

    expect(required).toContain('async getX(params: { building: string; page?: number }');
    expect(optional).toContain('async getX(params?: { page?: number }');
  });
});

describe('multipart field types', () => {
  const multipartFor = (properties: Record<string, OpenAPIV3.SchemaObject>, schemas: Record<string, OpenAPIV3.SchemaObject> = {}): string => {
    const doc = createDoc(
      {'/upload': {post: {tags: ['files'], operationId: 'upload', requestBody: {content: {'multipart/form-data': {schema: {type: 'object', properties}}}}, responses: {'204': {description: 'OK'}}}}},
      schemas,
    );
    return generateClients(doc, defaultConfig).get('files-client.ts')!;
  };

  test('a field that is a $ref keeps its named type and imports it, alone or as array items', () => {
    const content = multipartFor(
      {kind: {$ref: '#/components/schemas/Kind'} as never, kinds: {type: 'array', items: {$ref: '#/components/schemas/Kind'}}},
      {Kind: {type: 'string', enum: ['a', 'b']}},
    );

    expect(content).toContain('kind?: Kind; kinds?: Kind[]');
    expect(content).toContain("import type { Kind } from './types.js'");
  });

  test('OAS 3.1 nullable arrays and objects are read as arrays and objects', () => {
    const nullableFiles = {type: ['array', 'null'], items: {type: 'string', format: 'binary'}} as unknown as OpenAPIV3.SchemaObject;
    const nullableNested = {type: ['object', 'null'], properties: {a: {type: 'string'}}} as unknown as OpenAPIV3.SchemaObject;
    const nullableNestedItems = {type: 'array', items: {type: ['object', 'null'], properties: {a: {type: 'string'}}}} as unknown as OpenAPIV3.SchemaObject;

    expect(multipartFor({files: nullableFiles})).toContain('files?: Blob[]');
    expect(() => multipartFor({meta: nullableNested})).toThrow(/nested object property 'meta'/);
    expect(() => multipartFor({metas: nullableNestedItems})).toThrow(/nested object property 'metas' \(array of objects\)/);
  });
});
