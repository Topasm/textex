//! Literal text search over the files of the open project.
//!
//! The search runs where the project is, so an SSH project sends back only the
//! matching lines. Limits keep one search from reading a data directory for
//! minutes, and the result says when a limit was reached.

use std::{
    cmp::Reverse,
    collections::HashMap,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppResult},
    models::{DirectoryEntryType, ProjectIndexEntry},
    services::{filesystem, project_index::ProjectIndexState},
    state::AppState,
};

const MAX_QUERY_CHARS: usize = 256;
const MAX_SEARCH_FILE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_MATCHES_PER_FILE: usize = 50;
const MAX_MATCHES: usize = 500;
const MAX_SEARCH_TIME: Duration = Duration::from_secs(15);
const PREVIEW_CHARS_BEFORE: usize = 40;
const PREVIEW_CHARS_MATCH: usize = 200;
const PREVIEW_CHARS_AFTER: usize = 160;

/// Experiment output is often large, so it is searched after everything else.
const DATA_EXTENSIONS: &[&str] = &["csv", "err", "json", "jsonl", "log", "ndjson", "out", "tsv"];

/// Formats that never hold readable text, skipped without opening them.
const BINARY_EXTENSIONS: &[&str] = &[
    "bin",
    "bmp",
    "bz2",
    "ckpt",
    "dll",
    "dylib",
    "eps",
    "exe",
    "gif",
    "gz",
    "h5",
    "hdf5",
    "ico",
    "jar",
    "jpeg",
    "jpg",
    "mat",
    "mov",
    "mp3",
    "mp4",
    "npy",
    "npz",
    "o",
    "onnx",
    "parquet",
    "pdf",
    "pickle",
    "pkl",
    "png",
    "pt",
    "pth",
    "pyc",
    "safetensors",
    "so",
    "sqlite",
    "tar",
    "tgz",
    "tif",
    "tiff",
    "ttf",
    "wav",
    "webp",
    "whl",
    "woff",
    "woff2",
    "xlsx",
    "xz",
    "zip",
    "zst",
];

#[derive(Clone, Default)]
pub struct ProjectSearchState {
    latest_request: Arc<AtomicU64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchRequest {
    /// Grows with every search. A newer request stops the ones before it.
    pub request_id: u64,
    /// An empty query only stops the running search.
    pub query: String,
    #[serde(default)]
    pub match_case: bool,
    /// Editor text that is not on disk yet, by file path.
    #[serde(default)]
    pub unsaved: HashMap<String, String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchResult {
    pub files: Vec<ProjectSearchFile>,
    /// More matches may exist than the ones listed.
    pub truncated: bool,
    /// Text files left out because of their size.
    pub skipped_large_files: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchFile {
    pub path: String,
    pub relative_path: String,
    pub matches: Vec<ProjectSearchMatch>,
}

/// The first match of one line, with the text around it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchMatch {
    /// One-based.
    pub line: usize,
    /// One-based, counted in UTF-16 units like the editor does.
    pub column: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
}

pub async fn search(
    project_state: &AppState,
    index_state: &ProjectIndexState,
    search_state: &ProjectSearchState,
    cache_root: Option<&Path>,
    request: ProjectSearchRequest,
) -> AppResult<ProjectSearchResult> {
    let latest = Arc::clone(&search_state.latest_request);
    latest.fetch_max(request.request_id, Ordering::AcqRel);
    if request.query.trim().is_empty() {
        return Ok(ProjectSearchResult::default());
    }
    let pattern = literal_pattern(&request.query, request.match_case)?;
    let (root, project_epoch, epoch_tracker) = project_state.project_root_epoch()?;
    let entries = index_state
        .snapshot_with_cache(project_state, cache_root)
        .await?
        .entries;

    crate::host::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + MAX_SEARCH_TIME;
        let superseded = || {
            latest.load(Ordering::Acquire) != request.request_id
                || epoch_tracker.load(Ordering::Acquire) != project_epoch
        };
        search_entries(&root, entries, &pattern, &request.unsaved, || {
            superseded() || Instant::now() >= deadline
        })
    })
    .await
    .map_err(|error| AppError::Worker(error.to_string()))
}

fn literal_pattern(query: &str, match_case: bool) -> AppResult<Regex> {
    if query.chars().count() > MAX_QUERY_CHARS || query.contains(['\n', '\r']) {
        return Err(AppError::ProjectIndex(
            "the search text is too long".to_owned(),
        ));
    }
    RegexBuilder::new(&regex::escape(query))
        .case_insensitive(!match_case)
        .build()
        .map_err(|error| AppError::ProjectIndex(error.to_string()))
}

fn search_entries(
    root: &Path,
    mut entries: Vec<ProjectIndexEntry>,
    pattern: &Regex,
    unsaved: &HashMap<String, String>,
    should_stop: impl Fn() -> bool,
) -> ProjectSearchResult {
    let mut result = ProjectSearchResult::default();
    entries.retain(|entry| {
        matches!(entry.entry_type, DirectoryEntryType::File)
            && !has_extension(&entry.name, BINARY_EXTENSIONS)
    });
    entries.sort_by_cached_key(|entry| {
        (
            has_extension(&entry.name, DATA_EXTENSIONS),
            // The document being written usually matters most.
            Reverse(has_extension(&entry.name, &["tex", "bib"])),
            entry.relative_path.clone(),
        )
    });

    let mut remaining = MAX_MATCHES;
    for entry in entries {
        if remaining == 0 || should_stop() {
            result.truncated = true;
            break;
        }
        let limit = MAX_MATCHES_PER_FILE.min(remaining);
        let (matches, more) = if let Some(text) = unsaved.get(&entry.path) {
            find_lines(text, pattern, limit)
        } else if entry.size.is_some_and(|size| size > MAX_SEARCH_FILE_BYTES) {
            result.skipped_large_files += 1;
            continue;
        } else {
            match read_project_text(root, Path::new(&entry.path)) {
                Some(text) => find_lines(&text, pattern, limit),
                None => continue,
            }
        };
        result.truncated |= more;
        if matches.is_empty() {
            continue;
        }
        remaining -= matches.len();
        result.files.push(ProjectSearchFile {
            path: entry.path,
            relative_path: entry.relative_path,
            matches,
        });
    }
    result
}

fn has_extension(name: &str, extensions: &[&str]) -> bool {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extensions
                .iter()
                .any(|candidate| extension.eq_ignore_ascii_case(candidate))
        })
}

/// The index can be older than the disk, so containment is checked again here.
fn read_project_text(root: &Path, path: &Path) -> Option<String> {
    let canonical = dunce::canonicalize(path).ok()?;
    if !canonical.starts_with(root) || !std::fs::metadata(&canonical).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&canonical)
        .ok()?
        .take(MAX_SEARCH_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES {
        return None;
    }
    filesystem::decode_searchable_text(bytes)
}

/// Returns at most `limit` matching lines and whether there are more.
fn find_lines(text: &str, pattern: &Regex, limit: usize) -> (Vec<ProjectSearchMatch>, bool) {
    let mut matches = Vec::new();
    let mut line = 1;
    let mut counted_to = 0;
    let mut position = 0;
    while let Some(found) = pattern.find_at(text, position) {
        if matches.len() == limit {
            return (matches, true);
        }
        let line_start = text[..found.start()].rfind('\n').map_or(0, |at| at + 1);
        let line_end = text[found.end()..]
            .find('\n')
            .map_or(text.len(), |at| found.end() + at);
        line += text.as_bytes()[counted_to..line_start]
            .iter()
            .filter(|byte| **byte == b'\n')
            .count();
        counted_to = line_start;

        let before = &text[line_start..found.start()];
        matches.push(ProjectSearchMatch {
            line,
            column: before.encode_utf16().count() + 1,
            before: preview_before(before),
            matched: clip(found.as_str(), PREVIEW_CHARS_MATCH),
            after: clip(
                text[found.end()..line_end].trim_end_matches('\r'),
                PREVIEW_CHARS_AFTER,
            ),
        });
        if line_end == text.len() {
            break;
        }
        position = line_end + 1;
    }
    (matches, false)
}

fn preview_before(before: &str) -> String {
    let before = before.trim_start();
    match before.char_indices().rev().nth(PREVIEW_CHARS_BEFORE - 1) {
        Some((start, _)) if start > 0 => format!("…{}", &before[start..]),
        _ => before.to_owned(),
    }
}

fn clip(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::*;

    fn request(request_id: u64, query: &str) -> ProjectSearchRequest {
        // The shape the renderer sends, locally and over SSH.
        serde_json::from_value(serde_json::json!({
            "requestId": request_id, "query": query, "matchCase": false, "unsaved": {}
        }))
        .unwrap()
    }

    fn lines(text: &str, query: &str, match_case: bool) -> Vec<(usize, usize)> {
        find_lines(text, &literal_pattern(query, match_case).unwrap(), 50)
            .0
            .into_iter()
            .map(|found| (found.line, found.column))
            .collect()
    }

    #[test]
    fn reports_one_match_per_line_at_editor_columns() {
        let text = "alpha\r\n  한😀 Alpha alpha\n\nx.alpha";
        assert_eq!(lines(text, "alpha", false), [(1, 1), (2, 7), (4, 3)]);
        assert_eq!(lines(text, "Alpha", true), [(2, 7)]);
        // The query is text, not a pattern.
        assert_eq!(lines(text, ".alpha", false), [(4, 2)]);
        assert_eq!(lines("a\n", "\\b", false), []);
    }

    #[test]
    fn clips_long_lines_around_the_match() {
        let text = format!("{}needle{}", "가".repeat(500), "b".repeat(500));
        let (matches, more) = find_lines(&text, &literal_pattern("needle", true).unwrap(), 5);
        assert!(!more);
        assert_eq!(matches[0].column, 501);
        assert_eq!(matches[0].before.chars().count(), PREVIEW_CHARS_BEFORE + 1);
        assert_eq!(matches[0].matched, "needle");
        assert_eq!(matches[0].after.chars().count(), PREVIEW_CHARS_AFTER + 1);
    }

    #[test]
    fn stops_at_the_limit_and_says_so() {
        let text = "hit\n".repeat(60);
        let pattern = literal_pattern("hit", true).unwrap();
        let (matches, more) = find_lines(&text, &pattern, 50);
        assert_eq!((matches.len(), more), (50, true));
        assert!(!find_lines(&text, &pattern, 60).1);
    }

    #[tokio::test]
    async fn searches_project_text_and_prefers_unsaved_text() {
        let temporary = tempdir().unwrap();
        let root = dunce::canonicalize(temporary.path()).unwrap();
        fs::create_dir(root.join("logs")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join("logs/run.log"), "needle in a log").unwrap();
        fs::write(root.join("a.py"), "needle = 1").unwrap();
        fs::write(root.join("main.tex"), "old needle").unwrap();
        fs::write(root.join("data.dat"), b"needle\0\x01\xff").unwrap();
        fs::write(root.join("x.npz"), "needle").unwrap();
        fs::write(root.join(".git/config"), "needle").unwrap();

        let state = AppState::default();
        state.set_project_root(root.clone()).unwrap();
        let index = ProjectIndexState::default();
        let searches = ProjectSearchState::default();
        let found = search(&state, &index, &searches, None, request(1, "NEEDLE"))
            .await
            .unwrap();
        let names = |result: &ProjectSearchResult| {
            result
                .files
                .iter()
                .map(|file| file.relative_path.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&found), ["main.tex", "a.py", "logs/run.log"]);
        assert!(!found.truncated);

        let mut edited = request(2, "needle");
        edited.unsaved.insert(
            filesystem::path_to_string(&root.join("main.tex")).unwrap(),
            "nothing here".to_owned(),
        );
        // Text for a path outside the project index is never searched.
        edited
            .unsaved
            .insert("/elsewhere.tex".to_owned(), "needle".to_owned());
        let found = search(&state, &index, &searches, None, edited)
            .await
            .unwrap();
        assert_eq!(names(&found), ["a.py", "logs/run.log"]);

        // A request that a newer one already replaced reads nothing.
        let stale = search(&state, &index, &searches, None, request(1, "needle"))
            .await
            .unwrap();
        assert!(stale.files.is_empty() && stale.truncated);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_link_out_of_the_project() {
        let temporary = tempdir().unwrap();
        let base = dunce::canonicalize(temporary.path()).unwrap();
        let root = base.join("project");
        fs::create_dir(&root).unwrap();
        fs::write(base.join("secret.txt"), "needle").unwrap();
        std::os::unix::fs::symlink(base.join("secret.txt"), root.join("link.txt")).unwrap();
        assert_eq!(read_project_text(&root, &root.join("link.txt")), None);
    }
}
