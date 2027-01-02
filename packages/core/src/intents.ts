import { ResolveError } from "@finos/fdc3-standard";
import { toAppMetadata } from "./directory/directory.ts";
import type { AppDirectory } from "./directory/directory.ts";
import type { DirectoryApp, DirectoryIntent } from "./directory/types.ts";
import type { InstanceRegistry } from "./instances.ts";
import type { DACP } from "./messages.ts";

export type AppIntent = DACP.AppIntent;

/**
 * The `instanceId` a resolver returns when the user picks a new instance of an app. A resolver
 * injected into an app answers the app's client, which raises the intent again for the app
 * and instance returned. Without this id, that request would look like one that leaves the
 * choice open, and the agent would ask the user again.
 */
export const NEW_INSTANCE_ID = "switchboard.new-instance";

interface IntentListener {
  instanceId: string;
  intent: string;
  /** `null` listens for every context type. */
  contextTypes: ReadonlyArray<string> | null;
}

/** What an app must support to be found. An absent field does not restrict the search. */
export interface IntentCriteria {
  contextType?: string | undefined;
  /** A context type, `channel` for any channel, or `channel<type>` for one carrying that type. */
  resultType?: string | undefined;
}

/** A raised intent that can be handled in more than one way. */
export interface IntentChoiceRequest {
  /** The instance that raised the intent. */
  source: DACP.AppIdentifier;
  context: DACP.Context;
  /**
   * The options: running instances, and apps without an `instanceId`, which stand for
   * launching a new instance. There are several intents only when the app called
   * `raiseIntentForContext`.
   */
  appIntents: Array<AppIntent>;
}

/** The option picked from an {@link IntentChoiceRequest}. */
export interface IntentChoice {
  intent: string;
  appId: string;
  /** Left out, or {@link NEW_INSTANCE_ID}, to launch a new instance of the app. */
  instanceId?: string | undefined;
}

/**
 * Picks who handles an ambiguous intent, usually by asking the user. Return `null` if the
 * user cancels. If it throws, the app is told that the resolver is unavailable.
 */
export type IntentResolver = (request: IntentChoiceRequest) => Promise<IntentChoice | null>;

/** What the app that raised an intent asked for. */
export interface IntentTarget {
  appId?: string | undefined;
  instanceId?: string | undefined;
  newInstance?: boolean | undefined;
}

/**
 * The intents apps can handle: those declared in the App Directory, and those running
 * instances have added listeners for. Like `Channels`, it knows nothing about messages.
 */
export class Intents {
  readonly #directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #listeners = new Map<string, IntentListener>();

  constructor(directory: AppDirectory, instances: InstanceRegistry) {
    this.#directory = directory;
    this.#instances = instances;
  }

  /**
   * Adds a listener. Returns false, adding nothing, if it conflicts with one the instance
   * already has for the intent: either takes every context type, or their types overlap.
   */
  addListener(listenerId: string, listener: IntentListener): boolean {
    for (const existing of this.#listeners.values()) {
      if (
        existing.instanceId === listener.instanceId &&
        existing.intent === listener.intent &&
        (existing.contextTypes === null ||
          listener.contextTypes === null ||
          existing.contextTypes.some((type) => listener.contextTypes!.includes(type)))
      ) {
        return false;
      }
    }
    this.#listeners.set(listenerId, listener);
    return true;
  }

  /** Removes a listener the instance owns. Returns false if it has no such listener. */
  removeListener(instanceId: string, listenerId: string): boolean {
    if (this.#listeners.get(listenerId)?.instanceId !== instanceId) {
      return false;
    }
    return this.#listeners.delete(listenerId);
  }

  /** Forgets an instance's listeners, for example when it disconnects. */
  removeInstance(instanceId: string): void {
    for (const [id, listener] of this.#listeners) {
      if (listener.instanceId === instanceId) {
        this.#listeners.delete(id);
      }
    }
  }

  /**
   * The apps and instances that can handle an intent, or `undefined` if there are none.
   * An app is listed when its directory record declares the intent, and each of its
   * running instances when it has a listener the intent could be delivered to. An
   * instance may listen for an intent its app does not declare; then only it is listed.
   */
  find(intent: string, criteria: IntentCriteria): AppIntent | undefined {
    const apps = this.#directory.all().flatMap((app) => this.#handlers(app, intent, criteria));
    if (apps.length === 0) {
      return undefined;
    }
    const displayName = this.#displayName(intent);
    return { intent: { name: intent, ...(displayName !== undefined && { displayName }) }, apps };
  }

  /**
   * The name the directory gives an intent for display. Each record that declares the intent
   * can give one, so the first is used. It is deprecated, but the conformance tests expect it.
   */
  #displayName(intent: string): string | undefined {
    return this.#directory
      .all()
      .map((app) => declaredIntent(app, intent)?.displayName)
      .find((displayName) => displayName !== undefined);
  }

  /** Every intent that {@link find} finds a handler for. */
  findAll(criteria: IntentCriteria): Array<AppIntent> {
    const names = new Set<string>();
    for (const app of this.#directory.all()) {
      for (const name of Object.keys(app.interop?.intents?.listensFor ?? {})) {
        names.add(name);
      }
    }
    for (const { intent } of this.#listeners.values()) {
      names.add(intent);
    }
    return [...names].flatMap((name) => this.find(name, criteria) ?? []);
  }

  /** Whether an instance has a listener that an intent with this context can go to. */
  canDeliver(instanceId: string, intent: string, contextType: string): boolean {
    const found = this.find(intent, { contextType });
    return found?.apps.some((app) => app.instanceId === instanceId) ?? false;
  }

  #handlers(
    app: DirectoryApp,
    intent: string,
    { contextType, resultType }: IntentCriteria,
  ): AppIntent["apps"] {
    const declared = declaredIntent(app, intent);
    if (resultType !== undefined && !returnsType(declared?.resultType, resultType)) {
      return [];
    }
    const declaresContext =
      declared !== undefined &&
      (contextType === undefined || declared.contexts.includes(contextType));
    const result = declared?.resultType !== undefined && { resultType: declared.resultType };

    const handlers: AppIntent["apps"] = [];
    if (declaresContext) {
      handlers.push({ ...toAppMetadata(app), ...result });
    }
    for (const { instanceId } of this.#instances.ofApp(app.appId)) {
      const canDeliver = this.#listenersOf(instanceId, intent).some(({ contextTypes }) =>
        // A listener for every type says nothing about which types the app supports, so the
        // app's declaration decides, if it has one.
        contextTypes === null
          ? declared === undefined || declaresContext
          : contextType === undefined || contextTypes.includes(contextType),
      );
      if (canDeliver) {
        handlers.push({ ...toAppMetadata(app, instanceId), ...result });
      }
    }
    return handlers;
  }

  #listenersOf(instanceId: string, intent: string): Array<IntentListener> {
    return [...this.#listeners.values()].filter(
      (listener) => listener.instanceId === instanceId && listener.intent === intent,
    );
  }
}

function declaredIntent(app: DirectoryApp, intent: string): DirectoryIntent | undefined {
  const listensFor = app.interop?.intents?.listensFor;
  // Intent names come from apps, so names such as "constructor" must not find inherited properties.
  return listensFor && Object.hasOwn(listensFor, intent) ? listensFor[intent] : undefined;
}

/** Whether a declared result type satisfies a requested one; `channel` accepts any channel. */
function returnsType(declared: string | undefined, requested: string): boolean {
  return (
    declared === requested ||
    (requested === "channel" && declared !== undefined && /^channel<.*>$/.test(declared))
  );
}

/**
 * Narrows the handlers found for a raised intent to the options for handling it, or gives the
 * error to report when there are none. An option without an `instanceId` is a new instance of
 * the app, and is only there if the host can launch apps.
 */
export function intentOptions(
  found: Array<AppIntent>,
  { appId, instanceId, newInstance }: IntentTarget,
  canLaunch: boolean,
): Array<AppIntent> | ResolveError {
  const matching = keepApps(found, (app) => appId === undefined || app.appId === appId);
  if (matching.length === 0) {
    return ResolveError.NoAppsFound;
  }
  if (newInstance === true) {
    // Launching must start a new instance even if the target names a running one.
    const launchable = keepApps(matching, (app) => app.instanceId === undefined);
    if (launchable.length === 0) {
      return ResolveError.TargetAppUnavailable;
    }
    return canLaunch ? launchable : ResolveError.ResolverUnavailable;
  }
  if (instanceId !== undefined) {
    const target = keepApps(matching, (app) => app.instanceId === instanceId);
    return target.length > 0 ? target : ResolveError.IntentDeliveryFailed;
  }
  if (newInstance === false) {
    const running = keepApps(matching, (app) => app.instanceId !== undefined);
    return running.length > 0 ? running : ResolveError.TargetInstanceUnavailable;
  }
  const options = keepApps(matching, (app) => canLaunch || app.instanceId !== undefined);
  return options.length > 0 ? options : ResolveError.ResolverUnavailable;
}

/** Filters each intent's apps, dropping the intents left with none. */
function keepApps(
  appIntents: Array<AppIntent>,
  keep: (app: AppIntent["apps"][number]) => boolean,
): Array<AppIntent> {
  return appIntents.flatMap(({ intent, apps }) => {
    const kept = apps.filter(keep);
    return kept.length > 0 ? [{ intent, apps: kept }] : [];
  });
}
