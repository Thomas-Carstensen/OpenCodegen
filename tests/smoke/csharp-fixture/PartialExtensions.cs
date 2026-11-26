#nullable enable

namespace OpenCodegen.Smoke;

// Compile-time proof that generated clients are `partial`: a consumer extends one from a file
// of their own (the NSwag convention). If the generator stops emitting `partial`, this fails
// with CS0260. The DTOs are not extended here because `class` vs `record` follows `objectStyle`.
public partial class WidgetsClient
{
    public string Describe() => nameof(WidgetsClient);
}

public abstract partial class BaseClient
{
    protected static string Marker => nameof(BaseClient);
}
