import type { UserModel } from "@/lib/generated/prisma/models/User";
import type { WrapSurface } from "@/lib/analytics";
import { loadWrapPromptOrNone } from "@/lib/wrap";
import { getWrapPrompt } from "@/lib/wrap-server";
import { WrapPrompt } from "@/components/wrap/wrap-prompt";

/**
 * Server half of the Nasiha Wrap card (PRD §4.21). Always rendered inside its
 * own <Suspense>, so a slow query never holds up the dashboard or the feed,
 * and through loadWrapPromptOrNone, so a failing one just means no card.
 */
export async function WrapPromptLoader({ user, surface }: { user: UserModel; surface: WrapSurface }) {
  const prompt = await loadWrapPromptOrNone(() => getWrapPrompt(user));
  if (!prompt) return null;
  return <WrapPrompt prompt={prompt} surface={surface} />;
}
