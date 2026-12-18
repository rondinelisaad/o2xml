mod audit;
mod startup_window;

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    env,
    ffi::OsString,
    fs,
    io::{Cursor, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::SystemTime,
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use image::{ImageFormat, ImageReader, Limits};
use quick_xml::{events::Event, Reader, XmlVersion};
use serde::{Deserialize, Serialize};
use tauri::{path::BaseDirectory, AppHandle, Manager, State};
#[cfg(windows)]
use tauri::{Emitter, EventTarget};
use tracing_subscriber::EnvFilter;
use xml_author::AuthorDocument;
use xml_diff::{DiffHighlights, XmlDiffHunk, XmlDiffOptions, XmlDiffReport};
use xml_document::{LineIndex, XmlDocument};
use xml_domain::{Diagnostic, OutlineEntry, Revision, Severity};
use xml_dtd::{DtdIndexEngine, DtdIndexRequest, Libxml2DtdIndexEngine};
use xml_framework::{FrameworkRegistry, ValidationLanguage};
use xml_grid::XmlGrid;
use xml_jats::JatsInspection;
use xml_packtools::{PacktoolsProcessEngine, ENGINE as PACKTOOLS_ENGINE, PACKTOOLS_VERSION};
use xml_project::{ProjectManifest, TransformEngine, TransformMediaType};
use xml_resource::{CatalogResolver, ResourcePolicy};
use xml_schema::{AttributeUse, ExpandedName, SchemaIndex, ValueConstraint};
use xml_schematron::{parse_svrl, SchXsltProcessEngine, SchXsltRequest};
use xml_transform::{
    LibxsltProcessEngine, LibxsltRequest, SaxonProcessEngine, SaxonXQueryEngine, TransformRequest,
    XQueryRequest,
};
use xml_validation::{GrammarReference, Libxml2ProcessEngine, ValidationEngine, ValidationRequest};
use xml_xpath::{Libxml2XPathEngine, XPathEngine, XPathReport, XPathRequest, XPathValue};
use xml_xsd::{Libxml2XsdIndexEngine, XsdIndexEngine, XsdIndexRequest};

#[derive(Default)]
struct AppState {
    next_id: AtomicU64,
    pending_open_paths: Mutex<Vec<String>>,
    #[cfg(windows)]
    reopening_main_window: std::sync::atomic::AtomicBool,
    documents: Mutex<HashMap<u64, XmlDocument>>,
    file_stamps: Mutex<HashMap<u64, FileStamp>>,
    project: Mutex<Option<OpenedProject>>,
    dtd_indexes: Mutex<HashMap<(String, Option<String>), SchemaIndex>>,
    xsd_indexes: Mutex<HashMap<String, SchemaIndex>>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum FileStamp {
    Missing,
    Present {
        len: u64,
        modified: Option<SystemTime>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExternalChangePayload {
    status: ExternalChangeStatus,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
enum ExternalChangeStatus {
    Unchanged,
    Modified,
    Deleted,
}

#[derive(Clone)]
struct OpenedProject {
    root: PathBuf,
    manifest: ProjectManifest,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentPayload {
    id: u64,
    name: String,
    path: Option<String>,
    text: String,
    revision: Revision,
    dirty: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisPayload {
    revision: Revision,
    diagnostics: Vec<Diagnostic>,
    outline: Vec<OutlineEntry>,
    jats_inspection: Option<JatsInspection>,
    framework_stages: Vec<FrameworkStagePayload>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameworkStagePayload {
    id: String,
    label: String,
    engine: &'static str,
    status: FrameworkStageStatus,
    diagnostics: Vec<Diagnostic>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
enum FrameworkStageStatus {
    Passed,
    Failed,
    Unavailable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectPayload {
    path: String,
    manifest: ProjectManifest,
    files: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransformPayload {
    revision: Revision,
    scenario: String,
    engine: &'static str,
    media_type: TransformMediaType,
    output_path: String,
    bytes_written: usize,
    preview: String,
    preview_truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct XQueryPayload {
    revision: Revision,
    engine: &'static str,
    bytes: usize,
    preview: String,
    truncated: bool,
}

#[derive(Debug, Deserialize)]
struct DiffSources {
    left: String,
    right: String,
}

impl DiffSources {
    fn check_size(&self) -> Result<(), String> {
        const MAX_DESKTOP_DIFF_BYTES: usize = 32 * 1024 * 1024;
        if self.left.len() > MAX_DESKTOP_DIFF_BYTES || self.right.len() > MAX_DESKTOP_DIFF_BYTES {
            return Err("comparison requires UTF-8 documents of at most 32 MiB each".to_owned());
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffPayload {
    report: XmlDiffReport,
    highlights: DiffHighlights,
    line_pairs: Vec<[usize; 2]>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GridPayload {
    revision: Revision,
    grid: XmlGrid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GridEditPayload {
    revision: Revision,
    text: String,
    schema_validated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthorPayload {
    revision: Revision,
    document: AuthorDocument,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthorPreviewPayload {
    revision: Revision,
    engine: &'static str,
    html: String,
    stylesheet: String,
    assets: Vec<AuthorPreviewAsset>,
    assets_skipped: usize,
    views: Vec<AuthorPreviewView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthorPreviewView {
    language: String,
    html: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthorPreviewAsset {
    source: String,
    data_uri: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthorEditPayload {
    revision: Revision,
    text: String,
    schema_validated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DtdCompletionPayload {
    revision: Revision,
    children: Vec<String>,
    attributes: Vec<DtdAttributePayload>,
    can_close: bool,
    accepts_any: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DtdAttributePayload {
    name: String,
    required: bool,
    values: Vec<String>,
    default_value: Option<String>,
    fixed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct XsdCompletionPayload {
    revision: Revision,
    children: Vec<ExpandedName>,
    attributes: Vec<XsdAttributePayload>,
    can_close: bool,
    accepts_any: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct XsdAttributePayload {
    name: ExpandedName,
    required: bool,
    values: Vec<String>,
    default_value: Option<String>,
    fixed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XsdCompletionContext {
    parent: ExpandedName,
    preceding_children: Vec<ExpandedName>,
    present_attributes: Vec<ExpandedName>,
}

fn display_name(path: Option<&Path>) -> String {
    path.and_then(Path::file_name)
        .and_then(|name| name.to_str())
        .unwrap_or("untitled.xml")
        .to_owned()
}

fn normalized_path(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize()
        .map_err(|error| format!("cannot resolve selected path: {error}"))
}

fn file_stamp(path: &Path) -> FileStamp {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => FileStamp::Present {
            len: metadata.len(),
            modified: metadata.modified().ok(),
        },
        _ => FileStamp::Missing,
    }
}

fn document_payload(id: u64, document: &XmlDocument) -> DocumentPayload {
    DocumentPayload {
        id,
        name: display_name(document.path().map(PathBuf::as_path)),
        path: document
            .path()
            .map(|path| path.to_string_lossy().into_owned()),
        text: document.snapshot().text(),
        revision: document.revision(),
        dirty: document.is_dirty(),
    }
}

fn launch_document_paths(
    arguments: impl IntoIterator<Item = OsString>,
    working_directory: Option<&Path>,
) -> Vec<String> {
    const EXTENSIONS: [&str; 7] = ["xml", "xsd", "xsl", "xslt", "rng", "sch", "dtd"];
    arguments
        .into_iter()
        .skip(1)
        .filter_map(|argument| argument.into_string().ok())
        .filter(|path| {
            !path.starts_with('-')
                && Path::new(path)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        EXTENSIONS
                            .iter()
                            .any(|supported| extension.eq_ignore_ascii_case(supported))
                    })
        })
        .map(|path| match working_directory {
            Some(directory) if !Path::new(&path).is_absolute() => {
                directory.join(&path).to_string_lossy().into_owned()
            }
            _ => path,
        })
        .collect()
}

#[tauri::command]
fn take_pending_open_paths(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let mut paths = state
        .pending_open_paths
        .lock()
        .map_err(|_| "pending document paths are unavailable".to_owned())?;
    Ok(std::mem::take(&mut *paths))
}

#[cfg(windows)]
fn forward_windows_launch(app: &AppHandle, arguments: Vec<String>, cwd: String) {
    let cwd = Path::new(&cwd);
    let paths = launch_document_paths(
        arguments.into_iter().map(OsString::from),
        cwd.is_absolute().then_some(cwd),
    );
    let has_paths = !paths.is_empty();
    let state = app.state::<AppState>();
    if has_paths {
        match state.pending_open_paths.lock() {
            Ok(mut pending) => pending.extend(paths),
            Err(_) => tracing::error!("pending document paths are unavailable"),
        }
    }

    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
        if has_paths {
            let _ = app.emit_to(EventTarget::webview_window("main"), "scixml-open-paths", ());
        }
    } else if !app.webview_windows().is_empty()
        && !state.reopening_main_window.swap(true, Ordering::AcqRel)
    {
        // Detached editor windows can outlive the main window. The replacement
        // window reads the queue when its editor initializes.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = startup_window::reopen_main_window(&app) {
                tracing::error!(%error, "could not reopen the main window");
            }
            app.state::<AppState>()
                .reopening_main_window
                .store(false, Ordering::Release);
        });
    }
}

#[tauri::command]
fn new_document(state: State<'_, AppState>) -> Result<DocumentPayload, String> {
    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let document = XmlDocument::new("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n", None);
    let payload = document_payload(id, &document);
    state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .insert(id, document);
    audit::event(
        "document.new",
        "success",
        "document",
        id,
        Some(Revision(0)),
        None,
    );
    Ok(payload)
}

#[tauri::command]
fn open_document(
    path: String,
    known_ids: Option<Vec<u64>>,
    state: State<'_, AppState>,
) -> Result<DocumentPayload, String> {
    let canonical = normalized_path(Path::new(&path))?;
    if let Some(known_ids) = known_ids {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        for id in known_ids {
            if let Some(document) = documents.get(&id) {
                if document.path() == Some(&canonical) {
                    return Ok(document_payload(id, document));
                }
            }
        }
    }
    let metadata =
        fs::metadata(&canonical).map_err(|error| format!("cannot inspect file: {error}"))?;
    if !metadata.is_file() {
        return Err("selected path is not a file".to_owned());
    }
    const MAX_MVP_BYTES: u64 = 128 * 1024 * 1024;
    if metadata.len() > MAX_MVP_BYTES {
        return Err("file exceeds the Phase 1 safety limit of 128 MiB".to_owned());
    }
    let text = fs::read_to_string(&canonical)
        .map_err(|error| format!("cannot read UTF-8 XML file: {error}"))?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let document = XmlDocument::new(&text, Some(canonical));
    let payload = document_payload(id, &document);
    state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .insert(id, document);
    state
        .file_stamps
        .lock()
        .map_err(|_| "file state store is unavailable".to_owned())?
        .insert(
            id,
            file_stamp(Path::new(payload.path.as_deref().unwrap_or_default())),
        );
    audit::event(
        "document.open",
        "success",
        "document",
        id,
        Some(Revision(0)),
        None,
    );
    Ok(payload)
}

#[tauri::command]
fn get_document(id: u64, state: State<'_, AppState>) -> Result<DocumentPayload, String> {
    let result = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .get(&id)
        .map(|document| document_payload(id, document))
        .ok_or_else(|| "document is not open".to_owned());
    audit::event(
        "document.window_access",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        result.as_ref().ok().map(|payload| payload.revision),
        None,
    );
    result
}

#[tauri::command]
fn close_document(id: u64, state: State<'_, AppState>) -> Result<(), String> {
    let removed = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .remove(&id)
        .is_some();
    state
        .file_stamps
        .lock()
        .map_err(|_| "file state store is unavailable".to_owned())?
        .remove(&id);
    if !removed {
        return Err("document is not open".to_owned());
    }
    audit::event("document.close", "success", "document", id, None, None);
    Ok(())
}

#[tauri::command]
fn check_external_change(
    id: u64,
    state: State<'_, AppState>,
) -> Result<ExternalChangePayload, String> {
    let path = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .get(&id)
        .ok_or_else(|| "document is not open".to_owned())?
        .path()
        .cloned();
    let Some(path) = path else {
        return Ok(ExternalChangePayload {
            status: ExternalChangeStatus::Unchanged,
        });
    };
    let current = file_stamp(&path);
    let expected = state
        .file_stamps
        .lock()
        .map_err(|_| "file state store is unavailable".to_owned())?
        .get(&id)
        .cloned()
        .unwrap_or_else(|| current.clone());
    let status = if current == expected {
        ExternalChangeStatus::Unchanged
    } else if matches!(current, FileStamp::Missing) {
        ExternalChangeStatus::Deleted
    } else {
        ExternalChangeStatus::Modified
    };
    Ok(ExternalChangePayload { status })
}

#[tauri::command]
fn acknowledge_external_change(id: u64, state: State<'_, AppState>) -> Result<(), String> {
    let path = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?
        .get(&id)
        .ok_or_else(|| "document is not open".to_owned())?
        .path()
        .cloned();
    if let Some(path) = path {
        state
            .file_stamps
            .lock()
            .map_err(|_| "file state store is unavailable".to_owned())?
            .insert(id, file_stamp(&path));
    }
    Ok(())
}

#[tauri::command]
fn reload_document(id: u64, state: State<'_, AppState>) -> Result<DocumentPayload, String> {
    const MAX_MVP_BYTES: u64 = 128 * 1024 * 1024;
    let mut documents = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?;
    let document = documents
        .get_mut(&id)
        .ok_or_else(|| "document is not open".to_owned())?;
    let path = document
        .path()
        .cloned()
        .ok_or_else(|| "document has no file path".to_owned())?;
    let metadata = fs::metadata(&path).map_err(|error| format!("cannot inspect file: {error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_MVP_BYTES {
        return Err("file is unavailable or exceeds the 128 MiB safety limit".to_owned());
    }
    let text = fs::read_to_string(&path)
        .map_err(|error| format!("cannot read UTF-8 XML file: {error}"))?;
    document
        .replace_all(document.revision(), &text)
        .map_err(|error| error.to_string())?;
    document.mark_saved(path.clone());
    let payload = document_payload(id, document);
    drop(documents);
    state
        .file_stamps
        .lock()
        .map_err(|_| "file state store is unavailable".to_owned())?
        .insert(id, file_stamp(&path));
    audit::event(
        "document.reload",
        "success",
        "document",
        id,
        Some(payload.revision),
        None,
    );
    Ok(payload)
}

#[tauri::command]
fn update_document(
    id: u64,
    base_revision: Revision,
    text: String,
    state: State<'_, AppState>,
) -> Result<Revision, String> {
    const MAX_MVP_BYTES: usize = 128 * 1024 * 1024;
    if text.len() > MAX_MVP_BYTES {
        return Err("document exceeds the Phase 1 safety limit of 128 MiB".to_owned());
    }
    let mut documents = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?;
    let document = documents
        .get_mut(&id)
        .ok_or_else(|| "document is not open".to_owned())?;
    document
        .replace_all(base_revision, &text)
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn analyze_document(
    id: u64,
    locale: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AnalysisPayload, String> {
    let (snapshot, file) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (
            document.snapshot(),
            document
                .path()
                .map(|path| path.to_string_lossy().into_owned()),
        )
    };
    let project = state
        .project
        .lock()
        .map_err(|_| "project store is unavailable".to_owned())?
        .clone();
    let revision = snapshot.revision();
    let worker_file = file.clone();
    let mut analysis = tauri::async_runtime::spawn_blocking(move || {
        let text = snapshot.text();
        let diagnostics = xml_syntax::validate_well_formed(&text, revision, worker_file.as_deref());
        let outline = if diagnostics.is_empty() {
            xml_syntax::outline(&text)
        } else {
            Vec::new()
        };
        let jats_inspection = if diagnostics.is_empty() {
            xml_jats::inspect(&text)
                .ok()
                .filter(|inspection| inspection.is_jats)
        } else {
            None
        };
        AnalysisPayload {
            revision,
            diagnostics,
            outline,
            jats_inspection,
            framework_stages: Vec::new(),
        }
    })
    .await
    .map_err(|error| format!("validation worker failed: {error}"))?;
    if analysis.diagnostics.is_empty() {
        if let Some(project) = project.filter(|project| {
            file.as_deref()
                .map(Path::new)
                .is_none_or(|path| path.starts_with(&project.root))
        }) {
            let text = {
                let documents = state
                    .documents
                    .lock()
                    .map_err(|_| "document store is unavailable".to_owned())?;
                let document = documents
                    .get(&id)
                    .ok_or_else(|| "document is not open".to_owned())?;
                if document.revision() != revision {
                    return Ok(analysis);
                }
                document.snapshot().text()
            };
            analysis.framework_stages =
                validate_project_framework(&project, &text, revision, file.as_deref()).await?;
            analysis.diagnostics.extend(
                analysis
                    .framework_stages
                    .iter()
                    .flat_map(|stage| stage.diagnostics.iter().cloned()),
            );
        } else if analysis.jats_inspection.is_some() {
            let text = {
                let documents = state
                    .documents
                    .lock()
                    .map_err(|_| "document store is unavailable".to_owned())?;
                let document = documents
                    .get(&id)
                    .ok_or_else(|| "document is not open".to_owned())?;
                if document.revision() != revision {
                    return Ok(analysis);
                }
                document.snapshot().text()
            };
            let packtools_locale = match locale.as_deref() {
                Some("es") => "es",
                Some("en") => "en",
                _ => "pt_BR",
            };
            analysis.framework_stages =
                validate_builtin_jats(&app, &text, revision, file.as_deref(), packtools_locale)
                    .await?;
            analysis.diagnostics.extend(
                analysis
                    .framework_stages
                    .iter()
                    .flat_map(|stage| stage.diagnostics.iter().cloned()),
            );
        }
    }
    let result = if analysis.diagnostics.is_empty() {
        "success"
    } else {
        "failure"
    };
    audit::event(
        "validation.run",
        result,
        "document",
        id,
        Some(revision),
        Some("quick-xml"),
    );
    Ok(analysis)
}

async fn validate_builtin_jats(
    app: &AppHandle,
    source: &str,
    revision: Revision,
    file: Option<&str>,
    packtools_locale: &str,
) -> Result<Vec<FrameworkStagePayload>, String> {
    let Some(document_type) =
        xml_syntax::document_type(source).map_err(|error| error.to_string())?
    else {
        return Ok(Vec::new());
    };
    let Some(bundled) = bundled_jats_dtd(
        document_type.public_id.as_deref(),
        document_type.system_id.as_deref(),
    ) else {
        return Ok(Vec::new());
    };
    let catalog_path = bundled_resource(app, bundled.catalog_resource)?;
    let mut stages =
        vec![validate_bundled_jats_grammar(bundled, &catalog_path, source, revision, file).await?];
    if let Some(sps_version) = detected_sps_version(source)? {
        stages.push(
            validate_builtin_sps(app, source, revision, file, sps_version, packtools_locale)
                .await?,
        );
    }
    Ok(stages)
}

async fn validate_bundled_jats_grammar(
    bundled: BundledJatsDtd,
    catalog_path: &Path,
    source: &str,
    revision: Revision,
    file: Option<&str>,
) -> Result<FrameworkStagePayload, String> {
    let root = catalog_path
        .parent()
        .ok_or_else(|| "built-in JATS catalog has no parent directory".to_owned())?;
    let policy =
        ResourcePolicy::offline([root.to_path_buf()]).map_err(|error| error.to_string())?;
    let catalog = CatalogResolver::load(catalog_path, policy).map_err(|error| error.to_string())?;
    let engine =
        Libxml2ProcessEngine::new(libxml2_helper_path()?).map_err(|error| error.to_string())?;
    let mut report = engine
        .validate(ValidationRequest {
            source,
            revision,
            file,
            catalog: &catalog,
            grammar: GrammarReference::Dtd {
                system_id: bundled.canonical_system_id,
                public_id: Some(bundled.public_id),
            },
        })
        .await
        .map_err(|error| error.to_string())?;
    let status = if report.diagnostics.is_empty() {
        FrameworkStageStatus::Passed
    } else {
        FrameworkStageStatus::Failed
    };
    for diagnostic in &mut report.diagnostics {
        diagnostic.source = bundled.label.to_owned();
    }
    Ok(FrameworkStagePayload {
        id: "jats-grammar".to_owned(),
        label: bundled.label.to_owned(),
        engine: "libxml2",
        status,
        diagnostics: report.diagnostics,
    })
}

fn detected_sps_version(source: &str) -> Result<Option<&'static str>, String> {
    let mut reader = Reader::from_str(source);
    reader.config_mut().trim_text(false);
    loop {
        match reader.read_event().map_err(|error| error.to_string())? {
            Event::Start(element) | Event::Empty(element)
                if element.name().as_ref() == b"article" =>
            {
                for attribute in element.attributes() {
                    let attribute = attribute.map_err(|error| error.to_string())?;
                    if attribute.key.as_ref() != b"specific-use" {
                        continue;
                    }
                    let value = attribute
                        .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
                        .map_err(|error| error.to_string())?;
                    return Ok(match value.trim().to_ascii_lowercase().as_str() {
                        "sps-1.9" => Some("1.9"),
                        "sps-1.10" => Some("1.10"),
                        _ => None,
                    });
                }
                return Ok(None);
            }
            Event::Eof => return Ok(None),
            _ => {}
        }
    }
}

fn extend_sps_1_10_completion(source: &str, element: &str, attributes: &mut [DtdAttributePayload]) {
    if !source.contains("specific-use=\"sps-1.10\"") && !source.contains("specific-use='sps-1.10'")
    {
        return;
    }
    let additions: &[(&str, &[&str])] = match element {
        "fn" => &[("fn-type", &["coi-statement", "data-availability"])],
        "sub-article" => &[("article-type", &["reviewer-report"])],
        _ => &[],
    };
    for (attribute_name, values) in additions {
        let Some(attribute) = attributes
            .iter_mut()
            .find(|attribute| attribute.name == *attribute_name)
        else {
            continue;
        };
        for value in *values {
            if !attribute.values.iter().any(|current| current == value) {
                attribute.values.push((*value).to_owned());
            }
        }
        attribute.values.sort();
    }
}

async fn validate_builtin_sps(
    app: &AppHandle,
    source: &str,
    revision: Revision,
    file: Option<&str>,
    version: &'static str,
    packtools_locale: &str,
) -> Result<FrameworkStagePayload, String> {
    if version == "1.10" {
        return Ok(validate_packtools_sps_1_10(source, revision, file, packtools_locale).await);
    }
    let catalog_path = bundled_resource(app, "resources/sps/catalog.xml")?;
    let root = catalog_path
        .parent()
        .ok_or_else(|| "built-in SPS catalog has no parent directory".to_owned())?;
    let policy =
        ResourcePolicy::offline([root.to_path_buf()]).map_err(|error| error.to_string())?;
    let catalog =
        CatalogResolver::load(&catalog_path, policy).map_err(|error| error.to_string())?;
    let stylesheet_uri = format!("urn:o2xml:framework:sps:{version}:compiled-schematron");
    let engine =
        LibxsltProcessEngine::new(libxml2_helper_path()?).map_err(|error| error.to_string())?;
    let transformed = engine
        .transform(LibxsltRequest {
            source,
            revision,
            catalog: &catalog,
            stylesheet_uri: &stylesheet_uri,
            parameters: None,
        })
        .await
        .map_err(|error| error.to_string())?;
    let svrl = String::from_utf8(transformed.output)
        .map_err(|_| "SPS validator produced non-UTF-8 SVRL".to_owned())?;
    let report = parse_svrl(&svrl).map_err(|error| error.to_string())?;
    let locations = match resolve_svrl_locations(source, revision, &report).await {
        Ok(locations) => locations,
        Err(error) => {
            tracing::warn!(
                action = "validation.sps_location_resolution",
                result = "failure",
                error = %error,
            );
            BTreeMap::new()
        }
    };
    let mut diagnostics = report.diagnostics(source, revision, file, &locations);
    let label = format!("SPS {version}");
    for diagnostic in &mut diagnostics {
        diagnostic.source.clone_from(&label);
    }
    let status = if diagnostics.is_empty() {
        FrameworkStageStatus::Passed
    } else {
        FrameworkStageStatus::Failed
    };
    Ok(FrameworkStagePayload {
        id: "sps-rules".to_owned(),
        label,
        engine: "schematron-xslt1",
        status,
        diagnostics,
    })
}

async fn validate_packtools_sps_1_10(
    source: &str,
    revision: Revision,
    file: Option<&str>,
    locale: &str,
) -> FrameworkStagePayload {
    let label = "SPS 1.10".to_owned();
    let result = async {
        let engine = PacktoolsProcessEngine::new(packtools_helper_path()?)
            .map_err(|error| error.to_string())?;
        engine
            .validate(source, revision, file, locale)
            .await
            .map_err(|error| error.to_string())
    }
    .await;
    match result {
        Ok(report) => {
            let status = if report.diagnostics.iter().any(|diagnostic| {
                matches!(diagnostic.severity, Severity::Critical | Severity::Error)
            }) {
                FrameworkStageStatus::Failed
            } else {
                FrameworkStageStatus::Passed
            };
            FrameworkStagePayload {
                id: "sps-rules".to_owned(),
                label,
                engine: report.engine,
                status,
                diagnostics: report.diagnostics,
            }
        }
        Err(error) => {
            tracing::error!(
                audit = true,
                action = "job.packtools_validate",
                result = "failure",
                resource = "article",
                engine = PACKTOOLS_ENGINE,
                revision = revision.0,
                error_class = "unavailable",
            );
            FrameworkStagePayload {
                id: "sps-rules".to_owned(),
                label,
                engine: PACKTOOLS_ENGINE,
                status: FrameworkStageStatus::Unavailable,
                diagnostics: vec![framework_stage_error(
                    source, revision, file, "SPS 1.10", &error,
                )],
            }
        }
    }
}

async fn resolve_svrl_locations(
    source: &str,
    revision: Revision,
    report: &xml_schematron::SvrlReport,
) -> Result<BTreeMap<String, xml_domain::SourceSpan>, String> {
    const MAX_LOCATION_EXPRESSION_BYTES: usize = 60 * 1024;
    let mut expression = String::new();
    for location in report
        .findings
        .iter()
        .filter_map(|finding| finding.location.as_deref())
        .collect::<BTreeSet<_>>()
    {
        let separator_bytes = usize::from(!expression.is_empty()).saturating_mul(3);
        if expression
            .len()
            .saturating_add(separator_bytes)
            .saturating_add(location.len())
            > MAX_LOCATION_EXPRESSION_BYTES
        {
            break;
        }
        if !expression.is_empty() {
            expression.push_str(" | ");
        }
        expression.push_str(location);
    }
    if expression.is_empty() {
        return Ok(BTreeMap::new());
    }
    let engine =
        Libxml2XPathEngine::new(libxml2_helper_path()?).map_err(|error| error.to_string())?;
    let namespaces = BTreeMap::new();
    let xpath = engine
        .evaluate(XPathRequest {
            source,
            revision,
            expression: &expression,
            namespaces: &namespaces,
        })
        .await
        .map_err(|error| error.to_string())?;
    let XPathValue::Nodes { items, .. } = xpath.value else {
        return Ok(BTreeMap::new());
    };
    Ok(items
        .into_iter()
        .map(|node| (node.path, node.span))
        .collect())
}

#[derive(Clone, Copy)]
struct BundledJatsDtd {
    label: &'static str,
    public_id: &'static str,
    canonical_system_id: &'static str,
    system_ids: &'static [&'static str],
    catalog_resource: &'static str,
}

const BUNDLED_JATS_DTDS: [BundledJatsDtd; 2] = [
    BundledJatsDtd {
        label: "JATS 1.1",
        public_id: "-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.1 20151215//EN",
        canonical_system_id: "https://jats.nlm.nih.gov/publishing/1.1/JATS-journalpublishing1.dtd",
        system_ids: &[
            "http://jats.nlm.nih.gov/publishing/1.1/JATS-journalpublishing1.dtd",
            "https://jats.nlm.nih.gov/publishing/1.1/JATS-journalpublishing1.dtd",
        ],
        catalog_resource: "resources/jats/1.1/catalog-jats-v1-1-no-base.xml",
    },
    BundledJatsDtd {
        label: "JATS 1.3",
        public_id: "-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.3 20210610//EN",
        canonical_system_id:
            "https://jats.nlm.nih.gov/publishing/1.3/JATS-journalpublishing1-3.dtd",
        system_ids: &[
            "http://jats.nlm.nih.gov/publishing/1.3/JATS-journalpublishing1-3.dtd",
            "https://jats.nlm.nih.gov/publishing/1.3/JATS-journalpublishing1-3.dtd",
        ],
        catalog_resource: "resources/jats/1.3/catalog-jats-v1-3-no-base.xml",
    },
];

fn bundled_jats_dtd(public_id: Option<&str>, system_id: Option<&str>) -> Option<BundledJatsDtd> {
    BUNDLED_JATS_DTDS.iter().copied().find(|candidate| {
        public_id == Some(candidate.public_id)
            || system_id.is_some_and(|value| candidate.system_ids.contains(&value))
    })
}

fn bundled_resource(app: &AppHandle, relative: &str) -> Result<PathBuf, String> {
    let bundled = app
        .path()
        .resolve(relative, BaseDirectory::Resource)
        .map_err(|error| format!("cannot locate application resources: {error}"))?;
    if bundled.is_file() {
        return Ok(bundled);
    }
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative);
    if development.is_file() {
        return Ok(development);
    }
    Err(format!(
        "required application resource is missing: {relative}"
    ))
}

async fn validate_project_framework(
    project: &OpenedProject,
    source: &str,
    revision: Revision,
    file: Option<&str>,
) -> Result<Vec<FrameworkStagePayload>, String> {
    let Some(framework_id) = project.manifest.validation.framework.as_deref() else {
        return Ok(Vec::new());
    };
    let registry = FrameworkRegistry::with_builtin_scientific_frameworks()
        .map_err(|error| error.to_string())?;
    let plan = registry
        .validation_plan(framework_id)
        .map_err(|error| error.to_string())?;
    let catalog_setting = project
        .manifest
        .xml
        .catalog
        .as_deref()
        .ok_or_else(|| "framework validation requires an XML catalog".to_owned())?;
    let catalog_path = normalized_path(&project.root.join(catalog_setting))?;
    if !catalog_path.starts_with(&project.root) {
        return Err("project catalog is outside the project root".to_owned());
    }
    let policy =
        ResourcePolicy::offline([project.root.clone()]).map_err(|error| error.to_string())?;
    let catalog = CatalogResolver::load(catalog_path, policy).map_err(|error| error.to_string())?;
    let engine =
        Libxml2ProcessEngine::new(libxml2_helper_path()?).map_err(|error| error.to_string())?;
    let mut stages = Vec::with_capacity(plan.len());
    for stage in plan {
        let grammar = match stage.language {
            ValidationLanguage::Dtd => GrammarReference::Dtd {
                system_id: &stage.logical_uri,
                public_id: None,
            },
            ValidationLanguage::Xsd10 => GrammarReference::Xsd {
                uri: &stage.logical_uri,
            },
            ValidationLanguage::RelaxNg => GrammarReference::RelaxNg {
                uri: &stage.logical_uri,
            },
            ValidationLanguage::Schematron => GrammarReference::Schematron {
                uri: &stage.logical_uri,
            },
        };
        let result = if stage.language == ValidationLanguage::Schematron {
            validate_schematron_stage(
                &engine,
                &catalog,
                &stage.logical_uri,
                source,
                revision,
                file,
            )
            .await
        } else {
            engine
                .validate(ValidationRequest {
                    source,
                    revision,
                    file,
                    catalog: &catalog,
                    grammar,
                })
                .await
                .map(|report| (report.diagnostics, "libxml2"))
                .map_err(|error| error.to_string())
        };
        let (status, diagnostics, selected_engine) = match result {
            Ok((mut diagnostics, selected_engine)) => {
                for diagnostic in &mut diagnostics {
                    diagnostic.source.clone_from(&stage.source_label);
                }
                let status = if diagnostics.is_empty() {
                    FrameworkStageStatus::Passed
                } else {
                    FrameworkStageStatus::Failed
                };
                (status, diagnostics, selected_engine)
            }
            Err(error) => {
                let selected_engine = if stage.language == ValidationLanguage::Schematron {
                    "schematron"
                } else {
                    "libxml2"
                };
                (
                    FrameworkStageStatus::Unavailable,
                    vec![framework_stage_error(
                        source,
                        revision,
                        file,
                        &stage.source_label,
                        &error,
                    )],
                    selected_engine,
                )
            }
        };
        stages.push(FrameworkStagePayload {
            id: stage.id,
            label: stage.source_label,
            engine: selected_engine,
            status,
            diagnostics,
        });
    }
    Ok(stages)
}

async fn validate_schematron_stage(
    baseline: &Libxml2ProcessEngine,
    catalog: &CatalogResolver,
    logical_uri: &str,
    source: &str,
    revision: Revision,
    file: Option<&str>,
) -> Result<(Vec<Diagnostic>, &'static str), String> {
    let Some(engine) = schxslt_engine_from_environment()? else {
        return baseline
            .validate(ValidationRequest {
                source,
                revision,
                file,
                catalog,
                grammar: GrammarReference::Schematron { uri: logical_uri },
            })
            .await
            .map(|report| (report.diagnostics, "libxml2-schematron-baseline"))
            .map_err(|error| error.to_string());
    };
    let resource = catalog
        .resolve_uri(logical_uri)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Schematron rules are not installed in the project catalog".to_owned())?;
    engine
        .validate(SchXsltRequest {
            source,
            schematron: &resource,
            catalog,
            revision,
            file,
            phase: None,
        })
        .await
        .map(|report| (report.diagnostics, "schxslt-saxon"))
        .map_err(|error| error.to_string())
}

fn schxslt_engine_from_environment() -> Result<Option<SchXsltProcessEngine>, String> {
    const JAVA: &str = "SCIXML_JAVA";
    const SAXON: &str = "SCIXML_SAXON_JAR";
    const SCHXSLT: &str = "SCIXML_SCHXSLT_PIPELINE";
    let values = [
        branded_environment_value(JAVA, "O2XML_JAVA"),
        branded_environment_value(SAXON, "O2XML_SAXON_JAR"),
        branded_environment_value(SCHXSLT, "O2XML_SCHXSLT_PIPELINE"),
    ];
    if values.iter().all(Option::is_none) {
        return Ok(None);
    }
    let [Some(java), Some(saxon), Some(schxslt)] = values else {
        return Err(format!(
            "configure {JAVA}, {SAXON}, and {SCHXSLT} together to enable ISO Schematron"
        ));
    };
    SchXsltProcessEngine::new(java, saxon, schxslt)
        .map(Some)
        .map_err(|error| format!("invalid ISO Schematron engine configuration: {error}"))
}

#[tauri::command]
async fn run_transformation(
    id: u64,
    scenario: String,
    state: State<'_, AppState>,
) -> Result<TransformPayload, String> {
    let result = run_transformation_inner(id, &scenario, &state).await;
    let (revision, engine) = result
        .as_ref()
        .map(|payload| (Some(payload.revision), Some(payload.engine)))
        .unwrap_or((None, None));
    audit::event(
        "transform.run",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        engine,
    );
    result
}

async fn run_transformation_inner(
    id: u64,
    scenario_name: &str,
    state: &State<'_, AppState>,
) -> Result<TransformPayload, String> {
    let snapshot = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?
            .snapshot()
    };
    let project = state
        .project
        .lock()
        .map_err(|_| "project store is unavailable".to_owned())?
        .clone()
        .ok_or_else(|| "open a project before running a transformation".to_owned())?;
    let scenario = project
        .manifest
        .transform
        .scenarios
        .iter()
        .find(|candidate| candidate.name == scenario_name)
        .cloned()
        .ok_or_else(|| "transformation scenario is not defined by the project".to_owned())?;
    let stylesheet_path = normalized_path(&project.root.join(&scenario.stylesheet))?;
    if !stylesheet_path.starts_with(&project.root) || !stylesheet_path.is_file() {
        return Err("transformation stylesheet is outside the project root".to_owned());
    }
    const MAX_STYLESHEET_BYTES: u64 = 16 * 1024 * 1024;
    let metadata = fs::metadata(&stylesheet_path)
        .map_err(|error| format!("cannot inspect transformation stylesheet: {error}"))?;
    if metadata.len() > MAX_STYLESHEET_BYTES {
        return Err("transformation stylesheet exceeds the 16 MiB safety limit".to_owned());
    }
    let source = snapshot.text();
    let (engine_name, report) =
        match scenario.engine {
            TransformEngine::SaxonHe => {
                let stylesheet = fs::read_to_string(&stylesheet_path).map_err(|error| {
                    format!("cannot read transformation stylesheet as UTF-8: {error}")
                })?;
                let engine = saxon_transform_engine_from_environment()?;
                let report = engine
                    .transform(TransformRequest {
                        source: &source,
                        stylesheet: &stylesheet,
                        revision: snapshot.revision(),
                    })
                    .await
                    .map_err(|error| error.to_string())?;
                ("saxon-he", report)
            }
            TransformEngine::Libxslt => {
                let catalog_setting =
                    project.manifest.xml.catalog.as_deref().ok_or_else(|| {
                        "libxslt transformations require an XML catalog".to_owned()
                    })?;
                let catalog_path = normalized_path(&project.root.join(catalog_setting))?;
                if !catalog_path.starts_with(&project.root) {
                    return Err("project catalog is outside the project root".to_owned());
                }
                let policy = ResourcePolicy::offline([project.root.clone()])
                    .map_err(|error| error.to_string())?;
                let catalog = CatalogResolver::load(catalog_path, policy)
                    .map_err(|error| error.to_string())?;
                let stylesheet_uri = url::Url::from_file_path(&stylesheet_path)
                    .map_err(|()| "cannot convert stylesheet path to a file URI".to_owned())?;
                let engine = LibxsltProcessEngine::new(libxml2_helper_path()?)
                    .map_err(|error| error.to_string())?;
                let report = engine
                    .transform(LibxsltRequest {
                        source: &source,
                        revision: snapshot.revision(),
                        catalog: &catalog,
                        stylesheet_uri: stylesheet_uri.as_str(),
                        parameters: None,
                    })
                    .await
                    .map_err(|error| error.to_string())?;
                ("libxslt-process", report)
            }
        };

    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != report.revision {
            return Err("document changed while the transformation was running".to_owned());
        }
    }

    let requested_output = project.root.join(&scenario.output);
    let output_parent = requested_output
        .parent()
        .ok_or_else(|| "transformation output has no parent directory".to_owned())?;
    let canonical_parent = normalized_path(output_parent)?;
    if !canonical_parent.starts_with(&project.root) {
        return Err("transformation output is outside the project root".to_owned());
    }
    let file_name = requested_output
        .file_name()
        .ok_or_else(|| "transformation output has no file name".to_owned())?;
    let target = canonical_parent.join(file_name);
    if fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("transformation output cannot replace a symbolic link".to_owned());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(&canonical_parent)
        .map_err(|error| format!("cannot create temporary transformation output: {error}"))?;
    temporary
        .write_all(&report.output)
        .map_err(|error| format!("cannot write transformation output: {error}"))?;
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|error| format!("cannot flush transformation output: {error}"))?;
    temporary
        .persist(&target)
        .map_err(|error| format!("cannot publish transformation output: {}", error.error))?;

    const MAX_PREVIEW_BYTES: usize = 1024 * 1024;
    let preview_length = report.output.len().min(MAX_PREVIEW_BYTES);
    let preview = String::from_utf8_lossy(&report.output[..preview_length]).into_owned();
    Ok(TransformPayload {
        revision: report.revision,
        scenario: scenario.name,
        engine: engine_name,
        media_type: scenario.media_type,
        output_path: scenario.output,
        bytes_written: report.output.len(),
        preview,
        preview_truncated: report.output.len() > preview_length,
    })
}

fn saxon_transform_engine_from_environment() -> Result<SaxonProcessEngine, String> {
    const JAVA: &str = "SCIXML_JAVA";
    const SAXON: &str = "SCIXML_SAXON_JAR";
    let java = branded_environment_value(JAVA, "O2XML_JAVA")
        .ok_or_else(|| format!("set {JAVA} to enable Saxon transformations"))?;
    let saxon = branded_environment_value(SAXON, "O2XML_SAXON_JAR")
        .ok_or_else(|| format!("set {SAXON} to enable Saxon transformations"))?;
    SaxonProcessEngine::new(java, saxon)
        .map_err(|error| format!("invalid Saxon transformation configuration: {error}"))
}

#[tauri::command]
async fn evaluate_xquery(
    id: u64,
    query: String,
    state: State<'_, AppState>,
) -> Result<XQueryPayload, String> {
    let result = evaluate_xquery_inner(id, &query, &state).await;
    let revision = result.as_ref().ok().map(|payload| payload.revision);
    audit::event(
        "xquery.evaluate",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        Some("saxon-he-xquery"),
    );
    result
}

async fn evaluate_xquery_inner(
    id: u64,
    query: &str,
    state: &State<'_, AppState>,
) -> Result<XQueryPayload, String> {
    let snapshot = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?
            .snapshot()
    };
    const JAVA: &str = "SCIXML_JAVA";
    const SAXON: &str = "SCIXML_SAXON_JAR";
    let java = branded_environment_value(JAVA, "O2XML_JAVA")
        .ok_or_else(|| format!("set {JAVA} to enable XQuery"))?;
    let saxon = branded_environment_value(SAXON, "O2XML_SAXON_JAR")
        .ok_or_else(|| format!("set {SAXON} to enable XQuery"))?;
    let engine = SaxonXQueryEngine::new(java, saxon)
        .map_err(|error| format!("invalid Saxon XQuery configuration: {error}"))?;
    let source = snapshot.text();
    let report = engine
        .evaluate(XQueryRequest {
            source: &source,
            query,
            revision: snapshot.revision(),
        })
        .await
        .map_err(|error| error.to_string())?;
    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != report.revision {
            return Err("document changed while XQuery was running".to_owned());
        }
    }
    const MAX_PREVIEW_BYTES: usize = 1024 * 1024;
    let preview_length = report.output.len().min(MAX_PREVIEW_BYTES);
    Ok(XQueryPayload {
        revision: report.revision,
        engine: "saxon-he-xquery",
        bytes: report.output.len(),
        preview: String::from_utf8_lossy(&report.output[..preview_length]).into_owned(),
        truncated: report.output.len() > preview_length,
    })
}

#[tauri::command]
async fn compare_document(
    id: u64,
    sources: DiffSources,
    ignore_whitespace_only_text: bool,
) -> Result<DiffPayload, String> {
    sources.check_size()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (report, line_pairs) = xml_diff::compare_aligned(
            &sources.left,
            &sources.right,
            XmlDiffOptions {
                ignore_whitespace_only_text,
            },
        )?;
        let highlights = xml_diff::highlights(&sources.left, &sources.right, &report);
        Ok::<_, xml_diff::XmlDiffError>(DiffPayload {
            report,
            highlights,
            line_pairs,
        })
    })
    .await
    .map_err(|error| format!("diff worker failed: {error}"))?;
    audit::event(
        "diff.compare",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        None,
        Some("xml-aware"),
    );
    result.map_err(|error| error.to_string())
}

#[tauri::command]
async fn merge_diff_hunk(
    id: u64,
    sources: DiffSources,
    hunk: XmlDiffHunk,
) -> Result<String, String> {
    sources.check_size()?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        xml_diff::apply_hunk(&sources.left, &sources.right, &hunk)
    })
    .await
    .map_err(|error| format!("merge worker failed: {error}"))?;
    audit::event(
        "diff.merge_hunk",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        None,
        Some("xml-aware"),
    );
    result.map_err(|error| error.to_string())
}

#[tauri::command]
async fn inspect_grid(
    id: u64,
    row_element: Option<String>,
    state: State<'_, AppState>,
) -> Result<GridPayload, String> {
    let result = inspect_grid_inner(id, row_element, &state).await;
    let revision = result.as_ref().ok().map(|payload| payload.revision);
    audit::event(
        "grid.inspect",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        Some("native-bounded"),
    );
    result
}

async fn inspect_grid_inner(
    id: u64,
    row_element: Option<String>,
    state: &State<'_, AppState>,
) -> Result<GridPayload, String> {
    let snapshot = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?
            .snapshot()
    };
    let source = snapshot.text();
    let requested = row_element.filter(|value| !value.trim().is_empty());
    let grid = tauri::async_runtime::spawn_blocking(move || {
        xml_grid::extract(&source, requested.as_deref())
    })
    .await
    .map_err(|error| format!("grid worker failed: {error}"))?
    .map_err(|error| error.to_string())?;
    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != snapshot.revision() {
            return Err("document changed while XML Grid was being built".to_owned());
        }
    }
    Ok(GridPayload {
        revision: snapshot.revision(),
        grid,
    })
}

#[tauri::command]
async fn edit_grid_cell(
    id: u64,
    row_element: Option<String>,
    row_index: usize,
    column: String,
    value: String,
    state: State<'_, AppState>,
) -> Result<GridEditPayload, String> {
    let result = edit_grid_cell_inner(id, row_element, row_index, column, value, &state).await;
    let (revision, engine) = result
        .as_ref()
        .map(|payload| {
            (
                Some(payload.revision),
                Some(if payload.schema_validated {
                    "project-framework"
                } else {
                    "well-formedness"
                }),
            )
        })
        .unwrap_or((None, Some("grid-transaction")));
    audit::event(
        "grid.edit",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        engine,
    );
    result
}

async fn edit_grid_cell_inner(
    id: u64,
    row_element: Option<String>,
    row_index: usize,
    column: String,
    value: String,
    state: &State<'_, AppState>,
) -> Result<GridEditPayload, String> {
    let (snapshot, file) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (
            document.snapshot(),
            document
                .path()
                .map(|path| path.to_string_lossy().into_owned()),
        )
    };
    let project = state
        .project
        .lock()
        .map_err(|_| "project store is unavailable".to_owned())?
        .clone();
    let source = snapshot.text();
    let requested = row_element.filter(|candidate| !candidate.trim().is_empty());
    let text = tauri::async_runtime::spawn_blocking(move || {
        xml_grid::edit(&source, requested.as_deref(), row_index, &column, &value)
    })
    .await
    .map_err(|error| format!("grid edit worker failed: {error}"))?
    .map_err(|error| error.to_string())?;

    let applicable_project = project.filter(|project| {
        file.as_deref()
            .map(Path::new)
            .is_none_or(|path| path.starts_with(&project.root))
            && project.manifest.validation.framework.is_some()
    });
    let schema_validated = applicable_project.is_some();
    if let Some(project) = applicable_project {
        let stages =
            validate_project_framework(&project, &text, snapshot.revision(), file.as_deref())
                .await?;
        if let Some(stage) = stages
            .iter()
            .find(|stage| !matches!(stage.status, FrameworkStageStatus::Passed))
        {
            let detail = stage
                .diagnostics
                .first()
                .map(|diagnostic| diagnostic.message.as_str())
                .unwrap_or("validation did not pass");
            return Err(format!("grid edit rejected by {}: {detail}", stage.label));
        }
    }

    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != snapshot.revision() {
            return Err("document changed while the grid edit was being validated".to_owned());
        }
    }
    Ok(GridEditPayload {
        revision: snapshot.revision(),
        text,
        schema_validated,
    })
}

#[tauri::command]
async fn inspect_author(id: u64, state: State<'_, AppState>) -> Result<AuthorPayload, String> {
    let result = inspect_author_inner(id, &state).await;
    let revision = result.as_ref().ok().map(|payload| payload.revision);
    audit::event(
        "author.inspect",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        Some("native-bounded"),
    );
    result
}

async fn inspect_author_inner(
    id: u64,
    state: &State<'_, AppState>,
) -> Result<AuthorPayload, String> {
    let snapshot = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?
            .snapshot()
    };
    let source = snapshot.text();
    let document = tauri::async_runtime::spawn_blocking(move || xml_author::project(&source))
        .await
        .map_err(|error| format!("Author Mode worker failed: {error}"))?
        .map_err(|error| error.to_string())?;
    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != snapshot.revision() {
            return Err("document changed while Author Mode was being built".to_owned());
        }
    }
    Ok(AuthorPayload {
        revision: snapshot.revision(),
        document,
    })
}

#[tauri::command]
async fn preview_author(
    id: u64,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AuthorPreviewPayload, String> {
    let result = preview_author_inner(id, &app, &state).await;
    let revision = result.as_ref().ok().map(|payload| payload.revision);
    audit::event(
        "author.preview",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        Some("packtools-html-4.18.3"),
    );
    result
}

async fn preview_author_inner(
    id: u64,
    app: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<AuthorPreviewPayload, String> {
    const MAX_AUTHOR_PREVIEW_SOURCE_BYTES: usize = 32 * 1024 * 1024;
    const MAX_AUTHOR_PREVIEW_CSS_BYTES: u64 = 1024 * 1024;
    let (snapshot, document_path) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (document.snapshot(), document.path().cloned())
    };
    let source = snapshot.text();
    if source.len() > MAX_AUTHOR_PREVIEW_SOURCE_BYTES {
        return Err("SciELO preview source exceeds the 32 MiB safety limit".to_owned());
    }
    let languages = jats_preview_languages(&source)?;
    let catalog_path = bundled_resource(app, "resources/packtools-html/4.18.3/catalog.xml")?;
    let resource_root = catalog_path
        .parent()
        .ok_or_else(|| "Packtools preview catalog has no parent directory".to_owned())?;
    let stylesheet_path = resource_root.join("root-html-2.0.xslt");
    let css_path = resource_root.join("static/scielo-article-standalone.css");
    let css_metadata = fs::metadata(&css_path)
        .map_err(|error| format!("cannot inspect Packtools preview stylesheet: {error}"))?;
    if css_metadata.len() > MAX_AUTHOR_PREVIEW_CSS_BYTES {
        return Err("Packtools preview stylesheet exceeds the 1 MiB safety limit".to_owned());
    }
    let stylesheet_uri = url::Url::from_file_path(&stylesheet_path)
        .map_err(|()| "cannot convert Packtools stylesheet path to a file URI".to_owned())?;
    let policy = ResourcePolicy::offline([resource_root.to_path_buf()])
        .map_err(|error| error.to_string())?;
    let catalog =
        CatalogResolver::load(&catalog_path, policy).map_err(|error| error.to_string())?;
    let engine =
        LibxsltProcessEngine::new(libxml2_helper_path()?).map_err(|error| error.to_string())?;
    let mut views = Vec::with_capacity(languages.len());
    for language in languages {
        let parameters = BTreeMap::from([
            ("article_lang".to_owned(), language.clone()),
            ("is_translation".to_owned(), "False".to_owned()),
            ("styles_css_path".to_owned(), String::new()),
            ("print_styles_css_path".to_owned(), String::new()),
            ("js_path".to_owned(), String::new()),
            ("output_style".to_owned(), String::new()),
            ("math_js".to_owned(), String::new()),
        ]);
        let report = engine
            .transform(LibxsltRequest {
                source: &source,
                revision: snapshot.revision(),
                catalog: &catalog,
                stylesheet_uri: stylesheet_uri.as_str(),
                parameters: Some(&parameters),
            })
            .await
            .map_err(|error| error.to_string())?;
        let html = String::from_utf8(report.output)
            .map_err(|_| "Packtools preview output is not UTF-8".to_owned())?;
        views.push(AuthorPreviewView { language, html });
    }
    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != snapshot.revision() {
            return Err("document changed while the SciELO preview was being built".to_owned());
        }
    }
    let html = views
        .first()
        .map(|view| view.html.clone())
        .ok_or_else(|| "SciELO preview has no language view".to_owned())?;
    let stylesheet = fs::read_to_string(css_path)
        .map_err(|error| format!("cannot read Packtools preview stylesheet: {error}"))?;
    let (assets, assets_skipped) =
        collect_author_preview_assets(&source, document_path.as_deref())?;
    Ok(AuthorPreviewPayload {
        revision: snapshot.revision(),
        engine: "Packtools HTMLGenerator 4.18.3",
        html,
        stylesheet,
        assets,
        assets_skipped,
        views,
    })
}

fn jats_preview_languages(source: &str) -> Result<Vec<String>, String> {
    const MAX_TRANSLATIONS: usize = 8;
    let root = jats_article_language(source)?;
    let mut languages = vec![root];
    let mut reader = Reader::from_str(source);
    loop {
        match reader.read_event() {
            Ok(Event::Start(element) | Event::Empty(element))
                if element.local_name().as_ref() == b"sub-article" =>
            {
                let mut is_translation = false;
                let mut language = None;
                for attribute in element.attributes() {
                    let attribute = attribute.map_err(|error| {
                        format!("cannot read JATS sub-article attributes: {error}")
                    })?;
                    let value = attribute
                        .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
                        .map_err(|error| format!("cannot read JATS sub-article value: {error}"))?
                        .into_owned();
                    if attribute.key.as_ref() == b"article-type" && value == "translation" {
                        is_translation = true;
                    } else if attribute.key.as_ref() == b"xml:lang" {
                        language = Some(value);
                    }
                }
                if is_translation {
                    if let Some(language) = language.filter(|value| {
                        (2..=16).contains(&value.len())
                            && value.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')
                            })
                    }) {
                        if !languages.contains(&language) && languages.len() <= MAX_TRANSLATIONS {
                            languages.push(language);
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(error) => return Err(format!("cannot inspect JATS translations: {error}")),
        }
    }
    Ok(languages)
}

fn jats_article_language(source: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(source);
    loop {
        match reader.read_event() {
            Ok(Event::Start(element) | Event::Empty(element)) => {
                if element.local_name().as_ref() != b"article" {
                    return Err("SciELO preview requires a JATS <article> document".to_owned());
                }
                for attribute in element.attributes() {
                    let attribute = attribute
                        .map_err(|error| format!("cannot read JATS article attributes: {error}"))?;
                    if attribute.key.as_ref() == b"xml:lang" {
                        let value = attribute
                            .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
                            .map_err(|error| format!("cannot read JATS article language: {error}"))?
                            .into_owned();
                        if (2..=16).contains(&value.len())
                            && value.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')
                            })
                        {
                            return Ok(value);
                        }
                        return Err("JATS article has an invalid xml:lang value".to_owned());
                    }
                }
                return Err("SciELO preview requires xml:lang on the JATS article".to_owned());
            }
            Ok(Event::Eof) => {
                return Err("SciELO preview requires a JATS <article> document".to_owned());
            }
            Ok(_) => {}
            Err(error) => return Err(format!("cannot inspect JATS article: {error}")),
        }
    }
}

fn collect_author_preview_assets(
    source: &str,
    document_path: Option<&Path>,
) -> Result<(Vec<AuthorPreviewAsset>, usize), String> {
    const MAX_ASSETS: usize = 64;
    const MAX_ASSET_BYTES: u64 = 8 * 1024 * 1024;
    const MAX_TOTAL_ASSET_BYTES: u64 = 32 * 1024 * 1024;
    const MAX_REFERENCE_BYTES: usize = 1024;

    let mut references = BTreeMap::<String, Vec<String>>::new();
    let mut reader = Reader::from_str(source);
    loop {
        match reader.read_event() {
            Ok(Event::Start(element) | Event::Empty(element)) => {
                if !matches!(
                    element.local_name().as_ref(),
                    b"graphic" | b"inline-graphic"
                ) {
                    continue;
                }
                for attribute in element.attributes() {
                    let attribute = attribute.map_err(|error| {
                        format!("cannot read JATS preview asset attributes: {error}")
                    })?;
                    if attribute.key.local_name().as_ref() != b"href" {
                        continue;
                    }
                    let value = attribute
                        .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
                        .map_err(|error| {
                            format!("cannot decode JATS preview asset reference: {error}")
                        })?
                        .into_owned();
                    if !value.is_empty() && value.len() <= MAX_REFERENCE_BYTES {
                        let generated_reference = packtools_image_reference(&value);
                        let candidates = references
                            .entry(generated_reference.clone())
                            .or_insert_with(|| vec![generated_reference.clone()]);
                        if is_tiff_reference(&value)
                            && value != generated_reference
                            && !candidates.contains(&value)
                        {
                            candidates.push(value);
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(error) => return Err(format!("cannot inspect JATS preview assets: {error}")),
        }
    }

    let mut skipped = references.len().saturating_sub(MAX_ASSETS);
    let Some(document_path) = document_path else {
        return Ok((
            Vec::new(),
            skipped.saturating_add(references.len().min(MAX_ASSETS)),
        ));
    };
    let Some(parent) = document_path.parent() else {
        return Ok((
            Vec::new(),
            skipped.saturating_add(references.len().min(MAX_ASSETS)),
        ));
    };
    let root = parent
        .canonicalize()
        .map_err(|error| format!("cannot resolve the XML directory for preview assets: {error}"))?;
    let mut assets = Vec::new();
    let mut total_bytes = 0_u64;
    for (generated_reference, candidates) in references.into_iter().take(MAX_ASSETS) {
        let mut loaded = None;
        for candidate in candidates {
            let Some(path) = confined_preview_asset_path(&root, &candidate) else {
                continue;
            };
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            if !metadata.is_file() || metadata.len() > MAX_ASSET_BYTES {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let actual_len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
            if actual_len > MAX_ASSET_BYTES {
                continue;
            }
            let Some((data_uri, preview_len)) = preview_image_data_uri(&bytes, MAX_ASSET_BYTES)
            else {
                continue;
            };
            if total_bytes.saturating_add(preview_len) > MAX_TOTAL_ASSET_BYTES {
                continue;
            }
            loaded = Some((data_uri, preview_len));
            break;
        }
        let Some((data_uri, preview_len)) = loaded else {
            skipped = skipped.saturating_add(1);
            continue;
        };
        total_bytes = total_bytes.saturating_add(preview_len);
        assets.push(AuthorPreviewAsset {
            source: generated_reference,
            data_uri,
        });
    }
    Ok((assets, skipped))
}

fn is_tiff_reference(reference: &str) -> bool {
    Path::new(reference)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| matches!(extension.to_ascii_lowercase().as_str(), "tif" | "tiff"))
}

fn packtools_image_reference(reference: &str) -> String {
    let path = Path::new(reference);
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
    {
        None => format!("{reference}.jpg"),
        Some(extension) if extension.contains("tif") => {
            path.with_extension("jpg").to_string_lossy().into_owned()
        }
        Some(_) => reference.to_owned(),
    }
}

fn confined_preview_asset_path(root: &Path, reference: &str) -> Option<PathBuf> {
    if reference.is_empty() || url::Url::parse(reference).is_ok() {
        return None;
    }
    let relative = Path::new(reference);
    if relative.is_absolute()
        || !relative
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
    {
        return None;
    }
    let candidate = root.join(relative);
    if fs::symlink_metadata(&candidate).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return None;
    }
    let canonical = candidate.canonicalize().ok()?;
    canonical.starts_with(root).then_some(canonical)
}

fn preview_image_media_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn preview_image_data_uri(bytes: &[u8], max_output_bytes: u64) -> Option<(String, u64)> {
    if let Some(media_type) = preview_image_media_type(bytes) {
        let length = u64::try_from(bytes.len()).ok()?;
        return (length <= max_output_bytes).then(|| {
            (
                format!("data:{media_type};base64,{}", BASE64_STANDARD.encode(bytes)),
                length,
            )
        });
    }

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    if reader.format() != Some(ImageFormat::Tiff) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::Png).ok()?;
    let output = output.into_inner();
    let length = u64::try_from(output.len()).ok()?;
    (length <= max_output_bytes).then(|| {
        (
            format!("data:image/png;base64,{}", BASE64_STANDARD.encode(output)),
            length,
        )
    })
}

#[tauri::command]
async fn edit_author_text(
    id: u64,
    run_id: u64,
    value: String,
    state: State<'_, AppState>,
) -> Result<AuthorEditPayload, String> {
    let result = edit_author_text_inner(id, run_id, value, &state).await;
    let (revision, engine) = result
        .as_ref()
        .map(|payload| {
            (
                Some(payload.revision),
                Some(if payload.schema_validated {
                    "project-framework"
                } else {
                    "well-formedness"
                }),
            )
        })
        .unwrap_or((None, Some("author-transaction")));
    audit::event(
        "author.edit",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        revision,
        engine,
    );
    result
}

async fn edit_author_text_inner(
    id: u64,
    run_id: u64,
    value: String,
    state: &State<'_, AppState>,
) -> Result<AuthorEditPayload, String> {
    let (snapshot, file) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (
            document.snapshot(),
            document
                .path()
                .map(|path| path.to_string_lossy().into_owned()),
        )
    };
    let project = state
        .project
        .lock()
        .map_err(|_| "project store is unavailable".to_owned())?
        .clone();
    let source = snapshot.text();
    let text = tauri::async_runtime::spawn_blocking(move || {
        xml_author::edit_text_run(&source, run_id, &value)
    })
    .await
    .map_err(|error| format!("Author Mode edit worker failed: {error}"))?
    .map_err(|error| error.to_string())?;

    let applicable_project = project.filter(|project| {
        file.as_deref()
            .map(Path::new)
            .is_none_or(|path| path.starts_with(&project.root))
            && project.manifest.validation.framework.is_some()
    });
    let schema_validated = applicable_project.is_some();
    if let Some(project) = applicable_project {
        let stages =
            validate_project_framework(&project, &text, snapshot.revision(), file.as_deref())
                .await?;
        if let Some(stage) = stages
            .iter()
            .find(|stage| !matches!(stage.status, FrameworkStageStatus::Passed))
        {
            let detail = stage
                .diagnostics
                .first()
                .map(|diagnostic| diagnostic.message.as_str())
                .unwrap_or("validation did not pass");
            return Err(format!(
                "Author Mode edit rejected by {}: {detail}",
                stage.label
            ));
        }
    }

    {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let current = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        if current.revision() != snapshot.revision() {
            return Err(
                "document changed while the Author Mode edit was being validated".to_owned(),
            );
        }
    }
    Ok(AuthorEditPayload {
        revision: snapshot.revision(),
        text,
        schema_validated,
    })
}

fn framework_stage_error(
    source: &str,
    revision: Revision,
    file: Option<&str>,
    stage: &str,
    message: &str,
) -> Diagnostic {
    let index = LineIndex::new(source);
    let mut span = index.span(source, 0, 0);
    span.approximate = true;
    Diagnostic {
        severity: Severity::Error,
        message: format!("validation stage is unavailable: {message}"),
        source: stage.to_owned(),
        rule: None,
        file: file.map(ToOwned::to_owned),
        span,
        revision,
    }
}

#[tauri::command]
async fn evaluate_xpath(
    id: u64,
    expression: String,
    namespaces: BTreeMap<String, String>,
    state: State<'_, AppState>,
) -> Result<XPathReport, String> {
    let snapshot = {
        let documents = state.documents.lock().map_err(|_| {
            audit::event(
                "xpath.evaluate",
                "failure",
                "document",
                id,
                None,
                Some("libxml2"),
            );
            "document store is unavailable".to_owned()
        })?;
        documents
            .get(&id)
            .ok_or_else(|| {
                audit::event(
                    "xpath.evaluate",
                    "failure",
                    "document",
                    id,
                    None,
                    Some("libxml2"),
                );
                "document is not open".to_owned()
            })?
            .snapshot()
    };
    let revision = snapshot.revision();
    let result = async {
        let helper = libxml2_helper_path()?;
        let engine = Libxml2XPathEngine::new(helper).map_err(|error| error.to_string())?;
        let source = snapshot.text();
        engine
            .evaluate(XPathRequest {
                source: &source,
                revision,
                expression: &expression,
                namespaces: &namespaces,
            })
            .await
            .map_err(|error| error.to_string())
    }
    .await;
    audit::event(
        "xpath.evaluate",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        Some(revision),
        Some("libxml2"),
    );
    result
}

fn libxml2_helper_path() -> Result<PathBuf, String> {
    const ENVIRONMENT_KEY: &str = "SCIXML_LIBXML2_HELPER";
    let executable_name = if cfg!(windows) {
        "xml-libxml2-helper.exe"
    } else {
        "xml-libxml2-helper"
    };
    let mut candidates = Vec::new();
    if let Some(path) = branded_environment_value(ENVIRONMENT_KEY, "O2XML_LIBXML2_HELPER") {
        candidates.push(PathBuf::from(path));
    }
    if let Ok(current) = env::current_exe() {
        if let Some(directory) = current.parent() {
            candidates.push(directory.join(executable_name));
            candidates.push(directory.join("../Resources").join(executable_name));
        }
    }
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    candidates.push(workspace.join("target/debug").join(executable_name));
    candidates.push(workspace.join("target/release").join(executable_name));

    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            format!("libxml2 helper is unavailable; build the workspace or set {ENVIRONMENT_KEY}")
        })
}

fn packtools_helper_path() -> Result<PathBuf, String> {
    const ENVIRONMENT_KEY: &str = "SCIXML_PACKTOOLS_HELPER";
    let executable_name = if cfg!(windows) {
        "scixml-packtools-validator.exe"
    } else {
        "scixml-packtools-validator"
    };
    let mut candidates = Vec::new();
    if let Some(path) = env::var_os(ENVIRONMENT_KEY) {
        candidates.push(PathBuf::from(path));
    }
    if let Ok(current) = env::current_exe() {
        if let Some(directory) = current.parent() {
            candidates.push(directory.join(executable_name));
            candidates.push(directory.join("../Resources").join(executable_name));
        }
    }
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    candidates.push(
        workspace
            .join("target/packtools-sidecar")
            .join(executable_name),
    );

    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            format!(
                "Packtools {PACKTOOLS_VERSION} validator is unavailable; build the sidecar or set {ENVIRONMENT_KEY}"
            )
        })
}

fn branded_environment_value(primary: &str, legacy: &str) -> Option<std::ffi::OsString> {
    env::var_os(primary).or_else(|| env::var_os(legacy))
}

#[tauri::command]
async fn complete_dtd(
    id: u64,
    parent: String,
    preceding_children: Vec<String>,
    present_attributes: Vec<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DtdCompletionPayload, String> {
    const MAX_CONTEXT_NAMES: usize = 4_096;
    const MAX_NAME_BYTES: usize = 8 * 1024;
    if preceding_children.len() > MAX_CONTEXT_NAMES
        || present_attributes.len() > MAX_CONTEXT_NAMES
        || std::iter::once(&parent)
            .chain(preceding_children.iter())
            .chain(present_attributes.iter())
            .any(|name| name.is_empty() || name.len() > MAX_NAME_BYTES)
    {
        return Err("DTD completion context exceeds its safety limits".to_owned());
    }
    let (snapshot, document_path) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (document.snapshot(), document.path().cloned())
    };
    let revision = snapshot.revision();
    let result = async {
        let project = state
            .project
            .lock()
            .map_err(|_| "project store is unavailable".to_owned())?
            .clone();
        let source = snapshot.text();
        let document_type = xml_syntax::document_type(&source)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "document has no DOCTYPE association".to_owned())?;
        let (catalog_path, catalog_root, system_id, public_id) = if let Some(project) = project {
            if document_path
                .as_ref()
                .is_some_and(|path| !path.starts_with(&project.root))
            {
                return Err("document is outside the active project".to_owned());
            }
            let catalog_setting = project
                .manifest
                .xml
                .catalog
                .as_deref()
                .ok_or_else(|| "active project has no XML catalog".to_owned())?;
            let catalog_path = normalized_path(&project.root.join(catalog_setting))?;
            if !catalog_path.starts_with(&project.root) {
                return Err("project catalog is outside the project root".to_owned());
            }
            let system_id = document_type
                .system_id
                .clone()
                .ok_or_else(|| "DOCTYPE has no external system identifier".to_owned())?;
            (
                catalog_path,
                project.root,
                system_id,
                document_type.public_id.clone(),
            )
        } else {
            let bundled = bundled_jats_dtd(
                document_type.public_id.as_deref(),
                document_type.system_id.as_deref(),
            )
            .ok_or_else(|| "open a project with an XML Catalog to complete this DTD".to_owned())?;
            let catalog_path = bundled_resource(&app, bundled.catalog_resource)?;
            let catalog_root = catalog_path
                .parent()
                .ok_or_else(|| "built-in JATS catalog has no parent directory".to_owned())?
                .to_path_buf();
            (
                catalog_path,
                catalog_root,
                bundled.canonical_system_id.to_owned(),
                Some(bundled.public_id.to_owned()),
            )
        };
        let cache_key = (system_id.clone(), public_id.clone());
        let cached = state
            .dtd_indexes
            .lock()
            .map_err(|_| "DTD index cache is unavailable".to_owned())?
            .get(&cache_key)
            .cloned();
        let index = if let Some(index) = cached {
            index
        } else {
            let policy =
                ResourcePolicy::offline([catalog_root]).map_err(|error| error.to_string())?;
            let catalog =
                CatalogResolver::load(&catalog_path, policy).map_err(|error| error.to_string())?;
            let engine = Libxml2DtdIndexEngine::new(libxml2_helper_path()?)
                .map_err(|error| error.to_string())?;
            let report = engine
                .compile(DtdIndexRequest {
                    catalog: &catalog,
                    system_id: &system_id,
                    public_id: public_id.as_deref(),
                })
                .await
                .map_err(|error| error.to_string())?;
            state
                .dtd_indexes
                .lock()
                .map_err(|_| "DTD index cache is unavailable".to_owned())?
                .insert(cache_key, report.index.clone());
            report.index
        };
        let parent = ExpandedName::new(None, &parent).map_err(|error| error.to_string())?;
        let children = preceding_children
            .iter()
            .map(|name| ExpandedName::new(None, name).map_err(|error| error.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        let present = present_attributes
            .iter()
            .map(|name| ExpandedName::new(None, name).map_err(|error| error.to_string()))
            .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
        let child_completion = index
            .complete_children(&parent, &children)
            .map_err(|error| error.to_string())?;
        let mut attributes = index
            .complete_attributes(&parent, &present)
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|attribute| {
                let (default_value, fixed) = match attribute.value_constraint {
                    Some(ValueConstraint::Default(value)) => (Some(value), false),
                    Some(ValueConstraint::Fixed(value)) => (Some(value), true),
                    None => (None, false),
                };
                DtdAttributePayload {
                    name: attribute.name.local_name,
                    required: attribute.use_kind == AttributeUse::Required,
                    values: attribute.allowed_values,
                    default_value,
                    fixed,
                }
            })
            .collect::<Vec<_>>();
        extend_sps_1_10_completion(&source, &parent.local_name, &mut attributes);
        Ok(DtdCompletionPayload {
            revision,
            children: child_completion
                .children
                .into_iter()
                .map(|name| name.local_name)
                .collect(),
            attributes,
            can_close: child_completion.can_close,
            accepts_any: child_completion.accepts_any,
        })
    }
    .await;
    audit::event(
        "completion.dtd",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        Some(revision),
        Some("libxml2"),
    );
    result
}

#[tauri::command]
async fn complete_xsd(
    id: u64,
    context: XsdCompletionContext,
    state: State<'_, AppState>,
) -> Result<XsdCompletionPayload, String> {
    const MAX_CONTEXT_NAMES: usize = 4_096;
    if context.preceding_children.len() > MAX_CONTEXT_NAMES
        || context.present_attributes.len() > MAX_CONTEXT_NAMES
    {
        return Err("XSD completion context exceeds its safety limits".to_owned());
    }
    let validate_name = |name: &ExpandedName| {
        ExpandedName::new(name.namespace_uri.as_deref(), &name.local_name)
            .map(|_| ())
            .map_err(|error| error.to_string())
    };
    validate_name(&context.parent)?;
    for name in context
        .preceding_children
        .iter()
        .chain(context.present_attributes.iter())
    {
        validate_name(name)?;
    }
    let (snapshot, document_path) = {
        let documents = state
            .documents
            .lock()
            .map_err(|_| "document store is unavailable".to_owned())?;
        let document = documents
            .get(&id)
            .ok_or_else(|| "document is not open".to_owned())?;
        (document.snapshot(), document.path().cloned())
    };
    let revision = snapshot.revision();
    let result = async {
        let project = state
            .project
            .lock()
            .map_err(|_| "project store is unavailable".to_owned())?
            .clone()
            .ok_or_else(|| "open a project before requesting XSD completion".to_owned())?;
        if document_path
            .as_ref()
            .is_some_and(|path| !path.starts_with(&project.root))
        {
            return Err("document is outside the active project".to_owned());
        }
        let catalog_setting = project
            .manifest
            .xml
            .catalog
            .as_deref()
            .ok_or_else(|| "active project has no XML catalog".to_owned())?;
        let catalog_path = normalized_path(&project.root.join(catalog_setting))?;
        if !catalog_path.starts_with(&project.root) {
            return Err("project catalog is outside the project root".to_owned());
        }
        let association = xml_syntax::schema_association(&snapshot.text())
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "document has no XSD association".to_owned())?;
        let schema_uri = match context.parent.namespace_uri.as_deref() {
            Some(namespace) => association.namespace_locations.get(namespace).cloned(),
            None => association.no_namespace_schema_location,
        }
        .ok_or_else(|| "document has no XSD association for the current namespace".to_owned())?;
        let cached = state
            .xsd_indexes
            .lock()
            .map_err(|_| "XSD index cache is unavailable".to_owned())?
            .get(&schema_uri)
            .cloned();
        let index = if let Some(index) = cached {
            index
        } else {
            let policy = ResourcePolicy::offline([project.root.clone()])
                .map_err(|error| error.to_string())?;
            let catalog =
                CatalogResolver::load(&catalog_path, policy).map_err(|error| error.to_string())?;
            let engine = Libxml2XsdIndexEngine::new(libxml2_helper_path()?)
                .map_err(|error| error.to_string())?;
            let report = engine
                .compile(XsdIndexRequest {
                    catalog: &catalog,
                    uri: &schema_uri,
                })
                .await
                .map_err(|error| error.to_string())?;
            state
                .xsd_indexes
                .lock()
                .map_err(|_| "XSD index cache is unavailable".to_owned())?
                .insert(schema_uri, report.index.clone());
            report.index
        };
        let present = context
            .present_attributes
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
        let child_completion = index
            .complete_children(&context.parent, &context.preceding_children)
            .map_err(|error| error.to_string())?;
        let attributes = index
            .complete_attributes(&context.parent, &present)
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|attribute| {
                let (default_value, fixed) = match attribute.value_constraint {
                    Some(ValueConstraint::Default(value)) => (Some(value), false),
                    Some(ValueConstraint::Fixed(value)) => (Some(value), true),
                    None => (None, false),
                };
                XsdAttributePayload {
                    name: attribute.name,
                    required: attribute.use_kind == AttributeUse::Required,
                    values: attribute.allowed_values,
                    default_value,
                    fixed,
                }
            })
            .collect();
        Ok(XsdCompletionPayload {
            revision,
            children: child_completion.children,
            attributes,
            can_close: child_completion.can_close,
            accepts_any: child_completion.accepts_any,
        })
    }
    .await;
    audit::event(
        "completion.xsd",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        Some(revision),
        Some("libxml2"),
    );
    result
}

#[tauri::command]
fn format_document(
    id: u64,
    indent_size: usize,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let documents = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?;
    let document = documents
        .get(&id)
        .ok_or_else(|| "document is not open".to_owned())?;
    let revision = document.revision();
    let result = xml_syntax::pretty_print(&document.snapshot().text(), indent_size)
        .map_err(|error| error.to_string());
    audit::event(
        "document.format",
        if result.is_ok() { "success" } else { "failure" },
        "document",
        id,
        Some(revision),
        None,
    );
    result
}

#[tauri::command]
fn save_document(
    id: u64,
    path: String,
    comparison_other_id: Option<u64>,
    state: State<'_, AppState>,
) -> Result<DocumentPayload, String> {
    let requested = PathBuf::from(path);
    let parent = requested
        .parent()
        .ok_or_else(|| "save path has no parent directory".to_owned())?;
    let canonical_parent = normalized_path(parent)?;
    let file_name = requested
        .file_name()
        .ok_or_else(|| "save path has no file name".to_owned())?;
    let target = canonical_parent.join(file_name);

    let mut documents = state
        .documents
        .lock()
        .map_err(|_| "document store is unavailable".to_owned())?;
    if let Some(other_id) = comparison_other_id {
        let other_path = documents.get(&other_id).and_then(XmlDocument::path);
        if other_path.is_some_and(|other| {
            other == &target
                || target
                    .canonicalize()
                    .is_ok_and(|canonical| &canonical == other)
        }) {
            return Err("the save path belongs to the other comparison document".to_owned());
        }
    }
    let document = documents
        .get_mut(&id)
        .ok_or_else(|| "document is not open".to_owned())?;
    let snapshot = document.snapshot();
    let temporary = target.with_extension("o2xml.tmp");
    fs::write(&temporary, snapshot.text())
        .map_err(|error| format!("cannot write file: {error}"))?;
    fs::rename(&temporary, &target)
        .map_err(|error| format!("cannot atomically replace file: {error}"))?;
    document.mark_saved(target);
    let payload = document_payload(id, document);
    let saved_path = document.path().cloned();
    drop(documents);
    if let Some(saved_path) = saved_path {
        state
            .file_stamps
            .lock()
            .map_err(|_| "file state store is unavailable".to_owned())?
            .insert(id, file_stamp(&saved_path));
    }
    audit::event(
        "document.save",
        "success",
        "document",
        id,
        Some(payload.revision),
        None,
    );
    Ok(payload)
}

#[tauri::command]
fn open_project(path: String, state: State<'_, AppState>) -> Result<ProjectPayload, String> {
    let manifest_path = normalized_path(Path::new(&path))?;
    if manifest_path.file_name().and_then(|name| name.to_str()) != Some("project.toml") {
        return Err("select a project.toml file".to_owned());
    }
    let source = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("cannot read project manifest: {error}"))?;
    let manifest = xml_project::parse_manifest(&source).map_err(|error| error.to_string())?;
    let root = manifest_path
        .parent()
        .ok_or_else(|| "project manifest has no parent directory".to_owned())?;
    let mut files = Vec::new();
    collect_project_files(root, root, 0, &mut files)?;
    files.sort();
    let payload = ProjectPayload {
        path: root.to_string_lossy().into_owned(),
        manifest: manifest.clone(),
        files,
    };
    *state
        .project
        .lock()
        .map_err(|_| "project store is unavailable".to_owned())? = Some(OpenedProject {
        root: root.to_path_buf(),
        manifest,
    });
    state
        .dtd_indexes
        .lock()
        .map_err(|_| "DTD index cache is unavailable".to_owned())?
        .clear();
    state
        .xsd_indexes
        .lock()
        .map_err(|_| "XSD index cache is unavailable".to_owned())?
        .clear();
    audit::event("project.open", "success", "project", 0, None, None);
    Ok(payload)
}

fn collect_project_files(
    root: &Path,
    directory: &Path,
    depth: usize,
    files: &mut Vec<String>,
) -> Result<(), String> {
    const MAX_DEPTH: usize = 12;
    const MAX_FILES: usize = 10_000;
    if depth > MAX_DEPTH || files.len() >= MAX_FILES {
        return Ok(());
    }
    let entries =
        fs::read_dir(directory).map_err(|error| format!("cannot read project: {error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("cannot read project entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("cannot inspect project entry: {error}"))?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            collect_project_files(root, &entry.path(), depth + 1, files)?;
        } else if file_type.is_file() {
            if let Ok(relative) = entry.path().strip_prefix(root) {
                files.push(relative.to_string_lossy().into_owned());
            }
        }
        if files.len() >= MAX_FILES {
            break;
        }
    }
    Ok(())
}

pub fn run() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _subscriber = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();

    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(forward_windows_launch));

    let application = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            pending_open_paths: Mutex::new(launch_document_paths(env::args_os(), None)),
            ..AppState::default()
        })
        .setup(startup_window::show_main_window)
        .invoke_handler(tauri::generate_handler![
            take_pending_open_paths,
            new_document,
            open_document,
            get_document,
            close_document,
            check_external_change,
            acknowledge_external_change,
            reload_document,
            update_document,
            analyze_document,
            run_transformation,
            evaluate_xpath,
            evaluate_xquery,
            compare_document,
            merge_diff_hunk,
            inspect_grid,
            edit_grid_cell,
            inspect_author,
            preview_author,
            edit_author_text,
            complete_dtd,
            complete_xsd,
            format_document,
            save_document,
            open_project,
        ])
        .run(tauri::generate_context!());

    if let Err(error) = application {
        tracing::error!(action = "application.run", result = "failure", error = %error);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_document_arguments_from_explorer() {
        let first = r"C:\Artigos SciELO\Edição final.XML";
        let second = r"C:\Artigos SciELO\Regras.sch";
        let arguments = [
            "SciXML.exe",
            first,
            "--flag=unused.xml",
            second,
            "notes.txt",
        ];
        assert_eq!(
            launch_document_paths(arguments.map(OsString::from), None),
            [first, second]
        );
    }

    #[test]
    fn plain_application_launch_has_no_document() {
        assert!(launch_document_paths([OsString::from("SciXML.exe")], None).is_empty());
    }

    #[test]
    fn resolves_forwarded_relative_paths_against_the_sending_instance() {
        let sender_directory = std::env::temp_dir().join("Segunda instância");
        let absolute_file = std::env::temp_dir().join("Outro XML.xml");
        let relative_file = "Artigo final.xml";
        assert_eq!(
            launch_document_paths(
                [
                    OsString::from("SciXML.exe"),
                    OsString::from(relative_file),
                    absolute_file.clone().into_os_string(),
                ],
                Some(&sender_directory),
            ),
            [
                sender_directory.join(relative_file).to_string_lossy(),
                absolute_file.to_string_lossy(),
            ]
        );
    }

    #[test]
    fn recognizes_bundled_jats_11_and_13_identifiers() {
        let jats_11 = bundled_jats_dtd(
            Some("-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.1 20151215//EN"),
            Some("http://jats.nlm.nih.gov/publishing/1.1/JATS-journalpublishing1.dtd"),
        );
        let jats_13 = bundled_jats_dtd(
            Some("-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.3 20210610//EN"),
            Some("https://jats.nlm.nih.gov/publishing/1.3/JATS-journalpublishing1-3.dtd"),
        );

        assert_eq!(jats_11.map(|jats| jats.label), Some("JATS 1.1"));
        assert_eq!(jats_13.map(|jats| jats.label), Some("JATS 1.3"));
        assert!(bundled_jats_dtd(None, Some("https://example.org/article.dtd")).is_none());
    }

    #[test]
    fn bundled_jats_errors_show_the_grammar_version_and_location() -> Result<(), String> {
        for bundled in BUNDLED_JATS_DTDS {
            let catalog_path = Path::new(env!("CARGO_MANIFEST_DIR")).join(bundled.catalog_resource);
            let source = format!(
                "<!DOCTYPE article PUBLIC \"{}\" \"{}\">\n\
                 <article>\n\
                 <front><journal-meta><journal-id>test</journal-id></journal-meta>\
                 <article-meta><title-group><article-title>Test</article-title></title-group></article-meta></front>\n\
                 <back><fn-group>\n\
                 <fn fn-type=\"invalid-test-value\"><p>Test</p></fn>\n\
                 </fn-group></back>\n\
                 </article>",
                bundled.public_id, bundled.canonical_system_id,
            );
            let stage = tauri::async_runtime::block_on(validate_bundled_jats_grammar(
                bundled,
                &catalog_path,
                &source,
                Revision(1),
                Some("invalid-jats.xml"),
            ))?;

            assert!(matches!(stage.status, FrameworkStageStatus::Failed));
            assert!(stage
                .diagnostics
                .iter()
                .all(|diagnostic| diagnostic.source == bundled.label));
            assert!(
                stage.diagnostics.iter().any(|diagnostic| {
                    diagnostic.message.contains("invalid-test-value")
                        && diagnostic.message.contains("fn-type")
                        && diagnostic.span.start.line == 5
                }),
                "expected a navigable {} diagnostic: {:?}",
                bundled.label,
                stage.diagnostics
            );
        }
        Ok(())
    }

    #[test]
    fn detects_sps_version_from_article_specific_use() -> Result<(), String> {
        assert_eq!(
            detected_sps_version(r#"<article specific-use="sps-1.9"/>"#)?,
            Some("1.9")
        );
        assert_eq!(
            detected_sps_version(r#"<article specific-use="SPS-1.10"/>"#)?,
            Some("1.10")
        );
        assert_eq!(
            detected_sps_version(r#"<article specific-use="other"/>"#)?,
            None
        );
        Ok(())
    }

    #[test]
    fn adds_sps_1_10_values_to_jats_attribute_completion() {
        let mut fn_attributes = vec![DtdAttributePayload {
            name: "fn-type".to_owned(),
            required: false,
            values: vec!["abbr".to_owned(), "coi-statement".to_owned()],
            default_value: None,
            fixed: false,
        }];
        extend_sps_1_10_completion(
            r#"<article specific-use="sps-1.10"><fn fn-type=""/></article>"#,
            "fn",
            &mut fn_attributes,
        );
        assert!(fn_attributes[0]
            .values
            .iter()
            .any(|value| value == "data-availability"));
        assert_eq!(
            fn_attributes[0]
                .values
                .iter()
                .filter(|value| value.as_str() == "coi-statement")
                .count(),
            1
        );

        let mut sub_article_attributes = vec![DtdAttributePayload {
            name: "article-type".to_owned(),
            required: false,
            values: Vec::new(),
            default_value: None,
            fixed: false,
        }];
        extend_sps_1_10_completion(
            r#"<article specific-use="sps-1.10"/>"#,
            "sub-article",
            &mut sub_article_attributes,
        );
        assert_eq!(sub_article_attributes[0].values, ["reviewer-report"]);
    }

    #[test]
    fn author_preview_exposes_translation_languages() -> Result<(), String> {
        let source = r#"<article xml:lang="en"><front/><body/><sub-article article-type="translation" xml:lang="pt"><front-stub/><body/></sub-article><sub-article article-type="translation" xml:lang="es"><front-stub/><body/></sub-article><sub-article article-type="reviewer-report" xml:lang="fr"/></article>"#;
        assert_eq!(jats_preview_languages(source)?, vec!["en", "pt", "es"]);
        Ok(())
    }

    #[test]
    fn project_keeps_sps_stage_when_jats_stage_fails() -> Result<(), Box<dyn std::error::Error>> {
        let root = fs::canonicalize(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/project"),
        )?;
        let manifest =
            xml_project::parse_manifest(&fs::read_to_string(root.join("project.toml"))?)?;
        let project = OpenedProject { root, manifest };
        let source = r#"<article article-type="unsupported" dtd-version="1.3" specific-use="sps-1.10"><front><article-meta><title-group><article-title>Example</article-title></title-group></article-meta></front><body/></article>"#;
        let stages = tauri::async_runtime::block_on(validate_project_framework(
            &project,
            source,
            Revision(1),
            Some("article.xml"),
        ))?;

        assert_eq!(stages.len(), 2);
        assert_eq!(stages[0].id, "jats-grammar");
        assert!(matches!(stages[0].status, FrameworkStageStatus::Failed));
        assert_eq!(stages[1].id, "sps-rules");
        Ok(())
    }

    #[test]
    fn author_preview_loads_only_declared_confined_images() -> Result<(), Box<dyn std::error::Error>>
    {
        let temporary = tempfile::tempdir()?;
        let article_directory = temporary.path().join("article");
        fs::create_dir(&article_directory)?;
        let document_path = article_directory.join("article.xml");
        fs::write(&document_path, b"placeholder")?;
        fs::write(
            article_directory.join("figure.png"),
            b"\x89PNG\r\n\x1a\npreview",
        )?;
        fs::write(
            temporary.path().join("outside.png"),
            b"\x89PNG\r\n\x1a\noutside",
        )?;
        let source = r#"<article xmlns:xlink="http://www.w3.org/1999/xlink"><graphic xlink:href="figure.png"/><graphic xlink:href="../outside.png"/><inline-graphic xlink:href="https://example.org/remote.png"/></article>"#;

        let (assets, skipped) = collect_author_preview_assets(source, Some(&document_path))?;

        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].source, "figure.png");
        assert!(assets[0].data_uri.starts_with("data:image/png;base64,"));
        assert_eq!(skipped, 2);
        Ok(())
    }

    #[test]
    fn author_preview_transcodes_tiff_images_for_browser_display(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let temporary = tempfile::tempdir()?;
        let document_path = temporary.path().join("article.xml");
        fs::write(&document_path, b"placeholder")?;
        let mut encoded = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2).write_to(&mut encoded, ImageFormat::Tiff)?;
        fs::write(temporary.path().join("figure.tif"), encoded.get_ref())?;
        fs::write(temporary.path().join("inline.TIFF"), encoded.get_ref())?;
        let source = r#"<article xmlns:xlink="http://www.w3.org/1999/xlink"><graphic xlink:href="figure.tif"/><inline-graphic xlink:href="inline.TIFF"/></article>"#;

        let (assets, skipped) = collect_author_preview_assets(source, Some(&document_path))?;

        assert_eq!(assets.len(), 2);
        assert_eq!(assets[0].source, "figure.jpg");
        assert_eq!(assets[1].source, "inline.jpg");
        assert!(assets
            .iter()
            .all(|asset| asset.data_uri.starts_with("data:image/png;base64,")));
        assert_eq!(skipped, 0);
        Ok(())
    }

    #[test]
    fn author_preview_rejects_disguised_and_unknown_images(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let temporary = tempfile::tempdir()?;
        let document_path = temporary.path().join("article.xml");
        fs::write(&document_path, b"placeholder")?;
        fs::write(temporary.path().join("vector.svg"), b"<svg><script/></svg>")?;
        fs::write(temporary.path().join("fake.jpg"), b"not an image")?;
        let source = r#"<article xmlns:xlink="http://www.w3.org/1999/xlink"><graphic xlink:href="vector.svg"/><graphic xlink:href="fake.jpg"/></article>"#;

        let (assets, skipped) = collect_author_preview_assets(source, Some(&document_path))?;

        assert!(assets.is_empty());
        assert_eq!(skipped, 2);
        Ok(())
    }

    #[test]
    fn follows_packtools_raster_extension_rules() {
        assert_eq!(packtools_image_reference("figure"), "figure.jpg");
        assert_eq!(packtools_image_reference("figure.tif"), "figure.jpg");
        assert_eq!(packtools_image_reference("figure.TIFF"), "figure.jpg");
        assert_eq!(packtools_image_reference("figure.webp"), "figure.webp");
    }

    #[test]
    fn detects_only_browser_safe_raster_signatures() {
        assert_eq!(
            preview_image_media_type(b"\x89PNG\r\n\x1a\n"),
            Some("image/png")
        );
        assert_eq!(
            preview_image_media_type(b"\xff\xd8\xff\xe0"),
            Some("image/jpeg")
        );
        assert_eq!(preview_image_media_type(b"GIF89a"), Some("image/gif"));
        assert_eq!(
            preview_image_media_type(b"RIFF0000WEBP"),
            Some("image/webp")
        );
        assert_eq!(preview_image_media_type(b"<svg><script/></svg>"), None);
    }
}
