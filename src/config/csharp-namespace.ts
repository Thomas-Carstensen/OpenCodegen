/**
 * C# reserved keywords (case-sensitive, all lowercase) requiring a leading `@` escape.
 * Contextual keywords (`var`, `async`, `partial`, ...) are excluded — they remain legal
 * identifiers in C#.
 */
export const RESERVED_CSHARP_KEYWORDS = new Set([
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

// A C# identifier: a letter or underscore, then letters, digits, connectors, combining marks and formatting characters.
const CSHARP_IDENTIFIER = /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}\p{Cf}]*$/u;

/** Whether a name is a legal C# identifier that needs no `@` escape: identifier-shaped and not a reserved keyword. */
export const isPlainCsharpIdentifier = (name: string): boolean =>
  CSHARP_IDENTIFIER.test(name) && !RESERVED_CSHARP_KEYWORDS.has(name);

/** Whether a name is identifier-shaped in C#, keywords included (they are legal once `@`-escaped). */
export const isCsharpIdentifierShape = (name: string): boolean => CSHARP_IDENTIFIER.test(name);

/**
 * The first segment of a dotted namespace that is not a legal, unescaped C# identifier, or undefined when the
 * namespace is legal. Lives with the config, which validates it, so `config/` never imports from `codegen/`;
 * the C# generator takes its keyword set and identifier rule from here.
 */
export const findIllegalNamespaceSegment = (namespace: string): string | undefined =>
  namespace.split('.').find((segment) => !isPlainCsharpIdentifier(segment));
