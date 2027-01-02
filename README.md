# switchboard

An FDC3 3.0 Desktop Agent, built so the same core can run in a browser, Electron or Tauri.

## Packages

- `packages/core`: the Desktop Agent core. It has no DOM or Node dependencies.
- `packages/browser`: runs the core in a browser page, and connects apps in its frames and windows over the FDC3 Web Connection Protocol.
- `packages/ui`: the channel selector and intent resolver, which a platform can have shown inside apps or show in its own page.

- `apps/test-platform`: a minimal platform to try the agent and test it with. It opens the apps of an App Directory in frames or windows.
- `apps/test-app`: a small app for it to open, which plays several apps.
- `tools/conformance-suite`: serves the FDC3 conformance tests.

## Development

Node and pnpm versions are pinned in `devEngines` in `package.json`; `mise.toml` tells mise to read them from there. Run `mise install` first.

```bash
vp install          # install dependencies
vp run ready        # format, lint, type check, test and build
vp run -r test      # run tests
vp run -r build     # build all packages
vp run platform     # start the test platform on http://localhost:4000
```

To test in a browser, run `pnpm exec playwright install chromium` once in `apps/test-platform`. Then run these there:

```bash
vp run test:e2e          # the test platform and its test app, in seconds
vp run test:conformance  # the FDC3 conformance tests, in about three minutes
```

To watch the conformance tests, start the test platform, choose "Conformance suite", open "FDC3 Conformance Framework" and run a pack.

CI runs `pnpm run ready` and the browser tests on every pull request and on pushes to `master`, with the same mise-managed Node and pnpm versions.
