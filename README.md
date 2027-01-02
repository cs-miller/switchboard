# switchboard

An FDC3 3.0 Desktop Agent, built so the same core can run in a browser, Electron or Tauri.

## Packages

- `packages/core`: the Desktop Agent core. It has no DOM or Node dependencies.
- `packages/browser`: runs the core in a browser page, and connects apps in its frames and windows over the FDC3 Web Connection Protocol.

## Development

Node and pnpm versions are pinned in `devEngines` in `package.json`; `mise.toml` tells mise to read them from there. Run `mise install` first.

```bash
vp install          # install dependencies
vp run ready        # format, lint, type check, test and build
vp run -r test      # run tests
vp run -r build     # build all packages
```

CI runs `pnpm run ready` on every pull request and on pushes to `master`, with the same mise-managed Node and pnpm versions.
