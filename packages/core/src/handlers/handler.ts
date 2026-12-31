import type { AppInstance } from "../instances.ts";
import type { DACP } from "../messages.ts";

export type RequestType = DACP.AppRequestMessage["type"];

/** Each request message, by its type. */
export type RequestsByType = {
  [T in RequestType]: Extract<DACP.AppRequestMessage, { type: T }>;
};

/**
 * Handlers for the request types `T`. A handler sends the response, and any events, itself.
 * Only the message's envelope has been checked, so it must check the payload it uses.
 */
export type RequestHandlers<T extends RequestType> = {
  readonly [K in T]: (instance: AppInstance, request: RequestsByType[K]) => void | Promise<void>;
};
