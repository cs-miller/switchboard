/**
 * Runs the UIs in frames that `getAgent()` adds to an app's page. The pages for these frames
 * belong to the platform, which gives their URLs to the agent's host. Each only has to call
 * one of these functions.
 */
import type { DACP } from "@switchboard/core";
import { showChannelSelector } from "./channel-selector.ts";
import { showIntentResolver } from "./intent-resolver.ts";

type FrameStyle = DACP.Fdc3UserInterfaceHelloPayload["initialCSS"];

/** On top of anything in the app's page. */
const Z_INDEX = "2147483647";

// The client removes each property that a style leaves out, `position` included.
const CLOSED: FrameStyle = { position: "fixed", width: "0", height: "0" };
const FULL_PAGE: FrameStyle = {
  position: "fixed",
  top: "0",
  left: "0",
  width: "100%",
  height: "100%",
  zIndex: Z_INDEX,
};

/** Runs the intent resolver. Its frame covers the app's page while there is a choice to make. */
export function runIntentResolver(): void {
  const { port, restyle } = connectToApp("Switchboard intent resolver", CLOSED);
  port.addEventListener("message", ({ data }: MessageEvent<DACP.Fdc3UserInterfaceMessage>) => {
    if (isMessage<DACP.Fdc3UserInterfaceResolve>(data, "Fdc3UserInterfaceResolve")) {
      void resolve(data.payload);
    }
  });
  port.start();

  async function resolve(request: DACP.Fdc3UserInterfaceResolvePayload): Promise<void> {
    restyle(FULL_PAGE);
    const choice = await showIntentResolver(document.body, request);
    restyle(CLOSED);
    const answer: DACP.Fdc3UserInterfaceResolveAction = {
      type: "Fdc3UserInterfaceResolveAction",
      payload: choice
        ? {
            action: "click",
            intent: choice.intent,
            appIdentifier: {
              appId: choice.appId,
              ...(choice.instanceId !== undefined && { instanceId: choice.instanceId }),
            },
          }
        : { action: "cancel" },
    };
    port.postMessage(answer);
  }
}

/** Runs the channel selector, in the bottom right corner of the app's page. */
export function runChannelSelector(): void {
  document.body.style.margin = "0";
  document.body.style.overflow = "hidden";
  const { port, restyle } = connectToApp("Switchboard channel selector", CLOSED);
  const selector = showChannelSelector(document.body, {
    onSelect: (selected) => {
      const message: DACP.Fdc3UserInterfaceChannelSelected = {
        type: "Fdc3UserInterfaceChannelSelected",
        payload: { selected },
      };
      port.postMessage(message);
    },
    onResize: fitFrame,
  });
  port.addEventListener("message", ({ data }: MessageEvent<DACP.Fdc3UserInterfaceMessage>) => {
    if (isMessage<DACP.Fdc3UserInterfaceChannels>(data, "Fdc3UserInterfaceChannels")) {
      selector.update(data.payload.userChannels, data.payload.selected);
      fitFrame();
    }
  });
  port.start();

  function fitFrame(): void {
    const { width, height } =
      selector.element.shadowRoot!.firstElementChild!.getBoundingClientRect();
    restyle({
      position: "fixed",
      right: "8px",
      bottom: "8px",
      width: `${Math.ceil(width)}px`,
      height: `${Math.ceil(height)}px`,
      maxWidth: "calc(100% - 16px)",
      zIndex: Z_INDEX,
    });
  }
}

/** Gives the app's page a port to this frame, and returns the other end of it. */
function connectToApp(implementationDetails: string, initialCSS: FrameStyle) {
  const { port1: port, port2 } = new MessageChannel();
  const hello: DACP.Fdc3UserInterfaceHello = {
    type: "Fdc3UserInterfaceHello",
    payload: { implementationDetails, initialCSS },
  };
  // The app can be on any origin. It learns nothing from this that it does not know.
  window.parent.postMessage(hello, { targetOrigin: "*", transfer: [port2] });
  port.addEventListener("message", ({ data }: MessageEvent<DACP.Fdc3UserInterfaceMessage>) => {
    if (data.type === "Fdc3UserInterfaceHandshake") {
      // Lets tests wait for this, as the client loses requests it makes before.
      document.body.dataset["connected"] = "";
    }
  });
  return {
    port,
    restyle: (updatedCSS: FrameStyle) => {
      const message: DACP.Fdc3UserInterfaceRestyle = {
        type: "Fdc3UserInterfaceRestyle",
        payload: { updatedCSS },
      };
      port.postMessage(message);
    },
  };
}

function isMessage<M extends { type: string }>(
  message: { type: string },
  type: M["type"],
): message is M {
  return message.type === type;
}
