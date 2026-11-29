import {enumValueToPascalIdentifier, formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier} from './identifiers.js';

/**
 * Collected enum (top-level or inline-synthesized) awaiting emission into Types.cs.
 * `isNumeric` comes from the schema's declared `type`, not the JS typeof of `values` —
 * this stays correct even for a spec with numeric-looking string enum values.
 */
export interface InlineEnum {
  name: string;
  values: (string | number | null)[];
  isNumeric: boolean;
  varNames?: string[];
  description?: string;
  deprecated?: boolean;
}


/** Name of the generated `JsonConverter<T>` for a string enum (takes the already-sanitized enum name). */
export const enumConverterName = (sanitizedEnumName: string): string => `${sanitizedEnumName}JsonConverter`;

/** Pair each non-null enum value with its member identifier; `varNames` takes priority when present. */
const memberName = (value: string | number, index: number, varNames?: string[]): string => {
  if (varNames) return sanitizeIdentifier(varNames[index]!);
  return enumValueToPascalIdentifier(value);
};

/**
 * Generate a real C# `enum` declaration (plus, for string-valued enums, a companion
 * `JsonConverter<T>` wired via `[JsonConverter(typeof(...))]`). Integer enums get
 * explicit member values so they match the spec regardless of declaration order; string
 * enums route their wire value only through the converter, never the underlying int.
 * `null` in the `enum` array is skipped with a warning — C# enums can't hold a null member.
 */
export const generateCsharpEnum = (enumInfo: InlineEnum): string => {
  const {name, values, isNumeric, varNames, description, deprecated} = enumInfo;

  const hasNull = values.includes(null);
  if (hasNull) {
    console.warn(
      `Warning: enum '${name}' contains null, which is not representable as a C# enum member. The null value will be skipped; if the property itself is nullable, it is still typed as '${name}?'.`,
    );
  }
  // Carry each value's index in the ORIGINAL array: `x-enum-varnames` is validated against
  // `values.length` (nulls included), so indexing by position in the filtered list shifts every
  // name after a null onto the wrong member.
  const nonNull = values
    .map((v, originalIndex) => ({v, originalIndex}))
    .filter((e): e is {v: string | number; originalIndex: number} => e.v !== null);

  const jsDoc = formatXmlDoc(description);
  const obsolete = deprecated ? '[Obsolete]\n' : '';

  if (isNumeric) {
    const members = nonNull
      .map(({v, originalIndex}) => `    ${memberName(v, originalIndex, varNames)} = ${v},`)
      .join('\n');
    return `${jsDoc}${obsolete}public enum ${sanitizeIdentifier(name)}\n{\n${members}\n}`;
  }

  const memberNames = nonNull.map(({v, originalIndex}) => memberName(v, originalIndex, varNames));
  const enumName = sanitizeIdentifier(name);
  const converterName = enumConverterName(enumName);

  const enumMembers = memberNames.map((m) => `    ${m},`).join('\n');
  const readCases = nonNull
    .map(({v}, i) => `            ${formatCsharpStringLiteral(String(v))} => ${enumName}.${memberNames[i]},`)
    .join('\n');
  const writeCases = nonNull
    .map(({v}, i) => `        ${enumName}.${memberNames[i]} => ${formatCsharpStringLiteral(String(v))},`)
    .join('\n');

  const enumDecl = `${jsDoc}${obsolete}[JsonConverter(typeof(${converterName}))]\npublic enum ${enumName}\n{\n${enumMembers}\n}`;

  const converterDecl = [
    `public sealed class ${converterName} : JsonConverter<${enumName}>`,
    '{',
    `    public override ${enumName} Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)`,
    '    {',
    '        var value = reader.GetString();',
    '        return value switch',
    '        {',
    readCases,
    `            _ => throw new JsonException($"Unknown ${enumName} value: \\"{value}\\"."),`,
    '        };',
    '    }',
    '',
    '    /// <summary>',
    '    /// The declared wire string for a member. The single member-to-wire mapping: JSON',
    '    /// serialization (<see cref="Write"/>) and query/header/cookie/path serialization both use it.',
    '    /// </summary>',
    `    public static string ToWire(${enumName} value) => value switch`,
    '    {',
    writeCases,
    `        _ => throw new JsonException($"Unknown ${enumName} value: {value}."),`,
    '    };',
    '',
    `    public override void Write(Utf8JsonWriter writer, ${enumName} value, JsonSerializerOptions options) =>`,
    '        writer.WriteStringValue(ToWire(value));',
    '}',
  ].join('\n');

  return `${enumDecl}\n\n${converterDecl}`;
};
