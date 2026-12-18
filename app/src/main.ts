import "./styles.css";

import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  startCompletion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { xml } from "@codemirror/lang-xml";
import { tags } from "@lezer/highlight";
import {
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  searchKeymap,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { Compartment, EditorState, type Extension, type Text } from "@codemirror/state";
import { oneDarkTheme } from "@codemirror/theme-one-dark";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type ViewUpdate,
} from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { cursorPosition, primaryMonitor } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

import { approveApplicationClose, type ApplicationCloseDecision } from "./application-close";
import {
  editorPhrases,
  getLocale,
  initializeLocale,
  isLocale,
  localeNames,
  localeStorageKey,
  persistLocale,
  supportedLocales,
  t,
  type MessageKey,
} from "./i18n";
import { mountLocalizedShell } from "./localized-shell";
import { linkedClosingTagChange, selectXmlElementOnDoubleClick } from "./editor-behavior";
import {
  attributeApplication,
  attributeTextContext,
  isAttributeCompletionPosition,
  otherAttributeNames,
} from "./editor-completion";
import {
  detachedDocumentRequest,
  MAIN_WINDOW_LABEL,
  RETURN_DOCUMENT_EVENT,
  returnDocumentRequest,
  tabDropDestination,
  WINDOW_TRANSFER_TIMEOUT_MS,
  type ReturnDocumentResult,
  type WindowBounds,
} from "./windowing";
import { groupDiagnostics } from "./problem-groups";
import {
  comparisonHighlights,
  comparisonLinePairs,
  comparisonScrollTop,
  correspondingLine,
  highlightComparison,
  topComparisonLine,
  type LinePair,
} from "./comparison-editor";

import type {
  AnalysisPayload,
  AuthorContent,
  AuthorEditPayload,
  AuthorElement,
  AuthorPayload,
  AuthorPreviewPayload,
  AuthorTextRun,
  Diagnostic,
  DiffPayload,
  XmlDiffHunk,
  DocumentPayload,
  ExternalChangePayload,
  DtdCompletionPayload,
  ExpandedNamePayload,
  FrameworkStage,
  GridEditPayload,
  GridPayload,
  JatsInspection,
  OutlineEntry,
  ProjectPayload,
  SourceSpan,
  TransformPayload,
  XPathReport,
  XsdCompletionPayload,
  XQueryPayload,
} from "./contracts";

interface OpenDocument extends DocumentPayload {
  viewState: EditorState;
  syncPromise?: Promise<boolean>;
  savePromise?: Promise<boolean>;
}

interface Comparison {
  left: OpenDocument;
  originalLeftText: Text;
  right: OpenDocument;
  rightView: EditorView;
  focusedSide: "left" | "right";
  generation: number;
  timer?: number;
  refreshing: boolean;
  applying: boolean;
  pairs: LinePair[];
  stopScrollSync: () => void;
}

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("application root is missing");

initializeLocale(window.localStorage);
document.documentElement.lang = getLocale();

const refreshShellLocale = mountLocalizedShell(app, (label) => `
  <div class="shell">
    <header class="menubar">
      <div class="brand"><img src="/branding/scixml-icon.png" alt="" /><strong>SciXML</strong></div>
      <button data-action="new">${label("menu.new")}</button>
      <button data-action="open">${label("menu.open")}</button>
      <button data-action="save">${label("menu.save")}</button>
      <button data-action="project">${label("menu.project")}</button>
      <button data-action="format" title="${label("menu.prettyPrintTitle")}">${label("menu.prettyPrint")}</button>
      <button data-action="validate">${label("menu.validate")}</button>
      <select id="transform-scenario" class="transform-select" aria-label="${label("transform.scenario")}" disabled>
        <option>${label("transform.noScenarios")}</option>
      </select>
      <button data-action="transform" disabled>${label("menu.transform")}</button>
      <button data-action="diff">${label("menu.compare")}</button>
      <button data-action="author">${label("menu.authorMode")}</button>
      <button data-action="xpath">XPath</button>
      <span class="spacer"></span>
      <label class="language-control"><span>${label("language.label")}</span>
        <select id="language" aria-label="${label("language.label")}">
          ${supportedLocales.map((locale) => `<option value="${locale}" lang="${locale}">${localeNames[locale]}</option>`).join("")}
        </select>
      </label>
      <button data-action="theme" aria-label="${label("menu.toggleTheme")}">${label("menu.theme")}</button>
    </header>
    <main class="workspace">
      <aside class="sidebar">
        <section data-sidebar-panel="project">
          <h2><button type="button" class="sidebar-panel-toggle" aria-expanded="true" data-panel-name="${label("sidebar.project")}"><span>${label("sidebar.project")}</span><span class="sidebar-panel-chevron" aria-hidden="true">▾</span></button></h2>
          <div id="project-title" class="muted">${label("sidebar.noProject")}</div>
          <div id="project-files" class="tree"></div>
        </section>
        <section class="outline-section" data-sidebar-panel="outline">
          <h2><button type="button" class="sidebar-panel-toggle" aria-expanded="true" data-panel-name="${label("sidebar.outline")}"><span>${label("sidebar.outline")}</span><span class="sidebar-panel-chevron" aria-hidden="true">▾</span></button></h2>
          <div id="outline" class="tree"></div>
        </section>
        <section class="outline-section" data-sidebar-panel="jats">
          <h2><button type="button" class="sidebar-panel-toggle" aria-expanded="true" data-panel-name="${label("sidebar.jatsInspector")}"><span>${label("sidebar.jatsInspector")}</span><span class="sidebar-panel-chevron" aria-hidden="true">▾</span></button></h2>
          <div id="jats-inspector" class="tree"><div class="empty">${label("sidebar.notJats")}</div></div>
        </section>
        <section class="outline-section" data-sidebar-panel="framework">
          <h2><button type="button" class="sidebar-panel-toggle" aria-expanded="true" data-panel-name="${label("sidebar.validationFramework")}"><span>${label("sidebar.validationFramework")}</span><span class="sidebar-panel-chevron" aria-hidden="true">▾</span></button></h2>
          <div id="framework-stages" class="tree"><div class="empty">${label("sidebar.noFramework")}</div></div>
        </section>
      </aside>
      <div id="sidebar-resizer" class="sidebar-resizer" title="${label("layout.resizeSidebar")}">
        <button id="sidebar-toggle" type="button" aria-label="${label("layout.toggleSidebar")}">‹</button>
      </div>
      <section class="editor-column">
        <div id="tabs" class="tabs"></div>
        <div id="editor-surface" class="editor-surface">
          <div id="editor" class="editor"></div>
          <section id="split-pane" class="split-pane" hidden>
            <header><strong id="split-title"></strong><button id="split-close" type="button" aria-label="${label("split.close")}">×</button></header>
            <div id="split-editor" class="split-editor"></div>
          </section>
        </div>
        <div id="author-view" class="author-view" hidden>
          <div class="author-toolbar">
            <strong>${label("author.title")}</strong>
            <button id="author-preview-button" type="button">${label("author.scieloPreview")}</button>
            <button id="author-structured-button" type="button">${label("author.structuredEditing")}</button>
            <select id="author-preview-language" aria-label="${label("author.previewLanguage")}" hidden></select>
            <span id="author-engine">${label("author.description")}</span>
          </div>
          <div id="author-document" class="author-document" aria-live="polite"></div>
          <iframe id="author-preview" class="author-preview" title="${label("author.previewTitle")}" sandbox="" referrerpolicy="no-referrer" hidden></iframe>
        </div>
      </section>
    </main>
    <div id="bottom-resizer" class="bottom-resizer" title="${label("layout.resizeBottom")}"></div>
    <section class="bottom-panel">
      <div class="panel-tabs">
        <button class="active" data-panel="problems">${label("panel.problems")} <span id="problem-count">0</span></button>
        <button data-panel="output">${label("panel.output")}</button>
        <button data-panel="xpath">XPath</button>
        <button data-panel="xquery">XQuery</button>
        <button data-panel="grid">${label("panel.grid")}</button>
        <span id="status" class="status">${label("status.ready")}</span>
      </div>
      <div id="problems" class="panel-content active problems" data-panel-content="problems" aria-live="polite"></div>
      <div id="output-panel" class="panel-content" data-panel-content="output"><div class="empty">${label("output.none")}</div></div>
      <div id="xpath-panel" class="panel-content xpath-panel" data-panel-content="xpath">
        <div class="xpath-controls">
          <input id="xpath-expression" type="text" value="//*" aria-label="${label("xpath.expression")}" spellcheck="false" />
          <button id="xpath-run" type="button">${label("common.run")}</button>
        </div>
        <div class="xpath-body">
          <label class="xpath-namespaces">${label("xpath.namespaces")} <span>${label("xpath.namespaceHint")}</span>
            <textarea id="xpath-namespaces" spellcheck="false" placeholder="j=http://jats.nlm.nih.gov"></textarea>
          </label>
          <div id="xpath-results" class="xpath-results" aria-live="polite"><div class="empty">${label("xpath.initial")}</div></div>
        </div>
      </div>
      <div id="xquery-panel" class="panel-content xquery-panel" data-panel-content="xquery">
        <div class="xquery-controls">
          <textarea id="xquery-expression" spellcheck="false" aria-label="${label("xquery.expression")}">for $title in //article-title return $title</textarea>
          <button id="xquery-run" type="button">${label("common.run")}</button>
        </div>
        <div id="xquery-results" class="xquery-results" aria-live="polite"><div class="empty">${label("xquery.initial")}</div></div>
      </div>
      <div id="grid-panel" class="panel-content grid-panel" data-panel-content="grid">
        <div class="grid-controls">
          <input id="grid-row-element" type="text" aria-label="${label("grid.repeatedElement")}" placeholder="${label("grid.placeholder")}" spellcheck="false" />
          <button id="grid-run" type="button">${label("grid.build")}</button>
          <span id="grid-summary" class="muted">${label("grid.hint")}</span>
        </div>
        <div id="grid-results" class="grid-results" aria-live="polite"><div class="empty">${label("grid.initial")}</div></div>
      </div>
    </section>
  </div>
  <div id="tab-context-menu" class="tab-context-menu" hidden>
    <button id="detach-tab" type="button">${label("document.detach")}</button>
    <button id="return-tab" type="button" hidden>${label("document.returnToMain")}</button>
    <button id="close-all-tabs" type="button">${label("document.closeAll")}</button>
  </div>
  <dialog id="unsaved-dialog" class="unsaved-dialog">
    <form method="dialog">
      <h2>${label("document.saveTitle")}</h2>
      <p id="unsaved-message"></p>
      <div class="unsaved-actions">
        <button value="cancel">${label("common.cancel")}</button>
        <button value="discard">${label("document.discard")}</button>
        <button value="save" class="primary">${label("common.save")}</button>
      </div>
    </form>
  </dialog>
  <dialog id="application-close-dialog" class="unsaved-dialog">
    <form method="dialog">
      <h2>${label("application.closeTitle")}</h2>
      <p id="application-close-message"></p>
      <div class="unsaved-actions">
        <button value="cancel">${label("common.cancel")}</button>
        <button value="discard">${label("application.discardAndClose")}</button>
        <button value="save" class="primary">${label("application.saveAndClose")}</button>
      </div>
    </form>
  </dialog>
  <dialog id="diff-dialog" class="diff-dialog" aria-labelledby="diff-title">
    <div class="diff-window">
      <header class="diff-header">
        <strong id="diff-title">${label("diff.title")}</strong>
        <span id="diff-summary" class="muted" role="status"></span>
        <label><input id="diff-ignore-whitespace" type="checkbox" /> ${label("diff.ignoreWhitespace")}</label>
        <button id="diff-use-right" type="button">${label("diff.useRight")}</button>
        <button id="diff-close" type="button">${label("diff.close")}</button>
      </header>
      <div id="diff-hunks" class="diff-hunks"></div>
      <div class="diff-panes">
        <section aria-labelledby="diff-left-title">
          <header class="diff-pane-header"><h2 id="diff-left-title"></h2>
            <button id="diff-save-left" type="button" aria-label="${label("diff.saveLeft")}">${label("menu.save")}</button>
          </header>
          <div id="diff-left" class="diff-code"></div>
        </section>
        <section aria-labelledby="diff-right-title">
          <header class="diff-pane-header"><h2 id="diff-right-title"></h2>
            <button id="diff-save-right" type="button" aria-label="${label("diff.saveRight")}">${label("menu.save")}</button>
          </header>
          <div id="diff-right" class="diff-code"></div>
        </section>
      </div>
    </div>
  </dialog>
`);


const editorHost = requiredElement<HTMLDivElement>("#editor");
const editorSurface = requiredElement<HTMLDivElement>("#editor-surface");
const tabsHost = requiredElement<HTMLDivElement>("#tabs");
const shellHost = requiredElement<HTMLDivElement>(".shell");
const sidebarResizer = requiredElement<HTMLDivElement>("#sidebar-resizer");
const sidebarToggle = requiredElement<HTMLButtonElement>("#sidebar-toggle");
const bottomResizer = requiredElement<HTMLDivElement>("#bottom-resizer");
const splitPane = requiredElement<HTMLElement>("#split-pane");
const splitEditorHost = requiredElement<HTMLDivElement>("#split-editor");
const splitTitle = requiredElement<HTMLElement>("#split-title");
const splitClose = requiredElement<HTMLButtonElement>("#split-close");
const tabContextMenu = requiredElement<HTMLDivElement>("#tab-context-menu");
const detachTabButton = requiredElement<HTMLButtonElement>("#detach-tab");
const returnTabButton = requiredElement<HTMLButtonElement>("#return-tab");
const closeAllTabsButton = requiredElement<HTMLButtonElement>("#close-all-tabs");
const unsavedDialog = requiredElement<HTMLDialogElement>("#unsaved-dialog");
const unsavedMessage = requiredElement<HTMLParagraphElement>("#unsaved-message");
const applicationCloseDialog = requiredElement<HTMLDialogElement>("#application-close-dialog");
const applicationCloseMessage = requiredElement<HTMLParagraphElement>("#application-close-message");
const outlineHost = requiredElement<HTMLDivElement>("#outline");
const jatsInspectorHost = requiredElement<HTMLDivElement>("#jats-inspector");
const frameworkStagesHost = requiredElement<HTMLDivElement>("#framework-stages");
const problemsHost = requiredElement<HTMLDivElement>("#problems");
const statusHost = requiredElement<HTMLSpanElement>("#status");
const problemCount = requiredElement<HTMLSpanElement>("#problem-count");
const projectFiles = requiredElement<HTMLDivElement>("#project-files");
const projectTitle = requiredElement<HTMLDivElement>("#project-title");
const xpathExpression = requiredElement<HTMLInputElement>("#xpath-expression");
const xpathNamespaces = requiredElement<HTMLTextAreaElement>("#xpath-namespaces");
const xpathResults = requiredElement<HTMLDivElement>("#xpath-results");
const xpathRun = requiredElement<HTMLButtonElement>("#xpath-run");
const xqueryExpression = requiredElement<HTMLTextAreaElement>("#xquery-expression");
const xqueryResults = requiredElement<HTMLDivElement>("#xquery-results");
const xqueryRun = requiredElement<HTMLButtonElement>("#xquery-run");
const gridRowElement = requiredElement<HTMLInputElement>("#grid-row-element");
const gridResults = requiredElement<HTMLDivElement>("#grid-results");
const gridRun = requiredElement<HTMLButtonElement>("#grid-run");
const gridSummary = requiredElement<HTMLSpanElement>("#grid-summary");
const authorView = requiredElement<HTMLDivElement>("#author-view");
const authorDocumentHost = requiredElement<HTMLDivElement>("#author-document");
const authorPreviewFrame = requiredElement<HTMLIFrameElement>("#author-preview");
const authorPreviewButton = requiredElement<HTMLButtonElement>("#author-preview-button");
const authorStructuredButton = requiredElement<HTMLButtonElement>("#author-structured-button");
const authorPreviewLanguage = requiredElement<HTMLSelectElement>("#author-preview-language");
const authorEngine = requiredElement<HTMLSpanElement>("#author-engine");
const authorButton = requiredElement<HTMLButtonElement>("[data-action='author']");
const transformScenario = requiredElement<HTMLSelectElement>("#transform-scenario");
const transformButton = requiredElement<HTMLButtonElement>("[data-action='transform']");
const outputPanel = requiredElement<HTMLDivElement>("#output-panel");
const diffDialog = requiredElement<HTMLDialogElement>("#diff-dialog");
const diffSummary = requiredElement<HTMLSpanElement>("#diff-summary");
const diffHunks = requiredElement<HTMLDivElement>("#diff-hunks");
const diffLeft = requiredElement<HTMLDivElement>("#diff-left");
const diffRight = requiredElement<HTMLDivElement>("#diff-right");
const diffLeftTitle = requiredElement<HTMLHeadingElement>("#diff-left-title");
const diffRightTitle = requiredElement<HTMLHeadingElement>("#diff-right-title");
const diffIgnoreWhitespace = requiredElement<HTMLInputElement>("#diff-ignore-whitespace");
const diffUseRight = requiredElement<HTMLButtonElement>("#diff-use-right");
const diffSaveLeft = requiredElement<HTMLButtonElement>("#diff-save-left");
const diffSaveRight = requiredElement<HTMLButtonElement>("#diff-save-right");
const languageSelect = requiredElement<HTMLSelectElement>("#language");
languageSelect.value = getLocale();

const theme = new Compartment();
const syntaxTheme = new Compartment();
const editorZoom = new Compartment();
const editorLanguage = new Compartment();
let dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
let editorFontSize = 14;
let documents: OpenDocument[] = [];
let activeId: number | null = null;
let splitDocumentId: number | null = null;
let analysisTimer: number | undefined;
let analysisRequest = 0;
let suppressChanges = false;
let comparison: Comparison | null = null;
let openingComparison = false;
let authorActive = false;
let activeAuthor: AuthorPayload | null = null;
let activeAuthorPreview: AuthorPreviewPayload | null = null;
let externalCheckInProgress = false;
let linkedTagDispatch = false;
let tabContextDocumentId: number | null = null;
let movingDocument = false;
let openingDocuments = false;
const pendingDocumentPaths = new Set<string>();

const workspaceWindow = getCurrentWebviewWindow();
const isMainWindow = workspaceWindow.label === MAIN_WINDOW_LABEL;

const storedFontSize = Number(
  window.localStorage.getItem("scixml.editorFontSize") ?? window.localStorage.getItem("o2xml.editorFontSize"),
);
if (Number.isFinite(storedFontSize)) editorFontSize = Math.min(28, Math.max(10, storedFontSize));

const editor = new EditorView({
  parent: editorHost,
  state: createEditorState(""),
});

const splitEditor = new EditorView({
  parent: splitEditorHost,
  state: createReadOnlyEditorState(""),
});

installEditorZoom(editor);
installEditorZoom(splitEditor);

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`required element not found: ${selector}`);
  return element;
}

function baseExtensions(): Extension[] {
  return [
    editorLanguage.of(EditorState.phrases.of(editorPhrases[getLocale()])),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    foldGutter(),
    indentOnInput(),
    closeBrackets(),
    autocompletion({ override: [schemaCompletionSource] }),
    xml(),
    selectXmlElementOnDoubleClick,
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    syntaxTheme.of(syntaxHighlighting(xmlHighlightStyle(dark))),
    keymap.of([
      {
        key: "Mod-Shift-f",
        run: () => {
          if (!comparison) void formatActive();
          return true;
        },
      },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    EditorView.lineWrapping,
    editorZoom.of(editorFontSizeExtension()),
    comparisonHighlights,
    EditorView.updateListener.of((update) => {
      const session = comparison;
      const isRight = session && update.view === session.rightView;
      if (session && update.focusChanged && update.view.hasFocus) {
        session.focusedSide = isRight ? "right" : "left";
      }
      if (!update.docChanged || suppressChanges) return;
      if (synchronizeClosingTag(update)) return;
      const document = isRight ? session.right : activeDocument();
      if (!document) return;
      document.viewState = update.state;
      document.dirty = true;
      renderTabs();
      if (session) {
        renderComparisonDocuments(session);
        scheduleComparison(session);
        return;
      }
      const cursor = update.state.selection.main.head;
      if (isAttributeCompletionPosition(update.state.doc.toString(), cursor)) {
        window.queueMicrotask(() => startCompletion(update.view));
      }
      scheduleAnalysis(document);
    }),
    theme.of(dark ? oneDarkTheme : []),
  ];
}

function readOnlyExtensions(): Extension[] {
  return [
    editorLanguage.of(EditorState.phrases.of(editorPhrases[getLocale()])),
    lineNumbers(),
    foldGutter(),
    xml(),
    selectXmlElementOnDoubleClick,
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    syntaxTheme.of(syntaxHighlighting(xmlHighlightStyle(dark))),
    EditorView.lineWrapping,
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    editorZoom.of(editorFontSizeExtension()),
    theme.of(dark ? oneDarkTheme : []),
  ];
}

function xmlHighlightStyle(darkMode: boolean): HighlightStyle {
  return HighlightStyle.define([
    { tag: [tags.tagName, tags.angleBracket], color: darkMode ? "#61d095" : "#087f4f" },
    { tag: tags.attributeName, color: darkMode ? "#ff9f43" : "#c45100" },
    { tag: tags.attributeValue, color: darkMode ? "#ffd166" : "#8a4b00" },
    { tag: tags.comment, color: darkMode ? "#8fa2b8" : "#66717f", fontStyle: "italic" },
    { tag: [tags.processingInstruction, tags.meta], color: darkMode ? "#7dcfff" : "#1769aa" },
  ]);
}

function editorFontSizeExtension(): Extension {
  return EditorView.theme({ "&": { fontSize: `${editorFontSize}px` } });
}

function handleEditorZoom(event: WheelEvent): boolean {
  if (!event.ctrlKey && !event.metaKey) return false;
  event.preventDefault();
  setEditorFontSize(editorFontSize + (event.deltaY < 0 ? 1 : -1));
  return true;
}

function installEditorZoom(view: EditorView): void {
  view.dom.addEventListener(
    "wheel",
    (event) => {
      handleEditorZoom(event);
    },
    { capture: true, passive: false },
  );
}

function setEditorFontSize(value: number): void {
  const next = Math.min(28, Math.max(10, value));
  if (next === editorFontSize) return;
  editorFontSize = next;
  window.localStorage.setItem("scixml.editorFontSize", String(next));
  const effect = editorZoom.reconfigure(editorFontSizeExtension());
  editor.dispatch({ effects: effect });
  splitEditor.dispatch({ effects: effect });
  comparison?.rightView.dispatch({ effects: effect });
  setStatus(t("status.zoom", { percent: Math.round((next / 14) * 100) }));
}

type XmlSyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

function tagName(node: XmlSyntaxNode, state: EditorState): string {
  const tag = node.name === "Element" ? node.firstChild : node;
  const name = tag?.getChild("TagName");
  return name ? state.doc.sliceString(name.from, name.to) : "";
}

function nearestNode(node: XmlSyntaxNode, names: ReadonlySet<string>): XmlSyntaxNode | null {
  for (let current: XmlSyntaxNode | null = node; current; current = current.parent) {
    if (names.has(current.name)) return current;
  }
  return null;
}

function parentElement(node: XmlSyntaxNode | null): XmlSyntaxNode | null {
  for (let current = node?.parent ?? null; current; current = current.parent) {
    if (current.name === "Element") return current;
  }
  return null;
}

function directChildNames(element: XmlSyntaxNode, before: number, state: EditorState): string[] {
  const names: string[] = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.from >= before) break;
    if (child.name === "Element" || child.name === "SelfClosingTag") {
      const name = tagName(child, state);
      if (name) names.push(name);
    }
  }
  return names;
}

function attributeNames(
  tag: XmlSyntaxNode,
  state: EditorState,
  editing: XmlSyntaxNode | null = null,
): string[] {
  const attributes = tag.getChildren("Attribute").flatMap((attribute) => {
    const name = attribute.getChild("AttributeName");
    return name
      ? [{ name: state.doc.sliceString(name.from, name.to), from: attribute.from, to: attribute.to }]
      : [];
  });
  return otherAttributeNames(
    attributes,
    editing ? { from: editing.from, to: editing.to } : null,
  );
}

function namespaceBindings(scope: XmlSyntaxNode, state: EditorState): Map<string, string> {
  const bindings = new Map<string, string>();
  const visited = new Set<number>();
  for (let current: XmlSyntaxNode | null = scope; current; current = current.parent) {
    const tag = current.name === "OpenTag" || current.name === "SelfClosingTag"
      ? current
      : current.name === "Element"
        ? current.firstChild
        : null;
    if (!tag || visited.has(tag.from)) continue;
    visited.add(tag.from);
    for (const attribute of tag.getChildren("Attribute")) {
      const nameNode = attribute.getChild("AttributeName");
      const valueNode = attribute.getChild("AttributeValue");
      if (!nameNode || !valueNode) continue;
      const name = state.doc.sliceString(nameNode.from, nameNode.to);
      const prefix = name === "xmlns" ? "" : name.startsWith("xmlns:") ? name.slice(6) : null;
      if (prefix === null || bindings.has(prefix)) continue;
      const quoted = state.doc.sliceString(valueNode.from, valueNode.to);
      bindings.set(prefix, quoted.replace(/^['"]|['"]$/g, ""));
    }
  }
  return bindings;
}

function expandedName(
  lexical: string,
  bindings: Map<string, string>,
  attribute: boolean,
): ExpandedNamePayload {
  const separator = lexical.indexOf(":");
  if (separator >= 0) {
    const prefix = lexical.slice(0, separator);
    return {
      namespaceUri: bindings.get(prefix) ?? null,
      localName: lexical.slice(separator + 1),
    };
  }
  return {
    namespaceUri: attribute ? null : bindings.get("") ?? null,
    localName: lexical,
  };
}

function lexicalName(
  name: ExpandedNamePayload,
  bindings: Map<string, string>,
  attribute: boolean,
): string {
  if (!name.namespaceUri) return name.localName;
  for (const [prefix, namespace] of bindings) {
    if (namespace === name.namespaceUri && (!attribute || prefix !== "")) {
      return prefix ? `${prefix}:${name.localName}` : name.localName;
    }
  }
  return name.localName;
}

async function requestSchemaCompletion(
  document: OpenDocument,
  parent: string,
  precedingChildren: string[],
  presentAttributes: string[],
  state: EditorState,
  scope: XmlSyntaxNode | null,
  reportErrors = false,
): Promise<DtdCompletionPayload | null> {
  if (!(await synchronize(document))) return null;
  try {
    const source = state.doc.toString();
    const hasXsdAssociation = source.includes("http://www.w3.org/2001/XMLSchema-instance")
      && /(?:schemaLocation|noNamespaceSchemaLocation)\s*=/.test(source);
    if (hasXsdAssociation) {
      const bindings = scope ? namespaceBindings(scope, state) : new Map<string, string>();
      const result = await invoke<XsdCompletionPayload>("complete_xsd", {
        id: document.id,
        context: {
          parent: expandedName(parent, bindings, false),
          precedingChildren: precedingChildren.map((name) => expandedName(name, bindings, false)),
          presentAttributes: presentAttributes.map((name) => expandedName(name, bindings, true)),
        },
      });
      if (document.id !== activeId && document !== comparison?.right) return null;
      if (result.revision !== document.revision) return null;
      return {
        revision: result.revision,
        children: result.children.map((name) => lexicalName(name, bindings, false)),
        attributes: result.attributes.map((attribute) => ({
          ...attribute,
          name: lexicalName(attribute.name, bindings, true),
        })),
        canClose: result.canClose,
        acceptsAny: result.acceptsAny,
      };
    }
    const result = await invoke<DtdCompletionPayload>("complete_dtd", {
      id: document.id,
      parent,
      precedingChildren,
      presentAttributes,
    });
    return (document.id === activeId || document === comparison?.right)
      && result.revision === document.revision ? result : null;
  } catch (error) {
    if (reportErrors) setStatus(String(error), true);
    return null;
  }
}

async function schemaCompletionSource(
  context: CompletionContext,
): Promise<CompletionResult | null> {
  const session = comparison;
  const document = session && context.view === session.rightView ? session.right : activeDocument();
  if (!document) return null;
  const tree = syntaxTree(context.state);
  const resolved = tree.resolveInner(Math.max(0, context.pos - 1), 1);
  const tag = nearestNode(resolved, new Set(["OpenTag", "SelfClosingTag"]));
  const word = context.matchBefore(/[:\-.\w\u00b7-\uffff]*/u);
  const source = context.state.doc.toString();
  const textualAttribute = attributeTextContext(source, context.pos);

  if (textualAttribute && source.includes("<!DOCTYPE")) {
    const result = await requestSchemaCompletion(
      document,
      textualAttribute.elementName,
      [],
      textualAttribute.presentAttributes,
      context.state,
      tag,
      context.explicit,
    );
    if (!result) return null;
    if (textualAttribute.value) {
      const specification = result.attributes.find(
        (attribute) => attribute.name === textualAttribute.value?.attributeName,
      );
      if (!specification || specification.values.length === 0) return null;
      return {
        from: textualAttribute.value.from,
        to: textualAttribute.value.to,
        options: specification.values.map((value) => ({ label: value, type: "constant" })),
      };
    }
    if (textualAttribute.editingName) {
      return {
        from: textualAttribute.editingName.from,
        to: textualAttribute.editingName.to,
        validFor: /^[:\-.\w\u00b7-\uffff]*$/u,
        options: result.attributes.map((attribute) => ({
          label: attribute.name,
          type: "property",
          detail: attribute.required ? t("completion.required") : attribute.fixed ? t("completion.fixed") : undefined,
          apply: (view, _completion, from, to) => {
            const application = attributeApplication(attribute.name, attribute.defaultValue);
            const selectionFrom = from + application.valueFromOffset;
            const selectionTo = from + application.valueToOffset;
            view.dispatch({
              changes: { from, to, insert: application.insert },
              selection: { anchor: selectionFrom, head: selectionTo },
            });
            if (attribute.values.length > 0) startCompletion(view);
          },
        })),
      };
    }
  }

  if (tag) {
    const name = tagName(tag, context.state);
    const nameNode = tag.getChild("TagName");
    const attribute = nearestNode(resolved, new Set(["Attribute"]));
    const valueNode = attribute?.getChild("AttributeValue") ?? null;
    if (name && attribute && valueNode && context.pos >= valueNode.from && context.pos <= valueNode.to) {
      const attributeNameNode = attribute?.getChild("AttributeName");
      const attributeName = attributeNameNode
        ? context.state.doc.sliceString(attributeNameNode.from, attributeNameNode.to)
        : "";
      const present = attributeNames(tag, context.state).filter((item) => item !== attributeName);
      const result = await requestSchemaCompletion(
        document, name, [], present, context.state, tag, context.explicit,
      );
      const specification = result?.attributes.find((item) => item.name === attributeName);
      if (!specification || specification.values.length === 0) return null;
      const rawValue = context.state.doc.sliceString(valueNode.from, valueNode.to);
      const quoted = rawValue.startsWith('"') || rawValue.startsWith("'");
      return {
        from: valueNode.from + (quoted ? 1 : 0),
        to: valueNode.to - (quoted && rawValue.length > 1 ? 1 : 0),
        options: specification.values.map((value) => ({
          label: value,
          type: "constant",
        })),
      };
    }
    if (name && nameNode && nameNode.to < context.pos && word) {
      const editingName = attribute?.getChild("AttributeName") ?? null;
      const editingAttribute = editingName
        && context.pos >= editingName.from
        && context.pos <= editingName.to
        ? attribute
        : null;
      const result = await requestSchemaCompletion(
        document,
        name,
        [],
        attributeNames(tag, context.state, editingAttribute),
        context.state,
        tag,
        context.explicit,
      );
      if (!result) return null;
      return {
        from: editingName && editingAttribute ? editingName.from : word.from,
        to: editingName && editingAttribute ? editingName.to : context.pos,
        validFor: /^[:\-.\w\u00b7-\uffff]*$/u,
        options: result.attributes.map((attribute) => ({
          label: attribute.name,
          type: "property",
          detail: attribute.required ? t("completion.required") : attribute.fixed ? t("completion.fixed") : undefined,
          apply: (view, _completion, from, to) => {
            const application = attributeApplication(attribute.name, attribute.defaultValue);
            const selectionFrom = from + application.valueFromOffset;
            const selectionTo = from + application.valueToOffset;
            view.dispatch({
              changes: { from, to, insert: application.insert },
              selection: { anchor: selectionFrom, head: selectionTo },
            });
            if (attribute.values.length > 0) startCompletion(view);
          },
        })),
      };
    }
  }

  const closing = context.matchBefore(/<\/[:\-.\w\u00b7-\uffff]*/u);
  if (closing) {
    const element = nearestNode(resolved, new Set(["Element"]));
    const name = element ? tagName(element, context.state) : "";
    return name
      ? {
          from: closing.from + 2,
          options: [{ label: `${name}>`, type: "type", boost: 2 }],
        }
      : null;
  }

  const opening = context.matchBefore(/<[:\-.\w\u00b7-\uffff]*/u);
  if (!opening || (!context.explicit && opening.from === opening.to)) return null;
  let element = nearestNode(resolved, new Set(["Element"]));
  if (element) {
    const openTag = element.firstChild;
    if (openTag && openTag.from <= context.pos && openTag.to >= context.pos) {
      element = parentElement(element);
    }
  }
  if (!element) return null;
  const name = tagName(element, context.state);
  if (!name) return null;
  const result = await requestSchemaCompletion(
    document,
    name,
    directChildNames(element, context.pos, context.state),
    [],
    context.state,
    element,
    context.explicit,
  );
  if (!result) return null;
  return {
    from: opening.from + 1,
    options: result.children.map((child) => ({ label: child, type: "type" })),
  };
}

function createEditorState(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: baseExtensions() });
}

function createReadOnlyEditorState(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: readOnlyExtensions() });
}

function synchronizeClosingTag(update: ViewUpdate): boolean {
  if (linkedTagDispatch) return false;
  const linkedChange = linkedClosingTagChange(update.startState, update.state, update.changes);
  if (!linkedChange) return false;
  linkedTagDispatch = true;
  try {
    update.view.dispatch({ changes: linkedChange });
  } finally {
    linkedTagDispatch = false;
  }
  return true;
}

function activeDocument(): OpenDocument | undefined {
  return documents.find((document) => document.id === activeId);
}

function activateDocument(id: number): void {
  const current = activeDocument();
  if (current) current.viewState = editor.state;
  const next = documents.find((document) => document.id === id);
  if (!next) return;
  if (splitDocumentId === id) closeSplitPane();
  showSourceMode();
  activeId = id;
  suppressChanges = true;
  editor.setState(next.viewState);
  suppressChanges = false;
  renderTabs();
  void analyze(next);
}

function registerDocument(payload: DocumentPayload): OpenDocument {
  const existing = documents.find((document) => document.id === payload.id);
  if (existing) return existing;
  const document: OpenDocument = {
    ...payload,
    viewState: createEditorState(payload.text),
  };
  documents.push(document);
  return document;
}

function addDocument(payload: DocumentPayload): void {
  activateDocument(registerDocument(payload).id);
}

async function loadOpenDocument(path: string): Promise<OpenDocument> {
  const existing = documents.find((document) => document.path === path);
  if (existing) return existing;
  const payload = await invoke<DocumentPayload>("open_document", {
    path,
    knownIds: documents.map((document) => document.id),
  });
  return registerDocument(payload);
}

function renderTabs(): void {
  const nodes = documents.map((item) => {
    const tab = window.document.createElement("div");
    tab.className = item.id === activeId ? "tab active" : "tab";
    tab.dataset.documentId = String(item.id);
    tab.title = item.path ?? t("document.unsaved");
    const activate = window.document.createElement("button");
    activate.className = "tab-label";
    activate.textContent = `${item.name}${item.dirty ? " •" : ""}`;
    activate.addEventListener("click", () => activateDocument(item.id));
    tab.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      showTabContextMenu(event.clientX, event.clientY, item.id);
    });
    const close = window.document.createElement("button");
    close.className = "tab-close";
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", t("document.close", { name: item.name }));
    close.title = t("document.close", { name: item.name });
    close.addEventListener("click", () => void closeDocument(item.id));
    tab.append(activate, close);
    return tab;
  });
  tabsHost.replaceChildren(...nodes);
}

function reorderDocument(sourceId: number, targetId: number): void {
  if (!Number.isSafeInteger(sourceId) || sourceId === targetId) return;
  const sourceIndex = documents.findIndex((document) => document.id === sourceId);
  const targetIndex = documents.findIndex((document) => document.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return;
  const [moved] = documents.splice(sourceIndex, 1);
  if (!moved) return;
  documents.splice(targetIndex, 0, moved);
  renderTabs();
}

function showSplitDocument(id: number): void {
  if (id === activeId) {
    const base = documents.find((candidate) => candidate.id !== id);
    if (!base) return;
    activateDocument(base.id);
  }
  const document = documents.find((candidate) => candidate.id === id);
  if (!document) return;
  splitDocumentId = id;
  splitTitle.textContent = document.name;
  splitTitle.title = document.path ?? document.name;
  splitEditor.setState(createReadOnlyEditorState(document.viewState.doc.toString()));
  splitPane.hidden = false;
  editorSurface.classList.remove("tab-drop-target");
  setStatus(t("split.ready", { name: document.name }));
}

function closeSplitPane(): void {
  splitDocumentId = null;
  splitPane.hidden = true;
  splitTitle.textContent = "";
}

function showTabContextMenu(x: number, y: number, documentId: number): void {
  tabContextDocumentId = documentId;
  returnTabButton.hidden = isMainWindow;
  tabContextMenu.hidden = false;
  tabContextMenu.style.left = `${Math.min(x, window.innerWidth - 180)}px`;
  tabContextMenu.style.top = `${Math.min(y, window.innerHeight - 90)}px`;
}

function removeLocalDocument(id: number): void {
  const index = documents.findIndex((document) => document.id === id);
  if (index < 0) return;
  if (activeId === id) documents[index]!.viewState = editor.state;
  documents.splice(index, 1);
  if (splitDocumentId === id) closeSplitPane();
  if (activeId === id) {
    activeId = null;
    const next = documents[Math.min(index, documents.length - 1)];
    if (next) activateDocument(next.id);
    else showEmptyWorkspace();
  } else {
    renderTabs();
  }
}

interface TabMoveResponse {
  documentId: number;
  result?: ReturnDocumentResult;
}

async function awaitTabMove(
  documentId: number,
  readyEvent: string,
  start: () => Promise<void>,
): Promise<TabMoveResponse> {
  let timeout: number | undefined;
  let stopListening: (() => void) | undefined;
  let resolveResponse: (reply: TabMoveResponse) => void = () => {};
  let rejectResponse: (error: Error) => void = () => {};
  const response = new Promise<TabMoveResponse>((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  try {
    stopListening = await workspaceWindow.listen<TabMoveResponse>(readyEvent, ({ payload }) => {
      if (payload?.documentId === documentId) resolveResponse(payload);
    });
    timeout = window.setTimeout(() => {
      rejectResponse(new Error(t("document.moveTimeout")));
    }, WINDOW_TRANSFER_TIMEOUT_MS);
    const [, reply] = await Promise.all([start(), response]);
    return reply;
  } finally {
    window.clearTimeout(timeout);
    stopListening?.();
  }
}

async function moveDocument(
  id: number,
  action: (document: OpenDocument) => Promise<void>,
  failureStatus: "status.detachFailed" | "status.returnFailed",
): Promise<void> {
  tabContextMenu.hidden = true;
  tabContextDocumentId = null;
  if (movingDocument || applicationCloseInProgress || comparison || openingComparison) return;
  const document = documents.find((candidate) => candidate.id === id);
  if (!document) return;

  movingDocument = true;
  shellHost.inert = true;
  try {
    if (document.savePromise) await document.savePromise;
    if (document.dirty && !(await synchronize(document))) return;
    await action(document);
    removeLocalDocument(id);
    setStatus(t(failureStatus === "status.returnFailed" ? "status.returnedToMain" : "status.detached", {
      name: document.name,
    }));
    if (!isMainWindow && documents.length === 0) {
      await workspaceWindow.destroy().catch((error: unknown) => {
        setStatus(t("status.closeFailed", { reason: String(error) }), true);
      });
    }
  } catch (error) {
    setStatus(t(failureStatus, { reason: error instanceof Error ? error.message : String(error) }), true);
  } finally {
    movingDocument = false;
    shellHost.inert = false;
  }
}

async function detachDocument(id: number): Promise<void> {
  await moveDocument(id, async (document) => {
    const label = `document-${id}-${crypto.randomUUID()}`;
    const readyEvent = `scixml-${label}-ready`;
    const parameters = new URLSearchParams({
      detachedDocument: String(id),
      sourceWindow: workspaceWindow.label,
      readyEvent,
    });
    let detached: WebviewWindow | undefined;
    try {
      await awaitTabMove(id, readyEvent, () => new Promise<void>((resolve, reject) => {
        detached = new WebviewWindow(label, {
          url: `/?${parameters.toString()}`,
          title: `${document.name} — SciXML`,
          width: Math.max(900, Math.round(window.outerWidth * 0.8)),
          height: Math.max(600, Math.round(window.outerHeight * 0.8)),
          minWidth: 420,
          minHeight: 600,
          center: true,
          focus: true,
        });
        void detached.once("tauri://created", () => resolve()).catch(reject);
        void detached.once("tauri://error", ({ payload }) => reject(new Error(String(payload)))).catch(reject);
      }));
    } catch (error) {
      if (detached && await WebviewWindow.getByLabel(label)) {
        await detached.destroy().catch(() => {});
      }
      throw error;
    }
  }, "status.detachFailed");
}

async function returnDocument(id: number): Promise<void> {
  if (isMainWindow) return;
  await moveDocument(id, async (document) => {
    const main = await WebviewWindow.getByLabel(MAIN_WINDOW_LABEL);
    if (!main) throw new Error(t("document.mainWindowUnavailable"));
    const state = activeId === id ? editor.state : document.viewState;
    const { anchor, head } = state.selection.main;
    const readyEvent = `scixml-return-${crypto.randomUUID()}-ready`;
    const reply = await awaitTabMove(id, readyEvent, () =>
      workspaceWindow.emitTo(main.label, RETURN_DOCUMENT_EVENT, {
        documentId: id,
        sourceLabel: workspaceWindow.label,
        readyEvent,
        expiresAt: Date.now() + WINDOW_TRANSFER_TIMEOUT_MS,
        selection: { anchor, head },
      }));
    if (reply.result === "busy") throw new Error(t("document.mainWindowBusy"));
    if (reply.result === "already-open") throw new Error(t("document.alreadyOpenInMain"));
    if (reply.result !== "accepted") throw new Error(t("document.mainWindowUnavailable"));
  }, "status.returnFailed");
}

function workspaceBusyForTransfer(): boolean {
  return movingDocument || applicationCloseInProgress || unsavedDialog.open || comparison !== null || openingComparison;
}

async function acceptReturnedDocument(value: unknown): Promise<void> {
  const request = returnDocumentRequest(value);
  if (!request) return;
  const sendResult = (result: ReturnDocumentResult): Promise<void> =>
    workspaceWindow.emitTo(request.sourceLabel, request.readyEvent, { documentId: request.documentId, result });
  let inserted = false;
  try {
    if (workspaceBusyForTransfer()) {
      await sendResult("busy");
      return;
    }
    const payload = await invoke<DocumentPayload>("get_document", { id: request.documentId });
    const source = await WebviewWindow.getByLabel(request.sourceLabel);
    if (!source || Date.now() > request.expiresAt) return;
    if (workspaceBusyForTransfer()) {
      await sendResult("busy");
      return;
    }
    if (payload.path && documents.some((item) => item.path === payload.path && item.id !== payload.id)) {
      await sendResult("already-open");
      return;
    }
    inserted = !documents.some((item) => item.id === payload.id);
    const opened = registerDocument(payload);
    if (inserted) {
      const clamp = (position: number): number => Math.min(position, opened.viewState.doc.length);
      opened.viewState = opened.viewState.update({
        selection: { anchor: clamp(request.selection.anchor), head: clamp(request.selection.head) },
      }).state;
    }
    activateDocument(opened.id);
    if (inserted) editor.dispatch({ scrollIntoView: true });
    await sendResult("accepted");
    setStatus(t("status.returnReceived", { name: opened.name }));
  } catch {
    if (inserted) removeLocalDocument(request.documentId);
    await sendResult("failed").catch(() => {});
  }
}

function setStatus(message: string, error = false): void {
  statusHost.textContent = message;
  statusHost.classList.toggle("error", error);
}

function scheduleAnalysis(document: OpenDocument): void {
  analysisRequest += 1;
  if (analysisTimer !== undefined) window.clearTimeout(analysisTimer);
  analysisTimer = window.setTimeout(() => {
    analysisTimer = undefined;
    void analyze(document);
  }, 300);
}

async function synchronize(document: OpenDocument): Promise<boolean> {
  if (document.syncPromise) {
    if (!(await document.syncPromise)) return false;
    return synchronize(document);
  }
  const text = document.viewState.doc.toString();
  if (text === document.text) return true;

  const operation = (async (): Promise<boolean> => {
    try {
      document.revision = await invoke<number>("update_document", {
        id: document.id,
        baseRevision: document.revision,
        text,
      });
      document.text = text;
      return true;
    } catch (error) {
      setStatus(String(error), true);
      return false;
    }
  })();
  document.syncPromise = operation;

  try {
    if (!(await operation)) return false;
  } finally {
    document.syncPromise = undefined;
  }

  if (document.viewState.doc.toString() !== document.text) return synchronize(document);
  return true;
}

async function analyze(document: OpenDocument): Promise<void> {
  if (activeDocument() !== document) return;
  window.clearTimeout(analysisTimer);
  analysisTimer = undefined;
  const request = ++analysisRequest;
  const locale = getLocale();
  const source = document.viewState.doc;
  const isCurrent = (): boolean =>
    request === analysisRequest && activeDocument() === document && document.viewState.doc === source;
  setStatus(t("validation.validating"));
  try {
    if (!(await synchronize(document)) || !isCurrent()) return;
    const result = await invoke<AnalysisPayload>("analyze_document", { id: document.id, locale });
    if (!isCurrent() || result.revision !== document.revision) return;
    const firstProblemBySource = renderProblems(
      result.diagnostics,
      Boolean(result.jatsInspection),
      result.frameworkStages.length > 0,
    );
    renderOutline(result.outline);
    renderJatsInspection(result.jatsInspection);
    renderFrameworkStages(result.frameworkStages, firstProblemBySource, document);
    setStatus(
      result.diagnostics.length === 0
        ? validationSuccessMessage(result)
        : t("validation.failed"),
      result.diagnostics.length > 0,
    );
  } catch (error) {
    if (isCurrent()) setStatus(String(error), true);
  }
}

function validationSuccessMessage(result: AnalysisPayload): string {
  if (!result.jatsInspection) return t("validation.wellFormed");
  const stages = new Set(result.frameworkStages.map((stage) => stage.id));
  if (stages.has("sps-rules")) return t("validation.jatsSpsValid");
  if (stages.has("jats-grammar")) return t("validation.jatsValidSpsNotValidated");
  return t("validation.jatsNotValidated");
}

function renderProblems(
  diagnostics: Diagnostic[],
  isJats = false,
  frameworkValidated = false,
): Map<string, HTMLButtonElement> {
  const firstProblemBySource = new Map<string, HTMLButtonElement>();
  problemCount.textContent = String(diagnostics.length);
  if (diagnostics.length === 0) {
    const empty = window.document.createElement("div");
    empty.className = "empty";
    empty.textContent = isJats
      ? frameworkValidated
        ? t("validation.noFrameworkProblems")
        : t("validation.noJatsValidation")
      : t("validation.noProblems");
    problemsHost.replaceChildren(empty);
    return firstProblemBySource;
  }
  const groups = groupDiagnostics(diagnostics).map((group) => {
    const section = window.document.createElement("section");
    const heading = window.document.createElement("h3");
    heading.id = `problem-group-${group.severity}`;
    heading.className = "problem-group-heading";
    heading.textContent = t(`validation.group.${group.severity}`, { count: group.diagnostics.length });
    section.setAttribute("aria-labelledby", heading.id);
    const rows = group.diagnostics.map((diagnostic) => {
      const row = window.document.createElement("button");
      row.className = `problem ${diagnostic.severity}`;
      row.textContent = `${translatedSeverity(diagnostic.severity)}  [${translatedDiagnosticSource(diagnostic.source)}] ${diagnostic.message}  (${diagnostic.span.start.line}:${diagnostic.span.start.column})`;
      row.title = t("validation.goToDiagnostic", {
        line: diagnostic.span.start.line,
        column: diagnostic.span.start.column,
      });
      row.addEventListener("click", () => goToDiagnostic(diagnostic));
      if (!firstProblemBySource.has(diagnostic.source)) {
        firstProblemBySource.set(diagnostic.source, row);
      }
      return row;
    });
    section.append(heading, ...rows);
    return section;
  });
  problemsHost.replaceChildren(...groups);
  return firstProblemBySource;
}

function renderOutline(entries: OutlineEntry[]): void {
  const rows = entries.map((entry) => {
    const button = window.document.createElement("button");
    button.className = "tree-row";
    button.style.paddingInlineStart = `${12 + entry.depth * 16}px`;
    button.textContent = entry.name;
    button.addEventListener("click", () => goToByte(entry.span.start.byte));
    return button;
  });
  outlineHost.replaceChildren(...rows);
}

function renderJatsInspection(inspection: JatsInspection | null): void {
  if (!inspection) {
    const empty = window.document.createElement("div");
    empty.className = "empty";
    empty.textContent = t("sidebar.notJats");
    jatsInspectorHost.replaceChildren(empty);
    return;
  }
  const rows = inspection.entries.map((entry) => {
    const button = window.document.createElement("button");
    button.className = "tree-row";
    button.style.paddingInlineStart = `${12 + entry.depth * 16}px`;
    button.textContent = translatedJatsLabel(entry.elementName, entry.label);
    button.title = entry.elementName;
    button.addEventListener("click", () => goToByte(entry.span.start.byte));
    return button;
  });
  jatsInspectorHost.replaceChildren(...rows);
}

function renderFrameworkStages(
  stages: FrameworkStage[],
  firstProblemBySource: Map<string, HTMLButtonElement>,
  document: OpenDocument,
): void {
  if (stages.length === 0) {
    const empty = window.document.createElement("div");
    empty.className = "empty";
    empty.textContent = t("sidebar.noFramework");
    frameworkStagesHost.replaceChildren(empty);
    return;
  }
  const analyzedText = editor.state.doc;
  const rows = stages.map((stage) => {
    const problem = firstProblemBySource.get(stage.label);
    const row = window.document.createElement(problem ? "button" : "div");
    row.className = `tree-row framework-stage ${stage.status}${problem ? "" : " static"}`;
    const count = stage.diagnostics.length;
    row.textContent = `${stage.label}: ${translatedFrameworkStatus(stage.status)}${count ? ` (${count})` : ""}`;
    const diagnosticCount = t("framework.diagnostics", { count });
    row.title = `${stage.engine} · ${diagnosticCount}`;
    if (problem) {
      row.title += ` · ${t("framework.goToDiagnostic")}`;
      row.addEventListener("click", () => {
        if (activeId !== document.id || editor.state.doc !== analyzedText) return;
        selectBottomPanel("problems");
        problem.scrollIntoView({ block: "start" });
        problem.click();
      });
    }
    return row;
  });
  frameworkStagesHost.replaceChildren(...rows);
}

function translatedSeverity(severity: Diagnostic["severity"]): string {
  if (severity === "critical") return t("severity.critical");
  if (severity === "error") return t("severity.error");
  if (severity === "warning") return t("severity.warning");
  return t("severity.info");
}

function translatedDiagnosticSource(source: string): string {
  return source === "well-formedness" ? t("source.wellFormedness") : source;
}

function translatedFrameworkStatus(status: string): string {
  const keys: Record<string, MessageKey> = {
    passed: "framework.status.passed",
    failed: "framework.status.failed",
    skipped: "framework.status.skipped",
    unavailable: "framework.status.unavailable",
  };
  const key = keys[status];
  return key ? t(key) : status;
}

function translatedJatsLabel(elementName: string, fallback: string): string {
  const keys: Record<string, MessageKey> = {
    article: "jats.article",
    front: "jats.front",
    "journal-meta": "jats.journal-meta",
    "article-meta": "jats.article-meta",
    "title-group": "jats.title-group",
    "article-title": "jats.article-title",
    "contrib-group": "jats.contrib-group",
    body: "jats.body",
    sec: "jats.sec",
    back: "jats.back",
    "ref-list": "jats.ref-list",
    "floats-group": "jats.floats-group",
  };
  const key = keys[elementName];
  return key ? t(key) : fallback;
}

function byteToUtf16(text: string, targetByte: number): number {
  const encoder = new TextEncoder();
  let bytes = 0;
  let utf16 = 0;
  for (const character of text) {
    const width = encoder.encode(character).length;
    if (bytes + width > targetByte) break;
    bytes += width;
    utf16 += character.length;
  }
  return utf16;
}

function utf16ToByte(text: string, targetUtf16: number): number {
  return new TextEncoder().encode(text.slice(0, targetUtf16)).length;
}

function goToByte(byte: number): void {
  const text = editor.state.doc.toString();
  const position = Math.min(byteToUtf16(text, byte), editor.state.doc.length);
  editor.dispatch({ selection: { anchor: position }, scrollIntoView: true });
  editor.focus();
}

function goToDiagnostic(diagnostic: Diagnostic): void {
  showSourceMode();
  const text = editor.state.doc.toString();
  const lineNumber = Math.min(
    Math.max(diagnostic.span.start.line, 1),
    editor.state.doc.lines,
  );
  const line = editor.state.doc.line(lineNumber);
  const bytePosition = byteToUtf16(text, diagnostic.span.start.byte);
  const reportedColumn = Math.max(diagnostic.span.start.column - 1, 0);
  const columnPosition = Math.min(line.from + reportedColumn, line.to);
  let start = diagnostic.span.start.byte > 0
    ? Math.min(bytePosition, editor.state.doc.length)
    : columnPosition;
  const reportedEnd = Math.min(
    byteToUtf16(text, diagnostic.span.end.byte),
    editor.state.doc.length,
  );
  let end = reportedEnd;
  if (diagnostic.span.approximate) {
    const lineText = editor.state.doc.sliceString(line.from, line.to);
    const tagStart = lineText.indexOf("<");
    if (tagStart >= 0) {
      start = line.from + tagStart;
      const tagEnd = lineText.indexOf(">", tagStart);
      end = tagEnd >= 0 ? line.from + tagEnd + 1 : line.to;
    }
  }
  if (end <= start) {
    const tokenEnd = text.slice(start).search(/[\s<>]/);
    end = tokenEnd > 0 ? start + tokenEnd : Math.min(start + 1, line.to);
  }
  editor.dispatch({
    selection: { anchor: start, head: end },
    scrollIntoView: true,
  });
  editor.focus();
}

function showSourceMode(): void {
  authorActive = false;
  activeAuthor = null;
  activeAuthorPreview = null;
  authorPreviewFrame.srcdoc = "";
  authorPreviewLanguage.hidden = true;
  authorPreviewLanguage.replaceChildren();
  authorView.hidden = true;
  editorHost.hidden = false;
  authorButton.textContent = t("menu.authorMode");
}

function showSourceAt(byte: number): void {
  showSourceMode();
  goToByte(byte);
}

async function toggleAuthorMode(): Promise<void> {
  if (authorActive) {
    showSourceMode();
    setStatus(t("status.xmlSource"));
    return;
  }
  await runAuthorMode();
}

async function runAuthorMode(): Promise<void> {
  const document = activeDocument();
  if (!document) return;
  if (document.dirty && !(await synchronize(document))) return;
  setStatus(t("status.buildingAuthor"));
  authorButton.disabled = true;
  try {
    const [payload, previewResult] = await Promise.all([
      invoke<AuthorPayload>("inspect_author", { id: document.id }),
      invoke<AuthorPreviewPayload>("preview_author", { id: document.id })
        .then((preview) => ({ preview, error: null }))
        .catch((error: unknown) => ({ preview: null, error: String(error) })),
    ]);
    if (document.id !== activeId || payload.revision !== document.revision) return;
    activeAuthor = payload;
    activeAuthorPreview = previewResult.preview;
    authorActive = true;
    renderAuthor(payload);
    if (previewResult.preview?.revision === document.revision) {
      renderAuthorPreview(previewResult.preview);
      showAuthorPane("preview");
    } else {
      const previewMessage = previewResult.error
        ? t("author.previewUnavailable", { reason: previewResult.error })
        : t("author.description");
      authorEngine.textContent = previewMessage;
      authorEngine.title = previewMessage;
      showAuthorPane("structured");
    }
    editorHost.hidden = true;
    authorView.hidden = false;
    authorButton.textContent = t("menu.xmlSource");
    setStatus(t("status.authorReady"));
  } catch (error) {
    showSourceMode();
    setStatus(String(error), true);
  } finally {
    authorButton.disabled = false;
  }
}

function renderAuthorPreview(payload: AuthorPreviewPayload): void {
  const assets = new Map(payload.assets.map((asset) => [asset.source, asset.dataUri]));
  const views = payload.views.length > 0 ? payload.views : [{ language: "", html: payload.html }];
  const previousLanguage = authorPreviewLanguage.value;
  authorPreviewLanguage.replaceChildren(...views.map((view) => new Option(view.language, view.language)));
  authorPreviewLanguage.hidden = views.length < 2;
  const selected = views.find((view) => view.language === previousLanguage) ?? views[0];
  if (selected) authorPreviewLanguage.value = selected.language;
  if (selected) authorPreviewFrame.srcdoc = sanitizePreviewHtml(selected.html, payload.stylesheet, assets);
  authorEngine.textContent = authorPreviewEngineLabel(payload);
  authorEngine.removeAttribute("title");
}

function authorPreviewEngineLabel(payload: AuthorPreviewPayload): string {
  return t("author.previewAssets", {
    engine: payload.engine,
    loaded: payload.assets.length,
    skipped: payload.assetsSkipped,
  });
}

function showAuthorPane(pane: "preview" | "structured"): void {
  const preview = pane === "preview" && activeAuthorPreview !== null;
  authorPreviewFrame.hidden = !preview;
  authorDocumentHost.hidden = preview;
  authorPreviewButton.disabled = activeAuthorPreview === null;
  authorPreviewButton.classList.toggle("active", preview);
  authorStructuredButton.classList.toggle("active", !preview);
  if (!preview && activeAuthorPreview) authorEngine.textContent = t("author.description");
  if (preview && activeAuthorPreview) {
    authorEngine.textContent = authorPreviewEngineLabel(activeAuthorPreview);
  }
}

function renderAuthor(payload: AuthorPayload): void {
  const sourceByte = utf16ToByte(
    editor.state.doc.toString(),
    editor.state.selection.main.head,
  );
  const root = renderAuthorElement(payload, payload.document.root, 0);
  authorDocumentHost.replaceChildren(root);
  const mapped = Array.from(authorDocumentHost.querySelectorAll<HTMLElement>("[data-source-start]"))
    .find((node) => {
      const start = Number(node.dataset.sourceStart);
      const end = Number(node.dataset.sourceEnd);
      return sourceByte >= start && sourceByte < end;
    });
  if (mapped) {
    mapped.classList.add("source-mapped");
    mapped.scrollIntoView({ block: "center" });
  }
}

function renderAuthorElement(
  payload: AuthorPayload,
  element: AuthorElement,
  depth: number,
): HTMLElement {
  const inline = element.role === "emphasis" || element.role === "link" || element.role === "inline";
  const node = window.document.createElement(inline ? "span" : "section");
  node.className = `author-element author-role-${element.role}`;
  node.dataset.depth = String(depth);
  node.title = inline ? `${element.label} · ${t("xpath.resultLine", { line: element.span.start.line })}` : "";

  if (!inline) {
    const label = window.document.createElement("button");
    label.className = "author-element-label";
    label.type = "button";
    label.textContent = element.label;
    label.title = t("author.inspect", {
      element: element.label,
      line: element.span.start.line,
    });
    label.addEventListener("click", () => showSourceAt(element.span.start.byte));
    node.append(label);
  }

  const body = window.document.createElement(inline ? "span" : "div");
  body.className = "author-element-content";
  for (const content of element.content) {
    body.append(renderAuthorContent(payload, content, depth + 1));
  }
  node.append(body);
  return node;
}

function renderAuthorContent(
  payload: AuthorPayload,
  content: AuthorContent,
  depth: number,
): Node {
  if (content.kind === "element") {
    return renderAuthorElement(payload, content.element, depth);
  }
  return renderAuthorText(payload, content.run);
}

function renderAuthorText(payload: AuthorPayload, run: AuthorTextRun): HTMLElement {
  const text = window.document.createElement("span");
  text.className = run.editable ? "author-text editable" : "author-text readonly";
  text.dataset.sourceStart = String(run.sourceSpan.start.byte);
  text.dataset.sourceEnd = String(run.sourceSpan.end.byte);
  text.textContent = run.text;
  text.title = run.editable
    ? t("author.editable", { line: run.sourceSpan.start.line })
    : t("author.readOnly");
  if (!run.editable) return text;

  text.contentEditable = "plaintext-only";
  text.spellcheck = true;
  text.setAttribute("role", "textbox");
  text.setAttribute("aria-label", t("author.textAria", { line: run.sourceSpan.start.line }));
  text.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      text.blur();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      text.textContent = run.text;
      text.blur();
    }
  });
  text.addEventListener("paste", (event) => {
    event.preventDefault();
    insertPlainText(event.clipboardData?.getData("text/plain") ?? "");
  });
  text.addEventListener("blur", () => {
    const value = text.textContent ?? "";
    if (value !== run.text) void editAuthorText(payload, run, value, text);
  });
  return text;
}

function insertPlainText(value: string): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = window.document.createTextNode(value);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

async function editAuthorText(
  authorPayload: AuthorPayload,
  run: AuthorTextRun,
  value: string,
  textNode: HTMLElement,
): Promise<void> {
  const document = activeDocument();
  if (
    !document
    || !authorActive
    || activeAuthor !== authorPayload
    || authorPayload.revision !== document.revision
    || editor.state.doc.toString() !== document.text
  ) {
    textNode.textContent = run.text;
    setStatus(t("status.authorStale"), true);
    return;
  }
  textNode.contentEditable = "false";
  setStatus(t("status.validatingAuthorEdit"));
  try {
    const payload = await invoke<AuthorEditPayload>("edit_author_text", {
      id: document.id,
      runId: run.id,
      value,
    });
    if (
      document.id !== activeId
      || !authorActive
      || payload.revision !== document.revision
      || editor.state.doc.toString() !== document.text
    ) {
      showSourceMode();
      setStatus(t("status.authorChanged"), true);
      return;
    }
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: payload.text },
    });
    const synchronized = await synchronize(document);
    if (synchronized) {
      setStatus(
        payload.schemaValidated
          ? t("status.authorSchemaApplied")
          : t("status.authorWellFormedApplied"),
      );
      await runAuthorMode();
    }
  } catch (error) {
    textNode.textContent = run.text;
    textNode.contentEditable = "plaintext-only";
    setStatus(String(error), true);
  }
}

function selectBottomPanel(name: "problems" | "output" | "xpath" | "xquery" | "grid"): void {
  document.querySelectorAll<HTMLButtonElement>("[data-panel]").forEach((button) => {
    button.classList.toggle("active", button.dataset.panel === name);
  });
  document.querySelectorAll<HTMLElement>("[data-panel-content]").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panelContent === name);
  });
  if (name === "xpath") xpathExpression.focus();
  if (name === "xquery") xqueryExpression.focus();
  if (name === "grid") gridRowElement.focus();
}

async function runGrid(): Promise<void> {
  const document = activeDocument();
  if (!document) return;
  if (document.dirty && !(await synchronize(document))) return;
  selectBottomPanel("grid");
  setStatus(t("status.buildingGrid"));
  gridRun.disabled = true;
  try {
    const rowElement = gridRowElement.value.trim() || null;
    const payload = await invoke<GridPayload>("inspect_grid", {
      id: document.id,
      rowElement,
    });
    if (document.id !== activeId || payload.revision !== document.revision) return;
    renderGrid(payload);
    setStatus(t("status.gridReady"));
  } catch (error) {
    gridResults.replaceChildren(messageElement(String(error), "empty error-text"));
    gridSummary.textContent = t("grid.hint");
    setStatus(String(error), true);
  } finally {
    gridRun.disabled = false;
  }
}

function renderGrid(payload: GridPayload): void {
  const { grid } = payload;
  gridSummary.textContent = t("grid.summary", {
    count: grid.rows.length,
    element: grid.rowElement,
    limited: grid.truncated ? t("common.limited") : "",
  });
  const table = window.document.createElement("table");
  table.className = "xml-grid-table";
  const head = window.document.createElement("thead");
  const headerRow = window.document.createElement("tr");
  const lineHeader = window.document.createElement("th");
  lineHeader.textContent = t("grid.line");
  headerRow.append(lineHeader);
  for (const column of grid.columns) {
    const cell = window.document.createElement("th");
    cell.textContent = column;
    headerRow.append(cell);
  }
  head.append(headerRow);
  const body = window.document.createElement("tbody");
  for (const [rowIndex, row] of grid.rows.entries()) {
    const tableRow = window.document.createElement("tr");
    tableRow.tabIndex = 0;
    tableRow.title = t("grid.goToLine", { line: row.span.start.line });
    const navigate = (): void => goToByte(row.span.start.byte);
    tableRow.addEventListener("click", navigate);
    tableRow.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") navigate();
    });
    const line = window.document.createElement("td");
    line.className = "grid-line";
    line.textContent = String(row.span.start.line);
    tableRow.append(line);
    for (const [columnIndex, gridCell] of row.cells.entries()) {
      const column = grid.columns[columnIndex];
      if (column === undefined) continue;
      const cell = window.document.createElement("td");
      if (gridCell.editable) {
        const input = window.document.createElement("input");
        input.className = "grid-cell-input";
        input.value = gridCell.value;
        input.setAttribute("aria-label", t("grid.cellAria", {
          column,
          row: rowIndex + 1,
        }));
        input.addEventListener("click", (event) => event.stopPropagation());
        input.addEventListener("keydown", (event) => {
          event.stopPropagation();
          if (event.key === "Enter") input.blur();
          if (event.key === "Escape") {
            input.value = gridCell.value;
            input.blur();
          }
        });
        input.addEventListener("blur", () => {
          if (input.value !== gridCell.value) {
            void editGridCell(payload, rowIndex, column, input);
          }
        });
        cell.append(input);
      } else {
        cell.textContent = gridCell.value;
        cell.title = t("grid.readOnly");
      }
      tableRow.append(cell);
    }
    body.append(tableRow);
  }
  table.append(head, body);
  gridResults.replaceChildren(table);
}

async function editGridCell(
  gridPayload: GridPayload,
  rowIndex: number,
  column: string,
  input: HTMLInputElement,
): Promise<void> {
  const document = activeDocument();
  if (
    !document
    || gridPayload.revision !== document.revision
    || editor.state.doc.toString() !== document.text
  ) {
    setStatus(t("status.gridStale"), true);
    return;
  }
  input.disabled = true;
  setStatus(t("status.validatingGridEdit"));
  try {
    const payload = await invoke<GridEditPayload>("edit_grid_cell", {
      id: document.id,
      rowElement: gridPayload.grid.rowElement,
      rowIndex,
      column,
      value: input.value,
    });
    if (
      document.id !== activeId
      || payload.revision !== document.revision
      || editor.state.doc.toString() !== document.text
    ) {
      input.disabled = false;
      setStatus(t("status.gridChanged"), true);
      return;
    }
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: payload.text },
    });
    const synchronized = await synchronize(document);
    if (synchronized) {
      setStatus(
        payload.schemaValidated
          ? t("status.gridSchemaApplied")
          : t("status.gridWellFormedApplied"),
      );
      await runGrid();
    }
  } catch (error) {
    input.disabled = false;
    setStatus(String(error), true);
  }
}

function parseNamespaces(source: string): Record<string, string> {
  const namespaces: Record<string, string> = {};
  for (const [index, rawLine] of source.split(/\r?\n/u).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator <= 0 || separator === line.length - 1) {
      throw new Error(t("namespace.invalidBinding", { line: index + 1 }));
    }
    const prefix = line.slice(0, separator).trim();
    const uri = line.slice(separator + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9._-]*$/u.test(prefix)) {
      throw new Error(t("namespace.invalidPrefix", { line: index + 1 }));
    }
    namespaces[prefix] = uri;
  }
  return namespaces;
}

async function runXPath(): Promise<void> {
  const document = activeDocument();
  if (!document) return;
  const expression = xpathExpression.value.trim();
  if (!expression) {
    setStatus(t("status.enterXPath"), true);
    return;
  }
  let namespaces: Record<string, string>;
  try {
    namespaces = parseNamespaces(xpathNamespaces.value);
  } catch (error) {
    setStatus(String(error), true);
    return;
  }
  if (document.dirty && !(await synchronize(document))) return;
  selectBottomPanel("xpath");
  setStatus(t("status.evaluatingXPath"));
  xpathRun.disabled = true;
  try {
    const report = await invoke<XPathReport>("evaluate_xpath", {
      id: document.id,
      expression,
      namespaces,
    });
    if (document.id !== activeId || report.revision !== document.revision) return;
    renderXPath(report);
    setStatus(t("status.xpathComplete"));
  } catch (error) {
    xpathResults.replaceChildren(messageElement(String(error), "empty error-text"));
    setStatus(String(error), true);
  } finally {
    xpathRun.disabled = false;
  }
}

function messageElement(message: string, className: string): HTMLDivElement {
  const element = window.document.createElement("div");
  element.className = className;
  element.textContent = message;
  return element;
}

function renderXPath(report: XPathReport): void {
  if (report.value.kind !== "nodes") {
    xpathResults.replaceChildren(messageElement(String(report.value.value), "xpath-scalar"));
    return;
  }
  const { items, truncated } = report.value.value;
  if (items.length === 0) {
    xpathResults.replaceChildren(messageElement(t("xpath.noMatches"), "empty"));
    return;
  }
  const summary = messageElement(
    t("xpath.results", {
      count: items.length,
      limited: truncated ? t("common.limited") : "",
    }),
    "xpath-summary",
  );
  const rows = items.map((item) => {
    const row = window.document.createElement("button");
    row.className = "xpath-result";
    row.textContent = `${item.path}  ·  ${t("xpath.resultLine", { line: item.span.start.line })}`;
    row.addEventListener("click", () => goToByte(item.span.start.byte));
    return row;
  });
  xpathResults.replaceChildren(summary, ...rows);
}

async function runXQuery(): Promise<void> {
  const document = activeDocument();
  const query = xqueryExpression.value.trim();
  if (!document || !query) {
    setStatus(t("status.enterXQuery"), true);
    return;
  }
  if (document.dirty && !(await synchronize(document))) return;
  selectBottomPanel("xquery");
  xqueryRun.disabled = true;
  setStatus(t("status.evaluatingXQuery"));
  try {
    const report = await invoke<XQueryPayload>("evaluate_xquery", {
      id: document.id,
      query,
    });
    if (document.id !== activeId || report.revision !== document.revision) return;
    const summary = messageElement(
      `${report.engine} · ${report.bytes} bytes${report.truncated ? t("xquery.previewLimited") : ""}`,
      "output-summary",
    );
    const output = window.document.createElement("pre");
    output.className = "output-preview";
    output.textContent = report.preview;
    xqueryResults.replaceChildren(summary, output);
    setStatus(t("status.xqueryComplete"));
  } catch (error) {
    xqueryResults.replaceChildren(messageElement(String(error), "empty error-text"));
    setStatus(String(error), true);
  } finally {
    xqueryRun.disabled = false;
  }
}

async function openDiff(): Promise<void> {
  const left = activeDocument();
  if (!left || comparison || openingComparison) return;
  openingComparison = true;
  try {
    const selected = await open({
      multiple: false,
      filters: [{ name: "XML", extensions: ["xml", "xsd", "xsl", "xslt", "rng", "sch"] }],
    });
    if (!selected || left !== activeDocument()) return;
    const right = await loadOpenDocument(selected);
    if (left !== activeDocument()) return;
    if (left === right) {
      setStatus(t("diff.sameFile"), true);
      return;
    }

    showSourceMode();
    if (analysisTimer !== undefined) window.clearTimeout(analysisTimer);
    const rightView = new EditorView({ parent: diffRight, state: right.viewState });
    diffLeft.append(editor.dom);
    const session: Comparison = {
      left,
      originalLeftText: editor.state.doc,
      right,
      rightView,
      focusedSide: "left",
      generation: 0,
      refreshing: false,
      applying: false,
      pairs: comparisonLinePairs([], editor.state.doc.lines, rightView.state.doc.lines),
      stopScrollSync: () => {},
    };
    comparison = session;
    session.stopScrollSync = syncComparisonScrolling(session);
    installEditorZoom(rightView);
    renderTabs();
    renderComparisonDocuments(session);
    diffDialog.showModal();
    editor.requestMeasure();
    editor.focus();
    editor.scrollDOM.scrollTop = 0;
    rightView.scrollDOM.scrollTop = 0;
    scheduleComparison(session, 0);
  } catch (error) {
    setStatus(String(error), true);
  } finally {
    openingComparison = false;
  }
}

function closeComparison(): void {
  const session = comparison;
  if (!session) return;
  comparison = null;
  window.clearTimeout(session.timer);
  session.stopScrollSync();
  highlightComparison(editor, "", []);
  highlightComparison(session.rightView, "", []);
  session.left.viewState = editor.state;
  session.right.viewState = session.rightView.state;
  session.rightView.destroy();
  editorHost.append(editor.dom);
  diffDialog.close();
  editor.requestMeasure();
  editor.focus();
  if (splitDocumentId === session.right.id) showSplitDocument(session.right.id);
  if (session.left.dirty || !editor.state.doc.eq(session.originalLeftText)) scheduleAnalysis(session.left);
}

function renderComparisonDocuments(session: Comparison): void {
  for (const [document, title, saveButton] of [
    [session.left, diffLeftTitle, diffSaveLeft],
    [session.right, diffRightTitle, diffSaveRight],
  ] as const) {
    title.textContent = document.name + (document.dirty ? " •" : "");
    title.title = document.path ?? t("document.unsaved");
    saveButton.disabled = !document.dirty || document.savePromise !== undefined;
  }
}

function syncComparisonScrolling(session: Comparison): () => void {
  const views = [editor, session.rightView] as const;
  const lastTop = views.map((view) => view.scrollDOM.scrollTop);
  let frame = 0;
  const connect = (side: 0 | 1): (() => void) => {
    const source = views[side];
    const target = views[side === 0 ? 1 : 0];
    const targetSide = side === 0 ? 1 : 0;
    const onScroll = (): void => {
      const top = source.scrollDOM.scrollTop;
      if (lastTop[side] === top) return;
      lastTop[side] = top;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const line = correspondingLine(topComparisonLine(source), session.pairs, side);
        target.scrollDOM.scrollTop = comparisonScrollTop(target, line);
        lastTop[targetSide] = target.scrollDOM.scrollTop;
      });
    };
    source.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    return () => source.scrollDOM.removeEventListener("scroll", onScroll);
  };
  const disconnect = [connect(0), connect(1)];
  return () => {
    window.cancelAnimationFrame(frame);
    disconnect.forEach((remove) => remove());
  };
}

function setComparisonStatus(message: string, error = false): void {
  diffSummary.textContent = message;
  diffSummary.classList.toggle("error-text", error);
  diffSummary.title = message;
}

function scheduleComparison(session: Comparison, delay = 250): void {
  session.generation += 1;
  diffHunks.inert = true;
  setComparisonStatus(t("status.comparing"));
  window.clearTimeout(session.timer);
  session.timer = window.setTimeout(() => {
    session.timer = undefined;
    void refreshComparison(session);
  }, delay);
}

function comparisonSources(session: Comparison): { left: string; right: string } {
  return {
    left: editor.state.doc.toString(),
    right: session.rightView.state.doc.toString(),
  };
}

async function refreshComparison(session: Comparison): Promise<void> {
  if (comparison !== session || session.refreshing) return;
  session.refreshing = true;
  const generation = session.generation;
  const sources = comparisonSources(session);
  try {
    const result = await invoke<DiffPayload>("compare_document", {
      id: session.left.id,
      sources,
      ignoreWhitespaceOnlyText: diffIgnoreWhitespace.checked,
    });
    if (comparison !== session || generation !== session.generation) return;
    highlightComparison(editor, sources.left, result.highlights.left);
    highlightComparison(session.rightView, sources.right, result.highlights.right);
    session.pairs = comparisonLinePairs(
      result.linePairs, editor.state.doc.lines, session.rightView.state.doc.lines,
    );
    renderComparisonHunks(session, result, generation);
    diffHunks.inert = false;
  } catch (error) {
    if (comparison !== session || generation !== session.generation) return;
    highlightComparison(editor, "", []);
    highlightComparison(session.rightView, "", []);
    diffHunks.replaceChildren();
    setComparisonStatus(t("diff.refreshFailed", { reason: String(error) }), true);
  } finally {
    session.refreshing = false;
    if (comparison === session && generation !== session.generation && session.timer === undefined) {
      void refreshComparison(session);
    }
  }
}

function renderComparisonHunks(session: Comparison, result: DiffPayload, generation: number): void {
  setComparisonStatus(result.report.semanticEqual
    ? result.report.exactEqual ? t("diff.exactMatch") : t("diff.semanticMatch")
    : t("diff.hunks", {
      count: result.report.hunks.length,
      coarse: result.report.coarse ? t("diff.coarse") : "",
    }));
  const buttons = result.report.hunks.map((hunk, index) => {
    const leftLine = hunk.left?.start.line ?? hunk.leftAnchor.line;
    const rightLine = hunk.right?.start.line ?? hunk.rightAnchor.line;
    const group = window.document.createElement("div");
    group.className = "diff-hunk";
    const button = window.document.createElement("button");
    button.type = "button";
    button.textContent = t("diff.hunkLabel", {
      index: index + 1, kind: t(`diff.kind.${hunk.kind}`), left: leftLine, right: rightLine,
    });
    button.addEventListener("click", () => {
      for (const [view, line] of [[editor, leftLine], [session.rightView, rightLine]] as const) {
        const position = view.state.doc.line(line).from;
        view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
      }
    });
    const apply = window.document.createElement("button");
    apply.type = "button";
    apply.className = "diff-apply";
    apply.textContent = t("diff.apply");
    apply.title = t("diff.applyTitle");
    apply.addEventListener("click", () => void applyComparisonHunk(session, hunk, generation));
    group.append(button, apply);
    return group;
  });
  diffHunks.replaceChildren(...buttons);
}

async function applyComparisonHunk(session: Comparison, hunk: XmlDiffHunk, generation: number): Promise<void> {
  if (comparison !== session || generation !== session.generation || session.applying) return;
  session.applying = true;
  setComparisonStatus(t("status.validatingMerge"));
  try {
    const sources = comparisonSources(session);
    const merged = await invoke<string>("merge_diff_hunk", { id: session.left.id, sources, hunk });
    if (comparison !== session || generation !== session.generation) return;
    const start = hunk.left?.start.byte ?? hunk.leftAnchor.byte;
    const end = hunk.left?.end.byte ?? start;
    const from = byteToUtf16(sources.left, start);
    const to = byteToUtf16(sources.left, end);
    const replacement = merged.slice(from, merged.length - (sources.left.length - to));
    editor.dispatch({ changes: { from, to, insert: replacement } });
    setComparisonStatus(t("status.hunkApplied"));
  } catch (error) {
    if (comparison === session && generation === session.generation) {
      setComparisonStatus(String(error), true);
    }
  } finally {
    session.applying = false;
  }
}

function useRightDiffVersion(): void {
  if (!comparison) return;
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: comparison.rightView.state.doc },
  });
  setComparisonStatus(t("status.rightApplied"));
}

async function saveComparisonSide(session: Comparison, side: "left" | "right"): Promise<void> {
  session.focusedSide = side;
  const document = session[side];
  if (!document.dirty || document.savePromise) return;
  const saving = saveOpenDocument(document, true);
  renderComparisonDocuments(session);
  const saved = await saving;
  if (comparison !== session) return;
  renderComparisonDocuments(session);
  if (saved) setComparisonStatus(t("diff.savedFile", { name: document.name }));
}

async function createNew(): Promise<void> {
  try {
    addDocument(await invoke<DocumentPayload>("new_document"));
  } catch (error) {
    setStatus(String(error), true);
  }
}

type UnsavedDecision = "save" | "discard" | "cancel";

function requestUnsavedDecision(document: OpenDocument): Promise<UnsavedDecision> {
  unsavedMessage.textContent = t("document.closeUnsaved", { name: document.name });
  unsavedDialog.returnValue = "cancel";
  return new Promise((resolve) => {
    const onClose = (): void => {
      unsavedDialog.removeEventListener("close", onClose);
      const result = unsavedDialog.returnValue;
      resolve(result === "save" || result === "discard" ? result : "cancel");
    };
    unsavedDialog.addEventListener("close", onClose);
    unsavedDialog.showModal();
  });
}

async function approveDocumentClose(document: OpenDocument): Promise<boolean> {
  if (!document.dirty) return true;
  const decision = await requestUnsavedDecision(document);
  if (decision === "cancel") return false;
  if (decision === "discard") return true;
  return saveOpenDocument(document);
}

function requestApplicationCloseDecision(dirtyCount: number): Promise<ApplicationCloseDecision> {
  applicationCloseMessage.textContent = t("application.closeUnsaved", { count: dirtyCount });
  applicationCloseDialog.returnValue = "cancel";
  return new Promise((resolve) => {
    const onClose = (): void => {
      applicationCloseDialog.removeEventListener("close", onClose);
      const result = applicationCloseDialog.returnValue;
      resolve(result === "save" || result === "discard" ? result : "cancel");
    };
    applicationCloseDialog.addEventListener("close", onClose);
    applicationCloseDialog.showModal();
  });
}

async function saveDocumentBeforeApplicationClose(document: OpenDocument): Promise<boolean> {
  if (!document.dirty) return true;
  return saveOpenDocument(document, comparison !== null);
}

let applicationCloseInProgress = false;

async function installApplicationCloseGuard(): Promise<void> {
  const applicationWindow = getCurrentWebviewWindow();
  await applicationWindow.onCloseRequested(async (event) => {
    event.preventDefault();
    if (applicationCloseInProgress || movingDocument) return;
    applicationCloseInProgress = true;
    try {
      const approved = await approveApplicationClose({
        documents: [...documents],
        isDirty: (document) => document.dirty,
        decide: requestApplicationCloseDecision,
        save: saveDocumentBeforeApplicationClose,
      });
      if (approved) await applicationWindow.destroy();
    } catch (error) {
      setStatus(t("status.closeFailed", { reason: String(error) }), true);
    } finally {
      applicationCloseInProgress = false;
    }
  });
}

function showEmptyWorkspace(): void {
  activeId = null;
  closeSplitPane();
  showSourceMode();
  suppressChanges = true;
  editor.setState(createEditorState(""));
  suppressChanges = false;
  renderTabs();
  outlineHost.replaceChildren();
  jatsInspectorHost.replaceChildren();
  frameworkStagesHost.replaceChildren();
  renderProblems([]);
  setStatus(t("status.ready"));
}

async function openPaths(paths: string[]): Promise<void> {
  const supported = /\.(?:xml|xsd|xsl|xslt|rng|sch|dtd)$/iu;
  for (const path of paths) {
    if (supported.test(path)) pendingDocumentPaths.add(path);
  }
  await openPendingDocuments();
}

async function openPendingDocuments(): Promise<void> {
  if (openingDocuments || workspaceBusyForTransfer()) return;
  openingDocuments = true;
  try {
    for (const path of pendingDocumentPaths) {
      if (workspaceBusyForTransfer()) break;
      try {
        const opened = await loadOpenDocument(path);
        if (workspaceBusyForTransfer()) break;
        activateDocument(opened.id);
      } catch (error) {
        setStatus(`${path}: ${String(error)}`, true);
      }
      pendingDocumentPaths.delete(path);
    }
  } finally {
    openingDocuments = false;
  }
}

async function receiveNativeOpenPaths(): Promise<void> {
  try {
    await openPaths(await invoke<string[]>("take_pending_open_paths"));
  } catch (error) {
    setStatus(String(error), true);
  }
}

async function openFile(): Promise<void> {
  const selected = await open({ multiple: true, filters: [{ name: "XML", extensions: ["xml", "xsd", "xsl", "xslt", "rng", "sch", "dtd"] }] });
  if (!selected) return;
  await openPaths(Array.isArray(selected) ? selected : [selected]);
}

async function closeDocument(id: number): Promise<void> {
  const index = documents.findIndex((document) => document.id === id);
  if (index < 0) return;
  const document = documents[index];
  if (!document) return;
  if (!(await approveDocumentClose(document))) return;
  try {
    await invoke("close_document", { id });
    documents.splice(index, 1);
    if (splitDocumentId === id) closeSplitPane();
    if (activeId === id) {
      const next = documents[Math.min(index, documents.length - 1)];
      activeId = null;
      if (next) activateDocument(next.id);
      else showEmptyWorkspace();
    } else {
      renderTabs();
    }
  } catch (error) {
    setStatus(String(error), true);
  }
}

async function closeAllDocuments(): Promise<void> {
  tabContextMenu.hidden = true;
  for (const document of [...documents]) {
    if (!(await approveDocumentClose(document))) return;
    try {
      await invoke("close_document", { id: document.id });
      const index = documents.findIndex((candidate) => candidate.id === document.id);
      if (index >= 0) documents.splice(index, 1);
      if (splitDocumentId === document.id) closeSplitPane();
    } catch (error) {
      setStatus(String(error), true);
      break;
    }
  }
  activeId = null;
  if (documents[0]) activateDocument(documents[0].id);
  else showEmptyWorkspace();
  renderTabs();
}

async function checkExternalChange(): Promise<void> {
  const document = activeDocument();
  if (!document?.path || externalCheckInProgress || comparison || openingComparison || movingDocument) return;
  externalCheckInProgress = true;
  try {
    const result = await invoke<ExternalChangePayload>("check_external_change", { id: document.id });
    if (document.id !== activeId || result.status === "unchanged" || comparison || openingComparison || movingDocument) return;
    if (result.status === "deleted") {
      window.alert(t("document.deletedExternally", { name: document.name }));
      await invoke("acknowledge_external_change", { id: document.id });
      return;
    }
    const reload = window.confirm(t(
      document.dirty ? "document.modifiedExternallyDirty" : "document.modifiedExternally",
      { name: document.name },
    ));
    if (!reload) {
      await invoke("acknowledge_external_change", { id: document.id });
      return;
    }
    const payload = await invoke<DocumentPayload>("reload_document", { id: document.id });
    Object.assign(document, payload, { viewState: createEditorState(payload.text) });
    suppressChanges = true;
    editor.setState(document.viewState);
    suppressChanges = false;
    renderTabs();
    await analyze(document);
    setStatus(t("status.reloaded"));
  } catch (error) {
    setStatus(String(error), true);
  } finally {
    externalCheckInProgress = false;
  }
}

async function saveActiveDocument(): Promise<boolean> {
  const document = activeDocument();
  return document ? saveOpenDocument(document) : false;
}

async function saveOpenDocument(document: OpenDocument, checkDisk = false): Promise<boolean> {
  if (document.savePromise) return document.savePromise;
  const session = comparison;
  const other = document === session?.left ? session.right : document === session?.right ? session.left : undefined;
  const operation = (async (): Promise<boolean> => {
    try {
      if (checkDisk && document.path) {
        const disk = await invoke<ExternalChangePayload>("check_external_change", { id: document.id });
        if (disk.status !== "unchanged"
          && !window.confirm(t("diff.overwriteChanged", { name: document.name }))) return false;
      }
      const target = document.path ?? await save({
        defaultPath: document.name,
        filters: [{ name: "XML", extensions: ["xml"] }],
      });
      if (!target || (document.dirty && !(await synchronize(document)))) return false;
      const payload = await invoke<DocumentPayload>("save_document", {
        id: document.id,
        path: target,
        comparisonOtherId: other?.id,
      });
      document.path = payload.path;
      document.name = payload.name;
      document.dirty = !document.viewState.doc.eq(document.viewState.toText(payload.text));
      renderTabs();
      setStatus(t("status.saved"));
      return true;
    } catch (error) {
      setStatus(String(error), true);
      if (comparison) setComparisonStatus(String(error), true);
      return false;
    }
  })();
  document.savePromise = operation;
  try {
    return await operation;
  } finally {
    document.savePromise = undefined;
  }
}

async function saveFile(): Promise<void> {
  await saveActiveDocument();
}

async function openProject(): Promise<void> {
  const selected = await open({ multiple: false, filters: [{ name: t("dialog.projectFiles"), extensions: ["toml"] }] });
  if (!selected) return;
  try {
    const project = await invoke<ProjectPayload>("open_project", { path: selected });
    projectTitle.textContent = project.manifest.project.name;
    projectTitle.title = project.path;
    renderTransformScenarios(project);
    projectFiles.replaceChildren(...project.files.map((file) => {
      const row = window.document.createElement("div");
      row.className = "tree-row static";
      row.textContent = file;
      return row;
    }));
  } catch (error) {
    setStatus(String(error), true);
  }
}

function renderTransformScenarios(project: ProjectPayload): void {
  const scenarios = project.manifest.transform.scenarios;
  if (scenarios.length === 0) {
    transformScenario.replaceChildren(new Option(t("transform.noScenarios"), ""));
    transformScenario.disabled = true;
    transformButton.disabled = true;
    return;
  }
  transformScenario.replaceChildren(...scenarios.map((scenario) => {
    const option = new Option(`${scenario.name} · ${scenario.engine}`, scenario.name);
    option.title = `${scenario.stylesheet} → ${scenario.output}`;
    return option;
  }));
  transformScenario.value = project.manifest.transform.default ?? scenarios[0]?.name ?? "";
  transformScenario.disabled = false;
  transformButton.disabled = false;
}

async function runTransformation(): Promise<void> {
  const document = activeDocument();
  const scenario = transformScenario.value;
  if (!document || !scenario) return;
  if (document.dirty && !(await synchronize(document))) return;
  selectBottomPanel("output");
  transformButton.disabled = true;
  setStatus(t("status.transforming"));
  try {
    const result = await invoke<TransformPayload>("run_transformation", {
      id: document.id,
      scenario,
    });
    if (document.id !== activeId || result.revision !== document.revision) return;
    const summary = messageElement(
      `${result.scenario} · ${result.engine} · ${result.mediaType} · ${result.bytesWritten} bytes → ${result.outputPath}${result.previewTruncated ? t("transform.previewLimited") : ""}`,
      "output-summary",
    );
    renderTransformationOutput(summary, result);
    setStatus(t("status.transformationComplete"));
  } catch (error) {
    outputPanel.replaceChildren(messageElement(String(error), "empty error-text"));
    setStatus(String(error), true);
  } finally {
    transformButton.disabled = transformScenario.disabled;
  }
}

function renderTransformationOutput(summary: HTMLDivElement, result: TransformPayload): void {
  const text = window.document.createElement("pre");
  text.className = "output-preview";
  text.textContent = result.preview;
  if (result.mediaType !== "html") {
    outputPanel.replaceChildren(summary, text);
    return;
  }

  const controls = window.document.createElement("div");
  controls.className = "output-view-controls";
  const textButton = window.document.createElement("button");
  textButton.type = "button";
  textButton.textContent = t("transform.source");
  const previewButton = window.document.createElement("button");
  previewButton.type = "button";
  previewButton.textContent = t("transform.safePreview");
  const frame = window.document.createElement("iframe");
  frame.className = "html-preview";
  frame.title = t("transform.previewTitle");
  frame.setAttribute("sandbox", "");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = sanitizePreviewHtml(result.preview);

  const show = (preview: boolean): void => {
    text.hidden = preview;
    frame.hidden = !preview;
    textButton.classList.toggle("active", !preview);
    previewButton.classList.toggle("active", preview);
  };
  textButton.addEventListener("click", () => show(false));
  previewButton.addEventListener("click", () => show(true));
  controls.append(textButton, previewButton);
  outputPanel.replaceChildren(summary, controls, text, frame);
  show(true);
}

function sanitizePreviewHtml(
  source: string,
  stylesheet = "",
  imageAssets: ReadonlyMap<string, string> = new Map(),
): string {
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const allowedElements = new Set([
    "html", "head", "title", "body", "article", "section", "main", "header", "footer",
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "span", "strong", "em",
    "b", "i", "u", "sup", "sub", "blockquote", "pre", "code", "br", "hr", "ul",
    "ol", "li", "dl", "dt", "dd", "table", "caption", "thead", "tbody", "tfoot",
    "tr", "th", "td", "a", "img", "math", "mrow", "mi", "mn", "mo",
    "mtext", "ms", "mspace", "msup", "msub", "msubsup", "mfrac", "msqrt",
    "mroot", "mfenced", "mtable", "mtr", "mtd", "semantics", "annotation",
    "details", "summary",
  ]);
  const droppedWithContent = new Set([
    "script", "style", "link", "meta", "base", "iframe", "object", "embed", "applet",
    "form", "input", "button", "select", "textarea", "option", "svg", "audio",
    "video", "source", "track", "picture", "canvas",
  ]);
  const allowedAttributes = new Set([
    "class", "id", "title", "lang", "dir", "colspan", "rowspan", "scope", "alt",
  ]);
  for (const trigger of [...parsed.querySelectorAll<HTMLElement>("[data-target^='#']")]) {
    const targetId = trigger.getAttribute("data-target")?.slice(1);
    const modal = targetId ? parsed.getElementById(targetId) : null;
    if (!modal) continue;
    const disclosure = parsed.createElement("details");
    disclosure.className = "preview-disclosure";
    const summary = parsed.createElement("summary");
    summary.append(...trigger.childNodes);
    const panel = parsed.createElement("div");
    panel.className = "preview-disclosure-panel";
    panel.append(...[...modal.childNodes].map((child) => child.cloneNode(true)));
    disclosure.append(summary, panel);
    trigger.replaceWith(disclosure);
  }
  const elements = [...parsed.querySelectorAll("*")];
  if (elements.length > 50_000) throw new Error(t("transform.previewElementLimit"));
  for (const element of elements) {
    if (!element.isConnected) continue;
    let current = element;
    let name = current.localName.toLowerCase();
    if (!allowedElements.has(name)) {
      if (droppedWithContent.has(name)) current.remove();
      else current.replaceWith(...current.childNodes);
      continue;
    }
    if (name === "img") {
      const sourceValue = current.getAttribute("src");
      const dataUri = sourceValue === null ? undefined : imageAssets.get(sourceValue);
      if (!dataUri) {
        const alt = current.getAttribute("alt")?.trim();
        current.replaceWith(alt ? parsed.createTextNode(alt) : "");
        continue;
      }
      current.setAttribute("src", dataUri);
    }
    for (const attribute of [...current.attributes]) {
      const attributeName = attribute.name.toLowerCase();
      if (name === "img" && attributeName === "src") continue;
      if (name === "img" && (attributeName === "width" || attributeName === "height")) {
        if (/^[1-9][0-9]{0,4}$/.test(attribute.value)) continue;
        current.removeAttribute(attribute.name);
        continue;
      }
      if (attributeName === "href" && name === "a" && attribute.value.startsWith("#")) {
        continue;
      }
      if (!allowedAttributes.has(attributeName)) {
        current.removeAttribute(attribute.name);
      }
    }
  }
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'; style-src 'unsafe-inline'; img-src data:";
  const fallback = `body{font:14px system-ui,sans-serif;margin:20px;color:#20242a}img{max-width:100%;height:auto}table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:4px 6px}pre,code{font-family:ui-monospace,monospace;white-space:pre-wrap}.collapse,.tab-pane{display:block!important}.modal{display:none!important}.preview-disclosure{display:inline-block;margin:2px 5px;vertical-align:top}.preview-disclosure>summary{cursor:pointer;color:#1677b8;list-style:none}.preview-disclosure>summary::-webkit-details-marker{display:none}.preview-disclosure[open]{display:block;margin:10px 0}.preview-disclosure-panel{margin:8px 0;padding:16px;border:1px solid #ccd3da;border-radius:6px;background:#fff;color:#20242a;box-shadow:0 8px 24px rgb(0 0 0/.12)}.preview-disclosure-panel .modal{display:block!important;position:static!important;padding:0!important;background:transparent!important}.preview-disclosure-panel .modal-dialog{max-width:none!important;margin:0!important}.preview-disclosure-panel .modal-content{padding:0!important;background:#fff!important;color:#20242a!important;box-shadow:none!important}.ModalTables .modal-body:after{display:none!important}math{font-family:serif;font-size:1.08em}`;
  const style = `${stylesheet}\n${fallback}`.replace(/<\/style/giu, "<\\/style");
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${style}</style></head><body>${parsed.body.innerHTML}</body></html>`;
}

async function formatActive(): Promise<void> {
  const document = activeDocument();
  if (!document) return;
  if (document.dirty && !(await synchronize(document))) return;
  try {
    const formatted = await invoke<string>("format_document", { id: document.id, indentSize: 2 });
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: formatted } });
    setStatus(t("status.formatted"));
  } catch (error) {
    setStatus(String(error), true);
  }
}

function toggleTheme(): void {
  dark = !dark;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const themeEffect = theme.reconfigure(dark ? oneDarkTheme : []);
  const syntaxEffect = syntaxTheme.reconfigure(syntaxHighlighting(xmlHighlightStyle(dark)));
  editor.dispatch({ effects: [themeEffect, syntaxEffect] });
  splitEditor.dispatch({ effects: [themeEffect, syntaxEffect] });
}

function setupLayoutControls(): void {
  const collapsedPanelsStorageKey = "scixml.layout.collapsedPanels";
  const savedSidebarValue =
    window.localStorage.getItem("scixml.layout.sidebarWidth") ??
    window.localStorage.getItem("o2xml.layout.sidebarWidth");
  const savedBottomValue =
    window.localStorage.getItem("scixml.layout.bottomHeight") ??
    window.localStorage.getItem("o2xml.layout.bottomHeight");
  if (savedSidebarValue !== null) {
    const savedSidebar = Number(savedSidebarValue);
    if (Number.isFinite(savedSidebar) && savedSidebar >= 0) setSidebarWidth(savedSidebar);
  }
  if (savedBottomValue !== null) {
    const savedBottom = Number(savedBottomValue);
    if (Number.isFinite(savedBottom) && savedBottom >= 0) setBottomHeight(savedBottom);
  }

  const sidebarPanels = [...document.querySelectorAll<HTMLElement>(".sidebar section[data-sidebar-panel]")];
  let collapsedPanelIds = new Set<string>();
  try {
    const savedPanels = JSON.parse(window.localStorage.getItem(collapsedPanelsStorageKey) ?? "[]");
    if (Array.isArray(savedPanels)) {
      const knownPanelIds = new Set(sidebarPanels.map((panel) => panel.dataset.sidebarPanel));
      collapsedPanelIds = new Set(savedPanels.filter(
        (panelId): panelId is string => typeof panelId === "string" && knownPanelIds.has(panelId),
      ));
    }
  } catch {
    collapsedPanelIds = new Set();
  }

  const setPanelCollapsed = (panel: HTMLElement, collapsed: boolean): void => {
    const panelId = panel.dataset.sidebarPanel;
    const toggle = panel.querySelector<HTMLButtonElement>(".sidebar-panel-toggle");
    if (!panelId || !toggle) return;
    panel.classList.toggle("collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    updateSidebarToggleTitle(toggle);
  };

  for (const panel of sidebarPanels) {
    const panelId = panel.dataset.sidebarPanel;
    const toggle = panel.querySelector<HTMLButtonElement>(".sidebar-panel-toggle");
    if (!panelId || !toggle) continue;
    setPanelCollapsed(panel, collapsedPanelIds.has(panelId));
    toggle.addEventListener("click", () => {
      const collapsed = !panel.classList.contains("collapsed");
      setPanelCollapsed(panel, collapsed);
      if (collapsed) collapsedPanelIds.add(panelId);
      else collapsedPanelIds.delete(panelId);
      window.localStorage.setItem(collapsedPanelsStorageKey, JSON.stringify([...collapsedPanelIds]));
    });
  }

  sidebarToggle.addEventListener("click", (event) => {
    event.stopPropagation();
    const current = Number.parseFloat(getComputedStyle(shellHost).getPropertyValue("--sidebar-width"));
    setSidebarWidth(current < 80 ? 255 : 0);
  });
  sidebarResizer.addEventListener("pointerdown", (event) => {
    if (event.target === sidebarToggle) return;
    beginResize(event, sidebarResizer, (pointer) => setSidebarWidth(pointer.clientX));
  });
  bottomResizer.addEventListener("pointerdown", (event) => {
    beginResize(event, bottomResizer, (pointer) => setBottomHeight(window.innerHeight - pointer.clientY));
  });
  bottomResizer.addEventListener("dblclick", () => {
    const current = Number.parseFloat(getComputedStyle(shellHost).getPropertyValue("--bottom-height"));
    setBottomHeight(current < 50 ? 190 : 0);
  });
}

function beginResize(
  event: PointerEvent,
  handle: HTMLElement,
  resize: (event: PointerEvent) => void,
): void {
  event.preventDefault();
  handle.classList.add("dragging");
  const move = (pointer: PointerEvent) => resize(pointer);
  const finish = () => {
    handle.classList.remove("dragging");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish, { once: true });
}

function setSidebarWidth(value: number): void {
  const width = value < 80 ? 0 : Math.min(520, Math.max(180, value));
  shellHost.style.setProperty("--sidebar-width", `${width}px`);
  shellHost.classList.toggle("sidebar-collapsed", width === 0);
  window.localStorage.setItem("scixml.layout.sidebarWidth", String(width));
}

function setBottomHeight(value: number): void {
  const height = value < 55 ? 0 : Math.min(window.innerHeight * 0.65, Math.max(90, value));
  shellHost.style.setProperty("--bottom-height", `${height}px`);
  window.localStorage.setItem("scixml.layout.bottomHeight", String(Math.round(height)));
}

function updateSidebarToggleTitle(toggle: HTMLButtonElement): void {
  const collapsed = toggle.getAttribute("aria-expanded") === "false";
  toggle.title = t(collapsed ? "layout.expandPanel" : "layout.collapsePanel", {
    name: toggle.dataset.panelName ?? "",
  });
}

function updateEditorLanguage(): void {
  const focus = window.document.activeElement;
  const effect = editorLanguage.reconfigure(EditorState.phrases.of(editorPhrases[getLocale()]));
  const views = [editor, splitEditor, ...(comparison ? [comparison.rightView] : [])];
  for (const view of views) {
    const query = searchPanelOpen(view.state) ? getSearchQuery(view.state) : null;
    if (query) closeSearchPanel(view);
    view.dispatch({ effects: effect });
    if (query) {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(query) });
    }
  }
  for (const document of documents) {
    if (document.id === activeId) document.viewState = editor.state;
    else if (document === comparison?.right) document.viewState = comparison.rightView.state;
    else document.viewState = document.viewState.update({ effects: effect }).state;
  }
  if (focus instanceof HTMLElement && focus !== window.document.activeElement) {
    focus.focus({ preventScroll: true });
  }
}

function changeLanguage(value: string | null, storage: Pick<Storage, "setItem"> | null): void {
  if (!isLocale(value) || value === getLocale()) return;
  persistLocale(value, storage);
  document.documentElement.lang = value;
  languageSelect.value = value;
  refreshShellLocale();
  shellHost.querySelectorAll<HTMLButtonElement>(".sidebar-panel-toggle").forEach(updateSidebarToggleTitle);
  authorButton.textContent = t(authorActive ? "menu.xmlSource" : "menu.authorMode");
  if (activeAuthorPreview) {
    authorEngine.textContent = authorPreviewFrame.hidden
      ? t("author.description")
      : authorPreviewEngineLabel(activeAuthorPreview);
  }
  if (!projectTitle.title) projectTitle.textContent = t("sidebar.noProject");
  const scenarioPlaceholder = transformScenario.options[0];
  if (transformScenario.disabled && scenarioPlaceholder) scenarioPlaceholder.textContent = t("transform.noScenarios");
  updateEditorLanguage();
  renderTabs();
  if (comparison) scheduleComparison(comparison, 0);

  const current = activeDocument();
  if (current) {
    problemCount.textContent = "0";
    problemsHost.replaceChildren(messageElement(t("validation.validating"), "empty"));
    frameworkStagesHost.replaceChildren();
    void analyze(current);
  } else {
    renderProblems([]);
    setStatus(t("status.ready"));
  }
}

document.documentElement.dataset.theme = dark ? "dark" : "light";
setupLayoutControls();

interface TabDrag {
  documentId: number;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
}

let tabDrag: TabDrag | null = null;
const macDesktopCoordinates = navigator.userAgent.includes("Macintosh");

async function tabWindowBounds(target: WebviewWindow): Promise<WindowBounds> {
  const [position, size, scale] = await Promise.all([
    target.outerPosition(),
    target.outerSize(),
    macDesktopCoordinates ? target.scaleFactor() : 1,
  ]);
  return {
    screenX: position.x / scale,
    screenY: position.y / scale,
    outerWidth: size.width / scale,
    outerHeight: size.height / scale,
  };
}

async function finishOutsideTabDrag(id: number): Promise<void> {
  try {
    const [position, source, main, primary] = await Promise.all([
      cursorPosition(),
      tabWindowBounds(workspaceWindow),
      isMainWindow ? null : WebviewWindow.getByLabel(MAIN_WINDOW_LABEL),
      macDesktopCoordinates ? primaryMonitor() : null,
    ]);
    const scale = primary?.scaleFactor ?? 1;
    const mainBounds = main && await main.isVisible() && !await main.isMinimized()
      ? await tabWindowBounds(main) : null;
    const drop = tabDropDestination({ screenX: position.x / scale, screenY: position.y / scale }, source, mainBounds);
    if (drop === "main") await returnDocument(id);
    if (drop === "outside" && (isMainWindow || documents.length > 1)) await detachDocument(id);
  } catch (error) {
    setStatus(t("status.tabMoveFailed", { reason: String(error) }), true);
  }
}

function clearTabDrag(): void {
  const drag = tabDrag;
  tabDrag = null;
  if (drag && tabsHost.hasPointerCapture(drag.pointerId)) tabsHost.releasePointerCapture(drag.pointerId);
  tabsHost.classList.remove("tab-dragging");
  editorSurface.classList.remove("tab-drop-target");
}

tabsHost.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !event.isPrimary || movingDocument || tabDrag) return;
  const label = (event.target as Element).closest(".tab-label");
  const tab = label?.closest<HTMLElement>("[data-document-id]");
  if (!tab) return;
  tabDrag = {
    documentId: Number(tab.dataset.documentId),
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    moved: false,
  };
});
window.addEventListener("pointermove", (event) => {
  const drag = tabDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  if ((event.buttons & 1) === 0) {
    clearTabDrag();
    return;
  }
  if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
  if (!drag.moved) {
    tabsHost.setPointerCapture(event.pointerId);
    tabsHost.classList.add("tab-dragging");
    drag.moved = true;
  }
  event.preventDefault();
  const target = window.document.elementFromPoint(event.clientX, event.clientY);
  editorSurface.classList.toggle("tab-drop-target", Boolean(target && editorSurface.contains(target)));
});
window.addEventListener("pointerup", (event) => {
  const drag = tabDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  clearTabDrag();
  if (!drag.moved) return;
  event.preventDefault();
  const target = window.document.elementFromPoint(event.clientX, event.clientY);
  const tab = target?.closest<HTMLElement>("[data-document-id]");
  if (tab) reorderDocument(drag.documentId, Number(tab.dataset.documentId));
  else if (target && editorSurface.contains(target)) showSplitDocument(drag.documentId);
  else void finishOutsideTabDrag(drag.documentId);
});
window.addEventListener("pointercancel", (event) => {
  if (tabDrag?.pointerId === event.pointerId) clearTabDrag();
});
tabsHost.addEventListener("lostpointercapture", () => clearTabDrag());
splitClose.addEventListener("click", closeSplitPane);
detachTabButton.addEventListener("click", () => {
  if (tabContextDocumentId !== null) void detachDocument(tabContextDocumentId);
});
returnTabButton.addEventListener("click", () => {
  if (tabContextDocumentId !== null) void returnDocument(tabContextDocumentId);
});
closeAllTabsButton.addEventListener("click", () => void closeAllDocuments());
window.addEventListener("pointerdown", (event) => {
  if (!tabContextMenu.contains(event.target as Node)) {
    tabContextMenu.hidden = true;
    tabContextDocumentId = null;
  }
});

authorPreviewButton.addEventListener("click", () => showAuthorPane("preview"));
authorStructuredButton.addEventListener("click", () => showAuthorPane("structured"));
authorPreviewLanguage.addEventListener("change", () => {
  if (activeAuthorPreview) renderAuthorPreview(activeAuthorPreview);
});

requiredElement<HTMLElement>(".menubar").addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLButtonElement>("button")?.dataset.action;
  if (action === "new") void createNew();
  if (action === "open") void openFile();
  if (action === "save") void saveFile();
  if (action === "project") void openProject();
  if (action === "format") void formatActive();
  if (action === "validate") {
    const document = activeDocument();
    if (document) void analyze(document);
  }
  if (action === "transform") void runTransformation();
  if (action === "diff") void openDiff();
  if (action === "author") void toggleAuthorMode();
  if (action === "xpath") selectBottomPanel("xpath");
  if (action === "theme") toggleTheme();
});

requiredElement<HTMLElement>(".panel-tabs").addEventListener("click", (event) => {
  const panel = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-panel]")?.dataset.panel;
  if (panel === "problems" || panel === "output" || panel === "xpath" || panel === "xquery" || panel === "grid") selectBottomPanel(panel);
});

xpathRun.addEventListener("click", () => void runXPath());
xpathExpression.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void runXPath();
  }
});
xqueryRun.addEventListener("click", () => void runXQuery());
gridRun.addEventListener("click", () => void runGrid());
languageSelect.addEventListener("change", () => changeLanguage(languageSelect.value, window.localStorage));
window.addEventListener("storage", (event) => {
  if (event.key === localeStorageKey && event.storageArea === window.localStorage) {
    changeLanguage(event.newValue, null);
  }
});
gridRowElement.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void runGrid();
});
xqueryExpression.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void runXQuery();
  }
});
requiredElement<HTMLButtonElement>("#diff-close").addEventListener("click", closeComparison);
diffDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeComparison();
});
diffUseRight.addEventListener("click", useRightDiffVersion);
diffIgnoreWhitespace.addEventListener("change", () => {
  if (comparison) scheduleComparison(comparison, 0);
});
diffSaveLeft.addEventListener("click", () => {
  if (comparison) void saveComparisonSide(comparison, "left");
});
diffSaveRight.addEventListener("click", () => {
  if (comparison) void saveComparisonSide(comparison, "right");
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && tabDrag) {
    clearTabDrag();
    event.preventDefault();
    return;
  }
  if (movingDocument) return;
  const modifier = event.metaKey || event.ctrlKey;
  if (comparison && modifier && ["s", "o", "w"].includes(event.key.toLowerCase())) {
    event.preventDefault();
    if (!applicationCloseDialog.open) {
      if (event.key.toLowerCase() === "s") void saveComparisonSide(comparison, comparison.focusedSide);
      if (event.key.toLowerCase() === "w") closeComparison();
    }
    return;
  }
  if (modifier && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void saveFile();
  }
  if (modifier && event.key.toLowerCase() === "o") {
    event.preventDefault();
    void openFile();
  }
  if (modifier && event.key.toLowerCase() === "w") {
    event.preventDefault();
    const document = activeDocument();
    if (document) void closeDocument(document.id);
  }
  if (modifier && (event.key === "+" || event.key === "=")) {
    event.preventDefault();
    setEditorFontSize(editorFontSize + 1);
  }
  if (modifier && event.key === "-") {
    event.preventDefault();
    setEditorFontSize(editorFontSize - 1);
  }
  if (modifier && event.key === "0") {
    event.preventDefault();
    setEditorFontSize(14);
  }
});

window.addEventListener("focus", () => void checkExternalChange());
window.setInterval(() => {
  if (pendingDocumentPaths.size > 0) void openPendingDocuments();
  if (document.hasFocus()) void checkExternalChange();
}, 2_000);

void getCurrentWebview().onDragDropEvent((event) => {
  const shell = requiredElement<HTMLElement>(".shell");
  if (event.payload.type === "enter") {
    shell.classList.toggle("drag-active", event.payload.paths.length > 0);
  } else if (event.payload.type !== "over") {
    shell.classList.remove("drag-active");
  }
  if (event.payload.type === "drop") void openPaths(event.payload.paths);
}).catch((error: unknown) => {
  console.debug("native drag-and-drop is unavailable", error);
});

async function initializeWorkspace(): Promise<void> {
  showEmptyWorkspace();
  if (isMainWindow) {
    try {
      await workspaceWindow.listen<unknown>(RETURN_DOCUMENT_EVENT, ({ payload }) => {
        void acceptReturnedDocument(payload);
      });
    } catch (error) {
      setStatus(t("status.tabMoveFailed", { reason: String(error) }), true);
    }
    try {
      await workspaceWindow.listen("scixml-open-paths", () => void receiveNativeOpenPaths());
    } catch (error) {
      setStatus(String(error), true);
    }
    await receiveNativeOpenPaths();
  }
  const request = detachedDocumentRequest(window.location.search);
  if (!request) return;
  try {
    const payload = await invoke<DocumentPayload>("get_document", { id: request.documentId });
    addDocument(payload);
    window.document.title = `${payload.name} — SciXML`;
    await getCurrentWebviewWindow().emitTo(request.sourceLabel, request.readyEvent, {
      documentId: request.documentId,
    });
    setStatus(t("status.detachedReady", { name: payload.name }));
  } catch (error) {
    setStatus(t("status.detachFailed", { reason: String(error) }), true);
  }
}

app.dataset.initialized = "true";
void installApplicationCloseGuard().catch((error: unknown) => {
  setStatus(t("status.closeGuardUnavailable", { reason: String(error) }), true);
});
void initializeWorkspace();
