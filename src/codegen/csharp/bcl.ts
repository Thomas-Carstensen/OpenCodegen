/**
 * The BCL names the generated C# writes more than once, fully qualified. Every BCL type, attribute and static member
 * is written `global::`-qualified, and no generated file has a `using` directive: a schema named `Task`, `Stream` or
 * `Guid` is a type in the generated namespace, which a simple name would resolve to before any `using`.
 */

export const TASK = 'global::System.Threading.Tasks.Task';
export const STREAM = 'global::System.IO.Stream';
export const HTTP_CLIENT = 'global::System.Net.Http.HttpClient';
export const JSON_OPTIONS = 'global::System.Text.Json.JsonSerializerOptions';
export const JSON_EXCEPTION = 'global::System.Text.Json.JsonException';
export const JSON_ELEMENT = 'global::System.Text.Json.JsonElement';
export const INVARIANT_CULTURE = 'global::System.Globalization.CultureInfo.InvariantCulture';
export const JSON_CONTENT = 'global::System.Net.Http.Json.JsonContent';
export const STREAM_CONTENT = 'global::System.Net.Http.StreamContent';
export const STRING_CONTENT = 'global::System.Net.Http.StringContent';
export const LIST = 'global::System.Collections.Generic.List';
export const DICTIONARY = 'global::System.Collections.Generic.Dictionary';
