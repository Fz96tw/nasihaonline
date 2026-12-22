import type { UserModel } from "@/lib/generated/prisma/models/User";
import { loadNudgeOrNone } from "@/lib/spotlight";
import { getSpotlightNudge } from "@/lib/spotlight-server";
import { SpotlightNudge } from "@/components/spotlight/spotlight-nudge";
import { loadWrapPromptOrNone } from "@/lib/wrap";
import { getWrapPrompt } from "@/lib/wrap-server";

/**
 * Server half of the All feed's onboarding/launch card (§4.19, 1.14).
 * Rendered inside its own <Suspense> so a slow query never holds up the feed,
 * and through loadNudgeOrNone so a failing one never breaks it either: the
 * member just gets no card.
 */
export async function SpotlightNudgeLoader({ user, interestAreas }: { user: UserModel; interestAreas: string[] }) {
  // A due Nasiha Wrap row (§4.21) takes this slot; this card waits until it's dismissed or the wrap ends.
  if (await loadWrapPromptOrNone(() => getWrapPrompt(user))) return null;
  const { card, careerStage } = await loadNudgeOrNone(() => getSpotlightNudge(user));
  if (!card) return null;
  return <SpotlightNudge card={card} careerStage={careerStage} interestAreas={interestAreas} />;
}
