import type {OpenAPIV3} from 'openapi-types';
import {memoizeMergeAllOf, type MergedPropertiesOf} from '../parser/resolver.js';
import {resolveDictionaryKeys, type DictionaryKeyEnum, type IgnoredDictionaryKey} from './dictionary-keys.js';
import {classifyGenerics, type GenericsClassification} from './generics.js';
import {buildNameTable, type NameTable, type NamingOptions} from './naming.js';
import {walkOperations, type RawOperation} from './operations.js';

/** What every generator reads from the document, each worked out once per run by `analyseDocument`. */
export interface DocumentAnalysis {
  /** Validated `x-dictionary-key` enums by component name. */
  dictionaryKeys: Map<string, DictionaryKeyEnum>;
  /** NSwag `x-dictionaryKey`s whose key enum cannot be used, so their dictionaries stay string-keyed. */
  ignoredDictionaryKeys: IgnoredDictionaryKey[];
  generics: GenericsClassification;
  operations: RawOperation[];
  /** Every component schema's properties through its `allOf`, merged once per schema for every reader in the run. */
  mergedProperties: MergedPropertiesOf;
  /** Every schema, client and operation name, settled once so both generators read the same names. */
  names: NameTable;
}

/**
 * The language-neutral reading of a document, done once so no generator repeats it. Order matters only for failures:
 * a broken `x-dictionary-key` throws first, with its location, before `classifyGenerics` prints any warning, and a
 * name collision is reported last, once the document is known to be readable.
 */
export const analyseDocument = (doc: OpenAPIV3.Document, naming: NamingOptions): DocumentAnalysis => {
  const {keyEnums: dictionaryKeys, ignored: ignoredDictionaryKeys} = resolveDictionaryKeys(doc);
  const generics = classifyGenerics(doc);
  const operations = walkOperations(doc);
  const mergedProperties = memoizeMergeAllOf(doc);
  const names = buildNameTable(doc, {dictionaryKeys, generics, operations, mergedProperties}, naming);
  return {dictionaryKeys, ignoredDictionaryKeys, generics, operations, mergedProperties, names};
};
