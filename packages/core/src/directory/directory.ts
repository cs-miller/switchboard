import type { AppMetadata } from "@finos/fdc3-standard";
import { satisfiesFdc3Version } from "./fdc3-version.ts";
import type { DirectoryApp } from "./types.ts";

export interface AppDirectoryOptions {
  /** The FDC3 version the agent provides. Apps whose `fdc3Version` range excludes it are left out. */
  fdc3Version: string;
  /** Called for each record that is left out, with the reason. */
  onExcluded?: (app: DirectoryApp, reason: string) => void;
}

/** The applications the Desktop Agent knows about, indexed by appId. */
export class AppDirectory {
  readonly #apps = new Map<string, DirectoryApp>();

  constructor(apps: Iterable<DirectoryApp>, { fdc3Version, onExcluded }: AppDirectoryOptions) {
    for (const app of apps) {
      if (this.#apps.has(app.appId)) {
        throw new Error(`Duplicate appId in App Directory: ${app.appId}`);
      }
      if (app.fdc3Version !== undefined) {
        const supported = satisfiesFdc3Version(app.fdc3Version, fdc3Version);
        if (supported === undefined) {
          onExcluded?.(app, `invalid fdc3Version range "${app.fdc3Version}"`);
          continue;
        }
        if (!supported) {
          onExcluded?.(app, `fdc3Version "${app.fdc3Version}" excludes ${fdc3Version}`);
          continue;
        }
      }
      this.#apps.set(app.appId, app);
    }
  }

  /**
   * Looks up an app by appId. An appId may be fully qualified (`app@appd.example.com`);
   * when no record has the qualified id, the part before the last `@` is tried, since the
   * App Directory overview says `app1@appd.foo.com` is represented as `app1` in its directory.
   */
  get(appId: string): DirectoryApp | undefined {
    const exact = this.#apps.get(appId);
    if (exact) {
      return exact;
    }
    const at = appId.lastIndexOf("@");
    return at > 0 ? this.#apps.get(appId.slice(0, at)) : undefined;
  }

  all(): Array<DirectoryApp> {
    return [...this.#apps.values()];
  }
}

/** The `AppMetadata` the API returns for a directory record, optionally for one instance. */
export function toAppMetadata(app: DirectoryApp, instanceId?: string): AppMetadata {
  return {
    appId: app.appId,
    ...(instanceId !== undefined && { instanceId }),
    title: app.title,
    ...(app.version !== undefined && { version: app.version }),
    ...(app.tooltip !== undefined && { tooltip: app.tooltip }),
    ...(app.description !== undefined && { description: app.description }),
    ...(app.icons !== undefined && { icons: app.icons }),
    ...(app.screenshots !== undefined && { screenshots: app.screenshots }),
  };
}
