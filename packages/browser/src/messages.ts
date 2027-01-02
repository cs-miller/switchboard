import type { DACP } from "@switchboard/core";

/**
 * Checks for the Web Connection Protocol messages an app sends. They check the fields that
 * are used here, as any page that can reach this window can send it anything.
 */

export function isHello(value: unknown): value is DACP.WebConnectionProtocol1Hello {
  return hasType(value, "WCP1Hello") && hasConnectionAttempt(value);
}

export function isIdentityRequest(
  value: unknown,
): value is DACP.WebConnectionProtocol4ValidateAppIdentity {
  return (
    hasType(value, "WCP4ValidateAppIdentity") &&
    hasConnectionAttempt(value) &&
    "payload" in value &&
    isObject(value.payload) &&
    "identityUrl" in value.payload &&
    typeof value.payload.identityUrl === "string" &&
    "actualUrl" in value.payload &&
    typeof value.payload.actualUrl === "string"
  );
}

export function isGoodbye(value: unknown): value is DACP.WebConnectionProtocol6Goodbye {
  return hasType(value, "WCP6Goodbye");
}

function hasConnectionAttempt(value: unknown): boolean {
  return (
    isObject(value) &&
    "meta" in value &&
    isObject(value.meta) &&
    "connectionAttemptUuid" in value.meta &&
    typeof value.meta.connectionAttemptUuid === "string"
  );
}

function hasType(value: unknown, type: string): value is object {
  return isObject(value) && "type" in value && value.type === type;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}
