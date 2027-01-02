/** An element that a view renders in. */
interface View {
  host: HTMLElement;
  root: ShadowRoot;
}

/**
 * Creates an element for a view to render in. Its shadow root keeps the styles of the view
 * and those of the page apart.
 */
export function createView(css: string): View {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  // Unlike a style element, this works under a security policy that forbids inline styles.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  return { host, root };
}

export function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

export function createButton(
  className: string,
  onClick: () => void,
  ...children: Array<Node | string>
): HTMLButtonElement {
  const button = createElement("button", className, ...children);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}
