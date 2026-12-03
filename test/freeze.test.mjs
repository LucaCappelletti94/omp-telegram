// The pure judgement behind frozen-terminal detection, called directly with captures and times.

import { FROZEN_RENDER_MS, INPUT_DEAD_MS, judgePane, renderToken, TYPED_TEXT } from "../freeze.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};
const STEP = 15_000;
const pane = (token) => `user: hello\n\nomp: hi\n\n> \n~/work \u00B7 main\n${token}\n`;
/**
 * Probes a pane every 15 seconds for `ms`. The session draws a fresh token each time, and `draw` says what the pane
 * shows for it. Returns every verdict in order.
 */
const watch = (ms, draw, { start = 1_000_000, awakeFrom = start, inputAt = 0, editorAt = 0, state } = {}) => {
	const verdicts = [];
	let memory = state;
	for (let now = start; now <= start + ms; now += STEP) {
		const token = renderToken(new Date(now));
		const prev = renderToken(new Date(now - STEP));
		const judged = judgePane(memory, {
			capture: draw(token, now),
			token,
			prev,
			inputAt,
			editorAt,
			now,
			awake: now - awakeFrom,
		});
		memory = judged.state;
		verdicts.push(judged.verdict);
	}
	return { verdicts, state: memory };
};

heading("render probe");
{
	const healthy = watch(30 * 60_000, (token) => pane(token));
	check(
		"an idle pane that keeps drawing the current token is healthy for half an hour",
		healthy.verdicts.every((v) => v.kind === "healthy"),
	);
	const lagging = watch(10 * 60_000, (_token, now) => pane(renderToken(new Date(now - STEP))));
	check(
		"a pane one heartbeat behind is still healthy",
		lagging.verdicts.every((v) => v.kind === "healthy"),
	);
	const stuck = renderToken(new Date(1_000_000));
	const frozen = watch(4 * 60_000, (_token, now) => pane(now === 1_000_000 ? _token : stuck));
	const first = frozen.verdicts.findIndex((v) => v.kind === "frozen");
	check(
		"a pane that keeps showing its first token is frozen once it showed it stale for two minutes",
		first > 0 && (first - 2) * STEP >= FROZEN_RENDER_MS - STEP && (first - 2) * STEP <= FROZEN_RENDER_MS,
	);
	check(
		"the frozen verdict names the render probe and the token the pane still shows",
		frozen.verdicts[first]?.probe === "render" && frozen.verdicts[first]?.shown === stuck,
	);
	const hidden = watch(30 * 60_000, () => "omp in a full-screen editor\n");
	check(
		"a pane that shows no token at all says nothing, so hidden statuses never look frozen",
		hidden.verdicts.every((v) => v.kind === "unknown"),
	);
	const recovered = watch(5 * 60_000, (token, now) => pane(now < 1_000_000 + 90_000 ? stuck : token));
	check(
		"a pane that draws again before two minutes is never judged frozen",
		recovered.verdicts.every((v) => v.kind !== "frozen") && recovered.verdicts.at(-1).kind === "healthy",
	);
	const scrolled = watch(10 * 60_000, (token) => `${pane(stuck)}\n${pane(token)}`);
	check(
		"an old token higher on the screen is ignored while the bottom one is current",
		scrolled.verdicts.every((v) => v.kind === "healthy"),
	);
}

heading("a machine that slept");
{
	const stuck = renderToken(new Date(1_000_000));
	const woke = watch(4 * 60_000, () => pane(stuck), { awakeFrom: 1_000_000 + 3 * 60_000 });
	check(
		"a stale pane is not judged while the poller has been awake for less than the stale stretch",
		woke.verdicts.every((v) => v.kind !== "frozen"),
	);
	const later = watch(3 * 60_000, () => pane(stuck), {
		start: 1_000_000 + 4 * 60_000 + STEP,
		awakeFrom: 1_000_000 + 3 * 60_000,
		state: woke.state,
	});
	check(
		"the same pane is judged frozen once the poller stayed awake through two stale minutes",
		later.verdicts.some((v) => v.kind === "frozen"),
	);
}

heading("input probe");
{
	const still = "omp\n> \n";
	const typed = 1_000_000 + 2 * STEP + 1;
	const dead = watch(3 * 60_000, () => still, { inputAt: typed });
	const first = dead.verdicts.findIndex((v) => v.kind === "frozen");
	check(
		"a typed key that changed neither the editor nor a pane without tokens is dead input after a minute",
		first > 0 && 1_000_000 + first * STEP - typed >= INPUT_DEAD_MS && dead.verdicts[first].probe === "input",
	);
	check(
		"before the minute passes nothing is judged",
		dead.verdicts.slice(0, first).every((v) => v.kind === "unknown"),
	);
	const edited = watch(3 * 60_000, () => still, { inputAt: typed, editorAt: typed + 250 });
	check(
		"a key the editor shows is live input",
		edited.verdicts.every((v) => v.kind === "unknown"),
	);
	const drawn = watch(3 * 60_000, (_token, now) => (now > typed ? `${still}z\n` : still), { inputAt: typed });
	check(
		"a key that changed the pane is live input",
		drawn.verdicts.every((v) => v.kind === "unknown"),
	);
	const unseen = watch(3 * 60_000, () => still, { start: typed + 1, inputAt: typed });
	check(
		"a key typed before the poller first saw the pane is never judged",
		unseen.verdicts.every((v) => v.kind === "unknown"),
	);
	const asleep = watch(3 * 60_000, () => still, { inputAt: typed, awakeFrom: typed + 30_000 });
	check(
		"dead input needs the poller awake for the whole minute",
		asleep.verdicts.slice(0, 6).every((v) => v.kind !== "frozen"),
	);
	check(
		"typed text counts and keys that only move or cancel do not",
		TYPED_TEXT.test("z") &&
			TYPED_TEXT.test("\u00E9") &&
			!TYPED_TEXT.test("\u001b") &&
			!TYPED_TEXT.test("\u001b[A") &&
			!TYPED_TEXT.test("\r") &&
			!TYPED_TEXT.test("\u007f"),
	);
}

if (fails > 0) {
	console.log(`\n${fails} FAILURE(S)`);
	process.exit(1);
}
console.log("\nALL PASS");
