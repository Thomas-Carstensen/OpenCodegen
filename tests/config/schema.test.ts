import {describe, test, expect} from 'bun:test';
import {
  applyCSharpCodegenDefaults,
  resolveLanguage,
  type CSharpConfig,
  type TypeScriptConfig,
} from '../../src/config/schema.js';

// The type-level guarantee (a C#-only option on a TS config is a compile error) is verified out-of-band, not here — these tests cover only the runtime contract: language resolution and C# defaults.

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
      openEnums: false,
      numberType: 'double',
      dateTimeType: 'DateTimeOffset',
      additionalProperties: 'ignore',
      omitNullProperties: false,
      acknowledgedBodylessOperations: [],
      cleanTarget: true,
      clientInterfaces: false,
    });
  });

  test('explicit options win over defaults', () => {
    expect(
      applyCSharpCodegenDefaults({
        namespace: 'Contoso.Api.Client',
        objectStyle: 'record',
        setterStyle: 'set',
        clientSuffix: 'Api',
        openEnums: true,
        numberType: 'decimal',
        dateTimeType: 'DateTime',
        additionalProperties: 'extensionData',
        omitNullProperties: true,
        acknowledgedBodylessOperations: ['GET /health'],
        cleanTarget: false,
        clientInterfaces: true,
      }),
    ).toEqual({
      namespace: 'Contoso.Api.Client',
      objectStyle: 'record',
      setterStyle: 'set',
      clientSuffix: 'Api',
      openEnums: true,
      numberType: 'decimal',
      dateTimeType: 'DateTime',
      additionalProperties: 'extensionData',
      omitNullProperties: true,
      acknowledgedBodylessOperations: ['GET /health'],
      cleanTarget: false,
      clientInterfaces: true,
    });
  });
});
