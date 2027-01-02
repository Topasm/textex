import type { PdfExportResult, PdfShareResult } from '../../shared/pdfExport'
import type { NativeContextMenuRequest } from '../../shared/contextMenu'
import {
  AppCommandId,
  AiCliStatus,
  AiContextEntry,
  AiCustomProcessRequest,
  AiProcessRequest,
  ResearchChatRequest,
  ResearchChatResponse,
  ZoteroPlanRequest,
  ZoteroMutationPlan,
  ZoteroMutationResult,
  ResearchChatSession,
  ResearchChatSessionScope,
  ResearchChatSessionSnapshot,
  ClaudeTerminalRequest,
  ClaudeTerminalResult,
  CodexTerminalRequest,
  CodexTerminalResult,
  SyncTeXForwardResult,
  SyncTeXInverseResult,
  SyncTeXLineMapEntry,
  DirectoryEntry,
  DirectoryChangeEvent,
  ProjectIndexSnapshot,
  ProjectSearchRequest,
  ProjectSearchResult,
  BibEntry,
  CitationUsage,
  GitFileStatus,
  GitLogEntry,
  UserSettings,
  RecentProjectUpdates,
  RemoteDirectoryListing,
  RemoteStatus,
  LabelInfo,
  PackageData,
  CitationGroup,
  ZoteroSearchResult,
  ZoteroSyncResult,
  ZoteroSaveResult,
  ZoteroLibrary,
  ZoteroCollectionItemsPage,
  ZoteroItemDetail,
  OnlineReference,
  ReferenceAddResult,
  ResearchConfig,
  ResearchProfile,
  ResearchSourceIndex,
  ResearchSourceGitResult,
  HistoryItem,
  RecoveryItem,
  RecoverySnapshot,
  SectionNode,
  AppUpdateActionResult,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  TectonicCacheStatus
} from '../../shared/types'
import { Template } from '../../shared/templates'
import type { PerformanceMemorySample, RuntimePerformanceReport } from '../../shared/performance'
import type {
  CompileDiagnosticsEvent,
  CompileLogEvent,
  CompileRequest,
  CompileResponse
} from '../../shared/compileProtocol'
import type { SubmissionCheckRequest, SubmissionCheckResult } from '../../shared/submissionCheck'

export interface OpenFileResult {
  content: string
  filePath: string
  warnLargeFile?: boolean
}

export interface SaveResult {
  success: boolean
}

export interface SaveAsResult {
  filePath: string
}

export interface GitStatusResult {
  branch: string
  files: GitFileStatus[]
  staged: string[]
  modified: string[]
  not_added: string[]
}

export interface GitRemoteStatus {
  remote: string | null
  upstream: string | null
  ahead: number
  behind: number
}

/** Directions accepted by Tauri when resizing a frameless desktop window. */
export type WindowResizeDirection =
  'East' | 'North' | 'NorthEast' | 'NorthWest' | 'South' | 'SouthEast' | 'SouthWest' | 'West'

/** Typed renderer boundary implemented by the Tauri adapter. */
export interface DesktopApi {
  /** Resolves when the OS menu closes; activation may arrive on a separate event channel. */
  showContextMenu(
    request: NativeContextMenuRequest,
    onSelect: (id: string) => void,
    signal?: AbortSignal
  ): Promise<void>
  // File System
  openFile(): Promise<OpenFileResult | null>
  saveFile(content: string, filePath: string): Promise<SaveResult>
  /** Imports bytes without JSON expansion and returns the collision-safe destination path. */
  writeFileBinary(filePath: string, data: Uint8Array): Promise<SaveAsResult>
  saveFileBatch(files: Array<{ content: string; filePath: string }>): Promise<SaveResult>
  saveFileAs(content: string): Promise<SaveAsResult | null>
  createTemplateProject(
    templateName: string,
    content: string,
    files?: Record<string, string>
  ): Promise<{ projectPath: string; filePath: string } | null>
  readFile(filePath: string): Promise<OpenFileResult>
  openDirectory(): Promise<string | null>
  /** Hosts configured in the user's SSH configuration. */
  /** Reports the open SSH project's connection; returns an unsubscribe function. */
  onRemoteStatus(cb: (status: RemoteStatus) => void): () => void
  remoteListHosts(): Promise<string[]>
  /** Connects to `host`; a null path lists the remote home directory. */
  remoteListDirectories(host: string, path: string | null): Promise<RemoteDirectoryListing>
  /** Activates a dialog-authorized or native-persisted recent project root. */
  activateProject(projectPath: string): Promise<string>
  /** Returns the native project authority after an activation attempt. */
  getActiveProject(): Promise<string | null>
  /** Closes the trusted project session and all native project resources. */
  deactivateProject(): Promise<{ success: boolean }>
  createFile(filePath: string): Promise<{ success: boolean }>
  createDirectory(dirPath: string): Promise<{ success: boolean }>
  copyFile(source: string, dest: string): Promise<{ success: boolean }>
  renamePath(source: string, destination: string): Promise<{ success: boolean }>
  deletePath(path: string): Promise<{ success: boolean }>
  readFileBase64(filePath: string): Promise<{ data: string; mimeType: string }>
  readCompiledPdf(filePath: string): Promise<{ data: Uint8Array; mimeType: string }>
  readDirectory(dirPath: string): Promise<DirectoryEntry[]>
  watchDirectory(dirPath: string): Promise<{ success: boolean }>
  unwatchDirectory(): Promise<{ success: boolean }>
  onDirectoryChanged(cb: (change: DirectoryChangeEvent) => void): void
  removeDirectoryChangedListener(): void
  /** Lazily builds or restores the native flat project metadata index. */
  getProjectIndex(): Promise<ProjectIndexSnapshot>
  searchProject(request: ProjectSearchRequest): Promise<ProjectSearchResult>

  // Compilation
  compile(request: CompileRequest): Promise<CompileResponse>
  /**
   * Stops the compile with this request id. Resolves to whether a running
   * compiler process was signalled; the original `compile` call then rejects
   * with `compilationCancelled` (or `compilationSuperseded` if it was queued).
   */
  cancelCompile(requestId: number): Promise<boolean>
  tectonicCacheStatus(): Promise<TectonicCacheStatus>
  tectonicCacheReset(): Promise<TectonicCacheStatus>
  onCompileLog(cb: (event: CompileLogEvent) => void): void
  removeCompileLogListener(): void
  onDiagnostics(cb: (event: CompileDiagnosticsEvent) => void): void
  removeDiagnosticsListener(): void
  runSubmissionCheck(request: SubmissionCheckRequest): Promise<SubmissionCheckResult>

  // SyncTeX
  synctexForward(texFile: string, line: number): Promise<SyncTeXForwardResult | null>
  synctexInverse(
    texFile: string,
    page: number,
    x: number,
    y: number
  ): Promise<SyncTeXInverseResult | null>
  synctexBuildLineMap(texFile: string): Promise<SyncTeXLineMapEntry[]>

  // Settings
  loadSettings(): Promise<UserSettings>
  saveSettings(partial: Partial<UserSettings>): Promise<UserSettings>
  setTheme(theme: UserSettings['theme']): Promise<void>
  addRecentProject(projectPath: string): Promise<UserSettings>
  removeRecentProject(projectPath: string): Promise<UserSettings>
  updateRecentProject(projectPath: string, updates: RecentProjectUpdates): Promise<UserSettings>

  // BibTeX
  parseBibFile(filePath: string): Promise<BibEntry[]>
  findBibInProject(projectRoot: string): Promise<BibEntry[]>

  // Labels
  scanLabels(projectRoot: string): Promise<LabelInfo[]>
  scanCitations(projectRoot: string): Promise<CitationUsage[]>

  // Package Data
  loadPackageData(packageNames: string[]): Promise<Record<string, PackageData>>

  // Spell Check
  spellInit(language: string): Promise<{ success: boolean }>
  spellCheck(words: string[]): Promise<string[]>
  spellSuggest(word: string): Promise<string[]>
  spellAddWord(word: string): Promise<{ success: boolean }>
  spellSetLanguage(language: string): Promise<{ success: boolean }>

  // Git
  gitIsRepo(workDir: string): Promise<boolean>
  gitInit(workDir: string): Promise<{ success: boolean }>
  gitStatus(workDir: string): Promise<GitStatusResult>
  gitRemoteStatus(workDir: string): Promise<GitRemoteStatus>
  gitFetch(workDir: string): Promise<GitRemoteStatus>
  gitPull(workDir: string): Promise<GitRemoteStatus>
  gitPush(workDir: string): Promise<GitRemoteStatus>
  gitStage(workDir: string, filePath: string): Promise<{ success: boolean }>
  gitUnstage(workDir: string, filePath: string): Promise<{ success: boolean }>
  gitCommit(workDir: string, message: string): Promise<{ success: boolean }>
  gitFileLog(workDir: string, filePath: string): Promise<GitLogEntry[]>

  // Auto Update
  updateCheck(): Promise<AppUpdateCheckResult>
  updateDownload(
    onProgress?: (progress: AppUpdateDownloadProgress) => void
  ): Promise<AppUpdateActionResult>
  updateInstall(): Promise<AppUpdateActionResult>
  onAppCommand(cb: (command: AppCommandId) => void): void
  removeAppCommandListener(): void
  minimizeWindow(): Promise<void>
  toggleMaximizeWindow(): Promise<void>
  startWindowDragging(): Promise<void>
  startWindowResize(direction: WindowResizeDirection): Promise<void>
  hideWindow(): Promise<void>
  requestWindowClose(): Promise<void>
  exitApp(): Promise<{ success: boolean }>
  onWindowCloseRequested(cb: () => boolean | Promise<boolean>): void
  removeWindowCloseRequestedListener(): void

  // Export
  exportPdf(pdfPath: string, openFolder: boolean): Promise<PdfExportResult | null>
  sharePdf(data: Uint8Array, fileName: string): Promise<PdfShareResult>
  exportDocument(
    inputPath: string,
    format: string
  ): Promise<{ success: boolean; outputPath: string } | null>
  exportOverleafZip(): Promise<{ success: boolean; outputPath: string } | null>

  // Zotero
  zoteroProbe(port?: number): Promise<boolean>
  zoteroSearch(term: string, port?: number): Promise<ZoteroSearchResult[]>
  zoteroSyncCollection(
    collection: string,
    targetFile?: string,
    port?: number
  ): Promise<ZoteroSyncResult>
  zoteroLibraryTree(port?: number): Promise<ZoteroLibrary[]>
  zoteroCollectionItems(
    collection: string,
    offset?: number,
    limit?: number,
    port?: number
  ): Promise<ZoteroCollectionItemsPage>
  zoteroOpenItem(itemKey: string, port?: number): Promise<{ success: boolean }>
  zoteroItemDetail(itemKey: string, port?: number): Promise<ZoteroItemDetail>
  zoteroAddToProject(citekey: string, port?: number): Promise<ReferenceAddResult>
  zoteroSaveOnline(reference: OnlineReference, port?: number): Promise<ZoteroSaveResult>
  zoteroApplyMutationPlan(plan: ZoteroMutationPlan): Promise<ZoteroMutationResult>
  researchSearchOnline(query: string): Promise<OnlineReference[]>
  researchAddOnline(reference: OnlineReference): Promise<ReferenceAddResult>
  researchLoadConfig(): Promise<ResearchConfig>
  researchSaveConfig(config: ResearchConfig): Promise<ResearchConfig>
  researchProfileLoad(): Promise<ResearchProfile>
  researchProfileSave(profile: ResearchProfile): Promise<ResearchProfile>
  researchChatSessionLoad(): Promise<ResearchChatSessionSnapshot>
  researchChatSessionSave(
    scope: ResearchChatSessionScope,
    session: ResearchChatSession
  ): Promise<ResearchChatSessionSnapshot>
  researchChatSessionClear(scope: ResearchChatSessionScope): Promise<ResearchChatSessionSnapshot>
  researchSourceIndex(resourceId: string, localPath: string): Promise<ResearchSourceIndex>
  researchSourceClone(resourceId: string): Promise<ResearchSourceGitResult>
  researchSourceFetch(resourceId: string): Promise<ResearchSourceGitResult>

  // Citation Groups
  loadCitationGroups(projectRoot: string): Promise<CitationGroup[]>
  saveCitationGroups(projectRoot: string, groups: CitationGroup[]): Promise<{ success: boolean }>

  // AI Draft
  aiGenerate(input: string, provider: string, model: string): Promise<{ latex: string }>
  aiSaveApiKey(provider: string, apiKey: string): Promise<{ success: boolean }>
  aiHasApiKey(provider: string): Promise<boolean>
  aiProcess(request: AiProcessRequest): Promise<string>
  aiProcessCustom(request: AiCustomProcessRequest): Promise<string>
  aiResearchChat(request: ResearchChatRequest): Promise<ResearchChatResponse>
  aiCancelResearchChat(requestId: string): Promise<boolean>
  aiPlanZotero(request: ZoteroPlanRequest, port?: number): Promise<ZoteroMutationPlan>
  aiUpdateContext(filePath: string, content: string): Promise<AiContextEntry>
  aiCheckCli(): Promise<AiCliStatus>
  aiCheckCodexCli(): Promise<AiCliStatus>
  aiOpenClaudeTerminal(request: ClaudeTerminalRequest): Promise<ClaudeTerminalResult>
  aiOpenCodexTerminal(request: CodexTerminalRequest): Promise<CodexTerminalResult>

  // Document Structure (fallback outline)
  getDocumentOutline(filePath: string, content: string): Promise<SectionNode[]>

  // Shell
  openExternal(url: string): Promise<{ success: boolean }>
  openProjectTerminal(): Promise<{ success: boolean }>

  // Terminal panel
  /** Starts a shell in the open project, on the SSH host for an SSH project. */
  terminalOpen(
    cols: number,
    rows: number,
    onOutput: (bytes: Uint8Array) => void,
    onExit: (code: number) => void
  ): Promise<number>
  terminalWrite(id: number, data: string): Promise<void>
  terminalResize(id: number, cols: number, rows: number): Promise<void>
  /** Reports output as drawn. Without it the shell stops after about 1 MB. */
  terminalAcknowledge(id: number, bytes: number): Promise<void>
  terminalClose(id: number): Promise<void>

  // Performance diagnostics
  getPerformanceMemory(): Promise<PerformanceMemorySample>

  // History
  getHistoryList(filePath: string): Promise<HistoryItem[]>
  loadHistorySnapshot(filePath: string, snapshotPath: string): Promise<string>

  // Unsaved document crash recovery (native app-local data)
  saveRecoverySnapshot(filePath: string, content: string): Promise<void>
  listRecoverySnapshots(): Promise<RecoveryItem[]>
  loadRecoverySnapshot(id: string): Promise<RecoverySnapshot>
  discardRecoverySnapshot(id: string): Promise<void>
  clearRecoverySnapshot(filePath: string): Promise<void>

  // Templates
  listTemplates(): Promise<Template[]>
  addTemplate(name: string, description: string, content: string): Promise<Template>
  removeTemplate(id: string): Promise<{ success: boolean }>
  importTemplateZip(): Promise<Template | null>
}

declare global {
  interface Window {
    api: DesktopApi
    textexPerformance?: {
      enabled: true
      report(): Promise<RuntimePerformanceReport>
      download(): Promise<RuntimePerformanceReport>
      reset(): void
      captureMemory(): Promise<void>
    }
  }
}
