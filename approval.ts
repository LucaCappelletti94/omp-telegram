export type ApprovalKind = "commit" | "merge" | "decision";
export type ApprovalState =
	| "pending"
	| "approved"
	| "armed"
	| "running"
	| "done"
	| "failed"
	| "declined"
	| "stale"
	| "retracted"
	| "expired";
export type ApprovalEvent =
	| "approve"
	| "decline"
	| "retract"
	| "moved"
	| "green"
	| "red"
	| "conflict"
	| "merged"
	| "closed"
	| "success"
	| "failure"
	| "expire"
	| "end"
	| "restart";

/** Applies one approval event without spending permission twice. */
export function approvalTransition(
	kind: ApprovalKind | "push" | "pr" | "launch" | "session",
	state: ApprovalState,
	event: ApprovalEvent,
): ApprovalState {
	if (event === "retract" && ["pending", "armed", "failed", "stale"].includes(state)) return "retracted";
	if (["done", "declined", "retracted", "expired", "stale"].includes(state)) return state;
	switch (event) {
		case "approve":
			if (state === "failed") return "running";
			if (state !== "pending") return state;
			return kind === "merge" ? "armed" : kind === "commit" || kind === "decision" ? "approved" : "running";
		case "decline":
			return ["pending", "armed", "failed"].includes(state) ? "declined" : state;
		case "moved":
			return state === "approved" ? state : state === "running" ? "failed" : "stale";
		case "green":
			return kind === "merge" && state === "armed" ? "running" : state;
		case "merged":
			return kind === "merge" ? "done" : state;
		case "closed":
			return kind !== "merge" ? state : state === "running" ? "failed" : "stale";
		case "success":
			return state === "running" ? "done" : state;
		case "failure":
			return state === "running" ? "failed" : state;
		case "expire":
			return state === "running" ? state : "expired";
		default:
			return state;
	}
}
