import type {OpenAPIV3} from 'openapi-types';
import {
  isRef,
  extractRefName,
  getNonNullTypes,
  hasFixedProperties,
  isNullBranch,
  mergeAllOf,
  schemaRef,
  withType,
  type MergedPropertiesOf,
} from '../../parser/resolver.js';
import {bindingToSchema, tryParseInstantiation, type GenericsClassification, type TypeParamBinding} from '../generics.js';
import {readDiscriminatedUnion} from '../discriminated-unions.js';
import {TS_HEADER_LINE} from '../file-headers.js';

/** The two string formats the type emitter turns into a date object. */
export type DateKind = 'date' | 'date-time';

/** An object: layouts for named properties, and one for every other key. */
export interface ObjectLayout {
  kind: 'object';
  properties?: Record<string, DateLayout>;
  additional?: DateLayout;
  /** Every declared property name, present only with `additional`, so the walker can tell a declared key that holds no date from an extra one. */
  declared?: string[];
}

export interface ArrayLayout {
  kind: 'array';
  items: DateLayout;
}

/** A named schema's layout, looked up in the map; `args` are bound generic parameters by position, null where nothing converts. */
export interface RefLayout {
  kind: 'ref';
  name: string;
  args?: (DateLayout | null)[];
}

/** A generic template's type parameter, replaced by the matching `args` entry of the reference that reached the template. */
export interface ParamLayout {
  kind: 'param';
  index: number;
}

/** A discriminated union: the branch is picked by the exact wire value of `property`. */
export interface UnionLayout {
  kind: 'union';
  property: string;
  branches: Record<string, DateLayout>;
}

/** Every layout applies to the same value, one per `allOf` member that reaches a date. */
export interface AllLayout {
  kind: 'all';
  members: DateLayout[];
}

/** Where a value's dates sit. Data only, so the generated base can walk it with one function. */
export type DateLayout = DateKind | ObjectLayout | ArrayLayout | RefLayout | ParamLayout | UnionLayout | AllLayout;

/** The date analysis of one document, as the base and client generators consume it. */
export interface DateAnalysis {
  /** Layout per schema name, for every schema that reaches a date, in `components.schemas` order. */
  layouts: Map<string, DateLayout>;
  /** The layout of an operation-level schema, or undefined when it reaches no date. */
  layoutOf: (schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject, location: string) => DateLayout | undefined;
  /** Layout and `date` reach of an operation-level schema from one pass over it, or undefined when it reaches no date. */
  analyseSchema: (schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject, location: string) => SchemaDates | undefined;
}

/** A schema's layout together with whether it reaches a `date` position. */
export interface SchemaDates {
  layout: DateLayout;
  /** Whether a `format: date` position is reachable, the only kind a request body has to rewrite. */
  dateOnly: boolean;
}

type Schema = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** What a schema reaches. `fixed` and `dateOnly` hold whatever the generic arguments are; `params` are the type parameters it converts. */
interface Reach {
  fixed: boolean;
  dateOnly: boolean;
  params: ReadonlySet<number>;
}

/** A schema that reaches a date, or a type parameter that may. */
interface Analysed extends Reach {
  layout: DateLayout;
}

/** Where the walk is: a location for error messages, and the anchors of the template whose body it is in. */
interface Scope {
  location: string;
  anchors?: string[];
}

/** JSON Schema keywords the type emitter never types as dates, so a date inside them would stay a string. */
const UNMODELLED_KEYWORDS = [
  'prefixItems', 'not', 'if', 'then', 'else', 'patternProperties', 'dependentSchemas',
  'contains', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems',
] as const;

/** Subtrees under these keywords are only scanned for a date format, so their shape stays unknown. */
type UnmodelledSubtrees = {[keyword in (typeof UNMODELLED_KEYWORDS)[number]]?: unknown};

/** OAS 3.1 fields the walk reads that `OpenAPIV3.SchemaObject` does not declare. */
interface Schema31 extends UnmodelledSubtrees {
  $dynamicRef?: string;
  const?: unknown;
  type?: string | string[];
}

const NOTHING: Reach = {fixed: false, dateOnly: false, params: new Set()};

const isDateKind = (format: string | undefined): format is DateKind => format === 'date' || format === 'date-time';

/** Whether a date format appears anywhere in a schema fragment, without following references. */
const containsDateFormat = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(containsDateFormat);
  if (!node || typeof node !== 'object') return false;
  if (isDateKind((node as {format?: string}).format)) return true;
  return Object.values(node).some(containsDateFormat);
};

const mergeReach = (parts: Reach[]): Reach => ({
  fixed: parts.some((p) => p.fixed),
  dateOnly: parts.some((p) => p.dateOnly),
  params: new Set(parts.flatMap((p) => [...p.params])),
});

const sameReach = (a: Reach, b: Reach): boolean =>
  a.fixed === b.fixed && a.dateOnly === b.dateOnly && a.params.size === b.params.size && [...a.params].every((p) => b.params.has(p));

/** An analysed result, or null when it neither reaches a date nor converts a type parameter. */
const analysed = (layout: DateLayout, reach: Reach): Analysed | null =>
  reach.fixed || reach.params.size > 0 ? {layout, ...reach} : null;

const unmodelledShape = (location: string, shape: string): Error =>
  new Error(
    `Schema '${location}' holds a date inside ${shape}, which OpenCodegen cannot convert to a date object at runtime. ` +
      `Restructure the schema, or set codegen.dateType to 'string' to keep dates as strings.`,
  );

const unresolvableUnion = (location: string, branch: string): Error =>
  new Error(
    `Schema '${location}' is a union without a discriminator, and its branch ${branch} holds a date, ` +
      `so a value cannot be converted without guessing its branch. ` +
      `Add a discriminator to the union, or set codegen.dateType to 'string' to keep dates as strings.`,
  );

/**
 * Records where every schema's `date` and `date-time` values sit, following the shapes the type
 * emitter turns into dates. Whether a schema reaches a date is a fixpoint over all schemas, so
 * mutually recursive schemas are judged together. Throws for a date the walk cannot place.
 * `mergedProperties` is the run's merge of each component schema through its `allOf`.
 */
export const analyzeDateLayouts = (
  doc: OpenAPIV3.Document,
  generics: GenericsClassification,
  mergedProperties: MergedPropertiesOf,
): DateAnalysis => {
  const schemas = doc.components?.schemas ?? {};
  // Concrete instantiations are never stored: each reference to one names its template instead.
  const names = Object.keys(schemas).filter((name) => !generics.concreteInstantiations.has(name));
  const state = new Map<string, Reach>(names.map((name) => [name, NOTHING]));

  const analyse = (schema: Schema, scope: Scope): Analysed | null => {
    const dynamicRef = (schema as Schema31).$dynamicRef;
    if (typeof dynamicRef === 'string') return analyseParam(dynamicRef.slice(1), scope);

    if (isRef(schema)) {
      const name = extractRefName(schema.$ref);
      if (!name) return null;
      const instantiation = generics.concreteInstantiations.get(name);
      if (instantiation) return analyseInstantiation(instantiation.template, instantiation.typeParams, scope);
      return analyseNamed(name);
    }

    const inline = tryParseInstantiation(schema, generics.genericTemplates, generics.templateAnchors);
    if (inline) return analyseInstantiation(inline.template, inline.typeParams, scope);

    assertNoUnmodelledDates(schema, scope);

    // OAS 3.1 type array: one non-null member is that member, several cannot hold a date.
    if (Array.isArray((schema as Schema31).type)) {
      const nonNull = getNonNullTypes(schema);
      if (nonNull.length !== 1) return null;
      return analyse(withType(schema, nonNull[0]!), scope);
    }

    if ((schema as Schema31).const !== undefined || schema.enum) return null;
    if (schema.allOf) return analyseAllOf(schema, schema.allOf, scope);

    const variants = schema.oneOf ?? schema.anyOf;
    if (variants) return analyseUnion(schema, variants, scope);

    if (schema.type === 'string') {
      return isDateKind(schema.format)
        ? {layout: schema.format, fixed: true, dateOnly: schema.format === 'date', params: new Set()}
        : null;
    }

    if (schema.type === 'array') {
      // A spec may omit items despite the type saying otherwise; the emitter types that as unknown[].
      const items = schema.items ? analyse(schema.items, {...scope, location: `${scope.location}[]`}) : null;
      return items && {...items, layout: {kind: 'array', items: items.layout}};
    }

    return analyseObject(schema, scope);
  };

  const analyseParam = (anchor: string, scope: Scope): Analysed | null => {
    const index = scope.anchors?.indexOf(anchor) ?? -1;
    if (index < 0) return null;
    return {layout: {kind: 'param', index}, fixed: false, dateOnly: false, params: new Set([index])};
  };

  const analyseNamed = (name: string): Analysed | null => {
    const reach = state.get(name);
    if (!reach?.fixed) return null;
    return {layout: {kind: 'ref', name}, fixed: true, dateOnly: reach.dateOnly, params: new Set()};
  };

  const analyseInstantiation = (template: string, bindings: TypeParamBinding[], scope: Scope): Analysed | null => {
    const templateReach = state.get(template) ?? NOTHING;
    const args = bindings.map((binding, index) => {
      if (!templateReach.params.has(index)) return null;
      return analyse(bindingToSchema(binding), {...scope, location: `${scope.location}<${index}>`});
    });

    const reach = mergeReach([templateReach, ...args.filter((arg) => arg !== null)]);
    const layout: RefLayout = {kind: 'ref', name: template};
    if (args.some((arg) => arg !== null)) layout.args = args.map((arg) => arg?.layout ?? null);
    // The template's own parameters do not leak to the reference; only the arguments' do.
    return analysed(layout, {...reach, params: new Set(args.flatMap((arg) => (arg ? [...arg.params] : [])))});
  };

  /**
   * The members, and the schema's own properties beside the `allOf`, which the type emitter declares too. When an own
   * property (or an inline member's) replaces a referenced member's, the type emitter omits the member's declaration,
   * so the member's layout cannot be applied whole: the merged property list, own declarations last, is used instead.
   */
  const analyseAllOf = (schema: OpenAPIV3.SchemaObject, members: Schema[], scope: Scope): Analysed | null => {
    if (replacesMemberProperty(schema, members)) {
      const merged = mergeAllOf(doc, '', schema);
      const properties = Object.fromEntries(merged.map((property) => [property.name, property.schema]));
      return analyseObject({properties, additionalProperties: schema.additionalProperties}, scope);
    }
    const ownProperties = hasFixedProperties(schema) ? analyseObject({properties: schema.properties}, scope) : null;
    const reached = members
      .map((member, index) => analyse(member, {...scope, location: `${scope.location}.allOf[${index}]`}))
      .concat(ownProperties)
      .filter((member) => member !== null);
    if (reached.length <= 1) return reached[0] ?? null;
    return {layout: {kind: 'all', members: reached.map((member) => member.layout)}, ...mergeReach(reached)};
  };

  /**
   * Whether a property the schema or an inline member declares is also one a referenced member declares. It depends
   * on the document alone, so it is worked out once per schema, not on every pass of the fixpoint.
   */
  const replacing = new WeakMap<OpenAPIV3.SchemaObject, boolean>();
  const replacesMemberProperty = (schema: OpenAPIV3.SchemaObject, members: Schema[]): boolean => {
    const known = replacing.get(schema);
    if (known !== undefined) return known;
    const own = new Set([
      ...Object.keys(schema.properties ?? {}),
      ...members.flatMap((member) => (isRef(member) ? [] : Object.keys(member.properties ?? {}))),
    ]);
    const replaces = members.some((member) => {
      const name = isRef(member) ? extractRefName(member.$ref) : null;
      return name !== null && mergedProperties(name).some((property) => own.has(property.name));
    });
    replacing.set(schema, replaces);
    return replaces;
  };

  const analyseUnion = (schema: OpenAPIV3.SchemaObject, variants: Schema[], scope: Scope): Analysed | null => {
    const union = readDiscriminatedUnion(schema);
    if (union) {
      variants.forEach((variant, index) => {
        if (!isRef(variant) && analyse(variant, scope)) {
          throw unmodelledShape(scope.location, `the inline branch ${index} of a discriminated union, which no discriminator value selects`);
        }
      });

      const branches: Record<string, DateLayout> = {};
      const reached: Analysed[] = [];
      for (const [value, name] of union.branches) {
        const branch = analyse({$ref: schemaRef(name)}, scope);
        if (!branch) continue;
        branches[value] = branch.layout;
        reached.push(branch);
      }
      return analysed({kind: 'union', property: union.property, branches}, mergeReach(reached));
    }

    // The nullable wrapper `oneOf: [{type: 'null'}, X]` is X.
    const nonNull = variants.filter((variant) => !isNullBranch(variant));
    if (nonNull.length === 1) return analyse(nonNull[0], scope);

    nonNull.forEach((variant, index) => {
      if (analyse(variant, scope)) {
        throw unresolvableUnion(scope.location, isRef(variant) ? `'${extractRefName(variant.$ref)}'` : `${index}`);
      }
    });
    return null;
  };

  const analyseObject = (schema: OpenAPIV3.SchemaObject, scope: Scope): Analysed | null => {
    const properties: Record<string, DateLayout> = {};
    const reached: Analysed[] = [];
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      const result = analyse(property, {...scope, location: `${scope.location}.${name}`});
      if (!result) continue;
      properties[name] = result.layout;
      reached.push(result);
    }

    const extra = schema.additionalProperties;
    const additional = typeof extra === 'object' ? analyse(extra, {...scope, location: `${scope.location}{}`}) : null;
    if (additional) reached.push(additional);

    const layout: ObjectLayout = {kind: 'object'};
    if (Object.keys(properties).length > 0) layout.properties = properties;
    if (additional) {
      layout.additional = additional.layout;
      const declared = Object.keys(schema.properties ?? {});
      if (declared.length > 0) layout.declared = declared;
    }
    return analysed(layout, mergeReach(reached));
  };

  const assertNoUnmodelledDates = (schema: OpenAPIV3.SchemaObject, scope: Scope): void => {
    for (const keyword of UNMODELLED_KEYWORDS) {
      if (containsDateFormat((schema as Schema31)[keyword])) {
        throw unmodelledShape(scope.location, keyword === 'prefixItems' ? 'a prefixItems tuple' : `'${keyword}'`);
      }
    }
    if (getNonNullTypes(schema).length > 1 && containsDateFormat(schema)) {
      throw unmodelledShape(scope.location, `a type array with several non-null types`);
    }
  };

  // Reach only grows from NOTHING, so the loop ends; the last pass ran against the final state.
  const layouts = new Map<string, DateLayout>();
  let changed = true;
  while (changed) {
    changed = false;
    layouts.clear();
    for (const name of names) {
      const result = analyse(schemas[name], {location: name, anchors: generics.templateAnchors.get(name)});
      const reach = result ?? NOTHING;
      if (!sameReach(reach, state.get(name)!)) {
        state.set(name, reach);
        changed = true;
      }
      if (result) layouts.set(name, result.layout);
    }
  }

  return {
    layouts,
    layoutOf: (schema, location) => analyse(schema, {location})?.layout,
    analyseSchema: (schema, location) => {
      const result = analyse(schema, {location});
      return result ? {layout: result.layout, dateOnly: result.dateOnly} : undefined;
    },
  };
};

/** The generated `dates.ts`: the layout map the base client walks. Its `DateLayout` type lives in the generated base. */
export const renderDateLayoutsFile = (layouts: Map<string, DateLayout>): string =>
  [
    TS_HEADER_LINE,
    '',
    "import type { DateLayout } from './base.js';",
    '',
    '/** Where each schema keeps its date values, keyed by schema name. */',
    `export const dateLayouts: Record<string, DateLayout> = ${JSON.stringify(Object.fromEntries(layouts), null, 2)};`,
    '',
  ].join('\n');
