use std::{
    ops::Range,
    time::{Duration, Instant},
};

use quick_xml::{
    escape::unescape,
    events::{BytesStart, Event},
    name::ResolveResult,
    reader::NsReader,
    XmlVersion,
};
use serde::{Deserialize, Serialize};
use similar::{capture_diff_slices_deadline, Algorithm, DiffOp, DiffTag};
use thiserror::Error;
use xml_document::LineIndex;
use xml_domain::{Revision, SourcePosition, SourceSpan};

const MAX_INPUT_BYTES: usize = 128 * 1024 * 1024;
const MAX_TOKENS: usize = 50_000;
const DIFF_TIMEOUT: Duration = Duration::from_millis(300);
const MAX_INLINE_BYTES: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct XmlDiffOptions {
    pub ignore_whitespace_only_text: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XmlDiffReport {
    pub semantic_equal: bool,
    pub exact_equal: bool,
    pub hunks: Vec<XmlDiffHunk>,
    pub coarse: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XmlDiffHunk {
    pub kind: DiffKind,
    pub left: Option<SourceSpan>,
    pub right: Option<SourceSpan>,
    pub left_anchor: SourcePosition,
    pub right_anchor: SourcePosition,
    pub left_tokens: usize,
    pub right_tokens: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffKind {
    Added,
    Removed,
    Changed,
}

pub fn compare(
    left: &str,
    right: &str,
    options: XmlDiffOptions,
) -> Result<XmlDiffReport, XmlDiffError> {
    compare_internal(left, right, options, false).map(|(report, _)| report)
}

pub fn compare_aligned(
    left: &str,
    right: &str,
    options: XmlDiffOptions,
) -> Result<(XmlDiffReport, Vec<[usize; 2]>), XmlDiffError> {
    compare_internal(left, right, options, true)
}

fn compare_internal(
    left: &str,
    right: &str,
    options: XmlDiffOptions,
    align_lines: bool,
) -> Result<(XmlDiffReport, Vec<[usize; 2]>), XmlDiffError> {
    if left.len() > MAX_INPUT_BYTES || right.len() > MAX_INPUT_BYTES {
        return Err(XmlDiffError::InputTooLarge {
            limit: MAX_INPUT_BYTES,
        });
    }
    let left_tokens = tokenize(left, options)?;
    let right_tokens = tokenize(right, options)?;
    let semantic_equal = left_tokens
        .iter()
        .map(|token| &token.canonical)
        .eq(right_tokens.iter().map(|token| &token.canonical));
    let exact_equal = left == right;
    if semantic_equal && (!align_lines || exact_equal) {
        return Ok((
            XmlDiffReport {
                semantic_equal,
                exact_equal,
                hunks: Vec::new(),
                coarse: false,
            },
            Vec::new(),
        ));
    }
    let left_keys: Vec<&str> = left_tokens
        .iter()
        .map(|token| token.canonical.as_str())
        .collect();
    let right_keys: Vec<&str> = right_tokens
        .iter()
        .map(|token| token.canonical.as_str())
        .collect();
    let deadline = Instant::now() + DIFF_TIMEOUT;
    let operations =
        capture_diff_slices_deadline(Algorithm::Myers, &left_keys, &right_keys, Some(deadline));
    let coarse = Instant::now() >= deadline;
    let left_index = LineIndex::new(left);
    let right_index = LineIndex::new(right);
    let line_pairs = if align_lines {
        matching_lines(
            &operations,
            (&left_index, &left_tokens),
            (&right_index, &right_tokens),
        )
    } else {
        Vec::new()
    };
    let hunks = operations
        .into_iter()
        .filter(|operation| operation.tag() != DiffTag::Equal)
        .map(|operation| {
            let left_range = operation.old_range();
            let right_range = operation.new_range();
            let left_count = left_range.len();
            let right_count = right_range.len();
            XmlDiffHunk {
                kind: match (left_count, right_count) {
                    (0, _) => DiffKind::Added,
                    (_, 0) => DiffKind::Removed,
                    _ => DiffKind::Changed,
                },
                left: token_span(
                    left,
                    &left_index,
                    &left_tokens,
                    left_range.start,
                    left_range.end,
                ),
                right: token_span(
                    right,
                    &right_index,
                    &right_tokens,
                    right_range.start,
                    right_range.end,
                ),
                left_anchor: token_anchor(left, &left_index, &left_tokens, left_range.start),
                right_anchor: token_anchor(right, &right_index, &right_tokens, right_range.start),
                left_tokens: left_count,
                right_tokens: right_count,
            }
        })
        .collect();
    Ok((
        XmlDiffReport {
            semantic_equal,
            exact_equal,
            hunks,
            coarse,
        },
        line_pairs,
    ))
}

fn matching_lines(
    operations: &[DiffOp],
    (left_index, left_tokens): (&LineIndex, &[Token]),
    (right_index, right_tokens): (&LineIndex, &[Token]),
) -> Vec<[usize; 2]> {
    let mut pairs = Vec::new();
    for operation in operations
        .iter()
        .filter(|operation| operation.tag() == DiffTag::Equal)
    {
        let mut previous = None;
        let mut run_offset = None;
        for (left, right) in left_tokens[operation.old_range()]
            .iter()
            .zip(&right_tokens[operation.new_range()])
        {
            let left = left_index.line_number(left.start);
            let right = right_index.line_number(right.start);
            let offset = right as isize - left as isize;
            if run_offset != Some(offset) {
                pairs.extend(previous);
                pairs.push([left, right]);
                run_offset = Some(offset);
            }
            previous = Some([left, right]);
        }
        pairs.extend(previous);
    }
    pairs.dedup();
    pairs
}

/// Apply one semantic hunk from `right` to `left`, then reject the result unless
/// it remains a well-formed XML document. The caller still owns schema-level
/// validation and the editor transaction/undo boundary.
pub fn merge_hunk(
    left: &str,
    right: &str,
    options: XmlDiffOptions,
    hunk_index: usize,
) -> Result<String, XmlDiffError> {
    let report = compare(left, right, options)?;
    let hunk = report
        .hunks
        .get(hunk_index)
        .ok_or(XmlDiffError::UnknownHunk { index: hunk_index })?;
    apply_hunk(left, right, hunk)
}

/// Apply the ranges from a comparison of the same two source snapshots.
pub fn apply_hunk(left: &str, right: &str, hunk: &XmlDiffHunk) -> Result<String, XmlDiffError> {
    let left_range = hunk_range(hunk.left.as_ref(), hunk.left_anchor.byte);
    let right_range = hunk_range(hunk.right.as_ref(), hunk.right_anchor.byte);
    let (left_start, left_end) = (left_range.start, left_range.end);
    let (right_start, right_end) = (right_range.start, right_range.end);
    let replacement = right
        .get(right_start..right_end)
        .ok_or(XmlDiffError::InvalidSpan)?;
    if left.get(left_start..left_end).is_none() {
        return Err(XmlDiffError::InvalidSpan);
    }
    let mut merged = String::with_capacity(
        left.len()
            .saturating_sub(left_end.saturating_sub(left_start))
            .saturating_add(replacement.len()),
    );
    merged.push_str(left.get(..left_start).ok_or(XmlDiffError::InvalidSpan)?);
    merged.push_str(replacement);
    merged.push_str(left.get(left_end..).ok_or(XmlDiffError::InvalidSpan)?);
    if let Some(diagnostic) = xml_syntax::validate_well_formed(&merged, Revision(0), None)
        .into_iter()
        .next()
    {
        return Err(XmlDiffError::InvalidMerge(diagnostic.message));
    }
    Ok(merged)
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Token {
    canonical: String,
    start: usize,
    end: usize,
}

fn tokenize(source: &str, options: XmlDiffOptions) -> Result<Vec<Token>, XmlDiffError> {
    let mut reader = NsReader::from_str(source);
    reader.config_mut().trim_text(false);
    let mut tokens = Vec::new();
    loop {
        let start = usize::try_from(reader.buffer_position()).unwrap_or(usize::MAX);
        let (namespace, event) = reader
            .read_resolved_event()
            .map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
        let namespace = OwnedNamespace::from(namespace);
        let end = usize::try_from(reader.buffer_position()).unwrap_or(source.len());
        match event {
            Event::Start(element) => push_token(
                &mut tokens,
                canonical_start(&reader, &namespace, &element)?,
                start,
                end,
            )?,
            Event::Empty(element) => {
                let name = expanded_name(&namespace, element.local_name().as_ref())?;
                push_token(
                    &mut tokens,
                    canonical_start(&reader, &namespace, &element)?,
                    start,
                    end,
                )?;
                push_token(&mut tokens, format!("end:{name}"), start, end)?;
            }
            Event::End(element) => push_token(
                &mut tokens,
                format!(
                    "end:{}",
                    expanded_name(&namespace, element.local_name().as_ref())?
                ),
                start,
                end,
            )?,
            Event::Text(text) => {
                let decoded = text
                    .xml_content(XmlVersion::Implicit1_0)
                    .map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
                let decoded = unescape(&decoded)
                    .map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
                if !(options.ignore_whitespace_only_text && decoded.trim().is_empty()) {
                    push_token(&mut tokens, format!("text:{decoded}"), start, end)?;
                }
            }
            Event::CData(text) => {
                let decoded = text
                    .decode()
                    .map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
                push_token(&mut tokens, format!("text:{decoded}"), start, end)?;
            }
            Event::Comment(text) => push_token(
                &mut tokens,
                format!("comment:{}", String::from_utf8_lossy(text.as_ref())),
                start,
                end,
            )?,
            Event::PI(text) => push_token(
                &mut tokens,
                format!("pi:{}", String::from_utf8_lossy(text.as_ref())),
                start,
                end,
            )?,
            Event::DocType(text) => push_token(
                &mut tokens,
                format!("doctype:{}", String::from_utf8_lossy(text.as_ref())),
                start,
                end,
            )?,
            Event::GeneralRef(text) => push_token(
                &mut tokens,
                format!("ref:{}", String::from_utf8_lossy(text.as_ref())),
                start,
                end,
            )?,
            Event::Eof => break,
            Event::Decl(_) => {}
        }
    }
    Ok(tokens)
}

fn canonical_start(
    reader: &NsReader<&[u8]>,
    namespace: &OwnedNamespace,
    element: &BytesStart<'_>,
) -> Result<String, XmlDiffError> {
    let name = expanded_name(namespace, element.local_name().as_ref())?;
    let mut attributes = Vec::new();
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
        if attribute.key.as_ref() == b"xmlns" || attribute.key.as_ref().starts_with(b"xmlns:") {
            continue;
        }
        let (namespace, local) = reader.resolver().resolve_attribute(attribute.key);
        let namespace = OwnedNamespace::from(namespace);
        let name = expanded_name(&namespace, local.as_ref())?;
        let value = attribute
            .decoded_and_normalized_value(XmlVersion::Implicit1_0, reader.decoder())
            .map_err(|error| XmlDiffError::InvalidXml(error.to_string()))?;
        attributes.push((name, value.into_owned()));
    }
    attributes.sort();
    let attributes = attributes
        .into_iter()
        .map(|(name, value)| format!("|{name}={value}"))
        .collect::<String>();
    Ok(format!("start:{name}{attributes}"))
}

#[derive(Clone, Debug)]
enum OwnedNamespace {
    Unbound,
    Bound(Vec<u8>),
    Unknown(Vec<u8>),
}

impl From<ResolveResult<'_>> for OwnedNamespace {
    fn from(value: ResolveResult<'_>) -> Self {
        match value {
            ResolveResult::Unbound => Self::Unbound,
            ResolveResult::Bound(namespace) => Self::Bound(namespace.as_ref().to_vec()),
            ResolveResult::Unknown(prefix) => Self::Unknown(prefix),
        }
    }
}

fn expanded_name(namespace: &OwnedNamespace, local: &[u8]) -> Result<String, XmlDiffError> {
    let local = String::from_utf8_lossy(local);
    match namespace {
        OwnedNamespace::Bound(namespace) => {
            Ok(format!("{{{}}}{local}", String::from_utf8_lossy(namespace)))
        }
        OwnedNamespace::Unbound => Ok(local.into_owned()),
        OwnedNamespace::Unknown(prefix) => Err(XmlDiffError::UnknownPrefix(
            String::from_utf8_lossy(prefix).into_owned(),
        )),
    }
}

fn push_token(
    tokens: &mut Vec<Token>,
    canonical: String,
    start: usize,
    end: usize,
) -> Result<(), XmlDiffError> {
    if tokens.len() >= MAX_TOKENS {
        return Err(XmlDiffError::TooManyTokens { limit: MAX_TOKENS });
    }
    tokens.push(Token {
        canonical,
        start,
        end,
    });
    Ok(())
}

fn hunk_range(span: Option<&SourceSpan>, anchor: usize) -> Range<usize> {
    span.map_or(anchor..anchor, |span| span.start.byte..span.end.byte)
}

#[derive(Debug, Default, Serialize)]
pub struct DiffHighlights {
    pub left: Vec<Range<usize>>,
    pub right: Vec<Range<usize>>,
}

/// Refine semantic hunks for display while keeping the XML token ranges used by merge.
pub fn highlights(left: &str, right: &str, report: &XmlDiffReport) -> DiffHighlights {
    let mut highlights = DiffHighlights::default();
    let deadline = Instant::now() + DIFF_TIMEOUT;
    for hunk in &report.hunks {
        let left_range = hunk_range(hunk.left.as_ref(), hunk.left_anchor.byte);
        let right_range = hunk_range(hunk.right.as_ref(), hunk.right_anchor.byte);
        let Some(left_text) = left.get(left_range.clone()) else {
            continue;
        };
        let Some(right_text) = right.get(right_range.clone()) else {
            continue;
        };

        let prefix: usize = left_text
            .chars()
            .zip(right_text.chars())
            .take_while(|(left, right)| left == right)
            .map(|(character, _)| character.len_utf8())
            .sum();
        let suffix: usize = left_text[prefix..]
            .chars()
            .rev()
            .zip(right_text[prefix..].chars().rev())
            .take_while(|(left, right)| left == right)
            .map(|(character, _)| character.len_utf8())
            .sum();
        let left_range = left_range.start + prefix..left_range.end - suffix;
        let right_range = right_range.start + prefix..right_range.end - suffix;

        if left_range.is_empty()
            || right_range.is_empty()
            || left_range.len() + right_range.len() > MAX_INLINE_BYTES
            || Instant::now() >= deadline
        {
            highlights
                .left
                .extend((!left_range.is_empty()).then_some(left_range));
            highlights
                .right
                .extend((!right_range.is_empty()).then_some(right_range));
            continue;
        }

        let left_characters: Vec<char> = left[left_range.clone()].chars().collect();
        let right_characters: Vec<char> = right[right_range.clone()].chars().collect();
        let left_offsets = char_offsets(&left_characters, left_range.start);
        let right_offsets = char_offsets(&right_characters, right_range.start);
        for operation in capture_diff_slices_deadline(
            Algorithm::Myers,
            &left_characters,
            &right_characters,
            Some(deadline),
        ) {
            if operation.tag() == DiffTag::Equal {
                continue;
            }
            let old = operation.old_range();
            let new = operation.new_range();
            if !old.is_empty() {
                highlights
                    .left
                    .push(left_offsets[old.start]..left_offsets[old.end]);
            }
            if !new.is_empty() {
                highlights
                    .right
                    .push(right_offsets[new.start]..right_offsets[new.end]);
            }
        }
    }
    highlights
}

fn char_offsets(characters: &[char], start: usize) -> Vec<usize> {
    let mut offsets = Vec::with_capacity(characters.len() + 1);
    offsets.push(start);
    let mut offset = start;
    for character in characters {
        offset += character.len_utf8();
        offsets.push(offset);
    }
    offsets
}

fn token_span(
    source: &str,
    index: &LineIndex,
    tokens: &[Token],
    start: usize,
    end: usize,
) -> Option<SourceSpan> {
    if start == end {
        return None;
    }
    let first = tokens.get(start)?;
    let last = tokens.get(end.saturating_sub(1))?;
    Some(index.span(source, first.start, last.end))
}

fn token_anchor(source: &str, index: &LineIndex, tokens: &[Token], at: usize) -> SourcePosition {
    let byte = tokens
        .get(at)
        .map(|token| token.start)
        .or_else(|| tokens.last().map(|token| token.end))
        .unwrap_or_default();
    index.position(source, byte.min(source.len()))
}

#[derive(Debug, Error)]
pub enum XmlDiffError {
    #[error("XML diff input exceeds the {limit}-byte limit")]
    InputTooLarge { limit: usize },
    #[error("XML diff exceeds the {limit}-token limit")]
    TooManyTokens { limit: usize },
    #[error("invalid XML: {0}")]
    InvalidXml(String),
    #[error("unknown namespace prefix: {0}")]
    UnknownPrefix(String),
    #[error("XML diff hunk {index} does not exist")]
    UnknownHunk { index: usize },
    #[error("XML diff produced an invalid source span")]
    InvalidSpan,
    #[error("applying the XML diff hunk would create malformed XML: {0}")]
    InvalidMerge(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_attribute_order_and_namespace_prefix_spelling() -> Result<(), XmlDiffError> {
        let left = r#"<a:article xmlns:a="urn:jats" x="1" y="2"/>"#;
        let right = r#"<j:article xmlns:j="urn:jats" y="2" x="1"></j:article>"#;
        let report = compare(left, right, XmlDiffOptions::default())?;
        assert!(report.semantic_equal);
        assert!(!report.exact_equal);
        Ok(())
    }

    #[test]
    fn reports_navigable_structural_changes() -> Result<(), XmlDiffError> {
        let left = "<article><title>Old</title></article>";
        let right = "<article><title>New</title><body/></article>";
        let report = compare(left, right, XmlDiffOptions::default())?;
        assert!(!report.semantic_equal);
        assert_eq!(report.hunks.len(), 2);
        assert_eq!(report.hunks[0].kind, DiffKind::Changed);
        assert_eq!(report.hunks[1].kind, DiffKind::Added);
        assert_eq!(
            report.hunks[0].left.as_ref().map(|span| span.start.line),
            Some(1)
        );
        Ok(())
    }

    #[test]
    fn whitespace_policy_is_explicit() -> Result<(), XmlDiffError> {
        let compact = "<article><title>Example</title></article>";
        let formatted = "<article>\n  <title>Example</title>\n</article>";
        assert!(!compare(compact, formatted, XmlDiffOptions::default())?.semantic_equal);
        assert!(
            compare(
                compact,
                formatted,
                XmlDiffOptions {
                    ignore_whitespace_only_text: true,
                },
            )?
            .semantic_equal
        );
        Ok(())
    }

    #[test]
    fn applies_changed_and_added_hunks_only_when_result_is_well_formed() -> Result<(), XmlDiffError>
    {
        let left = "<article><title>Old</title></article>";
        let right = "<article><title>New</title><body/></article>";
        let changed = merge_hunk(left, right, XmlDiffOptions::default(), 0)?;
        assert_eq!(changed, "<article><title>New</title></article>");
        let added = merge_hunk(&changed, right, XmlDiffOptions::default(), 0)?;
        assert_eq!(added, right);
        Ok(())
    }

    #[test]
    fn separates_distant_edits_in_large_xml_and_highlights_only_changed_text(
    ) -> Result<(), XmlDiffError> {
        let paragraphs = "  <p>Conteúdo editorial repetido.</p>\n".repeat(3500);
        let left =
            format!("<article>\n  <day>09</day>\n{paragraphs}  <title>Café 📘</title>\n</article>");
        let right =
            format!("<article>\n  <day>16</day>\n{paragraphs}  <title>Café 📙</title>\n</article>");
        let report = compare(&left, &right, XmlDiffOptions::default())?;
        assert_eq!(report.hunks.len(), 2);
        let spans = highlights(&left, &right, &report);
        let left_changes: Vec<&str> = spans.left.into_iter().map(|range| &left[range]).collect();
        let right_changes: Vec<&str> = spans.right.into_iter().map(|range| &right[range]).collect();
        assert_eq!(left_changes, ["09", "📘"]);
        assert_eq!(right_changes, ["16", "📙"]);
        Ok(())
    }

    #[test]
    fn aligns_matching_lines_after_insertions_with_formatting_whitespace_ignored(
    ) -> Result<(), XmlDiffError> {
        let left = "<article>\n  <title>Same</title>\n  <body>Same</body>\n</article>";
        let right = "<article>\n  <title>Same</title>\n  <note>\n    <p>New</p>\n  </note>\n  <body>Same</body>\n</article>";
        let options = XmlDiffOptions {
            ignore_whitespace_only_text: true,
        };
        let (report, pairs) = compare_aligned(left, right, options)?;
        assert_eq!(report.hunks.len(), 1);
        assert!(pairs.contains(&[2, 2]));
        assert!(pairs.contains(&[3, 6]));
        assert!(pairs.contains(&[4, 7]));
        Ok(())
    }

    #[test]
    fn rejects_unknown_hunks() {
        assert!(matches!(
            merge_hunk("<a/>", "<b/>", XmlDiffOptions::default(), 5),
            Err(XmlDiffError::UnknownHunk { index: 5 })
        ));
    }
}
