import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {OpenAPIV3} from 'openapi-types';
import {classifyGenerics} from '../../../src/codegen/generics.js';
import {memoizeMergeAllOf} from '../../../src/parser/resolver.js';
import {analyzeDateLayouts, type DateLayout} from '../../../src/codegen/typescript/dates.js';
import {generateTypes} from '../../helpers/generators.js';
import {generateCode} from '../../../src/codegen/index.js';
import type {CodegenConfig} from '../../../src/config/schema.js';

const createDoc = (schemas: Record<string, unknown>): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths: {},
    components: {schemas},
  }) as unknown as OpenAPIV3.Document;

const analyze = (doc: OpenAPIV3.Document) => analyzeDateLayouts(doc, classifyGenerics(doc), memoizeMergeAllOf(doc));

const layoutsOf = (schemas: Record<string, unknown>): Map<string, DateLayout> => analyze(createDoc(schemas)).layouts;

const ref = (name: string) => ({$ref: `#/components/schemas/${name}`});
const dateTime = {type: 'string', format: 'date-time'};
const date = {type: 'string', format: 'date'};
const withDate = {type: 'object', properties: {at: dateTime}};

const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../fixtures/dates-spec.json'), 'utf-8')) as OpenAPIV3.Document;

describe('analyzeDateLayouts', () => {
  describe('direct fields', () => {
    test('marks date-time and date properties with their kind', () => {
      const layouts = layoutsOf({
        Event: {type: 'object', properties: {at: dateTime, day: date, note: {type: 'string'}, time: {type: 'string', format: 'time'}}},
      });

      expect(layouts.get('Event')).toEqual({kind: 'object', properties: {at: 'date-time', day: 'date'}});
    });

    test('reads the 3.0 nullable form and the 3.1 type array with null in either order', () => {
      const layouts = layoutsOf({
        Nullable: {
          type: 'object',
          properties: {
            legacy: {...dateTime, nullable: true},
            nullLast: {type: ['string', 'null'], format: 'date-time'},
            nullFirst: {type: ['null', 'string'], format: 'date'},
          },
        },
      });

      expect(layouts.get('Nullable')).toEqual({
        kind: 'object',
        properties: {legacy: 'date-time', nullLast: 'date-time', nullFirst: 'date'},
      });
    });

    test('a schema that reaches no date is not in the map', () => {
      const layouts = layoutsOf({Plain: {type: 'object', properties: {name: {type: 'string'}}}, Event: withDate});

      expect([...layouts.keys()]).toEqual(['Event']);
    });
  });

  describe('references and containers', () => {
    test('points at a referenced schema by name and describes arrays and inline objects in place', () => {
      const layouts = layoutsOf({
        Event: withDate,
        Holder: {
          type: 'object',
          properties: {
            event: ref('Event'),
            events: {type: 'array', items: ref('Event')},
            stamps: {type: 'array', items: dateTime},
            meta: {type: 'object', properties: {createdAt: dateTime, author: {type: 'string'}}},
            plain: {type: 'array', items: {type: 'string'}},
          },
        },
      });

      expect(layouts.get('Holder')).toEqual({
        kind: 'object',
        properties: {
          event: {kind: 'ref', name: 'Event'},
          events: {kind: 'array', items: {kind: 'ref', name: 'Event'}},
          stamps: {kind: 'array', items: 'date-time'},
          meta: {kind: 'object', properties: {createdAt: 'date-time'}},
        },
      });
    });

    test('describes dictionary values, with and without fixed properties', () => {
      const layouts = layoutsOf({
        Event: withDate,
        Pure: {type: 'object', additionalProperties: ref('Event')},
        Mixed: {type: 'object', properties: {createdAt: dateTime}, additionalProperties: date},
      });

      expect(layouts.get('Pure')).toEqual({kind: 'object', additional: {kind: 'ref', name: 'Event'}});
      expect(layouts.get('Mixed')).toEqual({
        kind: 'object',
        properties: {createdAt: 'date-time'},
        additional: 'date',
        declared: ['createdAt'],
      });
    });

    test('lists a declared property that holds no date, so it is not read as an extra key', () => {
      const layouts = layoutsOf({
        Mixed: {type: 'object', properties: {label: {type: 'string'}, createdAt: dateTime}, additionalProperties: date},
      });

      expect(layouts.get('Mixed')).toEqual({
        kind: 'object',
        properties: {createdAt: 'date-time'},
        additional: 'date',
        declared: ['label', 'createdAt'],
      });
    });

    test('has no declared list without additionalProperties', () => {
      const layouts = layoutsOf({Plain: {type: 'object', properties: {label: {type: 'string'}, createdAt: dateTime}}});

      expect(layouts.get('Plain')).not.toHaveProperty('declared');
    });
  });

  describe('allOf', () => {
    test('includes every member that reaches a date, referenced or inline', () => {
      const layouts = layoutsOf({
        Event: withDate,
        Derived: {allOf: [ref('Event'), {type: 'object', properties: {endsOn: date}}]},
      });

      expect(layouts.get('Derived')).toEqual({
        kind: 'all',
        members: [{kind: 'ref', name: 'Event'}, {kind: 'object', properties: {endsOn: 'date'}}],
      });
    });

    test('a single member that reaches a date is the layout itself', () => {
      const layouts = layoutsOf({
        Base: {type: 'object', properties: {name: {type: 'string'}}},
        Derived: {allOf: [ref('Base'), {type: 'object', properties: {endsOn: date}}]},
      });

      expect(layouts.get('Derived')).toEqual({kind: 'object', properties: {endsOn: 'date'}});
    });

    test("covers the schema's own properties beside the allOf, as the type emitter declares them", () => {
      const layouts = layoutsOf({
        Event: withDate,
        Derived: {allOf: [ref('Event')], properties: {endsOn: date}},
      });

      expect(layouts.get('Derived')).toEqual({
        kind: 'all',
        members: [{kind: 'ref', name: 'Event'}, {kind: 'object', properties: {endsOn: 'date'}}],
      });
    });

    test('an own property that replaces a member date with a string is not converted, as the type omits the member one', () => {
      const layouts = layoutsOf({
        Event: {type: 'object', properties: {at: dateTime, day: date}},
        Derived: {allOf: [ref('Event')], properties: {at: {type: 'string'}}},
        Fragment: {allOf: [ref('Event'), {properties: {day: {type: 'string'}}}]},
      });

      expect(layouts.get('Derived')).toEqual({kind: 'object', properties: {day: 'date'}});
      expect(layouts.get('Fragment')).toEqual({kind: 'object', properties: {at: 'date-time'}});
    });
  });

  describe('discriminated unions', () => {
    test('maps each wire value to its branch, from the mapping and from the exact schema name', () => {
      const layouts = layoutsOf({
        Shape: {
          oneOf: [ref('Circle'), ref('Square'), ref('Line')],
          discriminator: {propertyName: 'kind', mapping: {circle: '#/components/schemas/Circle'}},
        },
        Circle: withDate,
        Square: {type: 'object', properties: {drawnOn: date}},
        Line: {type: 'object', properties: {length: {type: 'number'}}},
      });

      expect(layouts.get('Shape')).toEqual({
        kind: 'union',
        property: 'kind',
        branches: {circle: {kind: 'ref', name: 'Circle'}, Square: {kind: 'ref', name: 'Square'}},
      });
    });

    test('accepts anyOf and bare schema names in the mapping', () => {
      const layouts = layoutsOf({
        Shape: {anyOf: [ref('Circle')], discriminator: {propertyName: 'kind', mapping: {round: 'Circle'}}},
        Circle: withDate,
      });

      expect(layouts.get('Shape')).toEqual({kind: 'union', property: 'kind', branches: {round: {kind: 'ref', name: 'Circle'}}});
    });

    test('a discriminated union whose branches reach no date drops out', () => {
      const layouts = layoutsOf({
        Shape: {oneOf: [ref('Line')], discriminator: {propertyName: 'kind'}},
        Line: {type: 'object', properties: {length: {type: 'number'}}},
      });

      expect(layouts.has('Shape')).toBe(false);
    });
  });

  describe('nullable wrapper', () => {
    test.each(['oneOf', 'anyOf'])('%s with exactly one non-null branch is that branch', (keyword) => {
      const layouts = layoutsOf({
        Event: withDate,
        Holder: {type: 'object', properties: {event: {[keyword]: [{type: 'null'}, ref('Event')]}}},
      });

      expect(layouts.get('Holder')).toEqual({kind: 'object', properties: {event: {kind: 'ref', name: 'Event'}}});
    });
  });

  describe('generics', () => {
    const pagedResult = (extra: Record<string, unknown> = {}) => ({
      type: 'object',
      $defs: {T: {$dynamicAnchor: 'T'}},
      properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}, total: {type: 'integer'}, ...extra},
    });
    const instantiation = (binding: Record<string, unknown>) => ({
      allOf: [ref('PagedResult')],
      $defs: {T: {$dynamicAnchor: 'T', ...binding}},
    });

    test('the template marks its parameter, and a reference to an instantiation names the template with the bound layout', () => {
      const layouts = layoutsOf({
        Event: withDate,
        PagedResult: pagedResult(),
        PagedResultOfEvent: instantiation(ref('Event')),
        Holder: {type: 'object', properties: {page: ref('PagedResultOfEvent')}},
      });

      expect(layouts.get('PagedResult')).toEqual({kind: 'object', properties: {items: {kind: 'array', items: {kind: 'param', index: 0}}}});
      expect(layouts.get('Holder')).toEqual({
        kind: 'object',
        properties: {page: {kind: 'ref', name: 'PagedResult', args: [{kind: 'ref', name: 'Event'}]}},
      });
      expect(layouts.has('PagedResultOfEvent')).toBe(false);
    });

    test('an inline binding at a use site is converted too', () => {
      const layouts = layoutsOf({
        PagedResult: pagedResult(),
        Holder: {type: 'object', properties: {stamps: instantiation({type: 'string', format: 'date-time'})}},
      });

      expect(layouts.get('Holder')).toEqual({
        kind: 'object',
        properties: {stamps: {kind: 'ref', name: 'PagedResult', args: ['date-time']}},
      });
    });

    test('an instantiation whose binding reaches no date keeps only the dates of the template itself', () => {
      const layouts = layoutsOf({
        Plain: {type: 'object', properties: {name: {type: 'string'}}},
        PagedResult: pagedResult({generatedAt: dateTime}),
        PagedResultOfPlain: instantiation(ref('Plain')),
        Holder: {type: 'object', properties: {page: ref('PagedResultOfPlain')}},
      });

      expect(layouts.get('Holder')).toEqual({kind: 'object', properties: {page: {kind: 'ref', name: 'PagedResult'}}});
    });

    test('an instantiation that converts nothing drops out with its holder', () => {
      const layouts = layoutsOf({
        Plain: {type: 'object', properties: {name: {type: 'string'}}},
        PagedResult: pagedResult(),
        PagedResultOfPlain: instantiation(ref('Plain')),
        Holder: {type: 'object', properties: {page: ref('PagedResultOfPlain')}},
      });

      expect(layouts.has('Holder')).toBe(false);
    });
  });

  describe('reachability fixpoint', () => {
    const cycle = {
      A: {type: 'object', properties: {child: ref('B')}},
      B: {type: 'object', properties: {parent: ref('A'), when: dateTime}},
    };

    test.each([
      ['A first', cycle],
      ['B first', {B: cycle.B, A: cycle.A}],
    ])('keeps both schemas of a mutual recursion, %s', (_order, schemas) => {
      const layouts = layoutsOf(schemas);

      expect(layouts.get('A')).toEqual({kind: 'object', properties: {child: {kind: 'ref', name: 'B'}}});
      expect(layouts.get('B')).toEqual({kind: 'object', properties: {parent: {kind: 'ref', name: 'A'}, when: 'date-time'}});
    });

    test('a cycle that reaches no date drops out entirely', () => {
      const layouts = layoutsOf({
        A: {type: 'object', properties: {child: ref('B')}},
        B: {type: 'object', properties: {parent: ref('A')}},
      });

      expect(layouts.size).toBe(0);
    });
  });

  describe('errors', () => {
    test('a date inside a prefixItems tuple stops generation, naming the schema and the shape', () => {
      const doc = createDoc({Pair: {type: 'object', properties: {range: {type: 'array', prefixItems: [dateTime, dateTime]}}}});

      expect(() => analyze(doc)).toThrow(/Schema 'Pair\.range' holds a date inside a prefixItems tuple.*dateType to 'string'/);
    });

    test('a date inside any other unmodelled keyword stops generation', () => {
      const doc = createDoc({Odd: {type: 'object', patternProperties: {'^x-': dateTime}}});

      expect(() => analyze(doc)).toThrow(/Schema 'Odd' holds a date inside 'patternProperties'/);
    });

    test('a union without a discriminator whose branch reaches a date stops generation, naming the branch', () => {
      const doc = createDoc({
        Event: withDate,
        Other: {type: 'object', properties: {name: {type: 'string'}}},
        Either: {oneOf: [ref('Other'), ref('Event')]},
      });

      expect(() => analyze(doc)).toThrow(
        /Schema 'Either' is a union without a discriminator, and its branch 'Event' holds a date.*Add a discriminator.*dateType to 'string'/,
      );
    });

    test('a union without a discriminator that reaches no date drops out without an error', () => {
      const layouts = layoutsOf({
        A: {type: 'object', properties: {name: {type: 'string'}}},
        B: {type: 'object', properties: {size: {type: 'number'}}},
        Either: {oneOf: [ref('A'), ref('B')]},
      });

      expect(layouts.size).toBe(0);
    });
  });

  describe('operation-level answers', () => {
    const analysis = analyze(createDoc({Event: {type: 'object', properties: {at: dateTime, day: date}}, Stamp: withDate}));

    test('an inline operation schema gets an inline layout, a schema without dates gets none', () => {
      expect(analysis.layoutOf({type: 'array', items: ref('Event')} as OpenAPIV3.SchemaObject, 'getEvents')).toEqual({
        kind: 'array',
        items: {kind: 'ref', name: 'Event'},
      });
      expect(analysis.layoutOf({type: 'string'}, 'getName')).toBeUndefined();
    });

    test('reports separately whether a date position is reachable', () => {
      expect(analysis.analyseSchema(ref('Event'), 'createEvent')?.dateOnly).toBe(true);
      expect(analysis.analyseSchema(ref('Stamp'), 'createStamp')?.dateOnly).toBe(false);
    });
  });
});

describe('agreement with the type emitter', () => {
  const config: CodegenConfig = {dateType: 'Date', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'};
  const classification = classifyGenerics(fixture);
  const {layouts} = analyzeDateLayouts(fixture, classification, memoizeMergeAllOf(fixture));
  const types = generateTypes(fixture, config);

  /** The property names a layout describes directly, looking through allOf members. */
  const describedProperties = (layout: DateLayout | undefined): Set<string> => {
    if (!layout || typeof layout === 'string') return new Set();
    if (layout.kind === 'object') return new Set(Object.keys(layout.properties ?? {}));
    if (layout.kind === 'all') return new Set(layout.members.flatMap((member) => [...describedProperties(member)]));
    return new Set();
  };

  const declarations = types
    .split(/^(?=export )/m)
    .filter((block) => block.startsWith('export '))
    .map((block) => ({name: block.match(/^export (?:interface|type) (\w+)/)![1], body: block}));

  test('every declaration that types a value as Date is in the map', () => {
    const withDates = declarations.filter((d) => /\bDate\b/.test(d.body));

    expect(withDates.length).toBeGreaterThan(5);
    for (const {name} of withDates) {
      expect({name, inMap: layouts.has(name)}).toEqual({name, inMap: true});
    }
  });

  test('every property typed as Date has a layout position', () => {
    for (const {name, body} of declarations) {
      const described = describedProperties(layouts.get(name));
      for (const [, property, type] of body.matchAll(/^ {2}(\w+)\??: (.+);$/gm)) {
        if (!/\bDate\b/.test(type)) continue;
        expect({name, property, described: described.has(property)}).toEqual({name, property, described: true});
      }
    }
  });

  test('plain strings, look-alikes and time formats have no layout position', () => {
    expect(describedProperties(layouts.get('Event'))).toEqual(new Set(['at', 'day']));
    expect(layouts.has('Plain')).toBe(false);
  });
});

describe('the generated dates.ts', () => {
  const withDateType = (dateType: CodegenConfig['dateType']) =>
    generateCode(fixture, {source: 'x', target: 'x', codegen: {dateType, enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}});

  test.each(['Date', 'dayjs'] as const)('is written for dateType %s when a schema reaches a date', (dateType) => {
    const file = withDateType(dateType).get('dates.ts');

    expect(file).toContain("import type { DateLayout } from './base.js';");
    expect(file).toContain('export const dateLayouts: Record<string, DateLayout> = {');
    expect(file).toContain('"Event": {');
  });

  test('is not written for dateType string', () => {
    expect(withDateType('string').has('dates.ts')).toBe(false);
  });

  test('is not written when no schema reaches a date', () => {
    const doc = createDoc({Plain: {type: 'object', properties: {name: {type: 'string'}}}});
    const files = generateCode(doc, {source: 'x', target: 'x', codegen: {dateType: 'Date', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}});

    expect(files.has('dates.ts')).toBe(false);
  });

  test('dateType string never analyses, so an unmodelled date does not stop generation', () => {
    const doc = createDoc({Pair: {type: 'array', prefixItems: [dateTime]}});

    expect(() =>
      generateCode(doc, {source: 'x', target: 'x', codegen: {dateType: 'string', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}}),
    ).not.toThrow();
  });

  test('a union with inline members is resolved through its mapping at the dispatch point', () => {
    const circle = {type: 'object', properties: {kind: {type: 'string'}, drawnAt: dateTime}};
    const doc = createDoc({
      Shape: {oneOf: [structuredClone(circle)], discriminator: {propertyName: 'kind', mapping: {circle: '#/components/schemas/Circle'}}},
      Circle: circle,
    });
    const file = generateCode(doc, {source: 'x', target: 'x', codegen: {dateType: 'Date', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'}}).get('dates.ts')!;
    const literal = file.slice(file.indexOf('= ') + 2, file.lastIndexOf(';'));

    expect(JSON.parse(literal).Shape).toEqual({kind: 'union', property: 'kind', branches: {circle: {kind: 'ref', name: 'Circle'}}});
  });
});
