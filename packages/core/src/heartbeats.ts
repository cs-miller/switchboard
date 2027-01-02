import type { AppInstance } from "./instances.ts";

/** How many heartbeats in a row an instance may leave unanswered. */
const MAX_MISSED = 3;

interface Monitor {
  missed: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Checks at an interval that each connected instance still responds. It counts unanswered
 * heartbeats rather than time, so that an app is not given up on because the computer slept.
 */
export class Heartbeats {
  readonly #intervalMs: number | null;
  readonly #send: (instance: AppInstance) => void;
  readonly #onUnresponsive: (instance: AppInstance) => void;
  readonly #monitors = new Map<string, Monitor>();

  constructor(options: {
    /** `null` turns heartbeats off. */
    intervalMs: number | null;
    /** Sends one heartbeat to an instance. */
    send: (instance: AppInstance) => void;
    /** Called once for an instance that stopped responding. It is not monitored anymore. */
    onUnresponsive: (instance: AppInstance) => void;
  }) {
    this.#intervalMs = options.intervalMs;
    this.#send = options.send;
    this.#onUnresponsive = options.onUnresponsive;
  }

  start(instance: AppInstance): void {
    this.#schedule(instance, 0);
  }

  stop(instanceId: string): void {
    const monitor = this.#monitors.get(instanceId);
    if (monitor) {
      clearTimeout(monitor.timer);
      this.#monitors.delete(instanceId);
    }
  }

  /** Records a message from an instance. Any message shows that it responds. */
  alive(instanceId: string): void {
    const monitor = this.#monitors.get(instanceId);
    if (monitor) {
      monitor.missed = 0;
    }
  }

  #schedule(instance: AppInstance, missed: number): void {
    if (this.#intervalMs === null) {
      return;
    }
    const timer = setTimeout(() => {
      this.#beat(instance, monitor.missed);
    }, this.#intervalMs);
    const monitor: Monitor = { missed, timer };
    this.#monitors.set(instance.instanceId, monitor);
  }

  #beat(instance: AppInstance, missed: number): void {
    if (missed >= MAX_MISSED) {
      this.stop(instance.instanceId);
      this.#onUnresponsive(instance);
      return;
    }
    // Counts as missed until the instance sends something.
    this.#schedule(instance, missed + 1);
    this.#send(instance);
  }
}
