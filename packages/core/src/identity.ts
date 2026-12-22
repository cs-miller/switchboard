import type { DirectoryApp } from "./directory/types.ts";

/**
 * Decides whether an app's claimed `identityUrl` belongs to a directory record.
 * The default compares origin and path, ignoring query and fragment.
 */
export type IdentityMatcher = (identityUrl: URL, app: DirectoryApp) => boolean;

export const matchOriginAndPath: IdentityMatcher = (identityUrl, app) => {
  if (app.type !== "web" || !("url" in app.details)) {
    return false;
  }
  const appUrl = parseUrl(app.details.url);
  return (
    appUrl !== undefined &&
    appUrl.origin === identityUrl.origin &&
    appUrl.pathname === identityUrl.pathname
  );
};

export function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}
