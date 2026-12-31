import { ResolveError, ResultError } from "@finos/fdc3-standard";
import { isContext } from "../channels.ts";
import type { Channels } from "../channels.ts";
import type { AppDirectory } from "../directory/directory.ts";
import type { AppInstance, InstanceRegistry } from "../instances.ts";
import { intentOptions } from "../intents.ts";
import type { AppIntent, IntentChoice, IntentResolver, Intents } from "../intents.ts";
import type { Launches, LaunchFailure } from "../launches.ts";
import type { DACP } from "../messages.ts";
import type { Metadata } from "../metadata.ts";
import { isOffered, Offers } from "../offers.ts";
import type { RequestHandlers } from "./handler.ts";
import { isAppIdentifier, isName, isTypeList } from "./validation.ts";

type IntentRequestType =
  | "findIntentRequest"
  | "findIntentsByContextRequest"
  | "addIntentListenerRequest"
  | "intentListenerUnsubscribeRequest"
  | "raiseIntentRequest"
  | "raiseIntentForContextRequest"
  | "intentResultRequest";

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

const LAUNCH_ERRORS: Record<LaunchFailure, ResolveError> = {
  failed: ResolveError.TargetAppUnavailable,
  notConnected: ResolveError.IntentDeliveryFailed,
  notReady: ResolveError.IntentDeliveryFailed,
};

/** Handles finding, listening for and raising intents, and returning their results. */
export class IntentHandlers {
  readonly #directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #channels: Channels;
  readonly #intents: Intents;
  readonly #launches: Launches;
  readonly #metadata: Metadata;
  readonly #resolveIntent: IntentResolver | undefined;
  /** Delivered intents whose handler has not returned yet, by the intentEvent's eventUuid. */
  readonly #pendingResults = new Map<string, PendingResult>();
  readonly #offers = new Offers();

  constructor(options: {
    directory: AppDirectory;
    instances: InstanceRegistry;
    channels: Channels;
    intents: Intents;
    launches: Launches;
    metadata: Metadata;
    resolveIntent: IntentResolver | undefined;
  }) {
    this.#directory = options.directory;
    this.#instances = options.instances;
    this.#channels = options.channels;
    this.#intents = options.intents;
    this.#launches = options.launches;
    this.#metadata = options.metadata;
    this.#resolveIntent = options.resolveIntent;
  }

  readonly handlers: RequestHandlers<IntentRequestType> = {
    findIntentRequest: (instance, request) => {
      const { intent, context, resultType } = request.payload;
      const meta = this.#metadata.response(instance, request);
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
    },
    findIntentsByContextRequest: (instance, request) => {
      const { context, resultType } = request.payload;
      const meta = this.#metadata.response(instance, request);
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
    },
    addIntentListenerRequest: (instance, request) => {
      const { intent, contextTypes } = request.payload;
      const meta = this.#metadata.response(instance, request);
      if (!isName(intent) || (contextTypes !== undefined && !isTypeList(contextTypes))) {
        return instance.send({
          type: "addIntentListenerResponse",
          meta,
          payload: { error: ResolveError.InvalidArguments },
        });
      }
      const listenerUUID = this.#metadata.uuid();
      const added = this.#intents.addListener(listenerUUID, {
        instanceId: instance.instanceId,
        intent,
        contextTypes: contextTypes ?? null,
      });
      instance.send({
        type: "addIntentListenerResponse",
        meta,
        payload: added ? { listenerUUID } : { error: ResolveError.IntentListenerConflict },
      });
      // The app may have been launched for an intent, which waits for its listener.
      this.#launches.recheck(instance);
    },
    intentListenerUnsubscribeRequest: (instance, request) => {
      this.#intents.removeListener(instance.instanceId, request.payload.listenerUUID);
      return instance.send({
        type: "intentListenerUnsubscribeResponse",
        meta: this.#metadata.response(instance, request),
        payload: {},
      });
    },
    raiseIntentRequest: async (instance, request) => {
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
      // Resolving takes time, in which the app that raised the intent may have gone.
      if (!outcome || !this.#isConnected(instance)) {
        return;
      }
      return instance.send({
        type: "raiseIntentResponse",
        meta: this.#metadata.response(instance, request),
        payload: "appIntents" in outcome ? { appIntent: outcome.appIntents[0] } : outcome,
      });
    },
    raiseIntentForContextRequest: async (instance, request) => {
      const { context } = request.payload;
      const outcome = await this.#raise(instance, request, context, () =>
        this.#intents.findAll({ contextType: context.type }),
      );
      // Resolving takes time, in which the app that raised the intent may have gone.
      if (!outcome || !this.#isConnected(instance)) {
        return;
      }
      return instance.send({
        type: "raiseIntentForContextResponse",
        meta: this.#metadata.response(instance, request),
        payload: outcome,
      });
    },
    intentResultRequest: (instance, request) => {
      const { intentEventUuid, intentResult, metadata } = request.payload;
      const pending = this.#pendingResults.get(intentEventUuid);
      const meta = this.#metadata.response(instance, request);
      if (pending?.handler !== instance) {
        return instance.send({
          type: "intentResultResponse",
          meta,
          payload: { error: ResolveError.InvalidArguments },
        });
      }
      this.#pendingResults.delete(intentEventUuid);
      const result = this.#validResult(instance, intentResult);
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
        resultMetadata: this.#metadata.context(instance, {
          // Only a context comes with metadata from the app, and the spec gives the agent's
          // traceId precedence over the handler's: the one the intent was delivered with.
          ...(result.context && metadata),
          traceId: pending.traceId,
        }),
      });
    },
  };

  /**
   * Forgets the options offered to an instance that is gone, and tells the apps waiting for a
   * result from it that it will not come.
   */
  removeInstance(instanceId: string): void {
    this.#offers.removeInstance(instanceId);
    for (const [eventUuid, pending] of this.#pendingResults) {
      if (pending.handler.instanceId === instanceId) {
        this.#pendingResults.delete(eventUuid);
        this.#sendResult(pending, { error: ResultError.NoResultReturned });
      }
    }
  }

  /**
   * Resolves a raised intent to one instance, launching it if needed, and delivers the intent
   * there. Returns the resolution, the reason it failed, or the options when the app's client
   * must pick one. Returns `undefined` if the app that raised it disconnected before then.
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
    const appId = app && this.#directory.get(app.appId)?.appId;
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
        : intentOptions(found, { appId, instanceId, newInstance }, this.#launches.available);
    if (typeof options === "string") {
      return { error: options };
    }
    // The timestamp is when the intent was raised, so take it before asking the user.
    const contextMetadata = this.#metadata.context(instance, metadata);
    // After the user picks an option in the client's resolver, the client raises the intent
    // again for that option.
    const named =
      request.type === "raiseIntentRequest" && appId !== undefined
        ? { intent: request.payload.intent, appId, instanceId }
        : undefined;
    const isPicked =
      named !== undefined &&
      isOffered(options, named) &&
      this.#offers.take(instance.instanceId, context, named);
    const choice = isPicked ? named : await this.#choose(instance, context, options);
    // Asking the user takes time, in which either instance may have gone.
    if (this.#instances.get(instance.instanceId) !== instance) {
      return undefined;
    }
    if (typeof choice === "string") {
      return { error: choice };
    }
    if (choice === undefined) {
      this.#offers.add(instance.instanceId, context, options);
      return { appIntents: options };
    }

    const target = await this.#target(choice, context);
    if (typeof target === "string") {
      return { error: target };
    }
    // Deliver to a launched app even if the app that raised the intent has gone by now, as
    // the user would otherwise be left with an app that opened for nothing.
    const meta = this.#metadata.event();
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

  /** The instance to deliver a raised intent to, launched if the choice is a new one. */
  async #target(choice: IntentChoice, context: DACP.Context): Promise<AppInstance | ResolveError> {
    const canDeliver = ({ instanceId }: AppInstance) =>
      this.#intents.canDeliver(instanceId, choice.intent, context.type);
    if (choice.instanceId !== undefined) {
      const target = this.#instances.get(choice.instanceId);
      return target && canDeliver(target) ? target : ResolveError.TargetInstanceUnavailable;
    }
    const app = this.#directory.get(choice.appId);
    if (!app) {
      return ResolveError.TargetAppUnavailable;
    }
    const launched = await this.#launches.launch(app, canDeliver);
    if ("failure" in launched) {
      return LAUNCH_ERRORS[launched.failure];
    }
    return this.#isConnected(launched.instance)
      ? launched.instance
      : ResolveError.IntentDeliveryFailed;
  }

  #isConnected(instance: AppInstance): boolean {
    return this.#instances.get(instance.instanceId) === instance;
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
      apps.map((app) => ({
        intent: intent.name,
        appId: app.appId,
        instanceId: app.instanceId,
      })),
    );
    if (choices.length === 1) {
      return choices[0];
    }
    if (!this.#resolveIntent) {
      return undefined;
    }
    const source = { appId: instance.appId, instanceId: instance.instanceId };
    try {
      const choice = await this.#resolveIntent({ source, context, appIntents });
      if (choice === null) {
        return ResolveError.UserCancelled;
      }
      return isOffered(appIntents, choice) ? choice : ResolveError.ResolverUnavailable;
    } catch {
      return ResolveError.ResolverUnavailable;
    }
  }

  /**
   * The result an intent handler returned, or `undefined` if it is not valid: a context, a
   * channel the handler may use, or neither for a handler that returned nothing.
   */
  #validResult(handler: AppInstance, result: unknown): DACP.IntentResult | undefined {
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
    if (!this.#channels.canAccess(reference.id, handler.instanceId)) {
      return undefined;
    }
    // Send the agent's own record, not what the handler says about the channel.
    const channel = this.#channels.get(reference.id);
    return channel && { channel };
  }

  /**
   * Sends an intent's result to the app that raised it, unless it has disconnected. A
   * Private Channel in the result becomes available to that app.
   */
  #sendResult(
    { raiser, request }: PendingResult,
    payload: DACP.RaiseIntentResultResponsePayload,
  ): void {
    if (this.#instances.get(raiser.instanceId) === raiser) {
      const channel = payload.intentResult?.channel;
      if (channel) {
        this.#channels.addParticipant(channel.id, raiser.instanceId);
      }
      raiser.send({
        type: "raiseIntentResultResponse",
        meta: this.#metadata.response(raiser, request),
        payload,
      });
    }
  }
}
