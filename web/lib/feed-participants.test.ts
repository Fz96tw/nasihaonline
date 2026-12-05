import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { participantsLabel } from "./feed-participants.ts";

const m = (name: string | null) => ({ name });

describe("participantsLabel", () => {
  test("[AC:d0fd155b:ac_3] names one or two participants by first name", () => {
    assert.equal(participantsLabel([m("Uzma Khan")], 1), "Uzma");
    assert.equal(participantsLabel([m("Uzma Khan"), m("Pearl")], 2), "Uzma and Pearl");
  });

  test("[AC:d0fd155b:ac_3] names the first two and counts the rest as \"and N other(s)\"", () => {
    const three = [m("Abuzar Mahmood"), m("Uzma Khan"), m("Pearl")];
    assert.equal(participantsLabel(three, 3), "Abuzar, Uzma and 1 other");
    assert.equal(participantsLabel(three, 7), "Abuzar, Uzma and 5 others");
  });

  test("[AC:d0fd155b:ac_3] falls back to \"A member\" for a missing or blank name", () => {
    assert.equal(participantsLabel([m(null), m("  ")], 2), "A member and A member");
  });
});
