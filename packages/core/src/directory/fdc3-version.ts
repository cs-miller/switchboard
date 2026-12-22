import semver from "semver";

/**
 * The App Directory `fdc3Version` field is an npm-style range restricted to two-component
 * FDC3 versions, such as `2.2`, `<=2.3`, `~2.3`, `^2.2`, `>=2.2 <3.0`, `2.0 - 2.2` or
 * `2.2 || ^3.0`. semver alone also accepts forms such as `1.2.3`, so the range must first
 * match this pattern, copied verbatim from `BaseApplication.properties.fdc3Version.pattern`
 * in https://fdc3.finos.org/schemas/3.0/appd.schema.json.
 */
const FDC3_VERSION_RANGE =
  /^(?:(?:<=|>=|[<>=~^])[ \t]?\d+\.\d+|\d+\.\d+)(?:[ \t](?:-[ \t]\d+\.\d+|\|\|[ \t](?:(?:<=|>=|[<>=~^])[ \t]?\d+\.\d+|\d+\.\d+)|(?:(?:<=|>=|[<>=~^])[ \t]?\d+\.\d+|\d+\.\d+)))*$/;

/**
 * Reports whether `version` (for example `"3.0"`) satisfies `range`.
 * Returns `undefined` when `range` is not a valid FDC3 version range.
 */
export function satisfiesFdc3Version(range: string, version: string): boolean | undefined {
  const target = /^\d+\.\d+$/.test(version) ? semver.coerce(version) : null;
  if (!target) {
    throw new TypeError(`Not a two-component FDC3 version: ${version}`);
  }
  const valid = FDC3_VERSION_RANGE.test(range) ? semver.validRange(range) : null;
  return valid === null ? undefined : semver.satisfies(target, valid);
}
