export interface DetachedDocumentRequest {
  documentId: number;
  sourceLabel: string;
  readyEvent: string;
}

export interface ScreenPoint {
  screenX: number;
  screenY: number;
}

export interface WindowBounds extends ScreenPoint {
  outerWidth: number;
  outerHeight: number;
}

export const MAIN_WINDOW_LABEL = "main";
export const RETURN_DOCUMENT_EVENT = "scixml-return-document";
export const WINDOW_TRANSFER_TIMEOUT_MS = 15_000;

export interface ReturnDocumentRequest {
  documentId: number;
  sourceLabel: string;
  readyEvent: string;
  expiresAt: number;
  selection: { anchor: number; head: number };
}

export type ReturnDocumentResult = "accepted" | "busy" | "already-open" | "failed";

const DETACHED_WINDOW_LABEL = /^document-[1-9][0-9]*-[a-zA-Z0-9_-]+$/u;
const RETURN_READY_EVENT = /^scixml-return-[a-zA-Z0-9_-]+-ready$/u;
const WINDOW_LABEL = /^[a-zA-Z0-9_/:.-]+$/u;
const READY_EVENT = /^scixml-document-[a-zA-Z0-9_-]+-ready$/u;

export function detachedDocumentRequest(search: string): DetachedDocumentRequest | null {
  const parameters = new URLSearchParams(search);
  const documentId = Number(parameters.get("detachedDocument"));
  const sourceLabel = parameters.get("sourceWindow") ?? "";
  const readyEvent = parameters.get("readyEvent") ?? "";
  if (!Number.isSafeInteger(documentId) || documentId < 1) return null;
  if (!WINDOW_LABEL.test(sourceLabel) || !READY_EVENT.test(readyEvent)) return null;
  return { documentId, sourceLabel, readyEvent };
}

export function returnDocumentRequest(value: unknown, now = Date.now()): ReturnDocumentRequest | null {
  if (!value || typeof value !== "object") return null;
  const request = value as Partial<ReturnDocumentRequest>;
  if (
    typeof request.documentId !== "number" || !Number.isSafeInteger(request.documentId) || request.documentId < 1
    || typeof request.sourceLabel !== "string" || !DETACHED_WINDOW_LABEL.test(request.sourceLabel)
    || typeof request.readyEvent !== "string" || !RETURN_READY_EVENT.test(request.readyEvent)
    || typeof request.expiresAt !== "number" || !Number.isSafeInteger(request.expiresAt)
    || request.expiresAt < now || request.expiresAt > now + WINDOW_TRANSFER_TIMEOUT_MS
  ) return null;
  const selection = request.selection;
  if (
    !selection || !Number.isSafeInteger(selection.anchor) || selection.anchor < 0
    || !Number.isSafeInteger(selection.head) || selection.head < 0
  ) return null;
  return {
    documentId: request.documentId,
    sourceLabel: request.sourceLabel,
    readyEvent: request.readyEvent,
    expiresAt: request.expiresAt,
    selection,
  };
}

export function tabDropDestination(
  point: ScreenPoint, source: WindowBounds, main: WindowBounds | null,
): "source" | "main" | "outside" {
  const contains = (window: WindowBounds): boolean =>
    point.screenX >= window.screenX && point.screenX < window.screenX + window.outerWidth
    && point.screenY >= window.screenY && point.screenY < window.screenY + window.outerHeight;
  if (contains(source)) return "source";
  return main && contains(main) ? "main" : "outside";
}
