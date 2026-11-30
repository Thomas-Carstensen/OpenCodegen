import {describe, expect, test} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {generateCsharpBase, generateCsharpCode, generateCsharpTypes} from '../../helpers/generators.js';
import {generateCsharpEnum} from '../../../src/codegen/csharp/enums.js';
import type {CSharpCodegenConfig} from '../../../src/config/schema.js';

// The enum and type options of the C# target, and the enum behaviour they sit on. The runtime side (that an open enum
// reads Unknown, that extension data round-trips, that nulls are left out) is proven by the C# smoke project.

const createDoc = (schemas: Record<string, unknown>, paths: Record<string, unknown> = {}): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths,
    components: {schemas},
  }) as unknown as OpenAPIV3.Document;

const config: CSharpCodegenConfig = {namespace: 'Test.Api'};

/** The declaration of `name` in `Types.cs`, up to the next top-level declaration. */
const declarationOf = (typesCs: string, name: string): string => {
  const start = typesCs.search(new RegExp(`^public .*\\b(?:class|record|enum) ${name}\\b`, 'm'));
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = typesCs.slice(start + 1);
  const end = rest.search(/^(?:public|\[|\/\/\/)/m);
  return typesCs.slice(start, end < 0 ? undefined : start + 1 + end);
};

describe('[EnumMember] (C5)', () => {
  test('every member of a string enum carries its wire value, escaped', () => {
    const decl = generateCsharpEnum({name: 'Supply', values: ['District_Heating', 'a"b'], isNumeric: false}, false);
    expect(decl).toContain('[global::System.Runtime.Serialization.EnumMember(Value = "District_Heating")]\n    DistrictHeating,');
    expect(decl).toContain('[global::System.Runtime.Serialization.EnumMember(Value = "a\\"b")]');
  });

  test('an integer enum gets none, since its wire value is the number', () => {
    expect(generateCsharpEnum({name: 'Level', values: [0, 1], isNumeric: true}, false)).not.toContain('EnumMember');
  });
});

describe('string enum converters', () => {
  test('a non-string token is a JsonException (C8)', () => {
    const decl = generateCsharpEnum({name: 'Supply', values: ['Gas'], isNumeric: false}, false);
    expect(decl).toContain('if (reader.TokenType != global::System.Text.Json.JsonTokenType.String)');
    expect(decl).toContain('throw new global::System.Text.Json.JsonException($"Expected a string for Supply, got {reader.TokenType}.");');
  });

  test('a value matches case-insensitively only when no other value matches it that way (S9)', () => {
    const decl = generateCsharpEnum({name: 'Grade', values: ['d', 'D', 'Gas'], isNumeric: false}, false);
    expect(decl).toContain('_ when string.Equals(value, "Gas", global::System.StringComparison.OrdinalIgnoreCase) => Grade.Gas,');
    expect(decl).not.toContain('string.Equals(value, "d"');
    expect(decl).not.toContain('string.Equals(value, "D"');
    // The exact arms come first, so `D` still reads as its own member.
    expect(decl.indexOf('"D" => Grade.')).toBeLessThan(decl.indexOf('_ when'));
  });

  test('a closed enum throws for an unlisted value', () => {
    const decl = generateCsharpEnum({name: 'Supply', values: ['Gas'], isNumeric: false}, false);
    expect(decl).toContain('_ => throw new global::System.Text.Json.JsonException($"Unknown Supply value: \\"{value}\\"."),');
    expect(decl).not.toContain('Unknown,');
  });

  test('openEnums adds an Unknown member that unlisted values read as, with no wire value of its own', () => {
    const decl = generateCsharpEnum({name: 'Supply', values: ['Gas'], isNumeric: false}, true);
    expect(decl).toContain('    Unknown,\n}');
    expect(decl).toContain('_ => Supply.Unknown,');
    expect(decl).toContain('Supply.Unknown => throw new global::System.Text.Json.JsonException(');
    expect(decl).not.toContain('EnumMember(Value = "Unknown")');
  });

  test('openEnums names the member UnknownValue when a declared value already takes Unknown', () => {
    const decl = generateCsharpEnum({name: 'State', values: ['Unknown', 'Known'], isNumeric: false}, true);
    expect(decl).toContain('"Unknown" => State.Unknown,');
    expect(decl).toContain('_ => State.UnknownValue,');
  });

  test('openEnums leaves integer enums closed', () => {
    expect(generateCsharpEnum({name: 'Level', values: [0, 1], isNumeric: true}, true)).not.toContain('Unknown');
  });
});

describe('number and date-time types (C9, C10)', () => {
  const doc = createDoc({
    Reading: {
      type: 'object',
      properties: {
        plain: {type: 'number'},
        single: {type: 'number', format: 'float'},
        dbl: {type: 'number', format: 'double'},
        money: {type: 'number', format: 'decimal'},
        at: {type: 'string', format: 'date-time'},
      },
    },
  });

  test('a number with no format takes numberType, and a format picks its own type', () => {
    const asDouble = generateCsharpTypes(doc, config);
    expect(asDouble).toContain('public double? Plain');
    expect(asDouble).toContain('public float? Single');
    expect(asDouble).toContain('public double? Dbl');
    expect(asDouble).toContain('public decimal? Money');

    const asDecimal = generateCsharpTypes(doc, {...config, numberType: 'decimal'});
    expect(asDecimal).toContain('public decimal? Plain');
    expect(asDecimal).toContain('public double? Dbl');
  });

  test('date-time is DateTimeOffset, or DateTime when asked for', () => {
    expect(generateCsharpTypes(doc, config)).toContain('public global::System.DateTimeOffset? At');
    expect(generateCsharpTypes(doc, {...config, dateTimeType: 'DateTime'})).toContain('public global::System.DateTime? At');
  });
});

describe('TimeSpan (C16)', () => {
  const ASPNET_PATTERN = String.raw`^-?(\d+\.)?\d{2}:\d{2}:\d{2}(\.\d{1,7})?$`;

  test("ASP.NET's exact TimeSpan pattern maps to TimeSpan; a similar pattern stays a string", () => {
    const types = generateCsharpTypes(
      createDoc({
        Slot: {
          type: 'object',
          properties: {
            length: {type: 'string', pattern: ASPNET_PATTERN},
            near: {type: 'string', pattern: String.raw`^\d{2}:\d{2}:\d{2}$`},
          },
        },
      }),
      config,
    );
    expect(types).toContain('public global::System.TimeSpan? Length');
    expect(types).toContain('public string? Near');
  });

  test('a TimeSpan parameter goes on the wire in the invariant constant format', () => {
    const doc = createDoc({}, {
      '/slots': {
        get: {
          operationId: 'listSlots',
          parameters: [{name: 'length', in: 'query', schema: {type: 'string', pattern: ASPNET_PATTERN}}],
          responses: {'204': {description: 'OK'}},
        },
      },
    });
    expect(generateCsharpCode(doc, config).get('DefaultClient.cs')).toContain('AppendQueryParam(query, "length", length?.ToString("c"));');
  });
});

describe('extension data (C11)', () => {
  const doc = createDoc({
    Root: {type: 'object', properties: {id: {type: 'string'}}},
    Derived: {allOf: [{$ref: '#/components/schemas/Root'}, {type: 'object', properties: {name: {type: 'string'}}}]},
    Closed: {type: 'object', properties: {id: {type: 'string'}}, additionalProperties: false},
    Holder: {type: 'object', properties: {inline: {type: 'object', properties: {x: {type: 'string'}}}}},
  });
  const member = 'public global::System.Collections.Generic.IDictionary<string, global::System.Text.Json.JsonElement> AdditionalProperties';

  test("only the root of each chain gets the member, and not when its schema forbids additional properties", () => {
    const types = generateCsharpTypes(doc, {...config, additionalProperties: 'extensionData'});
    expect(declarationOf(types, 'Root')).toContain(member);
    expect(declarationOf(types, 'Root')).toContain('= new global::System.Collections.Generic.Dictionary<string, global::System.Text.Json.JsonElement>();');
    expect(declarationOf(types, 'Derived')).not.toContain('AdditionalProperties');
    expect(declarationOf(types, 'Closed')).not.toContain('AdditionalProperties');
  });

  test("'ignore' adds no member to an object without additionalProperties", () => {
    expect(generateCsharpTypes(doc, config)).not.toContain('AdditionalProperties');
  });

  test('a schema with its own AdditionalProperties property stops generation, naming it', () => {
    const clash = createDoc({Bag: {type: 'object', properties: {additionalProperties: {type: 'string'}}}});
    expect(() => generateCsharpTypes(clash, {...config, additionalProperties: 'extensionData'})).toThrow(
      "Schema 'Bag' has the property 'additionalProperties', which becomes 'AdditionalProperties'",
    );
    expect(() => generateCsharpTypes(clash, config)).not.toThrow();
  });
});

describe('omitNullProperties (C19)', () => {
  const condition = 'DefaultIgnoreCondition = global::System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull';

  test('the derived options leave nulls out only when asked', () => {
    expect(generateCsharpBase({...config, omitNullProperties: true})).toContain(condition);
    expect(generateCsharpBase(config)).not.toContain(condition);
  });
});
