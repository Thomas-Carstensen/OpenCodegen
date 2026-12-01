#nullable enable

namespace OpenCodegen.Smoke;

// Compile-time proof that generated clients are `partial`: a consumer extends one from a file
// of their own (the NSwag convention). If the generator stops emitting `partial`, this fails
// with CS0260. The DTOs are not extended here because `class` vs `record` follows `objectStyle`.
public partial class WidgetsClient
{
    public string Describe() => nameof(WidgetsClient);
}

// The partial hooks (C13), implemented as an NSwag consumer would. A signature that drifts from the declaration fails
// the build (CS0759), and Program.cs checks that each one ran.
public abstract partial class BaseClient
{
    protected static string Marker => nameof(BaseClient);

    public static int PreparedRequests { get; private set; }
    public static int ProcessedResponses { get; private set; }
    public static int SettingsUpdates { get; private set; }

    partial void PrepareRequest(global::System.Net.Http.HttpClient client, global::System.Net.Http.HttpRequestMessage request, string url)
    {
        PreparedRequests++;
        request.Headers.TryAddWithoutValidation("X-Prepared", url);
    }

    partial void ProcessResponse(global::System.Net.Http.HttpClient client, global::System.Net.Http.HttpResponseMessage response)
    {
        ProcessedResponses++;
    }

    static partial void UpdateJsonSerializerSettings(global::System.Text.Json.JsonSerializerOptions settings)
    {
        SettingsUpdates++;
    }
}
