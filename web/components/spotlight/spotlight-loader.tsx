import type { UserModel } from "@/lib/generated/prisma/models/User";
import { hasSpotlight, loadSpotlightOrNone } from "@/lib/spotlight";
import { getSpotlight } from "@/lib/spotlight-server";
import { SpotlightDeck } from "@/components/spotlight/spotlight-deck";

/**
 * Server half of What's New's Spotlight (§4.19). Rendered inside its own
 * <Suspense> so a slow card query never holds up the feed, and through
 * loadSpotlightOrNone so a failing one never breaks it either: the member
 * just gets no deck and no ✨ button.
 */
export async function SpotlightLoader({
  user,
  interestAreas,
  autoOpen,
}: {
  user: UserModel;
  interestAreas: string[];
  autoOpen: boolean;
}) {
  const data = await loadSpotlightOrNone(() => getSpotlight(user));
  // Nothing in either deck: no ✨ button and no deck.
  if (!hasSpotlight(data)) return null;
  return <SpotlightDeck data={data} interestAreas={interestAreas} autoOpen={autoOpen} />;
}
