# TextEx System Architecture

TextEx is a Tauri 2 desktop application with one React renderer and one Rust
native backend. Tectonic is bundled as a sidecar. The CLI and MCP server remain
standalone Node.js processes and reuse pure modules under `src/shared/`.

## Runtime boundary

```text
React / Monaco / PDF.js
        |
        | typed window.api (DesktopApi)
        v
renderer/platform/tauriApi.ts
        |
        | Tauri invoke + Channel
        v
src-tauri/src/commands/*       thin request adapters
        |
        v
src-tauri/src/services/*       filesystem, compile, index, Git, SyncTeX, ...
        |
        +---- Tectonic sidecar
        +---- project files and .textex metadata
        +---- OS dialogs, updater, and external URL opener
```

UI components and feature hooks do not import `@tauri-apps/api` directly. The
adapter is installed before React mounts and rejects browser-only execution.
Command names live in `src/shared/tauriCommands.ts`; request/response types live
in shared TypeScript contracts and Rust models.

### Native error contract

Rejected commands cross the boundary as `{ code, message, data }`. `AppError`
in `src-tauri/src/error.rs` owns the code table; `src/shared/appError.ts`
mirrors it and `src/__tests__/shared/appErrorParity.test.ts` fails when the two
drift. `tauriApi.ts` normalizes every rejection into a `NativeError`, so
existing `errorMessage(err)` call sites keep reading the English sentence while
features branch on `nativeErrorCode(err)` and render
`describeNativeError(err)`, which resolves the `errors.<code>` translation and
falls back to the native English message for an unmapped code.

## Renderer ownership

- Monaco models own editable document text.
- `DocumentModel` owns document identity, revision, and saved revision.
- `DocumentRegistry` binds file paths to models and materializes text only for
  save, compile, and full-document analysis.
- Domain Zustand stores own UI metadata, never a second canonical document
  string. Components use fine-grained selectors.
- Async compile, PDF, outline, watcher, and index results publish only when
  their document revision or generation is still current.
- Feature dialogs that App does not own — the table editor, crash recovery,
  bibliography registration — declare themselves with `useFeatureModal` so the
  overlay policy is state, not something inferred by observing the DOM.

### Presentation tokens

Geometry has one source. `styles/flat.css` defines the spacing grid
(`--space-2` … `--space-32`, the name is the value), the type scale
(`--font-2xs` … `--font-4xl`), corner radii (`--ui-radius-*`), and the icon
steps that mirror `ICON_SIZE` in `components/ui/IconSystem.tsx`. Components
reference `ICON_SIZE` by name rather than a pixel count, and feature CSS
references a token unless the shape genuinely has no scale step — a `50%` pill,
a hairline, a measured control height. `designTokens.test.ts` and
`IconSystem.test.tsx` keep both sides honest.

`styles/startupShell.css` is the exception: it is linked from `index.html` and
paints before the bundle, so it predates the tokens and keeps literal lengths.

## Native ownership

Tauri commands are grouped by domain and delegate to services. `AppState` holds
the active canonical project root and native service state. Every path-bearing
operation validates absolute paths, canonical containment, symlinks, file type,
and size before reading or writing. Multi-file writes use staged files and
atomic replacement where the platform permits it.

The project index scans metadata without materializing file contents, excludes
hidden/noisy/symlinked trees, and applies watcher deltas by generation, several
at a time. The watcher skips the same trees. On Linux it registers each
directory itself, because inotify cannot exclude part of a recursive watch.
FileTree and PDF pages virtualize their DOM output.

## Compilation pipeline

1. The renderer snapshots the active `DocumentModel` revision.
2. The snapshot is saved and marked clean only if that exact revision remains
   current.
3. The renderer submits a typed compile request with document and revision IDs.
4. Rust resolves the magic root, schedules Tectonic with latest-wins priority,
   and streams bounded log/diagnostic events through a Tauri `Channel`.
5. Only a matching response becomes the pending PDF generation.
6. The preview swaps generations after the target page is ready, preserving the
   currently displayed PDF during compilation and rendering.

## SSH projects

An SSH project keeps its only copy on the host. The desktop uploads a headless
build of the same Rust services (`src-tauri/src/remote_server.rs`) to
`~/.textex-server` and exchanges framed messages with it over the standard
streams of the system `ssh` process. No port is opened, and the server exits
with the connection.

- `commands::remote::routed` wraps the generated command handler. While an SSH
  project is open it forwards the commands in `FORWARDED`, rejects those in
  `UNAVAILABLE` with `remoteUnsupported`, and runs the rest locally. Add every
  new project command to one of the two lists.
- Messages travel in two lanes cut into packets (`src-tauri/src/remote_protocol.rs`).
  Large replies and uploads use the bulk lane, and small messages go between
  their packets. File-change events stay in the bulk lane, so none arrives
  before older content of the same file. Large text is compressed.
- `ssh://host/absolute/path` identifies a project only when opening it and in
  recent projects. Inside the project, paths are ordinary host paths.
- A dropped connection is re-established in the background with increasing
  delays, except after a refused login. Commands in flight are not repeated.
- Host files can change unobserved while disconnected. Before replacing a file,
  `documentDiskWrite` compares it with the last known disk text and raises the
  external-change banner on a mismatch. Watcher events raise the same banner
  instead of replacing unsaved edits.

## Security model

- SSH authentication belongs to the system `ssh` in batch mode. TextEx accepts
  only hosts named in the user's SSH configuration and never handles passwords
  or keys.
- Tauri global injection is disabled; only imported APIs are used.
- The main window receives a generated allow-list of application commands.
- CSP blocks remote scripts, arbitrary connections, frames, and objects.
- External URLs are limited to `https`, `http`, and `mailto` and are opened
  without a shell.
- Zotero traffic is loopback-only with redirect, timeout, and size limits.
- ZIP templates reject traversal, links, excessive entries, and decompression
  limits.
- The updater requires an embedded public key and signed platform artifacts.
- AI API keys are migrated out of renderer/local settings into a mode-0600
  native credential file. Transformation CLIs run in an app-cache workspace;
  Claude tools are disabled and Codex uses read-only/no-approval isolation.
- System terminal launch receives the trusted active-project root from native state and
  passes it as an OS argument without shell interpolation.
- The terminal panel is a real shell, so whatever is typed into it runs with the
  user's rights, and a compromised renderer could type into it too. The program,
  folder, and SSH host come only from native state (`services/terminal.rs`), and
  no command accepts a path, program, or argument list. The application keeps
  one shell. It ends when the project closes, another shell starts, or the app quits.

## CLI and MCP

`src/cli/` and `src/mcp/` are not desktop backends. They use Node.js only in
their own processes and reuse pure compiler, parser, and export modules from
`src/shared/`. No renderer or Tauri module may be imported into shared code.

## Current capability scope

Filesystem, compilation, PDF delivery, SyncTeX, Git, templates, settings,
history, bibliography/Zotero and online research, spellcheck, export, updater,
performance sampling, AI provider/CLI execution, the terminal panel, and safe
system-terminal launch are implemented through the native backend. TextEx does
not embed an external language-server process.

The terminal panel draws with xterm.js, which loads when the panel first opens,
and runs a pseudo terminal on this computer. For an SSH project that terminal
runs its own `ssh` login instead of using the project connection: it can ask for
a password, and a dropped project connection does not end programs running in it.
Output is raw bytes, and reading pauses once about 1 MB waits to be drawn.

On macOS a normal main-window close is a hide operation. The Dock reopen event
restores the existing window and renderer state. Explicit Quit remains a
separate lifecycle path that confirms dirty documents and closes the active
native project before process exit. Windows and Linux close the window and exit.
