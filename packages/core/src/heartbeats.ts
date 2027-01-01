import type { AppInstance } from "./instances.ts";

/** How many heartbeats in a row an instance may leave unanswered. */
const MAX_MISSED = 3;

interface Monitor {
  readonly instance: AppInstance;
  missed: number;
  /** For the next heartbeat, or `null` while the instance is unresponsive. */
  timer: Timer | null;
}

/**
 * Checks at an interval whether each connected instance still responds. One that does not may
 * have crashed, or may only be paused, so it counts as unresponsive until it sends something
 * again. Unanswered heartbeats are counted, rather than time, so that the computer going to
 * sleep does not make every app unresponsive.
 */
export class Heartbeats {
  readonly #intervalMs: number | null;
  readonly #send: (instance: AppInstance) => void;
  readonly #onChange: (instance: AppInstance, isResponsive: boolean) => void;
  readonly #monitors = new Map<string, Monitor>();

  constructor(options: {
    /** `null` turns heartbeats off. */
    intervalMs: number | null;
    /** Sends one heartbeat to an instance. */
    send: (instance: AppInstance) => void;
    /** Called when an instance stops responding, and when it responds again. */
    onChange: (instance: AppInstance, isResponsive: boolean) => void;
  }) {
    this.#intervalMs = options.intervalMs;
    this.#send = options.send;
    this.#onChange = options.onChange;
  }

  start(instance: AppInstance): void {
    if (this.#intervalMs !== null) {
      const monitor: Monitor = { instance, missed: 0, timer: null };
      this.#monitors.set(instance.instanceId, monitor);
      this.#schedule(monitor, this.#intervalMs);
    }
  }

  stop(instanceId: string): void {
    const timer = this.#monitors.get(instanceId)?.timer;
    if (timer) {
      clearTimeout(timer);
    }
    this.#monitors.delete(instanceId);
  }

  isResponsive(instanceId: string): boolean {
    return this.#monitors.get(instanceId)?.timer !== null;
  }

  /** Records a message from an instance. Any message shows that it responds. */
  alive(instanceId: string): void {
    const monitor = this.#monitors.get(instanceId);
    if (!monitor || this.#intervalMs === null) {
      return;
    }
    monitor.missed = 0;
    if (monitor.timer === null) {
      this.#schedule(monitor, this.#intervalMs);
      this.#onChange(monitor.instance, true);
    }
  }

  #schedule(monitor: Monitor, intervalMs: number): void {
    monitor.timer = setTimeout(() => {
      if (monitor.missed >= MAX_MISSED) {
        // No more heartbeats are needed: an app that was paused finds the earlier ones waiting.
        monitor.timer = null;
        this.#onChange(monitor.instance, false);
        return;
      }
      // Counts as missed until the instance sends something.
      monitor.missed += 1;
      this.#schedule(monitor, intervalMs);
      this.#send(monitor.instance);
    }, intervalMs);
  }
}
