// Need help? / Can help? (PRD §4.19): the choices behind the + menu's Get help
// and Offer help, and the Spotlight launch card. Phase 1 destinations are
// existing routes, so they work before Knowledge Exchange exists; Phase 2
// retargets them to /exchange.

export type HelpMode = "need" | "can";

export type HelpChoice = { label: string; description: string; href: string };

export function helpChoices(mode: HelpMode, interestAreas: string[]): HelpChoice[] {
  const interest = interestAreas.length > 0 ? `&interest=${encodeURIComponent(interestAreas.join(","))}` : "";
  if (mode === "need") {
    return [
      { label: "Find a mentor", description: "Members in your fields who are open to mentoring", href: `/members?openTo=mentoring${interest}` },
      { label: "Request a peer review", description: "Get feedback on a draft, talk or project", href: "/review-feedback/new" },
      { label: "Request a 1-1 meeting", description: "Ask a specific member for time", href: "/inbox/new?mode=meeting" },
      { label: "Ask the community", description: "Post a request for help every member can see", href: "/post/new?help=1" },
    ];
  }
  return [
    { label: "Open review calls", description: "Members asking for reviewers", href: "/review-feedback?tab=seeking" },
    { label: "Members looking for guidance", description: "Members open to being mentored", href: `/members?openTo=being_mentored${interest}` },
    { label: "Let members know you can help", description: "Mark yourself open to mentoring on your profile", href: "/profile#open-to" },
  ];
}

/** Which of Need help? / Can help? is styled as primary, by career stage (null counts as early career). */
export function primaryHelpMode(careerStage: string | null | undefined): HelpMode {
  return careerStage === "expert" ? "can" : "need";
}
