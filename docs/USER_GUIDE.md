[**한국어**](USER_GUIDE.ko.md) · [← README](../README.md)

# TextEx User Guide

TextEx is a free, local-first Tauri desktop LaTeX editor. It runs on your machine with no account or cloud service. It provides a split-pane interface with a Monaco code editor on the left and live PDF preview on the right, with a bundled [Tectonic](https://tectonic-typesetting.github.io/) engine so you **do not** need to install TeX Live, MiKTeX, or any other TeX distribution. A system pdfLaTeX installation can optionally be selected in Settings and is driven through `latexmk`. Builds that ship an empty support-file seed may use the network on first compile; cached projects can then compile offline.

## Key Features

| Feature | Description |
|---------|-------------|
| **Free & Local-First** | No account or cloud — your documents stay on your machine; first-time TeX support files may be downloaded |
| **Zero Setup** | Bundled Tectonic engine — no TeX installation required |
| **Live PDF Preview** | Auto-compile on save with instant split-pane preview |
| **Scroll Sync** | Bidirectional scroll synchronization between editor and PDF |
| **SyncTeX** | Double-click sentences to sync TeX and PDF; Ctrl+Click for line navigation |
| **Search** | Document/PDF find, reference search, and quick file opening |
| **Monaco Editor** | Syntax highlighting, auto-completion, snippets, Vim mode |
| **Multi-File Projects** | Sidebar file tree with generated outputs hidden, tab bar, `\input`/`\include` navigation |
| **Citations** | BibTeX auto-complete + Zotero integration |
| **Paper Preflight** | Citation provenance, duplicate warnings, and a deterministic submission check |
| **Research & AI** | Crossref/arXiv search plus native HTTP, Claude Code, and Codex CLI assistants |
| **Language & Project Tools** | Native LaTeX outline, completion, diagnostics, and a terminal in the project folder |
| **Git Integration** | Built-in staging, commits, branch status, and confirmed Fetch/Pull/Push |
| **Export** | Create a clean Overleaf source ZIP or convert to DOCX, ODT, HTML, and EPUB via Pandoc |
| **7 Languages** | EN, KO, ES, FR, DE, PT, ZH |

> **Optional integrations:** AI API providers and online reference search require network
> access. Claude Code and Codex CLI features require the corresponding executable on `PATH`;
> the core editor and bundled Tectonic compiler remain local and work without them.

---

## Getting Started

<p align="center">
  <img src="images/home-screen.png" alt="TextEx home screen with search bar, Open Folder, Guided Demo Paper, and New from Template" width="900" />
</p>

### 1. Download & Install

Grab the latest release from the [Releases page](https://github.com/Topasm/textex/releases/latest) or from [GitHub Actions](https://github.com/Topasm/textex/actions/workflows/build.yml) for development builds.

| Platform | File |
|----------|------|
| Windows x64 | `.exe` installer |
| macOS Apple Silicon (arm64) | arm64 `.dmg` |
| Linux x64 | `.AppImage` or `.deb` |

### 2. OS-Specific Setup

**macOS:**
Apps may be quarantined. After installing, run:
```bash
xattr -cr /Applications/TextEx.app
```
Or right-click the app > **Open** > **Open** in Gatekeeper.

Closing the main window hides it and preserves the active project, similar to
other document apps on macOS. Click the Dock icon to restore it; use **TextEx >
Quit TextEx** or `Cmd+Q` to exit the process.

**Linux:**
Make the AppImage executable:
```bash
chmod +x TextEx_*.AppImage
./TextEx_*.AppImage
```

---

## Creating a New Project
- **Open Folder**: Use **Open Folder** on the home screen to select a project directory.
- **Open over SSH**: Edit a paper that lives on a remote Linux computer. See [Working over SSH](#working-over-ssh).
- **Guided Demo Paper**: Create a disposable, compile-ready paper that walks through citations, Research Chat, submission checks, compiler switching, and Overleaf export.
- **Use Templates**: Use **New from Template** to start quickly with a pre-configured LaTeX template (article, beamer, thesis, letter, and more).
- **Learn TextEx**: Open the searchable in-app guide from the home screen, the native **Help** menu,
  the command palette, or `F1`. It documents trackpad gestures alongside their button and keyboard
  alternatives, and includes a persistent 3-minute checklist.

<p align="center">
  <img src="images/template-gallery.png" alt="Template gallery with built-in LaTeX templates" width="900" />
</p>

## Working over SSH

Use this when your experiments, data, and paper are on a remote computer. Files stay there: TextEx
edits and compiles them in place and brings back only what you open, so there is no copy to sync.

1. Make sure `ssh your-server` works in a terminal without asking for a password, and that the server
   has a `Host` entry in `~/.ssh/config`.
2. Choose **Open over SSH** on the home screen, pick the server, and choose the project folder.

- The first connection installs a small helper in `~/.textex-server` on the server. It opens no port
  and stops when you disconnect.
- Files written by your experiments, such as new figures, appear in the file tree by themselves.
- The status bar shows the connection. If it drops, TextEx reconnects by itself and your unsaved text
  stays in the editor. If a file changed on the server in the meantime, TextEx asks which version to keep.
- If the server cannot be reached when TextEx starts, choose **Reconnect**. Your tabs come back once the
  project opens, also when you open it later from the home screen.
- PDFs are compiled on the server. With Tectonic the server needs internet access the first time; with
  pdfLaTeX it needs TeX Live and `latexmk`.
- Servers must run 64-bit Linux (x86_64 or ARM). Research Chat, Zotero project changes, document and
  Overleaf export, and Save As are not available over SSH yet.

### Terminal

The terminal button in the file list opens a shell in the project folder below the editor. For an SSH
project the shell runs on the server, and it can ask for a password.

- Hiding the terminal keeps its programs running. Closing the project or quitting TextEx ends them, so
  start long experiments in `tmux` or with `nohup`.
- On Windows and Linux, copy with Ctrl+Shift+C and paste with Ctrl+Shift+V.
- The buttons at its top right open the system terminal (for SSH they copy the login command), start a
  new shell, and hide the panel.

## Multi-File Projects

Open any folder to get a full project view with sidebar file tree, tabs, and `\input`/`\include` navigation.
When there is no restorable session, TextEx opens a TeX document automatically:
root-level `main.tex`, root-level `root.tex`, then another `.tex` file in stable
project order.
Compiler outputs are kept in an engine-specific TextEx cache instead of beside
your sources. Use the eye button to reveal legacy generated files, or the
archive button to create a clean source ZIP for upload to Overleaf. `.log`, `.out`,
and `.pdf` files count as generated only next to a `.tex` file with the same name,
so experiment logs stay visible.

Click an image or PDF to preview it. Files that are not text, such as `.npz`, do not
open in the editor, so they cannot be damaged by saving.

<p align="center">
  <img src="images/sidebar-files.png" alt="Sidebar file tree with a multi-file LaTeX project" width="900" />
</p>

The sidebar also hosts the document **Outline** with color-coded section bands:

<p align="center">
  <img src="images/sidebar-outline.png" alt="Outline sidebar with section bands" width="900" />
</p>

## Writing Your Document
TextEx features a modern Monaco-based editor with:
- **Syntax Highlighting**: LaTeX syntax coloring through Monaco's local tokenizer.
- **Auto-Completion**: Intelligent suggestions for commands, environments, labels, and citation keys.
- **Snippets**: Quickly insert common patterns (e.g., `begin`, `figure`, `table`).
- **Math Preview**: Lightweight, read-only KaTeX rendering while the cursor is inside `$...$` or `\[...\]`.
- **Paired prose workspace**: Draft in a focused Markdown projection beside a synchronized live
  rendering while `.tex` remains the canonical, safely round-tripped document.
- **Section Highlight**: Color-coded bands for `\section` headings in the gutter.
- **Visual Table Editor**: Click the CodeLens above any `tabular` to open a visual editor.

<p align="center">
  <img src="images/prose-view.png" alt="Paired prose workspace: Markdown projection beside a live rendering" width="900" />
</p>

## Compiling & Previewing
- **Save and share PDF**: The document Save button saves the `.tex` source. Compiled PDFs live in the TextEx application cache under `build/<project>/<engine>/<document>/`, rather than beside the source. Compile the current revision, then use **Save PDF As…** in the PDF toolbar to choose a destination; the dialog starts in the currently opened project folder and the notification shows the saved path. **Save As** for source files, document exports, and Overleaf ZIP exports also start in the project folder. **Share PDF** opens file sharing when supported. Otherwise, it saves a PDF and opens its folder so you can attach the file in your mail or messaging app. Cancelling either dialog does not send anything. Hover over the PDF title to see the compiled cache path.
- **Auto-Compile**: The PDF preview updates automatically when you save (`Ctrl+S`).
- **Manual Compile**: Press `Ctrl+Enter` to force a compilation at any time.
- **PDF View Modes**: Switch between continuous scroll and single-page view in Settings > General & Appearance.

## Scroll Sync

<p align="center">
  <img src="images/settings-appearance.png" alt="Settings — General & Appearance tab with theme, PDF view mode, and scroll options" width="900" />
</p>

Enable **Scroll Sync** in Settings > General & Appearance to keep the editor and PDF aligned:
- Scrolling in the **editor** automatically scrolls the PDF to the matching content.
- Scrolling in the **PDF** automatically scrolls the editor to the corresponding source line.
- Uses a precomputed SyncTeX line map for instant lookups (no lag).
- Built-in feedback loop prevention — no bouncing or jittering.

## SyncTeX (Click-to-Jump)
- **Sentence sync**: Double-click text in either the PDF or TeX editor to highlight and reveal the corresponding sentence on the other side. Wrapped text and common TeX formatting are supported. When text cannot be matched (for example, generated macros or equations), SyncTeX falls back to the source line. Recompile after editing the source to refresh the mapping.
- **PDF workspace**: Click **PDF** in the top toolbar to hide the source and side panels. Double-click sentences to edit manually or with AI while keeping the PDF full width. Use **Edit source** in the PDF toolbar for equations, tables, figures, citations, or document structure. The compact panel shows the filename and save status; **Save and refresh PDF** applies the changes, and Escape returns to the PDF. The source editor and its undo history stay mounted. File navigation and research panels remain available from the toolbar; **Hide panels** returns to the focused PDF view. This edits the project's TeX source and recompiles it; arbitrary PDFs without corresponding source are not editable this way.

<p align="center">
  <img src="images/pdf-workspace.png" alt="Focused PDF workspace with the Edit source control" width="900" />
</p>

- **Edit from the PDF**: Double-click a PDF sentence to open a prefilled editor. Choose **Edit manually** or **Polish with AI**, review the sentence, then **Apply and refresh PDF**. Only the matched TeX sentence changes; the original PDF's source document is compiled again. Keep LaTeX formatting commands intact in the field. AI must be enabled in Settings, and suggestions are never applied automatically. Use **Reset draft** to start again, or **Ctrl/⌘+Enter** to apply the revised sentence. The panel shows the applied sentence and offers **Undo this edit** and **Done**. Uncertain mappings and source changes disable editing rather than replacing a guessed source range.
- **PDF selection → source highlight**: Drag to select PDF text and highlight the corresponding TeX passage. Switching to Markdown selects the same sentence or paragraph. Text that differs from the source, such as macros or equations, falls back to source-line highlighting. This temporary selection is not saved to the file.
- **Code to PDF**: Click the "Sync Code to PDF" toolbar button to highlight the current line in the PDF.
- **PDF to Code**: `Ctrl+Click` anywhere on the PDF to jump to the corresponding source line.

<p align="center">
  <img src="images/synctex-highlight.png" alt="Ctrl+click on the PDF jumps to and highlights the source line" width="900" />
</p>

## Inserting Images (Smart Drop & Paste)
- Simply **drag and drop** an image file from your computer directly into the editor, or
  **paste** a screenshot or copied image with `Ctrl+V` (`Cmd+V` on macOS).
- TextEx will automatically:
  1. Copy the image to an `images/` folder in your project. A pasted bitmap with no file name
     is saved as `pasted-YYYYMMDD-HHMMSS` plus the clipboard's own image extension.
  2. Insert a complete `\begin{figure} ... \end{figure}` snippet at the cursor.
- For a figure that is already in the project, drag it from the file tree into the editor, or choose
  **Insert as figure** in its preview or right-click menu.

## Managing Citations
- **BibTeX Support**: TextEx detects `.bib` files and auto-completes `\cite{...}` keys.

- **Citation Details**: Click a citation in the PDF preview to see its title, authors, year, and journal without scrolling to the bibliography. The popup stays open until you dismiss it with Escape, its close button, or a click outside; a DOI button opens the original source when available. With Zotero enabled in Settings → AI & Integrations, exact DOI, arXiv ID, or citation-key matches in My Library add Zotero metadata, an expandable abstract, and an **Open in Zotero** button. Library reads share the reference sidebar's cache, and project metadata remains available when Zotero is offline. Hover still provides a quick preview. Hyperref and biblatex citation links use the project bibliography, and numeric citation groups can also resolve through the `.aux` labels. Missing bibliography details are shown explicitly. Ordinary section links keep their navigation behavior.
- **Zotero Integration**:
  1. Ensure Zotero with Better BibTeX is running.
  2. Open **References** in the left sidebar to search the project and Zotero together; Crossref/arXiv appears as an online fallback.
  3. Drag a paper into the editor or use its citation action in References.
  4. Save online results to Zotero independently, or add them directly to the project bibliography.

<p align="center">
  <img src="images/references-panel.png" alt="References sidebar showing the project bibliography and a Zotero library" width="900" />
</p>

## Productivity Tools

- **Search**: Find text inside the active TeX/Markdown editor or PDF viewer; search papers in References. Open project files with `Ctrl/Cmd+P`, and commands with `Ctrl/Cmd+Shift+P`.
- **Find in Project**: `Ctrl/Cmd+Shift+H` searches the text of every file in the project, including text you have not saved yet. Press Enter to go to the line. For a project over SSH, the host does the search. Binary files, hidden folders and files over 20 MB are left out, and results stop at 500 lines or after 15 seconds.
- **Code and data files**: Scripts and configuration files open with coloring for their own language. CSV and TSV files open as a read-only table that updates when the file changes on disk; click a column title to sort, use **Filter rows** to narrow the table, and **Copy as LaTeX** to copy the rows shown as a `booktabs` table (up to 100 rows). Choose **Text** above the table to edit the raw file.
- **Working beside the paper**: **Hide preview** in the toolbar folds the PDF away so code and tables get the full width. Compiling while code or a CSV file is open rebuilds the paper you compiled last.
- **Todo Panel**: Track writing tasks in the sidebar.
- **Notes Panel**: Track TODO items and keep project memos. Use **Import PDF annotations** to select a reviewed PDF and append comments and highlights to `TODO.md` as review checkboxes, with page numbers and authors. Existing notes are preserved; each import appends a new section. Marked text is approximate context and may include surrounding text. Flattened annotations cannot be recovered, and password-protected PDFs must be unlocked first. Import supports PDFs up to 20 MB, 2,000 pages and 5,000 annotations.
- **Timeline**: View local file history and revert to any previous save.

<p align="center">
  <img src="images/timeline-panel.png" alt="Timeline sidebar with local saves and commits" width="900" />
</p>

- **Git Panel**: Stage and commit locally, inspect upstream divergence, Fetch, or confirm safe Pull/Push operations. Pull requires a clean worktree and uses fast-forward only; TextEx never force-pushes.

<p align="center">
  <img src="images/git-panel.png" alt="Git panel with a pending change" width="900" />
</p>

- **Research Chat**: Ask about the paper, the current document, or attached references. Choose a global default provider/model independently from API-key and CLI connection setup; Research Chat can override that target for one conversation without changing the global default.
- **Three-pane layout**: A pinned research panel opens as a third column, so the editor, the PDF, and the panel stay visible together; drag the dividers to share the width. When the window is too narrow for three columns, the panel moves into the PDF column behind a **PDF / Research** tab strip instead of covering the PDF. Unpin the panel to get the auto-hide rail that slides over the PDF on hover.

<p align="center">
  <img src="images/research-panel.png" alt="Research chat panel" width="900" />
</p>

---

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl/Cmd + S` | Save |
| `Ctrl/Cmd + Enter` | Compile |
| `Ctrl/Cmd + L` | Toggle log panel |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + F` | Find in current document |
| `Ctrl/Cmd + Shift + C` | Search citations |
| `Ctrl/Cmd + Shift + H` | Find in project |
| `Ctrl/Cmd + Shift + F` | Search PDF text |
| `Shift + Alt + F` | Format document |
| `Ctrl/Cmd + 0` | Fit PDF to width |
| `Ctrl/Cmd + 9` | Fit PDF to height |

---

## Documentation

- [Development Guide](DEVELOPMENT.md)
- [Architecture](ARCHITECTURE.md)
- [File Structure](FILE_STRUCTURE.md)
- [IPC Specification](IPC_SPEC.md)
- [Tech Stack](TECH_STACK.md)
- [UI Specification](UI_SPEC.md)
- [Settings Reference](SETTINGS.md)
- [Packaging](PACKAGING.md)
- [Zotero Integration](ZOTERO.md)
- [Research Profile & Chat](RESEARCH_PROFILE.md)
- [CLI Reference](CLI.md)
- [MCP Server](MCP.md)
- [Licenses](LICENSES.md)
- [TODO / Status](TODO.md)
