/** Editor language ids TextEx assigns to project files. */

const LANGUAGE_BY_EXTENSION: ReadonlyMap<string, string> = new Map(
  Object.entries({
    tex: 'latex',
    ltx: 'latex',
    latex: 'latex',
    sty: 'latex',
    cls: 'latex',
    clo: 'latex',
    def: 'latex',
    dtx: 'latex',
    ins: 'latex',
    tikz: 'latex',
    pgf: 'latex',
    bbl: 'latex',
    aux: 'latex',
    bib: 'bibtex',
    py: 'python',
    pyi: 'python',
    pyw: 'python',
    r: 'r',
    jl: 'julia',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    sbatch: 'shell',
    slurm: 'shell',
    c: 'cpp',
    h: 'cpp',
    cc: 'cpp',
    cpp: 'cpp',
    cxx: 'cpp',
    hh: 'cpp',
    hpp: 'cpp',
    cu: 'cpp',
    cuh: 'cpp',
    rs: 'rust',
    go: 'go',
    java: 'java',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    lua: 'lua',
    sql: 'sql',
    html: 'html',
    htm: 'html',
    css: 'css',
    xml: 'xml',
    svg: 'xml',
    md: 'markdown',
    markdown: 'markdown',
    json: 'json',
    jsonl: 'json',
    ipynb: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'ini',
    ini: 'ini',
    cfg: 'ini',
    conf: 'ini'
  })
)

/** Documents people write in LaTeX, as opposed to generated or docstrip files. */
const LATEX_DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  'tex',
  'ltx',
  'latex',
  'sty',
  'cls',
  'tikz',
  'pgf'
])

const LANGUAGE_BY_FILE_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries({
    dockerfile: 'dockerfile',
    '.bashrc': 'shell',
    '.bash_profile': 'shell',
    '.profile': 'shell',
    '.zshrc': 'shell',
    '.latexmkrc': 'perl',
    latexmkrc: 'perl'
  })
)

const PROSE_LANGUAGES: ReadonlySet<string> = new Set(['latex', 'bibtex', 'markdown', 'plaintext'])

function fileNameOf(filePath: string): string {
  return (filePath.split(/[\\/]/).at(-1) ?? '').toLocaleLowerCase('en-US')
}

function extensionOf(filePath: string): string {
  const name = fileNameOf(filePath)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1) : ''
}

/** An unsaved document is LaTeX; a file of an unknown type is plain text. */
export function documentLanguage(filePath: string | null): string {
  if (!filePath) return 'latex'
  return (
    LANGUAGE_BY_FILE_NAME.get(fileNameOf(filePath)) ??
    LANGUAGE_BY_EXTENSION.get(extensionOf(filePath)) ??
    'plaintext'
  )
}

/**
 * Whether LaTeX-only features such as the formatter, outline, and math preview
 * apply. An unsaved document is LaTeX.
 */
export function isLatexDocument(filePath: string | null): boolean {
  return !filePath || LATEX_DOCUMENT_EXTENSIONS.has(extensionOf(filePath))
}

/** Whether spelling is worth checking, which it is not in code and data. */
export function isProseDocument(filePath: string | null): boolean {
  return !isDataTablePath(filePath) && PROSE_LANGUAGES.has(documentLanguage(filePath))
}

/** Delimited data files that open as a table. */
export function isDataTablePath(filePath: string | null): boolean {
  return Boolean(filePath && ['csv', 'tsv'].includes(extensionOf(filePath)))
}
