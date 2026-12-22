/**
 * The few web-standard globals the core uses. Browsers, Node, Deno, Electron and Tauri
 * webviews all provide them; declaring only these keeps DOM and Node types out of the core,
 * so using anything else is a type error.
 */
declare const crypto: {
  randomUUID(): string;
};

declare class URL {
  constructor(url: string, base?: string);
  readonly href: string;
  readonly origin: string;
  readonly pathname: string;
}
