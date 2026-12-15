# Release and installer workflow

SciXML builds installers through the manually triggered **Build installers**
GitHub Actions workflow. Every run first executes the Rust and frontend quality
gates. Successful runs create or update a **draft** GitHub release while the
platform matrix is running. A final job verifies all expected non-empty assets
and publishes the release only after every platform succeeds. A single
preparation job resolves the draft release ID before the matrix starts, so
concurrent builders upload to the same release instead of racing to create
duplicates.

## Produced bundles

| Platform | Architecture | Bundles |
|---|---|---|
| Linux | x86-64 | Debian package and AppImage |
| Windows | x86-64 | MSI, NSIS installer, and portable ZIP |
| macOS | Apple Silicon | application bundle and DMG |
| macOS | Intel | application bundle and DMG |

The isolated `xml-libxml2-helper` is compiled for the same target as the desktop
application and embedded as a Tauri sidecar. The Packtools 4.18.3 SPS validator
is frozen with Python 3.12/PyInstaller as a second target-native sidecar, so the
installed application does not depend on a system Python installation. Linux
and macOS CI builds request
static libxml2/libxslt linkage so that Homebrew or runner-specific library paths
do not leak into the distributed helper. Windows uses the `static-md` vcpkg
triplet. The official vcpkg libxml2 port does not enable its legacy Schematron
module; Windows therefore requires the supported SchXslt/Saxon adapter for
Schematron, while DTD, XSD, RELAX NG, XPath, and XSLT 1.0 remain available in
the native helper.

The Windows portable ZIP contains `SciXML.exe`, the native XML helper, the
Packtools validation helper, the bundled JATS and Packtools resources, license
files (including generated Python-sidecar notices), dependency documentation,
and a short usage guide. It does not write an
installation record or require
administrator privileges. Extract the complete directory before launching; the
two executables and `resources` directory must remain together. A SHA-256 file
is uploaded beside the archive so downloads can be verified independently.
Windows must already provide the Microsoft Edge WebView2 Runtime. Unsigned
internal builds can trigger Microsoft Defender SmartScreen; public releases
should be Authenticode-signed.

## Start a draft release

1. Synchronize the version in the workspace `Cargo.toml`, `app/package.json`,
   and `app/src-tauri/tauri.conf.json`.
2. Update both lockfiles and run the quality gates documented in the README.
3. Push the release commit.
4. Open **Actions → Build installers → Run workflow**, select the intended
   branch, and start the run.
5. Confirm that the final verification job found every expected artifact and
   published the release.

The equivalent authenticated GitHub CLI command is:

```sh
gh workflow run release.yml --ref main
```

The release tag is derived by Tauri as `scixml-v<version>`. Do not reuse an
existing published version.

Published releases are immutable product snapshots. Never upload newly built
artifacts to an already published version: increment the semantic version and
run the workflow again so that every installer, portable archive, source tag,
and checksum represents the same commit. The quality job rejects inconsistent
versions across the Rust workspace, Tauri configuration, and npm manifests.

## Local package verification

Build and stage the native helper before invoking Tauri:

```sh
cargo build --locked --release --package xml-libxml2-helper
node app/scripts/stage-sidecar.mjs "$(rustc --print host-tuple)"
python3 -m venv .packtools-build-venv
.packtools-build-venv/bin/python -m pip install \
  -r tools/packtools-validator/requirements-build.txt
.packtools-build-venv/bin/python tools/packtools-validator/build_sidecar.py
node app/scripts/stage-packtools-sidecar.mjs "$(rustc --print host-tuple)"
cd app
npm ci
npm run tauri -- build --bundles app
```

To reproduce the macOS release packages on a native Mac, build the app bundle
without Tauri signing and run the packaging script from the repository root.

```sh
target=$(rustc --print host-tuple)
cargo build --locked --release --package xml-libxml2-helper --target "$target"
node app/scripts/stage-sidecar.mjs "$target"
node app/scripts/stage-packtools-sidecar.mjs "$target"
CI=true npm --prefix app run tauri -- build --target "$target" --bundles app --no-sign
bash packaging/macos/package-release.sh "$target" /tmp/scixml-release
```

The script signs the app and both helpers ad hoc with Hardened Runtime. It
applies the library validation entitlement to the Packtools helper because
PyInstaller loads the Python libraries it extracts locally. It tests the
signed helper before creating the DMG and the app archive.

The staged executable below `app/src-tauri/binaries/` is generated output and
must not be committed.

## Signing and secrets

The initial workflow produces unsigned Linux/Windows artifacts and ad-hoc-signed
macOS artifacts suitable for internal testing. Public distribution requires:

- an Apple Developer ID certificate, hardened runtime signing, and notarization;
- a trusted Windows Authenticode certificate and timestamping configuration;
- protection rules for the GitHub release environment; and
- repository/environment secrets configured only in GitHub, never committed to
  source control or printed in workflow logs.

Follow Tauri's signing documentation when enabling these credentials. Limit
secret access to protected release branches and require review for the release
environment.

## Smoke-test checklist

Test on a clean supported machine or VM for each produced architecture:

- install, launch, and uninstall without elevated privileges beyond those the
  native installer normally requests;
- extract the Windows portable ZIP into a clean directory, verify its SHA-256,
  launch `SciXML.exe` without installation, and confirm no missing-resource or
  missing-helper error is reported;
- open, edit, save, format, and validate a representative XML document;
- confirm the packaged libxml2 helper executes without an external package
  manager or developer toolchain;
- verify the JATS Inspector, Problems panel, XPath panel, and project reload;
- verify Portuguese (Brazil), Spanish, and English in the language selector;
- check that local/remote resource policy remains deny-by-default; and
- inspect the artifact and application logs for credentials or document content.

The workflow keeps the GitHub release as a draft if any platform or artifact
verification fails. Correct the source or workflow, increment the version when
artifact identity could be ambiguous, and run the workflow again.
