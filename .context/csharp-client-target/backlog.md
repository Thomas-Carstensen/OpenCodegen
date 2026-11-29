# Backlog

## Next

## Backlog

- 2026-11-27 debt: `generateCsharpTypes` and `generateCsharpClients` each build their own `CsharpGenerationContext`, so a name synthesized for `Types.cs` and one synthesized for a client file can collide and fail the consumer's build (CS0101). Closing it means one context threaded through both, with the clients' inline cursor seeded past what `Types.cs` emitted.
