import {mkdir, open, readdir, rm, writeFile} from 'node:fs/promises';
import {extname, join} from 'node:path';
import prettier from 'prettier';
import type {OpenAPIV3} from 'openapi-types';
import {
  resolveConfig,
  type OpenCodegenConfig,
  type ResolvedCSharpConfig,
  type ResolvedCodegenConfig,
  type ResolvedConfig,
  type ResolvedTypeScriptConfig,
  type TargetLanguage,
} from '../config/schema.js';
import {errorMessage} from '../errors.js';
import {generateBase, tsGeneratedTypeNames} from './typescript/base.js';
import {CSHARP_GENERATED_TYPE_NAMES} from './csharp/base.js';
import {enumConverterName} from './csharp/enums.js';
import {generateClients, collectErrorTypes} from './typescript/clients.js';
import {createGenerationContext, declareSchemas, dictionaryKeyTypeName, renderTypesFile} from './typescript/types.js';
import {analyzeDateLayouts, renderDateLayoutsFile} from './typescript/dates.js';
import {analyseDocument, type DocumentAnalysis} from './document-analysis.js';
import {generateCsharpCode} from './csharp/index.js';
import {findBodylessSuccessOperations, operationKey, type RawOperation} from './operations.js';
import {namingOptions, type NamingOptions} from './naming.js';
import {normalizeInlinedUnionVariants} from './discriminated-unions.js';
import {normalizeLiteralRefs} from '../parser/resolver.js';
import {CSHARP_HEADER_LINE, HEADER_SCAN_LINES, TS_HEADER_LINE} from './file-headers.js';
import {createGeneratedFileSet, type GeneratedFiles} from './generated-files.js';

export type {GeneratedFiles} from './generated-files.js';

/** Generates the files of a config, its defaults applied here. */
export const generateCode = (doc: OpenAPIV3.Document, config: OpenCodegenConfig): GeneratedFiles =>
  generateResolvedCode(doc, resolveConfig(config));

/** The single language-dispatch point in the pipeline, for a config whose defaults are applied (`resolveConfig`). */
export const generateResolvedCode = (doc: OpenAPIV3.Document, config: ResolvedConfig): GeneratedFiles => {
  // Language-neutral rewrites, before anything reads a `$ref`: literal refs to their standard encoding, then union
  // variants as references.
  const normalized = normalizeInlinedUnionVariants(normalizeLiteralRefs(doc));

  // The naming hooks stay behind: only `analyseDocument` reads them.
  const {acknowledgedBodylessOperations} = config.codegen;
  if (config.language === 'csharp') {
    const analysis = analyse(normalized, csharpNamingOptions(config), acknowledgedBodylessOperations);
    return generateCsharpCode(normalized, config.codegen, analysis);
  }
  const analysis = analyse(normalized, typeScriptNamingOptions(config), acknowledgedBodylessOperations);
  return generateTypeScriptCode(normalized, config.codegen, analysis);
};

/**
 * The naming options of a TypeScript run: the hooks, the client suffix, the names `base.ts` declares, the unions and
 * intersections it names at operations, and the `<Enum>Key` type beside each enum a dictionary is keyed by.
 */
export const typeScriptNamingOptions = ({codegen, naming}: ResolvedTypeScriptConfig): NamingOptions =>
  namingOptions(naming, {
    clientSuffix: codegen.clientSuffix,
    generatedTypeNames: tsGeneratedTypeNames(codegen),
    nameCompositionsAtOperations: true,
    enumCompanion: {of: 'dictionaryKeyEnums', what: 'key type', name: dictionaryKeyTypeName},
  });

/**
 * The naming options of a C# run: as for TypeScript, with C#'s own declarations, the `<Enum>JsonConverter` beside
 * each string enum, and the interface and aggregate names `clientInterfaces` adds.
 */
export const csharpNamingOptions = ({codegen, naming}: ResolvedCSharpConfig): NamingOptions =>
  namingOptions(naming, {
    clientSuffix: codegen.clientSuffix,
    generatedTypeNames: CSHARP_GENERATED_TYPE_NAMES,
    nameCompositionsAtOperations: false,
    enumCompanion: {of: 'stringEnums', what: 'converter class', name: enumConverterName},
    clientInterfaces: codegen.clientInterfaces ? {aggregateClientName: naming.aggregateClientName} : undefined,
  });

/**
 * Everything language-neutral is read once, here: classifyGenerics warns, so a second run would print every warning
 * twice, and every name is settled before either generator runs.
 */
const analyse = (doc: OpenAPIV3.Document, naming: NamingOptions, acknowledgedBodyless: readonly string[]): DocumentAnalysis => {
  const analysis = analyseDocument(doc, naming);
  warnAboutSuffixedInlineNames(analysis);
  warnAboutBodylessSuccessResponses(doc, analysis, acknowledgedBodyless);
  warnAboutIgnoredDictionaryKeys(analysis);
  return analysis;
};

/** One warning listing every NSwag `x-dictionaryKey` whose key enum cannot be used, so the dictionary is string-keyed. */
const warnAboutIgnoredDictionaryKeys = (analysis: DocumentAnalysis): void => {
  const {ignoredDictionaryKeys: ignored} = analysis;
  if (ignored.length === 0) return;

  const listed = ignored.map((key) => `  ${key.location}: ${key.reason}`).join('\n');
  console.warn(
    `${ignored.length} dictionary(s) carry NSwag's x-dictionaryKey, but the key enum cannot be used, so their keys ` +
      `stay strings:\n${listed}`,
  );
};

/** One warning listing every inline type that took a numeral suffix, with where it sits and what holds its name. */
const warnAboutSuffixedInlineNames = (analysis: DocumentAnalysis): void => {
  const {suffixed} = analysis.names;
  if (suffixed.length === 0) return;

  const listed = suffixed.map((s) => `  ${s.location}: ${s.name} (${s.wanted} is ${s.heldBy})`).join('\n');
  console.warn(
    `${suffixed.length} inline schema(s) would take a type name already in use, so a numeral suffix was added. ` +
      `Suffixes follow the schemas' locations, so reordering the spec does not change them:\n${listed}`,
  );
};

/**
 * One warning for every operation whose generated method returns nothing though it declares a 2xx without content,
 * except those the config acknowledges by operationId or as `METHOD /path`.
 */
const warnAboutBodylessSuccessResponses = (
  doc: OpenAPIV3.Document,
  analysis: DocumentAnalysis,
  acknowledged: readonly string[],
): void => {
  const isAcknowledged = (op: RawOperation): boolean =>
    acknowledged.includes(operationKey(op)) || (op.operationId !== undefined && acknowledged.includes(op.operationId));
  const bodyless = findBodylessSuccessOperations(doc, analysis.operations).filter((op) => !isAcknowledged(op));
  if (bodyless.length === 0) return;

  const listed = bodyless.map((op) => `  ${operationKey(op)}`).join('\n');
  console.warn(
    `${bodyless.length} operation(s) declare a success response without content, so the generated methods return nothing ` +
      `and any body the server sends is unreachable:\n${listed}\n` +
      'If an operation returns a body, declare its content type in the spec. If it returns none, list it in ' +
      '`codegen.acknowledgedBodylessOperations` to silence this.',
  );
};

/** Generates types.ts, dates.ts when a schema reaches a date object, base.ts, and one <tag>-client.ts per tag. */
const generateTypeScriptCode = (
  doc: OpenAPIV3.Document,
  config: ResolvedCodegenConfig,
  analysis: DocumentAnalysis,
): GeneratedFiles => {
  const files = createGeneratedFileSet();

  // One emitter context for the schemas and the operations, so an inline type an operation names lands in types.ts.
  // The schemas are declared first, which runs the dictionary-key checks before any client-side resolution.
  const ctx = createGenerationContext(doc, config, analysis);
  const schemaDeclarations = declareSchemas(ctx, analysis);

  // With dateType 'string' dates stay strings, so nothing is analysed and nothing can throw.
  const dateAnalysis =
    config.dateType === 'string' ? undefined : analyzeDateLayouts(doc, analysis.generics, analysis.mergedProperties);
  const hasDateLayouts = dateAnalysis !== undefined && dateAnalysis.layouts.size > 0;

  const errorTypes = collectErrorTypes(ctx, analysis);
  generateClients(ctx, analysis, dateAnalysis, files);

  // Rendered once every operation is resolved, so it holds the types they named.
  files.add({name: 'types.ts', content: renderTypesFile(ctx, schemaDeclarations, [...errorTypes].sort()), source: 'the types file'});
  if (hasDateLayouts) {
    files.add({name: 'dates.ts', content: renderDateLayoutsFile(dateAnalysis.layouts), source: 'the date layouts file'});
  }
  files.add({name: 'base.ts', content: generateBase({config, errorTypes, hasDateLayouts}), source: 'the base client file'});

  return files.files;
};

/** Formats with the user's resolved Prettier config; a failure here means invalid syntax in generated output (a codegen bug). */
const formatWithPrettier = async (filePath: string, content: string): Promise<string> => {
  const userConfig = await prettier.resolveConfig(filePath);
  try {
    return await prettier.format(content, {
      ...userConfig,
      filepath: filePath,
    });
  } catch (err) {
    throw new Error(
      `Failed to format generated file ${filePath} with Prettier. ` +
        `This usually indicates invalid syntax in the generated code (a codegen bug).\n\n` +
        `Prettier error: ${errorMessage(err)}`,
    );
  }
};

/** Writes generated files to the target directory; .ts files go through Prettier, .cs files are written verbatim (no C# parser available). */
export const writeGeneratedFiles = async (files: GeneratedFiles, targetDir: string): Promise<void> => {
  await mkdir(targetDir, {recursive: true});

  // Independent files, so format+write runs concurrently rather than serially.
  await Promise.all(
    Array.from(files, async ([filename, content]) => {
      const filePath = join(targetDir, filename);
      const output = filename.endsWith('.cs') ? content : await formatWithPrettier(filePath, content);
      await writeFile(filePath, output, 'utf-8');
    }),
  );
};

/** Per language: the extension of its generated files and the header line that marks one as generated. */
const GENERATED_FILE_MARKS: Record<TargetLanguage, {extension: string; header: string}> = {
  typescript: {extension: '.ts', header: TS_HEADER_LINE},
  csharp: {extension: '.cs', header: CSHARP_HEADER_LINE},
};

/** How much of a file the header check reads: far more than `HEADER_SCAN_LINES` lines of a generated file take. */
const HEADER_SCAN_BYTES = 4096;

/** Whether a file's first lines hold the exact header line. Reads only the start of the file. */
const hasGeneratedHeader = async (filePath: string, header: string): Promise<boolean> => {
  const file = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(HEADER_SCAN_BYTES);
    const {bytesRead} = await file.read(buffer, 0, HEADER_SCAN_BYTES, 0);
    return buffer
      .toString('utf-8', 0, bytesRead)
      .split('\n', HEADER_SCAN_LINES)
      .some((line) => line.replace(/\r$/, '') === header);
  } finally {
    await file.close();
  }
};

/**
 * Deletes every file an earlier run generated into `targetDir` that this run did not write, such as the client of a
 * renamed tag: a file directly in the folder (output is flat) with the language's extension whose first lines hold
 * its exact header line. A file without the header, or of the other language, is never touched. Runs only after
 * every file of the run is written, so a failed run deletes nothing. File names are compared ignoring case, since on
 * a case-insensitive file system a file that differs only in case is the one just written. Each deletion is reported
 * to `onDelete` as it happens, and a deletion that fails stops the run naming the file.
 */
export const removeStaleFiles = async (
  files: GeneratedFiles,
  targetDir: string,
  language: TargetLanguage,
  onDelete: (fileName: string) => void,
): Promise<void> => {
  const {extension, header} = GENERATED_FILE_MARKS[language];
  const written = new Set([...files.keys()].map((name) => name.toLowerCase()));
  const entries = await readdir(targetDir, {withFileTypes: true});
  const candidates = entries
    .filter((entry) => entry.isFile() && extname(entry.name) === extension && !written.has(entry.name.toLowerCase()))
    .map((entry) => ({name: entry.name, path: join(targetDir, entry.name)}));
  const generated = await Promise.all(candidates.map((candidate) => hasGeneratedHeader(candidate.path, header)));

  for (const [i, {name, path}] of candidates.entries()) {
    if (!generated[i]) continue;
    try {
      await rm(path);
    } catch (err) {
      throw new Error(`Could not delete the stale generated file ${path}: ${errorMessage(err)}`);
    }
    onDelete(name);
  }
};
