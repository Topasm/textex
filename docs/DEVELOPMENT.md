# Development

## Prerequisites

- Node.js from `.nvmrc`
- Rust 1.97.1
- Platform prerequisites required by Tauri 2
- On Linux: WebKitGTK 4.1, appindicator, librsvg, patchelf, and xdg-utils

## Setup and development

```bash
npm ci
npm run setup:tauri
npm run dev
```

`npm run dev` starts the Tauri shell and Vite renderer. `npm run dev:web` is a
renderer build aid only; opening it in a normal browser is expected to fail the
desktop-runtime check.

## Linux container prerequisites

`scripts/tauri-linux-container.sh` provides the GTK/WebKit build dependencies when
these are unavailable on the host. Rootless Podman also needs usable subordinate
UID/GID mappings and a supported storage filesystem. If image extraction fails
with `lsetxattr: operation not supported` on network storage, use local container
storage. A successful `podman run ... id` alone does not establish build support:
package installation can still fail with `chown: Invalid argument` when user/group
IDs cannot be mapped. Configure the build host's rootless mappings or run on a
host with the native prerequisites; do not count these setup failures as passing
Rust tests. The `Tauri Rust Test & Licenses` CI job runs the locked tests and
Clippy with Linux dependencies installed.

## Verification

```bash
npm run check              # TypeScript, Oxlint, Prettier, Rust format
npm run test               # Vitest (Node + renderer projects) and script tests
npm run test:workflow      # Focused cross-component paper/Git workflows
npx playwright install chromium webkit
npm run test:browser       # Production-bundled PDF/Monaco/Markdown regression tests
npm run pre-commit         # Full local JavaScript/TypeScript gate
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml \
  --no-default-features --features remote-server --bin textex-remote-server
npm audit
```

To try SSH projects in `npm run dev`, run `npm run build:remote-server` first and
again after changing a shared Rust service. It cross-compiles on any platform.

Vitest separates pure shared logic and static contracts into the `node` project,
without DOM, desktop API mocks, or translation initialization. Component and
store tests use the `renderer` project with jsdom and `src/__tests__/setup.ts`.
Use `npx vitest run --project=node` or `--project=renderer` to select a project;
`npm run test` runs both and the packaging script tests. The learning catalog
suite stays in the renderer project because it imports the persisted learning
store. Update `nodeTests` in `vitest.config.ts` when moving suites between them.

`npm run typecheck` checks the Tauri adapter as part of the web project.
`npm run typecheck:tauri` remains available as a focused adapter check and is
not repeated in the aggregate gate. TypeScript build caches (`*.tsbuildinfo`)
are generated locally and must not be committed.

Run the focused test for a changed behavior first. Native changes should include
Rust tests near the service; renderer contracts and orchestration should include
Vitest tests under `src/__tests__/`.

`test:browser` uses the production Vite configuration, real PDF.js and Monaco
workers, PDF text/annotation layers, and deterministic PDF fixtures. It checks
zoom frame continuity, source selection, Markdown selection, and PDF generation
replacement, plus full-document search across 24 pages in continuous and single-page
views, including repeated occurrences. Only the native file/SyncTeX responses are stubbed.
The `PDF Browser Regression` workflow runs Chromium on Linux and WebKit on macOS,
including an assertion on the actual dragged PDF text selection. These tests do not
replace packaged Tauri tests on Windows, macOS, or Linux. Install Playwright's system
dependencies with `npx playwright install --with-deps chromium webkit` on a supported
host, or run one engine with `npm run test:browser -- --project=chromium` (or `webkit`).

## Dependency compatibility

- Vite 8 uses Rolldown code splitting and the default Oxc minifier. React's
  CommonJS dependencies (`scheduler` and `use-sync-external-store`) stay in the
  React chunk to avoid circular initialization through the app entry.
- `pdfjs-dist` is pinned to 6.5.438, matching React-PDF 11.1's upstream dependency.
  No dependency override is needed. `Document` uses `suspense={false}` so loading
  and errors remain local to each PDF generation and a failed replacement keeps
  the previous preview visible. Run browser regression tests before changing
  either package, then verify native platform builds before release.
- Monaco 0.58 pins DOMPurify 3.4.17, which is affected by the
  `SAFE_FOR_TEMPLATES` advisories, so `package.json` overrides it to 3.5.1.
  Remove the override once Monaco ships a fixed DOMPurify. Preserve the
  selective feature imports and the legacy import aliases required by monaco-vim.
- The formatter worker is emitted into the renderer's module graph by
  `scripts/shared-formatter-worker.ts`. It shares Prettier and the LaTeX plugin
  with the lazy renderer fallback instead of packaging them twice. Development
  uses Vite's worker URL support; production uses an emitted module-worker URL.
  Browser tests execute the production worker in Chromium and WebKit.
- Lucide icons follow the chunks that use them instead of putting icons for
  every lazy panel in the initial vendor bundle.
- TypeScript 7 is the native compiler, used for type checks and for the CLI and MCP
  builds. Do not add tools that need the TypeScript 6 JavaScript compiler API
  without checking that they support version 7.
- Oxlint replaces ESLint. `.oxlintrc.json` lists every enabled rule explicitly, so
  an Oxlint upgrade does not silently add any. None of the rules need type
  information, so `oxlint-tsgolint` is not installed. `no-octal` and `no-dupe-args`
  are not listed because TypeScript already reports that code as an error.
- `commander` 15 and `chokidar` 6 are ESM-only. The CLI still emits CommonJS, so
  `tsconfig.cli.json` uses `"module": "Node20"`, which lets the compiled CLI
  `require()` ES modules on the supported Node.js 22.13+ runtime.
- jsdom 31 resolves computed styles only for connected elements, as browsers do.
  Attach elements to `document` before tests read `getComputedStyle`.
- After dependency changes, run `npm ci`, `npm audit`,
  `npm run licenses:generate`, the local gate, browser tests, and renderer bundle
  checks. Review changes under `resources/licenses/`.

## Builds

```bash
npm run build              # Tauri release binary, no installer
npm run build:web          # Renderer only
npm run build:cli
npm run build:mcp
npm run build:remote-server # Linux servers for SSH projects, required to package

npm run package:linux
npm run package:mac        # Apple Silicon
npm run package:win
```

Linux builds can be reproduced in the supplied Podman image with
`npm run build:container`.

## Native command changes

Follow the checklist in [IPC_SPEC.md](IPC_SPEC.md). Keep commands small, validate
at the service boundary, register capabilities, and update both Rust and
TypeScript contract tests.

## Performance

```bash
npm run build:web
npm run measure:renderer
npm run measure:runtime -- run-1.json run-2.json
```

Use fixed fixtures and record the commit, OS, CPU, display scale, Tectonic cache
state, project size, and PDF page count. See [EDITOR_ARCHITECTURE.md](EDITOR_ARCHITECTURE.md).

Markdown source attribution uses exact line matching in `src/shared/lineMatches.ts`.
Common prefixes and safe suffixes are removed before comparison. For the remaining
`r × c` lines, scores occupy one `Uint32Array` row and reconstruction directions
occupy one bit per cell (rounded to bytes per row), preserving skip-left ties for
repeated lines. This reduces comparison storage from roughly `4rc` to `rc/8 + 4c`
bytes; worst-case comparison time remains quadratic. Regression tests compare
exact match pairs against the original algorithm, including repeated lines and
byte boundaries.
