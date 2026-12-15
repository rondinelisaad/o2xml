import { t, type MessageKey } from "./i18n";

const labelPattern = /\{\{scixml:([\w.-]+)\}\}/gu;
const translatedAttributes = ["aria-label", "title", "placeholder", "data-panel-name"] as const;

export function mountLocalizedShell(
  root: HTMLElement,
  template: (label: (key: MessageKey) => string) => string,
): () => void {
  root.innerHTML = template((key) => `{{scixml:${key}}}`);

  const bindings: { node: Node; template: string; write: (value: string) => void }[] = [];
  const textNodes = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
    const text = node as Text;
    if (!text.data.includes("{{scixml:")) continue;
    bindings.push({ node: text, template: text.data, write: (value) => { text.data = value; } });
  }
  for (const element of root.querySelectorAll(translatedAttributes.map((name) => `[${name}]`).join(","))) {
    for (const name of translatedAttributes) {
      const value = element.getAttribute(name);
      if (!value?.includes("{{scixml:")) continue;
      bindings.push({ node: element, template: value, write: (label) => element.setAttribute(name, label) });
    }
  }

  const refresh = (): void => {
    for (const binding of bindings) {
      if (!root.contains(binding.node)) continue;
      binding.write(binding.template.replace(labelPattern, (_, key: MessageKey) => t(key)));
    }
  };
  refresh();
  return refresh;
}
