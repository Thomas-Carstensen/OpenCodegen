#nullable enable

using System.Reflection;
using System.Runtime.Serialization;
using System.Text.Json;
using OpenCodegen.Smoke.ThirdParty;
using Opt = OpenCodegen.Smoke.Options;

// Runtime checks on the generated code, run by tests/smoke/csharp.test.ts after each build, once per target framework.
// Compiling this file already proves the inheritance shape and the option-driven types: BuildingResponse is a Response,
// Asset and AssetResponse share one AssetData, and the Options namespace (third-party shapes generated with every
// non-default option on) has decimal, DateTime and TimeSpan where those were asked for. Running it proves the wire
// behaviour. The third-party spec names schemas Task, Stream, Uri, Guid and Exception, so those BCL types are written
// global::-qualified here. A failed check exits non-zero.

var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);

// Own properties beside allOf (S1): items[].data.assetId survives a round trip through AssetResponseList.
const string listJson = """{"items":[{"data":{"assetId":"1"}}],"metadata":{"totalItems":1}}""";
var list = JsonSerializer.Deserialize<AssetResponseList>(listJson, options)!;
Check(list.Items?[0].Data?.AssetId == "1", "AssetResponseList reads items[].data.assetId");
Check(list.Metadata?.TotalItems == 1, "AssetResponseList reads metadata through ListResponse");
Check(JsonSerializer.Serialize(list, options).Contains("\"assetId\":\"1\""), "AssetResponseList writes items[].data.assetId");

// Several refs (C1): BuildingResponse derives from Response, carries Building's properties and reaches Links.
const string buildingJson = """{"buildingId":"b1","links":[{"href":"/buildings/b1"}]}""";
Response response = JsonSerializer.Deserialize<BuildingResponse>(buildingJson, options)!;
Check(((BuildingResponse)response).BuildingId == "b1", "BuildingResponse reads Building's buildingId");
Check(response.Links?[0].Href == "/buildings/b1", "BuildingResponse reads links through Response");

// One owner per inline type (C2): both types expose the one AssetData.
AssetData? fromAsset = new Asset().Data;
AssetData? fromResponse = new AssetResponse().Data;
Check(fromAsset is null && fromResponse is null, "Asset and AssetResponse share AssetData");

// [JsonPropertyName] always (C3): a PascalCase wire name is written as declared, not camelCased by the web defaults.
var building = new Building { OuterPolygon = "POLYGON((0 0))" };
Check(JsonSerializer.Serialize(building, options).Contains("\"OuterPolygon\":"), "Building writes OuterPolygon in its wire casing");
Check(JsonSerializer.Deserialize<Building>("""{"OuterPolygon":"P"}""", options)!.OuterPolygon == "P", "Building reads OuterPolygon");

// BCL names cannot be shadowed: schemas named Task, Stream, Uri, Guid, JsonElement and Exception are ordinary types.
var task = JsonSerializer.Deserialize<OpenCodegen.Smoke.ThirdParty.Task>("""{"payload":{"a":1},"uri":{"href":"/x"}}""", options)!;
Check(task.Payload?.GetProperty("a").GetInt32() == 1 && task.Uri?.Href == "/x", "Task reads a JsonElement and a Uri-named schema");

// TimeSpan (C16): ASP.NET's TimeSpan pattern reads as a TimeSpan.
Check(
    JsonSerializer.Deserialize<Building>("""{"openingDuration":"1.02:03:04"}""", options)!.OpeningDuration == new global::System.TimeSpan(1, 2, 3, 4),
    "Building reads openingDuration as a TimeSpan");

// [EnumMember] (C5): a string enum member carries its wire value for reflection.
var member = typeof(EnergyReportSupply).GetField(nameof(EnergyReportSupply.DistrictHeating))!.GetCustomAttribute<EnumMemberAttribute>();
Check(member?.Value == "District_Heating", "EnergyReportSupply.DistrictHeating carries [EnumMember(Value = \"District_Heating\")]");

// Case-insensitive enums (S9): a differently cased value reads as the one member it matches.
var supply = JsonSerializer.Deserialize<EnergyReport>("""{"supply":"DISTRICT_HEATING"}""", options)!.Supply;
Check(supply == EnergyReportSupply.DistrictHeating, "EnergyReportSupply reads DISTRICT_HEATING as District_Heating");
CheckThrows<JsonException>(() => JsonSerializer.Deserialize<EnergyReport>("""{"supply":"Coal"}""", options), "a closed enum rejects an unknown value");

// Converter exception (C8): a non-string token is a JsonException, not an InvalidOperationException.
CheckThrows<JsonException>(() => JsonSerializer.Deserialize<EnergyReport>("""{"supply":1}""", options), "a string enum rejects a number token");

// Accept (S5): an operation declaring JSON beside XML asks for the JSON type only.
var reports = new FakeHandler(200, "{}");
await new EnergyReportsClient(reports.Client()).GetEnergyReportListUsingGET1Async(MeasureType.HEAT);
Check(reports.Accept == "application/json", $"GetEnergyReportListUsingGET1Async sends Accept: application/json (sent '{reports.Accept}')");

// TimeSpan on the wire (C16): the invariant constant format.
var tasks = new FakeHandler(200, "{}");
await new FilesClient(tasks.Client()).GetTaskAsync(global::System.Guid.Empty, timeout: new global::System.TimeSpan(1, 2, 3));
Check(tasks.Uri!.Contains("timeout=01%3A02%3A03"), $"GetTaskAsync sends the timeout as 01:02:03 (sent '{tasks.Uri}')");

// Content-* headers (C4) and object-typed parameters (S6): Dalux's type-object headers are strings sent with the body.
var upload = new FakeHandler(200, """{"totalItems":1}""");
await new FilesClient(upload.Client()).UploadFilePartAsync("s1", "attachment; filename=\"a.bin\"", new global::System.IO.MemoryStream(new byte[] { 1, 2, 3 }), "bytes 0-2/3");
Check(upload.ContentDisposition?.Contains("a.bin") == true, $"UploadFilePartAsync sends Content-Disposition with the body (sent '{upload.ContentDisposition}')");
Check(upload.ContentRange == "bytes 0-2/3", $"UploadFilePartAsync sends Content-Range with the body (sent '{upload.ContentRange}')");

// An optional body left null: the Content-* headers describe the body, so they are skipped rather than thrown on.
var bodiless = new FakeHandler(200, """{"totalItems":1}""");
await new FilesClient(bodiless.Client()).UploadFilePartAsync("s1", "attachment", body: null);
Check(bodiless.RequestBody is null && bodiless.ContentDisposition is null, "UploadFilePartAsync with no body sends no content headers");

// ApiException (C14): an empty error body takes the reason phrase and the declared description, and the headers are readable.
var notFound = await CatchApiException(() => new FilesClient(new FakeHandler(404, "").Client()).UploadFilePartAsync("s1", "attachment", new global::System.IO.MemoryStream()));
Check(notFound.StatusCode == 404 && notFound.Message == "HTTP 404: Not Found - Upload session not found", $"a 404 with no body carries the reason phrase and the declared description (message '{notFound.Message}')");
Check(notFound.Headers.TryGetValue("x-request-id", out var requestId) && string.Join(",", requestId) == "r1", "ApiException exposes the response headers by case-insensitive name");

// ReadBodyAs is best-effort: an empty error body and an HTML one both read as default instead of throwing from the catch block.
Check(notFound.ReadBodyAs<Building>() is null, "ReadBodyAs reads an empty error body as default");
var badGateway = await CatchApiException(() => new BuildingsClient(new FakeHandler(502, "<html><body>Bad Gateway</body></html>").Client()).GetBuildingAsync("b1"));
Check(badGateway.ReadBodyAs<Building>() is null, "ReadBodyAs reads an HTML error body as default");

// FileResponse carries the status and the headers, content headers included, as NSwag's does.
using (var file = await new FilesClient(new FakeHandler(200, "abc").Client()).ReplaceFileAsync(global::System.Guid.Empty, new global::System.IO.MemoryStream()))
{
    Check(file.StatusCode == 200, $"FileResponse exposes the status code (got {file.StatusCode})");
    Check(file.Headers.ContainsKey("x-request-id") && file.Headers.ContainsKey("Content-Type"), "FileResponse exposes response and content headers by case-insensitive name");
}

// Empty non-nullable body (C6): an ApiException with the status, not a JsonException.
var empty = await CatchApiException(() => new BuildingsClient(new FakeHandler(200, "").Client()).GetBuildingAsync("b1"));
Check(empty.StatusCode == 200 && empty.Message.Contains("empty"), $"an empty body for a non-nullable response is an ApiException (message '{empty.Message}')");

// A JSON read failure (C14) is an ApiException naming the request URI, with the JsonException inside.
var unreadable = await CatchApiException(() => new BuildingsClient(new FakeHandler(200, """{"buildingId":5}""").Client()).GetBuildingAsync("b1"));
Check(unreadable.InnerException is JsonException && unreadable.Message.Contains("http://localhost/buildings/b1"), $"an unreadable body is an ApiException naming the URI (message '{unreadable.Message}')");

// Path guards (C18): an empty string path value is an ArgumentException, a null one an ArgumentNullException.
var buildings = new BuildingsClient(new FakeHandler(200, "{}").Client());
await CheckThrowsAsync<global::System.ArgumentException>(() => buildings.GetBuildingAsync(""), "an empty path value is rejected", exact: true);
await CheckThrowsAsync<global::System.ArgumentNullException>(() => buildings.GetBuildingAsync(null!), "a null path value is rejected", exact: true);

// Null properties are sent by default, which the omitNullProperties check below contrasts with.
var contacts = new FakeHandler(201, """{"contactPersonId":"c1"}""");
await new ContactsClient(contacts.Client()).PostContactPersonsAsync(new PostContactPersonsBody { Name = "n" });
Check(contacts.RequestBody?.Contains("\"role\":null") == true, $"a null property is sent by default (sent '{contacts.RequestBody}')");

// --- The Options namespace: the same spec with every non-default option on. ---

// Open enums (S9): an unlisted value reads as Unknown.
Check(
    JsonSerializer.Deserialize<Opt.EnergyReport>("""{"supply":"Coal"}""", options)!.Supply == Opt.EnergyReportSupply.Unknown,
    "an open enum reads an unlisted value as Unknown");

// Extension data (C11): unknown fields survive a round trip through a derived type, held by the root of its chain.
var extended = JsonSerializer.Deserialize<Opt.BuildingResponse>("""{"buildingId":"b1","extra":{"a":1}}""", options)!;
Check(extended.AdditionalProperties.ContainsKey("extra"), "BuildingResponse keeps an unknown field in its root's AdditionalProperties");
Check(JsonSerializer.Serialize(extended, options).Contains("\"extra\":{\"a\":1}"), "BuildingResponse writes the unknown field back");

// Omit nulls (C19): a null property is left out of the request body.
var omitted = new FakeHandler(201, """{"contactPersonId":"c1"}""");
await new Opt.ContactsClient(omitted.Client()).PostContactPersonsAsync(new Opt.PostContactPersonsBody { Name = "n" });
Check(omitted.RequestBody == "{\"name\":\"n\"}", $"omitNullProperties leaves null properties out (sent '{omitted.RequestBody}')");

// Number and date-time types (C9, C10): compiled as the options ask.
decimal? area = new Opt.Building().Area;
float? ratio = new Opt.Building().Ratio;
decimal? kwh = new Opt.EnergyReport().Kwh;
global::System.DateTime? constructedAt = new Opt.Building().ConstructedAt;
Check(area is null && ratio is null && kwh is null && constructedAt is null, "the Options types use decimal, float and DateTime");

// Interfaces and aggregate (C12): one HttpClient builds every client, each reached through its interface.
var aggregateHandler = new FakeHandler(201, """{"contactPersonId":"c1"}""");
Opt.IThirdPartyShapesFixtureClient aggregate = new Opt.ThirdPartyShapesFixtureClient(aggregateHandler.Client());
Opt.IContactsClient contactsThroughInterface = aggregate.Contacts;
await contactsThroughInterface.PostContactPersonsAsync(new Opt.PostContactPersonsBody { Name = "n" });
Check(aggregateHandler.Uri == "http://localhost/contactPersons", $"the aggregate's Contacts client sends through the shared HttpClient (sent '{aggregateHandler.Uri}')");
Check(aggregate.Buildings is Opt.BuildingsClient, "the aggregate exposes every tag client");

// --- The main namespace: the partial hooks of BaseClient (C13), implemented in PartialExtensions.cs. ---
var hooked = new FakeHandler(200, "");
await new OpenCodegen.Smoke.DefaultClient(hooked.Client(), new JsonSerializerOptions()).GetHealthAsync();
Check(OpenCodegen.Smoke.BaseClient.PreparedRequests == 1, "PrepareRequest runs once per request");
Check(hooked.Prepared == "http://localhost/health", $"PrepareRequest gets the request URL and can change headers (sent '{hooked.Prepared}')");
Check(OpenCodegen.Smoke.BaseClient.ProcessedResponses == 1, "ProcessResponse runs once per response");
Check(OpenCodegen.Smoke.BaseClient.SettingsUpdates >= 1, "UpdateJsonSerializerSettings runs on the derived options");

// A polymorphic response System.Text.Json cannot place is an ApiException naming the URI, with the original inside: an
// unknown discriminator throws a JsonException, a missing one a NotSupportedException (so does an out-of-order one on .NET 8).
var reader = new ResponseReader();
var unknownPet = await Catch<OpenCodegen.Smoke.ApiException>(() => reader.ReadPetAsync("""{"petType":"bird","name":"Tweety"}"""));
Check(unknownPet.InnerException is JsonException && unknownPet.Message.Contains(ResponseReader.Uri), $"an unknown discriminator is an ApiException naming the URI (message '{unknownPet.Message}')");
var untypedPet = await Catch<OpenCodegen.Smoke.ApiException>(() => reader.ReadPetAsync("""{"name":"Tom"}"""));
Check(untypedPet.InnerException is global::System.NotSupportedException && untypedPet.Message.Contains(ResponseReader.Uri), $"a missing discriminator is an ApiException naming the URI (message '{untypedPet.Message}')");

#if NET9_0_OR_GREATER
// Out-of-order discriminators (C17): from .NET 9 on, the derived options read a discriminator that is not first.
var pet = JsonSerializer.Deserialize<OpenCodegen.Smoke.Pet>("""{"name":"Tom","petType":"cat"}""", new OptionsProbe().Options);
Check(pet is OpenCodegen.Smoke.Cat { Name: "Tom" }, "a discriminator after another property reads as its variant");
#endif

global::System.Console.WriteLine("Third-party shape checks passed.");

static void Check(bool condition, string what)
{
    if (!condition) throw new global::System.InvalidOperationException($"Check failed: {what}");
}

static void CheckThrows<TException>(global::System.Action action, string what)
    where TException : global::System.Exception
{
    try
    {
        action();
    }
    catch (TException)
    {
        return;
    }
    throw new global::System.InvalidOperationException($"Check failed: {what} (no {typeof(TException).Name})");
}

static async global::System.Threading.Tasks.Task CheckThrowsAsync<TException>(global::System.Func<global::System.Threading.Tasks.Task> action, string what, bool exact)
    where TException : global::System.Exception
{
    try
    {
        await action();
    }
    catch (TException exception) when (!exact || exception.GetType() == typeof(TException))
    {
        return;
    }
    throw new global::System.InvalidOperationException($"Check failed: {what} (no {typeof(TException).Name})");
}

static global::System.Threading.Tasks.Task<ApiException> CatchApiException(global::System.Func<global::System.Threading.Tasks.Task> action) =>
    Catch<ApiException>(action);

static async global::System.Threading.Tasks.Task<TException> Catch<TException>(global::System.Func<global::System.Threading.Tasks.Task> action)
    where TException : global::System.Exception
{
    try
    {
        await action();
    }
    catch (TException exception)
    {
        return exception;
    }
    throw new global::System.InvalidOperationException($"Check failed: expected a {typeof(TException).Name}");
}

/// <summary>Answers every request with one status and body, and records what the request carried.</summary>
sealed class FakeHandler(int status, string body) : global::System.Net.Http.HttpMessageHandler
{
    public string? Accept { get; private set; }
    public string? Uri { get; private set; }
    public string? ContentDisposition { get; private set; }
    public string? ContentRange { get; private set; }
    public string? RequestBody { get; private set; }
    public string? Prepared { get; private set; }

    public global::System.Net.Http.HttpClient Client() => new(this) { BaseAddress = new global::System.Uri("http://localhost/") };

    protected override async global::System.Threading.Tasks.Task<global::System.Net.Http.HttpResponseMessage> SendAsync(
        global::System.Net.Http.HttpRequestMessage request,
        global::System.Threading.CancellationToken cancellationToken)
    {
        Accept = string.Join(",", request.Headers.Accept);
        Uri = request.RequestUri?.ToString();
        ContentDisposition = request.Content?.Headers.ContentDisposition?.ToString();
        ContentRange = request.Content?.Headers.ContentRange?.ToString();
        RequestBody = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        Prepared = request.Headers.TryGetValues("X-Prepared", out var prepared) ? string.Join(",", prepared) : null;
        var response = new global::System.Net.Http.HttpResponseMessage((global::System.Net.HttpStatusCode)status)
        {
            RequestMessage = request,
            Content = new global::System.Net.Http.StringContent(body, global::System.Text.Encoding.UTF8, "application/json"),
        };
        response.Headers.TryAddWithoutValidation("X-Request-Id", "r1");
        return response;
    }
}

/// <summary>Reads a 200 response body as a <c>Pet</c> through the generated response reader.</summary>
sealed class ResponseReader() : OpenCodegen.Smoke.BaseClient(new global::System.Net.Http.HttpClient())
{
    public const string Uri = "http://localhost/pets/1";

    public global::System.Threading.Tasks.Task<OpenCodegen.Smoke.Pet> ReadPetAsync(string body)
    {
        var response = new global::System.Net.Http.HttpResponseMessage(global::System.Net.HttpStatusCode.OK)
        {
            RequestMessage = new global::System.Net.Http.HttpRequestMessage(global::System.Net.Http.HttpMethod.Get, Uri),
            Content = new global::System.Net.Http.StringContent(body, global::System.Text.Encoding.UTF8, "application/json"),
        };
        return ReadJsonAsync<OpenCodegen.Smoke.Pet>(response, default);
    }
}

#if NET9_0_OR_GREATER
/// <summary>Reads the options a client built without options of its own uses.</summary>
sealed class OptionsProbe() : OpenCodegen.Smoke.BaseClient(new global::System.Net.Http.HttpClient())
{
    public JsonSerializerOptions Options => JsonOptions;
}
#endif
