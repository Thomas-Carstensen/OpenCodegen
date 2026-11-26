---
updated: 2026-11-26
by: Thomas Carstensen
---
# Enum-keyed dictionaries

## What it is

Dictionaries whose schema carries `x-dictionary-key: "#/components/schemas/<Enum>"` get typed keys: `Partial<Record<<Enum>Key, V>>` in TypeScript and `Dictionary<Enum, V>` in C#. Only integer enums with `x-enum-varnames` are accepted as keys.

## Why

`Microsoft.AspNetCore.OpenApi` drops the key type of a C# `Dictionary<SomeEnum, T>`, so wrong keys compiled. A consumer shipped a bug of that kind, and NSwag, which it is leaving, typed these keys.

## Where it stands

Spec `specs/enum-keyed-dictionaries-design.md` is active, after a cold read and a critic review. Not built yet. The consumer's API side is already built to the contract and emits the extension in 7 places. Part of the 0.4.0 release on branch `feature/0.4.0-release`.

## Live decisions & open questions

- The contract is a cross-repo agreement with the consumer's API, so a change to it needs that repo's transformer changed too.
