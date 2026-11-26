/**
 * PascalCase conversion, identifier sanitization, reserved-keyword escaping, and XML
 * doc formatting for generated C# source. The word-splitting approach mirrors the TS
 * generator's identifier sanitization, generalized to PascalCase-only since C#
 * properties/types/enum members are always PascalCase.
 */

/**
 * C# reserved keywords (case-sensitive, all lowercase) requiring a leading `@` escape.
 * Contextual keywords (`var`, `async`, `partial`, ...) are excluded — they remain legal
 * identifiers in C#.
 */
const RESERVED_KEYWORDS = new Set([
  'abstract', 'as', 'base', 'bool', 'break', 'byte', 'case', 'catch', 'char', 'checked',
  'class', 'const', 'continue', 'decimal', 'default', 'delegate', 'do', 'double', 'else',
  'enum', 'event', 'explicit', 'extern', 'false', 'finally', 'fixed', 'float', 'for',
  'foreach', 'goto', 'if', 'implicit', 'in', 'int', 'interface', 'internal', 'is', 'lock',
  'long', 'namespace', 'new', 'null', 'object', 'operator', 'out', 'override', 'params',
  'private', 'protected', 'public', 'readonly', 'ref', 'return', 'sbyte', 'sealed',
  'short', 'sizeof', 'stackalloc', 'static', 'string', 'struct', 'switch', 'this', 'throw',
  'true', 'try', 'typeof', 'uint', 'ulong', 'unchecked', 'unsafe', 'ushort', 'using',
  'virtual', 'void', 'volatile', 'while',
]);

/**
 * Escape a raw identifier with a leading `@` if it exactly matches a C# reserved
 * keyword. Used on identifiers emitted verbatim (generic type parameter names taken
 * directly from `$dynamicAnchor`) rather than run through `toPascalCase`.
 */
export const escapeReservedKeyword = (name: string): string => (RESERVED_KEYWORDS.has(name) ? `@${name}` : name);

/** Whether a raw name is a C# reserved keyword, which cannot be used unescaped as an identifier. */
export const isReservedKeyword = (name: string): boolean => RESERVED_KEYWORDS.has(name);

/**
 * Convert an arbitrary OpenAPI wire name (snake_case, kebab-case, space-separated,
 * `@`-prefixed, leading digits, ...) into a valid PascalCase C# identifier. Splits on
 * runs of letters/digits, capitalizes each run's first character, and joins — internal
 * casing within a run is preserved ("userId" -> "UserId", not "Userid"). A result
 * starting with a digit gets an underscore prefix.
 */
export const toPascalCase = (str: string): string => {
  const words = str.match(/[A-Za-z0-9]+/g) ?? [];
  // No implicit defaults: naming the offending wire name here beats a duplicate-member
  // error in the consumer's build.
  if (words.length === 0) {
    throw new Error(
      `Cannot derive a C# identifier from the name ${JSON.stringify(str)} — it contains no ASCII ` +
        `letters or digits. Rename it in the OpenAPI spec, or add an alias OpenCodegen can use.`,
    );
  }
  const pascal = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[0-9]/.test(pascal) ? `_${pascal}` : pascal;
};

/**
 * Sanitize a wire name into a valid, non-keyword-colliding PascalCase C# identifier.
 * The single entry point for property names and type names derived from spec text.
 */
export const sanitizeIdentifier = (str: string): string => escapeReservedKeyword(toPascalCase(str));

/**
 * Sanitize a wire name into a valid, non-keyword-colliding camelCase C# identifier —
 * the parameter/local-variable convention, as opposed to `sanitizeIdentifier`'s
 * PascalCase (types/members).
 */
export const toParamName = (str: string): string => {
  const pascal = toPascalCase(str);
  const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  return escapeReservedKeyword(camel);
};

/**
 * Escape characters structurally significant inside an XML doc comment (`&`, `<`, `>`).
 * Without this, a description mentioning a generic type (`ApiException<TError>`)
 * produces malformed XML and a CS1570 warning.
 */
const escapeXmlText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Format a description as a C# XML doc comment (`/// <summary>`).
 * Returns an empty string when no description is provided.
 */
export const formatXmlDoc = (description: string | undefined, indent: string = ''): string => {
  if (!description) return '';
  const lines = escapeXmlText(description).split('\n');
  const body = lines.map((line) => `${indent}/// ${line}`).join('\n');
  return `${indent}/// <summary>\n${body}\n${indent}/// </summary>\n`;
};

/**
 * Convert an enum value to a PascalCase C# member identifier: numbers get an underscore
 * prefix, other values are PascalCased.
 */
export const enumValueToPascalIdentifier = (value: string | number): string => {
  const strValue = String(value);

  if (typeof value === 'number' || /^-?\d+$/.test(strValue)) {
    return `_${strValue.replace('-', 'Neg')}`;
  }

  return sanitizeIdentifier(strValue);
};

/**
 * Format a value as a regular (non-interpolated, non-verbatim) C# string literal: used for
 * enum wire values, wire names, and the literal pieces of a path template. Escapes the
 * backslash, the quote and line breaks/tabs, so no spec text can end the literal early.
 */
export const formatCsharpStringLiteral = (value: string): string =>
  `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}"`;
