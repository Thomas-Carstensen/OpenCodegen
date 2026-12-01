import type {DocumentAnalysis} from '../../document-analysis.js';
import {assertUniqueMethodNames, groupOperationsByTag, isErrorCode} from '../../operations.js';
import {clientNames} from '../../naming.js';
import type {GenerationContext} from '../types.js';
import {nameOperationsForTag, parseOperations, type ParsedOperation} from './operations.js';
import {extractImportedTypes, getErrorResponseType, mentionsDayjs} from './type-resolution.js';
import {generateMethod} from './method.js';
import {createLayoutPool, type LayoutPool} from './layouts.js';
import {TS_BASE_CLIENT_MEMBERS} from '../base.js';
import type {DateAnalysis} from '../dates.js';
import {TS_HEADER_LINE} from '../../file-headers.js';
import {tagClientFile, type GeneratedFileSet} from '../../generated-files.js';

/** Collects all unique error response types from an OpenAPI document, from the operations `analysis` already walked. */
export const collectErrorTypes = (ctx: GenerationContext, analysis: DocumentAnalysis): Set<string> => {
  const errorTypes = new Set<string>();

  for (const raw of analysis.operations) {
    for (const [code, response] of Object.entries(raw.responses ?? {})) {
      if (!isErrorCode(code)) continue;

      const errorType = getErrorResponseType(response, ctx);
      if (errorType && errorType !== 'unknown') {
        errorTypes.add(errorType);
      }
    }
  }

  return errorTypes;
};

/** A generated client class, and what its file has to import for it. */
interface ClientClass {
  code: string;
  /** Names to import from the generated `types.ts`. */
  typesUsed: Set<string>;
  /** Whether a type in the class is `Dayjs`, to import from the `dayjs` package. */
  usesDayjs: boolean;
}

/** Generates a client class for a tag; its date layouts go into `layouts`, to be declared above it. */
const generateClientClass = (
  tag: string,
  operations: ParsedOperation[],
  ctx: GenerationContext,
  analysis: DocumentAnalysis,
  layouts: LayoutPool,
): ClientClass => {
  const typesUsed = new Set<string>();
  let usesDayjs = false;
  const useType = (typeStr: string): void => {
    for (const typeName of extractImportedTypes(typeStr)) typesUsed.add(typeName);
    usesDayjs ||= mentionsDayjs(typeStr);
  };

  const {clientSuffix: suffix} = ctx.config;
  const {className} = clientNames(analysis.names, tag);

  assertUniqueMethodNames(
    className,
    operations.map((op) => ({name: op.operationId, method: op.method, path: op.path})),
    TS_BASE_CLIENT_MEMBERS,
    `Base${suffix}`,
  );
  const methods = operations.map((op) => generateMethod(op, ctx.config, layouts));

  for (const op of operations) {
    if (op.responseType !== 'void' && op.responseType !== 'unknown') useType(op.responseType);

    const bodyType = op.resolvedBodyType ?? null;
    if (bodyType && bodyType !== 'unknown') useType(bodyType);
    for (const fieldType of op.multipartFieldTypes ?? []) useType(fieldType);

    // Params (query/path/header/cookie) may also reference named schemas.
    for (const paramType of op.paramTypes.values()) {
      if (paramType !== 'unknown') useType(paramType);
    }
  }

  const lines: string[] = [
    `export class ${className} extends Base${suffix} {`,
    ...methods,
    '}',
  ];

  return {code: lines.join('\n'), typesUsed, usesDayjs};
};

/**
 * Generates every client file, one per tag, adding each to `files`, which refuse a name an earlier file holds.
 * `analysis` is the one `generateCode` already ran, and `dateAnalysis` is undefined when dates stay strings. The inline
 * operation schemas the clients name are declared in `ctx`, for `types.ts` to be rendered from afterwards.
 */
export const generateClients = (
  ctx: GenerationContext,
  analysis: DocumentAnalysis,
  dateAnalysis: DateAnalysis | undefined,
  files: GeneratedFileSet,
): void => {
  const {clientSuffix: suffix} = ctx.config;

  const operations = parseOperations(ctx, analysis, dateAnalysis);
  const grouped = groupOperationsByTag(operations);

  for (const [tag, tagOps] of grouped) {
    const ops = nameOperationsForTag(tagOps, tag, analysis.names);
    const layouts = createLayoutPool();
    const {code: clientCode, typesUsed, usesDayjs} = generateClientClass(tag, ops, ctx, analysis, layouts);
    const layoutDeclarations = layouts.declarations();
    const formatsDateParams = ops.some((op) => (op.dates?.params.size ?? 0) > 0);

    const baseImports = [
      `Base${suffix}`,
      ...(formatsDateParams ? ['formatDateParam'] : []),
      ...(layoutDeclarations.length > 0 ? ['type DateLayout'] : []),
      'type RequestOptions',
    ];
    const imports: string[] = [
      TS_HEADER_LINE,
      '',
      `import { ${baseImports.join(', ')} } from './base.js';`,
    ];

    // `Dayjs` comes from the dayjs package, not from the generated types.ts.
    if (usesDayjs) {
      imports.push("import type { Dayjs } from 'dayjs';");
    }

    if (typesUsed.size > 0) {
      const typeImports = Array.from(typesUsed).sort().join(', ');
      // Type-only: client files use these names as types, and a value import of one fails under `verbatimModuleSyntax`.
      imports.push(`import type { ${typeImports} } from './types.js';`);
    }

    imports.push('');

    const fileName = `${clientNames(analysis.names, tag).fileStem}-client.ts`;
    const layoutBlock = layoutDeclarations.length > 0 ? [...layoutDeclarations, ''] : [];
    const content = [...imports, ...layoutBlock, clientCode, ''].join('\n');
    files.add(tagClientFile(tag, fileName, content));
  }
};
