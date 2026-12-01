import type {OpenAPIV3} from 'openapi-types';
import {getNonNullTypes, hasAdditionalProperties, hasFixedProperties, isPlainObject, isRef} from '../parser/resolver.js';
import {dictionaryKeyExtensionOf, readDictionaryKeyEnum, readEnumVarNames, type DictionaryKeyExtension} from './schema-extensions.js';

/** An integer enum used as a dictionary key: its component name and the member names the keys are written as. */
export interface DictionaryKeyEnum {
  name: string;
  /** From `x-enum-varnames` (or `x-enumNames`), without the member of a `null` enum value (`null` is never a key). */
  memberNames: string[];
}

/** Every key of a path item that holds an operation, `trace` included, since a dictionary can sit in any of them. */
const OPERATION_KEYS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

type JsonNode = Record<string, unknown>;

/** Validates the key enum `name` a dictionary at `location` points at, returning its member names. */
const resolveKeyEnum = (name: string, location: string, doc: OpenAPIV3.Document): DictionaryKeyEnum => {
  const fail = (reason: string): Error => new Error(`Dictionary at '${location}': key enum '${name}' ${reason}`);

  const target = doc.components?.schemas?.[name];
  if (!target) throw fail('is not in components.schemas.');
  if (isRef(target)) throw fail('is itself a $ref. Point the dictionary key at the enum schema directly.');
  if (target.allOf || target.oneOf || target.anyOf) throw fail('is a composition, not an integer enum.');
  if (!Array.isArray(target.enum)) throw fail('has no enum, so it cannot be a dictionary key.');

  const values: unknown[] = target.enum;
  const members = values.filter((value) => value !== null);
  if (members.length > 0 && members.every((value) => typeof value === 'string')) {
    throw fail('is a string enum. String-enum dictionary keys are not supported yet, only integer enums.');
  }
  const types = getNonNullTypes(target);
  if (!members.every((value) => typeof value === 'number') || types.length !== 1 || types[0] !== 'integer') {
    throw fail('is not an integer enum (it needs type: integer and integer enum values).');
  }

  const varNames = readEnumVarNames(target, name, values.length);
  if (!varNames) {
    throw fail(
      "has no x-enum-varnames (or NSwag's x-enumNames), so the key names cannot be known. Keys are written as the enum member names.",
    );
  }

  return {name, memberNames: varNames.filter((_, index) => values[index] !== null)};
};

/** Validates one schema carrying `extension`, `x-dictionary-key` or NSwag's `x-dictionaryKey`. */
const resolveDictionary = (
  schema: JsonNode,
  extension: DictionaryKeyExtension,
  location: string,
  isAllOfMember: boolean,
  doc: OpenAPIV3.Document,
): DictionaryKeyEnum => {
  const fail = (reason: string): Error => new Error(`Dictionary at '${location}': ${reason}`);

  if (isAllOfMember) {
    throw fail(`${extension} is not supported on an allOf member. Put it on the dictionary schema itself.`);
  }
  if (!hasAdditionalProperties(schema)) {
    throw fail(`carries ${extension} but is not a dictionary (it needs additionalProperties).`);
  }
  if (hasFixedProperties(schema)) {
    throw fail(`carries ${extension} but also declares fixed properties. Only a pure dictionary can have enum keys.`);
  }

  // Only `undefined` when the extension is absent, which the walk has already ruled out.
  const name = readDictionaryKeyEnum(schema, location)!;
  return resolveKeyEnum(name, location, doc);
};

/** Walks any part of the document, validating every object that carries `x-dictionary-key` or `x-dictionaryKey`. */
const walk = (
  node: unknown,
  location: string,
  isAllOfMember: boolean,
  doc: OpenAPIV3.Document,
  found: Map<string, DictionaryKeyEnum>,
): void => {
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, `${location}[${index}]`, false, doc, found));
    return;
  }
  if (!isPlainObject(node)) return;

  const extension = dictionaryKeyExtensionOf(node);
  if (extension !== undefined) {
    const keyEnum = resolveDictionary(node, extension, location, isAllOfMember, doc);
    found.set(keyEnum.name, keyEnum);
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === 'allOf' && Array.isArray(value)) {
      value.forEach((member, index) => walk(member, `${location}.allOf[${index}]`, true, doc, found));
      continue;
    }
    walk(value, `${location}.${key}`, false, doc, found);
  }
};

const operationLocation = (method: string, path: string, operation: unknown): string => {
  const operationId = isPlainObject(operation) ? operation.operationId : undefined;
  return typeof operationId === 'string' ? `operation ${operationId}` : `operation ${method.toUpperCase()} ${path}`;
};

/**
 * Finds and validates every `x-dictionary-key` (and NSwag's `x-dictionaryKey`) in the document, returning the key enums by
 * component name. Throws naming the dictionary's location when an extension cannot be honoured,
 * so the resolvers, which read the enum name from the extension themselves, never meet a broken
 * one. Pure, so each generator entry point runs it before emitting anything.
 */
export const resolveDictionaryKeys = (doc: OpenAPIV3.Document): Map<string, DictionaryKeyEnum> => {
  const found = new Map<string, DictionaryKeyEnum>();

  for (const [section, entries] of Object.entries(doc.components ?? {})) {
    if (!isPlainObject(entries)) continue;
    for (const [name, entry] of Object.entries(entries)) {
      const location = section === 'schemas' ? name : `components.${section}.${name}`;
      walk(entry, location, false, doc, found);
    }
  }

  for (const [path, pathItem] of Object.entries(doc.paths ?? {})) {
    if (!isPlainObject(pathItem)) continue;
    for (const [key, value] of Object.entries(pathItem)) {
      const location = OPERATION_KEYS.has(key) ? operationLocation(key, path, value) : `path ${path}.${key}`;
      walk(value, location, false, doc, found);
    }
  }

  return found;
};
