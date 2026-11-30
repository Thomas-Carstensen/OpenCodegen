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

/** A member of a string enum: its C# name and the wire string it stands for. */
interface StringMember {
  name: string;
  wire: string;
}

const JSON_EXCEPTION = 'global::System.Text.Json.JsonException';

/**
 * The name of an open enum's member for values the spec does not list: `Unknown`, or `UnknownValue` (then
 * `UnknownValue2`, ...) when a declared member already holds it.
 */
const unknownMemberName = (memberNames: string[]): string => {
  const taken = new Set(memberNames);
  if (!taken.has('Unknown')) return 'Unknown';
  let candidate = 'UnknownValue';
  for (let n = 2; taken.has(candidate); n++) candidate = `UnknownValue${n}`;
  return candidate;
};

/**
 * The members a case-insensitive read may fall back to: those whose wire value no other member's matches ignoring
 * case. For `d` and `D` neither qualifies, since `"d"` read case-insensitively would match both. Compared through
 * upper case, as `StringComparison.OrdinalIgnoreCase` compares.
 */
const caseInsensitivelyUnique = (members: StringMember[]): StringMember[] => {
  const counts = new Map<string, number>();
  for (const {wire} of members) counts.set(wire.toUpperCase(), (counts.get(wire.toUpperCase()) ?? 0) + 1);
  return members.filter(({wire}) => counts.get(wire.toUpperCase()) === 1);
};

/**
 * The converter's `Read`: a string token only, matched exactly first, then case-insensitively where that match is
 * unique (`District_Heating` reads as `DISTRICT_HEATING`), then the open enum's unknown member or a `JsonException`.
 */
const readMethodLines = (enumName: string, members: StringMember[], unknownMember: string | null): string[] => {
  const literal = formatCsharpStringLiteral;
  const fallback = unknownMember
    ? `${enumName}.${unknownMember}`
    : `throw new ${JSON_EXCEPTION}($"Unknown ${enumName} value: \\"{value}\\".")`;
  return [
    `    public override ${enumName} Read(ref global::System.Text.Json.Utf8JsonReader reader, global::System.Type typeToConvert, global::System.Text.Json.JsonSerializerOptions options)`,
    '    {',
    '        if (reader.TokenType != global::System.Text.Json.JsonTokenType.String)',
    '        {',
    `            throw new ${JSON_EXCEPTION}($"Expected a string for ${enumName}, got {reader.TokenType}.");`,
    '        }',
    '        var value = reader.GetString();',
    '        return value switch',
    '        {',
    ...members.map(({name, wire}) => `            ${literal(wire)} => ${enumName}.${name},`),
    ...caseInsensitivelyUnique(members).map(
      ({name, wire}) => `            _ when string.Equals(value, ${literal(wire)}, global::System.StringComparison.OrdinalIgnoreCase) => ${enumName}.${name},`,
    ),
    `            _ => ${fallback},`,
    '        };',
    '    }',
  ];
};

/** The string enum's declaration: `[EnumMember]` with the wire value on each declared member, for code reading it by reflection. */
const stringEnumDeclaration = (
  header: string,
  enumName: string,
  members: StringMember[],
  unknownMember: string | null,
): string => {
  const declared = members.map(
    ({name, wire}) => `    [global::System.Runtime.Serialization.EnumMember(Value = ${formatCsharpStringLiteral(wire)})]\n    ${name},`,
  );
  // The unknown member stands for no wire value, so it carries no `[EnumMember]`.
  const unknown = unknownMember ? [`    /// <summary>A value the OpenAPI spec does not list.</summary>\n    ${unknownMember},`] : [];
  const converter = enumConverterName(enumName);
  return `${header}[global::System.Text.Json.Serialization.JsonConverter(typeof(${converter}))]\npublic enum ${enumName}\n{\n${[...declared, ...unknown].join('\n')}\n}`;
};

/** The string enum's converter: `Read`, then `ToWire`, the one member-to-wire map, which `Write` and parameters share. */
const stringEnumConverter = (enumName: string, members: StringMember[], unknownMember: string | null): string => {
  const unknownWire = unknownMember
    ? [`        ${enumName}.${unknownMember} => throw new ${JSON_EXCEPTION}("${enumName}.${unknownMember} stands for a value the spec does not list, so it has no wire value."),`]
    : [];
  return [
    `public sealed class ${enumConverterName(enumName)} : global::System.Text.Json.Serialization.JsonConverter<${enumName}>`,
    '{',
    ...readMethodLines(enumName, members, unknownMember),
    '',
    '    /// <summary>',
    '    /// The declared wire string for a member. The single member-to-wire mapping: JSON',
    '    /// serialization (<see cref="Write"/>) and query/header/cookie/path serialization both use it.',
    '    /// </summary>',
    `    public static string ToWire(${enumName} value) => value switch`,
    '    {',
    ...members.map(({name, wire}) => `        ${enumName}.${name} => ${formatCsharpStringLiteral(wire)},`),
    ...unknownWire,
    `        _ => throw new ${JSON_EXCEPTION}($"Unknown ${enumName} value: {value}."),`,
    '    };',
    '',
    `    public override void Write(global::System.Text.Json.Utf8JsonWriter writer, ${enumName} value, global::System.Text.Json.JsonSerializerOptions options) =>`,
    '        writer.WriteStringValue(ToWire(value));',
    '}',
  ].join('\n');
};

/**
 * Generate a real C# `enum` declaration (plus, for string-valued enums, a companion
 * `JsonConverter<T>` wired via `[JsonConverter(typeof(...))]`). Integer enums get
 * explicit member values so they match the spec regardless of declaration order; string
 * enums route their wire value only through the converter, never the underlying int.
 * `null` in the `enum` array is skipped with a warning — C# enums can't hold a null member.
 *
 * @param openEnums - Whether a string enum gets a member that values the spec does not list read as.
 */
export const generateCsharpEnum = (enumInfo: InlineEnum, openEnums: boolean): string => {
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

  const header = formatXmlDoc(description) + (deprecated ? '[global::System.Obsolete]\n' : '');
  const names = memberNames(enumName, nonNull, varNames);

  if (isNumeric) {
    const members = nonNull.map(({v}, i) => `    ${names[i]} = ${v},`).join('\n');
    return `${header}public enum ${enumName}\n{\n${members}\n}`;
  }

  const members = nonNull.map(({v}, i) => ({name: names[i]!, wire: String(v)}));
  const unknownMember = openEnums ? unknownMemberName(names) : null;
  return `${stringEnumDeclaration(header, enumName, members, unknownMember)}\n\n${stringEnumConverter(enumName, members, unknownMember)}`;
};
