import {enumValueToPascalIdentifier, formatCsharpStringLiteral, formatXmlDoc, sanitizeIdentifier} from './identifiers.js';

/**
 * Collected enum (top-level or inline-synthesized) awaiting emission into Types.cs.
 * `isNumeric` comes from the OpenAPI schema's declared `type` (`integer`/`number`), not
 * from sniffing the JS typeof of `values` — the two normally agree, but trusting the
 * declared type keeps this robust against a spec that declares numeric-looking string
 * enum values.
 */
export interface InlineEnum {
  name: string;
  values: (string | number | null)[];
  isNumeric: boolean;
  varNames?: string[];
  description?: string;
  deprecated?: boolean;
}


/**
 * Pair each non-null enum value with its member identifier. varNames (when present)
 * take priority; otherwise the identifier is derived from the value itself.
 */
const memberName = (value: string | number, index: number, varNames?: string[]): string => {
  if (varNames) return sanitizeIdentifier(varNames[index]!);
  return enumValueToPascalIdentifier(value);
};

/**
 * Generate a real C# `enum` declaration (plus, for string-valued enums, a companion
 * `JsonConverter<T>` class wired via `[JsonConverter(typeof(...))]` on the enum itself).
 *
 * Integer enums get explicit member values (`Active = 1`) so the emitted enum matches
 * the spec's declared values regardless of declaration order. String enums get
 * implicit sequential values — the real wire value only ever flows through the
 * generated converter, never through the enum's underlying int.
 *
 * `null` in the `enum` array is skipped with a warning: a real C# `enum` cannot hold a
 * null member (nullability of the *property* is handled separately, at the property
 * level, via the standard nullable-schema rules).
 */
export const generateCsharpEnum = (enumInfo: InlineEnum): string => {
  const {name, values, isNumeric, varNames, description, deprecated} = enumInfo;

  const hasNull = values.includes(null);
  if (hasNull) {
    console.warn(
      `Warning: enum '${name}' contains null, which is not representable as a C# enum member. The null value will be skipped; if the property itself is nullable, it is still typed as '${name}?'.`,
    );
  }
  const nonNull = values.filter((v): v is string | number => v !== null);

  const jsDoc = formatXmlDoc(description);
  const obsolete = deprecated ? '[Obsolete]\n' : '';

  if (isNumeric) {
    const members = nonNull
      .map((v, i) => `    ${memberName(v, i, varNames)} = ${v},`)
      .join('\n');
    return `${jsDoc}${obsolete}public enum ${sanitizeIdentifier(name)}\n{\n${members}\n}`;
  }

  const memberNames = nonNull.map((v, i) => memberName(v, i, varNames));
  const enumName = sanitizeIdentifier(name);
  const converterName = `${enumName}JsonConverter`;

  const enumMembers = memberNames.map((m) => `    ${m},`).join('\n');
  const readCases = nonNull
    .map((v, i) => `            ${formatCsharpStringLiteral(String(v))} => ${enumName}.${memberNames[i]},`)
    .join('\n');
  const writeCases = nonNull
    .map((v, i) => `            ${enumName}.${memberNames[i]} => ${formatCsharpStringLiteral(String(v))},`)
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
    `    public override void Write(Utf8JsonWriter writer, ${enumName} value, JsonSerializerOptions options)`,
    '    {',
    '        writer.WriteStringValue(value switch',
    '        {',
    writeCases,
    `            _ => throw new JsonException($"Unknown ${enumName} value: {value}."),`,
    '        });',
    '    }',
    '}',
  ].join('\n');

  return `${enumDecl}\n\n${converterDecl}`;
};
