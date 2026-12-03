import assert from "node:assert/strict";
import test from "node:test";

import type { Diagnostic } from "../src/contracts.ts";
import { groupDiagnostics } from "../src/problem-groups.ts";

function finding(severity: Diagnostic["severity"], line: number): Diagnostic {
  const position = { byte: line - 1, line, column: 1 };
  return {
    severity,
    message: `Finding at line ${line}`,
    source: "SPS 1.10",
    rule: null,
    file: null,
    span: { start: position, end: position, approximate: false },
    revision: 1,
  };
}

test("groups critical findings first and preserves finding order inside each group", () => {
  const warning = finding("warning", 2);
  const critical = finding("critical", 8);
  const error = finding("error", 3);
  const secondCritical = finding("critical", 6);
  const hint = finding("hint", 10);
  const information = finding("information", 11);
  const input = [warning, critical, error, secondCritical, hint, information];

  assert.deepEqual(groupDiagnostics(input), [
    { severity: "critical", diagnostics: [critical, secondCritical] },
    { severity: "error", diagnostics: [error] },
    { severity: "warning", diagnostics: [warning] },
    { severity: "information", diagnostics: [hint, information] },
  ]);
  assert.equal(input[0], warning);
});

test("omits groups with no findings", () => {
  const warning = finding("warning", 1);
  assert.deepEqual(groupDiagnostics([warning]), [{ severity: "warning", diagnostics: [warning] }]);
  assert.deepEqual(groupDiagnostics([]), []);
});
