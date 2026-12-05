import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { participantsCaption } from "./feed-participants.ts";

const m = (name: string | null) => ({ name });

describe("participantsCaption", () => {
  test("[AC:d0fd155b:ac_3] names one or two participants by first name", () => {
    assert.deepEqual(participantsCaption([m("Uzma Khan")], 1), { who: "Uzma", caption: "Uzma also in this thread" });
    assert.deepEqual(participantsCaption([m("Uzma Khan"), m("Pearl")], 2), {
      who: "Uzma and Pearl",
      caption: "Uzma and Pearl also in this thread",
    });
  });

  test("[AC:d0fd155b:ac_3] names the first two and counts the rest as \"and N other(s)\"", () => {
    const three = [m("Abuzar Mahmood"), m("Uzma Khan"), m("Pearl")];
    assert.equal(participantsCaption(three, 3).who, "Abuzar, Uzma and 1 other");
    assert.equal(participantsCaption(three, 7).who, "Abuzar, Uzma and 5 others");
    assert.equal(participantsCaption(three, 7).caption, "Abuzar, Uzma and 5 others also in this thread");
  });

  test("[AC:d0fd155b:ac_3] falls back to \"A member\" for a missing or blank name", () => {
    assert.equal(participantsCaption([m(null), m("  ")], 2).who, "A member and A member");
  });
});
