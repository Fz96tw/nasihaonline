import type { UserModel } from "@/lib/generated/prisma/models/User";
import { loadSpotlightOrNone } from "@/lib/spotlight";
import { getSpotlight } from "@/lib/spotlight-server";
import { SpotlightDeck } from "@/components/spotlight/spotlight-deck";

/**
 * Server half of What's New's Spotlight (§4.19). Rendered inside its own
 * <Suspense> so a slow card query never holds up the feed, and through
 * loadSpotlightOrNone so a failing one never breaks it either: the member
 * just gets no deck.
 */
export async function SpotlightLoader({ user, interestAreas }: { user: UserModel; interestAreas: string[] }) {
  const data = await loadSpotlightOrNone(() => getSpotlight(user));
  if (data.cards.length === 0) return null;
  return <SpotlightDeck data={data} interestAreas={interestAreas} />;
}
