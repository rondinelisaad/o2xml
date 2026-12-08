import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, type ChangeSet, type ChangeSpec, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

const tagClickTokens = new Set(["StartTag", "StartCloseTag", "TagName", "EndTag", "SelfCloseEndTag"]);
const elementTags = new Set(["OpenTag", "CloseTag", "SelfClosingTag"]);
const selectionParseChunk = 64 * 1024;
const selectionParseBudgetMs = 65;

export function elementSelectionAt(
  state: EditorState,
  position: number,
  side: -1 | 1,
): EditorSelection | null {
  const clickedCharacter = side === -1 ? position - 1 : position;
  if (clickedCharacter < 0 || clickedCharacter >= state.doc.length) return null;

  let tree = syntaxTree(state);
  const deadline = Date.now() + selectionParseBudgetMs;
  for (;;) {
    const token = tree.resolveInner(position, side);
    const tag = tagClickTokens.has(token.name) ? token.parent : null;
    const element = tag && elementTags.has(tag.name) ? tag.parent : null;
    if (tag && element?.name === "Element") {
      if (tag.name === "SelfClosingTag" && tag.getChild("SelfCloseEndTag")) {
        return EditorSelection.single(tag.to, tag.from);
      }
      const open = element.firstChild;
      const close = element.lastChild;
      if (
        open?.name === "OpenTag" && open.getChild("EndTag")
        && close?.name === "CloseTag" && close.getChild("EndTag")
      ) {
        // Keep the active end at the clicked tag, including for offscreen closing tags.
        return tag.name === "CloseTag"
          ? EditorSelection.single(open.from, close.to)
          : EditorSelection.single(close.to, open.from);
      }
    }
    if (tree.length >= state.doc.length || (clickedCharacter < tree.length && !element)) return null;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    const upto = Math.min(state.doc.length, Math.max(tree.length, position) + selectionParseChunk);
    const next = ensureSyntaxTree(state, upto, remaining);
    if (!next || next.length <= tree.length) return null;
    tree = next;
  }
}

export const selectXmlElementOnDoubleClick = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || event.detail !== 2 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
    return null;
  }
  const hit = view.posAndSideAtCoords({ x: event.clientX, y: event.clientY });
  if (!hit) return null;

  const initialSelection = elementSelectionAt(view.state, hit.pos, hit.assoc);
  if (!initialSelection) return null;
  let selection = initialSelection;
  return {
    get: () => selection,
    update(update) {
      if (update.docChanged) selection = selection.map(update.changes);
    },
  };
});

function nearest(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name === name) return current;
  }
  return null;
}

function editedOpeningTagName(
  state: EditorState,
  from: number,
  to: number,
): SyntaxNode | null {
  const tree = syntaxTree(state);
  const positions = new Set([
    Math.max(0, from - 1),
    Math.min(state.doc.length, from),
    Math.min(state.doc.length, to),
  ]);
  for (const position of positions) {
    for (const bias of [-1, 1] as const) {
      const resolved = tree.resolveInner(position, bias);
      const openTag = nearest(resolved, "OpenTag");
      const nameNode = resolved.name === "TagName"
        ? resolved
        : openTag?.getChild("TagName") ?? null;
      if (
        nameNode
        && nameNode.parent?.name === "OpenTag"
        && from <= nameNode.to
        && to >= nameNode.from
      ) {
        return nameNode;
      }
    }
  }
  return null;
}

export function linkedClosingTagChange(
  startState: EditorState,
  nextState: EditorState,
  changes: ChangeSet,
): ChangeSpec | null {
  let linkedChange: ChangeSpec | null = null;
  changes.iterChanges((fromA, toA) => {
    if (linkedChange) return;
    const nameNode = editedOpeningTagName(startState, fromA, toA);
    if (!nameNode) return;
    const element = nearest(nameNode, "Element");
    const closeName = element?.getChild("CloseTag")?.getChild("TagName");
    if (!closeName) return;
    const oldName = startState.doc.sliceString(nameNode.from, nameNode.to);
    if (startState.doc.sliceString(closeName.from, closeName.to) !== oldName) return;
    const openFrom = changes.mapPos(nameNode.from, -1);
    const openTo = changes.mapPos(nameNode.to, 1);
    const newName = nextState.doc.sliceString(openFrom, openTo);
    if (!/^[:A-Z_a-z\u00c0-\uffff][:\-.0-9A-Z_a-z\u00b7-\uffff]*$/u.test(newName)) return;
    linkedChange = {
      from: changes.mapPos(closeName.from, -1),
      to: changes.mapPos(closeName.to, 1),
      insert: newName,
    };
  });
  return linkedChange;
}
