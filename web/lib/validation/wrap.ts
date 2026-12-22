import { z } from "zod";

// Nasiha Wrap admin requests (PRD §4.21). Dates are whole days (YYYY-MM-DD,
// UTC): a period's start is that day's 00:00 and its end is the day after the
// last day, so "2026-01-01 to 2026-12-31" covers all of 2026.

export const WRAP_TITLE_MAX = 120;
export const WRAP_CLOSING_MAX = 1000;
export const WRAP_CARD_GREETING_MAX = 60;
export const WRAP_CARD_BODY_MAX = 280;
/** Past this many characters the card's body gets long on phones (a soft warning, not a limit). */
export const WRAP_CARD_BODY_SOFT = 200;
export const WRAP_CARD_SIGNOFF_MAX = 60;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31");

const DAY_MS = 24 * 60 * 60 * 1000;
const startOfDay = (value: string) => new Date(`${value}T00:00:00.000Z`);
const afterDay = (value: string) => new Date(startOfDay(value).getTime() + DAY_MS);

/** The inverse of the schema's date handling, for filling the edit form. */
export function wrapDayInputs(wrap: { activityStart: Date; activityEnd: Date; showStart: Date; showEnd: Date }) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return {
    activityStart: iso(wrap.activityStart),
    activityEnd: iso(new Date(wrap.activityEnd.getTime() - DAY_MS)),
    showStart: iso(wrap.showStart),
    showEnd: iso(new Date(wrap.showEnd.getTime() - DAY_MS)),
  };
}

export const wrapFieldsSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(WRAP_TITLE_MAX, `Title must be at most ${WRAP_TITLE_MAX} characters`),
    activityStart: day,
    activityEnd: day,
    showStart: day,
    showEnd: day,
    cardGreeting: z
      .string()
      .trim()
      .max(WRAP_CARD_GREETING_MAX, `Greeting must be at most ${WRAP_CARD_GREETING_MAX} characters`)
      .nullish()
      .transform((value) => (value ? value : null)),
    cardBody: z
      .string()
      .trim()
      .max(WRAP_CARD_BODY_MAX, `Card body must be at most ${WRAP_CARD_BODY_MAX} characters`)
      .nullish()
      .transform((value) => (value ? value : null)),
    cardSignoff: z
      .string()
      .trim()
      .max(WRAP_CARD_SIGNOFF_MAX, `Sign-off must be at most ${WRAP_CARD_SIGNOFF_MAX} characters`)
      .nullish()
      .transform((value) => (value ? value : null)),
    closingMessage: z
      .string()
      .trim()
      .max(WRAP_CLOSING_MAX, `Closing message must be at most ${WRAP_CLOSING_MAX} characters`)
      .nullish()
      .transform((value) => (value ? value : null)),
  })
  .refine((v) => v.activityStart <= v.activityEnd, { message: "The activity period must end on or after its first day", path: ["activityEnd"] })
  .refine((v) => v.showStart <= v.showEnd, { message: "The show window must end on or after its first day", path: ["showEnd"] })
  .transform((v) => ({
    title: v.title,
    closingMessage: v.closingMessage,
    cardGreeting: v.cardGreeting,
    cardBody: v.cardBody,
    cardSignoff: v.cardSignoff,
    activityStart: startOfDay(v.activityStart),
    activityEnd: afterDay(v.activityEnd),
    showStart: startOfDay(v.showStart),
    showEnd: afterDay(v.showEnd),
  }));

export type WrapFieldsInput = z.input<typeof wrapFieldsSchema>;

export const wrapActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pilot"), memberIds: z.array(z.string().min(1).max(64)).max(500) }),
  z.object({ action: z.literal("launch") }),
  z.object({ action: z.literal("end") }),
  z.object({ action: z.literal("withdraw") }),
  // "Show the card again" (resets members' dismissals of the wrap card).
  z.object({ action: z.literal("reshow") }),
]);

export const wrapStatsQuerySchema = z.object({ userId: z.string().min(1).max(64) });
