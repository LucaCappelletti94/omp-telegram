import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalTransition } from "../approval.ts";

const states = [
	"pending",
	"approved",
	"armed",
	"running",
	"done",
	"declined",
	"retracted",
	"expired",
	"failed",
	"stale",
];
const rows = {
	approve: ["armed", "approved", "armed", "running", "done", "declined", "retracted", "expired", "running", "stale"],
	decline: [
		"declined",
		"approved",
		"declined",
		"running",
		"done",
		"declined",
		"retracted",
		"expired",
		"declined",
		"stale",
	],
	retract: [
		"retracted",
		"approved",
		"retracted",
		"running",
		"done",
		"declined",
		"retracted",
		"expired",
		"retracted",
		"retracted",
	],
	moved: ["stale", "approved", "stale", "failed", "done", "declined", "retracted", "expired", "stale", "stale"],
	green: ["pending", "approved", "running", "running", "done", "declined", "retracted", "expired", "failed", "stale"],
	red: states,
	conflict: states,
	merged: ["done", "done", "done", "done", "done", "declined", "retracted", "expired", "done", "stale"],
	closed: ["stale", "stale", "stale", "failed", "done", "declined", "retracted", "expired", "stale", "stale"],
	success: ["pending", "approved", "armed", "done", "done", "declined", "retracted", "expired", "failed", "stale"],
	failure: ["pending", "approved", "armed", "failed", "done", "declined", "retracted", "expired", "failed", "stale"],
	expire: ["expired", "expired", "expired", "running", "done", "declined", "retracted", "expired", "expired", "stale"],
	end: states,
	restart: states,
};
for (const [event, expected] of Object.entries(rows)) {
	for (const [index, state] of states.entries())
		test(`merge ${event} in ${state}`, () => {
			assert.equal(approvalTransition("merge", state, event), expected[index]);
		});
}
for (const kind of ["commit", "decision", "push", "pr"])
	test(`${kind} approval`, () => {
		assert.equal(
			approvalTransition(kind, "pending", "approve"),
			kind === "commit" || kind === "decision" ? "approved" : "running",
		);
	});
test("spent commit approval survives a moved head", () =>
	assert.equal(approvalTransition("commit", "approved", "moved"), "approved"));
