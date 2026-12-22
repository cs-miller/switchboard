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
