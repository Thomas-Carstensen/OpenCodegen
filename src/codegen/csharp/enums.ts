import {isPlainCsharpIdentifier} from '../../config/csharp-namespace.js';
import {assertEnumVarNamesAreIdentifiers} from '../schema-extensions.js';
import {enumValueToPascalIdentifier, formatCsharpStringLiteral, formatXmlDoc} from './identifiers.js';
import {uniqueMemberNames} from '../naming.js';

/**
 * Collected enum (top-level or inline-synthesized) awaiting emission into Types.cs.
 * `isNumeric` comes from the schema's declared `type`, not the JS typeof of `values` —
 * this stays correct even for a spec with numeric-looking string enum values.
 */
export interface InlineEnum {
  /** The C# type name, as emitted: a schema's settled name, or the synthesized name of an inline enum. */
  name: string;
  values: (string | number | null)[];
  isNumeric: boolean;
  varNames?: string[];
  description?: string;
  deprecated?: boolean;
}


/** Name of the generated `JsonConverter<T>` for a string enum (takes the already-sanitized enum name). */
export const enumConverterName = (sanitizedEnumName: string): string => `${sanitizedEnumName}JsonConverter`;

/**
 * The member name of each non-null value, in order. `varNames` takes priority when present and is used as written,
 * since `generateCsharpEnum` has checked every entry is a plain C# identifier. Otherwise each value is named by the
 * shared rule, and two values that become one name (`a b`, `a-b`) are told apart with a numeral suffix, with a warning.
 */
const memberNames = (enumName: string, entries: {v: string | number; originalIndex: number}[], varNames?: string[]): string[] => {
  if (varNames) return entries.map(({originalIndex}) => varNames[originalIndex]!);
  const {names, renamed} = uniqueMemberNames(
    entries.map(({v}) => ({wireName: String(v), name: enumValueToPascalIdentifier(v)})),
    '',
    new Set([enumName]),
  );
  if (renamed.length > 0) {
    const listed = renamed.map((member) => `${JSON.stringify(member.wireName)} -> ${member.name}`).join(', ');
    console.warn(`Warning: values of enum '${enumName}' become the same C# member name, so a numeral suffix was added: ${listed}.`);
  }
  return names;
};

/**
 * Generate a real C# `enum` declaration (plus, for string-valued enums, a companion
 * `JsonConverter<T>` wired via `[JsonConverter(typeof(...))]`). Integer enums get
 * explicit member values so they match the spec regardless of declaration order; string
 * enums route their wire value only through the converter, never the underlying int.
 * `null` in the `enum` array is skipped with a warning — C# enums can't hold a null member.
 */
export const generateCsharpEnum = (enumInfo: InlineEnum): string => {
  const {name: enumName, values, isNumeric, varNames, description, deprecated} = enumInfo;
  if (varNames) assertEnumVarNamesAreIdentifiers(varNames, enumName, 'C#', isPlainCsharpIdentifier);

  const hasNull = values.includes(null);
  if (hasNull) {
    console.warn(
      `Warning: enum '${enumName}' contains null, which is not representable as a C# enum member. The null value will be skipped; if the property itself is nullable, it is still typed as '${enumName}?'.`,
    );
  }
  // Carry each value's index in the ORIGINAL array: `x-enum-varnames` is validated against
  // `values.length` (nulls included), so indexing by position in the filtered list shifts every
  // name after a null onto the wrong member.
  const nonNull = values
    .map((v, originalIndex) => ({v, originalIndex}))
    .filter((e): e is {v: string | number; originalIndex: number} => e.v !== null);

  const jsDoc = formatXmlDoc(description);
  const obsolete = deprecated ? '[global::System.Obsolete]\n' : '';
  const names = memberNames(enumName, nonNull, varNames);

  if (isNumeric) {
    const members = nonNull.map(({v}, i) => `    ${names[i]} = ${v},`).join('\n');
    return `${jsDoc}${obsolete}public enum ${enumName}\n{\n${members}\n}`;
  }

  const converterName = enumConverterName(enumName);

  const enumMembers = names.map((m) => `    ${m},`).join('\n');
  const readCases = nonNull
    .map(({v}, i) => `            ${formatCsharpStringLiteral(String(v))} => ${enumName}.${names[i]},`)
    .join('\n');
  const writeCases = nonNull
    .map(({v}, i) => `        ${enumName}.${names[i]} => ${formatCsharpStringLiteral(String(v))},`)
    .join('\n');

  const enumDecl = `${jsDoc}${obsolete}[global::System.Text.Json.Serialization.JsonConverter(typeof(${converterName}))]\npublic enum ${enumName}\n{\n${enumMembers}\n}`;

  const converterDecl = [
    `public sealed class ${converterName} : global::System.Text.Json.Serialization.JsonConverter<${enumName}>`,
    '{',
    `    public override ${enumName} Read(ref global::System.Text.Json.Utf8JsonReader reader, global::System.Type typeToConvert, global::System.Text.Json.JsonSerializerOptions options)`,
    '    {',
    '        var value = reader.GetString();',
    '        return value switch',
    '        {',
    readCases,
    `            _ => throw new global::System.Text.Json.JsonException($"Unknown ${enumName} value: \\"{value}\\"."),`,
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
    `        _ => throw new global::System.Text.Json.JsonException($"Unknown ${enumName} value: {value}."),`,
    '    };',
    '',
    `    public override void Write(global::System.Text.Json.Utf8JsonWriter writer, ${enumName} value, global::System.Text.Json.JsonSerializerOptions options) =>`,
    '        writer.WriteStringValue(ToWire(value));',
    '}',
  ].join('\n');

  return `${enumDecl}\n\n${converterDecl}`;
};
