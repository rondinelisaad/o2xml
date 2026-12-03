import type { Diagnostic } from "./contracts";

const groupOrder = ["critical", "error", "warning", "information"] as const;

export function groupDiagnostics(diagnostics: readonly Diagnostic[]) {
  const groups: Record<(typeof groupOrder)[number], Diagnostic[]> = {
    critical: [],
    error: [],
    warning: [],
    information: [],
  };
  for (const diagnostic of diagnostics) {
    const group = diagnostic.severity === "hint" ? "information" : diagnostic.severity;
    groups[group].push(diagnostic);
  }
  return groupOrder
    .filter((severity) => groups[severity].length > 0)
    .map((severity) => ({ severity, diagnostics: groups[severity] }));
}
