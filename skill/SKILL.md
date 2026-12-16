---
name: dcs
description: Locate code by plain-English behavior using the `dcs` (decision-code-search) CLI when you do not already know exact symbol names or file paths. Do not use for exact string/regex lookups (use `rg` for those).
---

# `dcs` — Decision-Model Code Search

Use `dcs` as your **first search** whenever a task describes behavior, a bug symptom, or a cross-cutting mechanism without naming exact identifiers.

## Command

```sh
dcs "<plain-English description of behavior>" [options]
```

Common patterns:
- Default search (prints ranked `path:start-end`, inline body when high-confidence, `also:` files, and `used by` call sites):
  `dcs "where retries are cancelled on timeout"`
- Compact one-line-per-result listing:
  `dcs "where retries are cancelled on timeout" --compact`
- Higher recall on large files (judges 6 Round-1 regions instead of 4):
  `dcs "where retries are cancelled on timeout" --design high-accuracy`
- Scoped subdirectory or offline lexical fallback:
  `dcs "token cap check" -d src/providers`
  `dcs "token cap check" --mode lexical --bare`

## When to use `rg` instead

- You already know the exact function, class, flag, or error message string.
- You need every single textual occurrence across the repository.

## Notes

- `dcs` fails loudly on provider/API errors (no silent fallback). Check `GEMINI_API_KEY` and `TYPESAFE_API_KEY` if `smart` mode errors.
- Repeated identical queries on an unchanged tree are served immediately from local cache with zero API cost.
