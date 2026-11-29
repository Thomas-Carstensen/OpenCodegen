import type {OpenAPIV3} from 'openapi-types';
import {extractRefName, isRef, schemaRef} from '../parser/resolver.js';

/** OAS 3.1 fields not present on OpenAPIV3.SchemaObject; reached via local casts to avoid migrating to OpenAPIV3_1 types. */
interface DynamicSchema {
  $defs?: Record<string, DynamicDefEntry>;
  $dynamicAnchor?: string;
  $dynamicRef?: string;
  allOf?: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[];
}

/** A $defs entry: template anchors carry only $dynamicAnchor; instantiation bindings carry $dynamicAnchor plus a $ref or inline schema body. */
interface DynamicDefEntry {
  $dynamicAnchor?: string;
  $ref?: string;
  allOf?: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[];
  [key: string]: unknown;
}

/** A binding for one type parameter: a named schema ($ref) or an inline schema fragment. */
export type TypeParamBinding =
  | {kind: 'ref'; name: string}
  | {kind: 'inline'; schema: OpenAPIV3.SchemaObject};

/** The schema a binding stands for, so a resolver can run its own type resolution on it. */
export const bindingToSchema = (binding: TypeParamBinding): OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject =>
  binding.kind === 'ref' ? {$ref: schemaRef(binding.name)} : binding.schema;

/** A concrete instantiation of a generic template; typeParams are ordered to match the template's anchor declaration order. */
export interface ConcreteInstantiation {
  template: string;
  typeParams: TypeParamBinding[];
}

export interface GenericsClassification {
  /** Names of schemas that are generic templates (emit as interface Foo<T>) */
  genericTemplates: Set<string>;
  /** Maps concrete schema name to its instantiation info */
  concreteInstantiations: Map<string, ConcreteInstantiation>;
  /** Maps template name to its anchor names in declaration order (e.g. "Page" → ["TKey", "TValue"]) */
  templateAnchors: Map<string, string[]>;
}

/**
 * Builds a TypeParamBinding from a $defs entry; null if it's neither a $ref nor a usable inline schema.
 * Also accepts `allOf: [{$ref}]` — Microsoft.OpenApi's typed model can't attach $dynamicAnchor directly to a $ref, so it wraps one in allOf instead.
 */
const buildBinding = (entry: DynamicDefEntry): TypeParamBinding | null => {
  if (entry.$ref) {
    const name = extractRefName(entry.$ref);
    return name ? {kind: 'ref', name} : null;
  }

  const {allOf} = entry;
  if (Array.isArray(allOf) && allOf.length === 1) {
    const onlyEntry = allOf[0];
    if (isRef(onlyEntry)) {
      const {$dynamicAnchor: _anchor, allOf: _allOf, ...rest} = entry;
      if (Object.keys(rest).length === 0) {
        const name = extractRefName(onlyEntry.$ref);
        return name ? {kind: 'ref', name} : null;
      }
    }
  }

  const {$dynamicAnchor: _ignored, ...rest} = entry;
  if (Object.keys(rest).length === 0) return null;
  return {kind: 'inline', schema: rest as unknown as OpenAPIV3.SchemaObject};
};

/** Interprets a schema as a concrete instantiation of a known template, or returns null. Used for both named schemas and inline bindings at use sites. */
export const tryParseInstantiation = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  genericTemplates: Set<string>,
  templateAnchors: Map<string, string[]>,
): {template: string; typeParams: TypeParamBinding[]} | null => {
  if (isRef(schema)) return null;
  const dyn = schema as unknown as DynamicSchema;
  if (!dyn.allOf || dyn.allOf.length !== 1) return null;
  if (!dyn.$defs) return null;

  const allOfEntry = dyn.allOf[0];
  if (!isRef(allOfEntry)) return null;

  const templateName = extractRefName(allOfEntry.$ref);
  if (!templateName) return null;
  if (!genericTemplates.has(templateName)) return null;

  const anchors = templateAnchors.get(templateName);
  if (!anchors) return null;

  const instAnchorKeys = Object.keys(dyn.$defs);
  const anchorSet = new Set(anchors);
  const instSet = new Set(instAnchorKeys);
  const mismatch =
    anchorSet.size !== instSet.size || [...anchorSet].some((k) => !instSet.has(k));
  if (mismatch) return null;

  const typeParams: TypeParamBinding[] = [];
  for (const anchor of anchors) {
    const entry = dyn.$defs[anchor];
    if (!entry?.$dynamicAnchor) return null;
    const binding = buildBinding(entry);
    if (!binding) return null;
    typeParams.push(binding);
  }
  return {template: templateName, typeParams};
};

/** Walks a schema tree collecting every $dynamicRef target name (leading "#" stripped). */
const collectDynamicRefs = (node: unknown, out: Set<string>): void => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectDynamicRefs(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.$dynamicRef === 'string') {
    const ref = obj.$dynamicRef;
    out.add(ref.startsWith('#') ? ref.slice(1) : ref);
  }
  for (const value of Object.values(obj)) {
    collectDynamicRefs(value, out);
  }
};

/** Returns template anchors declared but never referenced via $dynamicRef in the schema body. */
const findUnusedAnchors = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  anchors: string[],
): string[] => {
  const found = new Set<string>();
  collectDynamicRefs(schema, found);
  return anchors.filter((a) => !found.has(a));
};

/** Classifies schemas into generic templates and concrete instantiations, driving codegen in types.ts and clients.ts. Has console.warn side effects — call once per run. */
export const classifyGenerics = (doc: OpenAPIV3.Document): GenericsClassification => {
  const genericTemplates = new Set<string>();
  const concreteInstantiations = new Map<string, ConcreteInstantiation>();
  const templateAnchors = new Map<string, string[]>();

  const schemas = doc.components?.schemas;
  if (!schemas) {
    return {genericTemplates, concreteInstantiations, templateAnchors};
  }

  // First pass: identify generic templates and capture their anchors in declaration order.
  const isTemplateAnchorEntry = (key: string, entry: DynamicDefEntry): boolean => {
    if (entry.$dynamicAnchor !== key) return false;
    const keys = Object.keys(entry);
    return keys.length === 1 && keys[0] === '$dynamicAnchor';
  };

  for (const [name, schema] of Object.entries(schemas)) {
    const dyn = schema as unknown as DynamicSchema;
    if (!dyn.$defs) continue;

    const anchors = Object.entries(dyn.$defs)
      .filter(([key, entry]) => isTemplateAnchorEntry(key, entry))
      .map(([key]) => key);

    if (anchors.length > 0) {
      genericTemplates.add(name);
      templateAnchors.set(name, anchors);

      const unused = findUnusedAnchors(schema, anchors);
      if (unused.length > 0) {
        console.warn(
          `Warning: Generic template \`${name}\` declares anchor(s) [${unused.join(', ')}] but ` +
            `never references them via $dynamicRef in its body. Generated TypeScript will have ` +
            `\`interface ${name}<${unused.join(', ')}>\` with type parameter(s) unused — every ` +
            `consumer-side instantiation will resolve to a fixed type, not the bound type parameter. ` +
            `The schema processor that produced this spec likely emitted hardcoded $refs instead ` +
            `of $dynamicRef. See https://json-schema.org/draft/2020-12/json-schema-core#dynamic-ref.`,
        );
      }
    }
  }

  // Second pass: identify named concrete instantiations.
  for (const [name, schema] of Object.entries(schemas)) {
    if (genericTemplates.has(name)) continue;

    const parsed = tryParseInstantiation(schema, genericTemplates, templateAnchors);
    if (parsed) {
      concreteInstantiations.set(name, parsed);
      continue;
    }

    // Looks like an instantiation but doesn't parse cleanly — warn instead of silently dropping it.
    const dyn = schema as unknown as DynamicSchema;
    const onlyMember = dyn.allOf?.length === 1 ? dyn.allOf[0] : undefined;
    if (dyn.$defs && isRef(onlyMember)) {
      const refName = extractRefName(onlyMember.$ref);
      if (refName && genericTemplates.has(refName)) {
        const expected = templateAnchors.get(refName) ?? [];
        const got = Object.keys(dyn.$defs);
        console.warn(
          `Warning: ${name} looks like a concrete instantiation of ${refName} but has ` +
            `mismatched anchor keys (expected: [${expected.join(', ')}], ` +
            `got: [${got.join(', ')}]). ` +
            `Falling back to allOf-extends behavior.`,
        );
      }
    }
  }

  return {genericTemplates, concreteInstantiations, templateAnchors};
};
