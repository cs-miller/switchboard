import type { ContextMetadata } from "./channels.ts";
import type { AppInstance } from "./instances.ts";
import type { DACP } from "./messages.ts";

/** Creates the metadata of the agent's messages, and of the contexts it delivers. */
export class Metadata {
  readonly uuid: () => string;
  readonly #now: () => Date;

  constructor(uuid: () => string, now: () => Date) {
    this.uuid = uuid;
    this.#now = now;
  }

  /**
   * The metadata delivered with a context. The agent sets `source` and `timestamp`
   * itself, keeps the app's `traceId` or generates one, and passes `signature`,
   * `antiReplay` and `custom` through untouched. Anything else the app sent is dropped.
   */
  context(
    instance: AppInstance,
    provided: DACP.AppProvidableContextMetadata | undefined,
  ): ContextMetadata {
    const traceId = provided?.traceId;
    return {
      source: { appId: instance.appId, instanceId: instance.instanceId },
      timestamp: this.#now(),
      traceId: typeof traceId === "string" && traceId !== "" ? traceId : this.uuid(),
      ...(provided?.signature !== undefined && { signature: provided.signature }),
      ...(provided?.antiReplay !== undefined && { antiReplay: provided.antiReplay }),
      ...(provided?.custom !== undefined && { custom: provided.custom }),
    };
  }

  /** The `meta` of an event message. */
  event(): DACP.AgentEventMessageMeta {
    return { eventUuid: this.uuid(), timestamp: this.#now() };
  }

  /** The `meta` of a response to a request. */
  response(instance: AppInstance, request: DACP.AppRequestMessage) {
    return {
      requestUuid: request.meta.requestUuid,
      responseUuid: this.uuid(),
      timestamp: this.#now(),
      source: { appId: instance.appId, instanceId: instance.instanceId },
    };
  }
}
