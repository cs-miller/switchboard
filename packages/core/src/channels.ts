import type { DACP } from "./messages.ts";

export type Channel = DACP.Channel;
export type Context = DACP.Context;
export type ContextMetadata = DACP.ContextMetadata;
export type FDC3EventType = DACP.FDC3EventType;

/** A context as a channel retains it, with the metadata it was broadcast with. */
export interface StoredContext {
  context: Context;
  metadata: ContextMetadata;
}

/**
 * The FDC3 recommended User Channel set, from the "Recommended User Channel Set"
 * section of the FDC3 3.0 API specification.
 */
export const RECOMMENDED_USER_CHANNELS: ReadonlyArray<Channel> = [
  ["1", "red"],
  ["2", "orange"],
  ["3", "yellow"],
  ["4", "green"],
  ["5", "cyan"],
  ["6", "blue"],
  ["7", "magenta"],
  ["8", "purple"],
].map(([n, color]) => ({
  id: `fdc3.channel.${n}`,
  type: "user",
  displayMetadata: { name: `Channel ${n}`, color, glyph: n },
}));

interface ChannelState {
  channel: Channel;
  contexts: Map<string, StoredContext>;
  /** The type of the most recent context, or undefined if there is none or it was cleared. */
  latest: string | undefined;
}

interface ContextListener {
  instanceId: string;
  /** `null` for a DesktopAgent-level listener, which follows the instance's user channel. */
  channelId: string | null;
  /** `null` listens for every context type. */
  contextTypes: ReadonlyArray<string> | null;
}

interface EventListener {
  instanceId: string;
  /** `null` for a DesktopAgent-level listener. */
  channelId: string | null;
  /** `null` listens for every event type. */
  type: FDC3EventType | null;
}

/**
 * Channel state and listener registrations. It knows nothing about messages:
 * the Desktop Agent turns requests into calls here and sends the resulting events.
 */
export class Channels {
  readonly #channels = new Map<string, ChannelState>();
  readonly #userChannelOrder: ReadonlyArray<string>;
  /** Each instance's current User Channel. */
  readonly #membership = new Map<string, string>();
  readonly #contextListeners = new Map<string, ContextListener>();
  readonly #eventListeners = new Map<string, EventListener>();

  constructor(userChannels: Iterable<Channel>) {
    const order: Array<string> = [];
    for (const channel of userChannels) {
      if (channel.type !== "user") {
        throw new Error(`User channel ${channel.id} must have type "user"`);
      }
      if (this.#channels.has(channel.id)) {
        throw new Error(`Duplicate user channel id: ${channel.id}`);
      }
      this.#channels.set(channel.id, { channel, contexts: new Map(), latest: undefined });
      order.push(channel.id);
    }
    this.#userChannelOrder = order;
  }

  get(channelId: string): Channel | undefined {
    return this.#channels.get(channelId)?.channel;
  }

  userChannels(): Array<Channel> {
    return this.#userChannelOrder.map((id) => this.#channels.get(id)!.channel);
  }

  /**
   * Returns the App Channel with this id, creating it if needed. Returns `undefined`
   * when the id belongs to a channel of another type, so App Channels cannot be used
   * to reach User or Private Channels.
   */
  getOrCreateAppChannel(channelId: string): Channel | undefined {
    const existing = this.#channels.get(channelId);
    if (existing) {
      return existing.channel.type === "app" ? existing.channel : undefined;
    }
    const channel: Channel = { id: channelId, type: "app" };
    this.#channels.set(channelId, { channel, contexts: new Map(), latest: undefined });
    return channel;
  }

  currentChannelId(instanceId: string): string | null {
    return this.#membership.get(instanceId) ?? null;
  }

  /** Sets an instance's User Channel membership; `null` leaves the current channel. */
  setMembership(instanceId: string, channelId: string | null): void {
    if (channelId === null) {
      this.#membership.delete(instanceId);
    } else {
      this.#membership.set(instanceId, channelId);
    }
  }

  store(channelId: string, stored: StoredContext): void {
    const state = this.#channels.get(channelId)!;
    state.contexts.set(stored.context.type, stored);
    state.latest = stored.context.type;
  }

  /** The current context of a type, or the most recent of any type when `contextType` is null. */
  currentContext(channelId: string, contextType: string | null): StoredContext | undefined {
    const state = this.#channels.get(channelId);
    const type = contextType ?? state?.latest;
    return type === undefined ? undefined : state?.contexts.get(type);
  }

  /**
   * Clears one context type, or every type when `contextType` is null. Clearing the
   * type of the most recent context also clears "most recent", so getCurrentContext()
   * without a type returns nothing until context is broadcast again.
   */
  clear(channelId: string, contextType: string | null): void {
    const state = this.#channels.get(channelId)!;
    if (contextType === null) {
      state.contexts.clear();
      state.latest = undefined;
      return;
    }
    state.contexts.delete(contextType);
    if (state.latest === contextType) {
      state.latest = undefined;
    }
  }

  addContextListener(listenerId: string, listener: ContextListener): void {
    this.#contextListeners.set(listenerId, listener);
  }

  /** Removes a listener the instance owns. Returns false if it has no such listener. */
  removeContextListener(instanceId: string, listenerId: string): boolean {
    if (this.#contextListeners.get(listenerId)?.instanceId !== instanceId) {
      return false;
    }
    return this.#contextListeners.delete(listenerId);
  }

  addEventListener(listenerId: string, listener: EventListener): void {
    this.#eventListeners.set(listenerId, listener);
  }

  removeEventListener(instanceId: string, listenerId: string): boolean {
    if (this.#eventListeners.get(listenerId)?.instanceId !== instanceId) {
      return false;
    }
    return this.#eventListeners.delete(listenerId);
  }

  /**
   * The instances with a context listener for `contextType` on `channelId`: listeners
   * on that channel, and DesktopAgent-level listeners of instances joined to it.
   */
  contextRecipients(channelId: string, contextType: string): Set<string> {
    const recipients = new Set<string>();
    for (const listener of this.#contextListeners.values()) {
      if (
        this.#listensOn(listener, channelId) &&
        (listener.contextTypes === null || listener.contextTypes.includes(contextType))
      ) {
        recipients.add(listener.instanceId);
      }
    }
    return recipients;
  }

  /**
   * The context types an instance's DesktopAgent-level listeners want, or `null`
   * when one of them listens for every type. Empty when it has none.
   */
  agentLevelContextTypes(instanceId: string): Set<string> | null {
    const types = new Set<string>();
    for (const listener of this.#contextListeners.values()) {
      if (listener.instanceId !== instanceId || listener.channelId !== null) {
        continue;
      }
      if (listener.contextTypes === null) {
        return null;
      }
      for (const type of listener.contextTypes) {
        types.add(type);
      }
    }
    return types;
  }

  /**
   * The instances with a listener for `type` events about `channelId`: listeners on
   * that channel, and DesktopAgent-level listeners of instances joined to it.
   */
  eventRecipients(channelId: string, type: FDC3EventType): Set<string> {
    const recipients = new Set<string>();
    for (const listener of this.#eventListeners.values()) {
      if (this.#listensOn(listener, channelId) && (listener.type ?? type) === type) {
        recipients.add(listener.instanceId);
      }
    }
    return recipients;
  }

  /** Whether an instance has a DesktopAgent-level listener for `type` events. */
  hasAgentLevelEventListener(instanceId: string, type: FDC3EventType): boolean {
    for (const listener of this.#eventListeners.values()) {
      if (
        listener.instanceId === instanceId &&
        listener.channelId === null &&
        (listener.type ?? type) === type
      ) {
        return true;
      }
    }
    return false;
  }

  /** Forgets an instance's membership and listeners, for example when it disconnects. */
  removeInstance(instanceId: string): void {
    this.#membership.delete(instanceId);
    for (const [id, listener] of this.#contextListeners) {
      if (listener.instanceId === instanceId) {
        this.#contextListeners.delete(id);
      }
    }
    for (const [id, listener] of this.#eventListeners) {
      if (listener.instanceId === instanceId) {
        this.#eventListeners.delete(id);
      }
    }
  }

  #listensOn(listener: ContextListener | EventListener, channelId: string): boolean {
    return listener.channelId === null
      ? this.#membership.get(listener.instanceId) === channelId
      : listener.channelId === channelId;
  }
}

/** Whether a value is a valid context: an object with a string `type`. */
export function isContext(value: unknown): value is Context {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "type" in value &&
    typeof value.type === "string"
  );
}
