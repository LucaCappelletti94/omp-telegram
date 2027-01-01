import assert from "node:assert/strict";
import { test } from "node:test";
import {
	approvalTransition,
	inboxLine,
	inboxPage,
	inboxTap,
	mergeAnswer,
	nightHour,
	nightWindow,
	statusIsNews,
	waitingItems,
} from "../approval.ts";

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
	night: states,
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
const shownGreen = { messageId: 5, red: false, finished: false, question: "" };
const plain = { red: false, finished: false, question: "" };
test("a turn the user started always gets a message", () => {
	assert.equal(statusIsNews("user", plain, shownGreen, false), true);
});
for (const trigger of ["automatic", "agent", "job"]) {
	test(`${trigger} status before any shown one gets a message`, () =>
		assert.equal(statusIsNews(trigger, plain, null, false), true));
	test(`${trigger} status gets a message only for new needs and finished work`, () => {
		const red = { ...plain, red: true };
		const finished = { ...plain, finished: true };
		const asking = { ...plain, question: "Which one?" };
		const cases = [
			[plain, shownGreen, false, false],
			[plain, { ...shownGreen, red: true }, false, false],
			[plain, { ...shownGreen, finished: true }, false, false],
			[red, shownGreen, false, true],
			[red, { ...shownGreen, red: true }, false, false],
			[finished, shownGreen, false, true],
			[finished, { ...shownGreen, red: true }, false, true],
			[finished, { ...shownGreen, finished: true }, false, false],
			[asking, shownGreen, false, true],
			[asking, { ...shownGreen, question: "Which one?" }, true, false],
			[asking, { ...shownGreen, question: "Which one?" }, false, true],
			[asking, { ...shownGreen, question: "Another?" }, true, true],
		];
		for (const [status, shown, open, news] of cases)
			assert.equal(statusIsNews(trigger, status, shown, open), news, JSON.stringify([status, shown, open]));
	});
	test(`${trigger} status replaces an undelivered one unless it asks`, () => {
		const unsent = { ...shownGreen, messageId: null };
		assert.equal(statusIsNews(trigger, plain, unsent, false), true);
		assert.equal(statusIsNews(trigger, plain, { ...unsent, question: "Which one?" }, true), false);
	});
}
test("a merge answer without a usable status is no result", () => {
	for (const body of ["", "null", '{"message":"Not Found","status":"404"}', '{"status":"pending","details":{}}'])
		assert.equal(mergeAnswer(body), null);
});
test("a failed merge without GitHub's reason still says it failed", () => {
	const answer = mergeAnswer('{"status":"failed"}');
	assert.equal(answer.status, "failed");
	assert.match(answer.message, /no reason/);
});
test("inbox tap keeps full-context requests behind their cards", () => {
	for (const kind of ["commit", "push", "merge"]) assert.equal(inboxTap(kind), "approve");
	for (const kind of ["decision", "pr", "launch", "session"]) assert.equal(inboxTap(kind), "card");
});
test("inbox pages preserve complete lines and clamp the selected page", () => {
	const entries = Array.from({ length: 5 }, (_, index) => ({ id: index, line: "x".repeat(10) }));
	const first = inboxPage(entries, 0, 25, 36);
	assert.deepEqual(
		first.entries.map((entry) => entry.id),
		[0, 1],
	);
	assert.equal(first.pages, 3);
	assert.equal(inboxPage(entries, 99, 25, 36).page, 2);
	assert.deepEqual(
		inboxPage(entries, 2, 25, 36).entries.map((entry) => entry.id),
		[4],
	);
	assert.equal(inboxPage([], 9, 25, 36).page, 0);
});
test("inbox pages reserve room for navigation buttons", () => {
	const entries = Array.from({ length: 80 }, (_, index) => ({ id: index, line: "x" }));
	assert.equal(inboxPage(entries, 0, 1800, 36).entries.length, 36);
	assert.equal(inboxPage(entries, 0, 1800, 36).pages, 3);
});
test("waiting items exclude armed merges and already answered statuses", () => {
	const result = waitingItems({
		asks: [{ id: "ask" }],
		approvals: [
			{ id: "pending", state: "pending" },
			{ id: "armed", state: "armed" },
		],
		prs: [
			{ id: "green", green: true, mergeable: true, armed: false },
			{ id: "armed", green: true, mergeable: true, armed: true },
		],
		statuses: [
			{ id: "red", red: true, answered: false },
			{ id: "answered", red: true, answered: true },
		],
	});
	assert.deepEqual(
		result.map((item) => item.id),
		["ask:ask", "approval:pending", "pr:green", "status:red"],
	);
});
test("inbox line includes condition and pinned coverage", () => {
	assert.match(
		inboxLine({
			badge: "A",
			kind: "push",
			repo: "owner/repo",
			reference: "branch",
			sha: "abcdef012345",
			summary: "Push changes",
			condition: "After tests",
			coverage: { patch: 75, target: 80, uncovered: ["file:2"], unmeasured: ["lib.rs", "main.rs"] },
		}),
		/abcdef0[\s\S]*75%[\s\S]*5[\s\S]*1 uncovered lines · 2 files not measured[\s\S]*After tests/,
	);
});
test("inbox coverage distinguishes unknown measurements from a met target", () => {
	for (const [patch, target, expected] of [
		[null, 80, "Patch unknown · target 80%"],
		[90, null, "Patch 90% · target unknown"],
		[null, null, "Patch unknown · target unknown"],
		[90, 80, "Patch 90% · target 80%"],
	]) {
		const line = inboxLine({
			badge: "A",
			kind: "push",
			repo: "owner/repo",
			reference: "branch",
			sha: "abcdef012345",
			coverage: { patch, target, uncovered: [], unmeasured: [] },
		});
		assert.equal(line, `A · push · owner/repo branch abcdef0\n${expected} · 0 uncovered lines`);
	}
});
test("night batching stays hidden without recent past taps", () => {
	const now = new Date(2026, 11, 21, 23).getTime();
	const hour = nightHour([now, now + 1, now - 8 * 86400000], now);
	assert.equal(hour, null);
	assert.equal(nightWindow(hour, now), false);
});
test("offline hour averages recent overnight taps across midnight", () => {
	const now = new Date(2026, 11, 21, 23).getTime();
	const taps = [19, 20, 21].flatMap((day) => [
		new Date(2026, 11, day, 10).getTime(),
		new Date(2026, 11, day, 22).getTime(),
	]);
	assert.equal(nightHour(taps, now), 22);
	assert.equal(nightHour([], now), null);
	for (const hour of [6, 12, 17, 21]) assert.equal(nightWindow(22, new Date(2026, 11, 21, hour).getTime()), false);
	for (const hour of [22, 23, 0, 5]) assert.equal(nightWindow(22, new Date(2026, 11, 21, hour).getTime()), true);
	assert.equal(nightWindow(1, new Date(2026, 11, 21, 12).getTime()), false);
	assert.equal(nightHour([new Date(2026, 11, 20, 12).getTime()], now), null);
	assert.equal(nightHour([new Date(2026, 11, 19, 23).getTime(), new Date(2026, 11, 20, 1).getTime()], now), 0);
});
for (const kind of ["commit", "decision"])
	test(`${kind} permission survives unrelated pull request outcomes`, () => {
		for (const state of ["pending", "approved"])
			for (const event of ["merged", "closed"]) assert.equal(approvalTransition(kind, state, event), state);
	});
