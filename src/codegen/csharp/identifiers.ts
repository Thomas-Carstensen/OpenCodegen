/**
 * The C# layer over the shared identifier rule (`../naming.ts`): reserved-keyword escaping, camelCase parameter
 * names, and the escapers for spec text in XML doc comments and string literals.
 */

import {RESERVED_CSHARP_KEYWORDS, isCsharpIdentifierShape} from '../../config/csharp-namespace.js';
import {enumMemberIdentifier, toCamelIdentifier, toIdentifier, verbatimIdentifierOf} from '../naming.js';

/** Escape an identifier with a leading `@` if it exactly matches a C# reserved keyword. */
export const escapeReservedKeyword = (name: string): string => (RESERVED_CSHARP_KEYWORDS.has(name) ? `@${name}` : name);

const verbatimCsharpIdentifier = verbatimIdentifierOf('C#', isCsharpIdentifierShape);

/**
 * A spec name emitted verbatim as a C# identifier (a generic type parameter from `$dynamicAnchor`, see
 * `verbatimIdentifierOf`), `@`-escaped when it is a keyword.
 */
export const verbatimIdentifier = (name: string, origin: string): string => escapeReservedKeyword(verbatimCsharpIdentifier(name, origin));

/**
 * A wire name (a property, an enum value, a method's base name) as a PascalCase C# identifier by the shared
 * identifier rule, `@`-escaped when it is a keyword. Names the name table settles (schemas, tags) are read from
 * it instead, so a naming hook applies.
 */
export const sanitizeIdentifier = (str: string): string => escapeReservedKeyword(toIdentifier(str, 'the name'));

/**
 * A wire name as a camelCase C# parameter name, the parameter/local-variable convention as opposed to
 * `sanitizeIdentifier`'s PascalCase (types/members): `name` is the plain identifier, as XML docs name the parameter,
 * and `declared` the same `@`-escaped when it is a keyword, as the code declares it.
 */
export const toParamName = (str: string): {name: string; declared: string} => {
  const name = toCamelIdentifier(str, 'the parameter name');
  return {name, declared: escapeReservedKeyword(name)};
};

/**
 * Escape characters structurally significant inside an XML doc comment (`&`, `<`, `>`).
 * Without this, a description mentioning a generic type (`ApiException<TError>`)
 * produces malformed XML and a CS1570 warning.
 */
const escapeXmlText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Every line terminator C# recognises (CRLF, CR, LF, NEL, LS, PS). Any of them ends a `///`
 * comment line, so text after one would be compiled as code unless it gets its own `///`.
 */
const CSHARP_LINE_TERMINATOR = /\r\n|[\r\n\u0085\u2028\u2029]/;

/** One element of an XML doc comment; a `param` names the parameter it documents, without its `@` escape. */
export type XmlDocElement =
  | {tag: 'summary' | 'remarks' | 'returns'; text: string}
  | {tag: 'param'; name: string; text: string};

/**
 * Format elements as a C# XML doc comment, in the order given. The only path for spec text into a C# comment: the
 * text is XML-escaped and split on every C# line terminator, so each line keeps its `///`. `summary` and `remarks`
 * take a block of their own, while a one-line `param` or `returns` stays on one line. Returns an empty string for no
 * elements.
 */
export const formatXmlDocElements = (elements: readonly XmlDocElement[], indent: string = ''): string =>
  elements
    .map((element) => {
      const open = element.tag === 'param' ? `<param name="${element.name}">` : `<${element.tag}>`;
      const close = `</${element.tag}>`;
      const lines = escapeXmlText(element.text).split(CSHARP_LINE_TERMINATOR);
      if (lines.length === 1 && (element.tag === 'param' || element.tag === 'returns')) return `${indent}/// ${open}${lines[0]}${close}\n`;
      return [open, ...lines, close].map((line) => `${indent}/// ${line}\n`).join('');
    })
    .join('');

/**
 * Format a description as a C# XML doc comment (`/// <summary>`). Returns an empty string when no description is
 * provided. See `formatXmlDocElements` for the escaping.
 */
export const formatXmlDoc = (description: string | undefined, indent: string = ''): string =>
  description ? formatXmlDocElements([{tag: 'summary', text: description}], indent) : '';

/** An enum value's C# member name by the shared rule (`enumMemberIdentifier`), `@`-escaped when it is a keyword. */
export const enumValueToPascalIdentifier = (value: string | number): string =>
  escapeReservedKeyword(enumMemberIdentifier(value));

/** Short escapes C# reads inside a regular string literal; every other escaped character becomes `\uXXXX`. */
const SHORT_ESCAPES: Record<string, string> = {'\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t'};

/** The backslash, the quote, C0 and C1 control characters (NEL included) and the line and paragraph separators. */
const STRING_LITERAL_ESCAPED = /[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Format a value as a regular (non-interpolated, non-verbatim) C# string literal: the only path
 * for spec text into a C# string (enum wire values, wire names, content types, the literal pieces
 * of a path template). Escapes the backslash, the quote, every control character and every line
 * terminator C# recognises, so no spec text can end the literal early.
 */
export const formatCsharpStringLiteral = (value: string): string =>
  `"${value.replace(
    STRING_LITERAL_ESCAPED,
    (ch) => SHORT_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}"`;
