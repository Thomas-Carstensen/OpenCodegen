import {describe, expect, spyOn, test} from 'bun:test';
import {join} from 'node:path';
import type {OpenAPIV3} from 'openapi-types';
import {parseOpenApiSpec} from '../../../src/parser/index.js';
import {createCsharpContext, generateCsharpCode, generateCsharpTypes} from '../../helpers/generators.js';
import {
  resolveCsharpNullability,
  schemaToCsharpType,
} from '../../../src/codegen/csharp/type-map.js';
import {
  formatCsharpStringLiteral,
  formatXmlDoc,
  sanitizeIdentifier,
  verbatimIdentifier,
} from '../../../src/codegen/csharp/identifiers.js';
import {generateCsharpEnum} from '../../../src/codegen/csharp/enums.js';
import {classifyPolymorphism} from '../../../src/codegen/csharp/polymorphism.js';
import {openApiDoc} from '../../helpers/documents.js';

const fixturesDir = join(import.meta.dir, '../../fixtures');

describe('identifiers', () => {
  test('verbatimIdentifier escapes an exact keyword match with a leading @', () => {
    expect(verbatimIdentifier('class', 'Anchor')).toBe('@class');
    expect(verbatimIdentifier('int', 'Anchor')).toBe('@int');
  });

  test('verbatimIdentifier leaves non-keywords and contextual keywords alone', () => {
    expect(verbatimIdentifier('Class', 'Anchor')).toBe('Class'); // case-sensitive, not a real collision
    expect(verbatimIdentifier('var', 'Anchor')).toBe('var'); // contextual keyword, not reserved
    expect(verbatimIdentifier('T', 'Anchor')).toBe('T');
  });

  test('verbatimIdentifier throws, naming the origin, for a name that is not an identifier', () => {
    expect(() => verbatimIdentifier('T> where T : class { } #error x', 'Anchor')).toThrow('Anchor "T> where T');
  });

  test('sanitizeIdentifier never needs to escape a keyword, because PascalCasing already changes the casing', () => {
    // The @ escape mostly matters for anchors used verbatim, not PascalCased names.
    expect(sanitizeIdentifier('class')).toBe('Class');
  });
});

describe('spec text escaping', () => {
  const LS = String.fromCharCode(0x2028);
  const PS = String.fromCharCode(0x2029);
  const NEL = String.fromCharCode(0x85);

  test.each([
    ['CRLF', '\r\n'],
    ['CR', '\r'],
    ['LF', '\n'],
    ['NEL', NEL],
    ['LS', LS],
    ['PS', PS],
  ])('formatXmlDoc keeps /// on every line when the text breaks with %s', (_name, terminator) => {
    const doc = formatXmlDoc(`first${terminator}#error injected`, '    ');

    expect(doc).toBe('    /// <summary>\n    /// first\n    /// #error injected\n    /// </summary>\n');
  });

  test('formatCsharpStringLiteral escapes quotes, backslashes, line terminators and control characters', () => {
    const literal = formatCsharpStringLiteral(`a"b\\c\r\n\t${NEL}${LS}${PS}${String.fromCharCode(0)}${String.fromCharCode(0x1b)}`);

    expect(literal).toBe(String.raw`"a\"b\\c\r\n\t\u0085\u2028\u2029\u0000\u001b"`);
  });

  test('formatCsharpStringLiteral leaves other non-ASCII text as it is', () => {
    expect(formatCsharpStringLiteral('æble €')).toBe('"æble €"');
  });
});

describe('generateCsharpEnum', () => {
  test('integer enum uses x-enum-varnames for member names and explicit member values', () => {
    const decl = generateCsharpEnum({
      name: 'Priority',
      values: [0, 1, 2],
      isNumeric: true,
      varNames: ['Low', 'Medium', 'High'],
    }, false);

    expect(decl).toContain('public enum Priority');
    expect(decl).toContain('Low = 0');
    expect(decl).toContain('Medium = 1');
    expect(decl).toContain('High = 2');
    expect(decl).not.toContain('JsonConverter');
  });

  test('x-enum-varnames entries are member names as written, not re-cased', () => {
    const decl = generateCsharpEnum({name: 'Mode', values: [0, 1], isNumeric: true, varNames: ['off_mode', 'ÆbleMode']}, false);

    expect(decl).toContain('off_mode = 0');
    expect(decl).toContain('ÆbleMode = 1');
  });

  test.each([
    ['code', 'A = 1, B'],
    ['a space', 'Two words'],
    ['a leading digit', '1st'],
    ['a reserved word', 'class'],
  ])('an x-enum-varnames entry that is not a plain C# identifier (%s) stops generation, naming it', (_what, entry) => {
    expect(() => generateCsharpEnum({name: 'Level', values: [0, 1], isNumeric: true, varNames: ['Low', entry]}, false)).toThrow(
      `Schema 'Level': the enum member name ${JSON.stringify(entry)} (from 'x-enum-varnames' or 'x-enumNames') is not a valid C# identifier`,
    );
  });

  test('string enum with non-identifier wire values gets a converter that round-trips the original values', () => {
    const decl = generateCsharpEnum({
      name: 'Status',
      values: ['in-progress', 'on hold', 'n/a'],
      isNumeric: false, converter: 'StatusJsonConverter',
    }, false);

    expect(decl).toContain('[global::System.Text.Json.Serialization.JsonConverter(typeof(StatusJsonConverter))]');
    expect(decl).toContain('public enum Status');
    expect(decl).toContain('InProgress');
    expect(decl).toContain('OnHold');

    // Both read and write directions must use the exact original strings, not the sanitized member name.
    expect(decl).toContain('"in-progress" => Status.InProgress');
    expect(decl).toContain('Status.InProgress => "in-progress"');
    expect(decl).toContain('"on hold" => Status.OnHold');
    expect(decl).toContain('Status.OnHold => "on hold"');
  });

  test('a null value in the enum array is dropped with a warning rather than silently miscounted', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const decl = generateCsharpEnum({name: 'Flag', values: ['on', null], isNumeric: false, converter: 'FlagJsonConverter'}, false);
      expect(decl).toContain('On');
      expect(decl).not.toMatch(/=>\s*null/);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('resolveCsharpNullability', () => {
  test('unwraps the ASP.NET nullable-wrapper oneOf shape into nullable + the non-null branch', () => {
    const doc = openApiDoc({Address: {type: 'object', properties: {city: {type: 'string'}}}});
    const ctx = createCsharpContext(doc);
    const schema = {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Address'}]} as OpenAPIV3.SchemaObject;

    const {nullable, effective} = resolveCsharpNullability(schema, ctx);

    expect(nullable).toBe(true);
    expect(effective).toEqual({$ref: '#/components/schemas/Address'});
  });

  test('a true multi-branch oneOf (no null branch) is left alone for schemaToCsharpType to reject', () => {
    const doc = openApiDoc({A: {type: 'object'}, B: {type: 'object'}});
    const ctx = createCsharpContext(doc);
    const schema = {
      oneOf: [{$ref: '#/components/schemas/A'}, {$ref: '#/components/schemas/B'}],
    } as OpenAPIV3.SchemaObject;

    const {nullable, effective} = resolveCsharpNullability(schema, ctx);

    expect(nullable).toBe(false);
    expect(effective).toBe(schema);
  });

  test('recognizes plain nullable: true (OAS 3.0 form)', () => {
    const doc = openApiDoc({});
    const ctx = createCsharpContext(doc);
    const {nullable} = resolveCsharpNullability({type: 'string', nullable: true} as OpenAPIV3.SchemaObject, ctx);
    expect(nullable).toBe(true);
  });
});

describe('schemaToCsharpType', () => {
  test('maps formats to their pinned CLR types', () => {
    const doc = openApiDoc({});
    const ctx = createCsharpContext(doc);
    expect(schemaToCsharpType({type: 'string', format: 'date-time'} as OpenAPIV3.SchemaObject, ctx)).toBe('global::System.DateTimeOffset');
    expect(schemaToCsharpType({type: 'string', format: 'date'} as OpenAPIV3.SchemaObject, ctx)).toBe('global::System.DateOnly');
    expect(schemaToCsharpType({type: 'string', format: 'uuid'} as OpenAPIV3.SchemaObject, ctx)).toBe('global::System.Guid');
    expect(schemaToCsharpType({type: 'string', format: 'guid'} as OpenAPIV3.SchemaObject, ctx)).toBe('global::System.Guid');    expect(schemaToCsharpType({type: 'integer', format: 'int64'} as OpenAPIV3.SchemaObject, ctx)).toBe('long');
    expect(schemaToCsharpType({type: 'integer'} as OpenAPIV3.SchemaObject, ctx)).toBe('int');
  });

  test('a $ref to a top-level bare-primitive-alias schema resolves straight through to the primitive type', () => {
    // FilePart is never emitted as its own class, so a $ref to it must not fall back to sanitizeIdentifier(name) — a type that doesn't exist.
    const doc = openApiDoc({FilePart: {type: 'string', format: 'binary', nullable: true}});
    const ctx = createCsharpContext(doc);
    expect(schemaToCsharpType({$ref: '#/components/schemas/FilePart'} as OpenAPIV3.ReferenceObject, ctx)).toBe('string');
  });

  test('a true undiscriminated union throws a codegen-time error naming the schema', () => {
    const doc = openApiDoc({A: {type: 'string'}, B: {type: 'integer'}});
    const ctx = createCsharpContext(doc);
    const schema = {
      oneOf: [{$ref: '#/components/schemas/A'}, {$ref: '#/components/schemas/B'}],
    } as OpenAPIV3.SchemaObject;

    expect(() => schemaToCsharpType(schema, ctx, {path: ['components', 'Widget'], name: 'Widget'}, 'value')).toThrow(/Widget\.value/);
  });

  test('a generic instantiation substitutes the bound type directly, never emitting a concrete name', () => {
    const doc = openApiDoc({
      PagedResult: {
        type: 'object',
        $defs: {T: {$dynamicAnchor: 'T'}},
        properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
      },
      User: {type: 'object', properties: {id: {type: 'integer'}}},
    });
    const ctx = createCsharpContext(doc);
    const instSchema = {
      $ref: '#/components/schemas/PagedResultOfUser',
    } as OpenAPIV3.ReferenceObject;
    // Simulate what classifyGenerics would have found for a named instantiation.
    ctx.concreteInstantiations.set('PagedResultOfUser', {template: 'PagedResult', typeParams: [{kind: 'ref', name: 'User'}]});

    expect(schemaToCsharpType(instSchema, ctx)).toBe('PagedResult<User>');
  });
});

describe('classifyPolymorphism', () => {
  test('throws when a schema would be a discriminated variant of two different bases', () => {
    const schemas = {
      Pet: {
        oneOf: [{$ref: '#/components/schemas/Cat'}],
        discriminator: {propertyName: 'petType'},
      },
      Animal: {
        oneOf: [{$ref: '#/components/schemas/Cat'}],
        discriminator: {propertyName: 'kind'},
      },
      Cat: {type: 'object'},
    } as unknown as Record<string, OpenAPIV3.SchemaObject>;

    expect(() => classifyPolymorphism(schemas)).toThrow(/Cat.*Pet.*Animal|Cat.*Animal.*Pet/);
  });
});

describe('generateCsharpTypes (fixture spec)', () => {
  const load = async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    return generateCsharpTypes(doc, {namespace: 'Test.Api'});
  };

  test('emits the namespace and a nullable-enabled header with no using directive', async () => {
    const output = await load();
    expect(output).toContain('namespace Test.Api;');
    expect(output).toContain('#nullable enable');
    expect(output).not.toMatch(/^using /m);
  });

  test('Widget honors the full required/nullable cross-product', async () => {
    const output = await load();

    // required + non-nullable -> `required T Name` (no `?`)
    expect(output).toMatch(/required int Id \{ get; init; \}/);
    // required + nullable -> `required T? Name`
    expect(output).toMatch(/required string\? Description \{ get; init; \}/);
    // optional + non-nullable collapses to nullable, no `required`
    expect(output).toMatch(/(?<!required )string\? Nickname \{ get; init; \}/);
    // optional + nullable -> same shape as the previous case
    expect(output).toMatch(/(?<!required )string\? AltName \{ get; init; \}/);
  });

  test('Widget.status is synthesized as a named inline enum (WidgetStatus)', async () => {
    const output = await load();
    expect(output).toMatch(/required WidgetStatus Status \{ get; init; \}/);
    expect(output).toContain('public enum WidgetStatus');
    expect(output).toContain('Active');
    expect(output).toContain('Inactive');
  });

  test('Widget.metadata (a dictionary property) maps to Dictionary<string, string>?', async () => {
    const output = await load();
    expect(output).toMatch(/global::System.Collections.Generic.Dictionary<string, string>\? Metadata \{ get; init; \}/);
  });

  test('Widget.owner unwraps the ASP.NET nullable-wrapper oneOf into Address?, not a union', async () => {
    const output = await load();
    expect(output).toMatch(/required Address\? Owner \{ get; init; \}/);
    expect(output).not.toContain('OwnerOneOf');
  });

  test('Tags (a top-level pure dictionary schema) becomes a sealed class inheriting Dictionary<string, string>', async () => {
    const output = await load();
    expect(output).toMatch(/public sealed partial class Tags : global::System.Collections.Generic.Dictionary<string, string>/);
  });

  test('Priority is a real integer enum honoring x-enum-varnames', async () => {
    const output = await load();
    expect(output).toContain('public enum Priority');
    expect(output).toMatch(/Low = 0/);
    expect(output).toMatch(/Medium = 1/);
    expect(output).toMatch(/High = 2/);
  });

  test('Status is a string enum whose non-identifier wire values round-trip through a converter', async () => {
    const output = await load();
    expect(output).toContain('[global::System.Text.Json.Serialization.JsonConverter(typeof(StatusJsonConverter))]');
    expect(output).toContain('"in-progress" => Status.InProgress');
    expect(output).toContain('Status.InProgress => "in-progress"');
    expect(output).toContain('"n/a" =>');
  });

  test('NamedEntity (an allOf base) is emitted unsealed; TaggedEntity derives from it', async () => {
    const output = await load();
    expect(output).toMatch(/public partial class NamedEntity\b/);
    expect(output).not.toMatch(/public sealed partial class NamedEntity\b/);
    expect(output).toMatch(/public sealed partial class TaggedEntity : NamedEntity/);
  });

  test('Pet is an abstract JsonPolymorphic base; Cat/Dog derive from it without a redundant discriminator property', async () => {
    const output = await load();
    expect(output).toContain('[global::System.Text.Json.Serialization.JsonPolymorphic(TypeDiscriminatorPropertyName = "petType")]');
    expect(output).toContain('[global::System.Text.Json.Serialization.JsonDerivedType(typeof(Cat), "cat")]');
    expect(output).toContain('[global::System.Text.Json.Serialization.JsonDerivedType(typeof(Dog), "dog")]');
    expect(output).toMatch(/public abstract partial class Pet/);
    expect(output).toMatch(/public sealed partial class Cat : Pet/);
    expect(output).toMatch(/public sealed partial class Dog : Pet/);

    // The discriminator property is owned by the attributes; it must not also appear as a regular member.
    const catBlock = output.slice(output.indexOf('class Cat'), output.indexOf('class Dog'));
    expect(catBlock).not.toMatch(/\bPetType\b/);
  });

  test('Shape/Circle/Square: the canonical allOf-to-own-base idiom is not a single-inheritance conflict', async () => {
    const output = await load();

    expect(output).toMatch(/public sealed partial class Circle : Shape/);
    expect(output).toMatch(/public sealed partial class Square : Shape/);
    expect(output).toMatch(/required double Radius \{ get; init; \}/);
    expect(output).toMatch(/required double Side \{ get; init; \}/);

    // Circle must not pick up Square's (or Shape's) members through the redundant self-ref.
    const circleBlock = output.slice(output.indexOf('class Circle'), output.indexOf('class Square'));
    expect(circleBlock).not.toMatch(/\bShapeType\b/);
    expect(circleBlock).not.toMatch(/\bSide\b/);
  });

  test('a discriminated variant whose allOf references a genuinely different schema still throws', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const schemas = doc.components!.schemas as Record<string, OpenAPIV3.SchemaObject>;
    // Point Circle's allOf at an unrelated second base — C# cannot express multiple inheritance.
    schemas.Circle!.allOf = [{$ref: '#/components/schemas/NamedEntity'}];

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/single inheritance/);
  });

  test('PagedResult emits once as a real C# generic; PagedResultOfWidget never appears as its own type', async () => {
    const output = await load();
    expect(output).toMatch(/public sealed partial class PagedResult<T>/);
    expect(output).toMatch(/required global::System.Collections.Generic.List<T> Items \{ get; init; \}/);
    expect(output).not.toContain('PagedResultOfWidget');
  });

  test('objectStyle: record and setterStyle: set change the declaration keyword and accessor', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api', objectStyle: 'record', setterStyle: 'set'});

    expect(output).toMatch(/public sealed partial record Widget/);
    expect(output).toMatch(/required int Id \{ get; set; \}/);
  });

  test('a pure-dictionary schema stays a class under objectStyle: record (records cannot inherit Dictionary)', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api', objectStyle: 'record'});

    // `record X : Dictionary<,>` is CS8864 (records may only inherit object/another record), so this one declaration is pinned to `class` independently of objectStyle.
    expect(output).toMatch(/public sealed partial class Tags : global::System.Collections.Generic.Dictionary<string, string>/);
    expect(output).not.toMatch(/record Tags/);
  });

  test('a schema that is both a discriminated variant and declares an allOf $ref throws (C# has single inheritance)', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const schemas = (doc.components!.schemas as Record<string, OpenAPIV3.SchemaObject>);
    schemas.Cat!.allOf = [{$ref: '#/components/schemas/NamedEntity'}];

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/single inheritance/);
  });

  test('AssetLabel.data (an inline object with no components.schemas home) is synthesized as AssetLabelData', async () => {
    const output = await load();
    expect(output).toMatch(/required AssetLabelData Data \{ get; init; \}/);
    expect(output).toContain('public sealed partial class AssetLabelData');
    expect(output).toMatch(/required string Name \{ get; init; \}/);
  });

  test('AssetLabel.data.meta is doubly-nested, synthesized as AssetLabelDataMeta', async () => {
    const output = await load();
    expect(output).toContain('public sealed partial class AssetLabelDataMeta');
    const dataBlock = output.slice(output.indexOf('class AssetLabelData'), output.indexOf('class AssetLabelData') + 400);
    expect(dataBlock).toMatch(/AssetLabelDataMeta\? Meta \{ get; init; \}/);
  });

  test('AssetLabel.tags (an array of inline objects) synthesizes the item type as AssetLabelTags', async () => {
    const output = await load();
    expect(output).toMatch(/global::System.Collections.Generic.List<AssetLabelTags>\? Tags \{ get; init; \}/);
    expect(output).toContain('public sealed partial class AssetLabelTags');
    expect(output).toMatch(/required string Key \{ get; init; \}/);
  });

  test('a synthesized inline object name taken by a components.schemas entry gets a numeral suffix', () => {
    const doc = openApiDoc({
      Asset: {type: 'object', properties: {data: {type: 'object', properties: {x: {type: 'string'}}}}},
      AssetData: {type: 'object', properties: {y: {type: 'string'}}},
    });

    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).toContain('public AssetData2? Data { get; init; }');
    expect(output).toContain('public sealed partial class AssetData2');
  });

  test('two synthesized inline object names that meet are suffixed in location order', () => {
    const doc = openApiDoc({
      FooBar: {type: 'object', properties: {baz: {type: 'object', properties: {y: {type: 'string'}}}}},
      Foo: {type: 'object', properties: {barBaz: {type: 'object', properties: {x: {type: 'string'}}}}},
    });

    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    // `Foo` sorts before `FooBar`, whatever order the spec declares them in.
    expect(output).toContain('public FooBarBaz? BarBaz { get; init; }');
    expect(output).toContain('public FooBarBaz2? Baz { get; init; }');
  });

  test('FilePart (a top-level bare-primitive-alias schema) emits no type declaration of its own', async () => {
    const output = await load();
    expect(output).not.toMatch(/\bclass FilePart\b/);
    expect(output).not.toMatch(/\benum FilePart\b/);
  });

  test('FileAttachment resolves its $ref to FilePart through to string?, at both a required and an optional property', async () => {
    const output = await load();
    // Required + alias-is-nullable -> "required T?", same cross-product rule as any
    // other required-but-schema-nullable property (see the Widget test above).
    expect(output).toMatch(/required string\? Content \{ get; init; \}/);
    // Optional -> also "T?", same shape either way.
    expect(output).toMatch(/(?<!required )string\? Thumbnail \{ get; init; \}/);
  });

  test('UnusedAlias (an unreferenced top-level primitive-alias schema) is harmless: no throw, nothing emitted', async () => {
    const output = await load();
    expect(output).not.toContain('UnusedAlias');
  });
});

describe('enum-keyed dictionaries (x-dictionary-key)', () => {
  const load = async () => generateCsharpCode(await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json')), {namespace: 'Test.Api'});

  test('a property keyed by an integer enum uses the enum as the key type, with the existing nullability rules', async () => {
    const types = (await load()).get('Types.cs')!;

    expect(types).toMatch(/required global::System.Collections.Generic.Dictionary<Priority, int> Counts \{ get; init; \}/);
    expect(types).toMatch(/(?<!required )global::System.Collections.Generic.Dictionary<Priority, string\?>\? OptionalLabels \{ get; init; \}/);
    expect(types).toMatch(/PriorityCounts\? Named \{ get; init; \}/);
  });

  test('a named dictionary class inherits a dictionary keyed by the enum', async () => {
    const types = (await load()).get('Types.cs')!;

    expect(types).toMatch(/public sealed partial class PriorityCounts : global::System.Collections.Generic.Dictionary<Priority, int>/);
  });

  test('an operation response keyed by an integer enum returns a dictionary keyed by the enum', async () => {
    const client = (await load()).get('WireClient.cs')!;

    expect(client).toContain('global::System.Threading.Tasks.Task<global::System.Collections.Generic.Dictionary<WireLevel, int>> GetLevelCountsAsync(');
  });

  test('a dictionary without the extension keeps string keys', async () => {
    const types = (await load()).get('Types.cs')!;

    expect(types).toMatch(/public sealed partial class Tags : global::System.Collections.Generic.Dictionary<string, string>/);
  });

  test('a broken extension stops generation with its location', () => {
    const doc = openApiDoc({
      Broken: {type: 'object', 'x-dictionary-key': '#/components/schemas/Missing', additionalProperties: {type: 'integer'}},
    });

    expect(() => generateCsharpCode(doc, {namespace: 'Test.Api'})).toThrow(/Dictionary at 'Broken': key enum 'Missing'/);
  });

  test("an NSwag spec's x-dictionaryKey and x-enumNames give a named enum and a dictionary keyed by it", () => {
    const doc = openApiDoc({
      ConnectionStatus: {type: 'integer', enum: [0, 1], 'x-enumNames': ['Online', 'Offline']},
      Summary: {
        type: 'object',
        properties: {
          counts: {type: 'object', 'x-dictionaryKey': {$ref: '#/components/schemas/ConnectionStatus'}, additionalProperties: {type: 'integer'}},
        },
      },
    });
    const types = generateCsharpTypes(doc, {namespace: 'Test.Api'});

    expect(types).toContain('Online = 0,');
    expect(types).toContain('global::System.Collections.Generic.Dictionary<ConnectionStatus, int>? Counts');
  });

  test("an NSwag x-dictionaryKey on a string enum keeps the dictionary string-keyed, as NSwag writes it for every enum key", () => {
    const doc = openApiDoc({
      Status: {type: 'string', enum: ['online', 'offline']},
      Summary: {
        type: 'object',
        properties: {
          counts: {type: 'object', 'x-dictionaryKey': {$ref: '#/components/schemas/Status'}, additionalProperties: {type: 'integer'}},
        },
      },
    });
    const types = generateCsharpTypes(doc, {namespace: 'Test.Api'});

    expect(types).toContain('global::System.Collections.Generic.Dictionary<string, int>? Counts');
  });
});

describe('primitive-alias schemas (resolve-through — C# has no type-alias equivalent)', () => {
  test('a top-level bare-primitive schema (with a non-default format) emits no declaration; a required $ref to it resolves to the mapped primitive with correct nullability', () => {
    const doc = openApiDoc({
      LongId: {type: 'integer', format: 'int64', nullable: true},
      Thing: {type: 'object', required: ['id'], properties: {id: {$ref: '#/components/schemas/LongId'}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toMatch(/\bclass LongId\b/);
    expect(output).not.toMatch(/\benum LongId\b/);
    // Reuses schemaToCsharpType's own format mapping, not a forked/duplicated one.
    expect(output).toMatch(/required long\? Id \{ get; init; \}/);
  });

  test('an unreferenced primitive-alias schema does not throw and emits nothing', () => {
    const doc = openApiDoc({Unused: {type: 'string'}});
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toContain('Unused');
  });

  test('a top-level array schema is still rejected — only the bare-primitive case is supported by this deviation', () => {
    const doc = openApiDoc({Ids: {type: 'array', items: {type: 'string'}}});
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/Ids/);
  });
});

describe('synthesized inline type name collisions', () => {
  // Nobody can rename an inline schema in a third-party spec, so a synthesized name that is taken gets a numeral
  // suffix (never the component), with one warning listing each location.

  test('an inline enum taken by a components.schemas entry is suffixed, the component keeps its name', () => {
    const doc = openApiDoc({
      Pet: {type: 'object', properties: {status: {type: 'string', enum: ['active', 'inactive']}}},
      PetStatus: {type: 'object', properties: {unrelated: {type: 'string'}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).toContain('public PetStatus2? Status { get; init; }');
    expect(output).toContain('public enum PetStatus2');
    expect(output).toContain('public sealed partial class PetStatus\n');
  });

  test('a synthesized inline enum meeting a synthesized inline object is suffixed, the object first by location', () => {
    const doc = openApiDoc({
      Foo: {type: 'object', properties: {BarBaz: {type: 'object', properties: {x: {type: 'integer'}}}}},
      FooBar: {type: 'object', properties: {Baz: {type: 'string', enum: ['open', 'closed']}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).toContain('public sealed partial class FooBarBaz\n');
    expect(output).toContain('public enum FooBarBaz2');
  });

  test('a generated type name is never taken: the inline type is suffixed', () => {
    const doc = openApiDoc({Api: {type: 'object', properties: {exception: {type: 'string', enum: ['a']}}}});
    expect(generateCsharpTypes(doc, {namespace: 'Test.Api'})).toContain('public enum ApiException2');
  });

  test('identical inline enums under one property name share that name, in both properties and parameters', () => {
    const measure = {type: 'string', enum: ['kWh', 'm3'], 'x-enum-varnames': ['KWh', 'M3']};
    const doc = openApiDoc(
      {Reading: {type: 'object', properties: {measureType: measure}}},
      {
        '/b': {get: {operationId: 'getB', parameters: [{name: 'measureType', in: 'query', schema: measure}], responses: {'204': {description: 'ok'}}}},
        '/a': {get: {operationId: 'getA', parameters: [{name: 'measureType', in: 'query', schema: measure}], responses: {'204': {description: 'ok'}}}},
      },
    );
    const files = generateCsharpCode(doc, {namespace: 'Test.Api'});
    const all = [...files.values()].join('\n');
    expect(all.match(/public enum \w+/g)).toEqual(['public enum MeasureType']);
    expect(files.get('DefaultClient.cs')!).toContain('GetAAsync(MeasureType? measureType = null');
    expect(files.get('DefaultClient.cs')!).toContain('GetBAsync(MeasureType? measureType = null');
  });

  test('enums with other values, or other x-enum-varnames, are not shared', () => {
    const doc = openApiDoc({
      A: {type: 'object', properties: {kind: {type: 'integer', enum: [1, 2], 'x-enum-varnames': ['One', 'Two']}}},
      B: {type: 'object', properties: {kind: {type: 'integer', enum: [1, 2], 'x-enum-varnames': ['Uno', 'Dos']}}},
      C: {type: 'object', properties: {kind: {type: 'integer', enum: [2, 1], 'x-enum-varnames': ['Two', 'One']}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output.match(/public enum \w+/g)).toEqual(['public enum AKind', 'public enum BKind', 'public enum CKind']);
  });

  test('the same inline schema resolved twice dedups rather than throwing', () => {
    const doc = openApiDoc({
      Pet: {type: 'object', properties: {status: {type: 'string', enum: ['active', 'inactive']}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output.match(/public enum PetStatus/g)).toHaveLength(1);
  });

  test("a schema named like a string enum's generated converter stops generation, naming both and the hook", () => {
    const doc = openApiDoc({
      Pet: {type: 'object', properties: {status: {type: 'string', enum: ['active']}}},
      PetStatusJsonConverter: {type: 'object', properties: {x: {type: 'string'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(
      /'PetStatus'.*'PetStatusJsonConverter'.*components\.schemas entry 'PetStatusJsonConverter'.*`schemaName`/,
    );
  });
});

describe('every type in Types.cs', () => {
  test('an inline type of an operation is declared in Types.cs, after the component schemas, and in no client file', () => {
    const doc = openApiDoc(
      {Pet: {type: 'object', properties: {name: {type: 'string'}}}},
      {
        '/pets': {
          post: {
            tags: ['Pets'],
            operationId: 'createPet',
            requestBody: {content: {'application/json': {schema: {type: 'object', properties: {name: {type: 'string'}}}}}},
            responses: {'204': {description: 'ok'}},
          },
        },
      },
    );
    const files = generateCsharpCode(doc, {namespace: 'Test.Api'});
    const types = files.get('Types.cs')!;
    expect(types.indexOf('class Pet\n')).toBeLessThan(types.indexOf('class CreatePetBody\n'));
    expect(files.get('PetsClient.cs')!).not.toContain('class CreatePetBody');
  });
});

describe('ASP.NET quoted-number shape (type: [numeric, string])', () => {
  // Microsoft.AspNetCore.OpenApi emits this when NumberHandling is AllowReadingFromString; it means "may arrive quoted", not "number or string" — safe to collapse since the generated BaseClient uses the matching JsonSerializerDefaults.Web.

  test('collapses each numeric/string pair to the CLR type its format implies', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});

    expect(output).toMatch(/required double GrossArea \{ get; init; \}/);
    expect(output).toMatch(/required int Count \{ get; init; \}/);
    expect(output).toMatch(/required long BigCount \{ get; init; \}/);
  });

  test('a "null" member in the same type array still produces a nullable CLR type', async () => {
    const doc = await parseOpenApiSpec(join(fixturesDir, 'csharp-spec.json'));
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});

    expect(output).toMatch(/double\? OptionalArea \{ get; init; \}/);
    expect(output).toMatch(/int\? OptionalCount \{ get; init; \}/);
  });

  test('an uncorroborated multi-type array still throws, and does not advise adding a discriminator', () => {
    // No format/pattern: could genuinely mean "a number or a string" from a non-.NET producer, so collapsing would silently under-type it.
    const doc = openApiDoc({
      Thing: {type: 'object', properties: {value: {type: ['number', 'string']}}},
    });

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/Thing\.value/);
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/multi-type array/);
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).not.toThrow(/discriminator/);
  });

  test('a genuinely unrelated multi-type array (no string member) is not collapsed', () => {
    const doc = openApiDoc({
      Thing: {type: 'object', properties: {value: {type: ['number', 'boolean'], format: 'double'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/multi-type array/);
  });
});

describe('remaining C# correctness guards', () => {
  test('x-enum-varnames stays aligned when the enum array contains null', () => {
    // varNames is validated against values.length (nulls included), so indexing by position
    // in the null-filtered list shifts every name after a null onto the wrong member.
    const decl = generateCsharpEnum({
      name: 'Flag',
      values: [null, 'a', 'b'],
      isNumeric: false, converter: 'FlagJsonConverter',
      varNames: ['Unknown', 'A', 'B'],
    }, false);

    expect(decl).toContain('"a" => Flag.A');
    expect(decl).toContain('"b" => Flag.B');
    expect(decl).not.toContain('Flag.Unknown');
  });

  test('a pattern alone does not collapse a genuine number-or-string union', () => {
    // In JSON Schema `pattern` constrains only the string member, so it is exactly what a real
    // union looks like — a numeric `format` is the only accepted corroboration.
    const doc = openApiDoc({
      Thing: {type: 'object', properties: {value: {type: ['number', 'string'], pattern: '^[a-z]+$'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/multi-type array/);
  });
});

describe('string enum wire values', () => {
  test('the converter exposes one member-to-wire map, used by both serialization paths', () => {
    const output = generateCsharpEnum({name: 'Status', values: ['in-progress', 'on hold', 'n/a'], isNumeric: false, converter: 'StatusJsonConverter'}, false);
    expect(output).toContain('public static string ToWire(Status value) => value switch');
    expect(output).toContain('Status.InProgress => "in-progress",');
    expect(output).toContain('Status.OnHold => "on hold",');
    expect(output).toContain('writer.WriteStringValue(ToWire(value));');
    // The map must not be duplicated inline in Write.
    expect(output.match(/Status\.InProgress => "in-progress"/g)?.length).toBe(1);
  });
});

describe('any-JSON schema ({} maps to JsonElement)', () => {
  const docWith = (schemas: Record<string, unknown>) => openApiDoc(schemas);

  test('a top-level {} schema emits no declaration and every $ref to it resolves to JsonElement', () => {
    const doc = docWith({
      JsonElement: {},
      Holder: {
        type: 'object',
        required: ['value'],
        properties: {
          value: {$ref: '#/components/schemas/JsonElement'},
          optionalValue: {$ref: '#/components/schemas/JsonElement'},
          inline: {},
          list: {type: 'array', items: {$ref: '#/components/schemas/JsonElement'}},
        },
      },
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toMatch(/class global::System.Text.Json.JsonElement\b/);
    expect(output).toContain('public required global::System.Text.Json.JsonElement Value { get; init; }');
    expect(output).toContain('public global::System.Text.Json.JsonElement? OptionalValue { get; init; }');
    expect(output).toContain('public global::System.Text.Json.JsonElement? Inline { get; init; }');
    expect(output).toContain('public global::System.Collections.Generic.List<global::System.Text.Json.JsonElement>? List { get; init; }');
  });

  test('a description-only schema under any other name resolves the same way', () => {
    const doc = docWith({AnyValue: {description: 'anything'}, Holder: {type: 'object', properties: {v: {$ref: '#/components/schemas/AnyValue'}}}});
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toMatch(/class AnyValue\b/);
    expect(output).toContain('public global::System.Text.Json.JsonElement? V { get; init; }');
  });

  test('a schema with a constraint is not any-JSON: an unsupported top-level shape names what it actually is', () => {
    const doc = docWith({Names: {type: 'array', items: {type: 'string'}}});
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/'Names'.*type: 'array'/);
  });
});

describe('partial declarations', () => {
  const doc = openApiDoc({
    Pet: {oneOf: [{$ref: '#/components/schemas/Cat'}], discriminator: {propertyName: 'kind'}},
    Cat: {type: 'object', properties: {kind: {type: 'string'}, name: {type: 'string'}}},
    Base: {type: 'object', properties: {id: {type: 'integer'}}},
    Child: {allOf: [{$ref: '#/components/schemas/Base'}, {type: 'object', properties: {n: {type: 'string'}}}]},
  });

  test('every class is partial and keeps its sealed/abstract modifier', () => {
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).toContain('public abstract partial class Pet');
    expect(output).toContain('public sealed partial class Cat : Pet');
    expect(output).toContain('public partial class Base');
    expect(output).toContain('public sealed partial class Child : Base');
  });

  test('records are partial too', () => {
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api', objectStyle: 'record'});
    expect(output).toContain('public sealed partial record Cat : Pet');
  });
});

describe('discriminator values match the TypeScript side', () => {
  test('an unmapped variant is selected by its exact schema name, a bare-name mapping value is honoured', () => {
    const schemas = {
      Shape: {
        oneOf: [{$ref: '#/components/schemas/Circle'}, {$ref: '#/components/schemas/SquareShape'}, {$ref: '#/components/schemas/Line'}],
        discriminator: {propertyName: 'kind', mapping: {sq: 'SquareShape'}},
      },
      Circle: {type: 'object'},
      SquareShape: {type: 'object'},
      Line: {type: 'object'},
    } as unknown as Record<string, OpenAPIV3.SchemaObject>;

    const base = classifyPolymorphism(schemas).bases.get('Shape')!;

    expect(base.variants.map((v) => v.discriminatorValue)).toEqual(['Circle', 'sq', 'Line']);
  });
});

describe('a property named like its own type (CS0542)', () => {
  const generate = (schemas: Record<string, unknown>) => generateCsharpTypes(openApiDoc(schemas), {namespace: 'Test.Api'});

  test('is renamed {Type}Value and keeps its wire name', () => {
    const code = generate({Address: {type: 'object', properties: {address: {type: 'string'}, city: {type: 'string'}}}});

    expect(code).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("address")]\n    public string? AddressValue { get; init; }');
    expect(code).not.toMatch(/ Address \{ get;/);
  });

  test('also applies when the wire name is already the type name, and to generic templates', () => {
    const code = generate({
      Box: {type: 'object', properties: {Box: {type: 'string'}}},
      Page: {type: 'object', $defs: {T: {$dynamicAnchor: 'T'}}, properties: {page: {$dynamicRef: '#T'}}},
    });

    expect(code).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("Box")]\n    public string? BoxValue');
    expect(code).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("page")]\n    public T? PageValue');
  });

  test('when {Type}Value is taken, the renamed property later in wire-name order is suffixed', () => {
    const code = generate({Address: {type: 'object', properties: {address: {type: 'string'}, addressValue: {type: 'string'}}}});

    expect(code).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("address")]\n    public string? AddressValue { get; init; }');
    expect(code).toContain('[global::System.Text.Json.Serialization.JsonPropertyName("addressValue")]\n    public string? AddressValue2 { get; init; }');
  });
});

describe('numeric enums declared as OAS 3.1 type arrays', () => {
  test('type: [integer, null] still emits a numeric enum', () => {
    const code = generateCsharpTypes(
      openApiDoc({Level: {type: ['integer', 'null'], enum: [1, 2, null], 'x-enum-varnames': ['Low', 'High', 'None']}}),
      {namespace: 'Test.Api'},
    );

    expect(code).toContain('Low = 1');
    expect(code).not.toContain('global::System.Text.Json.Serialization.JsonConverter<Level>');
  });
});

describe('allOf inheritance (third-party shapes)', () => {
  const load = async () =>
    generateCsharpTypes(await parseOpenApiSpec(join(fixturesDir, 'third-party-shapes-spec.json')), {namespace: 'Test.Api'});

  /** One generated type, from its declaration to its closing brace. */
  const blockOf = (output: string, typeName: string): string => {
    const start = output.search(new RegExp(`partial class ${typeName}\\b`));
    return output.slice(start, output.indexOf('\n}\n', start));
  };

  test("keeps a schema's own properties beside a single allOf ref (the trial's ListResponse)", async () => {
    const output = await load();
    expect(output).toContain('public partial class ListResponse : Response');
    expect(blockOf(output, 'ListResponse')).toContain('public Metadata? Metadata { get; init; }');
  });

  test('with several refs, the first stays the unsealed base and the others are flattened', async () => {
    const output = await load();
    expect(output).toContain('public partial class Response : LinkList');
    expect(output).toContain('public sealed partial class BuildingResponse : Response');
    const building = blockOf(output, 'BuildingResponse');
    expect(building).toContain('BuildingId');
    expect(building).toContain('ConstructedAt');
    expect(building).not.toContain('Links');
  });

  test('a flattened property the base chain declares with the same type is left out', async () => {
    const output = await load();
    const estate = blockOf(output, 'EstateResponse');
    expect(estate).toContain('EstateId');
    expect(estate).not.toContain('Links');
  });

  test('a flattened property the base chain declares with another type stops generation naming both', () => {
    const doc = openApiDoc({
      Base: {type: 'object', properties: {links: {type: 'array', items: {type: 'string'}}}},
      Other: {type: 'object', properties: {links: {type: 'string'}}},
      Combined: {allOf: [{$ref: '#/components/schemas/Base'}, {$ref: '#/components/schemas/Other'}]},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(
      /'Combined' declares property 'links' \(from 'Other'\) as 'string\?'.*\(from 'Base'\) as 'global::System.Collections.Generic.List<string>\?'/,
    );
  });

  test('a flattened member recurses through its own allOf', () => {
    const doc = openApiDoc({
      Root: {type: 'object', properties: {id: {type: 'string'}}},
      Named: {type: 'object', properties: {name: {type: 'string'}}},
      Labelled: {allOf: [{$ref: '#/components/schemas/Named'}], properties: {label: {type: 'string'}}},
      Combined: {allOf: [{$ref: '#/components/schemas/Root'}, {$ref: '#/components/schemas/Labelled'}]},
    });
    const combined = blockOf(generateCsharpTypes(doc, {namespace: 'Test.Api'}), 'Combined');
    expect(combined).toContain('public string? Name { get; init; }');
    expect(combined).toContain('public string? Label { get; init; }');
  });

  test('an inline type is synthesised once, under the schema that owns the property', async () => {
    const output = await load();
    expect(output.match(/partial class AssetData\b/g)).toHaveLength(1);
    expect(output).not.toContain('AssetResponseData');
    expect(blockOf(output, 'Asset')).toContain('public AssetData? Data { get; init; }');
    expect(blockOf(output, 'AssetResponse')).toContain('public AssetData? Data { get; init; }');
  });
});
