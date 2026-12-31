import type { AppIntent, IntentChoice } from "./intents.ts";
import type { DACP } from "./messages.ts";

/** How many offers to remember per instance. An offer the user cancelled is never taken up. */
const MAX_OFFERS = 10;

interface Offer {
  context: string;
  appIntents: Array<AppIntent>;
}

/**
 * The options sent to apps whose client shows the intent resolver. The client answers by
 * raising the intent again for the app the user picked. When the user picked a new instance,
 * that request looks just like one that leaves the choice open, so without remembering what
 * was offered the agent would ask again, endlessly.
 */
export class Offers {
  readonly #byInstance = new Map<string, Array<Offer>>();

  /** Remembers the options sent to an instance. */
  add(instanceId: string, context: DACP.Context, appIntents: Array<AppIntent>): void {
    const offers = this.#byInstance.get(instanceId) ?? [];
    offers.push({ context: contextKey(context), appIntents });
    this.#byInstance.set(instanceId, offers.slice(-MAX_OFFERS));
  }

  /**
   * Whether a choice is one of the options offered to an instance for this context. The offer
   * it answers is forgotten, so that the next request like it is a new one.
   */
  take(instanceId: string, context: DACP.Context, choice: IntentChoice): boolean {
    const offers = this.#byInstance.get(instanceId) ?? [];
    const key = contextKey(context);
    const index = offers.findLastIndex(
      (offer) => offer.context === key && isOffered(offer.appIntents, choice),
    );
    if (index === -1) {
      return false;
    }
    offers.splice(index, 1);
    return true;
  }

  removeInstance(instanceId: string): void {
    this.#byInstance.delete(instanceId);
  }
}

/** Whether a choice is one of the options. */
export function isOffered(appIntents: Array<AppIntent>, choice: IntentChoice): boolean {
  return appIntents.some(
    ({ intent, apps }) =>
      intent.name === choice.intent &&
      apps.some((app) => app.appId === choice.appId && app.instanceId === choice.instanceId),
  );
}

function contextKey(context: DACP.Context): string {
  try {
    return JSON.stringify(context);
  } catch {
    // Not valid as a context, but an app can send it, for example with a circular reference.
    return context.type;
  }
}
