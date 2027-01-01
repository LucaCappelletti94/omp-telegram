export type ApprovalKind = "commit" | "merge" | "decision";
export type InboxKind = ApprovalKind | "push" | "pr" | "launch" | "session";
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
	| "restart"
	| "night";
export type TurnTrigger = "user" | "automatic" | "agent" | "job";

/** Applies one approval event without spending permission twice. */
export function approvalTransition(kind: InboxKind, state: ApprovalState, event: ApprovalEvent): ApprovalState {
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

export type MergeAnswer =
	| { status: "pending"; uuid: string; head: string }
	| { status: "merged" }
	| { status: "failed"; message: string };

/** Reads an answer of GitHub's asynchronous merge API, or null when it holds no merge status. */
export function mergeAnswer(body: string): MergeAnswer | null {
	let answer: { status?: unknown; details?: { message?: unknown; uuid?: unknown; expected_head_sha?: unknown } } | null;
	try {
		answer = JSON.parse(body);
	} catch {
		return null;
	}
	const details = answer?.details;
	switch (answer?.status) {
		case "merged":
			return { status: "merged" };
		case "enqueued":
			return { status: "failed", message: "The pull request is in a merge queue and has not merged." };
		case "failed":
			return {
				status: "failed",
				message: typeof details?.message === "string" ? details.message : "GitHub gave no reason for the failed merge.",
			};
		case "pending":
			return typeof details?.uuid === "string" && typeof details.expected_head_sha === "string"
				? { status: "pending", uuid: details.uuid, head: details.expected_head_sha }
				: null;
		default:
			return null;
	}
}

/** Where a request stands for Luca. A failed one still waits for the tap that retries it. */
export function requestStanding(state: string): "waiting" | "approved" | "settled" {
	if (state === "pending" || state === "failed") return "waiting";
	return state === "armed" || state === "running" || state === "launching" ? "approved" : "settled";
}

/** Chooses whether the list tap spends approval or shows the full card. */
export function inboxTap(kind: InboxKind): "approve" | "card" {
	return kind === "commit" || kind === "push" || kind === "merge" ? "approve" : "card";
}

export const INBOX_PAGE_BUDGET = 1800;

/** Packs complete entry lines while reserving buttons for navigation. */
export function inboxPage<Entry extends { line: string }>(
	entries: readonly Entry[],
	selected: number,
	budget = INBOX_PAGE_BUDGET,
	maximum = 36,
): { entries: Entry[]; page: number; pages: number } {
	const pages: Entry[][] = [[]];
	let length = 0;
	for (const entry of entries) {
		let page = pages[pages.length - 1] as Entry[];
		if (page.length > 0 && (page.length >= maximum || length + 2 + entry.line.length > budget)) {
			page = [];
			pages.push(page);
			length = 0;
		}
		page.push(entry);
		length += entry.line.length + (page.length > 1 ? 2 : 0);
	}
	const page = Math.max(0, Math.min(Math.trunc(selected) || 0, pages.length - 1));
	return { entries: pages[page] as Entry[], page, pages: pages.length };
}

/** Renders the reviewed head and any recorded patch coverage. */
export function inboxLine(entry: {
	badge: string;
	kind: InboxKind;
	repo: string;
	reference: string;
	sha: string;
	summary?: string;
	condition?: string;
	coverage?: {
		patch: number | null;
		target: number | null;
		uncovered: readonly string[];
		unmeasured: readonly string[];
	} | null;
}): string {
	const coverage = entry.coverage;
	const gap =
		coverage?.patch !== null && coverage?.patch !== undefined && coverage.target !== null
			? Math.max(0, coverage.target - coverage.patch)
			: null;
	const lines = [`${entry.badge} · ${entry.kind} · ${entry.repo} ${entry.reference} ${entry.sha.slice(0, 7)}`.trim()];
	if (entry.summary) lines.push(entry.summary);
	if (coverage)
		lines.push(
			`Patch ${coverage.patch === null ? "unknown" : `${coverage.patch}%`} · target ${coverage.target === null ? "unknown" : `${coverage.target}%`}${gap !== null && gap > 0 ? ` · gap ${gap.toFixed(2)} points` : ""} · ${coverage.uncovered.length} uncovered lines${coverage.unmeasured.length ? ` · ${coverage.unmeasured.length} files not measured` : ""}`,
		);
	if (entry.condition) lines.push(entry.condition);
	return lines.join("\n");
}

export interface WaitingItem {
	id: string;
	label?: string;
}
/** Collects only items requiring Luca's attention. */
export function waitingItems(input: {
	asks: readonly WaitingItem[];
	approvals: readonly (WaitingItem & { state: string })[];
	prs: readonly (WaitingItem & { green: boolean; mergeable: boolean; armed: boolean })[];
	statuses: readonly (WaitingItem & { red: boolean; answered: boolean })[];
}): WaitingItem[] {
	return [
		...input.asks.map((item) => ({ id: `ask:${item.id}`, label: item.label })),
		...input.approvals
			.filter((item) => item.state === "pending" || item.state === "failed")
			.map((item) => ({ id: `approval:${item.id}`, label: item.label })),
		...input.prs
			.filter((item) => item.green && item.mergeable && !item.armed)
			.map((item) => ({ id: `pr:${item.id}`, label: item.label })),
		...input.statuses
			.filter((item) => item.red && !item.answered)
			.map((item) => ({ id: `status:${item.id}`, label: item.label })),
	];
}

/** What a turn-end status tells the user, as far as news is judged by it. */
export interface StatusNeeds {
	red: boolean;
	/** The session waits on nothing and asks nothing. */
	finished: boolean;
	/** The question with its choices, empty when it asks none. */
	question: string;
}

/** The last status message of a session, its id null until Telegram takes it. */
export interface ShownStatus extends StatusNeeds {
	messageId: number | null;
}

/** Whether a status deserves a new message. `open` tells whether the session's question still waits on the user. */
export function statusIsNews(
	trigger: TurnTrigger,
	status: StatusNeeds,
	shown: ShownStatus | null,
	open: boolean,
): boolean {
	if (trigger === "user" || shown === null || (shown.messageId === null && !open)) return true;
	if (status.question !== "") return !open || status.question !== shown.question;
	return (status.red && !shown.red) || (status.finished && !shown.finished);
}

/** Estimates the offline hour from recent evening and overnight taps. */
export function nightHour(taps: readonly number[], now: number): number | null {
	let horizontal = 0;
	let vertical = 0;
	let count = 0;
	for (const tap of taps) {
		if (tap >= now || now - tap > 7 * 86400000) continue;
		const date = new Date(tap);
		const hour = date.getHours() + date.getMinutes() / 60;
		if (hour >= 6 && hour < 18) continue;
		const angle = (hour * Math.PI) / 12;
		horizontal += Math.cos(angle);
		vertical += Math.sin(angle);
		count++;
	}
	return count === 0 ? null : (Math.round((Math.atan2(vertical, horizontal) * 12) / Math.PI) + 24) % 24;
}

/** Limits the night button to the learned evening through six in the morning. */
export function nightWindow(hour: number | null, now: number): boolean {
	if (hour === null) return false;
	const current = new Date(now).getHours();
	return hour >= 18 ? current >= hour || current < 6 : current >= hour && current < 6;
}
