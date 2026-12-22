import type { AgentMessage } from "./messages.ts";

/** A connected application instance and the means to send it messages. */
export interface AppInstance {
  readonly appId: string;
  readonly instanceId: string;
  readonly instanceUuid: string;
  send(message: AgentMessage): void;
}

/** Tracks connected app instances and the instance ids issued to them. */
export class InstanceRegistry {
  readonly #connected = new Map<string, AppInstance>();
  /** Every instanceUuid issued, so a reloaded app can reclaim its instanceId. */
  readonly #issued = new Map<string, { appId: string; instanceId: string }>();
  readonly #uuid: () => string;

  constructor(uuid: () => string) {
    this.#uuid = uuid;
  }

  /**
   * Registers a connection for `appId`. When the app presents an instanceId and the
   * instanceUuid it was issued with, and that instance is not connected, it gets the same id.
   */
  add(
    appId: string,
    send: AppInstance["send"],
    previous?: { instanceId?: string; instanceUuid?: string },
  ): AppInstance {
    let instanceId: string | undefined;
    if (previous?.instanceId && previous.instanceUuid) {
      const issued = this.#issued.get(previous.instanceUuid);
      if (
        issued?.appId === appId &&
        issued.instanceId === previous.instanceId &&
        !this.#connected.has(issued.instanceId)
      ) {
        instanceId = issued.instanceId;
      }
    }
    instanceId ??= this.#uuid();
    const instanceUuid = this.#uuid();
    this.#issued.set(instanceUuid, { appId, instanceId });
    const instance: AppInstance = { appId, instanceId, instanceUuid, send };
    this.#connected.set(instanceId, instance);
    return instance;
  }

  get(instanceId: string): AppInstance | undefined {
    return this.#connected.get(instanceId);
  }

  remove(instanceId: string): AppInstance | undefined {
    const instance = this.#connected.get(instanceId);
    this.#connected.delete(instanceId);
    return instance;
  }

  ofApp(appId: string): Array<AppInstance> {
    return [...this.#connected.values()].filter((instance) => instance.appId === appId);
  }
}
