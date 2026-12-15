# Upstream

Vendored from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at commit `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b` (2026-09-10), through the `ratstack.sh` "Only the CLI" recipe (rat-stack `tools/oxlint/anti-slop/`). MIT licensed; see `LICENSE`.

These files are ours now. To take upstream fixes, stage the new revision beside this copy and merge; never overwrite.

## Local changes

- 2026-12-14: dropped the vendored `*.test.ts` rule fixtures and the site-only `audited-content-regex` rule (it never lived here; it belongs to rat-stack's own `oxlint-plugin-patterns.ts`, which this repo does not copy).
