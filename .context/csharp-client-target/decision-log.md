# Decision log

## 2026-11-27: inline operation types are named from the declared operationId

- **Context:** stripping `{Tag}_` lets two clients share a method name (`Orders_Create` and `Invoices_Create` both give `CreateAsync`). Inline bodies, responses and enum parameters were named from the method name in one context shared by all clients, so the second operation silently reused the first one's type.
- **Decided:** `generateCsharpMethod` names inline types and diagnostics from the unstripped operationId, which is unique document-wide, and declares the method with the stripped name. A synthesized name's origin also records the operation's `METHOD /path`, so two no-`operationId` fallbacks that match across clients throw.
- **Rejected:** prefixing inline types with the client name, which renames every inline type, prefixed or not. Silently disambiguating a fallback clash, against the repo's throw-rather-than-guess rule.
- **Consequence:** `Orders_Create` gives `OrdersCreateAsyncBody`. Ids without a tag prefix keep their old names.

## 2026-11-27: a request body is sent with its declared content type when the default would be wrong

- **Context:** both clients sent every JSON body as `application/json`, and C# sent a binary body with no type. ASP.NET answers a JSON Patch endpoint with 415 when the body arrives as `application/json`.
- **Decided:** one shared `declaredRequestContentType` picks the type to send: a JSON type other than plain `application/json`, or a binary type without a wildcard. TypeScript passes it to `request()`, C# to `JsonContent.Create` or the `StreamContent` headers. A `Content-Type` the TypeScript caller set always wins.
- **Rejected:** always sending the declared type, which would change the output of every plain-JSON operation for no gain.
- **Consequence:** plain JSON operations generate exactly as before.
