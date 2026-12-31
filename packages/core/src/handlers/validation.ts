import type { DACP } from "../messages.ts";

/** Whether a value is a non-empty array of strings, as a listener's context types must be. */
export function isTypeList(types: Array<string>): boolean {
  return (
    Array.isArray(types) && types.length > 0 && types.every((type) => typeof type === "string")
  );
}

/** Whether a value is a non-empty string, as an intent name or result type must be. */
export function isName(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Whether a value identifies an app, or an instance of one. */
export function isAppIdentifier(value: unknown): value is DACP.AppIdentifier {
  return (
    typeof value === "object" &&
    value !== null &&
    "appId" in value &&
    typeof value.appId === "string" &&
    (!("instanceId" in value) ||
      value.instanceId === undefined ||
      typeof value.instanceId === "string")
  );
}
