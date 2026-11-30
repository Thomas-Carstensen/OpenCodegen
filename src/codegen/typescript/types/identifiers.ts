import {enumMemberIdentifier} from '../../naming.js';

/**
 * Convert snake_case or kebab-case to camelCase.
 */
export const toCamelCase = (str: string): string => {
  return str.replace(/[-_]([a-z])/g, (_, char) => char.toUpperCase());
};

/**
 * Convert string to PascalCase.
 */
export const toPascalCase = (str: string): string => {
  const camel = toCamelCase(str);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
};

/** Whether a string is a valid JavaScript/TypeScript identifier. */
export const isValidIdentifier = (str: string): boolean => {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(str);
};

/**
 * Words JavaScript forbids as a binding name in strict code, which class bodies and modules always are. A path
 * parameter named `new` or `class` would otherwise be emitted as an argument and fail to parse.
 */
export const JS_RESERVED_WORDS: ReadonlySet<string> = new Set([
  'arguments', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'eval', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

/** Whether a name can be emitted as written where TypeScript expects an identifier: identifier-shaped and not reserved. */
export const isPlainIdentifier = (name: string): boolean => isValidIdentifier(name) && !JS_RESERVED_WORDS.has(name);

/**
 * A spec name emitted as a TypeScript identifier as it is: a generic type parameter from `$dynamicAnchor`, which
 * must match its `$dynamicRef`s exactly and so is not a name the name table owns. Spec text is untrusted, so a name
 * that is not identifier-shaped throws naming `origin` rather than being written into the code.
 */
export const verbatimIdentifier = (name: string, origin: string): string => {
  if (!isValidIdentifier(name)) {
    throw new Error(
      `${origin} ${JSON.stringify(name)} is not a valid TypeScript identifier, so OpenCodegen cannot emit it. ` +
        `Rename it in the OpenAPI spec.`,
    );
  }
  return name;
};

/**
 * A string literal, always quoted: the only path for a spec string into a TypeScript string (enum and `const`
 * values, discriminator literals, wire names, header names, computed keys). `JSON.stringify` escapes every quote,
 * backslash and line break, and a JSON string is a valid JavaScript string. Prettier normalises the quote style on
 * output. Use it inside computed access (`obj["x"]`) too, where `formatPropertyName`'s bare identifier would be a
 * reference to an undeclared variable.
 */
export const quotedKey = (value: string): string => JSON.stringify(value);

/** A property name as declared: bare when it is a valid identifier, otherwise an escaped string literal. */
export const formatPropertyName = (name: string): string => {
  if (isValidIdentifier(name)) {
    return name;
  }
  return quotedKey(name);
};

/**
 * Spec text made safe inside a `/** ... *\/` comment: the only path for a spec string into a TypeScript comment.
 * A `*\/` in the text would end the comment and turn the rest into code, so it is written `*\/`.
 */
export const jsDocText = (text: string): string => text.replace(/\*\//g, '*\\/');

/** Every line break JavaScript recognises, so a multi-line text gets a ` * ` on each of its lines. */
const JS_LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;

/** Spec text as the lines of a JSDoc comment, each made safe by `jsDocText`. */
export const jsDocLines = (text: string): string[] => jsDocText(text).split(JS_LINE_BREAK);

/** Formats a description as a JSDoc comment; empty string if none provided. */
export const formatJsDoc = (description: string | undefined, indent: string = ''): string => {
  if (!description) return '';

  const lines = jsDocLines(description);
  if (lines.length === 1) {
    return `${indent}/** ${lines[0]} */\n`;
  }

  const formatted = lines.map((line) => `${indent} * ${line}`).join('\n');
  return `${indent}/**\n${formatted}\n${indent} */\n`;
};

/** The generated key type of an enum used as a dictionary key (`MeterBillingType` → `MeterBillingTypeKey`). */
export const dictionaryKeyTypeName = (enumTypeName: string): string => `${enumTypeName}Key`;

/**
 * The type of a dictionary keyed by an enum's member names. `Partial` because a dictionary may
 * hold any subset of the members. A named key type rather than `keyof typeof X` inline, since the
 * client files' import collection only sees plain type names.
 */
export const enumKeyedRecordType = (enumTypeName: string, valueType: string): string =>
  `Partial<Record<${dictionaryKeyTypeName(enumTypeName)}, ${valueType}>>`;

/**
 * An enum value's key in a const object or TS enum, by the member rule both languages share (`enumMemberIdentifier`):
 * `active` -> `Active`, `in_progress` -> `InProgress`, `1` -> `_1`, `""` -> `Empty`, `æble` -> `Æble`.
 */
export const enumValueToKey = (value: string | number): string => enumMemberIdentifier(value);

/** Formats an enum value for TypeScript output — strings as escaped string literals, numbers bare. */
export const formatEnumValue = (value: string | number): string => {
  if (typeof value === 'number') {
    return String(value);
  }
  return quotedKey(value);
};
