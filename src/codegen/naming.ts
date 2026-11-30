import type {OpenAPIV3} from 'openapi-types';
import type {NamingHooks, OperationNameInput} from '../config/schema.js';
import type {GenericsClassification} from './generics.js';
import {collectInlineSites, compareSitePaths, operationScopePath, schemaScopePath, sitePathKey, type InlineSite} from './inline-sites.js';
import {lastPathSegment, templateFallbackName, type RawOperation} from './operations.js';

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
  /** `sitePathKey` of an inline site -> the type name synthesised there (`MeasureType2`, or a deduplicated enum's). */
  inline: ReadonlyMap<string, string>;
  /** The inline names that took a numeral suffix, in location order, for the one warning `generateCode` prints. */
  suffixed: readonly SuffixedInlineName[];
  /**
   * Every type name settled here, inline ones included -> what holds it, worded for an error message ("the
   * components.schemas entry 'Pet'"). A name a generator derives later (a dictionary key type) is checked against it.
   */
  taken: ReadonlyMap<string, string>;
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

/**
 * What `buildNameTable` needs beside the document: the naming hooks, the suffix every client class carries, and the
 * type names the target language's generator declares itself, which no schema, tag or inline type may take.
 */
export interface NamingOptions extends NamingHooks {
  clientSuffix: string;
  generatedTypeNames: readonly string[];
  /** Set when the generator declares client interfaces and an aggregate client (C#'s `clientInterfaces`). */
  clientInterfaces?: ClientInterfaceOptions;
}

/** How the aggregate client is named: `aggregateClientName` when set, else `info.title` plus the client suffix. */
export interface ClientInterfaceOptions {
  aggregateClientName?: string;
}

/** The naming options of a run, picked from a `codegen` config so no other option travels with them. */
export const namingOptions = (
  hooks: NamingHooks,
  clientSuffix: string,
  generatedTypeNames: readonly string[],
  clientInterfaces?: ClientInterfaceOptions,
): NamingOptions => ({
  operationName: hooks.operationName,
  schemaName: hooks.schemaName,
  tagName: hooks.tagName,
  clientSuffix,
  generatedTypeNames,
  clientInterfaces,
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
    let name = wanted;
    for (let n = 2; used.has(name); n++) name = `${wanted}${separator}${n}`;
    used.add(name);
    names[i] = name;
    if (name !== wanted) renamed.push({wireName: members[i]!.wireName, name});
  }
  return {names, renamed};
};

/** An operation's key in the name table: `GET /pets`, unique in a document. */
export const operationKey = (op: Pick<RawOperation, 'method' | 'path'>): string => `${op.method.toUpperCase()} ${op.path}`;

/**
 * What an inline type is named under: a schema, a role of an operation (its parameters of one kind, its form fields,
 * or the operation itself for `Body` and `Response`), or the inline object enclosing it. A generator passes one down
 * wherever it may synthesise a type, and reads the name settled for `scope` plus a property from the table.
 */
export interface InlineScope {
  /** The scope's location, as `collectInlineSites` writes it. */
  path: readonly string[];
  /** The type name the scope's inline types are named from (`Pet`, `PostContactPersons`, `AssetData`). */
  name: string;
}

/** The scope of a `components.schemas` entry's properties. */
export const schemaScope = (names: NameTable, key: string): InlineScope => ({
  path: schemaScopePath(key),
  name: schemaTypeName(names, key),
});

/** The scope of an operation (`Body`, `Response`), or of one of its roles (`'parameters', 'query'`; `'multipart'`). */
export const operationScope = (names: NameTable, op: Pick<RawOperation, 'method' | 'path'>, ...role: string[]): InlineScope => {
  const name = names.operationTypes.get(operationKey(op));
  if (name === undefined) throw new Error(`No name was settled for the operation '${operationKey(op)}'. This is an OpenCodegen bug.`);
  return {path: operationScopePath(op, ...role), name};
};

/** The type name settled for the inline enum or object at `scope.property`. */
export const inlineTypeName = (names: NameTable, scope: InlineScope, property: string): string => {
  const name = names.inline.get(sitePathKey([...scope.path, property]));
  if (name === undefined) {
    throw new Error(`No name was settled for the inline schema at '${scope.name}.${property}'. This is an OpenCodegen bug.`);
  }
  return name;
};

/** The scope of an inline object's own properties: its location, named by the name settled for it. */
export const inlineObjectScope = (names: NameTable, scope: InlineScope, property: string): InlineScope => ({
  path: [...scope.path, property],
  name: inlineTypeName(names, scope, property),
});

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

/** Per holder kind: how a message names it, the config entry that renames it, and how `taken` words it. */
const HOLDER_KINDS: Record<HolderKind, {word: string; renamedBy: string; describe: (source: string) => string}> = {
  schema: {word: 'Schema', renamedBy: '`schemaName` hook', describe: (source) => `the components.schemas entry '${source}'`},
  tag: {word: 'Tag', renamedBy: '`tagName` hook', describe: (source) => `the client class of the tag '${source}'`},
  tagInterface: {word: 'Tag', renamedBy: '`tagName` hook', describe: (source) => `the client interface of the tag '${source}'`},
  aggregate: {word: 'Aggregate client', renamedBy: '`aggregateClientName` option', describe: (source) => `the aggregate client '${source}'`},
  aggregateInterface: {
    word: 'Aggregate client',
    renamedBy: '`aggregateClientName` option',
    describe: (source) => `the interface of the aggregate client '${source}'`,
  },
};

const generatedNameError = (name: string, holder: Holder): Error =>
  new Error(
    `${HOLDER_KINDS[holder.kind].word} '${holder.source}' becomes the type name '${name}', which OpenCodegen generates itself. ` +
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
  /** Every claimed name -> its holder, worded for `NameTable.taken`. */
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
 * Every tag's client names. Two identifiers can share a file name (`IoTData`, `IOTData`), and on a
 * case-insensitive file system so can two C# file names, so the file stem must be unique as well.
 */
const settleClientNames = (operations: RawOperation[], options: NamingOptions, claims: NameClaims): Map<string, ClientNames> => {
  const clients = new Map<string, ClientNames>();
  const tagByStem = new Map<string, string>();
  for (const tag of tagsInOrder(operations)) {
    const identifier = identifierOf('tagName', options.tagName, tag, `the tag '${tag}'`);
    const className = `${identifier}${options.clientSuffix}`;
    claims.claim(className, {kind: 'tag', source: tag});

    const fileStem = toFileStem(identifier);
    const sameStem = tagByStem.get(fileStem);
    if (sameStem !== undefined) {
      throw new Error(
        `Tags '${sameStem}' and '${tag}' both map to the client file name '${fileStem}', so one would overwrite the other. ` +
          'Rename one of them with the `tagName` hook in the config.',
      );
    }
    tagByStem.set(fileStem, tag);
    clients.set(tag, {identifier, className, fileStem});
  }
  return clients;
};

/**
 * The interface of every client (`I{Client}`) and the aggregate client with its interface. The aggregate is named
 * `aggregateClientName` when set, else the identifier of `info.title` plus the client suffix. Its file is named
 * after it, so on a case-insensitive file system it must not differ from a client's name by case alone either.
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

  const sameFile = [...clients].find(([, {className}]) => className.toLowerCase() === aggregateClassName.toLowerCase());
  if (sameFile) {
    throw new Error(
      `The aggregate client '${aggregateClassName}' and the client of the tag '${sameFile[0]}' differ only in case, so their ` +
        `files would overwrite each other on a case-insensitive file system. ${remedy}`,
    );
  }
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
    toIdentifier(renamed, `the \`operationName\` hook's name for '${key}',`, 'Return a name with a letter or digit.');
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
    const base = operationNames.get(key)?.name ?? lastPathSegment(op.path) ?? templateFallbackName(op.method, op.path);
    names.set(key, toIdentifier(base, `the operation '${key}', named`));
  }
  return names;
};

/** How a site's location reads in a message: `Pet.status`, `GET /reports query parameter 'measureType'`. */
const describeSite = (path: readonly string[]): string => {
  if (path[0] === 'components') return path.slice(1).join('.');
  const [, apiPath, method, role, ...rest] = path;
  const operation = `${method!.toUpperCase()} ${apiPath}`;
  if (role === 'parameters') {
    const [location, name, ...nested] = rest;
    return [`${operation} ${location} parameter '${name}'`, ...nested].join('.');
  }
  if (role === 'multipart') {
    const [name, ...nested] = rest;
    return [`${operation} form field '${name}'`, ...nested].join('.');
  }
  return [`${operation} ${role === 'Body' ? 'request body' : 'response'}`, ...rest].join('.');
};

/** The inline names of a run, and those of them that had to take a suffix. */
interface SettledInlineNames {
  inline: Map<string, string>;
  suffixed: SuffixedInlineName[];
}

/**
 * Names every inline site, in location order, so reordering the spec renames nothing. An enum with the ordered values
 * and `x-enum-varnames` of one named before it shares that name. Any other site takes `{scope}{Property}`, or, when a
 * schema, a generated type or an earlier site holds that, the first free `{scope}{Property}{n}` from 2: nobody can
 * rename an inline schema in a third-party spec, so a clash is settled rather than reported. `taken` gains each name.
 */
const settleInlineNames = (
  sites: Map<string, InlineSite>,
  schemas: ReadonlyMap<string, string>,
  operationTypes: ReadonlyMap<string, string>,
  taken: Map<string, string>,
): SettledInlineNames => {
  const inline = new Map<string, string>();
  const bySignature = new Map<string, string>();
  const suffixed: SuffixedInlineName[] = [];

  const scopeName = (scopePath: string[]): string => {
    const name =
      inline.get(sitePathKey(scopePath)) ??
      (scopePath[0] === 'components'
        ? schemas.get(scopePath[1]!)
        : operationTypes.get(operationKey({method: scopePath[2]! as RawOperation['method'], path: scopePath[1]!})));
    if (name === undefined) throw new Error(`No scope name for the inline site '${sitePathKey(scopePath)}'. This is an OpenCodegen bug.`);
    return name;
  };

  // A parent's path is a prefix of its children's, so an enclosing object is always named before what it holds.
  for (const site of [...sites.values()].sort((a, b) => compareSitePaths(a.path, b.path))) {
    const key = sitePathKey(site.path);
    const shared = site.signature === undefined ? undefined : bySignature.get(site.signature);
    if (shared !== undefined) {
      inline.set(key, shared);
      continue;
    }

    const location = describeSite(site.path);
    const wanted = toIdentifier(`${scopeName(site.scopePath)} ${site.property}`, `the inline schema at '${location}', named`);
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}${n}`;
    if (name !== wanted) suffixed.push({location, wanted, name, heldBy: taken.get(wanted)!});

    taken.set(name, `the inline ${site.kind} at '${location}'`);
    inline.set(key, name);
    if (site.signature !== undefined) bySignature.set(site.signature, name);
  }
  return {inline, suffixed};
};

/**
 * Settles every name of a run: schema identifiers, client names per tag, operation base names after the hooks, and
 * the name of every inline type either generator synthesises.
 */
export const buildNameTable = (
  doc: OpenAPIV3.Document,
  operations: RawOperation[],
  generics: GenericsClassification,
  options: NamingOptions,
): NameTable => {
  const claims = createNameClaims(options.generatedTypeNames);
  const schemas = settleSchemaNames(doc, generics, options, claims);
  const clients = settleClientNames(operations, options, claims);
  const clientInterfaces = options.clientInterfaces && settleClientInterfaceNames(doc, clients, options, options.clientInterfaces, claims);
  const operationNames = settleOperationNames(operations, options);
  const operationTypes = settleOperationTypeNames(operations, operationNames);
  const taken = claims.taken();
  const {inline, suffixed} = settleInlineNames(collectInlineSites(doc, operations, generics), schemas, operationTypes, taken);
  return {schemas, clients, operations: operationNames, operationTypes, inline, suffixed, taken, clientInterfaces};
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
  if (/^[0-9]/.test(remainder) || !/[a-zA-Z0-9]/.test(remainder)) return operationId;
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
