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

/** Each language's config, acknowledging the given bodyless operations. */
const configs: [string, (acknowledgedBodylessOperations?: string[]) => OpenCodegenConfig][] = [
  [
    'TypeScript',
    (acknowledgedBodylessOperations) => ({
      source: 's',
      target: 't',
      codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null', acknowledgedBodylessOperations},
    }),
  ],
  ['C#', (acknowledgedBodylessOperations) => ({source: 's', target: 't', language: 'csharp', codegen: {namespace: 'Test', acknowledgedBodylessOperations}})],
];

describe('a success response that declares no content', () => {
  for (const [name, configWith] of configs) {
    test(`${name}: one warning lists each such operation, and a 204, a HEAD or an operation with a body elsewhere is not listed`, () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        generateCode(structuredClone(doc), configWith());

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

    test(`${name}: an operation listed in acknowledgedBodylessOperations is not warned about (T15)`, () => {
      const withBodyless = structuredClone(doc);
      withBodyless.paths['/health'] = {get: {tags: ['r'], responses: {'200': {description: 'OK'}}}};
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        // One by operationId, the other (which has none) as METHOD /path: nothing is left to warn about.
        generateCode(structuredClone(withBodyless), configWith(['getReport', 'GET /health']));
        expect(warn).not.toHaveBeenCalled();

        // An unlisted one still warns, alone.
        generateCode(structuredClone(withBodyless), configWith(['getReport']));
        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0]![0]);
        expect(message).toContain('GET /health');
        expect(message).not.toContain('GET /report');
      } finally {
        warn.mockRestore();
      }
    });
  }
});
