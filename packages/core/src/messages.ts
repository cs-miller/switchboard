import type { BrowserTypesCore as DACP } from "@finos/fdc3-schema";

export type { DACP };

/** Any message the Desktop Agent sends to a connected app. */
export type AgentMessage = DACP.AgentResponseMessage | DACP.AgentEventMessage;

/**
 * An error response to a request the agent does not handle yet.
 * Temporary: it goes away once every request type has a handler.
 */
export function notImplementedResponse(
  request: DACP.AppRequestMessage,
  meta: DACP.AgentResponseMessageMeta,
): AgentMessage {
  const response = {
    type: request.type.replace(/Request$/, "Response"),
    meta,
    payload: { error: "MalformedMessage" },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the response type is derived from the request type, which TypeScript cannot follow through a string replace.
  return response as AgentMessage;
}

/** Every request type, typed so that TypeScript reports one missing from the list. */
const REQUEST_TYPES: Record<DACP.AppRequestMessage["type"], true> = {
  addContextListenerRequest: true,
  addEventListenerRequest: true,
  addIntentListenerRequest: true,
  broadcastRequest: true,
  clearContextRequest: true,
  closeRequest: true,
  contextListenerUnsubscribeRequest: true,
  createPrivateChannelRequest: true,
  eventListenerUnsubscribeRequest: true,
  findInstancesRequest: true,
  findIntentRequest: true,
  findIntentsByContextRequest: true,
  getAppMetadataRequest: true,
  getCurrentChannelRequest: true,
  getCurrentContextRequest: true,
  getInfoRequest: true,
  getOrCreateChannelRequest: true,
  getUserChannelsRequest: true,
  heartbeatAcknowledgementRequest: true,
  intentListenerUnsubscribeRequest: true,
  intentResultRequest: true,
  joinUserChannelRequest: true,
  leaveCurrentChannelRequest: true,
  openRequest: true,
  privateChannelAddEventListenerRequest: true,
  privateChannelDisconnectRequest: true,
  privateChannelUnsubscribeEventListenerRequest: true,
  raiseIntentForContextRequest: true,
  raiseIntentRequest: true,
};

/**
 * Checks a message's envelope: a known request `type`, a `meta` with a string
 * `requestUuid`, and an object `payload`. Payload fields are checked by each handler.
 */
export function isAppRequestMessage(value: unknown): value is DACP.AppRequestMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    Object.hasOwn(REQUEST_TYPES, value.type) &&
    "meta" in value &&
    typeof value.meta === "object" &&
    value.meta !== null &&
    "requestUuid" in value.meta &&
    typeof value.meta.requestUuid === "string" &&
    "payload" in value &&
    typeof value.payload === "object" &&
    value.payload !== null
  );
}
