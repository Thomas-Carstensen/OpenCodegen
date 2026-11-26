import {describe, expect, spyOn, test} from 'bun:test';
import {join} from 'node:path';
import type {OpenAPIV3} from 'openapi-types';
import {parseOpenApiSpec} from '../../../src/parser/index.js';
import {createCsharpContext, generateCsharpCode, generateCsharpTypes} from '../../helpers/generators.js';
import {
  resolveCsharpNullability,
  schemaToCsharpType,
} from '../../../src/codegen/csharp/type-map.js';
import {escapeReservedKeyword, sanitizeIdentifier, toPascalCase} from '../../../src/codegen/csharp/identifiers.js';
import {generateCsharpEnum} from '../../../src/codegen/csharp/enums.js';
import {classifyPolymorphism} from '../../../src/codegen/csharp/polymorphism.js';

const fixturesDir = join(import.meta.dir, '../../fixtures');

const createDoc = (schemas: Record<string, unknown>): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths: {},
    components: {schemas},
  }) as unknown as OpenAPIV3.Document;

describe('identifiers', () => {
  test('toPascalCase converts snake_case, kebab-case, and space-separated names', () => {
    expect(toPascalCase('user_name')).toBe('UserName');
    expect(toPascalCase('user-name')).toBe('UserName');
    expect(toPascalCase('full name')).toBe('FullName');
  });

  test('toPascalCase preserves internal casing of an already-cased word', () => {
    expect(toPascalCase('PagedResult')).toBe('PagedResult');
    expect(toPascalCase('userId')).toBe('UserId');
  });

  test('toPascalCase strips non-identifier characters like @', () => {
    expect(toPascalCase('@type')).toBe('Type');
  });

  test('toPascalCase prefixes a leading digit so the result stays a valid identifier', () => {
    expect(toPascalCase('123')).toBe('_123');
  });

  test('escapeReservedKeyword escapes an exact keyword match with a leading @', () => {
    expect(escapeReservedKeyword('class')).toBe('@class');
    expect(escapeReservedKeyword('int')).toBe('@int');
  });

  test('escapeReservedKeyword leaves non-keywords and contextual keywords alone', () => {
    expect(escapeReservedKeyword('Class')).toBe('Class'); // case-sensitive, not a real collision
    expect(escapeReservedKeyword('var')).toBe('var'); // contextual keyword, not reserved
    expect(escapeReservedKeyword('T')).toBe('T');
  });

  test('sanitizeIdentifier never needs to escape a keyword, because PascalCasing already changes the casing', () => {
    // escapeReservedKeyword mostly matters for anchors used verbatim, not PascalCased names.
    expect(sanitizeIdentifier('class')).toBe('Class');
  });
});

describe('generateCsharpEnum', () => {
  test('integer enum uses x-enum-varnames for member names and explicit member values', () => {
    const decl = generateCsharpEnum({
      name: 'Priority',
      values: [0, 1, 2],
      isNumeric: true,
      varNames: ['Low', 'Medium', 'High'],
    });

    expect(decl).toContain('public enum Priority');
    expect(decl).toContain('Low = 0');
    expect(decl).toContain('Medium = 1');
    expect(decl).toContain('High = 2');
    expect(decl).not.toContain('JsonConverter');
  });

  test('string enum with non-identifier wire values gets a converter that round-trips the original values', () => {
    const decl = generateCsharpEnum({
      name: 'Status',
      values: ['in-progress', 'on hold', 'n/a'],
      isNumeric: false,
    });

    expect(decl).toContain('[JsonConverter(typeof(StatusJsonConverter))]');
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
      const decl = generateCsharpEnum({name: 'Flag', values: ['on', null], isNumeric: false});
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
    const doc = createDoc({Address: {type: 'object', properties: {city: {type: 'string'}}}});
    const ctx = createCsharpContext(doc);
    const schema = {oneOf: [{type: 'null'}, {$ref: '#/components/schemas/Address'}]} as OpenAPIV3.SchemaObject;

    const {nullable, effective} = resolveCsharpNullability(schema, ctx);

    expect(nullable).toBe(true);
    expect(effective).toEqual({$ref: '#/components/schemas/Address'});
  });

  test('a true multi-branch oneOf (no null branch) is left alone for schemaToCsharpType to reject', () => {
    const doc = createDoc({A: {type: 'object'}, B: {type: 'object'}});
    const ctx = createCsharpContext(doc);
    const schema = {
      oneOf: [{$ref: '#/components/schemas/A'}, {$ref: '#/components/schemas/B'}],
    } as OpenAPIV3.SchemaObject;

    const {nullable, effective} = resolveCsharpNullability(schema, ctx);

    expect(nullable).toBe(false);
    expect(effective).toBe(schema);
  });

  test('recognizes plain nullable: true (OAS 3.0 form)', () => {
    const doc = createDoc({});
    const ctx = createCsharpContext(doc);
    const {nullable} = resolveCsharpNullability({type: 'string', nullable: true} as OpenAPIV3.SchemaObject, ctx);
    expect(nullable).toBe(true);
  });
});

describe('schemaToCsharpType', () => {
  test('maps formats to their pinned CLR types', () => {
    const doc = createDoc({});
    const ctx = createCsharpContext(doc);
    expect(schemaToCsharpType({type: 'string', format: 'date-time'} as OpenAPIV3.SchemaObject, ctx)).toBe('DateTimeOffset');
    expect(schemaToCsharpType({type: 'string', format: 'date'} as OpenAPIV3.SchemaObject, ctx)).toBe('DateOnly');
    expect(schemaToCsharpType({type: 'string', format: 'uuid'} as OpenAPIV3.SchemaObject, ctx)).toBe('Guid');
    expect(schemaToCsharpType({type: 'integer', format: 'int64'} as OpenAPIV3.SchemaObject, ctx)).toBe('long');
    expect(schemaToCsharpType({type: 'integer'} as OpenAPIV3.SchemaObject, ctx)).toBe('int');
  });

  test('a $ref to a top-level bare-primitive-alias schema resolves straight through to the primitive type', () => {
    // FilePart is never emitted as its own class, so a $ref to it must not fall back to sanitizeIdentifier(name) — a type that doesn't exist.
    const doc = createDoc({FilePart: {type: 'string', format: 'binary', nullable: true}});
    const ctx = createCsharpContext(doc);
    expect(schemaToCsharpType({$ref: '#/components/schemas/FilePart'} as OpenAPIV3.ReferenceObject, ctx)).toBe('string');
  });

  test('a true undiscriminated union throws a codegen-time error naming the schema', () => {
    const doc = createDoc({A: {type: 'string'}, B: {type: 'integer'}});
    const ctx = createCsharpContext(doc);
    const schema = {
      oneOf: [{$ref: '#/components/schemas/A'}, {$ref: '#/components/schemas/B'}],
    } as OpenAPIV3.SchemaObject;

    expect(() => schemaToCsharpType(schema, ctx, 'Widget', 'value')).toThrow(/Widget\.value/);
  });

  test('a generic instantiation substitutes the bound type directly, never emitting a concrete name', () => {
    const doc = createDoc({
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

  test('emits the namespace and a nullable-enabled, System.Text.Json-ready header', async () => {
    const output = await load();
    expect(output).toContain('namespace Test.Api;');
    expect(output).toContain('#nullable enable');
    expect(output).toContain('using System.Text.Json.Serialization;');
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
    expect(output).toMatch(/Dictionary<string, string>\? Metadata \{ get; init; \}/);
  });

  test('Widget.owner unwraps the ASP.NET nullable-wrapper oneOf into Address?, not a union', async () => {
    const output = await load();
    expect(output).toMatch(/required Address\? Owner \{ get; init; \}/);
    expect(output).not.toContain('OwnerOneOf');
  });

  test('Tags (a top-level pure dictionary schema) becomes a sealed class inheriting Dictionary<string, string>', async () => {
    const output = await load();
    expect(output).toMatch(/public sealed partial class Tags : Dictionary<string, string>/);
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
    expect(output).toContain('[JsonConverter(typeof(StatusJsonConverter))]');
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
    expect(output).toContain('[JsonPolymorphic(TypeDiscriminatorPropertyName = "petType")]');
    expect(output).toContain('[JsonDerivedType(typeof(Cat), "cat")]');
    expect(output).toContain('[JsonDerivedType(typeof(Dog), "dog")]');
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
    expect(output).toMatch(/required List<T> Items \{ get; init; \}/);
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
    expect(output).toMatch(/public sealed partial class Tags : Dictionary<string, string>/);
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
    expect(output).toMatch(/List<AssetLabelTags>\? Tags \{ get; init; \}/);
    expect(output).toContain('public sealed partial class AssetLabelTags');
    expect(output).toMatch(/required string Key \{ get; init; \}/);
  });

  test('a synthesized inline object name colliding with an existing components.schemas entry throws, naming both', () => {
    const doc = createDoc({
      Asset: {type: 'object', properties: {data: {type: 'object', properties: {x: {type: 'string'}}}}},
      AssetData: {type: 'object', properties: {y: {type: 'string'}}},
    });

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/AssetData/);
  });

  test('two synthesized inline object names colliding with each other (from different sources) throws, naming both', () => {
    const doc = createDoc({
      Foo: {type: 'object', properties: {barBaz: {type: 'object', properties: {x: {type: 'string'}}}}},
      FooBar: {type: 'object', properties: {baz: {type: 'object', properties: {y: {type: 'string'}}}}},
    });

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/FooBarBaz/);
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

    expect(types).toMatch(/required Dictionary<Priority, int> Counts \{ get; init; \}/);
    expect(types).toMatch(/(?<!required )Dictionary<Priority, string\?>\? OptionalLabels \{ get; init; \}/);
    expect(types).toMatch(/PriorityCounts\? Named \{ get; init; \}/);
  });

  test('a named dictionary class inherits a dictionary keyed by the enum', async () => {
    const types = (await load()).get('Types.cs')!;

    expect(types).toMatch(/public sealed partial class PriorityCounts : Dictionary<Priority, int>/);
  });

  test('an operation response keyed by an integer enum returns a dictionary keyed by the enum', async () => {
    const client = (await load()).get('WireClient.cs')!;

    expect(client).toContain('Task<Dictionary<WireLevel, int>> GetLevelCountsAsync(');
  });

  test('a dictionary without the extension keeps string keys', async () => {
    const types = (await load()).get('Types.cs')!;

    expect(types).toMatch(/public sealed partial class Tags : Dictionary<string, string>/);
  });

  test('a broken extension stops generation with its location', () => {
    const doc = createDoc({
      Broken: {type: 'object', 'x-dictionary-key': '#/components/schemas/Missing', additionalProperties: {type: 'integer'}},
    });

    expect(() => generateCsharpCode(doc, {namespace: 'Test.Api'})).toThrow(/Dictionary at 'Broken': key enum 'Missing'/);
  });
});

describe('primitive-alias schemas (resolve-through — C# has no type-alias equivalent)', () => {
  test('a top-level bare-primitive schema (with a non-default format) emits no declaration; a required $ref to it resolves to the mapped primitive with correct nullability', () => {
    const doc = createDoc({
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
    const doc = createDoc({Unused: {type: 'string'}});
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toContain('Unused');
  });

  test('a top-level array schema is still rejected — only the bare-primitive case is supported by this deviation', () => {
    const doc = createDoc({Ids: {type: 'array', items: {type: 'string'}}});
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/Ids/);
  });
});

describe('synthesized inline type name collisions', () => {
  // Every synthesized name shares a namespace with components.schemas entries and other synthesized names, so any clash is a CS0101 duplicate; codegen throws naming both sources rather than let the consumer's compiler reject it.

  test('an inline enum colliding with a components.schemas entry throws, naming both', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {status: {type: 'string', enum: ['active', 'inactive']}}},
      PetStatus: {type: 'object', properties: {unrelated: {type: 'string'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/PetStatus/);
  });

  test('an inline object colliding with a components.schemas entry throws, naming both', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {details: {type: 'object', properties: {age: {type: 'integer'}}}}},
      PetDetails: {type: 'object', properties: {unrelated: {type: 'string'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/PetDetails/);
  });

  test('a synthesized inline enum colliding with a synthesized inline object throws', () => {
    // Neither `FooBarBaz` exists in components.schemas — only cross-kind checking catches this (Foo.BarBaz synthesizes an object, FooBar.Baz an enum, same name either way).
    const doc = createDoc({
      Foo: {type: 'object', properties: {BarBaz: {type: 'object', properties: {x: {type: 'integer'}}}}},
      FooBar: {type: 'object', properties: {Baz: {type: 'string', enum: ['open', 'closed']}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/FooBarBaz/);
  });

  test('the same inline schema resolved twice dedups rather than throwing', () => {
    const doc = createDoc({
      Pet: {type: 'object', properties: {status: {type: 'string', enum: ['active', 'inactive']}}},
    });
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output.match(/public enum PetStatus/g)).toHaveLength(1);
  });
});

describe('identifier derivation guards', () => {
  test('a wire name with no ASCII letters or digits throws instead of collapsing to "_"', () => {
    // Two such names would otherwise both become `_`, silently merging into one member.
    expect(() => toPascalCase('---')).toThrow(/no ASCII/);
    expect(() => sanitizeIdentifier('日本語')).toThrow(/no ASCII/);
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
    const doc = createDoc({
      Thing: {type: 'object', properties: {value: {type: ['number', 'string']}}},
    });

    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/Thing\.value/);
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/multi-type array/);
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).not.toThrow(/discriminator/);
  });

  test('a genuinely unrelated multi-type array (no string member) is not collapsed', () => {
    const doc = createDoc({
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
      isNumeric: false,
      varNames: ['Unknown', 'A', 'B'],
    });

    expect(decl).toContain('"a" => Flag.A');
    expect(decl).toContain('"b" => Flag.B');
    expect(decl).not.toContain('Flag.Unknown');
  });

  test('a pattern alone does not collapse a genuine number-or-string union', () => {
    // In JSON Schema `pattern` constrains only the string member, so it is exactly what a real
    // union looks like — a numeric `format` is the only accepted corroboration.
    const doc = createDoc({
      Thing: {type: 'object', properties: {value: {type: ['number', 'string'], pattern: '^[a-z]+$'}}},
    });
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/multi-type array/);
  });
});

describe('string enum wire values', () => {
  test('the converter exposes one member-to-wire map, used by both serialization paths', () => {
    const output = generateCsharpEnum({name: 'Status', values: ['in-progress', 'on hold', 'n/a'], isNumeric: false});
    expect(output).toContain('public static string ToWire(Status value) => value switch');
    expect(output).toContain('Status.InProgress => "in-progress",');
    expect(output).toContain('Status.OnHold => "on hold",');
    expect(output).toContain('writer.WriteStringValue(ToWire(value));');
    // The map must not be duplicated inline in Write.
    expect(output.match(/Status\.InProgress => "in-progress"/g)?.length).toBe(1);
  });
});

describe('any-JSON schema ({} maps to JsonElement)', () => {
  const docWith = (schemas: Record<string, unknown>) => createDoc(schemas);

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
    expect(output).not.toMatch(/class JsonElement\b/);
    expect(output).toContain('public required JsonElement Value { get; init; }');
    expect(output).toContain('public JsonElement? OptionalValue { get; init; }');
    expect(output).toContain('public JsonElement? Inline { get; init; }');
    expect(output).toContain('public List<JsonElement>? List { get; init; }');
  });

  test('a description-only schema under any other name resolves the same way', () => {
    const doc = docWith({AnyValue: {description: 'anything'}, Holder: {type: 'object', properties: {v: {$ref: '#/components/schemas/AnyValue'}}}});
    const output = generateCsharpTypes(doc, {namespace: 'Test.Api'});
    expect(output).not.toMatch(/class AnyValue\b/);
    expect(output).toContain('public JsonElement? V { get; init; }');
  });

  test('a schema with a constraint is not any-JSON: an unsupported top-level shape names what it actually is', () => {
    const doc = docWith({Names: {type: 'array', items: {type: 'string'}}});
    expect(() => generateCsharpTypes(doc, {namespace: 'Test.Api'})).toThrow(/'Names'.*type: 'array'/);
  });
});

describe('partial declarations', () => {
  const doc = createDoc({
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
  const generate = (schemas: Record<string, unknown>) => generateCsharpTypes(createDoc(schemas), {namespace: 'Test.Api'});

  test('is renamed {Type}Value and keeps its wire name', () => {
    const code = generate({Address: {type: 'object', properties: {address: {type: 'string'}, city: {type: 'string'}}}});

    expect(code).toContain('[JsonPropertyName("address")]\n    public string? AddressValue { get; init; }');
    expect(code).not.toMatch(/ Address \{ get;/);
  });

  test('also applies when the wire name is already the type name, and to generic templates', () => {
    const code = generate({
      Box: {type: 'object', properties: {Box: {type: 'string'}}},
      Page: {type: 'object', $defs: {T: {$dynamicAnchor: 'T'}}, properties: {page: {$dynamicRef: '#T'}}},
    });

    expect(code).toContain('[JsonPropertyName("Box")]\n    public string? BoxValue');
    expect(code).toContain('[JsonPropertyName("page")]\n    public T? PageValue');
  });

  test('throws naming the type and both properties when {Type}Value is taken', () => {
    expect(() =>
      generate({Address: {type: 'object', properties: {address: {type: 'string'}, addressValue: {type: 'string'}}}}),
    ).toThrow(/Address.*'address'.*AddressValue.*'addressValue'/s);
  });
});

describe('numeric enums declared as OAS 3.1 type arrays', () => {
  test('type: [integer, null] still emits a numeric enum', () => {
    const code = generateCsharpTypes(
      createDoc({Level: {type: ['integer', 'null'], enum: [1, 2, null], 'x-enum-varnames': ['Low', 'High', 'None']}}),
      {namespace: 'Test.Api'},
    );

    expect(code).toContain('Low = 1');
    expect(code).not.toContain('JsonConverter<Level>');
  });
});
