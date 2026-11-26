import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import {loadConfig, validateConfig} from '../../src/config/loader.js';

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
