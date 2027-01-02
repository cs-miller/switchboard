import type { DirectoryApp } from "./directory/types.ts";

/**
 * Scores how well an app's claimed `identityUrl` matches a directory record, where 0 means
 * that it does not. The app is taken to be the record with the highest score, or the first
 * of those that share it.
 */
export type IdentityMatcher = (identityUrl: URL, app: DirectoryApp) => number;

/**
 * Matches as the FDC3 spec recommends: every part of the record's URL (origin, path, search
 * parameters and fragment) must be in the identity URL, which may have more search parameters
 * or a fragment of its own. The score counts the parts that match, so that of several records
 * on one page the most specific wins. A path matches with or without its trailing slash, and
 * a record without a path matches every page of its origin.
 */
export const matchUrlParts: IdentityMatcher = (identityUrl, app) => {
  const appUrl = app.type === "web" && "url" in app.details ? parseUrl(app.details.url) : undefined;
  if (!appUrl || appUrl.origin !== identityUrl.origin) {
    return 0;
  }
  let score = 1;

  const path = trimTrailingSlash(appUrl.pathname);
  if (path !== "") {
    if (path !== trimTrailingSlash(identityUrl.pathname)) {
      return 0;
    }
    score += 1;
  }

  if (appUrl.hash !== "") {
    if (appUrl.hash !== identityUrl.hash) {
      return 0;
    }
    score += 1;
  }

  for (const [name, value] of appUrl.searchParams) {
    if (!identityUrl.searchParams.getAll(name).includes(value)) {
      return 0;
    }
    score += 1;
  }
  return score;
};

function trimTrailingSlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

export function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}
