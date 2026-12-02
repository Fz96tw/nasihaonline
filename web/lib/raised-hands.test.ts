import { test } from "node:test";
import assert from "node:assert/strict";
import { raisedHandIdentities } from "./raised-hands.ts";

test("[AC:b195bc47:ac_2] picks every participant with a hand up, host included", () => {
  assert.deepEqual(
    raisedHandIdentities([
      { identity: "host", attributes: { handRaised: "1", handRaisedAt: "5" } },
      { identity: "alice", attributes: { handRaised: "1", handRaisedAt: "1" } },
      { identity: "bob", attributes: {} },
      { identity: "carol", attributes: { away: "1" } },
      { identity: "dave" },
      { identity: "erin", attributes: { handRaised: "1" } },
    ]),
    ["host", "alice", "erin"],
  );
});

test("[AC:b195bc47:ac_2] an empty or cleared attribute is not a raised hand", () => {
  assert.deepEqual(raisedHandIdentities([{ identity: "a", attributes: { handRaised: "" } }, { identity: "b", attributes: { handRaised: "0" } }]), []);
});
