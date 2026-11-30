import {describe, expect, spyOn, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode} from '../../src/codegen/index.js';
import type {OpenCodegenConfig} from '../../src/config/schema.js';

// The shared operation walk decides two things for both languages: which response is the success response (T8), and
// which header parameters the spec may not declare.

const typescript: OpenCodegenConfig = {source: 's', target: 't', codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}};
const csharp: OpenCodegenConfig = {source: 's', target: 't', language: 'csharp', codegen: {namespace: 'Test'}};

const petJson = {'application/json': {schema: {$ref: '#/components/schemas/Pet'}}};

const docWith = (responses: OpenAPIV3.ResponsesObject, parameters: OpenAPIV3.ParameterObject[] = []): OpenAPIV3.Document => ({
  openapi: '3.0.3',
  info: {title: 'T', version: '1'},
  paths: {'/pet': {get: {tags: ['pets'], operationId: 'getPet', parameters, responses}}},
  components: {schemas: {Pet: {type: 'object', properties: {name: {type: 'string'}}}}},
});

/** The generated method's signature line in each language. */
const signatures = (doc: OpenAPIV3.Document): {ts: string; cs: string} => {
  const ts = generateCode(structuredClone(doc), typescript).get('pets-client.ts')!;
  const cs = generateCode(structuredClone(doc), csharp).get('PetsClient.cs')!;
  return {ts: /async getPet\(.*/.exec(ts)![0], cs: /public async .*GetPetAsync\(.*/.exec(cs)![0]};
};

describe('the success response (T8)', () => {
  test.each([
    ['206', {'206': {description: 'Partial', content: petJson}}],
    ['2XX', {'2XX': {description: 'OK', content: petJson}}],
    ['a default declared alone', {default: {description: 'Any', content: petJson}}],
    ['a later 2xx after a 200 without content', {'200': {description: 'OK'}, '206': {description: 'Partial', content: petJson}}],
  ])('a body declared under %s is typed and returned in both languages', (_label, responses) => {
    const {ts, cs} = signatures(docWith(responses as OpenAPIV3.ResponsesObject));

    expect(ts).toContain('Promise<Pet>');
    expect(cs).toContain('Task<Pet>');
  });

  test('explicit codes go before 2XX, and a default beside another code stays an error response', () => {
    const {ts, cs} = signatures(
      docWith({
        '2XX': {description: 'OK', content: {'application/json': {schema: {type: 'string'}}}},
        '201': {description: 'Created', content: petJson},
        default: {description: 'Error', content: {'application/json': {schema: {type: 'integer'}}}},
      }),
    );

    expect(ts).toContain('Promise<Pet>');
    expect(cs).toContain('Task<Pet>');
  });

  test('the bodyless warning follows the same rule: a 2XX without content is listed, one with content anywhere is not', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      generateCode(docWith({'2XX': {description: 'OK'}}), typescript);
      generateCode(docWith({'2XX': {description: 'OK'}, '206': {description: 'Partial', content: petJson}}), typescript);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('GET /pet');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('reserved header parameters', () => {
  test('Accept, Content-Type and Authorization, in any case, generate no argument in either language', () => {
    const header = (name: string): OpenAPIV3.ParameterObject => ({name, in: 'header', required: true, schema: {type: 'string'}});
    const {ts, cs} = signatures(
      docWith({'200': {description: 'OK', content: petJson}}, [header('accept'), header('Content-Type'), header('AUTHORIZATION'), header('X-Tenant')]),
    );

    expect(ts).toContain('async getPet(xTenant: string, requestOptions?: RequestOptions)');
    expect(cs).toContain('GetPetAsync(string xTenant, global::System.Threading.CancellationToken cancellationToken = default)');
  });
});
