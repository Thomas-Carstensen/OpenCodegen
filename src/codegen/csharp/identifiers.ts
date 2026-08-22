/**
 * PascalCase conversion, identifier sanitization, reserved-keyword escaping, and XML
 * doc formatting for generated C# source.
 *
 * The word-splitting approach is ported from src/codegen/typescript/types/identifiers.ts
 * (the reference behavior for member-name sanitization), generalized to a PascalCase-only
 * variant: C# properties/types/enum members are always PascalCase (the TS `propertyNameStyle`
 * knob dissolves for C#), so there is no separate camelCase path to preserve here.
 */

/**
 * C# reserved keywords (case-sensitive; all lowercase). A generated identifier that
 * collides with one of these must be escaped with a leading `@` (verbatim identifier).
 * Contextual keywords (`var`, `async`, `partial`, ...) are deliberately excluded — they
 * remain legal identifiers in C#.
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
 * directly from `$dynamicAnchor`) rather than run through `toPascalCase` — a
 * PascalCased identifier can never collide with a keyword (they are all lowercase),
 * so this is a no-op in that path but still applied defensively.
 */
export const escapeReservedKeyword = (name: string): string => (RESERVED_KEYWORDS.has(name) ? `@${name}` : name);

/**
 * Convert an arbitrary OpenAPI wire name (snake_case, kebab-case, space-separated,
 * `@`-prefixed, leading digits, already-PascalCase, ...) into a valid PascalCase C#
 * identifier.
 *
 * Splits on runs of letters/digits (anything else — spaces, `@`, `-`, `_`, ...  — is a
 * separator and is dropped), capitalizes the first character of each run, and joins.
 * Internal casing within a run is preserved (so "PagedResult" and "userId" round-trip
 * as "PagedResult" / "UserId", not "Pagedresult" / "Userid"). A result that would start
 * with a digit gets an underscore prefix (still a valid C# identifier).
 */
export const toPascalCase = (str: string): string => {
  const words = str.match(/[A-Za-z0-9]+/g) ?? [];
  // No implicit defaults in generated output: a name with nothing to build an identifier
  // from used to collapse to a bare `_`, so two such names silently became one C# member.
  // Naming the offending wire name at codegen time beats a duplicate-member error in the
  // consumer's build.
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
 * the parameter/local-variable naming convention, as opposed to `sanitizeIdentifier`'s
 * PascalCase (types/members). Built on the same word-splitting as `toPascalCase`,
 * lowercasing only the leading character (a leading `_` from a digit-prefixed result
 * stays as-is — `_123` has no letter to lowercase).
 */
export const toParamName = (str: string): string => {
  const pascal = toPascalCase(str);
  const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  return escapeReservedKeyword(camel);
};

/**
 * Escape the characters that are structurally significant inside an XML doc comment
 * (`&`, `<`, `>`). Without this, a description mentioning a generic type
 * (`ApiException<TError>`) or a comparison produces malformed XML that `csc` flags
 * with a CS1570 warning — a real compile-warning-free violation, not a style nit.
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
 * Convert an enum value to a PascalCase C# member identifier.
 * Mirrors the TS generator's `enumValueToKey`: numbers get an underscore prefix,
 * alphabetic/underscore/dash values are PascalCased, and anything else has its
 * non-identifier characters stripped/replaced before PascalCasing.
 */
export const enumValueToPascalIdentifier = (value: string | number): string => {
  const strValue = String(value);

  if (typeof value === 'number' || /^-?\d+$/.test(strValue)) {
    return `_${strValue.replace('-', 'Neg')}`;
  }

  return sanitizeIdentifier(strValue);
};

/**
 * Format an enum's numeric or string literal value for use as an attribute argument
 * or converter-map value in generated C# source.
 */
export const formatCsharpStringLiteral = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
