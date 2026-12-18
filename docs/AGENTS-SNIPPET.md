## Code search

Make `dcs` your first search whenever a task describes behavior rather than naming an exact identifier or file path:

```sh
dcs "describe the behavior in plain English" --compact
```

- Start with `dcs` before running exploratory `rg` / `find` loops on unfamiliar areas of the codebase.
- Pass `-d <subdir>` only when you already know the target subsystem; omit it to search the whole repository.
- Use default output (without `--compact`) when you want the top high-confidence function body printed inline; use `--bodies N` to expand more results or `--json` for structured ranges and `used by` references.
- Use `rg` directly when you already have an exact symbol, error string, or file name.
- For a question about public documentation, run `dcs` on the docs folder (`-d docs`); it returns the answering section.
