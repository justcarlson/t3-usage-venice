# t3-usage-venice

Public, generic Venice AI HTTP usage limit source for T3 Code, built on the `ratstack.sh` TypeScript stack.

## Boundaries

- Keep this repository completely generic: no personal hostnames, tailnet domains, emails, or credentials.
- `packages/capability`: contract definition (`defineContract`, `implement`) and CLI projection (`toCommand`).
- `packages/core`: pure Effect 4.2 schemas, quota calculation, constant-time bearer verification, and XState 6 (`@xstate/effect`) cache lifecycle. Zero `node:*` imports.
- `apps/cli`: Node HTTP server (`@effect/platform-node`), Venice `HttpClient` adapter, secret-file config loader, and CLI entry point (`check`, `serve`, `healthcheck`).

## Checks

```sh
pnpm check
pnpm test
pnpm build
```
