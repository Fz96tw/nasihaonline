import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { looksLikeHelpRequest } from "./help-request-hint.ts";

describe("looksLikeHelpRequest", () => {
  it("[AC:b48ba892:ac_4] flags question titles and common ways of asking for help", () => {
    for (const [title, body] of [
      ["Best stats package for survival analysis?", ""],
      ["Grant budget question", "Can anyone point me to a template?"],
      ["Need some advice on my first conference talk", ""],
      ["Looking for a mentor in health policy", ""],
      ["Stuck on my literature review", "Not sure where to start."],
      ["Data cleaning", "Does anyone have a good checklist for this?"],
      ["Help with R", ""],
    ]) {
      assert.equal(looksLikeHelpRequest(title, body), true, title);
    }
  });

  it("leaves ordinary announcements and shares alone", () => {
    for (const [title, body] of [
      ["Our paper was accepted!", "Thanks to everyone who reviewed it."],
      ["Slides from today's session", "Attached below."],
      ["Weekly reading list", "Five articles I enjoyed this week."],
      ["", ""],
    ]) {
      assert.equal(looksLikeHelpRequest(title, body), false, title || "(empty)");
    }
  });

  it("only reads the start of a long post", () => {
    const body = `${"Notes from the workshop. ".repeat(20)}Happy to help anyone who missed it.`;
    assert.equal(looksLikeHelpRequest("Workshop notes", body), false);
  });
});
