# Switchboard

An FDC3 3.0 Desktop Agent. `packages/core` is the environment-agnostic core (browser, Electron, Tauri), so it uses no DOM or Node APIs; the few web globals it needs are declared in `packages/core/src/globals.d.ts`.

## Working here

- Work on a branch and open a pull request; never commit directly to `master`.
- Run `vp run ready` (format, lint, type-check, test, build) before committing.
- Planned and deferred work lives in GitHub issues. Check `gh issue list` when planning, and file new findings there rather than leaving TODOs in code.

## FDC3 sources

- Depend on `@finos/fdc3-standard` and `@finos/fdc3-schema` for API and message types.
- Do not read Desktop Agent implementations (`@finos/fdc3-web-impl`, FDC3 Sail, and the like): this agent is written from the spec. The app-side client (`@finos/fdc3`, `@finos/fdc3-get-agent`, `@finos/fdc3-agent-proxy`) may be read.
- `packages/core/tests/client/` runs the reference client against the agent in memory; the FDC3 conformance suite is the end goal.
