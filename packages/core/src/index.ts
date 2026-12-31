/** The FDC3 Standard version this Desktop Agent implements. */
export { FDC3_VERSION } from "@finos/fdc3-standard";

export {
  Channels,
  isContext,
  RECOMMENDED_USER_CHANNELS,
  type Channel,
  type Context,
  type ContextMetadata,
  type StoredContext,
} from "./channels.ts";
export { DesktopAgent, type ConnectResult, type DesktopAgentOptions } from "./agent.ts";
export { AppDirectory, toAppMetadata, type AppDirectoryOptions } from "./directory/directory.ts";
export { satisfiesFdc3Version } from "./directory/fdc3-version.ts";
export type * from "./directory/types.ts";
export type { AppCloser } from "./handlers/lifecycle.ts";
export { matchOriginAndPath, type IdentityMatcher } from "./identity.ts";
export type { AppInstance } from "./instances.ts";
export { NEW_INSTANCE_ID } from "./intents.ts";
export type { AppIntent, IntentChoice, IntentChoiceRequest, IntentResolver } from "./intents.ts";
export type { AppLauncher } from "./launches.ts";
export type { AgentMessage, DACP } from "./messages.ts";
