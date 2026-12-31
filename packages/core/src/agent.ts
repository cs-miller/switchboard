import { ChannelError, FDC3_VERSION, ResolveError, ResultError } from "@finos/fdc3-standard";
import type { ImplementationMetadata } from "@finos/fdc3-standard";
import { Channels, isContext, RECOMMENDED_USER_CHANNELS } from "./channels.ts";
import type { Channel, ContextMetadata, StoredContext } from "./channels.ts";
import { AppDirectory, toAppMetadata } from "./directory/directory.ts";
import type { DirectoryApp } from "./directory/types.ts";
import { matchOriginAndPath, parseUrl } from "./identity.ts";
import type { IdentityMatcher } from "./identity.ts";
import { InstanceRegistry } from "./instances.ts";
import type { AppInstance } from "./instances.ts";
import { Intents, runningHandlers } from "./intents.ts";
import type { AppIntent, IntentChoice, IntentResolver } from "./intents.ts";
import { isAppRequestMessage, notImplementedResponse } from "./messages.ts";
import type { DACP } from "./messages.ts";

export interface DesktopAgentOptions {
  /** App Directory records. Records whose `fdc3Version` excludes 3.0 are left out. */
  apps: Iterable<DirectoryApp>;
  provider?: string;
  providerVersion?: string;
  /** How an app's claimed identity URL is matched to a directory record. */
  identityMatcher?: IdentityMatcher;
  /** Called for each directory record that is left out, with the reason. */
  onExcludedApp?: (app: DirectoryApp, reason: string) => void;
  /** The User Channels apps can join. Defaults to the FDC3 recommended set. */
  userChannels?: Iterable<Channel>;
  /** Called with each message that is not a well-formed request. Such messages are ignored. */
  onInvalidMessage?: (instanceId: string, message: unknown) => void;
  /**
   * Picks who handles a raised intent when several running instances could. Without it, the
   * options go back to the app, whose client shows the intent resolver injected into it.
   */
  resolveIntent?: IntentResolver;
  uuid?: () => string;
  now?: () => Date;
}

export type ConnectResult =
  | DACP.WebConnectionProtocol5ValidateAppIdentitySuccessResponse
  | DACP.WebConnectionProtocol5ValidateAppIdentityFailedResponse;

/**
 * The environment-agnostic Desktop Agent. A host accepts connections (in a browser,
 * over the Web Connection Protocol), passes the identity request to {@link connect},
 * and then feeds each app's messages to {@link receive}.
 */
export class DesktopAgent {
  readonly directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #channels: Channels;
  readonly #intents: Intents;
  /** Delivered intents whose handler has not returned yet, by the intentEvent's eventUuid. */
  readonly #pendingResults = new Map<string, PendingResult>();
  readonly #provider: string;
  readonly #providerVersion: string | undefined;
  readonly #identityMatcher: IdentityMatcher;
  readonly #uuid: () => string;
  readonly #now: () => Date;
  readonly #onInvalidMessage: DesktopAgentOptions["onInvalidMessage"];
  readonly #resolveIntent: IntentResolver | undefined;

  constructor(options: DesktopAgentOptions) {
    this.directory = new AppDirectory(options.apps, {
      fdc3Version: FDC3_VERSION,
      onExcluded: options.onExcludedApp,
    });
    this.#provider = options.provider ?? "switchboard";
    this.#providerVersion = options.providerVersion;
    this.#identityMatcher = options.identityMatcher ?? matchOriginAndPath;
    this.#uuid = options.uuid ?? (() => crypto.randomUUID());
    this.#now = options.now ?? (() => new Date());
    this.#instances = new InstanceRegistry(this.#uuid);
    this.#intents = new Intents(this.directory, this.#instances);
    this.#onInvalidMessage = options.onInvalidMessage;
    this.#resolveIntent = options.resolveIntent;
    this.#channels = new Channels(options.userChannels ?? RECOMMENDED_USER_CHANNELS);
  }

  /**
   * Validates an app's identity (WCP4) and, if it is valid, registers a new instance
   * that receives messages through `send`.
   *
   * @param origin The origin the request actually came from, as the host observed it.
   */
  connect(
    request: DACP.WebConnectionProtocol4ValidateAppIdentity,
    origin: string,
    send: AppInstance["send"],
  ): ConnectResult {
    const meta = {
      connectionAttemptUuid: request.meta.connectionAttemptUuid,
      timestamp: this.#now(),
    };
    const fail = (message: string): ConnectResult => ({
      type: "WCP5ValidateAppIdentityFailedResponse",
      meta,
      payload: { message },
    });

    const { identityUrl, actualUrl, instanceId, instanceUuid } = request.payload;
    const identity = parseUrl(identityUrl);
    const actual = parseUrl(actualUrl);
    if (!identity || !actual) {
      return fail("identityUrl and actualUrl must be absolute URLs");
    }
    if (identity.origin !== origin || actual.origin !== origin) {
      return fail("identityUrl and actualUrl must have the origin the request came from");
    }
    const app = this.directory.all().find((record) => this.#identityMatcher(identity, record));
    if (!app) {
      return fail(`No app in the directory matches ${identityUrl}`);
    }

    const instance = this.#instances.add(app.appId, send, { instanceId, instanceUuid });
    return {
      type: "WCP5ValidateAppIdentityResponse",
      meta,
      payload: {
        appId: instance.appId,
        instanceId: instance.instanceId,
        instanceUuid: instance.instanceUuid,
        implementationMetadata: this.#implementationMetadata(app, instance.instanceId),
      },
    };
  }

  /** Forgets an instance, for example after WCP6Goodbye or when its window closes. */
  disconnect(instanceId: string): void {
    this.#instances.remove(instanceId);
    this.#channels.removeInstance(instanceId);
    this.#intents.removeInstance(instanceId);
    for (const [eventUuid, pending] of this.#pendingResults) {
      if (pending.handler.instanceId === instanceId) {
        this.#pendingResults.delete(eventUuid);
        this.#sendResult(pending, { error: ResultError.NoResultReturned });
      }
    }
  }

  /**
   * Moves an instance to a User Channel, or out of its channel when `channelId` is null,
   * as `fdc3.joinUserChannel` and `fdc3.leaveCurrentChannel` do. For hosts, such as a
   * channel selector UI. Returns false if there is no such instance or User Channel.
   */
  joinUserChannel(instanceId: string, channelId: string | null): boolean {
    const instance = this.#instances.get(instanceId);
    if (!instance || !this.#changeMembership(instance, channelId)) {
      return false;
    }
    this.#deliverCurrentContext(instance);
    return true;
  }

  /**
   * Handles one message from a connected instance, as received from the wire.
   * Responses and events go through the instances' `send`.
   */
  async receive(instanceId: string, request: unknown): Promise<void> {
    const instance = this.#instances.get(instanceId);
    if (!instance) {
      throw new Error(`No connected instance ${instanceId}`);
    }
    if (!isAppRequestMessage(request)) {
      this.#onInvalidMessage?.(instanceId, request);
      return;
    }

    switch (request.type) {
      case "getInfoRequest": {
        const app = this.directory.get(instance.appId)!;
        return instance.send({
          type: "getInfoResponse",
          meta: this.#responseMeta(instance, request),
          payload: {
            implementationMetadata: this.#implementationMetadata(app, instance.instanceId),
          },
        });
      }
      case "getAppMetadataRequest": {
        const { appId, instanceId: targetId } = request.payload.app;
        const app = this.directory.get(appId);
        const meta = this.#responseMeta(instance, request);
        if (!app) {
          return instance.send({
            type: "getAppMetadataResponse",
            meta,
            payload: { error: ResolveError.TargetAppUnavailable },
          });
        }
        if (targetId !== undefined && this.#instances.get(targetId)?.appId !== app.appId) {
          return instance.send({
            type: "getAppMetadataResponse",
            meta,
            payload: { error: ResolveError.TargetInstanceUnavailable },
          });
        }
        return instance.send({
          type: "getAppMetadataResponse",
          meta,
          payload: { appMetadata: toAppMetadata(app, targetId) },
        });
      }
      case "findInstancesRequest": {
        const app = this.directory.get(request.payload.app.appId);
        const instances = app ? this.#instances.ofApp(app.appId) : [];
        return instance.send({
          type: "findInstancesResponse",
          meta: this.#responseMeta(instance, request),
          payload: {
            appIdentifiers: instances.map(({ appId, instanceId }) => ({ appId, instanceId })),
          },
        });
      }
      case "getUserChannelsRequest":
        return instance.send({
          type: "getUserChannelsResponse",
          meta: this.#responseMeta(instance, request),
          payload: { userChannels: this.#channels.userChannels() },
        });
      case "getCurrentChannelRequest": {
        const channelId = this.#channels.currentChannelId(instance.instanceId);
        return instance.send({
          type: "getCurrentChannelResponse",
          meta: this.#responseMeta(instance, request),
          payload: { channel: channelId === null ? null : this.#channels.get(channelId)! },
        });
      }
      case "joinUserChannelRequest": {
        // The app's own client fetches the channel's current context for its listeners
        // once the join succeeds, so the agent does not send it here.
        const joined = this.#changeMembership(instance, request.payload.channelId);
        return instance.send({
          type: "joinUserChannelResponse",
          meta: this.#responseMeta(instance, request),
          payload: joined ? {} : { error: ChannelError.NoChannelFound },
        });
      }
      case "leaveCurrentChannelRequest":
        this.#changeMembership(instance, null);
        return instance.send({
          type: "leaveCurrentChannelResponse",
          meta: this.#responseMeta(instance, request),
          payload: {},
        });
      case "getOrCreateChannelRequest": {
        const { channelId } = request.payload;
        const meta = this.#responseMeta(instance, request);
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
      }
      case "addContextListenerRequest": {
        const { channelId, contextType, contextTypes } = request.payload;
        const meta = this.#responseMeta(instance, request);
        const types = listenerContextTypes(contextType, contextTypes);
        if (types === undefined) {
          return instance.send({
            type: "addContextListenerResponse",
            meta,
            payload: { error: ChannelError.InvalidArguments },
          });
        }
        if (channelId !== null && !this.#channels.get(channelId)) {
          return instance.send({
            type: "addContextListenerResponse",
            meta,
            payload: { error: ChannelError.NoChannelFound },
          });
        }
        const listenerUUID = this.#uuid();
        this.#channels.addContextListener(listenerUUID, {
          instanceId: instance.instanceId,
          channelId,
          contextTypes: types,
        });
        return instance.send({
          type: "addContextListenerResponse",
          meta,
          payload: { listenerUUID },
        });
      }
      case "contextListenerUnsubscribeRequest":
        this.#channels.removeContextListener(instance.instanceId, request.payload.listenerUUID);
        return instance.send({
          type: "contextListenerUnsubscribeResponse",
          meta: this.#responseMeta(instance, request),
          payload: {},
        });
      case "broadcastRequest": {
        const { channelId, context, metadata } = request.payload;
        const meta = this.#responseMeta(instance, request);
        const error = !this.#channels.get(channelId)
          ? ChannelError.NoChannelFound
          : !isContext(context)
            ? ChannelError.MalformedContext
            : undefined;
        if (error) {
          return instance.send({ type: "broadcastResponse", meta, payload: { error } });
        }
        const stored = { context, metadata: this.#contextMetadata(instance, metadata) };
        this.#channels.store(channelId, stored);
        instance.send({ type: "broadcastResponse", meta, payload: {} });
        for (const recipient of this.#channels.contextRecipients(channelId, context.type)) {
          if (recipient !== instance.instanceId) {
            this.#sendContext(this.#instances.get(recipient)!, channelId, stored);
          }
        }
        return;
      }
      case "getCurrentContextRequest": {
        const { channelId, contextType } = request.payload;
        const meta = this.#responseMeta(instance, request);
        if (!this.#channels.get(channelId)) {
          return instance.send({
            type: "getCurrentContextResponse",
            meta,
            payload: { error: ChannelError.NoChannelFound },
          });
        }
        const stored = this.#channels.currentContext(channelId, contextType ?? null);
        return instance.send({
          type: "getCurrentContextResponse",
          meta,
          payload: stored ?? { context: null, metadata: null },
        });
      }
      case "clearContextRequest": {
        const { channelId } = request.payload;
        const contextType = request.payload.contextType ?? null;
        const meta = this.#responseMeta(instance, request);
        if (!this.#channels.get(channelId)) {
          return instance.send({
            type: "clearContextResponse",
            meta,
            payload: { error: ChannelError.NoChannelFound },
          });
        }
        this.#channels.clear(channelId, contextType);
        instance.send({ type: "clearContextResponse", meta, payload: {} });
        for (const recipient of this.#channels.eventRecipients(channelId, "CONTEXT_CLEARED")) {
          if (recipient !== instance.instanceId) {
            this.#instances.get(recipient)!.send({
              type: "contextClearedEvent",
              meta: this.#eventMeta(),
              payload: { channelId, contextType },
            });
          }
        }
        return;
      }
      case "addEventListenerRequest": {
        const { channelId, type } = request.payload;
        const meta = this.#responseMeta(instance, request);
        const error =
          type !== null && type !== "USER_CHANNEL_CHANGED" && type !== "CONTEXT_CLEARED"
            ? ChannelError.InvalidArguments
            : channelId !== null && !this.#channels.get(channelId)
              ? ChannelError.NoChannelFound
              : undefined;
        if (error) {
          return instance.send({ type: "addEventListenerResponse", meta, payload: { error } });
        }
        const listenerUUID = this.#uuid();
        this.#channels.addEventListener(listenerUUID, {
          instanceId: instance.instanceId,
          channelId,
          type,
        });
        return instance.send({ type: "addEventListenerResponse", meta, payload: { listenerUUID } });
      }
      case "eventListenerUnsubscribeRequest":
        this.#channels.removeEventListener(instance.instanceId, request.payload.listenerUUID);
        return instance.send({
          type: "eventListenerUnsubscribeResponse",
          meta: this.#responseMeta(instance, request),
          payload: {},
        });
      case "findIntentRequest": {
        const { intent, context, resultType } = request.payload;
        const meta = this.#responseMeta(instance, request);
        const error =
          context !== undefined && !isContext(context)
            ? ResolveError.MalformedContext
            : !isName(intent) || (resultType !== undefined && !isName(resultType))
              ? ResolveError.InvalidArguments
              : undefined;
        if (error) {
          return instance.send({ type: "findIntentResponse", meta, payload: { error } });
        }
        const appIntent = this.#intents.find(intent, { contextType: context?.type, resultType });
        return instance.send({
          type: "findIntentResponse",
          meta,
          payload: appIntent ? { appIntent } : { error: ResolveError.NoAppsFound },
        });
      }
      case "findIntentsByContextRequest": {
        const { context, resultType } = request.payload;
        const meta = this.#responseMeta(instance, request);
        const error = !isContext(context)
          ? ResolveError.MalformedContext
          : resultType !== undefined && !isName(resultType)
            ? ResolveError.InvalidArguments
            : undefined;
        if (error) {
          return instance.send({ type: "findIntentsByContextResponse", meta, payload: { error } });
        }
        const appIntents = this.#intents.findAll({ contextType: context.type, resultType });
        return instance.send({
          type: "findIntentsByContextResponse",
          meta,
          payload: appIntents.length > 0 ? { appIntents } : { error: ResolveError.NoAppsFound },
        });
      }
      case "addIntentListenerRequest": {
        const { intent, contextTypes } = request.payload;
        const meta = this.#responseMeta(instance, request);
        if (!isName(intent) || (contextTypes !== undefined && !isTypeList(contextTypes))) {
          return instance.send({
            type: "addIntentListenerResponse",
            meta,
            payload: { error: ResolveError.InvalidArguments },
          });
        }
        const listenerUUID = this.#uuid();
        const added = this.#intents.addListener(listenerUUID, {
          instanceId: instance.instanceId,
          intent,
          contextTypes: contextTypes ?? null,
        });
        return instance.send({
          type: "addIntentListenerResponse",
          meta,
          payload: added ? { listenerUUID } : { error: ResolveError.IntentListenerConflict },
        });
      }
      case "intentListenerUnsubscribeRequest":
        this.#intents.removeListener(instance.instanceId, request.payload.listenerUUID);
        return instance.send({
          type: "intentListenerUnsubscribeResponse",
          meta: this.#responseMeta(instance, request),
          payload: {},
        });
      case "raiseIntentRequest": {
        const { intent } = request.payload;
        // Clients send fdc3.nothing for an omitted context; the spec asks the agent to as well.
        const context = request.payload.context ?? { type: "fdc3.nothing" };
        const outcome = await this.#raise(instance, request, context, () => {
          if (!isName(intent)) {
            return ResolveError.InvalidArguments;
          }
          const appIntent = this.#intents.find(intent, { contextType: context.type });
          return appIntent ? [appIntent] : [];
        });
        if (!outcome) {
          return;
        }
        return instance.send({
          type: "raiseIntentResponse",
          meta: this.#responseMeta(instance, request),
          payload: "appIntents" in outcome ? { appIntent: outcome.appIntents[0] } : outcome,
        });
      }
      case "raiseIntentForContextRequest": {
        const { context } = request.payload;
        const outcome = await this.#raise(instance, request, context, () =>
          this.#intents.findAll({ contextType: context.type }),
        );
        if (!outcome) {
          return;
        }
        return instance.send({
          type: "raiseIntentForContextResponse",
          meta: this.#responseMeta(instance, request),
          payload: outcome,
        });
      }
      case "intentResultRequest": {
        const { intentEventUuid, intentResult, metadata } = request.payload;
        const pending = this.#pendingResults.get(intentEventUuid);
        const meta = this.#responseMeta(instance, request);
        if (pending?.handler !== instance) {
          return instance.send({
            type: "intentResultResponse",
            meta,
            payload: { error: ResolveError.InvalidArguments },
          });
        }
        this.#pendingResults.delete(intentEventUuid);
        const result = this.#validResult(intentResult);
        instance.send({
          type: "intentResultResponse",
          meta,
          payload: result ? {} : { error: ResolveError.InvalidArguments },
        });
        if (!result) {
          return this.#sendResult(pending, { error: ResultError.NoResultReturned });
        }
        return this.#sendResult(pending, {
          intentResult: result,
          resultMetadata: this.#contextMetadata(instance, {
            // Only a context comes with metadata from the app, and the spec gives the agent's
            // traceId precedence over the handler's: the one the intent was delivered with.
            ...(result.context && metadata),
            traceId: pending.traceId,
          }),
        });
      }
      case "heartbeatAcknowledgementRequest":
        return;
      default:
        // Not implemented yet: answer with an error so the app does not wait for a timeout.
        return instance.send(
          notImplementedResponse(request, this.#responseMeta(instance, request)),
        );
    }
  }

  /**
   * Resolves a raised intent to one running instance and delivers it there. Returns the
   * resolution, the reason it failed, or the options when the app's client must pick one.
   * Returns `undefined` if the app that raised it disconnected in the meantime.
   *
   * @param find Finds the handlers for the intent, once the context is known to be valid.
   */
  async #raise(
    instance: AppInstance,
    request: DACP.RaiseIntentRequest | DACP.RaiseIntentForContextRequest,
    context: DACP.Context,
    find: () => Array<AppIntent> | ResolveError,
  ): Promise<RaiseOutcome | undefined> {
    const { app, newInstance, metadata } = request.payload;
    if (!isContext(context)) {
      return { error: ResolveError.MalformedContext };
    }
    if (
      (app !== undefined && !isAppIdentifier(app)) ||
      (newInstance !== undefined && typeof newInstance !== "boolean")
    ) {
      return { error: ResolveError.InvalidArguments };
    }
    const appId = app && this.directory.get(app.appId)?.appId;
    if (app && appId === undefined) {
      return { error: ResolveError.TargetAppUnavailable };
    }
    const instanceId = app?.instanceId;
    if (instanceId !== undefined && this.#instances.get(instanceId)?.appId !== appId) {
      return { error: ResolveError.TargetInstanceUnavailable };
    }

    const found = find();
    const options =
      typeof found === "string"
        ? found
        : runningHandlers(found, { appId, instanceId, newInstance });
    if (typeof options === "string") {
      return { error: options };
    }
    // The timestamp is when the intent was raised, so take it before asking the user.
    const contextMetadata = this.#contextMetadata(instance, metadata);
    const choice = await this.#choose(instance, context, options);
    // Asking the user takes time, in which either instance may have gone.
    if (this.#instances.get(instance.instanceId) !== instance) {
      return undefined;
    }
    if (typeof choice === "string") {
      return { error: choice };
    }
    if (choice === undefined) {
      return { appIntents: options };
    }

    const target = this.#instances.get(choice.instanceId);
    const listening = this.#intents
      .find(choice.intent, { contextType: context.type })
      ?.apps.some((handler) => handler.instanceId === choice.instanceId);
    if (!target || !listening) {
      return { error: ResolveError.TargetInstanceUnavailable };
    }
    const meta = this.#eventMeta();
    this.#pendingResults.set(meta.eventUuid, {
      raiser: instance,
      request,
      handler: target,
      traceId: contextMetadata.traceId,
    });
    target.send({
      type: "intentEvent",
      meta,
      payload: {
        intent: choice.intent,
        context,
        metadata: contextMetadata,
        raiseIntentRequestUuid: request.meta.requestUuid,
      },
    });
    return {
      intentResolution: {
        intent: choice.intent,
        source: { appId: target.appId, instanceId: target.instanceId },
      },
    };
  }

  /**
   * Picks one of the options: the only one there is, or else the host's choice. Returns
   * `undefined` when there is a choice to make but the host does not make it.
   */
  async #choose(
    instance: AppInstance,
    context: DACP.Context,
    appIntents: Array<AppIntent>,
  ): Promise<IntentChoice | ResolveError | undefined> {
    const choices = appIntents.flatMap(({ intent, apps }) =>
      apps.map((app) => ({ intent: intent.name, instanceId: app.instanceId! })),
    );
    if (choices.length === 1) {
      return choices[0];
    }
    if (!this.#resolveIntent) {
      return undefined;
    }
    const source = { appId: instance.appId, instanceId: instance.instanceId };
    try {
      const picked = await this.#resolveIntent({ source, context, appIntents });
      if (picked === null) {
        return ResolveError.UserCancelled;
      }
      const offered = choices.find(
        ({ intent, instanceId }) => intent === picked.intent && instanceId === picked.instanceId,
      );
      return offered ?? ResolveError.ResolverUnavailable;
    } catch {
      return ResolveError.ResolverUnavailable;
    }
  }

  /**
   * The result an intent handler returned, or `undefined` if it is not valid: a context, a
   * channel this agent has, or neither for a handler that returned nothing.
   */
  #validResult(result: unknown): DACP.IntentResult | undefined {
    if (typeof result !== "object" || result === null) {
      return undefined;
    }
    const context = "context" in result ? result.context : undefined;
    const reference = "channel" in result ? result.channel : undefined;
    if (reference === undefined) {
      return context === undefined ? {} : isContext(context) ? { context } : undefined;
    }
    if (
      context !== undefined ||
      typeof reference !== "object" ||
      reference === null ||
      !("id" in reference) ||
      typeof reference.id !== "string"
    ) {
      return undefined;
    }
    // Send the agent's own record, not what the handler says about the channel.
    const channel = this.#channels.get(reference.id);
    return channel && { channel };
  }

  /** Sends an intent's result to the app that raised it, unless it has disconnected. */
  #sendResult(
    { raiser, request }: PendingResult,
    payload: DACP.RaiseIntentResultResponsePayload,
  ): void {
    if (this.#instances.get(raiser.instanceId) === raiser) {
      raiser.send({
        type: "raiseIntentResultResponse",
        meta: this.#responseMeta(raiser, request),
        payload,
      });
    }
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
        meta: this.#eventMeta(),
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
      meta: this.#eventMeta(),
      payload: { channelId, context: stored.context, metadata: stored.metadata },
    });
  }

  /**
   * The metadata delivered with a context. The agent sets `source` and `timestamp`
   * itself, keeps the app's `traceId` or generates one, and passes `signature`,
   * `antiReplay` and `custom` through untouched. Anything else the app sent is dropped.
   */
  #contextMetadata(
    instance: AppInstance,
    provided: DACP.AppProvidableContextMetadata | undefined,
  ): ContextMetadata {
    const traceId = provided?.traceId;
    return {
      source: { appId: instance.appId, instanceId: instance.instanceId },
      timestamp: this.#now(),
      traceId: typeof traceId === "string" && traceId !== "" ? traceId : this.#uuid(),
      ...(provided?.signature !== undefined && { signature: provided.signature }),
      ...(provided?.antiReplay !== undefined && { antiReplay: provided.antiReplay }),
      ...(provided?.custom !== undefined && { custom: provided.custom }),
    };
  }

  #eventMeta(): DACP.AgentEventMessageMeta {
    return { eventUuid: this.#uuid(), timestamp: this.#now() };
  }

  #responseMeta(instance: AppInstance, request: DACP.AppRequestMessage) {
    return {
      requestUuid: request.meta.requestUuid,
      responseUuid: this.#uuid(),
      timestamp: this.#now(),
      source: { appId: instance.appId, instanceId: instance.instanceId },
    };
  }

  #implementationMetadata(app: DirectoryApp, instanceId: string): ImplementationMetadata {
    return {
      fdc3Version: FDC3_VERSION,
      provider: this.#provider,
      ...(this.#providerVersion !== undefined && { providerVersion: this.#providerVersion }),
      optionalFeatures: {
        UserChannelMembershipAPIs: true,
        DesktopAgentBridging: false,
      },
      appMetadata: toAppMetadata(app, instanceId),
    };
  }
}

/** A delivered intent, waiting for its handler to return. */
interface PendingResult {
  raiser: AppInstance;
  request: DACP.RaiseIntentRequest | DACP.RaiseIntentForContextRequest;
  handler: AppInstance;
  /** The trace id the intent was delivered with. */
  traceId: string;
}

/** What came of raising an intent; `appIntents` holds the options when one must be picked. */
type RaiseOutcome =
  | { intentResolution: DACP.IntentResolution }
  | { appIntents: Array<AppIntent> }
  | { error: ResolveError };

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

/** Whether a value is a non-empty array of strings, as a listener's context types must be. */
function isTypeList(types: Array<string>): boolean {
  return (
    Array.isArray(types) && types.length > 0 && types.every((type) => typeof type === "string")
  );
}

/** Whether a value is a non-empty string, as an intent name or result type must be. */
function isName(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Whether a value identifies an app, or an instance of one. */
function isAppIdentifier(value: unknown): value is DACP.AppIdentifier {
  return (
    typeof value === "object" &&
    value !== null &&
    "appId" in value &&
    typeof value.appId === "string" &&
    (!("instanceId" in value) ||
      value.instanceId === undefined ||
      typeof value.instanceId === "string")
  );
}
