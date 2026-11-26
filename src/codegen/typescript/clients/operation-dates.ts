import type {OpenAPIV3} from 'openapi-types';
import {isRef, extractRefName} from '../../../parser/resolver.js';
import {isErrorCode, type RawOperation, type RawParameter} from '../../operations.js';
import type {ResolvedContentType} from '../../content-types.js';
import type {DateAnalysis, DateKind, DateLayout} from '../dates.js';
import {findSuccessResponse, getErrorResponseSchema} from './type-resolution.js';

/** How a date parameter is written: its kind, and whether the value is an array of dates. */
export interface ParamDateFormat {
  kind: DateKind;
  array: boolean;
}

/** The date layouts a client method passes to the base's request function, and its date-typed parameters. */
export interface OperationDates {
  response?: DateLayout;
  /** Only when the body reaches a `date` position; `date-time` values already serialize through their own `toJSON`. */
  body?: DateLayout;
  /** Only when every declared error response shares one schema. */
  error?: DateLayout;
  params: Map<RawParameter, ParamDateFormat>;
}

type Schema = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

/** Answers, from the document's date analysis, where one operation's payloads and parameters hold dates. */
export const resolveOperationDates = (
  raw: RawOperation,
  operationName: string,
  analysis: DateAnalysis,
  doc: OpenAPIV3.Document,
  body: ResolvedContentType | null,
): OperationDates => {
  const success = findSuccessResponse(raw.responses, doc, operationName);
  const response = success.kind === 'json' ? analysis.layoutOf(success.schema, `${operationName} response`) : undefined;

  return {
    response,
    body: requestBodyLayout(body, operationName, analysis),
    error: errorLayout(raw, operationName, analysis, doc),
    params: paramDateFormats(raw.parameters, operationName, analysis),
  };
};

/** Only a JSON or multipart body is typed by a schema, so only those can hold dates; a binary body is a `Blob`. */
const requestBodyLayout = (
  body: ResolvedContentType | null,
  operationName: string,
  analysis: DateAnalysis,
): DateLayout | undefined => {
  const schema = body?.family === 'json' || body?.family === 'multipart' ? body.mediaType.schema : undefined;
  const location = `${operationName} request body`;
  return schema && analysis.reachesDateOnly(schema, location) ? analysis.layoutOf(schema, location) : undefined;
};

/**
 * The error layout when every error response shares one schema. With several, the client cannot tell which one
 * arrived, so a date among them is reported and left unconverted rather than stopping generation.
 */
const errorLayout = (
  raw: RawOperation,
  operationName: string,
  analysis: DateAnalysis,
  doc: OpenAPIV3.Document,
): DateLayout | undefined => {
  const schemas = distinctErrorSchemas(raw, doc);
  const layouts = schemas.map((schema) => analysis.layoutOf(schema, `${operationName} error response`));
  if (schemas.length === 1) return layouts[0];

  if (layouts.some((layout) => layout !== undefined)) {
    console.warn(
      `Warning: ${operationName} declares several error response schemas and one of them holds a date. ` +
        `Its error body is left unconverted, since the client cannot tell which schema arrived.`,
    );
  }
  return undefined;
};

/** The same named schema under several status codes counts once; every inline schema counts on its own. */
const distinctErrorSchemas = (raw: RawOperation, doc: OpenAPIV3.Document): Schema[] => {
  const named = new Map<string, Schema>();
  const inline: Schema[] = [];
  for (const [code, response] of Object.entries(raw.responses ?? {})) {
    if (!isErrorCode(code)) continue;
    const schema = getErrorResponseSchema(response, doc);
    if (!schema) continue;
    const name = isRef(schema) ? extractRefName(schema.$ref) : null;
    if (name) named.set(name, schema);
    else inline.push(schema);
  }
  return [...named.values(), ...inline];
};

const paramDateFormats = (
  params: RawParameter[],
  operationName: string,
  analysis: DateAnalysis,
): Map<RawParameter, ParamDateFormat> => {
  const formats = new Map<RawParameter, ParamDateFormat>();
  for (const param of params) {
    if (!param.schema) continue;
    const layout = analysis.layoutOf(param.schema, `${operationName} parameter ${param.name}`);
    const format = paramDateFormat(layout, analysis);
    if (format) formats.set(param, format);
  }
  return formats;
};

/** A date or an array of dates, looking through references to named date schemas; parameters hold no other date shape. */
const paramDateFormat = (layout: DateLayout | undefined, analysis: DateAnalysis): ParamDateFormat | undefined => {
  const value = throughNamed(layout, analysis);
  if (typeof value === 'string') return {kind: value, array: false};
  if (value?.kind !== 'array') return undefined;
  const items = throughNamed(value.items, analysis);
  return typeof items === 'string' ? {kind: items, array: true} : undefined;
};

const throughNamed = (layout: DateLayout | undefined, analysis: DateAnalysis): DateLayout | undefined =>
  typeof layout === 'object' && layout.kind === 'ref' && !layout.args
    ? throughNamed(analysis.layouts.get(layout.name), analysis)
    : layout;
