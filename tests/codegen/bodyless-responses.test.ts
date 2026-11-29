import {describe, expect, spyOn, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode} from '../../src/codegen/index.js';
import type {OpenCodegenConfig} from '../../src/config/schema.js';

const doc: OpenAPIV3.Document = {
  openapi: '3.0.3',
  info: {title: 'T', version: '1'},
  paths: {
    '/report': {
      get: {tags: ['r'], operationId: 'getReport', responses: {'200': {description: 'OK'}}},
      head: {tags: ['r'], operationId: 'probeReport', responses: {'200': {description: 'OK'}}},
    },
    '/gone': {delete: {tags: ['r'], operationId: 'remove', responses: {'204': {description: 'Gone'}}}},
    '/named': {get: {tags: ['r'], operationId: 'named', responses: {'200': {description: 'OK'}, '201': {description: 'Created', content: {'text/plain': {schema: {type: 'string'}}}}}}},
  },
};

const typescript: OpenCodegenConfig = {source: 's', target: 't', codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}};
const csharp: OpenCodegenConfig = {source: 's', target: 't', language: 'csharp', codegen: {namespace: 'Test'}};

describe('a success response that declares no content', () => {
  for (const [name, config] of [['TypeScript', typescript], ['C#', csharp]] as const) {
    test(`${name}: one warning lists each such operation, and a 204, a HEAD or an operation with a body elsewhere is not listed`, () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        generateCode(structuredClone(doc), config);

        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0]![0]);
        expect(message).toContain('GET /report');
        expect(message).not.toContain('DELETE /gone');
        expect(message).not.toContain('HEAD /report');
        expect(message).not.toContain('GET /named');
        expect(message).toContain('declare its content type in the spec');
      } finally {
        warn.mockRestore();
      }
    });
  }
});
