import type {OpenAPIV3} from 'openapi-types';
import {resolveDictionaryKeys, type DictionaryKeyEnum} from './dictionary-keys.js';
import {classifyGenerics, type GenericsClassification} from './generics.js';
import {walkOperations, type RawOperation} from './operations.js';

/** What every generator reads from the document, each worked out once per run by `analyseDocument`. */
export interface DocumentAnalysis {
  /** Validated `x-dictionary-key` enums by component name. */
  dictionaryKeys: Map<string, DictionaryKeyEnum>;
  generics: GenericsClassification;
  operations: RawOperation[];
}

/**
 * The language-neutral reading of a document, done once so no generator repeats it. Order matters only for failures:
 * a broken `x-dictionary-key` throws first, with its location, before `classifyGenerics` prints any warning.
 */
export const analyseDocument = (doc: OpenAPIV3.Document): DocumentAnalysis => {
  const dictionaryKeys = resolveDictionaryKeys(doc);
  const generics = classifyGenerics(doc);
  return {dictionaryKeys, generics, operations: walkOperations(doc)};
};
