import {describe, expect, test, spyOn} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import type {CodegenConfig} from '../../src/config/schema.js';
import {generateCode} from '../../../src/codegen/index.js';
import {generateEnum, generateInterface, toCamelCase} from '../../../src/codegen/typescript/types.js';
import {generateTypes, typeContext} from '../../helpers/generators.js';

const createDoc = (schemas: Record<string, OpenAPIV3.SchemaObject>): OpenAPIV3.Document => ({
  openapi: '3.0.0',
  info: {title: 'Test', version: '1.0.0'},
  paths: {},
  components: {schemas},
});

const defaultConfig: CodegenConfig = {
  dateType: 'string',
  enumType: 'constObject',
  propertyNameStyle: 'original',
  nullableType: 'null',
};

describe('toCamelCase', () => {
  test('converts snake_case to camelCase', () => {
    expect(toCamelCase('user_name')).toBe('userName');
    expect(toCamelCase('created_at')).toBe('createdAt');
    expect(toCamelCase('user_id')).toBe('userId');
  });

  test('converts kebab-case to camelCase', () => {
    expect(toCamelCase('user-name')).toBe('userName');
    expect(toCamelCase('created-at')).toBe('createdAt');
  });

  test('handles mixed separators', () => {
    expect(toCamelCase('user_first-name')).toBe('userFirstName');
  });

  test('leaves camelCase unchanged', () => {
    expect(toCamelCase('userName')).toBe('userName');
    expect(toCamelCase('createdAt')).toBe('createdAt');
  });

  test('leaves single words unchanged', () => {
    expect(toCamelCase('name')).toBe('name');
    expect(toCamelCase('id')).toBe('id');
  });
});

describe('special property names', () => {
  test('quotes property names starting with @', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        '@type': {type: 'string'},
        '@id': {type: 'integer'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {JsonLd: schema});
    const result = generateInterface('JsonLd', schema, ctx);

    expect(result).toContain('"@type"?: string;');
    expect(result).toContain('"@id"?: number;');
  });

  test('quotes property names starting with numbers', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        '123': {type: 'string'},
        '0value': {type: 'string'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {NumericProps: schema});
    const result = generateInterface('NumericProps', schema, ctx);

    expect(result).toContain('"123"?: string;');
    expect(result).toContain('"0value"?: string;');
  });

  test('quotes property names with spaces', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        'full name': {type: 'string'},
        'zip code': {type: 'string'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {SpacedProps: schema});
    const result = generateInterface('SpacedProps', schema, ctx);

    expect(result).toContain('"full name"?: string;');
    expect(result).toContain('"zip code"?: string;');
  });

  test('does not quote valid identifiers', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        name: {type: 'string'},
        $ref: {type: 'string'}, // $ is valid at start
        _private: {type: 'string'}, // _ is valid at start
        camelCase: {type: 'string'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {ValidProps: schema});
    const result = generateInterface('ValidProps', schema, ctx);

    expect(result).toContain('name?: string;');
    expect(result).toContain('$ref?: string;');
    expect(result).toContain('_private?: string;');
    expect(result).toContain('camelCase?: string;');
    expect(result).not.toContain('"name"');
    expect(result).not.toContain('"$ref"');
  });

  test('escapes quotes, backslashes and line breaks in quoted property names', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        "it's": {type: 'string'},
        'a"b\\': {type: 'string'},
        'line\nbreak': {type: 'string'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {QuotedProp: schema});
    const result = generateInterface('QuotedProp', schema, ctx);

    expect(result).toContain(`"it's"?: string;`);
    expect(result).toContain(String.raw`"a\"b\\"?: string;`);
    expect(result).toContain(String.raw`"line\nbreak"?: string;`);
  });
});

describe('generateEnum', () => {
  const values = ['active', 'inactive', 'pending'];

  test('generates constObject style', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
    const result = generateEnum('Status', values, config);

    expect(result).toContain('export const Status = {');
    expect(result).toContain('Active: "active"');
    expect(result).toContain('Inactive: "inactive"');
    expect(result).toContain('Pending: "pending"');
    expect(result).toContain('} as const;');
    expect(result).toContain('export type Status = typeof Status[keyof typeof Status];');
  });

  test('generates union style', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'union'};
    const result = generateEnum('Status', values, config);

    expect(result).toBe('export type Status = "active" | "inactive" | "pending";');
  });

  test('openEnums widens constObject and union types to other values of their kind (S9)', () => {
    const constObject = generateEnum('Status', [...values, null], {...defaultConfig, openEnums: true});
    expect(constObject).toContain('export type Status = typeof Status[keyof typeof Status] | (string & {}) | null;');

    const union = generateEnum('Level', [1, 2], {...defaultConfig, enumType: 'union', openEnums: true});
    expect(union).toBe('export type Level = 1 | 2 | (number & {});');
  });

  test('generates TypeScript enum style', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'enum'};
    const result = generateEnum('Status', values, config);

    expect(result).toContain('export enum Status {');
    expect(result).toContain('Active = "active"');
    expect(result).toContain('Inactive = "inactive"');
    expect(result).toContain('Pending = "pending"');
  });

  test('handles snake_case enum values', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
    const result = generateEnum('Status', ['in_progress', 'not_started'], config);

    expect(result).toContain('InProgress: "in_progress"');
    expect(result).toContain('NotStarted: "not_started"');
  });

  test('handles numeric-prefixed values', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
    const result = generateEnum('Code', ['200_ok', '404_not_found'], config);

    // The shared identifier rule, with `_` before a leading digit, since identifiers can't start with one.
    expect(result).toContain('_200Ok: "200_ok"');
    expect(result).toContain('_404NotFound: "404_not_found"');
  });

  test('handles integer enum values (constObject)', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
    const result = generateEnum('StatusCode', [200, 404, 500], config);

    expect(result).toContain('_200: 200');
    expect(result).toContain('_404: 404');
    expect(result).toContain('_500: 500');
    expect(result).not.toContain('"200"');
  });

  test('handles integer enum values (union)', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'union'};
    const result = generateEnum('StatusCode', [200, 404, 500], config);

    expect(result).toBe('export type StatusCode = 200 | 404 | 500;');
  });

  test('handles integer enum values (enum)', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'enum'};
    const result = generateEnum('StatusCode', [1, 2, 3], config);

    expect(result).toContain('_1 = 1');
    expect(result).toContain('_2 = 2');
    expect(result).toContain('_3 = 3');
  });

  test('handles negative integer enum values', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
    const result = generateEnum('Temperature', [-10, 0, 10], config);

    expect(result).toContain('_Neg10: -10');
    expect(result).toContain('_0: 0');
    expect(result).toContain('_10: 10');
  });

  test('handles mixed string and integer enum values', () => {
    const config: CodegenConfig = {...defaultConfig, enumType: 'union'};
    const result = generateEnum('MixedEnum', ['auto', 0, 100], config);

    expect(result).toBe('export type MixedEnum = "auto" | 0 | 100;');
  });

  describe('x-enum-varnames', () => {
    test('uses varNames as keys (constObject)', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
      const result = generateEnum('ConsumptionType', [0, 1, 2], config, ['Electricity', 'Water', 'Heat']);

      expect(result).toContain('Electricity: 0');
      expect(result).toContain('Water: 1');
      expect(result).toContain('Heat: 2');
      expect(result).not.toContain('_0:');
      expect(result).not.toContain('_1:');
      expect(result).toContain('export type ConsumptionType = typeof ConsumptionType[keyof typeof ConsumptionType];');
    });

    test('uses varNames as members (enum)', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'enum'};
      const result = generateEnum('ConsumptionType', [0, 1, 2], config, ['Electricity', 'Water', 'Heat']);

      expect(result).toBe('export enum ConsumptionType {\n  Electricity = 0,\n  Water = 1,\n  Heat = 2,\n}');
    });

    test('handles non-sequential values ([Flags] enum, constObject)', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
      const result = generateEnum(
        'MeterHierarchy',
        [0, 1, 2, 3, 4, 6],
        config,
        ['LotMeter', 'EstateMeter', 'BuildingMeter', 'FloorMeter', 'RoomMeter', 'VirtualMeter'],
      );

      expect(result).toContain('LotMeter: 0');
      expect(result).toContain('EstateMeter: 1');
      expect(result).toContain('BuildingMeter: 2');
      expect(result).toContain('FloorMeter: 3');
      expect(result).toContain('RoomMeter: 4');
      expect(result).toContain('VirtualMeter: 6');
    });

    test('handles non-sequential values ([Flags] enum, enum)', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'enum'};
      const result = generateEnum(
        'FilePerm',
        [0, 1, 2, 4, 8],
        config,
        ['None', 'Read', 'Write', 'Execute', 'Delete'],
      );

      expect(result).toContain('None = 0');
      expect(result).toContain('Read = 1');
      expect(result).toContain('Write = 2');
      expect(result).toContain('Execute = 4');
      expect(result).toContain('Delete = 8');
    });

    test('union style ignores varNames (no representation possible)', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'union'};
      const result = generateEnum('ConsumptionType', [0, 1, 2], config, ['Electricity', 'Water', 'Heat']);

      expect(result).toBe('export type ConsumptionType = 0 | 1 | 2;');
    });

    test('falls back to value-derived keys when varNames absent', () => {
      const config: CodegenConfig = {...defaultConfig, enumType: 'constObject'};
      const result = generateEnum('StatusCode', [200, 404], config);
      expect(result).toContain('_200: 200');
      expect(result).toContain('_404: 404');
    });

    test.each([
      ['code', 'A: 1, B: (() => { throw 1 })()'],
      ['a space', 'Two words'],
      ['a leading digit', '1st'],
      ['a reserved word', 'class'],
    ])('an entry that is not a plain identifier (%s) stops generation in every style, naming it', (_what, entry) => {
      for (const enumType of ['constObject', 'union', 'enum'] as const) {
        expect(() => generateEnum('Level', [0, 1], {...defaultConfig, enumType}, ['Low', entry])).toThrow(
          `Schema 'Level': the enum member name ${JSON.stringify(entry)} (from 'x-enum-varnames' or 'x-enumNames') is not a valid TypeScript identifier`,
        );
      }
    });
  });

  test('string values are escaped string literals, so a quote, backslash or line break cannot end them', () => {
    const value = `'"\\\n\`\${x}`;
    for (const enumType of ['constObject', 'union', 'enum'] as const) {
      expect(generateEnum('Payload', [value], {...defaultConfig, enumType})).toContain(JSON.stringify(value));
    }
  });
});

describe('spec text in comments', () => {
  test('a */ in a schema or property description cannot end the comment', () => {
    const result = generateTypes(
      createDoc({
        Widget: {
          description: 'ends here */ throw 1; /*',
          type: 'object',
          properties: {name: {type: 'string', description: 'also */ here', example: '*/'}},
        },
      }),
      defaultConfig,
    );

    expect(result).not.toContain('*/ throw');
    expect(result).toContain('ends here *\\/ throw 1; /*');
    expect(result).toContain('also *\\/ here');
    expect(result).toContain('@example "*\\/"');
  });
});

describe('spec names emitted as identifiers', () => {
  test('a schema name and its $ref targets are emitted as the identifier the name table settles', () => {
    const doc = createDoc({
      'Page«List«Item»»': {type: 'object', properties: {size: {type: 'integer'}}},
      Holder: {type: 'object', properties: {page: {$ref: '#/components/schemas/Page%C2%ABList%C2%ABItem%C2%BB%C2%BB'}}},
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface PageListItem {');
    expect(result).toContain('page?: PageListItem;');
  });

  test('a schema name holding code becomes an identifier, so none of it runs', () => {
    const evil = 'X {} export const y = (() => { throw 1 })(); interface Z';
    const doc = createDoc({[evil]: {type: 'object'}, Ok: {type: 'object', properties: {x: {$ref: `#/components/schemas/${evil}`}}}});

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface XExportConstYThrow1InterfaceZ {}');
    expect(result).toContain('x?: XExportConstYThrow1InterfaceZ;');
  });
});

describe('x-enum-varnames extension via generateTypes', () => {
  test('top-level integer enum reads x-enum-varnames (enum style)', () => {
    const schema = {
      type: 'integer',
      enum: [0, 1, 2],
      'x-enum-varnames': ['Electricity', 'Water', 'Heat'],
    } as unknown as OpenAPIV3.SchemaObject;
    const doc = createDoc({ConsumptionType: schema});

    const result = generateTypes(doc, {enumType: 'enum'});

    expect(result).toContain('export enum ConsumptionType {');
    expect(result).toContain('Electricity = 0');
    expect(result).toContain('Water = 1');
    expect(result).toContain('Heat = 2');
  });

  test('top-level integer enum reads x-enum-varnames (constObject style)', () => {
    const schema = {
      type: 'integer',
      enum: [0, 1, 2, 3, 4, 6],
      'x-enum-varnames': ['LotMeter', 'EstateMeter', 'BuildingMeter', 'FloorMeter', 'RoomMeter', 'VirtualMeter'],
    } as unknown as OpenAPIV3.SchemaObject;
    const doc = createDoc({MeterHierarchy: schema});

    const result = generateTypes(doc, {enumType: 'constObject'});

    expect(result).toContain('LotMeter: 0');
    expect(result).toContain('VirtualMeter: 6');
  });

  test('inline integer enum reads x-enum-varnames', () => {
    const enumSchema = {
      type: 'integer',
      enum: [0, 1],
      'x-enum-varnames': ['Off', 'On'],
    } as unknown as OpenAPIV3.SchemaObject;
    const parent: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {state: enumSchema},
    };
    const doc = createDoc({Device: parent});

    const result = generateTypes(doc, {enumType: 'enum'});

    expect(result).toContain('export enum DeviceState {');
    expect(result).toContain('Off = 0');
    expect(result).toContain('On = 1');
  });

  test("NSwag's x-enumNames names the members when x-enum-varnames is absent, and x-enum-varnames wins beside it", () => {
    const doc = createDoc({
      Nswag: {type: 'integer', enum: [0, 1], 'x-enumNames': ['Ascending', 'Descending']},
      Both: {type: 'integer', enum: [0, 1], 'x-enum-varnames': ['Off', 'On'], 'x-enumNames': ['Ignored', 'AlsoIgnored']},
    } as unknown as Record<string, OpenAPIV3.SchemaObject>);

    const result = generateTypes(doc, {enumType: 'constObject'});

    expect(result).toContain('Ascending: 0');
    expect(result).toContain('Descending: 1');
    expect(result).toContain('Off: 0');
    expect(result).not.toContain('Ignored');
  });

  test('a malformed x-enumNames is reported under its own name', () => {
    const doc = createDoc({Bad: {type: 'integer', enum: [0, 1], 'x-enumNames': ['Only']}} as unknown as Record<string, OpenAPIV3.SchemaObject>);

    expect(() => generateTypes(doc, {enumType: 'enum'})).toThrow(/Bad.*'x-enumNames' length \(1\)/);
  });

  test('mismatched x-enum-varnames length throws clear error', () => {
    const schema = {
      type: 'integer',
      enum: [0, 1, 2],
      'x-enum-varnames': ['Electricity', 'Water'],
    } as unknown as OpenAPIV3.SchemaObject;
    const doc = createDoc({ConsumptionType: schema});

    expect(() => generateTypes(doc, {enumType: 'enum'})).toThrow(
      /ConsumptionType.*x-enum-varnames.*length.*2.*does not match.*enum.*length.*3/,
    );
  });

  test('non-array x-enum-varnames throws clear error', () => {
    const schema = {
      type: 'integer',
      enum: [0, 1],
      'x-enum-varnames': 'Electricity,Water',
    } as unknown as OpenAPIV3.SchemaObject;
    const doc = createDoc({Bad: schema});

    expect(() => generateTypes(doc, {enumType: 'enum'})).toThrow(
      /Bad.*x-enum-varnames.*must be an array of strings/,
    );
  });

  test('absent x-enum-varnames preserves existing fallback (integer enum keys derived from values)', () => {
    const schema: OpenAPIV3.SchemaObject = {
      type: 'integer',
      enum: [0, 1, 2],
    };
    const doc = createDoc({UnnamedEnum: schema});

    const result = generateTypes(doc, {enumType: 'constObject'});

    expect(result).toContain('_0: 0');
    expect(result).toContain('_1: 1');
    expect(result).toContain('_2: 2');
  });

  test('string enum still works without x-enum-varnames (regression guard)', () => {
    const schema: OpenAPIV3.SchemaObject = {
      type: 'string',
      enum: ['active', 'inactive'],
    };
    const doc = createDoc({Status: schema});

    const result = generateTypes(doc, {enumType: 'constObject'});

    expect(result).toContain('Active: "active"');
    expect(result).toContain('Inactive: "inactive"');
  });
});

describe('enum-keyed dictionaries (x-dictionary-key)', () => {
  const keyedDoc = (extra: Record<string, unknown> = {}): OpenAPIV3.Document =>
    createDoc({
      MeterBillingType: {type: 'integer', enum: [0, 1], 'x-enum-varnames': ['Billing', 'Bi']},
      Unrelated: {type: 'integer', enum: [0], 'x-enum-varnames': ['Only']},
      BillingCounts: {
        type: 'object',
        'x-dictionary-key': '#/components/schemas/MeterBillingType',
        additionalProperties: {type: 'integer'},
      },
      Summary: {
        type: 'object',
        required: ['counts'],
        properties: {
          counts: {
            type: 'object',
            'x-dictionary-key': '#/components/schemas/MeterBillingType',
            additionalProperties: {type: 'integer'},
          },
          optionalCounts: {
            type: ['object', 'null'],
            'x-dictionary-key': '#/components/schemas/MeterBillingType',
            additionalProperties: {type: 'integer'},
          },
          named: {$ref: '#/components/schemas/BillingCounts'},
        },
      },
      ...extra,
    } as unknown as Record<string, OpenAPIV3.SchemaObject>);

  test('the key type is keyof typeof the enum under constObject and enum, emitted directly after the enum', () => {
    for (const enumType of ['constObject', 'enum'] as const) {
      const result = generateTypes(keyedDoc(), {enumType});
      expect(result).toContain('export type MeterBillingTypeKey = keyof typeof MeterBillingType;');
      expect(result.indexOf('MeterBillingTypeKey =')).toBeLessThan(result.indexOf('Unrelated'));
    }
  });

  test('openEnums widens the enum but leaves its key type to the declared members', () => {
    const result = generateTypes(keyedDoc(), {enumType: 'union', openEnums: true});
    expect(result).toContain('export type MeterBillingType = 0 | 1 | (number & {});');
    expect(result).toContain('export type MeterBillingTypeKey = "Billing" | "Bi";');
  });

  test('the key type is the literal union of the member names under union', () => {
    const result = generateTypes(keyedDoc(), {enumType: 'union'});

    expect(result).toContain('export type MeterBillingTypeKey = "Billing" | "Bi";');
  });

  test('only enums used as dictionary keys get a key type', () => {
    expect(generateTypes(keyedDoc(), {})).not.toContain('UnrelatedKey');
  });

  test('a property and a named dictionary schema get the same record over the key type', () => {
    const result = generateTypes(keyedDoc(), {});

    expect(result).toContain('export type BillingCounts = Partial<Record<MeterBillingTypeKey, number>>;');
    expect(result).toContain('counts: Partial<Record<MeterBillingTypeKey, number>>;');
    expect(result).toContain('optionalCounts?: Partial<Record<MeterBillingTypeKey, number>> | null;');
    expect(result).toContain('named?: BillingCounts;');
  });

  test('a key type name colliding with a schema stops generation naming both', () => {
    const doc = keyedDoc({MeterBillingTypeKey: {type: 'string'}});

    expect(() => generateTypes(doc, {})).toThrow(/Enum 'MeterBillingType'.*key type 'MeterBillingTypeKey'.*collides with the components.schemas entry 'MeterBillingTypeKey'/);
  });

  test('a broken extension stops generation with its location', () => {
    const doc = keyedDoc({Broken: {type: 'object', 'x-dictionary-key': 'MeterBillingType', additionalProperties: true}});

    expect(() => generateTypes(doc, {})).toThrow(/Dictionary at 'Broken'/);
  });

  test("an NSwag spec's x-dictionaryKey and x-enumNames give the same record as our extensions", () => {
    const doc = createDoc({
      ConnectionStatus: {type: 'integer', enum: [0, 1], 'x-enumNames': ['Online', 'Offline']},
      Summary: {
        type: 'object',
        required: ['counts'],
        properties: {
          counts: {
            type: 'object',
            'x-dictionaryKey': {$ref: '#/components/schemas/ConnectionStatus'},
            additionalProperties: {type: 'integer'},
          },
        },
      },
    } as unknown as Record<string, OpenAPIV3.SchemaObject>);

    const result = generateTypes(doc, {});

    expect(result).toContain('Online: 0');
    expect(result).toContain('counts: Partial<Record<ConnectionStatusKey, number>>;');
  });

  test("an NSwag x-dictionaryKey on a string enum keeps the dictionary string-keyed, as NSwag writes it for every enum key", () => {
    const doc = createDoc({
      Status: {type: 'string', enum: ['online', 'offline']},
      Summary: {
        type: 'object',
        required: ['counts'],
        properties: {
          counts: {type: 'object', 'x-dictionaryKey': {$ref: '#/components/schemas/Status'}, additionalProperties: {type: 'integer'}},
        },
      },
    } as unknown as Record<string, OpenAPIV3.SchemaObject>);

    const result = generateTypes(doc, {});

    expect(result).toContain('counts: Record<string, number>;');
    expect(result).not.toContain('StatusKey');
  });

  test('generateCode warns once about an unused NSwag x-dictionaryKey, naming the dictionary and the reason', () => {
    const doc = createDoc({
      Status: {type: 'string', enum: ['online', 'offline']},
      Summary: {
        type: 'object',
        properties: {
          counts: {type: 'object', 'x-dictionaryKey': {$ref: '#/components/schemas/Status'}, additionalProperties: {type: 'integer'}},
        },
      },
    } as unknown as Record<string, OpenAPIV3.SchemaObject>);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      generateCode(doc, {source: 's', target: 't', codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}});

      const messages = warn.mock.calls.map((call) => String(call[0])).filter((m) => m.includes('x-dictionaryKey'));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Summary.properties.counts: key enum 'Status' is a string enum");
    } finally {
      warn.mockRestore();
    }
  });
});

describe('generateInterface', () => {
  test('generates interface with primitive properties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        id: {type: 'integer'},
        name: {type: 'string'},
        active: {type: 'boolean'},
        score: {type: 'number'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('export interface User {');
    expect(result).toContain('id?: number;');
    expect(result).toContain('name?: string;');
    expect(result).toContain('active?: boolean;');
    expect(result).toContain('score?: number;');
  });

  test('handles required properties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      required: ['id', 'name'],
      properties: {
        id: {type: 'integer'},
        name: {type: 'string'},
        tag: {type: 'string'},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('id: number;');
    expect(result).toContain('name: string;');
    expect(result).toContain('tag?: string;');
  });

  test('handles nullable properties with null type', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        name: {type: 'string', nullable: true},
      },
    };

    const config: CodegenConfig = {...defaultConfig, nullableType: 'null'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('name?: string | null;');
  });

  test('optional + nullable with nullableType: "undefined" omits redundant `| undefined`', () => {
    // `?:` already implies `undefined` under strictNullChecks; emitting both is noise.
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        name: {type: 'string', nullable: true},
      },
    };

    const config: CodegenConfig = {...defaultConfig, nullableType: 'undefined'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('name?: string;');
    expect(result).not.toContain('| undefined');
  });

  test('required + nullable with nullableType: "undefined" is optional, since undefined is how its null arrives (T17)', () => {
    // A required `name: string | undefined` would make every literal spell out `name: undefined`.
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      required: ['name'],
      properties: {
        name: {type: 'string', nullable: true},
      },
    };

    const config: CodegenConfig = {...defaultConfig, nullableType: 'undefined'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('name?: string;');
    expect(generateInterface('User', schema, typeContext(doc, defaultConfig, {User: schema}))).toContain('name: string | null;');
  });

  test('handles date formats with string config', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        createdAt: {type: 'string', format: 'date-time'},
        birthday: {type: 'string', format: 'date'},
      },
    };

    const config: CodegenConfig = {...defaultConfig, dateType: 'string'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('createdAt?: string;');
    expect(result).toContain('birthday?: string;');
  });

  test('handles date formats with Date config', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        createdAt: {type: 'string', format: 'date-time'},
        birthday: {type: 'string', format: 'date'},
      },
    };

    const config: CodegenConfig = {...defaultConfig, dateType: 'Date'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('createdAt?: Date;');
    expect(result).toContain('birthday?: Date;');
  });

  test('handles date formats with dayjs config', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        createdAt: {type: 'string', format: 'date-time'},
        birthday: {type: 'string', format: 'date'},
      },
    };

    const config: CodegenConfig = {...defaultConfig, dateType: 'dayjs'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('createdAt?: Dayjs;');
    expect(result).toContain('birthday?: Dayjs;');
    expect(ctx.usesDayjs).toBe(true);
  });

  test('handles array properties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        tags: {type: 'array', items: {type: 'string'}},
        scores: {type: 'array', items: {type: 'number'}},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('tags?: string[];');
    expect(result).toContain('scores?: number[];');
  });

  test('handles $ref properties', () => {
    const doc = createDoc({
      Category: {type: 'object', properties: {name: {type: 'string'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        category: {$ref: '#/components/schemas/Category'} as OpenAPIV3.ReferenceObject,
      },
    };

    const ctx = typeContext(doc, defaultConfig, {Product: schema});
    const result = generateInterface('Product', schema, ctx);

    expect(result).toContain('category?: Category;');
  });

  test('handles array of $ref', () => {
    const doc = createDoc({
      Tag: {type: 'object', properties: {name: {type: 'string'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        tags: {type: 'array', items: {$ref: '#/components/schemas/Tag'} as OpenAPIV3.ReferenceObject},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {Product: schema});
    const result = generateInterface('Product', schema, ctx);

    expect(result).toContain('tags?: Tag[];');
  });

  test('extracts inline enums', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        status: {type: 'string', enum: ['active', 'inactive']},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('status?: UserStatus;');
    expect(ctx.inlineEnums).toHaveLength(1);
    expect(ctx.inlineEnums[0].name).toBe('UserStatus');
    expect(ctx.inlineEnums[0].values).toEqual(['active', 'inactive']);
  });

  test('handles integer enums in properties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        priority: {type: 'integer', enum: [1, 2, 3]},
      },
    };

    const ctx = typeContext(doc, defaultConfig, {Task: schema});
    const result = generateInterface('Task', schema, ctx);

    expect(result).toContain('priority?: TaskPriority;');
    expect(ctx.inlineEnums).toHaveLength(1);
    expect(ctx.inlineEnums[0].values).toEqual([1, 2, 3]);
  });

  test('converts property names to camelCase when configured', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        user_name: {type: 'string'},
        created_at: {type: 'string', format: 'date-time'},
      },
    };

    const config: CodegenConfig = {...defaultConfig, propertyNameStyle: 'camelCase'};
    const ctx = typeContext(doc, config, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('userName?: string;');
    expect(result).toContain('createdAt?: string;');
    expect(result).not.toContain('user_name');
    expect(result).not.toContain('created_at');
  });

  test('generates top-level enum schema', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'string',
      enum: ['active', 'inactive'],
    };

    const ctx = typeContext(doc, defaultConfig, {Status: schema});
    const result = generateInterface('Status', schema, ctx);

    expect(result).toContain('export const Status = {');
    expect(result).toContain('Active: "active"');
  });

  test('generates type alias for non-object schemas', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'string',
    };

    const ctx = typeContext(doc, defaultConfig, {UserId: schema});
    const result = generateInterface('UserId', schema, ctx);

    expect(result).toBe('export type UserId = string;');
  });

  test('generates empty interface for object without properties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
    };

    const ctx = typeContext(doc, defaultConfig, {Empty: schema});
    const result = generateInterface('Empty', schema, ctx);

    expect(result).toContain('export interface Empty {}');
  });

  test('generates Record type for pure dictionary (additionalProperties only)', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      additionalProperties: {type: 'string'},
    };

    const ctx = typeContext(doc, defaultConfig, {StringMap: schema});
    const result = generateInterface('StringMap', schema, ctx);

    expect(result).toBe('export type StringMap = Record<string, string>;');
  });

  test('generates Record<string, unknown> for additionalProperties: true', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      additionalProperties: true,
    };

    const ctx = typeContext(doc, defaultConfig, {AnyMap: schema});
    const result = generateInterface('AnyMap', schema, ctx);

    expect(result).toBe('export type AnyMap = Record<string, unknown>;');
  });

  test('generates interface with index signature for props + additionalProperties: true', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        id: {type: 'integer'},
      },
      additionalProperties: true,
    };

    const ctx = typeContext(doc, defaultConfig, {UserData: schema});
    const result = generateInterface('UserData', schema, ctx);

    expect(result).toContain('export interface UserData {');
    expect(result).toContain('id?: number;');
    expect(result).toContain('[key: string]: unknown;');
  });

  test('generates intersection type for props + typed additionalProperties', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: {
        id: {type: 'integer'},
      },
      additionalProperties: {type: 'string'},
    };

    const ctx = typeContext(doc, defaultConfig, {MixedData: schema});
    const result = generateInterface('MixedData', schema, ctx);

    expect(result).toContain('export type MixedData =');
    expect(result).toContain('id?: number;');
    expect(result).toContain('& Record<string, string>');
  });

  test('handles additionalProperties with $ref', () => {
    const doc = createDoc({
      Value: {type: 'object', properties: {data: {type: 'string'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      additionalProperties: {$ref: '#/components/schemas/Value'} as OpenAPIV3.ReferenceObject,
    };

    const ctx = typeContext(doc, defaultConfig, {ValueMap: schema});
    const result = generateInterface('ValueMap', schema, ctx);

    expect(result).toBe('export type ValueMap = Record<string, Value>;');
  });

  test('generates interface extends for allOf with single $ref', () => {
    const doc = createDoc({
      Animal: {type: 'object', properties: {name: {type: 'string'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      allOf: [
        {$ref: '#/components/schemas/Animal'} as OpenAPIV3.ReferenceObject,
        {
          type: 'object',
          properties: {
            breed: {type: 'string'},
          },
        },
      ],
    };

    const ctx = typeContext(doc, defaultConfig, {Dog: schema});
    const result = generateInterface('Dog', schema, ctx);

    expect(result).toContain('export interface Dog extends Animal {');
    expect(result).toContain('breed?: string;');
  });

  test('generates interface extends with no additional properties', () => {
    const doc = createDoc({
      Animal: {type: 'object', properties: {name: {type: 'string'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      allOf: [{$ref: '#/components/schemas/Animal'} as OpenAPIV3.ReferenceObject],
    };

    const ctx = typeContext(doc, defaultConfig, {Pet: schema});
    const result = generateInterface('Pet', schema, ctx);

    expect(result).toBe('export interface Pet extends Animal {}');
  });

  test('extends every ref of an allOf with several refs to interfaces, without a warning', () => {
    const doc = createDoc({
      Named: {type: 'object', properties: {name: {type: 'string'}}},
      Aged: {type: 'object', properties: {age: {type: 'integer'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      allOf: [
        {$ref: '#/components/schemas/Named'} as OpenAPIV3.ReferenceObject,
        {$ref: '#/components/schemas/Aged'} as OpenAPIV3.ReferenceObject,
      ],
    };

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = typeContext(doc, defaultConfig, {Person: schema});
    const result = generateInterface('Person', schema, ctx);
    const warnings = warnSpy.mock.calls.length;
    warnSpy.mockRestore();

    expect(result).toBe('export interface Person extends Named, Aged {}');
    expect(warnings).toBe(0);
  });

  test('intersects an allOf whose ref is not an interface, with one warning, keeping the own properties', () => {
    const doc = createDoc({
      Named: {type: 'object', properties: {name: {type: 'string'}}},
      Kind: {oneOf: [{$ref: '#/components/schemas/Named'}, {type: 'string'}]},
    });
    const schema: OpenAPIV3.SchemaObject = {
      allOf: [
        {$ref: '#/components/schemas/Named'} as OpenAPIV3.ReferenceObject,
        {$ref: '#/components/schemas/Kind'} as OpenAPIV3.ReferenceObject,
      ],
      properties: {extra: {type: 'string'}},
    };

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = typeContext(doc, defaultConfig, {Thing: schema});
    const result = generateInterface('Thing', schema, ctx);
    const warnings = warnSpy.mock.calls.map((call) => String(call[0]));
    warnSpy.mockRestore();

    expect(result).toBe('export type Thing = Named & Kind & { extra?: string };');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("'Kind'");
  });

  test('generates union type for oneOf', () => {
    const doc = createDoc({
      Cat: {type: 'object', properties: {meows: {type: 'boolean'}}},
      Dog: {type: 'object', properties: {barks: {type: 'boolean'}}},
    });
    const schema: OpenAPIV3.SchemaObject = {
      oneOf: [
        {$ref: '#/components/schemas/Cat'} as OpenAPIV3.ReferenceObject,
        {$ref: '#/components/schemas/Dog'} as OpenAPIV3.ReferenceObject,
      ],
    };

    const ctx = typeContext(doc, defaultConfig, {Pet: schema});
    const result = generateInterface('Pet', schema, ctx);

    expect(result).toBe('export type Pet = Cat | Dog;');
  });

  test('generates union type for anyOf', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      anyOf: [{type: 'string'}, {type: 'integer'}],
    };

    const ctx = typeContext(doc, defaultConfig, {FlexibleId: schema});
    const result = generateInterface('FlexibleId', schema, ctx);

    expect(result).toBe('export type FlexibleId = string | number;');
  });

  test('generates union type for oneOf with inline schemas', () => {
    const doc = createDoc({});
    const schema: OpenAPIV3.SchemaObject = {
      oneOf: [
        {type: 'object', properties: {code: {type: 'string'}}},
        {type: 'object', properties: {id: {type: 'integer'}}},
      ],
    };

    const ctx = typeContext(doc, defaultConfig, {Identifier: schema});
    const result = generateInterface('Identifier', schema, ctx);

    expect(result).toContain('export type Identifier =');
    expect(result).toContain('code?: string');
    expect(result).toContain('id?: number');
    expect(result).toContain(' | ');
  });
});

describe('discriminator', () => {
  test('generates literal type for discriminator property', () => {
    const doc = createDoc({
      Pet: {
        oneOf: [
          {$ref: '#/components/schemas/Cat'} as OpenAPIV3.ReferenceObject,
          {$ref: '#/components/schemas/Dog'} as OpenAPIV3.ReferenceObject,
        ],
        discriminator: {
          propertyName: 'petType',
          mapping: {
            cat: '#/components/schemas/Cat',
            dog: '#/components/schemas/Dog',
          },
        },
      } as OpenAPIV3.SchemaObject,
      Cat: {
        type: 'object',
        properties: {
          petType: {type: 'string'},
          meows: {type: 'boolean'},
        },
      },
      Dog: {
        type: 'object',
        properties: {
          petType: {type: 'string'},
          barks: {type: 'boolean'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('petType: "cat"');
    expect(result).toContain('petType: "dog"');
    expect(result).toContain('export type Pet = Cat | Dog');
  });

  test('uses the exact schema name as default discriminator value when no mapping', () => {
    const doc = createDoc({
      Animal: {
        oneOf: [
          {$ref: '#/components/schemas/Cat'} as OpenAPIV3.ReferenceObject,
        ],
        discriminator: {
          propertyName: 'type',
        },
      } as OpenAPIV3.SchemaObject,
      Cat: {
        type: 'object',
        properties: {
          type: {type: 'string'},
          name: {type: 'string'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('type: "Cat"');
    expect(result).not.toContain('type: "cat"');
  });

  test('an unmapped variant keeps its exact name next to mapped ones', () => {
    const doc = createDoc({
      Animal: {
        oneOf: [
          {$ref: '#/components/schemas/Cat'} as OpenAPIV3.ReferenceObject,
          {$ref: '#/components/schemas/Dog'} as OpenAPIV3.ReferenceObject,
        ],
        discriminator: {propertyName: 'type', mapping: {kitty: 'Cat'}},
      } as OpenAPIV3.SchemaObject,
      Cat: {type: 'object', properties: {type: {type: 'string'}}},
      Dog: {type: 'object', properties: {type: {type: 'string'}}},
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('type: "kitty"');
    expect(result).toContain('type: "Dog"');
  });

  test('discriminator property is always required', () => {
    const doc = createDoc({
      Response: {
        oneOf: [
          {$ref: '#/components/schemas/Success'} as OpenAPIV3.ReferenceObject,
        ],
        discriminator: {
          propertyName: 'status',
          mapping: {
            ok: '#/components/schemas/Success',
          },
        },
      } as OpenAPIV3.SchemaObject,
      Success: {
        type: 'object',
        properties: {
          status: {type: 'string'},
          data: {type: 'string'},
        },
        // status is deliberately not in required array — must still be non-optional as the discriminator
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('status: "ok"');
    expect(result).not.toContain('status?: "ok"');
    expect(result).toContain('data?: string');
  });
});

describe('circular refs', () => {
  test('handles direct circular reference (Pet → Owner → Pet)', () => {
    const doc = createDoc({
      Pet: {
        type: 'object',
        properties: {
          name: {type: 'string'},
          owner: {$ref: '#/components/schemas/Owner'} as OpenAPIV3.ReferenceObject,
        },
      },
      Owner: {
        type: 'object',
        properties: {
          name: {type: 'string'},
          pets: {
            type: 'array',
            items: {$ref: '#/components/schemas/Pet'} as OpenAPIV3.ReferenceObject,
          },
        },
      },
    });

    // Should not hang or throw - circular refs are handled by returning type names
    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface Pet {');
    expect(result).toContain('owner?: Owner;');
    expect(result).toContain('export interface Owner {');
    expect(result).toContain('pets?: Pet[];');
  });

  test('handles self-referential schema (Tree with children)', () => {
    const doc = createDoc({
      TreeNode: {
        type: 'object',
        properties: {
          value: {type: 'string'},
          children: {
            type: 'array',
            items: {$ref: '#/components/schemas/TreeNode'} as OpenAPIV3.ReferenceObject,
          },
          parent: {$ref: '#/components/schemas/TreeNode'} as OpenAPIV3.ReferenceObject,
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface TreeNode {');
    expect(result).toContain('children?: TreeNode[];');
    expect(result).toContain('parent?: TreeNode;');
  });

  test('handles longer circular chain (A → B → C → A)', () => {
    const doc = createDoc({
      A: {
        type: 'object',
        properties: {
          b: {$ref: '#/components/schemas/B'} as OpenAPIV3.ReferenceObject,
        },
      },
      B: {
        type: 'object',
        properties: {
          c: {$ref: '#/components/schemas/C'} as OpenAPIV3.ReferenceObject,
        },
      },
      C: {
        type: 'object',
        properties: {
          a: {$ref: '#/components/schemas/A'} as OpenAPIV3.ReferenceObject,
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface A {');
    expect(result).toContain('b?: B;');
    expect(result).toContain('export interface B {');
    expect(result).toContain('c?: C;');
    expect(result).toContain('export interface C {');
    expect(result).toContain('a?: A;');
  });

  test('handles circular ref in allOf inheritance', () => {
    const doc = createDoc({
      Node: {
        type: 'object',
        properties: {
          id: {type: 'string'},
        },
      },
      LinkedNode: {
        allOf: [
          {$ref: '#/components/schemas/Node'} as OpenAPIV3.ReferenceObject,
          {
            type: 'object',
            properties: {
              next: {$ref: '#/components/schemas/LinkedNode'} as OpenAPIV3.ReferenceObject,
              prev: {$ref: '#/components/schemas/LinkedNode'} as OpenAPIV3.ReferenceObject,
            },
          },
        ],
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface LinkedNode extends Node {');
    expect(result).toContain('next?: LinkedNode;');
    expect(result).toContain('prev?: LinkedNode;');
  });
});

describe('allOf with own properties', () => {
  test("keeps a schema's own properties beside a single allOf ref (the trial's ListResponse)", () => {
    const doc = createDoc({
      Response: {type: 'object', properties: {links: {type: 'array', items: {type: 'string'}}}},
      ListResponse: {
        allOf: [{$ref: '#/components/schemas/Response'}],
        required: ['metadata'],
        properties: {metadata: {type: 'object', properties: {totalItems: {type: 'integer'}}}},
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface ListResponse extends Response {');
    expect(result).toContain('metadata: { totalItems?: number };');
  });

  test("an own property replaces the member's of the same name, which stays required when the member required it", () => {
    const doc = createDoc({
      Base: {type: 'object', required: ['id'], properties: {id: {type: 'integer'}, name: {type: 'string'}}},
      Derived: {
        allOf: [{$ref: '#/components/schemas/Base'}, {type: 'object', properties: {extra: {type: 'boolean'}}}],
        properties: {id: {type: 'string'}},
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface Derived extends Omit<Base, "id"> {');
    expect(result).toContain('extra?: boolean;');
    expect(result).toContain('id: string;');
  });

  test('a discriminator literal narrows the inherited property rather than replacing it', () => {
    const doc = createDoc({
      AnyPet: {oneOf: [{$ref: '#/components/schemas/Cat'}], discriminator: {propertyName: 'petType'}},
      Pet: {type: 'object', properties: {petType: {type: 'string'}}},
      Cat: {allOf: [{$ref: '#/components/schemas/Pet'}, {type: 'object', properties: {petType: {type: 'string'}}}]},
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface Cat extends Pet {');
    expect(result).toContain('petType: "Cat";');
  });
});

describe('generateTypes', () => {
  test('generates header comment', () => {
    const doc = createDoc({
      User: {type: 'object', properties: {id: {type: 'integer'}}},
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('// Generated by OpenCodegen - do not edit manually');
  });

  test('generates multiple interfaces', () => {
    const doc = createDoc({
      User: {type: 'object', properties: {id: {type: 'integer'}}},
      Product: {type: 'object', properties: {name: {type: 'string'}}},
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface User {');
    expect(result).toContain('export interface Product {');
  });

  test('generates inline enums before interfaces', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          status: {type: 'string', enum: ['active', 'inactive']},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    const enumIndex = result.indexOf('// Inline enums');
    const schemaIndex = result.indexOf('// Schemas');
    expect(enumIndex).toBeLessThan(schemaIndex);
    expect(result).toContain('UserStatus');
  });

  test('returns comment when no schemas', () => {
    const doc: OpenAPIV3.Document = {
      openapi: '3.0.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {},
    };

    const result = generateTypes(doc, {});

    expect(result).toBe('// No schemas found in OpenAPI spec\n');
  });

  test('applies default config values', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          created_at: {type: 'string', format: 'date-time'},
          status: {type: 'string', enum: ['active']},
        },
      },
    });

    const result = generateTypes(doc, {});

    expect(result).toContain('created_at?: string;');
    expect(result).toContain('export const UserStatus = {');
  });

  test('generates Dayjs import when dateType is dayjs', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          createdAt: {type: 'string', format: 'date-time'},
        },
      },
    });

    const result = generateTypes(doc, {dateType: 'dayjs'});

    expect(result).toContain("import type { Dayjs } from 'dayjs';");
    expect(result).toContain('createdAt?: Dayjs;');
  });

  test('does not generate Dayjs import when no date fields', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          name: {type: 'string'},
        },
      },
    });

    const result = generateTypes(doc, {dateType: 'dayjs'});

    expect(result).not.toContain("import type { Dayjs }");
    expect(result).toContain('name?: string;');
  });

  test('generates JSDoc for interface from schema description', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        description: 'Represents a user in the system',
        properties: {
          name: {type: 'string'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('/** Represents a user in the system */');
    expect(result).toContain('export interface User {');
  });

  test('generates JSDoc for properties from property description', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          name: {type: 'string', description: 'The user full name'},
          email: {type: 'string', description: 'Email address'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('/** The user full name */');
    expect(result).toContain('/** Email address */');
  });

  test('handles interface without description', () => {
    const doc = createDoc({
      User: {
        type: 'object',
        properties: {
          name: {type: 'string'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface User {');
    expect(result).not.toContain('/** */');
  });
});

describe('generics', () => {
  // createDoc only accepts OpenAPIV3.SchemaObject; use unknown cast for OAS 3.1 schemas
  const createGenericDoc = (schemas: Record<string, unknown>): OpenAPIV3.Document =>
    ({
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {},
      components: {schemas},
    }) as unknown as OpenAPIV3.Document;

  test('template emits interface with type parameter', () => {
    const doc = createGenericDoc({
      PagedResult: {
        type: 'object',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {
          items: {type: 'array', items: {$dynamicRef: '#T'}},
          total: {type: 'integer'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface PagedResult<T>');
    expect(result).toContain('items?: T[];');
    expect(result).toContain('total?: number;');
  });

  test('multi-param template emits interface with multiple type parameters', () => {
    const doc = createGenericDoc({
      Dictionary: {
        type: 'object',
        $defs: {
          K: {$dynamicAnchor: 'K'},
          V: {$dynamicAnchor: 'V'},
        },
        properties: {
          key: {$dynamicRef: '#K'},
          value: {$dynamicRef: '#V'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('export interface Dictionary<K, V>');
  });

  test('concrete instantiation produces no output', () => {
    const doc = createGenericDoc({
      PagedResult: {
        type: 'object',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
      },
      User: {
        type: 'object',
        properties: {id: {type: 'integer'}},
      },
      PagedResultOfUser: {
        allOf: [{$ref: '#/components/schemas/PagedResult'}],
        $defs: {T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'}},
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).not.toContain('PagedResultOfUser');
    expect(result).toContain('export interface PagedResult<T>');
    expect(result).toContain('export interface User');
  });

  test('template description JSDoc is preserved', () => {
    const doc = createGenericDoc({
      PagedResult: {
        type: 'object',
        description: 'A paginated result wrapper',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('/** A paginated result wrapper */');
    expect(result).toContain('export interface PagedResult<T>');
  });

  test('nullable modifier still works on template properties', () => {
    const doc = createGenericDoc({
      PagedResult: {
        type: 'object',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {
          items: {type: 'array', items: {$dynamicRef: '#T'}},
          cursor: {type: 'string', nullable: true},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('cursor?: string | null;');
  });

  test('mismatched-anchor instantiation falls back to allOf-extends behavior', () => {
    const doc = createGenericDoc({
      PagedResult: {
        type: 'object',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
      },
      BadInstantiation: {
        allOf: [{$ref: '#/components/schemas/PagedResult'}],
        $defs: {
          // Wrong key — template expects "T"
          Item: {$dynamicAnchor: 'Item', $ref: '#/components/schemas/PagedResult'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('BadInstantiation');
  });
});

describe('OAS 3.1 nullable via type array', () => {
  const makeCtx = (config: CodegenConfig, schemas: Record<string, OpenAPIV3.SchemaObject>) =>
    typeContext(createDoc({}), config, schemas);

  test('OAS 3.1 type array ["string", "null"] produces nullable string property', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {type: ['string', 'null']},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('name?: string | null;');
  });

  test('OAS 3.1 type array ["string", "null"] respects nullableType: "undefined"', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {type: ['string', 'null']},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx({...defaultConfig, nullableType: 'undefined'}, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('name?: string;');
    expect(result).not.toContain('| undefined');
  });

  test('OAS 3.1 type array ["integer", "null"] produces nullable number property', () => {
    const schema = {
      type: 'object',
      properties: {
        count: {type: ['integer', 'null']},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Stats: schema});
    const result = generateInterface('Stats', schema, ctx);

    expect(result).toContain('count?: number | null;');
  });

  test('OAS 3.1 multi-type non-null array produces union (no null)', () => {
    const schema = {
      type: 'object',
      properties: {
        value: {type: ['string', 'number']},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Mixed: schema});
    const result = generateInterface('Mixed', schema, ctx);

    expect(result).toContain('value?: string | number;');
  });

  test('OAS 3.1 multi-type array with null produces union including null', () => {
    const schema = {
      type: 'object',
      properties: {
        value: {type: ['string', 'number', 'null']},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Mixed: schema});
    const result = generateInterface('Mixed', schema, ctx);

    // The type union is string | number (non-null), then null is appended by generateProperty
    expect(result).toContain('value?: string | number | null;');
  });
});

describe('OAS 3.1 null in enum values', () => {
  test('union style: null in enum produces null in union', () => {
    const result = generateEnum('Status', ['a', 'b', null], {
      dateType: 'string',
      enumType: 'union',
      propertyNameStyle: 'original',
      nullableType: 'null',
    });

    expect(result).toBe('export type Status = "a" | "b" | null;');
  });

  test('constObject style: null excluded from const, included in type union', () => {
    const result = generateEnum('Status', ['a', 'b', null], {
      dateType: 'string',
      enumType: 'constObject',
      propertyNameStyle: 'original',
      nullableType: 'null',
    });

    expect(result).toContain('A: "a"');
    expect(result).toContain('B: "b"');
    expect(result).not.toContain('null:');
    expect(result).toContain('| null;');
  });

  test('enum style: null skipped with warning', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const result = generateEnum('Status', ['a', 'b', null], {
      dateType: 'string',
      enumType: 'enum',
      propertyNameStyle: 'original',
      nullableType: 'null',
    });
    warnSpy.mockRestore();

    expect(result).toContain('A = "a"');
    expect(result).toContain('B = "b"');
    expect(result).not.toMatch(/null\s*=/);
  });
});

describe('OAS 3.1 const keyword', () => {
  const makeCtx = (config: CodegenConfig, schemas: Record<string, OpenAPIV3.SchemaObject>) =>
    typeContext(createDoc({}), config, schemas);

  test('const string property becomes literal type', () => {
    const schema = {
      type: 'object',
      properties: {
        kind: {const: 'cat'},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Animal: schema});
    const result = generateInterface('Animal', schema, ctx);

    expect(result).toContain('kind?: "cat";');
  });

  test('const number property becomes literal type', () => {
    const schema = {
      type: 'object',
      properties: {
        version: {const: 1},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Config: schema});
    const result = generateInterface('Config', schema, ctx);

    expect(result).toContain('version?: 1;');
  });

  test('const null property becomes null literal type', () => {
    const schema = {
      type: 'object',
      properties: {
        value: {const: null},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Wrapper: schema});
    const result = generateInterface('Wrapper', schema, ctx);

    expect(result).toContain('value?: null;');
  });

  test('top-level const schema becomes type alias', () => {
    const schema = {const: 'active'} as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Status: schema});
    const result = generateInterface('Status', schema, ctx);

    expect(result).toBe('export type Status = "active";');
  });
});

describe('OAS 3.1 prefixItems tuples', () => {
  const makeCtx = (config: CodegenConfig, schemas: Record<string, OpenAPIV3.SchemaObject>) =>
    typeContext(createDoc({}), config, schemas);

  test('closed tuple: prefixItems with items: false', () => {
    const schema = {
      type: 'object',
      properties: {
        point: {
          type: 'array',
          prefixItems: [{type: 'string'}, {type: 'number'}],
          items: false,
        },
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Data: schema});
    const result = generateInterface('Data', schema, ctx);

    expect(result).toContain('point?: [string, number];');
  });

  test('open tuple: prefixItems with items: schema produces rest type', () => {
    const schema = {
      type: 'object',
      properties: {
        series: {
          type: 'array',
          prefixItems: [{type: 'string'}, {type: 'number'}],
          items: {type: 'boolean'},
        },
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Data: schema});
    const result = generateInterface('Data', schema, ctx);

    expect(result).toContain('series?: [string, number, ...boolean[]];');
  });

  test('open tuple: prefixItems without items produces unknown rest', () => {
    const schema = {
      type: 'object',
      properties: {
        coords: {
          type: 'array',
          prefixItems: [{type: 'number'}, {type: 'number'}],
        },
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {GeoPoint: schema});
    const result = generateInterface('GeoPoint', schema, ctx);

    expect(result).toContain('coords?: [number, number, ...unknown[]];');
  });
});

describe('OAS examples preference in JSDoc', () => {
  const makeCtx = (config: CodegenConfig, schemas: Record<string, OpenAPIV3.SchemaObject>) =>
    typeContext(createDoc({}), config, schemas);

  test('examples[0] is preferred over example when both present on a property', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          example: 'old-example',
          examples: ['preferred-example'],
        },
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('@example "preferred-example"');
    expect(result).not.toContain('@example "old-example"');
  });

  test('example is used when examples is absent', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          example: 'fallback-example',
        },
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).toContain('@example "fallback-example"');
  });

  test('no @example tag emitted when neither example nor examples present', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {type: 'string', description: 'The name'},
      },
    } as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {User: schema});
    const result = generateInterface('User', schema, ctx);

    expect(result).not.toContain('@example');
    expect(result).toContain('/** The name */');
  });
});

describe('deprecated flag on properties', () => {
  const makeCtx = (config: CodegenConfig, schemas: Record<string, OpenAPIV3.SchemaObject>) =>
    typeContext(createDoc({}), config, schemas);

  test('deprecated: true alone emits /** @deprecated */', () => {
    const schema = {
      type: 'object',
      properties: {
        legacyField: {type: 'string', deprecated: true},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Entity: schema});
    const result = generateInterface('Entity', schema, ctx);

    expect(result).toContain('/** @deprecated */');
    expect(result).toContain('legacyField?: string;');
  });

  test('deprecated: true + description emits multi-line JSDoc with @deprecated after description', () => {
    const schema = {
      type: 'object',
      properties: {
        oldName: {type: 'string', deprecated: true, description: 'Use newName instead'},
      },
    } as unknown as OpenAPIV3.SchemaObject;

    const ctx = makeCtx(defaultConfig, {Entity: schema});
    const result = generateInterface('Entity', schema, ctx);

    expect(result).toContain('* Use newName instead');
    expect(result).toContain('* @deprecated');
    expect(result).toContain('oldName?: string;');
  });
});

describe('int64Type config', () => {
  test('int64Type: number (default) maps format:int64 to number', () => {
    const doc = createDoc({
      Entity: {
        type: 'object',
        properties: {
          id: {type: 'integer', format: 'int64'},
          count: {type: 'integer', format: 'int32'},
        },
      },
    });

    const result = generateTypes(doc, defaultConfig);

    expect(result).toContain('id?: number;');
    expect(result).toContain('count?: number;');
  });

  test('int64Type: bigint maps format:int64 to bigint', () => {
    const doc = createDoc({
      Entity: {
        type: 'object',
        properties: {
          id: {type: 'integer', format: 'int64'},
          count: {type: 'integer', format: 'int32'},
        },
      },
    });

    const result = generateTypes(doc, {...defaultConfig, int64Type: 'bigint'});

    expect(result).toContain('id?: bigint;');
    // int32 stays as number
    expect(result).toContain('count?: number;');
  });

  test('int64Type: string maps format:int64 to string', () => {
    const doc = createDoc({
      Entity: {
        type: 'object',
        properties: {
          id: {type: 'integer', format: 'int64'},
          age: {type: 'integer'},
        },
      },
    });

    const result = generateTypes(doc, {...defaultConfig, int64Type: 'string'});

    expect(result).toContain('id?: string;');
    // plain integer (no format) stays as number
    expect(result).toContain('age?: number;');
  });
});

describe('ASP.NET quoted-number shape stays a union in TypeScript', () => {
  test('type: [number, string] emits number | string, deliberately not collapsed', () => {
    // Unlike the C# target, JSON.parse does no string coercion, so `number | string` is the truthful type here — collapsing it would lie about the runtime value.
    const doc = {
      openapi: '3.1.0',
      info: {title: 'Test', version: '1.0.0'},
      paths: {},
      components: {
        schemas: {
          Area: {
            type: 'object',
            required: ['grossArea'],
            properties: {
              grossArea: {type: ['number', 'string'], format: 'double', pattern: '^-?\d+$'},
            },
          },
        },
      },
    } as unknown as import('openapi-types').OpenAPIV3.Document;

    const output = generateTypes(doc, {});
    expect(output).toMatch(/grossArea: number \| string/);
    expect(output).not.toMatch(/grossArea: number;/);
  });
});

describe('a dictionary declared with only additionalProperties', () => {
  test('is a Record, not unknown, as a property type', () => {
    const doc = createDoc({
      Holder: {
        type: 'object',
        properties: {counts: {additionalProperties: {type: 'integer'}} as OpenAPIV3.SchemaObject},
      },
    });

    expect(generateTypes(doc, defaultConfig)).toContain('counts?: Record<string, number>');
  });
});

describe('the nullable wrapper (oneOf/anyOf with a null branch)', () => {
  const docWith = (key: 'oneOf' | 'anyOf', branches: unknown[]): OpenAPIV3.Document =>
    createDoc({
      Pet: {type: 'object', properties: {owner: {[key]: branches} as unknown as OpenAPIV3.SchemaObject}, required: ['owner']},
      Owner: {type: 'object', properties: {name: {type: 'string'}}},
    });

  test.each(['oneOf', 'anyOf'] as const)('%s with one non-null branch is that branch, nullable per nullableType', (key) => {
    const doc = docWith(key, [{type: 'null'}, {$ref: '#/components/schemas/Owner'}]);

    expect(generateTypes(doc, {nullableType: 'null'})).toContain('owner: Owner | null');
    expect(generateTypes(doc, {nullableType: 'undefined'})).toContain('owner?: Owner;');
  });

  test('a union of several non-null branches is unchanged', () => {
    const doc = docWith('oneOf', [{type: 'null'}, {$ref: '#/components/schemas/Owner'}, {type: 'string'}]);

    expect(generateTypes(doc, {})).toContain('owner: unknown | Owner | string');
  });
});
