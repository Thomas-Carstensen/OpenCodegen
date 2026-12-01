import type {DocumentAnalysis} from '../document-analysis.js';
import {assertUniqueMethodNames, groupOperationsByTag, type RawOperation} from '../operations.js';
import {clientNames, methodNamesForTag, type ClientInterfaceNames} from '../naming.js';
import {CSHARP_FILE_HEADER} from '../file-headers.js';
import {tagClientFile, type GeneratedFileSet} from '../generated-files.js';
import {CSHARP_BASE_CLIENT_MEMBERS} from './base.js';
import {HTTP_CLIENT, JSON_OPTIONS} from './bcl.js';
import {formatXmlDoc} from './identifiers.js';
import {buildCsharpMethod, renderCsharpMethod, renderInterfaceMember, resolveCsharpMethodName, type CsharpMethod} from './method.js';
import type {CsharpGenerationContext} from './type-map.js';

/** Every client file opens the same way: the generated header, nullable context and the namespace. */
const fileStart = (ctx: CsharpGenerationContext): string[] => [...CSHARP_FILE_HEADER, '', '#nullable enable', '', `namespace ${ctx.config.namespace};`, ''];

/** The methods of one tag's client, named for that client. */
const buildClientMethods = (tag: string, tagOperations: RawOperation[], className: string, ctx: CsharpGenerationContext): CsharpMethod[] => {
  // An operation with several tags is generated in each client, and its `{Tag}_` prefix is the one of this client.
  const methodNames = methodNamesForTag(tagOperations, tag, ctx.names, resolveCsharpMethodName, CSHARP_BASE_CLIENT_MEMBERS);
  const operations = tagOperations.map((op, i) => ({op, methodName: methodNames[i]!}));
  assertUniqueMethodNames(
    className,
    operations.map(({op, methodName}) => ({name: methodName, method: op.method, path: op.path})),
    CSHARP_BASE_CLIENT_MEMBERS,
    'BaseClient',
  );
  return operations.map(({op, methodName}) => buildCsharpMethod(op, ctx, methodName));
};

/** The tag's description from the spec's `tags` list, which documents its client. */
const tagDescription = (tag: string, ctx: CsharpGenerationContext): string | undefined =>
  ctx.doc.tags?.find((declared) => declared.name === tag)?.description;

/**
 * Generate one `{Tag}Client.cs` file's content: the client class, and with `clientInterfaces` first the interface of
 * its public methods, which the class implements.
 */
const generateClientFile = (tag: string, tagOperations: RawOperation[], ctx: CsharpGenerationContext): string => {
  const {className} = clientNames(ctx.names, tag);
  const methods = buildClientMethods(tag, tagOperations, className, ctx);
  const doc = formatXmlDoc(tagDescription(tag, ctx));
  const interfaceName = ctx.names.clientInterfaces?.interfaces.get(tag);

  const interfaceLines = interfaceName
    ? [doc + `public partial interface ${interfaceName}`, '{', methods.map(renderInterfaceMember).join('\n\n'), '}', '']
    : [];
  return [
    ...fileStart(ctx),
    ...interfaceLines,
    doc + `public sealed partial class ${className} : BaseClient${interfaceName ? `, ${interfaceName}` : ''}`,
    '{',
    `    public ${className}(${HTTP_CLIENT} httpClient, ${JSON_OPTIONS}? options = null)`,
    '        : base(httpClient, options)',
    '    {',
    '    }',
    '',
    methods.map(renderCsharpMethod).join('\n\n'),
    '}',
    '',
  ].join('\n');
};

/** One client the aggregate exposes: the property, named by the tag's identifier, its field, and the client behind it. */
interface AggregateMember {
  property: string;
  field: string;
  className: string;
  interfaceName: string;
}

/** The aggregate's fields holding its constructor arguments, which every tag client is built from. */
const AGGREGATE_ARGUMENT_FIELDS = ['_httpClient', '_options'];

/** The field a tag client is kept in once built: the property's name, camelCased, after `_` (`Pets` -> `_pets`). */
const aggregateFieldName = (property: string): string => `_${property.charAt(0).toLowerCase()}${property.slice(1)}`;

/**
 * The aggregate client's file: its interface, and the class that exposes every tag client through its interface,
 * each built from the one `HttpClient` the first time it is read, so a consumer pays only for the clients it uses.
 * It registers nothing, so the output keeps needing no NuGet package; the consumer registers it with
 * `services.AddHttpClient<IAggregate, Aggregate>(...)`.
 */
const generateAggregateFile = (names: ClientInterfaceNames, tags: string[], ctx: CsharpGenerationContext): string => {
  const {aggregateClassName, aggregateInterfaceName} = names;
  const members: AggregateMember[] = tags.map((tag) => {
    const {identifier, className} = clientNames(ctx.names, tag);
    return {property: identifier, field: aggregateFieldName(identifier), className, interfaceName: names.interfaces.get(tag)!};
  });
  // A member named like its type is CS0542. A tag's identifier can only be the aggregate's name when that ends in the
  // tag's own suffix, so the remedy is renaming the aggregate.
  const clash = members.find((member) => member.property === aggregateClassName);
  if (clash) {
    throw new Error(
      `The aggregate client '${aggregateClassName}' would expose the client '${clash.className}' as a property named like ` +
        'itself, which C# rejects. Set `aggregateClientName` in the config.',
    );
  }
  const fieldClash = members.find((member) => AGGREGATE_ARGUMENT_FIELDS.includes(member.field));
  if (fieldClash) {
    throw new Error(
      `The aggregate client '${aggregateClassName}' would keep the client '${fieldClash.className}' in the field ` +
        `'${fieldClash.field}', which holds a constructor argument. Rename the tag with the \`tagName\` hook in the config.`,
    );
  }

  const property = (member: AggregateMember) => `    /// <summary>The ${member.className}.</summary>\n    ${member.interfaceName} ${member.property} { get; }`;
  return [
    ...fileStart(ctx),
    `/// <summary>Every client of the API, each through its interface.</summary>`,
    `public partial interface ${aggregateInterfaceName}`,
    '{',
    members.map(property).join('\n\n'),
    '}',
    '',
    `/// <summary>Every client of the API, built from one <see cref="global::System.Net.Http.HttpClient"/>.</summary>`,
    `public sealed partial class ${aggregateClassName} : ${aggregateInterfaceName}`,
    '{',
    `    private readonly ${HTTP_CLIENT} _httpClient;`,
    `    private readonly ${JSON_OPTIONS}? _options;`,
    ...members.map((member) => `    private ${member.className}? ${member.field};`),
    '',
    `    public ${aggregateClassName}(${HTTP_CLIENT} httpClient, ${JSON_OPTIONS}? options = null)`,
    '    {',
    '        _httpClient = httpClient;',
    '        _options = options;',
    '    }',
    '',
    members
      .map(
        (member) =>
          `    /// <inheritdoc/>\n    public ${member.interfaceName} ${member.property} => ${member.field} ??= new ${member.className}(_httpClient, _options);`,
      )
      .join('\n\n'),
    '}',
    '',
  ].join('\n');
};

/**
 * Generate all `{Tag}Client.cs` files from an OpenAPI document, one per tag, and with `clientInterfaces` the
 * aggregate client's file, adding each to `files`. Every inline type an operation reaches is queued on `ctx`, which
 * `generateCsharpTypes` declares in `Types.cs` afterwards.
 *
 * @param analysis - The document analysis `generateCode` already ran, whose walked operations are generated.
 * @param ctx - The run's one context, shared with `generateCsharpTypes`.
 * @param files - The run's files, which refuse a name an earlier file holds.
 */
export const generateCsharpClients = (analysis: DocumentAnalysis, ctx: CsharpGenerationContext, files: GeneratedFileSet): void => {
  const byTag = groupOperationsByTag(analysis.operations);
  for (const [tag, ops] of byTag) {
    files.add(tagClientFile(tag, `${clientNames(ctx.names, tag).className}.cs`, generateClientFile(tag, ops, ctx)));
  }
  const interfaces = ctx.names.clientInterfaces;
  if (!interfaces) return;
  const {aggregateClassName} = interfaces;
  files.add({
    name: `${aggregateClassName}.cs`,
    content: generateAggregateFile(interfaces, [...byTag.keys()], ctx),
    source: `the aggregate client '${aggregateClassName}'`,
    renamedBy: '`aggregateClientName`',
  });
};
