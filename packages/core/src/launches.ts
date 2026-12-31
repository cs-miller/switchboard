import type { DirectoryApp } from "./directory/types.ts";
import type { AppInstance } from "./instances.ts";

/**
 * Starts a new instance of an app, for example by opening a window at its URL. The host must
 * pass `launchId` to `DesktopAgent.connect` when that instance connects, as this is how the
 * agent tells it apart from other instances. If this throws, the launch fails at once.
 */
export type AppLauncher = (app: DirectoryApp, launchId: string) => void | Promise<void>;

/**
 * How far a launch got before it failed: the app was not started or went away again
 * (`failed`), did not connect in time (`notConnected`), or connected but did not become ready
 * in time (`notReady`).
 */
export type LaunchFailure = "failed" | "notConnected" | "notReady";

export type LaunchResult = { instance: AppInstance } | { failure: LaunchFailure };

interface PendingLaunch {
  app: DirectoryApp;
  /** The launched instance, once it has connected. */
  instance: AppInstance | undefined;
  isReady: (instance: AppInstance) => boolean;
  settle: (result: LaunchResult) => void;
}

/**
 * Starts apps through the host, and waits for each to connect and get ready for what it was
 * launched for. Like `Channels`, it knows nothing about messages.
 */
export class Launches {
  readonly #launcher: AppLauncher | undefined;
  readonly #timeoutMs: number;
  readonly #uuid: () => string;
  readonly #pending = new Map<string, PendingLaunch>();

  constructor(options: {
    launcher: AppLauncher | undefined;
    timeoutMs: number;
    uuid: () => string;
  }) {
    this.#launcher = options.launcher;
    this.#timeoutMs = options.timeoutMs;
    this.#uuid = options.uuid;
  }

  /** Whether the host can launch apps. */
  get available(): boolean {
    return this.#launcher !== undefined;
  }

  /**
   * Launches an app and waits until it has connected and `isReady` accepts it. That is
   * checked when it connects and at each {@link recheck}. One timeout covers all of it.
   */
  async launch(
    app: DirectoryApp,
    isReady: (instance: AppInstance) => boolean,
  ): Promise<LaunchResult> {
    const launcher = this.#launcher;
    if (!launcher) {
      return { failure: "failed" };
    }
    const launchId = this.#uuid();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        launch.settle({ failure: launch.instance ? "notReady" : "notConnected" });
      }, this.#timeoutMs);
      const launch: PendingLaunch = {
        app,
        instance: undefined,
        isReady,
        settle: (result) => {
          clearTimeout(timer);
          this.#pending.delete(launchId);
          resolve(result);
        },
      };
      this.#pending.set(launchId, launch);
      const start = async () => launcher(app, launchId);
      start().catch(() => {
        launch.settle({ failure: "failed" });
      });
    });
  }

  /** The app a launch is still waiting for to connect. */
  awaitedApp(launchId: string): DirectoryApp | undefined {
    const launch = this.#pending.get(launchId);
    return launch?.instance ? undefined : launch?.app;
  }

  /** Records that the instance a launch was waiting for has connected. */
  connected(launchId: string, instance: AppInstance): void {
    const launch = this.#pending.get(launchId);
    if (launch) {
      launch.instance = instance;
      this.recheck(instance);
    }
  }

  /** Checks again whether an instance is ready, for example after it added a listener. */
  recheck(instance: AppInstance): void {
    for (const launch of this.#pending.values()) {
      if (launch.instance === instance && launch.isReady(instance)) {
        launch.settle({ instance });
      }
    }
  }

  /** Fails the launch of an instance that disconnected before it was ready. */
  removeInstance(instanceId: string): void {
    for (const launch of this.#pending.values()) {
      if (launch.instance?.instanceId === instanceId) {
        launch.settle({ failure: "failed" });
      }
    }
  }
}
