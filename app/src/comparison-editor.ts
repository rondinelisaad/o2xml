import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

import type { DiffByteRange } from "./contracts";

export const setComparisonHighlights = StateEffect.define<DecorationSet>();

export const comparisonHighlights = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setComparisonHighlights)) return effect.value;
    }
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function highlightComparison(view: EditorView, source: string, ranges: DiffByteRange[]): void {
  const ordered = ranges.filter((range) => range.start < range.end).sort((a, b) => a.start - b.start);
  const merged: DiffByteRange[] = [];
  for (const range of ordered) {
    const previous = merged[merged.length - 1];
    if (previous && previous.end >= range.start) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }

  // The Rust diff uses UTF-8 offsets. CodeMirror positions count UTF-16 units.
  let byte = 0;
  let offset = 0;
  const characters = source[Symbol.iterator]();
  const advance = (target: number): number => {
    while (byte < target) {
      const next = characters.next();
      if (next.done) break;
      const character = next.value;
      const codePoint = character.charCodeAt(0);
      byte += character.length === 2 ? 4 : codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : 3;
      offset += character.length;
    }
    return offset;
  };

  const mark = Decoration.mark({ class: "diff-change" });
  const decorations = merged.map(({ start, end }) => mark.range(advance(start), advance(end)));
  view.dispatch({ effects: setComparisonHighlights.of(Decoration.set(decorations)) });
}

export type LinePair = readonly [left: number, right: number];

export function comparisonLinePairs(matches: LinePair[], leftLines: number, rightLines: number): LinePair[] {
  return [[1, 1], ...matches, [leftLines + 1, rightLines + 1]];
}

export function correspondingLine(line: number, pairs: LinePair[], side: 0 | 1): number {
  const other = side === 0 ? 1 : 0;
  let low = 0;
  let high = pairs.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((pairs[middle]?.[side] ?? Infinity) <= line) low = middle + 1;
    else high = middle;
  }
  const before = pairs[Math.max(0, low - 1)];
  const after = pairs[low];
  if (!before) return line;
  if (!after) return before[other];
  const fraction = (line - before[side]) / (after[side] - before[side]);
  return before[other] + fraction * (after[other] - before[other]);
}

export function topComparisonLine(view: EditorView): number {
  const height = Math.max(0, view.scrollDOM.scrollTop - view.documentPadding.top);
  const block = view.lineBlockAtHeight(height);
  return view.state.doc.lineAt(block.from).number + (height - block.top) / Math.max(1, block.height);
}

export function comparisonScrollTop(view: EditorView, line: number): number {
  if (line <= 1) return 0;
  const number = Math.min(Math.floor(line), view.state.doc.lines);
  const block = view.lineBlockAt(view.state.doc.line(number).from);
  return view.documentPadding.top + block.top + (line - number) * block.height;
}
