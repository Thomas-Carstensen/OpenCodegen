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

/**
 * Convert a tag or name to kebab-case for file names: word boundaries come from case
 * changes as well as separators, so `AuditLog` → `audit-log` and `HTTPServer` → `http-server`.
 */
export const toKebabCase = (str: string): string =>
  str
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Whether a string is a valid JavaScript/TypeScript identifier. */
export const isValidIdentifier = (str: string): boolean => {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(str);
};

/** Quotes a property name if it isn't a valid identifier. */
export const formatPropertyName = (name: string): string => {
  if (isValidIdentifier(name)) {
    return name;
  }
  return `'${name.replace(/'/g, "\\'")}'`;
};

/**
 * A string-literal key, always quoted. Use inside computed access (`obj["x"]`) and wherever a
 * wire name must survive verbatim — unlike `formatPropertyName`, which leaves an
 * identifier-shaped name bare. Bare is right when declaring a property, but inside `[...]` it
 * is a reference to an undeclared variable. Prettier normalises the quote style on output.
 */
export const quotedKey = (name: string): string => JSON.stringify(name);

/** Formats a description as a JSDoc comment; empty string if none provided. */
export const formatJsDoc = (description: string | undefined, indent: string = ''): string => {
  if (!description) return '';

  const lines = description.split('\n');
  if (lines.length === 1) {
    return `${indent}/** ${description} */\n`;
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
 * Convert enum value to a valid identifier for const object keys.
 * e.g., 'active' -> 'Active', 'in_progress' -> 'InProgress', 1 -> '_1'
 */
export const enumValueToKey = (value: string | number): string => {
  const strValue = String(value);

  if (typeof value === 'number' || /^-?\d+$/.test(strValue)) {
    return `_${strValue.replace('-', 'Neg')}`;
  }

  if (/^[a-z_-]+$/i.test(strValue)) {
    return toPascalCase(strValue);
  }

  const cleaned = strValue.replace(/[^a-zA-Z0-9_]/g, '_');
  if (/^[0-9]/.test(cleaned)) {
    return `_${cleaned}`;
  }
  return toPascalCase(cleaned);
};

/** Formats an enum value for TypeScript output — strings quoted, numbers not. */
export const formatEnumValue = (value: string | number): string => {
  if (typeof value === 'number') {
    return String(value);
  }
  return `'${value}'`;
};
