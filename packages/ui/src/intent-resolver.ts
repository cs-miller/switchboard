import { NEW_INSTANCE_ID } from "@switchboard/core";
import type { AppIntent, IntentChoice, IntentChoiceRequest } from "@switchboard/core";
import { createButton, createElement, createView } from "./dom.ts";

export type IntentResolverRequest = Pick<IntentChoiceRequest, "appIntents" | "context">;

const CSS = `
  dialog {
    box-sizing: border-box;
    flex-direction: column;
    width: calc(100% - 24px);
    max-width: 380px;
    max-height: calc(100% - 24px);
    padding: 16px;
    overflow: auto;
    border: 0;
    border-radius: 8px;
    background: #fff;
    box-shadow: 0 8px 30px rgb(0 0 0 / 30%);
    font: 14px system-ui, sans-serif;
    color: #1c2530;
  }
  dialog[open] { display: flex; }
  dialog::backdrop { background: rgb(0 0 0 / 35%); }
  h2 { margin: 0 0 4px; font-size: 16px; }
  h3 { margin: 12px 0 4px; font-size: 13px; }
  p { margin: 0 0 8px; color: #5b6775; }
  .options { min-height: 88px; overflow: auto; }
  button {
    border: 1px solid #c6ccd5;
    border-radius: 6px;
    background: #fff;
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  button:hover, button:focus-visible { border-color: #2463c9; background: #eef4ff; }
  /* Inside the button, as the list of options cuts off what is drawn outside of it. */
  button:focus-visible { outline: 2px solid #2463c9; outline-offset: -2px; }
  .option {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    margin-top: 6px;
    padding: 8px 10px;
    text-align: start;
  }
  .detail { color: #5b6775; }
  .cancel { align-self: end; margin-top: 12px; padding: 6px 14px; }
`;

/**
 * Asks the user who should handle an intent, in a dialog that covers the page. Resolves to
 * the option picked, or to `null` if the user cancels.
 */
export async function showIntentResolver(
  parent: Element,
  { appIntents, context }: IntentResolverRequest,
): Promise<IntentChoice | null> {
  const { host, root } = createView(CSS);
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    let choice: IntentChoice | null = null;
    // Closing without a choice, as the Escape key does, cancels.
    dialog.addEventListener("close", () => {
      host.remove();
      resolve(choice);
    });

    const options = createElement("div", "options");
    for (const { intent, apps } of appIntents) {
      if (appIntents.length > 1) {
        options.append(createElement("h3", "", intent.name));
      }
      const details = describeInstances(apps);
      for (const [index, app] of apps.entries()) {
        options.append(
          createButton(
            "option",
            () => {
              choice = {
                intent: intent.name,
                appId: app.appId,
                instanceId: app.instanceId ?? NEW_INSTANCE_ID,
              };
              dialog.close();
            },
            createElement("span", "", app.title ?? app.appId),
            createElement("span", "detail", details[index]),
          ),
        );
      }
    }

    const title = createElement("h2", "", "Choose an app");
    title.id = "title";
    const only = appIntents.length === 1 ? appIntents[0] : undefined;
    dialog.append(
      title,
      createElement(
        "p",
        "",
        only ? `To handle ${only.intent.name} with ${context.type}` : `To handle ${context.type}`,
      ),
      options,
      createButton(
        "cancel",
        () => {
          dialog.close();
        },
        "Cancel",
      ),
    );
    dialog.setAttribute("aria-labelledby", title.id);

    root.append(dialog);
    parent.append(host);
    dialog.showModal();
  });
}

/** Says for each option whether it is a new or a running instance, numbering the latter. */
function describeInstances(apps: AppIntent["apps"]): Array<string> {
  const counts = new Map<string, number>();
  return apps.map(({ appId, instanceId }) => {
    if (instanceId === undefined) {
      return "Open new";
    }
    const count = (counts.get(appId) ?? 0) + 1;
    counts.set(appId, count);
    return `Running (${count})`;
  });
}
