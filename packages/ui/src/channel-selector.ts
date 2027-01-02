import type { Channel } from "@switchboard/core";
import { createButton, createElement, createView } from "./dom.ts";

const CSS = `
  .selector {
    display: flex;
    justify-content: end;
    align-items: center;
    box-sizing: border-box;
    width: max-content;
    padding: 2px;
    border-radius: 18px;
    background: #fff;
    box-shadow: inset 0 0 0 1px #c6ccd5;
    font: 600 12px system-ui, sans-serif;
  }
  button {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    /* Room for the outline, as Safari can cut off what is drawn outside of the button. */
    border: 2px solid transparent;
    border-radius: 50%;
    background: #e4e8ee padding-box;
    font: inherit;
    color: #1c2530;
    cursor: pointer;
  }
  button:hover, button:focus-visible { outline: 2px solid #2463c9; outline-offset: -2px; }
  button[aria-pressed="true"] {
    box-shadow: inset 0 0 0 2px #1c2530, inset 0 0 0 4px #fff;
  }
  .channel { color: #fff; text-shadow: 0 0 2px #000, 0 0 2px #000; }
`;

/** A channel selector on the page. */
export interface ChannelSelectorView {
  readonly element: HTMLElement;
  /** Shows these channels, and which of them is selected. */
  update(channels: ReadonlyArray<Channel>, selected: string | null): void;
}

/**
 * Shows the User Channel an app is on as a round button, which opens a row of all channels
 * to pick from. The row has one button more, to leave the channel.
 *
 * @param onSelect Called with the channel picked, or `null` to leave the current one. The
 * view keeps showing the old channel until it is updated.
 * @param onResize Called when the row opens or closes, as its size changes.
 */
export function showChannelSelector(
  parent: Element,
  { onSelect, onResize }: { onSelect: (channelId: string | null) => void; onResize?: () => void },
): ChannelSelectorView {
  const { host, root } = createView(CSS);
  const selector = createElement("div", "selector");
  selector.setAttribute("role", "group");
  selector.setAttribute("aria-label", "User channel");
  root.append(selector);
  parent.append(host);

  let channels: ReadonlyArray<Channel> = [];
  let selected: string | null = null;
  let isOpen = false;

  const setOpen = (open: boolean) => {
    const hadFocus = root.activeElement !== null;
    isOpen = open;
    render();
    onResize?.();
    if (hadFocus) {
      (
        root.querySelector<HTMLElement>('[aria-pressed="true"]') ?? root.querySelector("button")
      )?.focus();
    }
  };
  const pick = (channelId: string | null) => {
    setOpen(false);
    if (channelId !== selected) {
      onSelect(channelId);
    }
  };
  selector.addEventListener("keydown", ({ key }) => {
    if (key === "Escape" && isOpen) {
      setOpen(false);
    }
  });

  function render(): void {
    if (!isOpen) {
      const current = channels.find(({ id }) => id === selected);
      const toggle = channelButton(current, () => {
        setOpen(true);
      });
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", `Change channel, now ${nameOf(current)}`);
      selector.replaceChildren(toggle);
      return;
    }
    selector.replaceChildren(
      ...[undefined, ...channels].map((channel) => {
        const button = channelButton(channel, () => {
          pick(channel?.id ?? null);
        });
        button.setAttribute("aria-label", nameOf(channel));
        button.setAttribute("aria-pressed", String((channel?.id ?? null) === selected));
        return button;
      }),
    );
  }

  render();
  return {
    element: host,
    update: (newChannels, newSelected) => {
      channels = newChannels;
      selected = newSelected;
      render();
    },
  };
}

function nameOf(channel: Channel | undefined): string {
  return channel ? (channel.displayMetadata?.name ?? channel.id) : "No channel";
}

function channelButton(channel: Channel | undefined, onClick: () => void): HTMLButtonElement {
  const button = createButton(
    channel ? "channel" : "",
    onClick,
    channel ? (channel.displayMetadata?.glyph ?? "") : "–",
  );
  button.title = nameOf(channel);
  button.style.backgroundColor = channel?.displayMetadata?.color ?? "";
  return button;
}
