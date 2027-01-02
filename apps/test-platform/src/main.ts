/**
 * A minimal platform to try the agent and test it with: it lists the apps of one App
 * Directory and opens them in frames of this page or in windows of their own.
 * `?directory=<url>` picks another directory.
 */
import { BrowserHost } from "@switchboard/browser";
import type { DirectoryApp } from "@switchboard/core";

const framesElement = document.getElementById("frames")!;
const appsElement = document.getElementById("apps")!;

async function loadDirectory(url: string): Promise<Array<DirectoryApp>> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Loading ${url} failed: ${response.status}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test page trusts the directory it is given.
  const { applications } = (await response.json()) as { applications: Array<DirectoryApp> };
  return applications;
}

function urlOf(app: DirectoryApp): string {
  if (!("url" in app.details)) {
    throw new Error(`${app.appId} is not a web app`);
  }
  return app.details.url;
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.textContent = text;
  element.addEventListener("click", onClick);
  return element;
}

function openFrame(app: DirectoryApp): Window | null {
  const title = app.title ?? app.appId;
  const frame = document.createElement("iframe");
  frame.src = urlOf(app);
  frame.title = title;
  const section = document.createElement("section");
  const header = document.createElement("header");
  // Removing the frame is enough to close the app: its page then says goodbye to the agent.
  header.append(
    title,
    button("Close", () => {
      section.remove();
    }),
  );
  section.append(header, frame);
  framesElement.append(section);
  return frame.contentWindow;
}

function closeWindow(window: Window): void {
  const frame = [...document.querySelectorAll("iframe")].find(
    ({ contentWindow }) => contentWindow === window,
  );
  if (frame) {
    frame.closest("section")?.remove();
  } else {
    window.close();
  }
}

const apps = await loadDirectory(
  new URLSearchParams(location.search).get("directory") ?? "/directory.json",
);
new BrowserHost(window, {
  apps,
  openWindow: openFrame,
  closeWindow,
  channelSelectorUrl: new URL("/channel-selector.html", location.href).href,
  intentResolverUrl: new URL("/intent-resolver.html", location.href).href,
});

for (const app of apps) {
  const item = document.createElement("li");
  const name = document.createElement("strong");
  name.textContent = app.title ?? app.appId;
  item.append(
    name,
    button("Frame", () => {
      openFrame(app);
    }),
    " ",
    button("Window", () => {
      window.open(urlOf(app), "_blank", "popup,width=600,height=400");
    }),
  );
  appsElement.append(item);
}
