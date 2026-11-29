---
updated: 2026-11-26
by: Thomas Carstensen
---
# Enum-keyed dictionaries

## What it is

Dictionaries whose schema carries `x-dictionary-key: "#/components/schemas/<Enum>"` get typed keys: `Partial<Record<<Enum>Key, V>>` in TypeScript, with a generated `<Enum>Key` type, and `Dictionary<Enum, V>` in C#. Only integer enums with `x-enum-varnames` are accepted as keys.

## Why

`Microsoft.AspNetCore.OpenApi` drops the key type of a C# `Dictionary<SomeEnum, T>`, so wrong keys compiled. A consumer shipped a bug of that kind, and NSwag, which it is leaving, typed these keys.

## Where it stands

Built and verified on branch `feature/0.4.0-release`, waiting for the 0.4.0 release. Plan `plans/enum-keyed-dictionaries-plan.md` is done. The consumer's API emits the extension in 7 places, and its generated output types all of them in both languages and compiles.

## Live decisions & open questions

- The contract is a cross-repo agreement with the consumer's API, so a change to it needs that repo's transformer changed too.
- String-enum keys are refused until a consumer needs them (see `backlog.md`).
