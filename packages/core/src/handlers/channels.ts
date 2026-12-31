import { ChannelError } from "@finos/fdc3-standard";
import { isContext } from "../channels.ts";
import type {
  Channels,
  ContextListener,
  PrivateChannelEventType,
  StoredContext,
} from "../channels.ts";
import type { AppInstance, InstanceRegistry } from "../instances.ts";
import type { Launches } from "../launches.ts";
import type { Metadata } from "../metadata.ts";
import type { RequestHandlers } from "./handler.ts";
import { isTypeList } from "./validation.ts";

type ChannelRequestType =
  | "getUserChannelsRequest"
  | "getCurrentChannelRequest"
  | "joinUserChannelRequest"
  | "leaveCurrentChannelRequest"
  | "getOrCreateChannelRequest"
  | "addContextListenerRequest"
  | "contextListenerUnsubscribeRequest"
  | "broadcastRequest"
  | "getCurrentContextRequest"
  | "clearContextRequest"
  | "addEventListenerRequest"
  | "eventListenerUnsubscribeRequest"
  | "createPrivateChannelRequest"
  | "privateChannelAddEventListenerRequest"
  | "privateChannelUnsubscribeEventListenerRequest"
  | "privateChannelDisconnectRequest";

const PRIVATE_CHANNEL_EVENTS: ReadonlySet<PrivateChannelEventType> = new Set([
  "addContextListener",
  "unsubscribe",
  "disconnect",
]);

/** Handles channels, and the context and events that go through them. */
export class ChannelHandlers {
  readonly #channels: Channels;
  readonly #instances: InstanceRegistry;
  readonly #launches: Launches;
  readonly #metadata: Metadata;

  constructor(options: {
    channels: Channels;
    instances: InstanceRegistry;
    launches: Launches;
    metadata: Metadata;
  }) {
    this.#channels = options.channels;
    this.#instances = options.instances;
    this.#launches = options.launches;
    this.#metadata = options.metadata;
  }

  readonly handlers: RequestHandlers<ChannelRequestType> = {
    getUserChannelsRequest: (instance, request) => {
      return instance.send({
        type: "getUserChannelsResponse",
        meta: this.#metadata.response(instance, request),
        payload: { userChannels: this.#channels.userChannels() },
      });
    },
    getCurrentChannelRequest: (instance, request) => {
      const channelId = this.#channels.currentChannelId(instance.instanceId);
      return instance.send({
        type: "getCurrentChannelResponse",
        meta: this.#metadata.response(instance, request),
        payload: { channel: channelId === null ? null : this.#channels.get(channelId)! },
      });
    },
    joinUserChannelRequest: (instance, request) => {
      // The app's own client fetches the channel's current context for its listeners
      // once the join succeeds, so the agent does not send it here.
      const joined = this.#changeMembership(instance, request.payload.channelId);
      return instance.send({
        type: "joinUserChannelResponse",
        meta: this.#metadata.response(instance, request),
        payload: joined ? {} : { error: ChannelError.NoChannelFound },
      });
    },
    leaveCurrentChannelRequest: (instance, request) => {
      this.#changeMembership(instance, null);
      return instance.send({
        type: "leaveCurrentChannelResponse",
        meta: this.#metadata.response(instance, request),
        payload: {},
      });
    },
    getOrCreateChannelRequest: (instance, request) => {
      const { channelId } = request.payload;
      const meta = this.#metadata.response(instance, request);
      if (typeof channelId !== "string" || channelId === "") {
        return instance.send({
          type: "getOrCreateChannelResponse",
          meta,
          payload: { error: ChannelError.CreationFailed },
        });
      }
      const channel = this.#channels.getOrCreateAppChannel(channelId);
      return instance.send({
        type: "getOrCreateChannelResponse",
        meta,
        payload: channel ? { channel } : { error: ChannelError.AccessDenied },
      });
    },
    addContextListenerRequest: (instance, request) => {
      const { channelId, contextType, contextTypes } = request.payload;
      const meta = this.#metadata.response(instance, request);
      const types = listenerContextTypes(contextType, contextTypes);
      if (types === undefined) {
        return instance.send({
          type: "addContextListenerResponse",
          meta,
          payload: { error: ChannelError.InvalidArguments },
        });
      }
      const error = channelId === null ? undefined : this.#accessError(instance, channelId);
      if (error) {
        return instance.send({ type: "addContextListenerResponse", meta, payload: { error } });
      }
      const listenerUUID = this.#metadata.uuid();
      const listener = { instanceId: instance.instanceId, channelId, contextTypes: types };
      this.#channels.addContextListener(listenerUUID, listener);
      instance.send({ type: "addContextListenerResponse", meta, payload: { listenerUUID } });
      this.#notifyListenerChange("addContextListener", listener);
      // The app may have been opened with a context, which waits for its listener.
      this.#launches.recheck(instance);
    },
    contextListenerUnsubscribeRequest: (instance, request) => {
      const removed = this.#channels.removeContextListener(
        instance.instanceId,
        request.payload.listenerUUID,
      );
      instance.send({
        type: "contextListenerUnsubscribeResponse",
        meta: this.#metadata.response(instance, request),
        payload: {},
      });
      if (removed) {
        this.#notifyListenerChange("unsubscribe", removed);
      }
    },
    broadcastRequest: (instance, request) => {
      const { channelId, context, metadata } = request.payload;
      const meta = this.#metadata.response(instance, request);
      const error =
        this.#accessError(instance, channelId) ??
        (isContext(context) ? undefined : ChannelError.MalformedContext);
      if (error) {
        return instance.send({ type: "broadcastResponse", meta, payload: { error } });
      }
      const stored = { context, metadata: this.#metadata.context(instance, metadata) };
      this.#channels.store(channelId, stored);
      instance.send({ type: "broadcastResponse", meta, payload: {} });
      for (const recipient of this.#channels.contextRecipients(channelId, context.type)) {
        if (recipient !== instance.instanceId) {
          this.#sendContext(this.#instances.get(recipient)!, channelId, stored);
        }
      }
    },
    getCurrentContextRequest: (instance, request) => {
      const { channelId, contextType } = request.payload;
      const meta = this.#metadata.response(instance, request);
      const error = this.#accessError(instance, channelId);
      if (error) {
        return instance.send({ type: "getCurrentContextResponse", meta, payload: { error } });
      }
      const stored = this.#channels.currentContext(channelId, contextType ?? null);
      return instance.send({
        type: "getCurrentContextResponse",
        meta,
        payload: stored ?? { context: null, metadata: null },
      });
    },
    clearContextRequest: (instance, request) => {
      const { channelId } = request.payload;
      const contextType = request.payload.contextType ?? null;
      const meta = this.#metadata.response(instance, request);
      const error = this.#accessError(instance, channelId);
      if (error) {
        return instance.send({ type: "clearContextResponse", meta, payload: { error } });
      }
      this.#channels.clear(channelId, contextType);
      instance.send({ type: "clearContextResponse", meta, payload: {} });
      for (const recipient of this.#channels.eventRecipients(channelId, "CONTEXT_CLEARED")) {
        if (recipient !== instance.instanceId) {
          this.#instances.get(recipient)!.send({
            type: "contextClearedEvent",
            meta: this.#metadata.event(),
            payload: { channelId, contextType },
          });
        }
      }
    },
    addEventListenerRequest: (instance, request) => {
      const { channelId, type } = request.payload;
      const meta = this.#metadata.response(instance, request);
      const error =
        type !== null && type !== "USER_CHANNEL_CHANGED" && type !== "CONTEXT_CLEARED"
          ? ChannelError.InvalidArguments
          : channelId !== null
            ? this.#accessError(instance, channelId)
            : undefined;
      if (error) {
        return instance.send({ type: "addEventListenerResponse", meta, payload: { error } });
      }
      const listenerUUID = this.#metadata.uuid();
      this.#channels.addEventListener(listenerUUID, {
        instanceId: instance.instanceId,
        channelId,
        type,
      });
      return instance.send({ type: "addEventListenerResponse", meta, payload: { listenerUUID } });
    },
    eventListenerUnsubscribeRequest: (instance, request) => {
      this.#channels.removeEventListener(instance.instanceId, request.payload.listenerUUID);
      return instance.send({
        type: "eventListenerUnsubscribeResponse",
        meta: this.#metadata.response(instance, request),
        payload: {},
      });
    },
    createPrivateChannelRequest: (instance, request) => {
      const channelId = this.#metadata.uuid();
      return instance.send({
        type: "createPrivateChannelResponse",
        meta: this.#metadata.response(instance, request),
        payload: {
          privateChannel: this.#channels.createPrivateChannel(channelId, instance.instanceId),
        },
      });
    },
    privateChannelAddEventListenerRequest: (instance, request) => {
      const { privateChannelId: channelId, listenerType: type } = request.payload;
      const meta = this.#metadata.response(instance, request);
      const error =
        type !== null && !PRIVATE_CHANNEL_EVENTS.has(type)
          ? ChannelError.InvalidArguments
          : this.#privateAccessError(instance, channelId);
      if (error) {
        return instance.send({
          type: "privateChannelAddEventListenerResponse",
          meta,
          payload: { error },
        });
      }
      const listenerUUID = this.#metadata.uuid();
      this.#channels.addPrivateEventListener(listenerUUID, {
        instanceId: instance.instanceId,
        channelId,
        type,
      });
      instance.send({
        type: "privateChannelAddEventListenerResponse",
        meta,
        payload: { listenerUUID },
      });
      if (type === null || type === "addContextListener") {
        // The spec requires events for context listeners added before this handler, so that
        // the app does not miss one. Events do not name the handler they are for, so any
        // other handler the app has for them is called again too.
        for (const listener of this.#channels.contextListenersOn(channelId)) {
          if (listener.instanceId !== instance.instanceId) {
            this.#sendListenerChange(instance, "addContextListener", channelId, listener);
          }
        }
      }
    },
    privateChannelUnsubscribeEventListenerRequest: (instance, request) => {
      this.#channels.removePrivateEventListener(instance.instanceId, request.payload.listenerUUID);
      return instance.send({
        type: "privateChannelUnsubscribeEventListenerResponse",
        meta: this.#metadata.response(instance, request),
        payload: {},
      });
    },
    privateChannelDisconnectRequest: (instance, request) => {
      const { channelId } = request.payload;
      const error = this.#privateAccessError(instance, channelId);
      if (!error) {
        // The spec requires these events to be sent before the response.
        this.#leavePrivateChannel(instance.instanceId, channelId);
      }
      return instance.send({
        type: "privateChannelDisconnectResponse",
        meta: this.#metadata.response(instance, request),
        payload: error ? { error } : {},
      });
    },
  };

  /**
   * Moves an instance to a User Channel, or out of its channel, for the host. Returns false
   * if there is no such User Channel.
   */
  moveInstance(instance: AppInstance, channelId: string | null): boolean {
    if (!this.#changeMembership(instance, channelId)) {
      return false;
    }
    this.#deliverCurrentContext(instance);
    return true;
  }

  /** Takes an instance that is gone out of its Private Channels, and tells the others there. */
  leavePrivateChannels(instanceId: string): void {
    for (const channelId of this.#channels.privateChannelIds(instanceId)) {
      this.#leavePrivateChannel(instanceId, channelId);
    }
  }

  /** Why an instance may not use a channel, or `undefined` if it may. */
  #accessError(instance: AppInstance, channelId: string): ChannelError | undefined {
    if (!this.#channels.get(channelId)) {
      return ChannelError.NoChannelFound;
    }
    return this.#channels.canAccess(channelId, instance.instanceId)
      ? undefined
      : ChannelError.AccessDenied;
  }

  /** As {@link #accessError}, for requests that only apply to Private Channels. */
  #privateAccessError(instance: AppInstance, channelId: string): ChannelError | undefined {
    return this.#channels.get(channelId)?.type === "private"
      ? this.#accessError(instance, channelId)
      : ChannelError.NoChannelFound;
  }

  /** Ends an instance's use of a Private Channel: first its listeners, then the instance. */
  #leavePrivateChannel(instanceId: string, channelId: string): void {
    for (const listener of this.#channels.leavePrivateChannel(channelId, instanceId)) {
      this.#notifyListenerChange("unsubscribe", listener);
    }
    for (const recipient of this.#channels.privateEventRecipients(channelId, "disconnect")) {
      this.#instances.get(recipient)!.send({
        type: "privateChannelOnDisconnectEvent",
        meta: this.#metadata.event(),
        payload: { privateChannelId: channelId },
      });
    }
  }

  /**
   * Tells the other participants of a Private Channel that a context listener was added or
   * removed there. Does nothing for listeners elsewhere, which no one can listen for.
   */
  #notifyListenerChange(type: "addContextListener" | "unsubscribe", listener: ContextListener) {
    const { channelId } = listener;
    if (channelId === null) {
      return;
    }
    for (const recipient of this.#channels.privateEventRecipients(channelId, type)) {
      if (recipient !== listener.instanceId) {
        this.#sendListenerChange(this.#instances.get(recipient)!, type, channelId, listener);
      }
    }
  }

  #sendListenerChange(
    recipient: AppInstance,
    type: "addContextListener" | "unsubscribe",
    channelId: string,
    { contextTypes }: ContextListener,
  ): void {
    recipient.send({
      type:
        type === "addContextListener"
          ? "privateChannelOnAddContextListenerEvent"
          : "privateChannelOnUnsubscribeEvent",
      meta: this.#metadata.event(),
      payload: {
        privateChannelId: channelId,
        // The schema takes one or the other. The reference client only reads contextType.
        ...(contextTypes !== null && contextTypes.length > 1
          ? { contextTypes: [...contextTypes] }
          : { contextType: contextTypes?.[0] ?? null }),
      },
    });
  }

  /**
   * Applies a User Channel membership change and, if the instance listens for it, sends
   * the channelChangedEvent. The spec requires that event to precede the response to
   * joinUserChannel, so callers respond after this returns.
   */
  #changeMembership(instance: AppInstance, channelId: string | null): boolean {
    if (channelId !== null && this.#channels.get(channelId)?.type !== "user") {
      return false;
    }
    if (this.#channels.currentChannelId(instance.instanceId) === channelId) {
      return true;
    }
    this.#channels.setMembership(instance.instanceId, channelId);
    if (this.#channels.hasAgentLevelEventListener(instance.instanceId, "USER_CHANNEL_CHANGED")) {
      instance.send({
        type: "channelChangedEvent",
        meta: this.#metadata.event(),
        // newChannelId is deprecated but still allowed; send both for older proxies.
        payload: { currentChannelId: channelId, newChannelId: channelId },
      });
    }
    return true;
  }

  /**
   * Sends an instance that the host moved to a User Channel the channel's current context
   * for its DesktopAgent-level listeners. (When the app joins by itself, its client fetches
   * the context instead; on a host-driven move it only learns of the new channel.) It sends
   * the most recent context if one of them takes
   * every type, and otherwise the current context of each type they listen for.
   */
  #deliverCurrentContext(instance: AppInstance): void {
    const channelId = this.#channels.currentChannelId(instance.instanceId);
    if (channelId === null) {
      return;
    }
    const types = this.#channels.agentLevelContextTypes(instance.instanceId);
    const contexts =
      types === null
        ? [this.#channels.currentContext(channelId, null)]
        : [...types].map((type) => this.#channels.currentContext(channelId, type));
    for (const stored of contexts) {
      if (stored) {
        this.#sendContext(instance, channelId, stored);
      }
    }
  }

  #sendContext(instance: AppInstance, channelId: string, stored: StoredContext): void {
    instance.send({
      type: "broadcastEvent",
      meta: this.#metadata.event(),
      payload: { channelId, context: stored.context, metadata: stored.metadata },
    });
  }
}

/**
 * The context types a new listener takes: `null` for every type, or `undefined` when the
 * request is invalid. Exactly one of `contextType` and `contextTypes` must be given, and
 * `contextTypes` must be a non-empty array of strings.
 */
function listenerContextTypes(
  contextType: string | null | undefined,
  contextTypes: Array<string> | undefined,
): ReadonlyArray<string> | null | undefined {
  if ((contextType === undefined) === (contextTypes === undefined)) {
    return undefined;
  }
  if (contextTypes === undefined) {
    if (contextType === null) {
      return null;
    }
    return typeof contextType === "string" ? [contextType] : undefined;
  }
  return isTypeList(contextTypes) ? contextTypes : undefined;
}
