import { z } from "zod";

/** Trimmed + lowercased so "Jane@Example.com " and "jane@example.com" compare equal — Clerk stores addresses lowercased too. */
export const newEmailSchema = z
  .string()
  .trim()
  .min(1, "Enter your new email address")
  .max(254, "That email address is too long")
  .email("Enter a valid email address")
  .transform((value) => value.toLowerCase());

/**
 * Member self-serve email change (/settings → Change Email), two steps:
 * "start" checks the current password and emails a 6-digit code to the new
 * address; "confirm" checks that code and makes the switch. Proving both
 * (something you know + access to the new inbox) means a hijacked session
 * alone can't quietly move an account to an attacker's address.
 */
export const emailChangeStartSchema = z.object({
  action: z.literal("start"),
  newEmail: newEmailSchema,
  // Optional only because a member without a Clerk password (social sign-in)
  // has nothing to type here — the route enforces it whenever one exists.
  currentPassword: z.string().max(200).optional(),
});

export const emailChangeConfirmSchema = z.object({
  action: z.literal("confirm"),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code from the email"),
});

export const emailChangeActionSchema = z.discriminatedUnion("action", [
  emailChangeStartSchema,
  emailChangeConfirmSchema,
]);
