#!/usr/bin/env python3
"""Smoke-test the Packtools protocol with the Python source or frozen sidecar."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


DOI = "10.1590/scixml-smoke-test"
JOURNAL_TITLE = "A" * 256


SOURCE = f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE article SYSTEM "https://example.invalid/article.dtd">
<article xmlns:xlink="http://www.w3.org/1999/xlink"
         dtd-version="1.3" specific-use="sps-1.10"
         article-type="research-article" xml:lang="en">
  <front>
    <journal-meta><journal-title-group><journal-title>{JOURNAL_TITLE}</journal-title></journal-title-group></journal-meta>
    <article-meta>
      <article-id pub-id-type="doi">{DOI}</article-id>
      <title-group><article-title>Packtools test</article-title></title-group>
      <author-notes><fn fn-type="coi-statement"><p>No conflicts.</p></fn></author-notes>
      <permissions>
        <license license-type="open-access" xlink:href="https://creativecommons.org/licenses/by/4.0/" xml:lang="en">
          <license-p>CC BY 4.0</license-p>
        </license>
      </permissions>
    </article-meta>
  </front>
  <body><p>Test.</p></body>
  <back><fn-group><fn fn-type="data-availability"><p>Data available.</p></fn></fn-group></back>
  <sub-article id="SA1" article-type="reviewer-report" xml:lang="en">
    <front-stub><title-group><article-title>Review</article-title></title-group></front-stub>
    <body><p>Review text.</p></body>
  </sub-article>
</article>
"""


def main() -> int:
    if len(sys.argv) != 2:
        raise SystemExit("usage: smoke_test.py PATH_TO_SIDECAR_OR_PYTHON_SOURCE")
    entrypoint = Path(sys.argv[1]).resolve()
    if not entrypoint.is_file():
        raise SystemExit(f"sidecar entrypoint does not exist: {entrypoint}")
    command = [str(entrypoint)]
    if entrypoint.suffix == ".py":
        command.insert(0, sys.executable)
    request = {
        "protocol": 1,
        "sps_version": "1.10",
        "locale": "pt_BR",
        "source": SOURCE,
    }
    completed = subprocess.run(
        command,
        input=json.dumps(request).encode("utf-8"),
        capture_output=True,
        env={**os.environ, "PYTHONIOENCODING": "cp1252"},
        timeout=60,
        check=False,
    )
    if completed.returncode != 0:
        detail = completed.stderr[:500].decode("utf-8", errors="replace")
        raise SystemExit(f"sidecar exited with {completed.returncode}: {detail}")
    response = json.loads(completed.stdout.decode("utf-8"))
    if response.get("protocol") != 1:
        raise SystemExit("unexpected sidecar protocol")
    if response.get("packtools_version") != "4.19.5":
        raise SystemExit("sidecar did not report Packtools 4.19.5")
    if response.get("engine_errors"):
        raise SystemExit(f"Packtools rule groups failed: {response['engine_errors'][:3]}")
    diagnostics = response.get("diagnostics", [])
    title_line = next(
        line for line, text in enumerate(SOURCE.splitlines(), 1) if JOURNAL_TITLE in text
    )
    if not any(
        diagnostic.get("level") == "CRITICAL"
        and diagnostic.get("rule") == "packtools:crossref:Crossref <full_title>"
        and diagnostic.get("line") == title_line
        and diagnostic.get("approximate") is False
        for diagnostic in diagnostics
    ):
        raise SystemExit("expected a Crossref title length diagnostic on the XML source line")
    if not any(
        diagnostic.get("level") == "WARNING"
        and diagnostic.get("severity") == "warning"
        and diagnostic.get("rule") == "packtools:permissions:license code"
        and "licença" in diagnostic.get("message", "")
        for diagnostic in diagnostics
    ):
        raise SystemExit("expected a Portuguese SPS warning in the UTF-8 response")
    messages = "\n".join(diagnostic.get("message", "") for diagnostic in diagnostics)
    forbidden = (
        "Invalid value 'coi-statement'",
        "Invalid value 'data-availability'",
        "Invalid value 'reviewer-report'",
    )
    if any(message in messages for message in forbidden):
        raise SystemExit("Packtools rejected a value allowed by SPS 1.10")
    print(
        f"Packtools {response['packtools_version']} sidecar OK "
        f"({len(diagnostics)} diagnostics)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
