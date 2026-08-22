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
 * Check if a string is a valid JavaScript/TypeScript identifier.
 * Valid identifiers start with a letter, underscore, or dollar sign,
 * and contain only letters, digits, underscores, or dollar signs.
 */
export const isValidIdentifier = (str: string): boolean => {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(str);
};

/**
 * Format a property name for TypeScript output.
 * Quotes the name if it's not a valid identifier.
 */
export const formatPropertyName = (name: string): string => {
  if (isValidIdentifier(name)) {
    return name;
  }
  // Quote the property name, escaping any single quotes inside
  return `'${name.replace(/'/g, "\\'")}'`;
};

/**
 * Format a description as a JSDoc comment.
 * Returns empty string if no description provided.
 */
export const formatJsDoc = (description: string | undefined, indent: string = ''): string => {
  if (!description) return '';

  const lines = description.split('\n');
  if (lines.length === 1) {
    return `${indent}/** ${description} */\n`;
  }

  const formatted = lines.map((line) => `${indent} * ${line}`).join('\n');
  return `${indent}/**\n${formatted}\n${indent} */\n`;
};

/**
 * Convert enum value to a valid identifier for const object keys.
 * e.g., 'active' -> 'Active', 'in_progress' -> 'InProgress', 1 -> '_1'
 */
export const enumValueToKey = (value: string | number): string => {
  const strValue = String(value);

  // Handle pure numbers - prefix with underscore
  if (typeof value === 'number' || /^-?\d+$/.test(strValue)) {
    return `_${strValue.replace('-', 'Neg')}`;
  }

  // Handle common patterns
  if (/^[a-z_-]+$/i.test(strValue)) {
    return toPascalCase(strValue);
  }

  // For other values (special chars), clean and convert
  const cleaned = strValue.replace(/[^a-zA-Z0-9_]/g, '_');
  if (/^[0-9]/.test(cleaned)) {
    return `_${cleaned}`;
  }
  return toPascalCase(cleaned);
};

/**
 * Format an enum value for TypeScript output.
 * Strings are quoted, numbers are not.
 */
export const formatEnumValue = (value: string | number): string => {
  if (typeof value === 'number') {
    return String(value);
  }
  return `'${value}'`;
};
