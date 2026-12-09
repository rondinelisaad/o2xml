import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";

import {
  editorPhrases,
  getLocale,
  initializeLocale,
  isLocale,
  localeNames,
  persistLocale,
  supportedLocales,
  t,
} from "../src/i18n.ts";

test("uses Brazilian Portuguese by default and interpolates parameters", () => {
  assert.equal(initializeLocale(null), "pt-BR");
  assert.equal(t("menu.open"), "Abrir…");
  assert.equal(t("grid.goToLine", { line: 42 }), "Ir para a linha 42");
});

test("restores and persists a supported locale", () => {
  assert.equal(initializeLocale({ getItem: () => "en" }), "en");
  assert.equal(t("menu.open"), "Open…");

  let saved = "";
  persistLocale("es", { setItem: (key, value) => {
    assert.equal(key, "scixml.locale");
    saved = value;
  } });
  assert.equal(getLocale(), "es");
  assert.equal(initializeLocale({ getItem: () => saved }), "es");
  assert.equal(t("menu.save"), "Guardar");
  assert.equal(t("validation.group.warning", { count: 3 }), "Advertencias (3)");
  assert.equal(t("validation.goToDiagnostic", { line: 42, column: 5 }), "Ir a la línea 42, columna 5");
});

test("offers each language by its native name and translates editor search", () => {
  assert.deepEqual(supportedLocales.map((locale) => localeNames[locale]), [
    "Português (Brasil)", "Español", "English",
  ]);
  const replaceLabels = supportedLocales.map((locale) => EditorState.create({
    extensions: [EditorState.phrases.of(editorPhrases[locale])],
  }).phrase("replace all"));
  assert.deepEqual(replaceLabels, ["substituir tudo", "reemplazar todo", "replace all"]);
});

test("rejects unsupported stored values and tolerates unavailable storage", () => {
  assert.equal(isLocale("es"), true);
  assert.equal(isLocale("fr"), false);
  assert.equal(initializeLocale({ getItem: () => "fr" }), "pt-BR");
  assert.doesNotThrow(() => persistLocale("en", {
    setItem: () => { throw new Error("storage unavailable"); },
  }));
});
