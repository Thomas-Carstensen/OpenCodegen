import {readFileSync} from 'node:fs';
import {extname} from 'node:path';
import {parse as parseYaml} from 'yaml';
import type {OpenAPIV3} from 'openapi-types';
import {convertSwagger2, loadSwagger2Converter, type Swagger2ConverterLoader} from './swagger2.js';

export type {OpenAPIV3} from 'openapi-types';
export {resolveRef, resolveIfRef, isRef} from './resolver.js';

/** Whether a spec source is an `http(s)://` URL rather than a file path. */
export const isUrl = (source: string): boolean => source.startsWith('http://') || source.startsWith('https://');

/** Determine format from content-type header or URL/path extension; throws if it can't. */
const getFormat = (source: string, contentType?: string): 'json' | 'yaml' => {
  if (contentType) {
    if (contentType.includes('json')) return 'json';
    if (contentType.includes('yaml') || contentType.includes('yml')) return 'yaml';
  }

  const ext = extname(source).toLowerCase();
  if (ext === '.json') return 'json';
  if (ext === '.yaml' || ext === '.yml') return 'yaml';

  throw new Error(
    `Unsupported file format for "${source}". Expected .json, .yaml, or .yml extension.`,
  );
};

const fetchContent = async (url: string): Promise<{content: string; contentType?: string}> => {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `Failed to fetch OpenAPI spec from ${url}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const content = await response.text();
  const contentType = response.headers.get('content-type') ?? undefined;

  return {content, contentType};
};

const parseContent = (content: string, format: 'json' | 'yaml'): unknown => {
  if (format === 'json') {
    return JSON.parse(content);
  }
  return parseYaml(content);
};

/**
 * Parse an OpenAPI spec from a file path or URL (JSON or YAML). A Swagger 2.0 document is converted to OpenAPI 3.0 in
 * memory through `swagger2openapi` when that is installed; `loadConverter` exists so a test can pretend it is not.
 */
export const parseOpenApiSpec = async (
  source: string,
  loadConverter: Swagger2ConverterLoader = loadSwagger2Converter,
): Promise<OpenAPIV3.Document> => {
  let content: string;
  let contentType: string | undefined;

  if (isUrl(source)) {
    const result = await fetchContent(source);
    content = result.content;
    contentType = result.contentType;
  } else {
    content = readFileSync(source, 'utf-8');
  }

  const format = getFormat(source, contentType);
  const parsed = parseContent(content, format);
  const doc = isSwagger2(parsed) ? await convertSwagger2(parsed, loadConverter) : parsed;

  validateOpenApiDoc(doc);

  return doc as OpenAPIV3.Document;
};

/** A document that declares `swagger: "2.0"`, the one Swagger version `swagger2openapi` converts. */
const isSwagger2 = (doc: unknown): doc is object =>
  typeof doc === 'object' && doc !== null && (doc as {swagger?: unknown}).swagger === '2.0';

/**
 * Validate that the document looks like an OpenAPI 3.0+ spec.
 * Throws a descriptive error pointing at the specific problem.
 */
const validateOpenApiDoc = (doc: unknown): void => {
  if (typeof doc !== 'object' || doc === null) {
    throw new Error('Invalid OpenAPI document: parsed content is not an object');
  }

  const obj = doc as Record<string, unknown>;

  // A Swagger version other than 2.0 (2.0 itself was converted above) gets a specific conversion hint.
  if (typeof obj['swagger'] === 'string') {
    throw new Error(
      `Invalid OpenAPI document: this is a Swagger ${obj['swagger']} (OpenAPI 2.x) spec, ` +
        `which is not supported. OpenCodegen requires OpenAPI 3.0+. ` +
        `Convert your spec with a tool like swagger2openapi (https://github.com/Mermade/oas-kit).`,
    );
  }

  if (obj['openapi'] === undefined) {
    throw new Error(
      `Invalid OpenAPI document: missing required "openapi" field. ` +
        `Expected a version string like "3.0.0".`,
    );
  }

  if (typeof obj['openapi'] !== 'string' || !obj['openapi'].startsWith('3.')) {
    throw new Error(
      `Invalid OpenAPI document: unsupported openapi version "${obj['openapi']}". ` +
        `OpenCodegen requires OpenAPI 3.0+ (e.g. "3.0.0", "3.1.0").`,
    );
  }

  if (typeof obj['paths'] !== 'object' || obj['paths'] === null) {
    throw new Error('Invalid OpenAPI document: missing required "paths" object.');
  }
};

/**
 * Get a summary of the OpenAPI document.
 */
export const getSpecSummary = (doc: OpenAPIV3.Document) => {
  const paths = Object.keys(doc.paths ?? {});
  const schemas = Object.keys(doc.components?.schemas ?? {});
  const tags = doc.tags?.map((t) => t.name) ?? [];

  let operationCount = 0;
  for (const pathItem of Object.values(doc.paths ?? {})) {
    if (!pathItem) continue;
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
    for (const method of methods) {
      if (pathItem[method]) operationCount++;
    }
  }

  return {
    title: doc.info?.title ?? 'Untitled',
    version: doc.info?.version ?? 'unknown',
    openApiVersion: doc.openapi,
    pathCount: paths.length,
    operationCount,
    schemaCount: schemas.length,
    tags,
  };
};
