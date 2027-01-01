use tauri::State;

use crate::{
    error::AppResult,
    models::{BibEntry, CitationUsage, LabelInfo},
    services::{
        project_index::ProjectIndexState,
        references::{self, ReferenceIndexState},
    },
    state::AppState,
};

#[tauri::command]
pub async fn parse_bib_file(
    project_state: State<'_, AppState>,
    file_path: String,
) -> AppResult<Vec<BibEntry>> {
    // Keep validation and the bounded bibliography read in one project
    // activation; otherwise close/open could occur between canonicalization
    // and reading and return content from the previous project.
    let _project_operation = project_state.lock_project_operation().await;
    references::parse_bib_file(project_state.inner(), &file_path).await
}

#[tauri::command]
pub async fn find_bib_in_project(
    project_state: State<'_, AppState>,
    project_index: State<'_, ProjectIndexState>,
    reference_index: State<'_, ReferenceIndexState>,
    project_root: String,
) -> AppResult<Vec<BibEntry>> {
    Ok(references::active_project_index(
        project_state.inner(),
        project_index.inner(),
        reference_index.inner(),
        &project_root,
    )
    .await?
    .bib_entries)
}

#[tauri::command]
pub async fn scan_labels(
    project_state: State<'_, AppState>,
    project_index: State<'_, ProjectIndexState>,
    reference_index: State<'_, ReferenceIndexState>,
    project_root: String,
) -> AppResult<Vec<LabelInfo>> {
    Ok(references::active_project_index(
        project_state.inner(),
        project_index.inner(),
        reference_index.inner(),
        &project_root,
    )
    .await?
    .labels)
}

#[tauri::command]
pub async fn scan_citations(
    project_state: State<'_, AppState>,
    project_index: State<'_, ProjectIndexState>,
    reference_index: State<'_, ReferenceIndexState>,
    project_root: String,
) -> AppResult<Vec<CitationUsage>> {
    Ok(references::active_project_index(
        project_state.inner(),
        project_index.inner(),
        reference_index.inner(),
        &project_root,
    )
    .await?
    .citations)
}
