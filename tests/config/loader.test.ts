import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import {loadConfig, validateConfig} from '../../src/config/loader.js';
import {TS_CODEGEN_CHOICES} from '../../src/config/schema.js';

describe('validateConfig', () => {
  const check = (config: object) => () => validateConfig(config, 'cfg.ts');
  const base = {source: 's', target: 't'};

  test('rejects an unknown language', () => {
    expect(check({...base, language: 'java', codegen: {}})).toThrow("unknown `language` \"java\"");
  });

  test('rejects a missing codegen object', () => {
    expect(check({...base})).toThrow('missing `codegen` object');
  });

  test('requires a string namespace for csharp', () => {
    expect(check({...base, language: 'csharp', codegen: {}})).toThrow('`codegen.namespace` is required');
    expect(check({...base, language: 'csharp', codegen: {namespace: 5}})).toThrow('must be a string');
  });

  test.each(['', 'A..B', '1Abc', 'My-Api', 'Foo.class', 'Foo.'])('rejects namespace %p', (namespace) => {
    expect(check({...base, language: 'csharp', codegen: {namespace}})).toThrow('not a legal dotted C# identifier');
  });

  test.each([
    ['enumType', 'enums'],
    ['dateType', 'Datetime'],
    ['propertyNameStyle', 'snake'],
    ['nullableType', 'optional'],
    ['int64Type', 'long'],
    ['clientSuffix', 'Service'],
    ['methodNameStyle', 'path'],
  ])('rejects a typo in the TypeScript option %s, naming it and the legal values', (option, value) => {
    expect(check({...base, codegen: {[option]: value}})).toThrow(`unknown \`codegen.${option}\` "${value}"`);
  });

  test.each([
    ['objectStyle', 'struct'],
    ['setterStyle', 'private'],
    ['clientSuffix', 'Service'],
  ])('rejects a typo in the C# option %s', (option, value) => {
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', [option]: value}})).toThrow(
      `unknown \`codegen.${option}\` "${value}"`,
    );
  });

  test.each([
    ['numberType', 'float'],
    ['dateTimeType', 'DateOnly'],
    ['additionalProperties', 'keep'],
  ])('rejects a typo in the C# type option %s', (option, value) => {
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', [option]: value}})).toThrow(
      `unknown \`codegen.${option}\` "${value}"`,
    );
  });

  test('rejects a switch that is not a boolean, in each language that has it', () => {
    expect(check({...base, codegen: {openEnums: 'yes'}})).toThrow('`codegen.openEnums` must be true or false, got "yes"');
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', omitNullProperties: 1}})).toThrow(
      '`codegen.omitNullProperties` must be true or false, got 1',
    );
    expect(() => validateConfig({...base, language: 'csharp', codegen: {namespace: 'A.B', openEnums: true, omitNullProperties: false}}, 'c')).not.toThrow();
  });

  test('rejects openEnums beside a TypeScript enum, which cannot be widened', () => {
    expect(check({...base, codegen: {enumType: 'enum', openEnums: true}})).toThrow('`codegen.openEnums` cannot widen a TypeScript `enum`');
    expect(() => validateConfig({...base, codegen: {enumType: 'union', openEnums: true}}, 'c')).not.toThrow();
  });

  test('lists the legal values in the error, and accepts every legal one and an omitted option', () => {
    expect(check({...base, codegen: {enumType: 'enums'}})).toThrow("'constObject', 'union', 'enum'");
    for (const enumType of TS_CODEGEN_CHOICES.enumType) {
      expect(() => validateConfig({...base, codegen: {enumType}}, 'c')).not.toThrow();
    }
  });

  test.each(['operationName', 'schemaName', 'tagName'])('rejects a naming hook %s that is not a function, in both languages', (hook) => {
    expect(check({...base, codegen: {[hook]: 'Pets'}})).toThrow(`\`codegen.${hook}\` must be a function`);
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', [hook]: {}}})).toThrow(`\`codegen.${hook}\` must be a function`);
    expect(() => validateConfig({...base, codegen: {[hook]: () => undefined}}, 'c')).not.toThrow();
  });

  test('rejects the new switches when they are not booleans, in each language that has them', () => {
    expect(check({...base, codegen: {cleanTarget: 'no'}})).toThrow('`codegen.cleanTarget` must be true or false');
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', cleanTarget: 0}})).toThrow('`codegen.cleanTarget` must be true or false');
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', clientInterfaces: 'yes'}})).toThrow(
      '`codegen.clientInterfaces` must be true or false',
    );
  });

  test('acknowledgedBodylessOperations must be an array of strings, in both languages', () => {
    expect(check({...base, codegen: {acknowledgedBodylessOperations: 'GET /health'}})).toThrow(
      '`codegen.acknowledgedBodylessOperations` must be an array of strings',
    );
    expect(check({...base, language: 'csharp', codegen: {namespace: 'A.B', acknowledgedBodylessOperations: [1]}})).toThrow(
      '`codegen.acknowledgedBodylessOperations` must be an array of strings',
    );
    expect(() => validateConfig({...base, codegen: {acknowledgedBodylessOperations: ['GET /health', 'getReport']}}, 'c')).not.toThrow();
  });

  test('aggregateClientName must be a string, and needs clientInterfaces', () => {
    const csharp = (codegen: object) => check({...base, language: 'csharp', codegen: {namespace: 'A.B', ...codegen}});
    expect(csharp({clientInterfaces: true, aggregateClientName: 5})).toThrow('`codegen.aggregateClientName` must be a string');
    expect(csharp({aggregateClientName: 'ShopClient'})).toThrow('needs `codegen.clientInterfaces: true`');
    expect(csharp({clientInterfaces: true, aggregateClientName: 'ShopClient'})).not.toThrow();
  });

  test('source and target must be strings when given', () => {
    expect(check({source: 5, target: 't', codegen: {}})).toThrow('`source` must be a string, got 5');
    expect(check({source: 's', target: ['t'], codegen: {}})).toThrow('`target` must be a string');
    // Either may be left to --source and --target.
    expect(() => validateConfig({codegen: {}}, 'c')).not.toThrow();
  });

  test('accepts a dotted namespace and an omitted language', () => {
    expect(() => validateConfig({...base, language: 'csharp', codegen: {namespace: 'Contoso._Api.V2'}}, 'c')).not.toThrow();
    expect(() => validateConfig({...base, codegen: {}}, 'c')).not.toThrow();
  });
});

const fixturesDir = join(import.meta.dir, '../fixtures');

describe('loadConfig', () => {
  test('loads TypeScript config file', async () => {
    const config = await loadConfig(join(fixturesDir, 'valid.config.ts'));

    expect(config.source).toBe('./api.yaml');
    expect(config.target).toBe('./generated');
    expect(config.codegen.enumType).toBe('union');
  });

  test('loads JavaScript config file', async () => {
    const config = await loadConfig(join(fixturesDir, 'valid.config.js'));

    expect(config.source).toBe('./api.json');
    expect(config.target).toBe('./output');
  });

  test('loads config with defineConfig helper', async () => {
    const config = await loadConfig(join(fixturesDir, 'with-define-config.ts'));

    expect(config.source).toBeDefined();
    expect(config.target).toBeDefined();
  });

  test('throws for missing default export', async () => {
    await expect(loadConfig(join(fixturesDir, 'no-default-export.ts'))).rejects.toThrow(
      'has no default export',
    );
  });

  test('throws for non-existent file', async () => {
    await expect(loadConfig(join(fixturesDir, 'non-existent.config.ts'))).rejects.toThrow();
  });
});
