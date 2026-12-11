import type { UserModel } from "@/lib/generated/prisma/models/User";
import { loadCardsOrNone } from "@/lib/engagement-cards";
import { getYourNasiha, recordWhatsNewVisit } from "@/lib/engagement-cards-server";
import { YourNasihaLoaded } from "@/components/your-nasiha/your-nasiha-loaded";

/**
 * Server half of What's New's Your Nasiha (§4.19). Rendered inside its own
 * <Suspense> so a slow card query never holds up the feed, and through
 * loadCardsOrNone so a failing one never breaks it either. Stamps the visit
 * (throttled) after reading the previous one, so "new since your last visit"
 * cards compare against the visit before this one.
 */
export async function YourNasihaCards({ user, showTile }: { user: UserModel; showTile: boolean }) {
  const { listCards, popupCard } = await loadCardsOrNone(async () =>
    getYourNasiha(user, await recordWhatsNewVisit(user)),
  );
  return <YourNasihaLoaded listCards={listCards} popupCard={popupCard} showTile={showTile} />;
}
