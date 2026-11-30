#nullable enable

using System;
using System.Text.Json;
using OpenCodegen.Smoke.ThirdParty;

// Runtime checks on the generated third-party-shapes types, run by tests/smoke/csharp.test.ts after each build.
// Compiling this file already proves the inheritance shape: BuildingResponse is a Response, and Asset and
// AssetResponse share one AssetData. Running it proves the wire round trip. A failed check exits non-zero.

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

Console.WriteLine("Third-party shape checks passed.");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException($"Check failed: {what}");
}
