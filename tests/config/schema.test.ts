import {describe, test, expect} from 'bun:test';
import {
  applyCSharpCodegenDefaults,
  resolveLanguage,
  type CSharpConfig,
  type TypeScriptConfig,
} from '../../src/config/schema.js';

// The config union's *type-level* guarantee (a C#-only option on a TypeScript
// config is a compile error) can't be asserted here, and can't be checked in by
// a fixture either — a file that must fail `tsc` would break `bun run typecheck`.
// It is verified out-of-band against a scratch file. What these tests cover is
// the runtime contract: which language a config resolves to, and the
// spec-pinned C# defaults.

describe('resolveLanguage', () => {
  test('absent language means typescript, so pre-existing configs are unchanged', () => {
    const config: TypeScriptConfig = {
      source: './openapi.json',
      target: './src/api',
      codegen: {
        dateType: 'string',
        enumType: 'constObject',
        propertyNameStyle: 'original',
        nullableType: 'null',
      },
    };

    expect(resolveLanguage(config)).toBe('typescript');
  });

  test('explicit csharp resolves to csharp', () => {
    const config: CSharpConfig = {
      source: './openapi.json',
      target: './Generated',
      language: 'csharp',
      codegen: {namespace: 'Contoso.Api.Client'},
    };

    expect(resolveLanguage(config)).toBe('csharp');
  });
});

describe('applyCSharpCodegenDefaults', () => {
  test('fills the spec-pinned defaults when only namespace is given', () => {
    expect(applyCSharpCodegenDefaults({namespace: 'Contoso.Api.Client'})).toEqual({
      namespace: 'Contoso.Api.Client',
      objectStyle: 'class',
      setterStyle: 'init',
      clientSuffix: 'Client',
    });
  });

  test('explicit options win over defaults', () => {
    expect(
      applyCSharpCodegenDefaults({
        namespace: 'Contoso.Api.Client',
        objectStyle: 'record',
        setterStyle: 'set',
        clientSuffix: 'Api',
      }),
    ).toEqual({
      namespace: 'Contoso.Api.Client',
      objectStyle: 'record',
      setterStyle: 'set',
      clientSuffix: 'Api',
    });
  });
});
