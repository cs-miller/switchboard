import { FDC3_VERSION, ResolveError } from "@finos/fdc3-standard";
import type { ImplementationMetadata } from "@finos/fdc3-standard";
import { AppDirectory, toAppMetadata } from "./directory/directory.ts";
import type { DirectoryApp } from "./directory/types.ts";
import { matchOriginAndPath, parseUrl } from "./identity.ts";
import type { IdentityMatcher } from "./identity.ts";
import { InstanceRegistry } from "./instances.ts";
import type { AppInstance } from "./instances.ts";
import { notImplementedResponse } from "./messages.ts";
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
  readonly #provider: string;
  readonly #providerVersion: string | undefined;
  readonly #identityMatcher: IdentityMatcher;
  readonly #uuid: () => string;
  readonly #now: () => Date;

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
  }

  /** Handles one request from a connected instance. Responses go through its `send`. */
  async receive(instanceId: string, request: DACP.AppRequestMessage): Promise<void> {
    const instance = this.#instances.get(instanceId);
    if (!instance) {
      throw new Error(`No connected instance ${instanceId}`);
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
      case "heartbeatAcknowledgementRequest":
        return;
      default:
        // Not implemented yet: answer with an error so the app does not wait for a timeout.
        return instance.send(
          notImplementedResponse(request, this.#responseMeta(instance, request)),
        );
    }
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
