/**
 * App Directory record types, generated from the FDC3 3.0 App Directory schema
 * (`schemas/appd.schema.json`, from https://fdc3.finos.org/schemas/3.0/appd.schema.json).
 * Run `pnpm run update:appd` to fetch the schema again and regenerate.
 */
import type { components } from "./appd.generated.ts";

type Schemas = components["schemas"];

/** An application record. FDC3 3.0 removed `name` and `customConfig` from it. */
export type DirectoryApp = Schemas["Application"];
export type LaunchDetails = Schemas["LaunchDetails"];
export type WebAppDetails = Schemas["WebAppDetails"];
export type NativeAppDetails = Schemas["NativeAppDetails"];
export type CitrixAppDetails = Schemas["CitrixAppDetails"];
export type OnlineNativeAppDetails = Schemas["OnlineNativeAppDetails"];
export type DirectoryIcon = Schemas["Icon"];
export type DirectoryScreenshot = Schemas["Screenshot"];
export type DirectoryIntent = Schemas["Intent"];
export type Interop = Schemas["Interop"];
