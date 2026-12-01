import {describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseOpenApiSpec} from '../../src/parser/index.js';
import {SWAGGER2OPENAPI_INSTALL} from '../../src/parser/swagger2.js';
import {generateCode} from '../../src/codegen/index.js';

const SWAGGER_2_SPEC = join(import.meta.dir, '../fixtures/swagger-2.json');

describe('Swagger 2.0 (S4)', () => {
  test('is converted in memory when swagger2openapi is installed', async () => {
    const doc = await parseOpenApiSpec(SWAGGER_2_SPEC);

    expect(doc.openapi).toStartWith('3.0');
    // swagger2openapi rewrites a name a $ref cannot carry as it is; the name table then makes it `PageReport`.
    expect(Object.keys(doc.components?.schemas ?? {})).toEqual(['Report', 'Page_Report_']);
    expect(doc.paths['/reports']?.post?.requestBody).toBeDefined();
  });

  test('the converted document generates in both languages, springfox names included', async () => {
    const doc = await parseOpenApiSpec(SWAGGER_2_SPEC);

    const ts = generateCode(doc, {source: SWAGGER_2_SPEC, target: 'out', codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}});
    expect(ts.get('types.ts')).toContain('export interface PageReport {');
    expect(ts.get('energy-reports-client.ts')).toContain('Promise<PageReport>');

    const cs = generateCode(doc, {source: SWAGGER_2_SPEC, target: 'out', language: 'csharp', codegen: {namespace: 'Test.Api'}});
    expect(cs.get('EnergyReportsClient.cs')).toContain('Task<PageReport> GetReportsUsingGETAsync(');
  });

  test('without swagger2openapi, generation stops with the conversion hint and the install command', async () => {
    const parse = parseOpenApiSpec(SWAGGER_2_SPEC, async () => undefined);

    await expect(parse).rejects.toThrow('this is a Swagger 2.0 (OpenAPI 2.x) spec');
    await expect(parseOpenApiSpec(SWAGGER_2_SPEC, async () => undefined)).rejects.toThrow(SWAGGER2OPENAPI_INSTALL);
  });

  test('a Swagger version other than 2.0 is rejected as before, without trying to convert it', async () => {
    let loaded = false;
    const load = async () => {
      loaded = true;
      return undefined;
    };
    const dir = mkdtempSync(join(tmpdir(), 'opencodegen-swagger-'));
    try {
      writeFileSync(join(dir, 'old.json'), JSON.stringify({swagger: '1.2', info: {title: 'Old', version: '1'}, paths: {}}));
      await expect(parseOpenApiSpec(join(dir, 'old.json'), load)).rejects.toThrow('this is a Swagger 1.2 (OpenAPI 2.x) spec');
      expect(loaded).toBe(false);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});
