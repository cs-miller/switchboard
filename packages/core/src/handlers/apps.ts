import { FDC3_VERSION, ResolveError } from "@finos/fdc3-standard";
import type { ImplementationMetadata } from "@finos/fdc3-standard";
import { toAppMetadata } from "../directory/directory.ts";
import type { AppDirectory } from "../directory/directory.ts";
import type { DirectoryApp } from "../directory/types.ts";
import type { InstanceRegistry } from "../instances.ts";
import type { Metadata } from "../metadata.ts";
import type { RequestHandlers } from "./handler.ts";

type AppRequestType = "getInfoRequest" | "getAppMetadataRequest" | "findInstancesRequest";

/** Answers requests about the agent, and about apps and their instances. */
export class AppHandlers {
  readonly #directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #metadata: Metadata;
  readonly #provider: string;
  readonly #providerVersion: string | undefined;

  constructor(options: {
    directory: AppDirectory;
    instances: InstanceRegistry;
    metadata: Metadata;
    provider: string;
    providerVersion: string | undefined;
  }) {
    this.#directory = options.directory;
    this.#instances = options.instances;
    this.#metadata = options.metadata;
    this.#provider = options.provider;
    this.#providerVersion = options.providerVersion;
  }

  readonly handlers: RequestHandlers<AppRequestType> = {
    getInfoRequest: (instance, request) => {
      const app = this.#directory.get(instance.appId)!;
      return instance.send({
        type: "getInfoResponse",
        meta: this.#metadata.response(instance, request),
        payload: {
          implementationMetadata: this.implementationMetadata(app, instance.instanceId),
        },
      });
    },
    getAppMetadataRequest: (instance, request) => {
      const { appId, instanceId: targetId } = request.payload.app;
      const app = this.#directory.get(appId);
      const meta = this.#metadata.response(instance, request);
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
    },
    findInstancesRequest: (instance, request) => {
      const app = this.#directory.get(request.payload.app.appId);
      const instances = app ? this.#instances.ofApp(app.appId) : [];
      return instance.send({
        type: "findInstancesResponse",
        meta: this.#metadata.response(instance, request),
        payload: {
          appIdentifiers: instances.map(({ appId, instanceId }) => ({ appId, instanceId })),
        },
      });
    },
  };

  /** Describes the agent to an instance of `app`. */
  implementationMetadata(app: DirectoryApp, instanceId: string): ImplementationMetadata {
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
