import { getAgent } from "@finos/fdc3";
import type { Context } from "@finos/fdc3";

/** The intents each app listens for, as the test platform's App Directory declares them. */
const INTENTS = new Map([
  ["chart", "ViewChart"],
  ["news", "ViewNews"],
]);

const title = document.querySelector("h1")!;
const channelSelect = document.querySelector("select")!;
const ticker = document.querySelector("input")!;

function log(text: string): void {
  const item = document.createElement("li");
  item.textContent = text;
  document.querySelector("#log")!.append(item);
}

/** Runs something that can fail, and logs how it ended. */
async function attempt(name: string, action: () => Promise<string | void>): Promise<void> {
  try {
    const result = await action();
    log(result === undefined ? name : `${name}: ${result}`);
  } catch (error) {
    log(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function instrument(): Context {
  return { type: "fdc3.instrument", id: { ticker: ticker.value } };
}

function describe(context: Context): string {
  return `${context.type} ${context.id?.["ticker"] ?? ""}`.trim();
}

async function start(): Promise<void> {
  const fdc3 = await getAgent();
  const { appMetadata } = await fdc3.getInfo();
  title.textContent = appMetadata.title ?? appMetadata.appId;
  document.querySelector("#instance")!.textContent = appMetadata.instanceId ?? "";

  channelSelect.append(new Option("none", ""));
  for (const channel of await fdc3.getUserChannels()) {
    channelSelect.append(new Option(channel.displayMetadata?.name ?? channel.id, channel.id));
  }
  channelSelect.value = (await fdc3.getCurrentChannel())?.id ?? "";
  channelSelect.addEventListener("change", () => {
    const { value } = channelSelect;
    void attempt(value === "" ? "Left channel" : `Joined ${value}`, async () =>
      value === "" ? fdc3.leaveCurrentChannel() : fdc3.joinUserChannel(value),
    );
  });

  const actions = {
    Broadcast: async () => fdc3.broadcast(instrument()),
    "Open chart": async () => (await fdc3.open({ appId: "chart" }, instrument())).instanceId,
    "Raise ViewChart": async () =>
      (await fdc3.raiseIntent("ViewChart", instrument())).source.instanceId,
    "Raise ViewNews": async () =>
      (await fdc3.raiseIntent("ViewNews", instrument())).source.instanceId,
    Close: async () => fdc3.close(),
  } satisfies Record<string, () => Promise<string | void>>;
  for (const [name, action] of Object.entries(actions)) {
    const button = document.createElement("button");
    button.textContent = name;
    button.addEventListener("click", () => {
      void attempt(name, action);
    });
    document.querySelector("#actions")!.append(button, " ");
  }

  const intent = INTENTS.get(appMetadata.appId);
  if (intent !== undefined) {
    await fdc3.addIntentListener(intent, (context) => {
      log(`Received intent ${intent}: ${describe(context)}`);
    });
  }
  await fdc3.addContextListener(null, (context) => {
    log(`Received context: ${describe(context)}`);
  });
  log("Ready");
}

try {
  await start();
} catch (error) {
  title.textContent = "Not connected";
  log(String(error));
}
