import { createHash } from "node:crypto";

/** The hook status each session with a UI keeps current, so a pane that stopped drawing shows an old one. */
export const RENDER_STATUS_KEY = "telegram";
/** Continuous stale captures this long mean the pane stopped drawing. */
export const FROZEN_RENDER_MS = 120_000;
/** A typed key that changed neither the editor nor the pane for this long means input is dead. */
export const INPUT_DEAD_MS = 60_000;

const TOKEN = /\u2665 \d{2}:\d{2}:\d{2}/gu;
/** Text a key types into the editor, so a key that only moves or cancels never counts as input. */
export const TYPED_TEXT = /^[^\p{Cc}]+$/u;

/** `CLOCK_MONOTONIC` in milliseconds, which every process on one boot shares and which stops while the machine sleeps. */
export function monotonicMs(): number {
	return Number(process.hrtime.bigint() / 1_000_000n);
}

/** The status text a heartbeat at `date` draws. */
export function renderToken(date: Date): string {
	const two = (value: number): string => String(value).padStart(2, "0");
	return `\u2665 ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** What the poller remembers about one session's pane between probe passes. */
export interface PaneProbe {
	hash: string;
	/** When the first capture was taken, and when a capture last differed from the one before. */
	since: number;
	changedAt: number;
	/** When the pane started showing a token the session no longer reports, null while it shows a current one. */
	staleSince: number | null;
}

export interface PaneSample {
	capture: string;
	/** The session's current and previous render tokens, empty when it has no UI. */
	token: string;
	prev: string;
	/** When the session last saw a typed key and last saw its editor text change, 0 for never. */
	inputAt: number;
	editorAt: number;
	now: number;
	/** How long the poller has run without a gap, so time asleep never counts towards a bound. */
	awake: number;
}

export type PaneVerdict =
	| { kind: "healthy" }
	| { kind: "unknown" }
	| { kind: "frozen"; probe: "render" | "input"; shown: string; since: number };

/** Folds one capture into the pane's memory and judges it. Every time is on the monotonic clock. */
export function judgePane(
	previous: PaneProbe | undefined,
	sample: PaneSample,
): { state: PaneProbe; verdict: PaneVerdict } {
	const { now, awake, inputAt, editorAt } = sample;
	const hash = createHash("sha256").update(sample.capture).digest("hex");
	const shown = sample.capture.match(TOKEN)?.at(-1) ?? null;
	const current = shown !== null && (shown === sample.token || shown === sample.prev);
	const state: PaneProbe = {
		hash,
		since: previous?.since ?? now,
		changedAt: previous === undefined || previous.hash !== hash ? now : previous.changedAt,
		staleSince: shown === null || current ? null : (previous?.staleSince ?? now),
	};
	// The poller watched the whole last stretch awake, and the stale streak or the silence after the key covers it.
	const lasted = (from: number, bound: number): boolean => now - from >= bound && awake >= bound;
	if (shown !== null && state.staleSince !== null && lasted(state.staleSince, FROZEN_RENDER_MS)) {
		return { state, verdict: { kind: "frozen", probe: "render", shown, since: state.staleSince } };
	}
	if (
		inputAt > 0 &&
		editorAt < inputAt &&
		state.since < inputAt &&
		state.changedAt < inputAt &&
		lasted(inputAt, INPUT_DEAD_MS)
	) {
		return { state, verdict: { kind: "frozen", probe: "input", shown: shown ?? "", since: inputAt } };
	}
	return { state, verdict: { kind: current ? "healthy" : "unknown" } };
}
