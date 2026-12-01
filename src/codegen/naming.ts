import type {OpenAPIV3} from 'openapi-types';
import type {NamingHooks, OperationNameInput} from '../config/schema.js';
import {isNumericSchema, isRef} from '../parser/resolver.js';
import type {DocumentAnalysis} from './document-analysis.js';
import type {GenericsClassification} from './generics.js';
import {
  collectInlineSites,
  compareSites,
  describeSite,
  siteKey,
  type InlineSite,
  type OperationRole,
  type SiteScope,
} from './inline-sites.js';
import {operationKey, operationNameSource, type RawOperation} from './operations.js';

/**
 * Every name the spec gives a generated declaration, settled once per run by `analyseDocument` and read by both
 * generators, so the two languages cannot derive different identifiers or file names from one spec. Each language
 * keeps only a thin layer of its own on top (reserved words, escaping, its own casing of method names).
 */
export interface NameTable {
  /** `components.schemas` key -> the identifier of the type generated for it (`Page«List«Item»»` -> `PageListItem`). */
  schemas: ReadonlyMap<string, string>;
  /** Tag (the `default` stand-in included) -> the names of its client. */
  clients: ReadonlyMap<string, ClientNames>;
  /** `operationKey` -> the operation's base name, before casing and before C#'s `Async`. */
  operations: ReadonlyMap<string, OperationBaseName>;
  /** `operationKey` -> the identifier its inline types are named from (`PostContactPersons`, never with `Async`). */
  operationTypes: ReadonlyMap<string, string>;
  /** `siteKey` of an inline site -> the type name synthesised there (`MeasureType2`, or a deduplicated enum's). */
  inline: ReadonlyMap<string, string>;
  /**
   * An enum's type name -> the companion type the generator declares beside it (TypeScript's `<Enum>Key` for an enum
   * a dictionary is keyed by, C#'s `<Enum>JsonConverter` for a string enum), for each enum that gets one.
   */
  companions: ReadonlyMap<string, string>;
  /** The inline names that took a numeral suffix, in location order, for the one warning `generateCode` prints. */
  suffixed: readonly SuffixedInlineName[];
  /** With C#'s `clientInterfaces`, the interface of every client and the aggregate client; undefined without it. */
  clientInterfaces?: ClientInterfaceNames;
}

/** The names C#'s `clientInterfaces` adds: one interface per tag client, and the aggregate client with its own. */
export interface ClientInterfaceNames {
  /** Tag -> the interface its client implements (`IPetsClient`). */
  interfaces: ReadonlyMap<string, string>;
  /** The client that exposes every tag client (`PetstoreClient`). */
  aggregateClassName: string;
  /** The interface the aggregate client implements (`IPetstoreClient`). */
  aggregateInterfaceName: string;
}

/** An inline type whose name was taken, so it got a numeral suffix. */
export interface SuffixedInlineName {
  /** Where the inline schema sits (`Pet.status`, `GET /reports query parameter 'measureType'`). */
  location: string;
  /** The name it would have had. */
  wanted: string;
  /** The name it got. */
  name: string;
  /** What holds `wanted`. */
  heldBy: string;
}

/** The names of the client generated for one tag. */
export interface ClientNames {
  /** The tag's identifier, before the client suffix (`EnergyReports`). */
  identifier: string;
  /** The client class (`EnergyReportsClient`). */
  className: string;
  /** The acronym-aware kebab-case of `identifier`, which the TypeScript file is named from (`energy-reports`). */
  fileStem: string;
}

/** An operation's name before casing: what the `operationName` hook returned, else its declared operationId. */
export interface OperationBaseName {
  /** Undefined when neither exists, which leaves each language its path-segment fallback. */
  name?: string;
  /** A hook's name is used as it is: the `{Tag}_` prefix of a declared operationId is never stripped from it. */
  fromHook: boolean;
}

/** What the target language's generator declares that the name table must know about, beside the hooks. */
export interface LanguageNaming {
  /** The suffix every client class carries. */
  clientSuffix: string;
  /** The type names the generator declares itself, which no schema, tag or inline type may take. */
  generatedTypeNames: readonly string[];
  /** Whether the language names a union or intersection at an operation's parameter, body or response (TypeScript). */
  nameCompositionsAtOperations: boolean;
  /** The type the language declares beside some enums, named from the enum. */
  enumCompanion: EnumCompanionNaming;
  /** Set when the generator declares client interfaces and an aggregate client (C#'s `clientInterfaces`). */
  clientInterfaces?: ClientInterfaceOptions;
}

/** A type a generator derives from an enum's name and declares beside it, such as C#'s `<Enum>JsonConverter`. */
export interface EnumCompanionNaming {
  /** Which enums get one: every string enum, or every enum a dictionary is keyed by (`x-dictionary-key`). */
  of: 'stringEnums' | 'dictionaryKeyEnums';
  /** What it is, for messages: `converter class`, `key type`. */
  what: string;
  /** Its name, from the enum's type name. */
  name: (enumTypeName: string) => string;
}

/** What `buildNameTable` needs beside the document: the naming hooks, and what the target language declares itself. */
export interface NamingOptions extends NamingHooks, LanguageNaming {}

/** How the aggregate client is named: `aggregateClientName` when set, else `info.title` plus the client suffix. */
export interface ClientInterfaceOptions {
  aggregateClientName?: string;
}

/** The naming options of a run: the hooks picked from a `codegen` config, so no other option travels with them. */
export const namingOptions = (hooks: NamingHooks, language: LanguageNaming): NamingOptions => ({
  operationName: hooks.operationName,
  schemaName: hooks.schemaName,
  tagName: hooks.tagName,
  ...language,
});

/** A word of an identifier: a letter (any script) or decimal digit, then letters, digits and combining marks. */
const WORD = /[\p{L}\p{Nd}][\p{L}\p{Nd}\p{Mn}\p{Mc}]*/gu;

/** A word whose first letter is upper-cased and the rest kept as written (`userDTO` -> `UserDTO`). */
const capitalise = (word: string): string => {
  const [first = '', ...rest] = word;
  return first.toUpperCase() + rest.join('');
};

/**
 * The one identifier rule both languages share: split on anything that is not a letter or digit (letters of every
 * script kept), upper-case each word's first letter keeping its inner casing, and prefix a leading digit with `_`
 * (`Energy reports` -> `EnergyReports`, `v1.0` -> `V10`, `1st` -> `_1st`, `æbler` -> `Æbler`). Its output never
 * holds a `_` other than that prefix, so applying it again changes nothing. Text with no letter or digit cannot be
 * named and throws, naming `origin`, since two such names would otherwise become one.
 */
export const toIdentifier = (text: string, origin: string, remedy = 'Rename it in the OpenAPI spec.'): string => {
  const words = text.normalize('NFC').match(WORD) ?? [];
  if (words.length === 0) {
    throw new Error(
      `Cannot derive an identifier from ${origin} ${JSON.stringify(text)}: it contains no letters or digits. ${remedy}`,
    );
  }
  const identifier = words.map(capitalise).join('');
  return /^\p{Nd}/u.test(identifier) ? `_${identifier}` : identifier;
};

/** Throws as `toIdentifier` does when `text` cannot be made an identifier, for a name a later step cases itself. */
export const validateIdentifier = (text: string, origin: string, remedy?: string): void => {
  toIdentifier(text, origin, remedy);
};

/**
 * The camelCase form of the shared identifier rule, for parameters, arguments and TypeScript methods: the identifier
 * with its first letter lower-cased (`X-Tenant-Id` -> `xTenantId`, `hent_ørred` -> `hentØrred`, `1st` -> `_1st`).
 */
export const toCamelIdentifier = (text: string, origin: string, remedy?: string): string => {
  const identifier = toIdentifier(text, origin, remedy);
  return identifier.charAt(0).toLowerCase() + identifier.slice(1);
};

/**
 * A language's check of a spec name emitted as an identifier as it is, such as a generic type parameter from
 * `$dynamicAnchor`, which must match its `$dynamicRef`s exactly and so is not a name the name table owns. Spec text is
 * untrusted, so a name `isIdentifier` refuses throws naming `origin` rather than being written into the code.
 */
export const verbatimIdentifierOf =
  (language: string, isIdentifier: (name: string) => boolean) =>
  (name: string, origin: string): string => {
    if (!isIdentifier(name)) {
      throw new Error(
        `${origin} ${JSON.stringify(name)} is not a valid ${language} identifier, so OpenCodegen cannot emit it. ` +
          'Rename it in the OpenAPI spec.',
      );
    }
    return name;
  };

/** `wanted` when nothing in `taken` holds it, else the first free `{wanted}{separator}{n}` from 2. */
export const firstFreeName = (wanted: string, taken: {has: (name: string) => boolean}, separator: '' | '_' = ''): string => {
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = `${wanted}${separator}${n}`;
  return name;
};

/**
 * The file-name form of an identifier: kebab-case with acronyms kept whole (`IoTData` -> `iot-data`,
 * `HTTPRequest` -> `http-request`, `UserDTO` -> `user-dto`, `EnergyReportsV2` -> `energy-reports-v2`). A word starts
 * at a capital followed by a lower-case letter, at a run of two or more capitals after a lower-case letter or digit,
 * and at a capital followed by a digit after a lower-case letter. A lone capital inside a word (`IoT`) stays in it.
 */
export const toFileStem = (identifier: string): string =>
  identifier
    .replace(/(?<=[\p{L}\p{Nd}])(?=\p{Lu}\p{Ll})/gu, '-')
    .replace(/(?<=[\p{Ll}\p{Nd}])(?=\p{Lu}\p{Lu}(?!\p{Ll}))/gu, '-')
    .replace(/(?<=\p{Ll})(?=\p{Lu}\p{Nd})/gu, '-')
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd}\p{M}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

/**
 * The member name of an enum value in both languages: a number (or a numeric string) as `_1`, `_Neg1`, `_1_5`, the
 * empty string as `Empty`, and any other value by the shared identifier rule (`in_progress` -> `InProgress`,
 * `æble` -> `Æble`). Two values can take one name (`a b`, `a-b`); `uniqueMemberNames` settles that per enum.
 */
export const enumMemberIdentifier = (value: string | number): string => {
  const text = String(value);
  if (typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(text)) {
    return `_${text.replace('-', 'Neg').replace(/[^A-Za-z0-9]/g, '_')}`;
  }
  if (text === '') return 'Empty';
  return toIdentifier(text, 'the enum value', 'Give the enum member names with `x-enum-varnames`.');
};

/** A member of one declaration (a property, an enum member): its name on the wire, and the identifier it takes. */
export interface MemberName {
  wireName: string;
  name: string;
}

/**
 * The members' identifiers, made unique within their declaration. Members are taken in wire-name order (code units,
 * so no locale decides it) and a member whose identifier an earlier one holds, or one of `reserved`, gets the first
 * free `{name}{separator}{n}` from 2 (`user_id` after `userId` gives `UserId2`). Wire-name order, not declaration
 * order, so reordering a spec renames nothing. Returns the names in the members' order, and the renamed members.
 */
export const uniqueMemberNames = (
  members: readonly MemberName[],
  separator: '' | '_',
  reserved: ReadonlySet<string> = new Set(),
): {names: string[]; renamed: MemberName[]} => {
  const order = members.map((_, i) => i).sort((a, b) => {
    const [x, y] = [members[a]!.wireName, members[b]!.wireName];
    return x === y ? a - b : x < y ? -1 : 1;
  });
  const used = new Set(reserved);
  const names: string[] = members.map((member) => member.name);
  const renamed: MemberName[] = [];
  for (const i of order) {
    const wanted = members[i]!.name;
    const name = firstFreeName(wanted, used, separator);
    used.add(name);
    names[i] = name;
    if (name !== wanted) renamed.push({wireName: members[i]!.wireName, name});
  }
  return {names, renamed};
};

/**
 * The members' identifiers made unique as `uniqueMemberNames` does, with one warning listing the renamed members:
 * `Warning: <what>, so a numeral suffix was added: "a b" -> AB2.`
 */
export const uniqueNamesWithWarning = (
  members: readonly MemberName[],
  separator: '' | '_',
  reserved: ReadonlySet<string>,
  what: string,
): string[] => {
  const {names, renamed} = uniqueMemberNames(members, separator, reserved);
  if (renamed.length > 0) {
    const listed = renamed.map((member) => `${JSON.stringify(member.wireName)} -> ${member.name}`).join(', ');
    console.warn(`Warning: ${what}, so a numeral suffix was added: ${listed}.`);
  }
  return names;
};

/**
 * What an inline type is named under, as a generator passes it down wherever it may synthesise a type: the location
 * the name table knows it by, and the type name its inline types are named from. The generator reads the name
 * settled for `location` plus a property from the table.
 */
export interface InlineScope {
  location: SiteScope;
  /** The type name the scope's inline types are named from (`Pet`, `PostContactPersons`, `AssetData`). */
  name: string;
}

/** The scope of a `components.schemas` entry's properties. */
export const schemaScope = (names: NameTable, key: string): InlineScope => ({
  location: {kind: 'schema', key},
  name: schemaTypeName(names, key),
});

/** The scope of an operation (`Body`, `Response`), or of one of its roles (its parameters of one location, its form fields). */
export const operationScope = (
  names: NameTable,
  op: Pick<RawOperation, 'method' | 'path'>,
  role: OperationRole = {kind: 'operation'},
): InlineScope => {
  const name = names.operationTypes.get(operationKey(op));
  if (name === undefined) throw new Error(`No name was settled for the operation '${operationKey(op)}'. This is an OpenCodegen bug.`);
  return {location: {kind: 'operation', method: op.method, path: op.path, role}, name};
};

/** The type name settled for the inline enum or object at `scope.property`. */
export const inlineTypeName = (names: NameTable, scope: InlineScope, property: string): string => {
  const name = names.inline.get(siteKey(scope.location, property));
  if (name === undefined) {
    throw new Error(`No name was settled for the inline schema at '${scope.name}.${property}'. This is an OpenCodegen bug.`);
  }
  return name;
};

/** The scope of an inline object's own properties: its location, named by the name settled for it. */
export const inlineObjectScope = (names: NameTable, scope: InlineScope, property: string): InlineScope => ({
  location: {kind: 'inline', parent: scope.location, property},
  name: inlineTypeName(names, scope, property),
});

/** The companion type declared beside an enum (see `NameTable.companions`). An enum the table gave none is a codegen bug. */
export const enumCompanionName = (names: NameTable, enumTypeName: string): string => {
  const companion = names.companions.get(enumTypeName);
  if (companion === undefined) throw new Error(`No companion name was settled for the enum '${enumTypeName}'. This is an OpenCodegen bug.`);
  return companion;
};

/** The identifier of the type generated for a `components.schemas` key, which must exist in the document. */
export const schemaTypeName = (names: NameTable, key: string): string => {
  const name = names.schemas.get(key);
  if (name === undefined) {
    throw new Error(`The schema '${key}' is referenced but not defined under components.schemas. Check the $ref for a typo.`);
  }
  return name;
};

/** The names of the client of a tag. A tag the table lacks is a codegen bug. */
export const clientNames = (names: NameTable, tag: string): ClientNames => {
  const client = names.clients.get(tag);
  if (client === undefined) throw new Error(`No client name was settled for the tag '${tag}'. This is an OpenCodegen bug.`);
  return client;
};

/**
 * What holds a type name, for a collision message: a schema, the client class of a tag, and with C#'s
 * `clientInterfaces` also a tag client's interface and the aggregate client and its interface.
 */
interface Holder {
  kind: HolderKind;
  /** The name as the spec (or, for the aggregate, the config or `info.title`) writes it. */
  source: string;
}

type HolderKind = 'schema' | 'tag' | 'tagInterface' | 'aggregate' | 'aggregateInterface';

/** How a message names a holder, and the config entry that renames it. */
interface HolderWording {
  word: string;
  renamedBy: string;
}

const SCHEMA: HolderWording = {word: 'Schema', renamedBy: '`schemaName` hook'};
const TAG: HolderWording = {word: 'Tag', renamedBy: '`tagName` hook'};
const AGGREGATE: HolderWording = {word: 'Aggregate client', renamedBy: '`aggregateClientName` option'};

/** Per holder kind: its wording, and how `taken` describes what it holds. */
const HOLDER_KINDS: Record<HolderKind, HolderWording & {describe: (source: string) => string}> = {
  schema: {...SCHEMA, describe: (source) => `the components.schemas entry '${source}'`},
  tag: {...TAG, describe: (source) => `the client class of the tag '${source}'`},
  tagInterface: {...TAG, describe: (source) => `the client interface of the tag '${source}'`},
  aggregate: {...AGGREGATE, describe: (source) => `the aggregate client '${source}'`},
  aggregateInterface: {...AGGREGATE, describe: (source) => `the interface of the aggregate client '${source}'`},
};

const generatedNameError = (name: string, holder: Holder): Error =>
  new Error(
    `${HOLDER_KINDS[holder.kind].word} '${holder.source}' becomes the type name '${name}', which the generated code declares or relies on. ` +
      `Rename it with the ${HOLDER_KINDS[holder.kind].renamedBy} in the config.`,
  );

const collisionError = (name: string, first: Holder, second: Holder): Error => {
  const [firstKind, secondKind] = [HOLDER_KINDS[first.kind], HOLDER_KINDS[second.kind]];
  const both =
    firstKind.word === secondKind.word
      ? `${firstKind.word}s '${first.source}' and '${second.source}'`
      : `${firstKind.word} '${first.source}' and ${secondKind.word.toLowerCase()} '${second.source}'`;
  const renamedBy = [...new Set([firstKind.renamedBy, secondKind.renamedBy])].join(' or the ');
  return new Error(
    `${both} both become the type name '${name}', so one would replace the other. ` +
      `Rename one of them with the ${renamedBy} in the config.`,
  );
};

/** Calls a naming hook and checks what it returned: a string, or undefined for the default. */
const callHook = <T>(hookName: string, hook: ((input: T) => string | undefined) | undefined, input: T, about: string): string | undefined => {
  if (!hook) return undefined;
  const result: unknown = hook(input);
  if (result === undefined || typeof result === 'string') return result;
  throw new Error(`The \`${hookName}\` hook returned ${JSON.stringify(result)} for ${about}. Return a string, or undefined for the default name.`);
};

/** The base name the hook gives a spec name, or the spec name itself, as an identifier. */
const identifierOf = (
  hookName: 'schemaName' | 'tagName',
  hook: ((input: string) => string | undefined) | undefined,
  specName: string,
  about: string,
): string => {
  const renamed = callHook(hookName, hook, specName, about);
  return renamed === undefined
    ? toIdentifier(specName, about, `Rename it in the OpenAPI spec, or with the \`${hookName}\` hook in the config.`)
    : toIdentifier(renamed, `the \`${hookName}\` hook's name for ${about},`, 'Return a name with a letter or digit.');
};

/** Tags in the order their first operation is declared, the order the client files are generated in. */
const tagsInOrder = (operations: RawOperation[]): string[] => [...new Set(operations.flatMap((op) => op.tags))];

/**
 * The type names claimed so far. A second claim of one name, or a claim of a name the generator declares itself,
 * throws naming both holders and the hook that renames them: the spec author owns those names, so nothing is
 * disambiguated silently.
 */
interface NameClaims {
  claim: (name: string, holder: Holder) => void;
  /** Every claimed and generated name -> what holds it, worded for a message ("the components.schemas entry 'Pet'"). */
  taken: () => Map<string, string>;
}

const createNameClaims = (generatedTypeNames: readonly string[]): NameClaims => {
  const generated = new Set(generatedTypeNames);
  const holders = new Map<string, Holder>();
  return {
    claim: (name, holder) => {
      if (generated.has(name)) throw generatedNameError(name, holder);
      const first = holders.get(name);
      if (first) throw collisionError(name, first, holder);
      holders.set(name, holder);
    },
    taken: () =>
      new Map([
        ...[...generated].map((name): [string, string] => [name, `the generated type '${name}'`]),
        ...[...holders].map(([name, holder]): [string, string] => [name, HOLDER_KINDS[holder.kind].describe(holder.source)]),
      ]),
  };
};

/** Every schema's type name. Concrete generic instantiations are never declared, so they claim no name. */
const settleSchemaNames = (
  doc: OpenAPIV3.Document,
  generics: GenericsClassification,
  options: NamingOptions,
  claims: NameClaims,
): Map<string, string> => {
  const schemas = new Map<string, string>();
  for (const key of Object.keys(doc.components?.schemas ?? {})) {
    const identifier = identifierOf('schemaName', options.schemaName, key, `the schema '${key}'`);
    schemas.set(key, identifier);
    if (!generics.concreteInstantiations.has(key)) claims.claim(identifier, {kind: 'schema', source: key});
  }
  return schemas;
};

/**
 * Every tag's client names. Two tags may still share a file name (`IoTData`, `IOTData`): the generated file set
 * (`generated-files.ts`) refuses that, comparing the file names themselves.
 */
const settleClientNames = (operations: RawOperation[], options: NamingOptions, claims: NameClaims): Map<string, ClientNames> => {
  const clients = new Map<string, ClientNames>();
  for (const tag of tagsInOrder(operations)) {
    const identifier = identifierOf('tagName', options.tagName, tag, `the tag '${tag}'`);
    const className = `${identifier}${options.clientSuffix}`;
    claims.claim(className, {kind: 'tag', source: tag});
    clients.set(tag, {identifier, className, fileStem: toFileStem(identifier)});
  }
  return clients;
};

/**
 * The interface of every client (`I{Client}`) and the aggregate client with its interface. The aggregate is named
 * `aggregateClientName` when set, else the identifier of `info.title` plus the client suffix.
 */
const settleClientInterfaceNames = (
  doc: OpenAPIV3.Document,
  clients: ReadonlyMap<string, ClientNames>,
  options: NamingOptions,
  interfaceOptions: ClientInterfaceOptions,
  claims: NameClaims,
): ClientInterfaceNames => {
  const interfaces = new Map<string, string>();
  for (const [tag, {className}] of clients) {
    interfaces.set(tag, `I${className}`);
    claims.claim(`I${className}`, {kind: 'tagInterface', source: tag});
  }

  const remedy = 'Set `aggregateClientName` in the config.';
  const aggregateClassName =
    interfaceOptions.aggregateClientName === undefined
      ? `${toIdentifier(doc.info?.title ?? '', 'the API title (info.title)', remedy)}${options.clientSuffix}`
      : toIdentifier(interfaceOptions.aggregateClientName, 'the `aggregateClientName`', 'Use a name with a letter or digit.');
  claims.claim(aggregateClassName, {kind: 'aggregate', source: aggregateClassName});
  claims.claim(`I${aggregateClassName}`, {kind: 'aggregateInterface', source: aggregateClassName});
  return {interfaces, aggregateClassName, aggregateInterfaceName: `I${aggregateClassName}`};
};

/** Every operation's base name: the `operationName` hook's, checked to make an identifier, else its operationId. */
const settleOperationNames = (operations: RawOperation[], options: NamingOptions): Map<string, OperationBaseName> => {
  const names = new Map<string, OperationBaseName>();
  for (const op of operations) {
    const key = operationKey(op);
    const input: OperationNameInput = {
      operationId: op.operationId,
      method: op.method.toUpperCase(),
      path: op.path,
      tags: op.untagged ? [] : [...op.tags],
    };
    const renamed = callHook('operationName', options.operationName, input, `the operation '${key}'`);
    if (renamed === undefined) {
      names.set(key, {name: op.operationId, fromHook: false});
      continue;
    }
    validateIdentifier(renamed, `the \`operationName\` hook's name for '${key}',`, 'Return a name with a letter or digit.');
    names.set(key, {name: renamed, fromHook: true});
  }
  return names;
};

/**
 * The identifier every operation's inline types are named from: its base name (the hook's, else the operationId,
 * with no `{Tag}_` stripped, since that is unique document-wide), else its last path segment, else its method and path.
 */
const settleOperationTypeNames = (operations: RawOperation[], operationNames: Map<string, OperationBaseName>): Map<string, string> => {
  const names = new Map<string, string>();
  for (const op of operations) {
    const key = operationKey(op);
    names.set(key, toIdentifier(operationNameSource(op, operationNames.get(key)?.name), `the operation '${key}', named`));
  }
  return names;
};

/** The inline names of a run, and those of them that had to take a suffix. */
interface SettledInlineNames {
  inline: Map<string, string>;
  suffixed: SuffixedInlineName[];
}

/** The type name a scope's inline types are named from: a schema's, an operation's, or an inline object's settled so far. */
const scopeName = (
  scope: SiteScope,
  schemas: ReadonlyMap<string, string>,
  operationTypes: ReadonlyMap<string, string>,
  inline: ReadonlyMap<string, string>,
): string => {
  const name =
    scope.kind === 'schema'
      ? schemas.get(scope.key)
      : scope.kind === 'operation'
        ? operationTypes.get(operationKey(scope))
        : inline.get(siteKey(scope.parent, scope.property));
  if (name === undefined) {
    throw new Error(`No scope name for an inline site under ${JSON.stringify(scope)}. This is an OpenCodegen bug.`);
  }
  return name;
};

/** The enum sites of each signature, in location order: the sites one deduplicated enum is shared by. */
const groupEnumsBySignature = (sorted: InlineSite[]): Map<string, InlineSite[]> => {
  const groups = new Map<string, InlineSite[]>();
  for (const site of sorted) {
    if (site.kind !== 'enum') continue;
    const group = groups.get(site.signature);
    if (group) group.push(site);
    else groups.set(site.signature, [site]);
  }
  return groups;
};

/**
 * The property a shared enum is found under at every location, which it may be named after alone, or `undefined`.
 * Only for an enum shared by several sites, and never for an operation's `Body` or `Response`, which name a role.
 */
const sharedPropertyOf = (group: InlineSite[]): string | undefined => {
  if (group.length < 2) return undefined;
  const property = group[0]!.property;
  const named = group.every((site) => site.property === property && !(site.scope.kind === 'operation' && site.scope.role.kind === 'operation'));
  return named ? property : undefined;
};

/**
 * Names every inline site, in location order, so reordering the spec renames nothing. Any site takes
 * `{scope}{Property}`, or, when a schema, a generated type, an enum companion or an earlier site holds that, the first
 * free `{scope}{Property}{n}` from 2: nobody can rename an inline schema in a third-party spec, so a clash is settled
 * rather than reported. Enums with the same ordered values and member names share one name, their first location's,
 * except that one found under the same property at every location is named after the property alone (`MeasureType`)
 * when that is free, since naming it after one operation misleads at the others. Those are named after every other
 * site, so the property's name yields to a site that wants it as its own. `taken` gains each name, and the companion
 * of an inline enum that gets one.
 */
const settleInlineNames = (
  sites: Map<string, InlineSite>,
  schemas: ReadonlyMap<string, string>,
  operationTypes: ReadonlyMap<string, string>,
  taken: Map<string, string>,
  companions: CompanionClaims,
): SettledInlineNames => {
  const inline = new Map<string, string>();
  const suffixed: SuffixedInlineName[] = [];

  /** The name a site wants from its scope: `{scope}{Property}`. */
  const scopedName = (site: InlineSite): string =>
    toIdentifier(
      `${scopeName(site.scope, schemas, operationTypes, inline)} ${site.property}`,
      `the inline schema at '${describeSite(site.scope, site.property)}', named`,
    );

  /** Claims `wanted`, or the first free name after it, for `site`, with an enum's companion. */
  const claim = (site: InlineSite, wanted: string): string => {
    const location = describeSite(site.scope, site.property);
    const name = firstFreeName(wanted, taken);
    if (name !== wanted) suffixed.push({location, wanted, name, heldBy: taken.get(wanted)!});
    taken.set(name, `the inline ${site.kind} at '${location}'`);
    if (site.kind === 'enum' && companions.isStringEnumCompanion && !site.numeric) companions.claim(name, name, taken);
    return name;
  };

  const nameAll = (group: InlineSite[], name: string): void => {
    for (const site of group) inline.set(siteKey(site.scope, site.property), name);
  };

  // A parent sorts before its children, so an enclosing object is always named before what it holds.
  const sorted = [...sites.values()].sort(compareSites);
  const enumGroups = groupEnumsBySignature(sorted);
  const namedByProperty: {group: InlineSite[]; property: string}[] = [];
  for (const site of sorted) {
    const group = site.kind === 'enum' ? enumGroups.get(site.signature)! : [site];
    if (group[0] !== site) continue;
    const property = sharedPropertyOf(group);
    if (property !== undefined) namedByProperty.push({group, property});
    else nameAll(group, claim(site, scopedName(site)));
  }

  for (const {group, property} of namedByProperty) {
    const first = group[0]!;
    const own = toIdentifier(property, `the inline enum at '${describeSite(first.scope, first.property)}', named`);
    nameAll(group, claim(first, taken.has(own) ? scopedName(first) : own));
  }
  return {inline, suffixed};
};

/** The enum companions settled so far, and how to settle one more. */
interface CompanionClaims {
  companions: Map<string, string>;
  /** Whether every string enum gets a companion (C#'s converters); otherwise only dictionary-key enums do. */
  isStringEnumCompanion: boolean;
  /**
   * Settles the companion of the enum `enumTypeName` (named `source` in messages) and adds it to `taken`. Something
   * already holding its name stops generation naming both, since the schema or tag that holds it can be renamed.
   */
  claim: (enumTypeName: string, source: string, taken: Map<string, string>) => void;
}

const createCompanionClaims = (naming: EnumCompanionNaming): CompanionClaims => {
  const companions = new Map<string, string>();
  return {
    companions,
    isStringEnumCompanion: naming.of === 'stringEnums',
    claim: (enumTypeName, source, taken) => {
      const companion = naming.name(enumTypeName);
      const holder = taken.get(companion);
      if (holder !== undefined) {
        throw new Error(
          `Enum '${source}' gets the generated ${naming.what} '${companion}', which collides with ${holder}. ` +
            'Rename one of them with the `schemaName` or `tagName` hook in the config.',
        );
      }
      companions.set(enumTypeName, companion);
      taken.set(companion, `the ${naming.what} of the enum '${enumTypeName}'`);
    },
  };
};

/**
 * The companion of every component enum that gets one: each string enum, or each enum a dictionary is keyed by,
 * as the language says. Settled before the inline names, which then take a suffix rather than a companion's name.
 */
const settleComponentCompanions = (
  doc: OpenAPIV3.Document,
  sources: NameTableSources,
  schemas: ReadonlyMap<string, string>,
  companions: CompanionClaims,
  taken: Map<string, string>,
): void => {
  const {generics, dictionaryKeys} = sources;
  for (const [key, schema] of Object.entries(doc.components?.schemas ?? {})) {
    if (isRef(schema) || !Array.isArray(schema.enum)) continue;
    if (generics.concreteInstantiations.has(key) || generics.genericTemplates.has(key)) continue;
    const gets = companions.isStringEnumCompanion ? !isNumericSchema(schema) : dictionaryKeys.has(key);
    if (gets) companions.claim(schemas.get(key)!, key, taken);
  }
};

/** What the name table is settled from beside the document: the parts of the document analysis read before it. */
export type NameTableSources = Pick<DocumentAnalysis, 'operations' | 'generics' | 'mergedProperties' | 'dictionaryKeys'>;

/**
 * Settles every name of a run: schema identifiers, client names per tag, operation base names after the hooks, the
 * name of every inline type either generator synthesises, and the companion of every enum that gets one.
 */
export const buildNameTable = (doc: OpenAPIV3.Document, sources: NameTableSources, options: NamingOptions): NameTable => {
  const {operations, generics, mergedProperties} = sources;
  const claims = createNameClaims(options.generatedTypeNames);
  const schemas = settleSchemaNames(doc, generics, options, claims);
  const clients = settleClientNames(operations, options, claims);
  const clientInterfaces = options.clientInterfaces && settleClientInterfaceNames(doc, clients, options, options.clientInterfaces, claims);
  const operationNames = settleOperationNames(operations, options);
  const operationTypes = settleOperationTypeNames(operations, operationNames);

  const taken = claims.taken();
  const companions = createCompanionClaims(options.enumCompanion);
  settleComponentCompanions(doc, sources, schemas, companions, taken);
  const sites = collectInlineSites(doc, operations, generics, mergedProperties, options.nameCompositionsAtOperations);
  const {inline, suffixed} = settleInlineNames(sites, schemas, operationTypes, taken, companions);
  return {
    schemas,
    clients,
    operations: operationNames,
    operationTypes,
    inline,
    suffixed,
    companions: companions.companions,
    clientInterfaces,
  };
};

/**
 * Strips a leading `<tag>_` (compared case-insensitively) from an operationId. NSwag and ASP.NET controllers name
 * operations `{Controller}_{Action}` so the ids stay unique document-wide, but inside the `{Controller}Client` the
 * prefix only repeats the class name. Nothing is stripped when nothing non-empty would remain.
 */
export const stripTagPrefix = (operationId: string, tag: string): string => {
  const prefixLength = tag.length + 1;
  if (operationId.length <= prefixLength) return operationId;
  const remainder = operationId.slice(prefixLength);
  // A remainder starting with a digit (`Reports_2024Summary`) or holding no letter or digit at all (`Pets__`) is no
  // method name; the full id is (`reports2024Summary`, `pets`).
  if (/^\p{Nd}/u.test(remainder) || !/[\p{L}\p{Nd}]/u.test(remainder)) return operationId;
  return operationId.slice(0, prefixLength).toLowerCase() === `${tag}_`.toLowerCase() ? remainder : operationId;
};

/** The operation fields its base name is read by. */
type NamedRawOperation = Pick<RawOperation, 'method' | 'path' | 'operationId' | 'untagged'>;

/**
 * An operation's base name, language-neutral and not yet cased: the `operationName` hook's, else the declared
 * operationId. Inside the client of `tag` a declared operationId loses its `{Tag}_` prefix. An untagged operation
 * lives in the default client, which is not named after a tag, so nothing is stripped from it.
 */
export const operationBaseName = (names: NameTable, op: NamedRawOperation, tag?: string): string | undefined => {
  const settled = names.operations.get(operationKey(op));
  if (settled === undefined) throw new Error(`No name was settled for the operation '${operationKey(op)}'. This is an OpenCodegen bug.`);
  if (settled.fromHook || settled.name === undefined || tag === undefined || op.untagged) return settled.name;
  return stripTagPrefix(settled.name, tag);
};

/**
 * The method names of one client's operations, in order: the name `resolveName` gives each operation's base name
 * in this client, except where stripping the `{Tag}_` prefix is what causes a clash. A stripped name that is a
 * member of the generated base class (`Messages_Send` would hide C#'s `SendAsync`), or that two operations of the
 * client share (`Pets_Get` and `Get`), falls back to the full name. Stripping is a convenience and never turns a
 * working spec into a failing one; a clash the full names have too is left for `assertUniqueMethodNames` to report.
 */
export const methodNamesForTag = <T extends NamedRawOperation>(
  ops: T[],
  tag: string,
  names: NameTable,
  resolveName: (op: T, baseName: string | undefined) => string,
  baseMembers: ReadonlySet<string>,
): string[] => {
  const full = ops.map((op) => resolveName(op, operationBaseName(names, op)));
  const methodNames = ops.map((op, i) => {
    const name = resolveName(op, operationBaseName(names, op, tag));
    return baseMembers.has(name) ? full[i]! : name;
  });
  // A fallback can clash with another operation's stripped name (`Pets_List` -> `petsList` next to `Pets_PetsList`),
  // so repeat until stable. Each operation falls back at most once, so this ends.
  for (let changed = true; changed; ) {
    changed = false;
    const uses = new Map<string, number>();
    for (const name of methodNames) uses.set(name, (uses.get(name) ?? 0) + 1);
    methodNames.forEach((name, i) => {
      if (uses.get(name)! > 1 && name !== full[i]) {
        methodNames[i] = full[i]!;
        changed = true;
      }
    });
  }
  return methodNames;
};
