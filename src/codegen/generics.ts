import type {OpenAPIV3} from 'openapi-types';
import {extractRefName} from '../parser/resolver.js';

/**
 * Narrow interface for OAS 3.1 fields not present on OpenAPIV3.SchemaObject.
 * Used via local casts only — avoids migrating the whole codebase to OpenAPIV3_1 types.
 */
interface DynamicSchema {
  $defs?: Record<string, DynamicDefEntry>;
  $dynamicAnchor?: string;
  $dynamicRef?: string;
  allOf?: (OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)[];
}

/**
 * A single entry in a schema's $defs map.
 * In a generic template, entries have $dynamicAnchor (and nothing else of substance).
 * In a concrete instantiation, entries have $dynamicAnchor PLUS either a $ref
 * to a named schema or an inline schema body (e.g. type: string, type: array).
 */
interface DynamicDefEntry {
  $dynamicAnchor?: string;
  $ref?: string;
  [key: string]: unknown;
}

/**
 * A binding for one type parameter in an instantiation.
 * Either points to a named schema ($ref) or carries an inline schema fragment.
 */
export type TypeParamBinding =
  | {kind: 'ref'; name: string}
  | {kind: 'inline'; schema: OpenAPIV3.SchemaObject};

/**
 * A concrete instantiation of a generic template.
 * typeParams are bindings in declaration order (matching the template's anchors).
 * Resolution to TypeScript type strings happens lazily at emission sites.
 */
export interface ConcreteInstantiation {
  /** Name of the generic template schema (e.g. "PagedResult") */
  template: string;
  /** Ordered list of bindings (matching template anchor declaration order) */
  typeParams: TypeParamBinding[];
}

/**
 * Result of classifying all schemas in an OpenAPI document.
 */
export interface GenericsClassification {
  /** Names of schemas that are generic templates (emit as interface Foo<T>) */
  genericTemplates: Set<string>;
  /** Maps concrete schema name to its instantiation info */
  concreteInstantiations: Map<string, ConcreteInstantiation>;
  /** Maps template name to its anchor names in declaration order (e.g. "Page" → ["TKey", "TValue"]) */
  templateAnchors: Map<string, string[]>;
}

/**
 * Build a TypeParamBinding from a $defs entry. Returns null if the entry is
 * neither a $ref nor a usable inline schema (i.e. carries only $dynamicAnchor).
 *
 * Tolerates `allOf: [{$ref}]` wrapping around the binding. .NET (Microsoft.OpenApi)
 * schema processors emit refs that way because their typed model splits $ref onto
 * a dedicated reference class that won't accept a $dynamicAnchor sibling — so they
 * wrap in allOf to attach the anchor. Functionally equivalent to a bare $ref for
 * our purposes.
 */
const buildBinding = (entry: DynamicDefEntry): TypeParamBinding | null => {
  if (entry.$ref) {
    const name = extractRefName(entry.$ref);
    return name ? {kind: 'ref', name} : null;
  }

  // Recognise allOf: [{$ref}] as a direct ref binding when nothing else is present.
  const allOf = (entry as {allOf?: unknown}).allOf;
  if (Array.isArray(allOf) && allOf.length === 1) {
    const onlyEntry = allOf[0] as {$ref?: unknown};
    if (typeof onlyEntry.$ref === 'string') {
      const {$dynamicAnchor: _anchor, allOf: _allOf, ...rest} = entry as Record<string, unknown>;
      if (Object.keys(rest).length === 0) {
        const name = extractRefName(onlyEntry.$ref);
        return name ? {kind: 'ref', name} : null;
      }
    }
  }

  // Inline shape — strip $dynamicAnchor; if anything else is present, treat as a schema fragment.
  const {$dynamicAnchor: _ignored, ...rest} = entry as Record<string, unknown>;
  if (Object.keys(rest).length === 0) return null;
  return {kind: 'inline', schema: rest as unknown as OpenAPIV3.SchemaObject};
};

/**
 * Try to interpret a schema as a concrete instantiation of a known template.
 * Used both for named schemas (in classifyGenerics) and for inline bindings at use sites
 * (via tryResolveInlineBinding below). Returns null if the schema isn't a binding.
 */
export const tryParseInstantiation = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  genericTemplates: Set<string>,
  templateAnchors: Map<string, string[]>,
): {template: string; typeParams: TypeParamBinding[]} | null => {
  if ('$ref' in schema) return null;
  const dyn = schema as unknown as DynamicSchema;
  if (!dyn.allOf || dyn.allOf.length !== 1) return null;
  if (!dyn.$defs) return null;

  const allOfEntry = dyn.allOf[0];
  if (!('$ref' in allOfEntry)) return null;

  const templateName = extractRefName((allOfEntry as OpenAPIV3.ReferenceObject).$ref);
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

/**
 * Walk a schema tree collecting every $dynamicRef target name (with the leading "#" stripped).
 * Used to detect template anchors that are declared but never referenced — a sign that the
 * upstream schema processor emitted hardcoded $refs instead of $dynamicRef.
 */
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

/**
 * Return template anchors that are declared but never referenced via $dynamicRef
 * anywhere in the schema body. An empty array means all anchors are properly referenced.
 */
const findUnusedAnchors = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  anchors: string[],
): string[] => {
  const found = new Set<string>();
  collectDynamicRefs(schema, found);
  return anchors.filter((a) => !found.has(a));
};

/**
 * Classify schemas in an OpenAPI document into generic templates and concrete instantiations.
 * Returns sets/maps that drive code generation in types.ts and clients.ts.
 *
 * @param doc - The OpenAPI document
 */
export const classifyGenerics = (doc: OpenAPIV3.Document): GenericsClassification => {
  const genericTemplates = new Set<string>();
  const concreteInstantiations = new Map<string, ConcreteInstantiation>();
  const templateAnchors = new Map<string, string[]>();

  const schemas = doc.components?.schemas;
  if (!schemas) {
    return {genericTemplates, concreteInstantiations, templateAnchors};
  }

  // First pass: identify generic templates and capture their anchors in declaration order.
  // A template anchor is an empty marker — only $dynamicAnchor, no other fields.
  // Anchors that also carry $ref, type, items, etc. are bindings (instantiation), not declarations.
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

      // Detect anchors that are declared but never used — a sign the upstream processor
      // emitted hardcoded $refs instead of $dynamicRef. Generated TS would compile but
      // every instantiation would resolve to a fixed type, not the bound type parameter.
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

    // If it looks like an instantiation but doesn't parse cleanly, warn (mirrors prior behaviour).
    const dyn = schema as unknown as DynamicSchema;
    if (dyn.allOf?.length === 1 && dyn.$defs && '$ref' in dyn.allOf[0]) {
      const refName = extractRefName((dyn.allOf[0] as OpenAPIV3.ReferenceObject).$ref);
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
