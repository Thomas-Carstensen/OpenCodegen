import {describe, expect, test, spyOn} from 'bun:test';
import type {OpenAPIV3} from 'openapi-types';
import {classifyGenerics} from '../../src/codegen/generics.js';

// Helper to create a minimal OpenAPI document
const createDoc = (schemas: Record<string, unknown>): OpenAPIV3.Document =>
  ({
    openapi: '3.1.0',
    info: {title: 'Test', version: '1.0.0'},
    paths: {},
    components: {schemas},
  }) as unknown as OpenAPIV3.Document;

describe('classifyGenerics', () => {
  describe('template detection', () => {
    test('single-param template is detected', () => {
      const doc = createDoc({
        PagedResult: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {
            items: {type: 'array', items: {$dynamicRef: '#T'}},
            total: {type: 'integer'},
          },
        },
      });

      const {genericTemplates} = classifyGenerics(doc);

      expect(genericTemplates.has('PagedResult')).toBe(true);
      expect(genericTemplates.size).toBe(1);
    });

    test('multi-param template is detected', () => {
      const doc = createDoc({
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

      const {genericTemplates} = classifyGenerics(doc);

      expect(genericTemplates.has('Dictionary')).toBe(true);
    });

    test('schema without $defs is not a template', () => {
      const doc = createDoc({
        User: {
          type: 'object',
          properties: {id: {type: 'integer'}},
        },
      });

      const {genericTemplates} = classifyGenerics(doc);

      expect(genericTemplates.has('User')).toBe(false);
    });

    test('schema with $defs but no $dynamicAnchor is not a template', () => {
      const doc = createDoc({
        Wrapper: {
          type: 'object',
          $defs: {
            Inner: {type: 'object'},
          },
          properties: {value: {$ref: '#/components/schemas/Wrapper/$defs/Inner'}},
        },
      });

      const {genericTemplates} = classifyGenerics(doc);

      expect(genericTemplates.has('Wrapper')).toBe(false);
    });
  });

  describe('concrete instantiation detection', () => {
    test('single-param instantiation is detected', () => {
      const doc = createDoc({
        PagedResult: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {
            items: {type: 'array', items: {$dynamicRef: '#T'}},
            total: {type: 'integer'},
          },
        },
        User: {
          type: 'object',
          properties: {id: {type: 'integer'}},
        },
        PagedResultOfUser: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {
            T: {$dynamicAnchor: 'T', $ref: '#/components/schemas/User'},
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);

      expect(concreteInstantiations.has('PagedResultOfUser')).toBe(true);
      const inst = concreteInstantiations.get('PagedResultOfUser')!;
      expect(inst.template).toBe('PagedResult');
      expect(inst.typeParams).toEqual([{kind: 'ref', name: 'User'}]);
    });

    test('multi-param instantiation is detected', () => {
      const doc = createDoc({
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
        User: {type: 'object', properties: {id: {type: 'integer'}}},
        DictionaryOfStringAndUser: {
          allOf: [{$ref: '#/components/schemas/Dictionary'}],
          $defs: {
            K: {$dynamicAnchor: 'K', $ref: '#/components/schemas/User'},
            V: {$dynamicAnchor: 'V', $ref: '#/components/schemas/User'},
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);

      expect(concreteInstantiations.has('DictionaryOfStringAndUser')).toBe(true);
      const inst = concreteInstantiations.get('DictionaryOfStringAndUser')!;
      expect(inst.template).toBe('Dictionary');
      expect(inst.typeParams).toEqual([
        {kind: 'ref', name: 'User'},
        {kind: 'ref', name: 'User'},
      ]);
    });

    test('instantiation with mismatched anchors is not classified', () => {
      const doc = createDoc({
        PagedResult: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        BadInstantiation: {
          allOf: [{$ref: '#/components/schemas/PagedResult'}],
          $defs: {
            // Wrong anchor key — template expects "T", not "Item"
            Item: {$dynamicAnchor: 'Item', $ref: '#/components/schemas/PagedResult'},
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);

      expect(concreteInstantiations.has('BadInstantiation')).toBe(false);
    });

    test('allOf schema without $defs is not classified as instantiation', () => {
      const doc = createDoc({
        PagedResult: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
        User: {
          type: 'object',
          properties: {id: {type: 'integer'}},
        },
        // Ordinary extends — no $defs — stays as allOf-extends
        AdminUser: {
          allOf: [{$ref: '#/components/schemas/User'}],
          properties: {role: {type: 'string'}},
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);

      expect(concreteInstantiations.has('AdminUser')).toBe(false);
    });

    test('template is not classified as instantiation', () => {
      const doc = createDoc({
        PagedResult: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {items: {type: 'array', items: {$dynamicRef: '#T'}}},
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);

      expect(concreteInstantiations.has('PagedResult')).toBe(false);
    });
  });

  describe('edge cases', () => {
    test('empty document returns empty sets', () => {
      const doc = createDoc({});
      const {genericTemplates, concreteInstantiations} = classifyGenerics(doc);
      expect(genericTemplates.size).toBe(0);
      expect(concreteInstantiations.size).toBe(0);
    });

    test('document without components returns empty sets', () => {
      const doc: OpenAPIV3.Document = {
        openapi: '3.1.0',
        info: {title: 'Test', version: '1.0.0'},
        paths: {},
      };
      const {genericTemplates, concreteInstantiations} = classifyGenerics(doc);
      expect(genericTemplates.size).toBe(0);
      expect(concreteInstantiations.size).toBe(0);
    });
  });

  describe('inline-shape bindings in $defs (no $ref required)', () => {
    test('binding to a primitive via inline {type: string}', () => {
      const doc = createDoc({
        Page: {
          type: 'object',
          $defs: {
            TKey: {$dynamicAnchor: 'TKey'},
            TValue: {$dynamicAnchor: 'TValue'},
          },
          properties: {
            cursor: {$dynamicRef: '#TKey'},
            items: {type: 'array', items: {$dynamicRef: '#TValue'}},
          },
        },
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
        PageOfStringAndFoo: {
          allOf: [{$ref: '#/components/schemas/Page'}],
          $defs: {
            TKey: {$dynamicAnchor: 'TKey', type: 'string'},
            TValue: {$dynamicAnchor: 'TValue', $ref: '#/components/schemas/Foo'},
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);
      const inst = concreteInstantiations.get('PageOfStringAndFoo')!;
      expect(inst).toBeDefined();
      expect(inst.template).toBe('Page');
      expect(inst.typeParams).toEqual([
        {kind: 'inline', schema: {type: 'string'}},
        {kind: 'ref', name: 'Foo'},
      ]);
    });

    test('binding to an array via inline {type: array, items: ...}', () => {
      const doc = createDoc({
        Result: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {data: {$dynamicRef: '#T'}, success: {type: 'boolean'}},
        },
        Foo: {type: 'object'},
        ResultOfListOfFoo: {
          allOf: [{$ref: '#/components/schemas/Result'}],
          $defs: {
            T: {
              $dynamicAnchor: 'T',
              type: 'array',
              items: {$ref: '#/components/schemas/Foo'},
            },
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);
      const inst = concreteInstantiations.get('ResultOfListOfFoo')!;
      expect(inst).toBeDefined();
      expect(inst.template).toBe('Result');
      expect(inst.typeParams).toEqual([
        {kind: 'inline', schema: {type: 'array', items: {$ref: '#/components/schemas/Foo'}}},
      ]);
    });

    test('binding wrapped in allOf:[{$ref}] is treated as a direct ref', () => {
      // .NET schema processors emit this shape because their typed API splits
      // $ref onto a dedicated reference class that won't accept a $dynamicAnchor sibling.
      const doc = createDoc({
        Result: {
          type: 'object',
          $defs: {T: {$dynamicAnchor: 'T'}},
          properties: {data: {$dynamicRef: '#T'}, success: {type: 'boolean'}},
        },
        Foo: {type: 'object', properties: {id: {type: 'string'}}},
        ResultOfFoo: {
          allOf: [{$ref: '#/components/schemas/Result'}],
          $defs: {
            T: {
              $dynamicAnchor: 'T',
              allOf: [{$ref: '#/components/schemas/Foo'}],
            },
          },
        },
      });

      const {concreteInstantiations} = classifyGenerics(doc);
      const inst = concreteInstantiations.get('ResultOfFoo')!;
      expect(inst).toBeDefined();
      expect(inst.template).toBe('Result');
      expect(inst.typeParams).toEqual([{kind: 'ref', name: 'Foo'}]);
    });
  });

  describe('templateAnchors', () => {
    test('captures anchor names in declaration order', () => {
      const doc = createDoc({
        Page: {
          type: 'object',
          $defs: {
            TKey: {$dynamicAnchor: 'TKey'},
            TValue: {$dynamicAnchor: 'TValue'},
          },
          properties: {key: {$dynamicRef: '#TKey'}, value: {$dynamicRef: '#TValue'}},
        },
      });

      const {templateAnchors} = classifyGenerics(doc);
      expect(templateAnchors.get('Page')).toEqual(['TKey', 'TValue']);
    });
  });

  describe('unused-anchor detection', () => {
    test('template with all anchors referenced via $dynamicRef → no warning', () => {
      const doc = createDoc({
        Result: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {
            data: {$dynamicRef: '#T'},
            success: {type: 'boolean'},
          },
        },
      });

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      classifyGenerics(doc);
      const warnedAboutUnused = warnSpy.mock.calls.some((args: unknown[]) =>
        String(args[0]).includes('never references them via $dynamicRef'),
      );
      warnSpy.mockRestore();

      expect(warnedAboutUnused).toBe(false);
    });

    test('template with declared but unreferenced anchor → warning emitted', () => {
      // Bug-1 pattern: schema processor declared $defs.T.$dynamicAnchor but emitted
      // a hardcoded $ref instead of $dynamicRef in the body. Template compiles but
      // every instantiation resolves to the hardcoded type, not T.
      const doc = createDoc({
        Result: {
          type: 'object',
          $defs: {
            T: {$dynamicAnchor: 'T'},
          },
          properties: {
            // Hardcoded ref where $dynamicRef should be
            items: {type: 'array', items: {$ref: '#/components/schemas/AuditLogDto'}},
          },
        },
        AuditLogDto: {type: 'object'},
      });

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      classifyGenerics(doc);
      const warning = warnSpy.mock.calls
        .map((args: unknown[]) => String(args[0]))
        .find((msg: string) => msg.includes('never references them via $dynamicRef'));
      warnSpy.mockRestore();

      expect(warning).toBeDefined();
      expect(warning).toContain('`Result`');
      expect(warning).toContain('[T]');
    });

    test('multi-anchor template with one unreferenced anchor → warning lists only the unused one', () => {
      const doc = createDoc({
        Page: {
          type: 'object',
          $defs: {
            TKey: {$dynamicAnchor: 'TKey'},
            TValue: {$dynamicAnchor: 'TValue'},
          },
          properties: {
            cursor: {$dynamicRef: '#TKey'},
            // TValue declared but never used — hardcoded $ref instead
            items: {type: 'array', items: {$ref: '#/components/schemas/Foo'}},
          },
        },
        Foo: {type: 'object'},
      });

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      classifyGenerics(doc);
      const warning = warnSpy.mock.calls
        .map((args: unknown[]) => String(args[0]))
        .find((msg: string) => msg.includes('never references them via $dynamicRef'));
      warnSpy.mockRestore();

      expect(warning).toBeDefined();
      expect(warning).toContain('[TValue]');
      expect(warning).not.toContain('[TKey,');
      expect(warning).not.toContain('[TKey]');
    });
  });
});
