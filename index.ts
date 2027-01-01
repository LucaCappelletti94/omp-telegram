import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomInt, randomUUID } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	readSync,
	renameSync,
	rmSync,
	statfsSync,
	statSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import type { Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import {
	type ApprovalEvent,
	type ApprovalKind,
	type ApprovalState,
	approvalTransition,
	INBOX_PAGE_BUDGET,
	inboxLine,
	inboxPage,
	inboxTap,
	mergeAnswer,
	nightHour,
	nightWindow,
	requestStanding,
	type ShownStatus,
	type StatusNeeds,
	statusIsNews,
	type TurnTrigger,
	type WaitingItem,
	waitingItems,
} from "./approval.ts";
import {
	cargoRunner,
	cargoSelection,
	computePatchCoverage,
	coverageLine,
	coveragePath,
	coverageRunner,
	lacksCoverageUpload,
	parseChangedLines,
	parseLcov,
	patchIdentity,
	readCoverageResult,
	readCoverageRunner,
	readCoverageTarget,
	readWorkflowSelection,
	writeCoverageResult,
} from "./coverage.ts";
import { judgePane, monotonicMs, type PaneProbe, RENDER_STATUS_KEY, renderToken, TYPED_TEXT } from "./freeze.ts";
import {
	AGENT_STATUSES,
	blockersOf,
	blockingPath,
	buildWatchQuery,
	classifyPr,
	type DisplayStatus,
	dependentsOf,
	diffWatch,
	displayedStatus,
	EDGE_TYPES,
	type EdgeType,
	failingCheckNames,
	type GhPr,
	GRAPH_RETENTION_MS,
	type GraphNode,
	isFinished,
	type Outcome,
	outcomeOfPr,
	outcomeOfStatus,
	PR_EVENTS,
	type PrEvent,
	type PrRecord,
	type PrState,
	type PrWatch,
	parentChange,
	parseWatchQuery,
	prWatchName,
	resumeArgs,
	selectNodes,
	statusList,
	toMermaid,
	verdictOf,
	type WatchFetch,
	type WatchPrData,
	type WatchQueryAnswer,
	type WatchQueryEntry,
} from "./graph.ts";
import {
	admit as admitLease,
	changeLeases,
	DEFAULT_LEASE_POLICY,
	isHeavy,
	type LeasePolicy,
	type Machine,
	moveSessions,
	parseLeases,
	type Queued,
	settle,
	unwrapLeased,
	wrapLeased,
} from "./lease.ts";
import { withFileLock, writeFileAtomic } from "./lock.ts";
import { addedBranchDependencies, branchDependencies, describeHeldDependencies, gitRepositoryKey } from "./manifest.ts";
import {
	branchRow,
	countMerges,
	type Freeze,
	freezeOf,
	type Merge,
	namedRow,
	readMerges,
	readPlans,
} from "./merges.ts";
import { bordaPoints, byPriority, cpuWeight } from "./priority.ts";
import {
	type AskOption,
	type AskQuestion,
	askFormHtml,
	BUTTON_TEXT_MAX,
	badgeLine,
	buttonText,
	clip,
	clipEnd,
	duration,
	extractQuestionPreviews,
	fenceFor,
	fitToTelegram,
	type InlineButton,
	isMarkupFailure,
	packRows,
	parsedLength,
	plainStamps,
	preparedGithubUrl,
	preparedPrUrl,
	relativeTime,
	type StatusOption,
	stanceFor,
	stanceOf,
	TELEGRAM_TEXT_MAX,
	toTelegramHtml,
} from "./render.ts";
import {
	transcriptPath as findTranscript,
	isStateToken,
	openOmp as openWindow,
	type RunResult,
	readJsonFile,
	removeStatePath as removePrivateStatePath,
	transcriptCwd,
	writePrivateJson,
} from "./restore.ts";
import { speechChunks, speechText } from "./speech.ts";
import {
	type AlertWorkflow,
	buildOpeningQuery,
	buildReleaseQuery,
	type CrateDependency,
	crateDependenciesOf,
	crateVersionsOf,
	describeFilter,
	describeRequires,
	failedJobsOf,
	filterMatches,
	meetsRequires,
	newestPublication,
	newestRelevant,
	nextOpening,
	nextRelease,
	type OpenedPr,
	type OpeningFilter,
	type OpeningWatch,
	parseOpeningQuery,
	parseReleaseQuery,
	RELEASE_REGISTRIES,
	type ReleaseRegistry,
	type ReleaseVersion,
	type ReleaseWatch,
	type RepositoryFetch,
	type RepositoryQueryAnswer,
	type RepositoryQueryEntry,
	type Requires,
	redRuns,
	redRunText,
	subscriptionId,
	workflowRunsOf,
} from "./subscriptions.ts";
import {
	changeTask,
	conductorRole,
	DEFAULT_SILENCE_HOURS,
	type Entry,
	FINDING_KINDS,
	type Finding,
	listTasks,
	type Member,
	memberRole,
	parseConduct,
	readTask,
	type Task,
	taskSlug,
	updateTask,
} from "./tasks.ts";
import { applyRelease, inspectClone, releaseCardText } from "./update.ts";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".omp", "agent");
const CONFIG_PATH = join(AGENT_DIR, "notify-telegram.json");
const STATE_DIR = join(AGENT_DIR, "notify-telegram");
/** The folder omp loads this extension from. */
const EXTENSION_DIR = dirname(new URL(import.meta.url).pathname);
/** The clone the release check compares with the releases of its `origin`, replaceable so tests can build one. */
const RELEASE_CLONE = process.env.OMP_TELEGRAM_CLONE ?? EXTENSION_DIR;
/** The release check's last run, the release Luca skipped and the live release card, so a new lock holder carries on. */
const UPDATE_FILE = join(STATE_DIR, "update.json");
/** How long after one release check the next runs. */
const UPDATE_CHECK_MS = 24 * 60 * 60_000;
const PENDING_MESSAGES_DIR = join(STATE_DIR, "pending-messages");
const PENDING_UNPINS_DIR = join(STATE_DIR, "pending-unpins");
const LOCK_FILE = join(STATE_DIR, "poller.lock");
const COMMANDS_FILE = join(STATE_DIR, "commands.json");
const BOT_COMMANDS = [
	{ command: "status", description: "Show what each session is doing" },
	{ command: "fleet", description: "List every tmux omp window and its state" },
	{ command: "hidequestions", description: "Hide open question buttons" },
	{ command: "stop", description: "Abort the running turn, reply to pick the session" },
	{ command: "listen", description: "Read a session message aloud, reply to pick it" },
	{ command: "voice", description: "Read every session message aloud too: on or off" },
	{ command: "deps", description: "Draw the dependencies between sessions" },
	{ command: "resume", description: "Resume an ended session that has updates waiting" },
	{ command: "conduct", description: "Open or resume the conductor of a task" },
	{ command: "pending", description: "Send every request waiting for a tap again" },
	{ command: "night", description: "Request overnight conditional approvals from every task" },
	{ command: "shutdown", description: "Wind sessions down for power off, optionally with a duration" },
	{ command: "reboot", description: "Wind sessions down for reboot, optionally with a duration" },
];
const BOT_MENU_BUTTON = { type: "commands" };
const BOT_COMMANDS_HASH = createHash("sha256")
	.update(JSON.stringify({ commands: BOT_COMMANDS, menu_button: BOT_MENU_BUTTON }))
	.digest("hex");
const LEGACY_LOCK_DIR = join(STATE_DIR, "poller.lock.d");
const SESSIONS_DIR = join(STATE_DIR, "sessions");
/** Where omp keeps transcripts, one project subdirectory per working tree. */
const OMP_SESSIONS_DIR = join(AGENT_DIR, "sessions");
/** Tells shutdown to retain the session's state for its restart. */
const RESTART_MARKER_DIR = join(STATE_DIR, "restart-pending");
/** Protects a restarting session's record until the wave confirms or fails. */
const RESTART_HOLD_DIR = join(STATE_DIR, "restart-held");
const SHUTDOWN_PLAN_FILE = join(STATE_DIR, "shutdown", "plan.json");
const SHUTDOWN_REPORT_WAIT_MS = 5_000;
/** Bounds restart retention if the wave cannot finish. */
const RESTART_MARKER_MS = 5 * 60_000;
/** How long a process has to exit after its SIGTERM before the wave gives up on it. */
const RESTART_EXIT_WAIT_MS = 30_000;
/** How long tmux has to reap the pane before the wave respawns into it. */
const RESTART_PANE_DEAD_WAIT_MS = 30_000;
/** User input or terminal activity this recent means the session is in use. */
const RESTART_INPUT_MS = 120_000;
/** How long a restart is given to be confirmed before the wave reports it. */
const RESTART_CONFIRM_MS = 90_000;
const DASHBOARD_FILE = join(STATE_DIR, "dashboard.json");
const DASHBOARD_LOCK_FILE = join(STATE_DIR, "dashboard.lock");
const INBOX_DIR = join(STATE_DIR, "inbox");
const MEDIA_DIR = join(STATE_DIR, "media");
/** One file per download Telegram could not hand over yet, retried by the poller until it can. */
const MEDIA_RETRY_DIR = join(STATE_DIR, "media-retry");
/** Every session message as sent, keyed by message id: a reaction names only the id. */
const SENT_DIR = join(STATE_DIR, "sent");
/** Whether `/voice on` has every readable session message read aloud as well. */
const VOICE_MODE_FILE = join(STATE_DIR, "voice.json");
const LISTEN_CALLBACK = "listen";
/** Speech shorter than this is quicker read than heard, so its message carries no Listen button. */
const LISTEN_MIN_CHARS = 600;
const SPEECH_REQUEST_MS = 5 * 60_000;
/** How long a busy speech server is asked again before a voice note gives up. */
const SPEECH_BUSY_WAIT_MS = 10 * 60_000;
const SPEECH_BUSY_RETRY_MS = 1_000;
/** A voice note waits this long for its transcript, which holds up the messages queued behind it. */
const TRANSCRIBE_REQUEST_MS = 120_000;
const TTS_SETUP_HINT =
	"Voice notes are off. Run `node setup.mjs --tts` in the omp-telegram checkout to start the speech server and turn them on.";
const SENT_IN_FLIGHT_DIR = join(STATE_DIR, "sent-in-flight");
/** Uniquely routed user messages eligible for session cleanup. */
const INCOMING_DIR = join(STATE_DIR, "incoming");
const REACTION_PENDING_DIR = join(STATE_DIR, "reaction-pending");
const REACTION_ROUTE_LOCK_DIR = join(STATE_DIR, "reaction-route-locks");
/** One line per reaction change, holding the grade and the message it graded. */
const FEEDBACK_FILE = join(STATE_DIR, "feedback.jsonl");
/** The channel a process outside omp uses to ask one question and read its answer back. */
const EXTERNAL_DIR = join(STATE_DIR, "external");
const EXTERNAL_ANSWERS_DIR = join(EXTERNAL_DIR, "answers");
/** An external question's key becomes a filename, so it stays a plain token no path can escape. */
const EXTERNAL_KEY = /^[A-Za-z0-9._-]{1,64}$/u;
/** Held only across a badge validate-and-persist, which is two file writes long. */
const BADGE_LOCK_FILE = join(STATE_DIR, "badge.lock");
/** Sessions that died without shutting down, kept until restored, dismissed or a week old. */
const CRASH_DIR = join(STATE_DIR, "crashed");
/** Messages and reactions taken off the poll and not handled yet, one file per update id. */
const UPDATES_DIR = join(STATE_DIR, "updates");
/** One file per card: the sessions one reap found dead together. */
const CRASH_BATCH_DIR = join(CRASH_DIR, "batches");
const CRASH_KEEP_MS = 7 * 24 * 3_600_000;
const CRASH_MESSAGE_TYPE = "omp-telegram.crash";
/** One folder of evidence per frozen session and probe, and one card file per frozen process. */
const FROZEN_DIR = join(STATE_DIR, "frozen");
const FROZEN_CARD_DIR = join(FROZEN_DIR, "cards");
/** How long the old process gets to exit after tmux respawned its pane before it is killed. */
const FROZEN_EXIT_WAIT_MS = 5_000;
/** How much of the frozen process's omp log the evidence keeps, from its end. */
const FROZEN_LOG_TAIL_BYTES = 512 * 1024;
/** How long after a typed key the session reads its editor text again. */
const EDITOR_SAMPLE_MS = 250;
/** One file per session holding its two rankings of the other live sessions, best first. */
const BALLOT_DIR = join(STATE_DIR, "ballots");
/** Both tallies and the user's own window marks, written by the poller and read by every view listing sessions. */
const PRIORITY_FILE = join(STATE_DIR, "priority.json");
/** The module a leased command's redirection runs as its holder. */
const LEASE_MODULE = new URL("./lease.ts", import.meta.url).pathname;
/**
 * Prefix of the kernel's `/proc` and `/sys/fs/cgroup` paths the poller reads for pressure, cgroups and memory use,
 * empty on a real machine and replaceable so tests can set a scope's load.
 */
const SYSTEM_ROOT = process.env.OMP_TELEGRAM_SYSTEM_ROOT ?? "";
/**
 * One file per pane scope the poller weighted, named by its systemd unit, so a scope whose session ended gets the
 * kernel default back. Each scope is tracked and forgotten on its own, so no writer rewrites another's entry.
 */
const WEIGHTED_SCOPES_DIR = join(STATE_DIR, "weighted-scopes");
/** One file per task a conductor watches, and one folder per task that its conductor runs in. */
const TASKS_DIR = join(STATE_DIR, "tasks");
/** The merges read for each frozen task, one file per task. */
const MERGES_DIR = join(STATE_DIR, "merges");
/** Differs from a record's `boot` exactly when the machine restarted since that record was written. */
const BOOT_ID = (() => {
	try {
		return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
	} catch {
		return "";
	}
})();

const REACTION_ROUTE_WAIT_MS = 5_000;
const HEARTBEAT_MS = 15_000;
/** A route fence is held across a handful of file writes, so one this old belongs to a dead process. */
const REACTION_ROUTE_LOCK_STALE_MS = 2 * HEARTBEAT_MS;
const LOCK_STALE_MS = 45_000;
const DRAIN_MS = 1_000;
/** How often an idle session re-reads the waits its pane sleeps on. */
const WAIT_RECHECK_MS = 30_000;
/** A drain tick this late means the process did not run, as when the machine slept. */
const WAKE_GAP_MS = 5_000;
/** Two pin attempts and the maximum retry-after, rounded up. */
const PIN_SETTLE_MS = 60_000;
/** A chain of agent messages ends here unless a user prompt starts a new one. */
const AGENT_MAX_HOPS = 20;
/** Delivered agent messages whose hop a session remembers for answers. */
const AGENT_HOPS_KEPT = 512;
/** How long a sender waits for the peer's drain, a few ticks of `DRAIN_MS`. */
const AGENT_DELIVERY_WAIT_MS = 3_000;
const AGENT_DELIVERY_POLL_MS = 100;
const AGENT_TEXT_MAX = 16_000;
const AGENT_MESSAGE_TYPE = "omp-telegram.session-message";
/** Written into every session record. A peer below it drains agent entries as user text. */
const AGENT_PROTOCOL = 1;
/** Refreshed every heartbeat while work is active, with enough slack for delayed timer ticks. */
const SENT_MARKER_STALE_MS = 2 * 60_000;
const BADGE_CLAIM_STALE_MS = 5_000;
const LONG_POLL_S = 25;
const STATUS_OPTIONS_MIN = 2;
const STATUS_OPTIONS_MAX = 6;
/** Carried by the dead buttons a settled question keeps, so a press on one is recognisable. */
const SETTLED_CALLBACK = "x";
/** Two turns finishing this close together is the only genuinely ambiguous case. */
const AMBIGUOUS_WINDOW_MS = 60_000;
const HELD_MESSAGE_TTL_MS = 3_600_000;
/** Recorded state that outranks recency when routing a plain message. */
const WAITING_ON_QUESTION = "waiting on a question";
const PREVIEW_MAX = 300;
const SUMMARY_MAX = 900;
/**
 * The exact frames omp writes into the pane title while a turn runs
 * (`title-generator.ts` `TITLE_SPINNER_FRAMES`). omp-tmux matches the same literal set, so both
 * surfaces classify a window identically. A wider braille range would call any braille glyph work.
 */
const SPINNER_FRAMES = new Set([
	"\u280B",
	"\u2819",
	"\u2839",
	"\u2838",
	"\u283C",
	"\u2834",
	"\u2826",
	"\u2827",
	"\u2807",
	"\u280F",
]);
const STATUS_SUMMARY_MAX = 160;
/** Names as one phrase, "a", "a and b", "a, b and c". */
function namesList(names: readonly string[]): string {
	return names.length === 1 ? (names[0] as string) : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The lines closing a turn-end message whose session still waits on a background job, a resource lease or the named waits. */
function waitLines(waitsOnJob: boolean, lease: Queued | null, waits: readonly string[]): string[] {
	const lines = waitsOnJob ? ["\u23F3 This session waits on a background job and wakes when it finishes."] : [];
	if (lease !== null) {
		lines.push(
			`\u23F3 This session waits on resource lease ${lease.id} for \`${clip(lease.command, 200)}\` and wakes when it is granted.`,
		);
	}
	if (waits.length === 0) return lines;
	return [...lines, `\u23F3 Still waiting on ${namesList(waits)}.`];
}

const CAPTION_MAX = 1024;
/** A snippet's purpose is one line above the block, not a second summary. */
const SNIPPET_PURPOSE_MAX = 120;
const RECENT_MESSAGE_CAP = 60;
/**
 * A turn that ends on a question the user can only read in the terminal never reaches the phone, so
 * the agent gets blocked once and pointed at the two channels that do reach it.
 */
const QUESTION_STOP_REASON =
	"Your turn is ending on a question to the user, but it is written only as terminal prose, which the user does not see on Telegram when away from the desktop. Do not answer your own question and carry on as though it were settled. If you need the answer before proceeding, call the ask tool, which stops the turn and is answerable from the terminal or the phone. If the question itself is what ends the turn, call notify_status with an orange urgency, the question set, and two to six options, each an object with a short label naming a choice and a one-line description of what choosing it does or costs, so the user can answer from a phone.";

const MEDIA_MAX_BYTES = 20 * 1024 * 1024;
const MEDIA_KEEP_MS = 7 * 24 * 3600 * 1000;
const SENT_KEEP_MS = 90 * 24 * 3600 * 1000;
/** Retained past Telegram's 48-hour deletion window to report refusals. */
const INCOMING_KEEP_MS = 72 * 3_600_000;
/** User-approved Telegram reactions, normalised without the optional U+FE0F selector. */
const REACTION_SCALE: ReadonlyArray<readonly [number, readonly string[]]> = [
	[3, ["\u{1F3C6}", "\u{1F4AF}", "\u{1F929}", "\u2764\u200D\u{1F525}", "\u{1F389}", "\u{1F525}"]],
	[
		2,
		["\u{1F44D}", "\u2764", "\u{1F44F}", "\u{1F60D}", "\u{1F970}", "\u{1F44C}", "\u{1F64F}", "\u{1F601}", "\u{1F923}"],
	],
	[1, ["\u{1F60E}", "\u{1F91D}", "\u{1FAE1}", "\u{1F192}", "\u{1F440}", "\u{1F913}"]],
	[0, ["\u{1F914}", "\u{1F928}", "\u{1F610}", "\u{1F937}", "\u{1F937}\u200D\u2642", "\u{1F937}\u200D\u2640"]],
	[-1, ["\u{1F971}", "\u{1F634}", "\u{1F648}", "\u{1F622}", "\u{1F494}"]],
	[-2, ["\u{1F44E}", "\u{1F628}", "\u{1F631}", "\u{1F62D}", "\u{1F92F}"]],
	[-3, ["\u{1F4A9}", "\u{1F92E}", "\u{1F921}", "\u{1F92C}", "\u{1F621}", "\u{1F595}"]],
];
const REACTION_GRADES: Readonly<Record<string, number>> = Object.fromEntries(
	REACTION_SCALE.flatMap(([grade, emoji]) => emoji.map((e) => [e, grade])),
);
/** A grade this low on an agent message sends the agent back to write it again. */
const REDO_GRADE = -2;

/** What a message was, so a grade on it can be read later and a redo can name the tool. */
type SentKind = "status" | "question" | "standing" | "snippet" | "file" | "approval" | "notice" | "voice";
const SENT_KINDS: Readonly<Record<SentKind, true>> = {
	status: true,
	question: true,
	standing: true,
	snippet: true,
	file: true,
	approval: true,
	notice: true,
	voice: true,
};
/** The kinds read aloud: never text meant for pasting, a file, or a voice note itself. */
const SPOKEN_KINDS: Readonly<Partial<Record<SentKind, true>>> = {
	status: true,
	question: true,
	standing: true,
	approval: true,
	notice: true,
};

interface SentRecord {
	version: 1;
	id: number;
	at: number;
	kind: SentKind;
	/** The plain source as sent, head and footer included: what the reader graded. */
	text: string;
	session: { id: string; tag: string; emoji: string; name: string; cwd: string };
	/** The structured call behind the message, where there was one. */
	payload?: unknown;
	replyMarkup?: unknown;
}
interface IncomingRecord {
	version: 1;
	id: number;
	/** Receipt time in milliseconds. */
	at: number;
	session: { id: string };
}

interface TelegramReaction {
	chat: { id: number };
	message_id: number;
	user?: { id: number };
	date: number;
	old_reaction: TelegramReactionType[];
	new_reaction: TelegramReactionType[];
}

function isTelegramMessageId(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

type TelegramReactionType =
	| { type: "emoji"; emoji: string }
	| { type: "custom_emoji"; custom_emoji_id: string }
	| { type: "paid" };

type RedoTargetKind = Exclude<SentKind, "approval" | "notice">;
const REDO_TARGET_KINDS: Readonly<Record<RedoTargetKind, true>> = {
	status: true,
	question: true,
	standing: true,
	snippet: true,
	file: true,
	voice: true,
};

function isRedoTargetKind(value: unknown): value is RedoTargetKind {
	return typeof value === "string" && Object.hasOwn(REDO_TARGET_KINDS, value);
}

function gradeReaction(reaction: TelegramReactionType[]): {
	emoji: string[];
	grade: number | null;
	ungraded: string[];
} {
	const emoji = reaction.map((item) =>
		item.type === "emoji" ? item.emoji : item.type === "paid" ? "paid" : `custom:${item.custom_emoji_id}`,
	);
	let grade: number | null = null;
	const ungraded: string[] = [];
	for (const token of emoji) {
		const value = REACTION_GRADES[token.replaceAll("\uFE0F", "")];
		if (value === undefined) ungraded.push(token);
		else grade = grade === null ? value : Math.min(grade, value);
	}
	return { emoji, grade: ungraded.length > 0 ? null : grade, ungraded };
}

const TYPING_MS = 5_000;
/** How long a delivered Telegram answer justifies the typing status: Telegram's own claim is 5s. */
const OWED_TYPING_MS = 30_000;
const DRAFT_MS = 1_500;
/**
 * The send effects a green status may play, each verified against the live API. Effects exist in
 * private chats only.
 */
const TURN_EFFECTS = {
	party: { id: "5046509860389126442", glyph: "\u{1F389}", fits: "work that landed as hoped" },
	fire: { id: "5104841245755180586", glyph: "\u{1F525}", fits: "an outstanding result" },
	thumbs_up: { id: "5107584321108051014", glyph: "\u{1F44D}", fits: "a routine step done" },
	heart: { id: "5159385139981059251", glyph: "\u2764\uFE0F", fits: "a fix the user was waiting on" },
	thumbs_down: { id: "5104858069142078462", glyph: "\u{1F44E}", fits: "a finish that fell short of its aim" },
	poop: { id: "5046589136895476101", glyph: "\u{1F4A9}", fits: "a finish that exposed something broken out of reach" },
} as const;
type TurnEffect = keyof typeof TURN_EFFECTS;
const EFFECT_GUIDE = [
	...Object.entries(TURN_EFFECTS).map(([name, effect]) => `\`${name}\` ${effect.glyph} for ${effect.fits}`),
	"`none` for a sober finish that deserves no animation",
].join(", ");

const BADGE_PALETTE = [
	"\u{1F98A}", // fox
	"\u{1F419}", // octopus
	"\u{1F335}", // cactus
	"\u{1F3B8}", // guitar
	"\u{1F680}", // rocket
	"\u{1F41D}", // bee
	"\u{1F344}", // mushroom
	"\u{1F9ED}", // compass
	"\u{1F42C}", // dolphin
	"\u{1F3A9}", // top hat
	"\u{1F9F2}", // magnet
	"\u{1F94C}", // curling stone
];
/** Anything a badge emoji has to contain: a picture, a flag half, or a keycap. */
const BADGE_PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * A badge is one glyph beside the folder name, so a badge is one emoji. Grapheme counting is what
 * admits a flag or a keycap, whose leading code point is neither pictographic nor an emoji on its
 * own, while still refusing a word: "rat" used to be truncated to two code points and shipped.
 */
function isBadgeEmoji(value: string): boolean {
	return [...GRAPHEMES.segment(value)].length === 1 && BADGE_PICTURE.test(value);
}

/** A badge code: what omp's title card calls `CODE`, the phase or key aspect read at a glance. */
const BADGE_CODE = /^[A-Z0-9]{1,6}$/;

/** The pieces of a name in omp's card form `<icon> <CODE>: <title>`, its icon an emoji. */
function cardOf(name: string): { code: string; words: string } | null {
	const parts = /^(?<icon>\S+) (?<code>[A-Z0-9]{1,6}): (?<words>\S.*)$/u.exec(name)?.groups;
	if (parts?.icon === undefined || parts.code === undefined || parts.words === undefined) return null;
	return isBadgeEmoji(parts.icon) ? { code: parts.code, words: parts.words } : null;
}

/** What names a session's work: its label headed by its code, else its omp session name. */
function workNameOf(code: string, label: string, sessionName: string): string {
	if (label.length > 0) return code.length > 0 ? `${code}: ${label}` : label;
	return sessionName.length > 0 ? sessionName : code;
}

/**
 * The omp session name carrying a chosen badge, in omp's card form when there is a code: the
 * emoji, the code, then the label or else the words of the current name. A label with no badge
 * code drops the code omp's card carried, which named the earlier work. Empty when there are no
 * words to carry, so a bare emoji never blocks omp from titling the session itself.
 */
function badgedSessionName(emoji: string, code: string, label: string, current: string): string {
	const card = cardOf(current);
	const space = current.indexOf(" ");
	const plain = space > 0 && isBadgeEmoji(current.slice(0, space)) ? current.slice(space + 1) : current;
	const base = (label.length > 0 ? label : (card?.words ?? plain)).trim();
	if (base.length === 0) return "";
	const shown = code.length > 0 ? code : label.length === 0 ? (card?.code ?? "") : "";
	return shown.length > 0 ? `${emoji} ${shown}: ${base}` : `${emoji} ${base}`;
}

interface Config {
	token: string;
	chatId: number;
	offset: number;
	quietSeconds: number;
	notifyOnTurnEnd: boolean;
	streamDrafts: boolean;
	pinnedDashboard: boolean;
	/** Minimum gap between board rewrites, which is what actually protects the rate limit. */
	dashboardSeconds: number;
	/** What an option calls the user instead of "you". Learned from Telegram unless set by hand. */
	userName: string | null;
	/** Limits heavy commands are admitted under, the defaults with whatever numbers `leases` overrides. */
	leases: LeasePolicy;
	/**
	 * `coverageRequired` names the repositories whose proposals need a local coverage result, and `alertWorkflows` the
	 * workflows whose red runs on `main` are reported.
	 */
	github: { ownOwners: string[]; coverageRequired: string[]; alertWorkflows: AlertWorkflow[] };
	/** The OpenAI-compatible speech server voice notes come from, null while voice notes are off. */
	tts: { url: string; voice: string } | null;
	/** The OpenAI-compatible transcription server voice notes are heard by, null while they arrive as files. */
	stt: { url: string; model: string } | null;
	/** This extension instance's lifetime, ended at shutdown so no throttle wait outlives the session. Never written to disk. */
	lifetime?: AbortSignal;
}

interface SessionRecord {
	/** Extension instance that writes the record. Two omp processes resumed on one session id differ here. */
	instance: string;
	/** Retained only until this instance moves its task entries to a continuation id. */
	moving: boolean;
	/**
	 * The writer saved a turn under this id without omp moving it, so its process holds omp's write lease on
	 * the session and outranks an instance that has not saved since it started.
	 */
	leased: boolean;
	pid: number;
	tag: string;
	name: string;
	cwd: string;
	emoji: string;
	/** True once an agent picked the emoji for its task; a palette placeholder is not a choice. */
	emojiChosen: boolean;
	label: string;
	/** The badge code heading the session name, empty until the agent picks one. */
	code: string;
	lastNotified: number;
	/** Replying to one of these routes back here. */
	recent: number[];
	/** Message id of the native ask currently waiting for an answer. */
	question: number | null;
	/** Buttonless turn-end question still waiting for a Telegram reply. */
	replyQuestion: number | null;
	/** Standing turn-end question; survives a resume. */
	standing: StandingQuestion | null;
	/** Message carrying a live close-session button on a plain green summary. */
	closeOffer: number | null;
	/** The last turn-end status message, which a status that is not news edits. */
	shown: ShownStatus | null;
	/** Message pinned for a red status; unpinned when the next turn starts. */
	pinned: number | null;
	pinPendingUntil: number;
	/** What this session is doing, so one session can answer `/status` for the whole fleet. */
	state: string;
	/** Agent message protocol this session drains, 0 for a version that reads one as user text. */
	messaging: number;
	/** Provider weather for the current turn: a retry, a fallback, or a recovery. */
	health: string;
	/** First line of the last turn-end summary, and when it landed. */
	summary: string;
	summaryAt: number;
	heartbeat: number;
	/** When a reboot or poweroff shut the session down, 0 when it was closed by hand or is still running. */
	systemShutdownAt: number;
	/** Boot the record was written on, empty where the platform has no boot id. */
	boot: string;
	/** The `resumeArgs` subset of the command line, repeated when the session is restored. */
	argv: string[];
	/** tmux session the process ran in, empty outside tmux. */
	tmux: string;
	/** Index of the tmux window the process ran in, so a restore reopens it at the same tab. */
	tmuxWindow: number | null;
	/** The tmux pane the process runs in, so a restart can drive it. */
	tmuxPane: string;
	/** The last user input, so a session the user is typing in is never restarted mid-sentence. */
	lastInputAt: number;
	/** The hash of the extension code the process loaded, so stale code yields the fleet locks. */
	codeStamp: string;
	/** The render token the session last drew in its status line and the one before, empty without a UI. */
	renderToken: string;
	renderPrev: string;
	/** On the monotonic clock: the last typed key, and the last time the editor text was seen to change after one. */
	inputMono: number;
	editorMono: number;
}

interface ShutdownPlan {
	id: string;
	boot: string;
	kind: "poweroff" | "reboot";
	startedAt: number;
	deadline: number;
	by: "command" | "inhibitor";
	messageId: number | null;
	state: "winding" | "powering-off" | "cancelled" | "failed";
	error: string;
	/** Stop now was tapped. */
	stopNow?: boolean;
}

/** How a restart wave reopens a session once its old process is gone. */
type RestartMethod = "respawn" | "send-keys";

/** One session a restart wave touched, and what it ended up as. */
interface RestartEntry {
	id: string;
	/** The pid the wave sent SIGTERM to, so a confirmation must be another process. */
	pid: number;
	pane: string;
	method: RestartMethod;
	cwd: string;
	transcript: string;
	tmuxSession: string;
	/** The tab line a notice needs, captured from the record the wave read. */
	tab: string;
	restartedAt: number;
	outcome: "" | "confirmed" | "failed";
	reason: string;
	failNote: string;
}

/** One frozen process's card, written when a probe fires and edited by the poller alone. */
interface FrozenCard {
	pid: number;
	probe: "render" | "input";
	/** When the probe fired, on the wall clock the card shows. */
	at: number;
	/** The token the pane still showed and the one the session had drawn since. */
	shown: string;
	token: string;
	evidence: string;
	/** The launch id the process was started with, empty when it had none. */
	launch: string;
	record: SessionRecord;
	messageId: number | null;
	/** The text and buttons the card last showed, so an unchanged render sends nothing. */
	text: string;
	restartingAt: number;
	error: string;
	dismissed: boolean;
	drewAgain: boolean;
}

interface TelegramMessage {
	message_id: number;
	date: number;
	/** A private chat carries its user's first name. */
	chat: { id: number; first_name?: string };
	reply_to_message?: { message_id: number; text?: string; caption?: string };
	/** The part of the replied-to message the user quoted, when they picked one. */
	quote?: { text?: string };
	text?: string;
	caption?: string;
	photo?: Array<{ file_id: string; file_size?: number }>;
	voice?: { file_id: string; file_size?: number; mime_type?: string };
	audio?: { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
	document?: { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
	/** Telegram's own narration of a pin, which this extension causes itself. */
	pinned_message?: unknown;
}

interface TelegramCallbackQuery {
	id: string;
	data?: string;
	from?: { id: number; first_name?: string };
	message?: {
		message_id: number;
		chat: { id: number };
		text?: string;
		caption?: string;
		reply_markup?: { inline_keyboard: { text: string; callback_data?: string }[][] };
	};
}

interface TelegramUpdate {
	update_id: number;
	message?: TelegramMessage;
	callback_query?: TelegramCallbackQuery;
	message_reaction?: TelegramReaction;
}

interface AskResult {
	id: string;
	question: string;
	options: string[];
	multi: boolean;
	selectedOptions: string[];
	customInput?: string;
}

/** Past the ask tool's own refusal every option carries a description, so nothing downstream weighs its absence. */
type ExplainedQuestion = Omit<AskQuestion, "options"> & { options: (AskOption & { description: string })[] };

/** Words whose referent depends on who reads the option aloud, the agent who wrote it or the user who taps it. */
const SHIFTING_PERSON: Record<string, true> = {
	i: true,
	me: true,
	my: true,
	mine: true,
	myself: true,
	you: true,
	your: true,
	yours: true,
	yourself: true,
	yourselves: true,
	we: true,
	us: true,
	our: true,
	ours: true,
	ourselves: true,
};

/**
 * The first and second person words in option text, each once, as written. Code spans and link
 * targets are not prose, a lowercase i is an identifier, and I/O and the US are not people.
 */
function shiftingPersonWords(text: string): string[] {
	const prose = text
		.replaceAll(/(`+)[\s\S]*?\1/gu, " ")
		.replaceAll(/\]\([^)]*\)/gu, "]")
		.replaceAll(/\bI\/O\b/gu, " ");
	const found: string[] = [];
	for (const match of prose.matchAll(/(?<![\p{L}\p{N}_'’-])(\p{L}+)(?:['’]\p{L}+)?(?![\p{L}\p{N}_-])/gu)) {
		const word = match[1] ?? "";
		if (SHIFTING_PERSON[word.toLowerCase()] !== true || word === "i" || word === "US") continue;
		if (!found.includes(word)) found.push(word);
	}
	return found;
}

/** One entry per option that says I or you, naming the words and the option, in list order. */
function voicedOptions(options: readonly { label: string; description?: string }[]): string[] {
	return options.flatMap((option, index) => {
		const words = shiftingPersonWords(`${option.label}\n${option.description ?? ""}`);
		const name = option.label.trim().length > 0 ? `"${option.label.trim()}"` : `option ${index + 1}`;
		return words.length === 0 ? [] : [`${words.map((word) => `"${word}"`).join(", ")} in ${name}`];
	});
}

/** The rewrite a refusal of a voiced option asks for, with the user's name when it is known. */
function nameTheActor(user: string | null): string {
	const fallback = user === null ? ", or the user's name in place of User if you know it" : "";
	return `Name who acts instead, writing "Agent will …" for the agent and "${user ?? "User"} will …" for the user${fallback}.`;
}

interface PendingAsk {
	askId: string;
	/** Kept so every re-render of the question opens with the head this session shows everywhere. */
	ctx: ExtensionContext;
	context: string;
	questions: ExplainedQuestion[];
	index: number;
	messageId: number | null;
	/** Counts card renders, so a selection redraw still retrying gives way to a newer one. */
	renders: number;
	/** What a card landing after the ask ended says, so it matches how the ask ended. */
	outcome: string;
	selected: Set<string>[];
	custom: Array<string | undefined>;
	finish: (results: AskResult[]) => void;
}

interface ApprovalNotice {
	toolCallId: string;
	toolName: string;
	messageId: number | null;
	resolution: { approved: boolean; reason: string } | null;
}

interface TurnStatus {
	text: string;
	urgency: "green" | "orange" | "red";
	/** Absent unless the status is green and its agent chose an effect other than `none`. */
	effect?: TurnEffect;
	question?: string;
	options?: StatusOption[];
	/** The work left that this session would do itself, offered as options only on a turn end that waits on nothing. */
	remaining: string[];
}

/** The tmux pane option `@omp_state` a turn end leaves, `sleeping` on a background job and `upstream` on named waits. */
type PaneState = "urgent" | "reply" | "sleeping" | "upstream" | "done";

/**
 * A bare string is the label, which the caller then refuses for carrying no description. Anything
 * else must be an object holding one. `null` means malformed.
 */
function parseStatusOption(raw: unknown): StatusOption | null {
	if (typeof raw === "string") {
		const label = raw.trim();
		return label.length > 0 ? { label } : null;
	}
	if (raw === null || typeof raw !== "object") return null;
	const source = raw as Record<string, unknown>;
	const label = typeof source.label === "string" ? source.label.trim() : "";
	if (label.length === 0) return null;
	const description = typeof source.description === "string" ? source.description.trim() : "";
	return {
		label,
		description: description.length > 0 ? description : undefined,
		recommended: source.recommended === true,
		lukewarm: source.lukewarm === true,
		discouraged: source.discouraged === true,
	};
}

/**
 * The effect a status plays, with `undefined` for none, or why nothing is recorded. A green status
 * must name one, `none` included, so the animation is always a choice made for that turn.
 */
function parseEffect(
	urgency: TurnStatus["urgency"],
	requested: unknown,
): { effect: TurnEffect | undefined } | { refusal: string } {
	if (urgency !== "green") {
		if (requested === undefined) return { effect: undefined };
		return { refusal: `an effect plays only on a green status, and this one is ${urgency}` };
	}
	if (requested === undefined) {
		return {
			refusal: `a green status needs an effect, the animation Telegram plays over the summary. Choose the one that fits how the turn went: ${EFFECT_GUIDE}`,
		};
	}
	const name = String(requested).trim().toLowerCase();
	if (name === "none") return { effect: undefined };
	if (Object.hasOwn(TURN_EFFECTS, name)) return { effect: name as TurnEffect };
	return { refusal: `"${name}" is not an effect Telegram plays. Choose one of ${EFFECT_GUIDE}` };
}

/**
 * The work a status names as left, or why nothing is recorded. A green status must list it, `[]` only when
 * nothing at all remains, so Close never stands beside work the agent itself named as next.
 */
function parseRemaining(
	urgency: TurnStatus["urgency"],
	requested: unknown,
): { remaining: string[] } | { refusal: string } {
	if (requested === undefined) {
		if (urgency !== "green") return { remaining: [] };
		return {
			refusal:
				"a green status needs `remaining`, the list of every piece of work left, such as the next plan phase, a stacked pull request or a follow-up the turn named, and `[]` only when nothing at all remains",
		};
	}
	if (!Array.isArray(requested)) return { refusal: "`remaining` must be a list of strings" };
	const remaining = requested.map((entry) => (typeof entry === "string" ? entry.trim() : ""));
	if (remaining.some((entry) => !/\p{L}/u.test(entry))) {
		return { refusal: "every `remaining` entry must name a piece of work in words, and `[]` is the empty list itself" };
	}
	return { remaining };
}

/** A session a `remaining` entry must not name, since its work is a wait or, for this session, just `Agent`. */
interface NamedSession {
	code: string;
	tag: string;
	emoji: string;
	own: boolean;
}

/** Whether `text` holds `word` as a whole word, so a code inside a longer word is no match. */
function holdsWord(text: string, word: string): boolean {
	if (word.length === 0) return false;
	return new RegExp(`(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").test(
		text,
	);
}

/** Whether `text` names `session` by its code, tag or badge. */
function mentions(text: string, session: NamedSession): boolean {
	return (
		holdsWord(text, session.code) ||
		holdsWord(text, session.tag) ||
		(session.emoji.length > 0 && text.includes(session.emoji))
	);
}

/**
 * Why each `remaining` entry cannot be a button. An entry is the agent's own next action that fits a button whole,
 * so it begins with `Agent` and names no session and not the user: another session's work is a wait, this
 * session is `Agent` already, and what the user does is a question or a red status.
 */
function remainingFaults(remaining: string[], userName: string | null, sessions: NamedSession[]): string[] {
	const faults: string[] = [];
	for (const entry of remaining) {
		if (!/^Agent\b/u.test(entry)) {
			faults.push(`"${entry}" does not begin with \`Agent\``);
			continue;
		}
		if (entry.length > BUTTON_TEXT_MAX) {
			faults.push(`"${entry}" is longer than the ${BUTTON_TEXT_MAX} characters a button shows`);
			continue;
		}
		const named = sessions.find((session) => mentions(entry, session));
		if (named !== undefined) {
			faults.push(
				named.own
					? `"${entry}" names this session, which is \`Agent\` already`
					: `"${entry}" names another session, whose work is a wait recorded with \`session_graph\``,
			);
			continue;
		}
		if ((userName !== null && holdsWord(entry, userName)) || /\bthe user\b/iu.test(entry)) {
			faults.push(`"${entry}" names the user, whose action is a \`question\` or a red status`);
		}
	}
	return faults;
}

/** Each piece of work left becomes one button whose label is the entry, the agent's own next action. */
function remainingOptions(remaining: string[]): StatusOption[] {
	return remaining.map((work) => ({ label: work }));
}

/** The status a turn end shows: its `remaining` work becomes options only while the session waits on nothing. */
function presentedStatus(status: TurnStatus, waiting: boolean): TurnStatus {
	const named = waiting ? [] : remainingOptions(status.remaining);
	const choices = [...(status.options ?? []), ...named];
	return {
		...status,
		question:
			status.question ??
			(named.length > 0 ? "What should start next? A button starts that work in this session's next turn." : undefined),
		options: choices.length >= STATUS_OPTIONS_MIN || named.length > 0 ? choices : undefined,
	};
}

interface StandingQuestion {
	id: string;
	messageId: number | null;
	labels: string[];
	head: string;
}

interface ModelUsage {
	input: number;
	output: number;
	cost: number;
}

interface AgentSender {
	session: string;
	emoji: string;
	label: string;
	cwd: string;
	/** Reply address, stable while the badge emoji can change or pass to another session. */
	tag: string;
}

interface InboxEntry {
	kind: "text" | "callback" | "file" | "command" | "redo" | "agent";
	/** Text, callback payload, downloaded file path, command name, redo note, or agent message body. */
	value: string;
	/** Incoming Telegram message id for delivery receipts. For a redo, the graded message; for `listen`, the one to read. */
	messageId?: number;
	/** Original sent-message kind, used to reject a question redo that became stale in transit. */
	targetKind?: SentKind;
	/** True when a status message is itself a buttonless question. */
	targetQuestion?: boolean;
	/** True when eligibility was established from the record visible before an accepted edit. */
	targetPreEdit?: boolean;
	/** Message id the sender replied to. */
	replyTo?: number;
	/** The excerpt of the replied-to message the sender quoted. */
	quote?: string;
	/** The replied-to message as Telegram rendered it, for when no sent record holds it. */
	replyText?: string;
	/** True when `value` is what a voice note was heard to say. */
	voice?: boolean;
	caption?: string;
	mime?: string;
	/** Agent message id, which a reply quotes. */
	id?: string;
	/** Agent message id this one answers. */
	agentReplyTo?: string;
	/** Agent messages since the last user prompt, this one included. */
	hop?: number;
	from?: AgentSender;
}
interface ReactionTransaction extends Partial<InboxEntry> {
	transaction: 1;
	updateId: number;
	feedback: Record<string, unknown>;
}

/** The fields that send a Telegram message as a reply, kept when the original is gone. */
interface ReplyThread {
	reply_parameters?: { message_id: number; allow_sending_without_reply: true };
}

interface IncomingFile {
	kind: "photo" | "voice" | "audio" | "document";
	fileId: string;
	mime: string;
	size?: number;
	name?: string;
}

/** A download Telegram could not hand over yet, with everything its delivery needs once it can. */
interface MediaRetry {
	updateId: number;
	media: IncomingFile;
	target: string;
	owner: string;
	messageId: number;
	caption?: string;
	replyTo?: number;
	/** What the reply refers to, as on a text entry. */
	quote?: string;
	replyText?: string;
	attempts: number;
	nextAt: number;
}

/** Largest photo size wins; Telegram photos are always JPEG. */
function pickMedia(message: TelegramMessage): IncomingFile | null {
	const photo = message.photo?.at(-1);
	if (photo !== undefined) return { kind: "photo", fileId: photo.file_id, mime: "image/jpeg", size: photo.file_size };
	const voice = message.voice;
	if (voice !== undefined)
		return { kind: "voice", fileId: voice.file_id, mime: voice.mime_type ?? "audio/ogg", size: voice.file_size };
	const audio = message.audio;
	if (audio !== undefined) {
		return {
			kind: "audio",
			fileId: audio.file_id,
			mime: audio.mime_type ?? "audio/mpeg",
			size: audio.file_size,
			name: audio.file_name,
		};
	}
	const document = message.document;
	if (document !== undefined) {
		return {
			kind: "document",
			fileId: document.file_id,
			mime: document.mime_type ?? "application/octet-stream",
			size: document.file_size,
			name: document.file_name,
		};
	}
	return null;
}

/**
 * Telegram narrates its own pins back into the chat as contentless messages: the fleet board and
 * a red status. This extension causes both, and neither is user input, so they must not be
 * mistaken for an unsupported message type.
 */
function isChatEvent(message: TelegramMessage): boolean {
	return message.pinned_message !== undefined;
}

const AGENT_MESSAGE_ID = /^[0-9a-f]{12}$/u;

interface AgentMessage {
	id: string;
	text: string;
	hop: number;
	replyTo?: string;
	from: AgentSender;
}

/** An agent entry crosses a process boundary, so every field is checked before it reaches a model. */
function agentMessageOf(entry: Partial<InboxEntry>): AgentMessage | null {
	const { id, value, hop, agentReplyTo, from } = entry;
	if (typeof id !== "string" || !AGENT_MESSAGE_ID.test(id)) return null;
	if (typeof value !== "string" || value.trim().length === 0) return null;
	if (typeof hop !== "number" || !Number.isInteger(hop) || hop < 1 || hop > AGENT_MAX_HOPS) return null;
	if (agentReplyTo !== undefined && (typeof agentReplyTo !== "string" || !AGENT_MESSAGE_ID.test(agentReplyTo))) {
		return null;
	}
	if (from === null || typeof from !== "object") return null;
	const { session, emoji, label, cwd, tag } = from;
	if (!isStateToken(session) || typeof emoji !== "string" || !isStateToken(tag)) return null;
	if (typeof label !== "string" || typeof cwd !== "string") return null;
	return { id, text: value, hop, replyTo: agentReplyTo, from: { session, emoji, label, cwd, tag } };
}

/** What the recipient's model reads: who wrote, where the chain stands, and how to answer. */
function agentMessageText(message: AgentMessage): string {
	const shown = message.from.emoji.length > 0 ? `${message.from.emoji} (tag ${message.from.tag})` : message.from.tag;
	const sender = message.from.label.length > 0 ? `${shown} ${message.from.label}` : shown;
	const answering = message.replyTo === undefined ? "" : `, answering your message ${message.replyTo}`;
	const head = `Message ${message.id} from the agent of the omp session ${sender} in ${message.from.cwd}${answering}, written by that agent and never by your user. Hop ${message.hop} of ${AGENT_MAX_HOPS}.`;
	const tail =
		message.hop >= AGENT_MAX_HOPS
			? "This is the last hop of the chain, so do not answer with session_message. Tell your user if it matters."
			: `To answer, call session_message with to "${message.from.tag}" and reply_to "${message.id}". Every message costs its recipient a turn, so skip acknowledgements.`;
	return `${head}\n\n${message.text}\n\n${tail}`;
}

/** True once the recipient's drain has taken the entry, false when the bound or an abort comes first. */
async function awaitDrain(file: string, signal: AbortSignal | undefined): Promise<boolean> {
	const deadline = performance.now() + AGENT_DELIVERY_WAIT_MS;
	for (;;) {
		if (!existsSync(file) && !existsSync(`${file}.processing`)) return true;
		if (signal?.aborted === true || performance.now() >= deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, AGENT_DELIVERY_POLL_MS));
	}
}

const GRAPH_DIR = join(STATE_DIR, "graph");
const NODES_DIR = join(GRAPH_DIR, "nodes");
const PR_DIR = join(GRAPH_DIR, "pr");
const LAUNCHES_DIR = join(GRAPH_DIR, "launches");
const PENDING_DIR = join(GRAPH_DIR, "pending");
const TASK_PENDING_DIR = join(GRAPH_DIR, "task-pending");
const WATCH_DIR = join(GRAPH_DIR, "watches");
const PUSHED_DIR = join(GRAPH_DIR, "pushed");
/** One folder per session, each holding its subscriptions to the next version of a package. */
const RELEASE_WATCH_DIR = join(GRAPH_DIR, "release-watches");
/** One folder per session, each holding its subscriptions to the next matching pull request opened on a repository. */
const OPENING_WATCH_DIR = join(GRAPH_DIR, "opening-watches");
const RELEASE_POLL_MS = 5 * 60_000;
/** One file per workflow of `github.alertWorkflows`, holding the runs not to report again. */
const WORKFLOW_RUN_DIR = join(GRAPH_DIR, "workflow-runs");
/** Newest run ids kept per workflow, well past the twenty a poll lists. */
const REPORTED_RUNS_MAX = 100;
const CRATES_API = "https://crates.io/api/v1";
/** crates.io asks every client to name itself and a contact in its `User-Agent`. */
const CRATES_USER_AGENT = "omp-telegram release_watch (https://github.com/LucaCappelletti94/omp-telegram)";
/** crates.io asks for at most one request per second. */
const CRATES_GAP_MS = 1_000;
const CRATE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
/** The longest filter text or requirement a subscription stores. */
const SUBSCRIPTION_TEXT_MAX = 200;
const REQUESTS_DIR = join(GRAPH_DIR, "requests");
const REPLIES_DIR = join(STATE_DIR, "drafts", "replies");
const RENDER_DIR = join(GRAPH_DIR, "render");
const GRAPH_POLL_MS = 10 * 60_000;
const WATCH_POLL_MS = 60_000;
/**
 * The most pull requests one watch query asks for. The query travels as one command-line argument, which Linux caps
 * at 128 KiB, and fifty aliases of at most a few hundred bytes each stay far below it.
 */
const WATCH_QUERY_BATCH = 50;
/** How long a branch a session pushed waits for a pull request to be opened for it. */
const PUSH_WAIT_MS = 7 * 24 * 3_600_000;
/** The most pages of a hundred open pull requests one look-up for pushed branches reads. */
const PUSHED_SEARCH_PAGES = 10;
const GRAPH_PRUNE_MS = 24 * 3_600_000;
/** How often the poller re-tallies the priority votes and reapplies their effects. */
const PRIORITY_TICK_MS = 30_000;
/** How an agent ranks the other live sessions, shared by `notify_status`, `priority_vote` and their refusals. */
const BALLOT_GUIDE =
	"Rank the other live omp sessions best first, each by its badge emoji or tag: `focus` orders which of them deserves the user's attention next, `resources` which deserves the machine's CPU now. Never rank this session. A partial ranking counts, and a session it leaves out scores nothing from this ballot.";
/** A launch its child has not claimed within this long is shown as never started. */
const LAUNCH_STALE_MS = 3_600_000;
const LAUNCH_ENV = "OMP_TELEGRAM_LAUNCH";
/** The session request whose Launch tap opened this session, named in its window's environment. */
const SESSION_REQUEST_ENV = "OMP_TELEGRAM_SESSION_REQUEST";
/** The task a newly opened conductor claims, named in its window's environment. */
const CONDUCT_ENV = "OMP_TELEGRAM_CONDUCT";
/** How long a resumed session gets to come live before another Resume tap opens a window again. */
const RESUME_START_MS = 60_000;
/** How long a closing conductor waits for its closing notice to reach Telegram before it closes anyway. */
const CLOSE_NOTICE_WAIT_MS = 30_000;
/** How long a proposed register entry waits for the conductor before it stands accepted. */
const REGISTER_WAIT_MS = 10 * 60_000;
/** How often the poller compares the files members of one repository change. */
const OVERLAP_CHECK_MS = 10 * 60_000;
/** How long a green close offer stands before its member looks finished to the conductor. */
const FINISHED_IDLE_MS = 30 * 60_000;
/** What a tap gets when its window is already opening. */
const ALREADY_STARTING = "That session is already starting.";
/** A pending or failed launch request is answered by expiry seven days after it was made. */
const REQUEST_EXPIRY_MS = 7 * 24 * 3_600_000;
const REPLY_EXPIRY_MS = 7 * 24 * 3_600_000;
const DEPENDENCY_MESSAGE_TYPE = "omp-telegram.dependency";
const MMDC_TIMEOUT_MS = 60_000;
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** Below Telegram's 4096 so the entities the HTML adds never push a chunk over. */
const STATUS_CHUNK_MAX = 3_800;
/** Telegram shrinks a photo to 2560 pixels on its longer side, which leaves a larger diagram unreadable. */
const PHOTO_MAX_SIDE = 2560;
const GITHUB_PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/u;
/** A pull request link in command output, ending where the link's path does. */
const PR_LINK_IN_TEXT = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?![\w/])/gu;
/** The link GitHub prints after a push to a branch without a pull request, with its owner, repository and branch. */
const PUSHED_BRANCH_LINK = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/new\/(\S+)/gu;
/** A GitHub owner, which starts with a letter or digit, so a watch file name never starts with a dot. */
const OWNER_PART = /^[A-Za-z0-9][A-Za-z0-9-]*$/u;
/** A GitHub repository name, which may start with a dot, as `.github` does, but is never `.` or `..`. */
const NAME_PART = /^(?!\.{1,2}$)[\w.-]+$/u;
const WORKFLOW_FILE = /^[\w.-]+\.ya?ml$/u;

/** The validated owner, name and number of a pull request URL, for a watch file name. */
function prWatchKeyOf(url: string): { owner: string; name: string; number: number } | null {
	const match = GITHUB_PR_URL.exec(url);
	if (match === null) return null;
	const owner = match[1] as string;
	const name = match[2] as string;
	if (!OWNER_PART.test(owner) || !NAME_PART.test(name)) return null;
	const number = Number(match[3] as string);
	return Number.isSafeInteger(number) && number > 0 ? { owner, name, number } : null;
}

/** A branch a session pushed to a repository on GitHub, and when. */
interface PushedBranch {
	owner: string;
	name: string;
	branch: string;
	at: number;
}

/** The answer of the search for open pull requests, absent `data` when the query failed. */
interface PushedSearchAnswer {
	data?: {
		search: {
			pageInfo: { hasNextPage: boolean; endCursor: string };
			nodes: { url: string; headRefName: string; headRepository: { nameWithOwner: string } | null }[];
		};
	};
}

interface LaunchSpec {
	/** Flags the session started with that a resume repeats, filtered by `resumeArgs`. */
	argv: string[];
	tmuxSession: string;
	/** Index of the tmux window the session runs in, so a resume reopens it at the same tab. */
	tmuxWindow: number | null;
}

interface LedgerNode extends GraphNode {
	launch?: LaunchSpec;
	/** The plan row the session was launched for, or `none`, absent when its launch named neither. */
	slice?: string;
}

interface CrashRecord {
	/** The registry record as the dead process last wrote it. */
	record: SessionRecord;
	batch: string;
	/** The machine restarted since the record was written, rather than one process dying. */
	machine: boolean;
	/** When a Restore tap last opened a window for it, 0 before any. */
	restoringAt: number;
	/** Why the last restore opened nothing, shown on the card until one succeeds. */
	error: string;
	dismissed: boolean;
	/** The last restore was started from the card. */
	tapped?: boolean;
}

interface CrashBatch {
	at: number;
	ids: string[];
	machine: boolean;
	/** The card, once the poller sent it. */
	messageId: number | null;
	/** Text and buttons the card last showed, so an unchanged card is not edited. */
	shown: string;
	boot?: boolean;
	/** The button that settled the whole card. */
	tapped?: "all" | "dismiss" | undefined;
}

interface LaunchRecord {
	id: string;
	parent: string;
	repo: string;
	branch: string;
	problem: string;
	worktree: string;
	at: number;
}

type LaunchRequestState =
	| "pending"
	| "launching"
	| "launched"
	| "failed"
	| "cancelled"
	| "already-started"
	| "retracted"
	| "expired";

/** The settled states a launch request reaches when its outcome is reported to the requester. */
type LaunchOutcomeState = "launched" | "failed" | "cancelled" | "already-started" | "expired";

const LAUNCH_REQUEST_STATES: readonly LaunchRequestState[] = [
	"pending",
	"launching",
	"launched",
	"failed",
	"cancelled",
	"already-started",
	"retracted",
	"expired",
];

/** The states whose card still waits on a Launch, Retry or Cancel tap, or on the launch it started. */
const WAITED_LAUNCH_STATES: readonly LaunchRequestState[] = ["pending", "launching", "failed"];

interface RequestBase {
	kind: "launch" | "pr" | "push" | "session" | ApprovalKind;
	id: string;
	requester: string;
	owner: string;
	name: string;
	messageId: number | null;
	at: number;
	stateAt: number;
	error: string;
	head: string;
	/** The pid running the card's action, whatever its kind. */
	launchPid: number;
	/** The action of the button Luca tapped last, as in its callback data, absent before a tap. */
	tapped?: string;
	/** What the dead button of a card that closed without a tap says, when its state alone does not tell. */
	ended?: string;
}

/** A model the requesting agent proposed for the session a card launches, resolved when it asked. */
interface ProposedModel {
	/** What `omp --model` receives, thinking suffix included. */
	selector: string;
	/** The resolved model's name, with the selector's thinking level when it names one. */
	name: string;
	reason: string;
	/** The provider endpoint a launch on this model probes first. */
	baseUrl: string;
	/** The default model's name, the card's other launch choice. */
	defaultName: string;
}

interface ModelChoice {
	model: ProposedModel | null;
	/** What the tapped launch passes to `omp --model`, empty for the default model. */
	launchModel: string;
}

/** A record written before models could be proposed reads as one proposing none. */
function parseModelChoice(request: Record<string, unknown>): ModelChoice {
	const raw = request.model;
	const fields: Record<string, unknown> = raw !== null && typeof raw === "object" ? { ...raw } : {};
	const { selector, name, reason, baseUrl, defaultName } = fields;
	const launchModel = request.launchModel;
	if (
		typeof selector !== "string" ||
		typeof name !== "string" ||
		typeof reason !== "string" ||
		typeof baseUrl !== "string" ||
		typeof defaultName !== "string" ||
		typeof launchModel !== "string"
	)
		return { model: null, launchModel: "" };
	return { model: { selector, name, reason, baseUrl, defaultName }, launchModel };
}

interface LaunchRequest extends RequestBase, ModelChoice {
	kind: "launch";
	slug: string;
	problem: string;
	/** The request document's text as read at request time, which the launch carries into the worktree. */
	doc: string;
	/** The document's path at request time, shown on the card. */
	docPath: string;
	/** The requester's tmux session, where the launch tab opens. */
	tmux: string;
	state: LaunchRequestState;
	/** The branch the launch cut, empty until one did. */
	branch: string;
	/** The tmux tab the launch opened, as `session:window`, empty until one did. */
	tab: string;
	/** The id of the launch record the launch wrote, empty until one did. */
	launch: string;
	/** The clone the launch cut its worktree and branch in, empty until one did. */
	clone: string;
	/** The requester's tmux window at request time, so the card names the requester's tab. */
	tmuxWindow: number | null;
}

type ActionRequestState =
	| "pending"
	| "armed"
	| "running"
	| "done"
	| "failed"
	| "declined"
	| "stale"
	| "superseded"
	| "retracted"
	| "expired";
const ACTION_REQUEST_STATES: readonly ActionRequestState[] = [
	"pending",
	"armed",
	"running",
	"done",
	"failed",
	"declined",
	"stale",
	"superseded",
	"retracted",
	"expired",
];

type RequestState = LaunchRequestState | ActionRequestState | ApprovalState;
const REQUEST_STATES = new Set<RequestState>([...LAUNCH_REQUEST_STATES, ...ACTION_REQUEST_STATES, "approved"]);

const COVERAGE_LEFT_TO_CI = "Coverage is left to CI because the push only moves the base.";
const COVERAGE_NOT_REQUIRED = "Coverage is left to CI because this repository does not require a local run.";
const COVERAGE_WITHOUT_RUST = "Coverage is left to CI because the diff changes no Rust file.";
/** The most files GitHub lists in a comparison, so a list this long may be cut. */
const COMPARISON_FILES_MAX = 300;
const ACTION_REQUEST_TIMEOUT_MS = 60_000;
/** Bounds a checkout that hangs. A large repository on a loaded machine takes minutes. */
const WORKTREE_ADD_TIMEOUT_MS = 15 * 60_000;
/** Bounds a push that hangs. Its pre-push hook may run the repository's whole test suite. */
const PUSH_TIMEOUT_MS = 30 * 60_000;
/** How long a stopped git command may take to exit before it is killed. */
const GIT_STOP_GRACE_MS = 5000;
const MERGE_RESULT_TIMEOUT_MS = 10 * 60_000;
/** Keeps a merge card within Telegram's message limit whatever the number of review threads. */
const LISTED_THREADS_MAX = 10;

interface PrRequest extends RequestBase {
	kind: "pr";
	coverageApplicable?: boolean;
	/** The head was pushed under a push proposal with the same exemption. */
	coverageLeftToCi?: boolean;
	/** CI measures coverage and the repository is off the `coverageRequired` list. */
	coverageNotRequired?: boolean;
	/** The diff changes no Rust file, so `cargo llvm-cov` has no line of it to measure. */
	coverageWithoutRust?: boolean;
	mergeWhenGreen?: boolean;
	/** The card says that opening the PR also approves its merge, which older cards do not. */
	approvesMerge?: boolean;
	/** Why the merge of this head would be held, empty when nothing holds it. */
	dependencyHold?: string;
	/** The plan row the work is for, or `none`, absent when neither was named. */
	slice?: string;
	/** What the card says about the frozen plans of the requester's tasks. */
	planLines?: string[];
	state: ActionRequestState;
	base: string;
	branch: string;
	title: string;
	body: string;
	labels: string[];
	sha: string;
	currentSha: string;
	fork: boolean;
	shared: boolean;
	template: string;
	document: boolean;
	url: string;
}

interface PushRequest extends RequestBase {
	kind: "push";
	coverageApplicable?: boolean;
	/** The push only moves the base, so CI measures its coverage. */
	coverageLeftToCi?: boolean;
	/** CI measures coverage and the repository is off the `coverageRequired` list. */
	coverageNotRequired?: boolean;
	/** The diff changes no Rust file, so `cargo llvm-cov` has no line of it to measure. */
	coverageWithoutRust?: boolean;
	state: ActionRequestState;
	worktree: string;
	remote: string;
	remoteUrl: string;
	destination: string;
	branch: string;
	sha: string;
	remoteSha: string;
	currentSha: string;
	commits: string[];
	count: number;
	removed: string[];
	removedCount: number;
	force: boolean;
	shared: boolean;
	next: string;
}

interface SessionWorktree {
	clone: string;
	base: string;
	branch: string;
}

interface SessionRequest extends RequestBase, ModelChoice {
	kind: "session";
	state: ActionRequestState;
	title: string;
	prompt: string;
	dir: string;
	worktree: SessionWorktree | null;
	tmux: string;
	tab: string;
	document: boolean;
	/** The launch created `dir` and the branch of `worktree`, so a failure removes both. */
	created: boolean;
	/** The URL of the pull request whose merge the launch waits for, empty when it waits for none. */
	after: string;
	/** Whether GitHub reported that pull request merged. */
	merged: boolean;
	/** The plan row the work is for, or `none`, absent when neither was named. */
	slice?: string;
	/** What the card says about the frozen plans of the requester's tasks. */
	planLines?: string[];
}

interface ApprovalRequest extends RequestBase {
	kind: ApprovalKind;
	state: ApprovalState;
	worktree: string;
	summary: string;
	condition: string;
	url: string;
	number: number;
	sha: string;
	question: string;
	context: string;
	options: string[];
	choice: number | null;
	redHead: string;
	conflictHead: string;
	/** The last reported reason its stack holds the merge back, empty before one was reported. */
	stackHold: string;
	/** Why the head's git dependencies hold the merge back, empty when they do not. */
	dependencyHold: string;
	/** The base commit `dependencyHold` was decided against, empty before the manifests were compared. */
	dependencyBase: string;
	/** The unresolved review threads that hold the merge back, empty when none were found. */
	threadHold: string;
	/** GitHub's id of the running asynchronous merge, empty before GitHub accepted one. */
	mergeUuid: string;
}

type ActionRequest = PrRequest | PushRequest | SessionRequest;
type RequestCard = LaunchRequest | ActionRequest | ApprovalRequest;

/** Narrows inbox approvals from executable proposal cards. */
function isApproval(request: RequestCard): request is ApprovalRequest {
	return request.kind === "commit" || request.kind === "merge" || request.kind === "decision";
}

/** Reads the durable permission and its notification markers. */
function parseApprovalRequest(raw: unknown): ApprovalRequest | null {
	const base = parseRequestBase(raw);
	if (base === null || !["commit", "merge", "decision"].includes(base.kind)) return null;
	const request: typeof base = {
		stackHold: "",
		dependencyHold: "",
		dependencyBase: "",
		threadHold: "",
		mergeUuid: "",
		...base,
	};
	if (
		(!ACTION_REQUEST_STATES.includes(request.state as ActionRequestState) && request.state !== "approved") ||
		request.state === "superseded"
	)
		return null;
	for (const key of [
		"worktree",
		"summary",
		"condition",
		"url",
		"sha",
		"question",
		"context",
		"redHead",
		"conflictHead",
		"stackHold",
		"dependencyHold",
		"dependencyBase",
		"threadHold",
		"mergeUuid",
	])
		if (typeof request[key] !== "string") return null;
	if (typeof request.number !== "number" || (request.choice !== null && typeof request.choice !== "number"))
		return null;
	if (!Array.isArray(request.options) || !request.options.every((option) => typeof option === "string")) return null;
	return request as unknown as ApprovalRequest;
}

function parseRequestBase(raw: unknown): (RequestBase & Record<string, unknown>) | null {
	if (raw === null || typeof raw !== "object") return null;
	const request = raw as Record<string, unknown>;
	const kind = request.kind === undefined ? "launch" : request.kind;
	if (!["launch", "pr", "push", "session", "commit", "merge", "decision"].includes(String(kind))) return null;
	if (!isStateToken(request.id) || !isStateToken(request.requester)) return null;
	for (const key of ["owner", "name", "error"]) {
		if (typeof request[key] !== "string") return null;
	}
	if (typeof request.at !== "number" || typeof request.stateAt !== "number" || typeof request.launchPid !== "number")
		return null;
	if (request.messageId !== null && !isTelegramMessageId(request.messageId)) return null;
	if (kind !== "launch" && typeof request.head !== "string") return null;
	const head = typeof request.head === "string" ? request.head : "";
	return { ...request, kind, head } as RequestBase & Record<string, unknown>;
}

function parsePrRequest(raw: unknown): PrRequest | null {
	const request = parseRequestBase(raw);
	if (request === null) return null;
	for (const key of ["base", "branch", "title", "body", "sha", "currentSha", "template", "url"]) {
		if (typeof request[key] !== "string") return null;
	}
	if (!ACTION_REQUEST_STATES.includes(request.state as ActionRequestState)) return null;
	if (!Array.isArray(request.labels) || !request.labels.every((label) => typeof label === "string")) return null;
	if (typeof request.fork !== "boolean" || typeof request.shared !== "boolean" || typeof request.document !== "boolean")
		return null;
	return request as unknown as PrRequest;
}

function parsePushRequest(raw: unknown): PushRequest | null {
	const request = parseRequestBase(raw);
	if (request === null) return null;
	for (const key of [
		"worktree",
		"remote",
		"remoteUrl",
		"destination",
		"branch",
		"sha",
		"remoteSha",
		"currentSha",
		"next",
	])
		if (typeof request[key] !== "string") return null;
	if (!ACTION_REQUEST_STATES.includes(request.state as ActionRequestState)) return null;
	if (!Array.isArray(request.commits) || !request.commits.every((entry) => typeof entry === "string")) return null;
	if (!Array.isArray(request.removed) || !request.removed.every((entry) => typeof entry === "string")) return null;
	if (
		typeof request.count !== "number" ||
		typeof request.removedCount !== "number" ||
		typeof request.force !== "boolean" ||
		typeof request.shared !== "boolean"
	)
		return null;
	return request as unknown as PushRequest;
}

function parseSessionRequest(raw: unknown): SessionRequest | null {
	const base = parseRequestBase(raw);
	if (base === null) return null;
	const request: typeof base = { after: "", merged: false, ...base };
	for (const key of ["title", "prompt", "dir", "tmux", "tab", "after"])
		if (typeof request[key] !== "string") return null;
	if (!ACTION_REQUEST_STATES.includes(request.state as ActionRequestState)) return null;
	if (["document", "created", "merged"].some((key) => typeof request[key] !== "boolean")) return null;
	if (request.worktree !== null) {
		if (typeof request.worktree !== "object") return null;
		const worktree = request.worktree as Record<string, unknown>;
		if (["clone", "base", "branch"].some((key) => typeof worktree[key] !== "string")) return null;
	}
	return { ...request, ...parseModelChoice(request) } as unknown as SessionRequest;
}

function parseRequest(raw: unknown): RequestCard | null {
	if (raw === null || typeof raw !== "object") return null;
	const kind = (raw as Record<string, unknown>).kind;
	if (kind === "commit" || kind === "merge" || kind === "decision") return parseApprovalRequest(raw);
	if (kind === "push") return parsePushRequest(raw);
	if (kind === "session") return parseSessionRequest(raw);
	return kind === "pr" ? parsePrRequest(raw) : parseLaunchRequest(raw);
}

function readRequest(id: string): RequestCard | null {
	return isStateToken(id) ? parseRequest(readJsonFile(join(REQUESTS_DIR, `${id}.json`))) : null;
}

function allRequests(): RequestCard[] {
	return listJson(REQUESTS_DIR)
		.map((entry) => parseRequest(readJsonFile(join(REQUESTS_DIR, entry))))
		.filter((request): request is RequestCard => request !== null);
}

async function changeRequest<Request extends RequestCard>(
	request: Request,
	changes: Partial<Request>,
): Promise<Request | null> {
	return withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
		const current = readRequest(request.id);
		if (
			current === null ||
			current.kind !== request.kind ||
			current.state !== request.state ||
			current.stateAt !== request.stateAt
		)
			return null;
		const updated = { ...current, ...changes } as Request;
		writePrivateJson(REQUESTS_DIR, `${request.id}.json`, updated);
		return updated;
	});
}

function parseLaunchRequest(raw: unknown): LaunchRequest | null {
	const request = parseRequestBase(raw);
	if (request === null || request.kind !== "launch") return null;
	for (const key of ["slug", "problem", "doc", "docPath", "tmux", "branch", "tab"]) {
		if (typeof request[key] !== "string") return null;
	}
	if (!LAUNCH_REQUEST_STATES.includes(request.state as LaunchRequestState)) return null;
	const tmuxWindow = request.tmuxWindow === null || typeof request.tmuxWindow === "number" ? request.tmuxWindow : null;
	const launch = typeof request.launch === "string" ? request.launch : "";
	const clone = typeof request.clone === "string" ? request.clone : "";
	return { ...request, tmuxWindow, launch, clone, ...parseModelChoice(request) } as unknown as LaunchRequest;
}

function readLaunchRequest(id: string): LaunchRequest | null {
	return isStateToken(id) ? parseLaunchRequest(readJsonFile(join(REQUESTS_DIR, `${id}.json`))) : null;
}

function allLaunchRequests(): LaunchRequest[] {
	return allRequests().filter((request): request is LaunchRequest => request.kind === "launch");
}

type PendingItem =
	| {
			kind: "outcome";
			at: number;
			outcome: Outcome;
			source: string;
			title: string;
			place: string;
			edge: EdgeType;
			link?: string;
			note?: string;
	  }
	| { kind: "message"; at: number; message: AgentMessage }
	/** What the user sent a session that died before reading it, delivered as if it had just arrived. */
	| { kind: "inbox"; at: number; updateId: number; summary: string; entry: InboxEntry }
	/** A launch request's outcome, delivered to its requester as news written by no one, which starts no turn. */
	| {
			kind: "launch";
			at: number;
			requestId: string;
			state: RequestState;
			text: string;
			summary: string;
	  }
	/** A queued heavy command's lease, granted and reserved for the session, delivered as an aside written by no one. */
	| { kind: "lease"; at: number; lease: string; command: string }
	/**
	 * News a conductor needs about its task, delivered as an aside written by no one and held while it is down.
	 * `about` names the session the news concerns, so leads about one session arrive together.
	 */
	| { kind: "lead"; at: number; task: string; text: string; about?: string }
	/** A watched pull request's news, written by no one. Every event starts a turn, since the watcher acts on each. */
	| {
			kind: "pr";
			at: number;
			owner: string;
			name: string;
			number: number;
			event: Exclude<PrEvent, "review" | "comment" | "ci-red">;
	  }
	| { kind: "pr"; at: number; owner: string; name: string; number: number; event: "ci-red"; checks: string[] }
	| {
			kind: "pr";
			at: number;
			owner: string;
			name: string;
			number: number;
			event: "review";
			reviewer: string;
			verdict: string;
			body: string;
	  }
	| {
			kind: "pr";
			at: number;
			owner: string;
			name: string;
			number: number;
			event: "comment";
			author: string;
			association: string;
			maintainer: boolean;
			body: string;
			url: string;
	  }
	/** A subscribed package's next version, written by no one, after which the subscription has ended. */
	| {
			kind: "release";
			at: number;
			registry: ReleaseRegistry;
			package: string;
			event: "published";
			version: string;
			publishedAt: string;
			url: string;
			prerelease: boolean;
			/** The `requires` predicate the version met, in words, empty when the subscription had none. */
			requires: string;
	  }
	| { kind: "release"; at: number; registry: ReleaseRegistry; package: string; event: "gone" }
	/** The next pull request opened on a subscribed repository that met its filter, after which the subscription has ended. */
	| {
			kind: "opened";
			at: number;
			owner: string;
			name: string;
			filter: string;
			event: "opened";
			number: number;
			url: string;
			title: string;
			author: string;
			head: string;
			state: string;
			isDraft: boolean;
	  }
	| { kind: "opened"; at: number; owner: string; name: string; filter: string; event: "gone" };

function isEdge(value: unknown): value is GraphNode["edges"][number] {
	if (value === null || typeof value !== "object") return false;
	const e = value as Record<string, unknown>;
	return (
		isStateToken(e.from) &&
		isStateToken(e.to) &&
		(EDGE_TYPES as readonly unknown[]).includes(e.type) &&
		typeof e.at === "number"
	);
}

function parseNode(raw: unknown): LedgerNode | null {
	if (raw === null || typeof raw !== "object") return null;
	const n = raw as Record<string, unknown>;
	const text = (key: string): string => (typeof n[key] === "string" ? (n[key] as string) : "");
	if (!isStateToken(n.session) || typeof n.status !== "string" || !Array.isArray(n.edges)) return null;
	if (typeof n.createdAt !== "number" || typeof n.updatedAt !== "number") return null;
	const launch = n.launch as Partial<LaunchSpec> | undefined;
	return {
		session: n.session,
		label: text("label"),
		emoji: text("emoji"),
		tag: text("tag"),
		cwd: text("cwd"),
		repo: typeof n.repo === "string" ? n.repo : undefined,
		branch: typeof n.branch === "string" ? n.branch : undefined,
		status: n.status as LedgerNode["status"],
		note: text("note"),
		pr: typeof n.pr === "string" ? n.pr : undefined,
		slice: typeof n.slice === "string" ? n.slice : undefined,
		edges: n.edges.filter(isEdge),
		createdAt: n.createdAt,
		updatedAt: n.updatedAt,
		launch:
			launch !== undefined && Array.isArray(launch.argv) && typeof launch.tmuxSession === "string"
				? {
						argv: launch.argv.filter((a): a is string => typeof a === "string"),
						tmuxSession: launch.tmuxSession,
						tmuxWindow: typeof launch.tmuxWindow === "number" ? launch.tmuxWindow : null,
					}
				: undefined,
	};
}

function readNode(id: string): LedgerNode | null {
	return isStateToken(id) ? parseNode(readJsonFile(join(NODES_DIR, `${id}.json`))) : null;
}

let pendingWrites = 0;

/** A pending item's file name, whose counter keeps items this process writes within one millisecond in order. */
function pendingName(prefix: "lead" | "m", id: string): string {
	return `${prefix}-${Date.now()}-${String(pendingWrites++).padStart(10, "0")}-${id}.json`;
}

function listJson(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((entry) => entry.endsWith(".json"));
}

/** A session's two rankings of the other live sessions, best first, as session ids. */
interface Ballot {
	focus: string[];
	resources: string[];
	at: number;
}

function ballotOf(raw: unknown): Ballot | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { focus, resources, at } = raw as Record<string, unknown>;
	const ids = (value: unknown): string[] | null =>
		Array.isArray(value) && value.every((id) => typeof id === "string" && isStateToken(id)) ? value : null;
	const f = ids(focus);
	const r = ids(resources);
	return f === null || r === null || typeof at !== "number" ? null : { focus: f, resources: r, at };
}

/** Every stored ballot by voter, live or not, since only the tally knows who is live. */
function readBallots(): Map<string, Ballot> {
	const ballots = new Map<string, Ballot>();
	for (const entry of listJson(BALLOT_DIR)) {
		const ballot = ballotOf(readJsonFile(join(BALLOT_DIR, entry)));
		if (ballot !== null) ballots.set(entry.slice(0, -5), ballot);
	}
	return ballots;
}

/**
 * What the poller last tallied, the focus vote under `points` and the resource vote under `resources`, and which
 * live sessions sit in a window the user marked.
 */
function readTally(view: "points" | "resources"): { points: Map<string, number>; marked: Set<string> } {
	const raw = readJsonFile(PRIORITY_FILE) as Record<string, unknown> | null;
	const tally = raw?.[view];
	const points = new Map<string, number>();
	if (typeof tally === "object" && tally !== null) {
		for (const [id, value] of Object.entries(tally)) if (typeof value === "number") points.set(id, value);
	}
	const marked = new Set(Array.isArray(raw?.marked) ? raw.marked.filter((id) => typeof id === "string") : []);
	return { points, marked };
}

/** The machine as lease admission sees it, each `some avg10` pressure and a filesystem's free share. */
function readMachine(): Machine {
	const pressure = (kind: string): number => {
		let text = "";
		try {
			text = readFileSync(join(SYSTEM_ROOT, "/proc/pressure", kind), "utf8");
		} catch {}
		return Number.parseFloat(/^some avg10=([\d.]+)/mu.exec(text)?.[1] ?? "0");
	};
	return {
		cpu: pressure("cpu"),
		memory: pressure("memory"),
		io: pressure("io"),
		freeShare: (cwd) => {
			try {
				const stats = statfsSync(cwd);
				return stats.blocks > 0 ? stats.bavail / stats.blocks : 1;
			} catch {
				return 1;
			}
		},
	};
}

function allNodes(): LedgerNode[] {
	return listJson(NODES_DIR)
		.map((entry) => parseNode(readJsonFile(join(NODES_DIR, entry))))
		.filter((node): node is LedgerNode => node !== null);
}

function readPr(id: string): PrRecord | null {
	const raw = readJsonFile(join(PR_DIR, `${id}.json`)) as Partial<PrRecord> | null;
	if (raw === null || typeof raw.url !== "string" || typeof raw.state !== "string") return null;
	return {
		url: raw.url,
		number: typeof raw.number === "number" ? raw.number : 0,
		state: raw.state as PrState,
		checkedAt: typeof raw.checkedAt === "number" ? raw.checkedAt : 0,
		changedAt: typeof raw.changedAt === "number" ? raw.changedAt : 0,
		emitted: Array.isArray(raw.emitted) ? raw.emitted : [],
	};
}

function parseLaunch(raw: unknown): LaunchRecord | null {
	if (raw === null || typeof raw !== "object") return null;
	const l = raw as Record<string, unknown>;
	if (!isStateToken(l.id) || !isStateToken(l.parent) || typeof l.at !== "number") return null;
	for (const key of ["repo", "branch", "problem", "worktree"]) if (typeof l[key] !== "string") return null;
	return l as unknown as LaunchRecord;
}

function allLaunches(): LaunchRecord[] {
	return listJson(LAUNCHES_DIR)
		.map((entry) => parseLaunch(readJsonFile(join(LAUNCHES_DIR, entry))))
		.filter((launch): launch is LaunchRecord => launch !== null);
}

/** An unclaimed launch, drawn as the child it should have become. */
function launchNode(launch: LaunchRecord, now: number): LedgerNode {
	return {
		session: launch.id,
		label: launch.problem,
		emoji: "",
		tag: "",
		cwd: launch.worktree,
		repo: launch.repo,
		branch: launch.branch,
		status: now - launch.at > LAUNCH_STALE_MS ? "not-started" : "working",
		note: "",
		edges: [{ from: launch.parent, to: launch.id, type: "upstream", at: launch.at }],
		createdAt: launch.at,
		updatedAt: launch.at,
	};
}

function nodeTitle(node: GraphNode): string {
	const name = node.label.length > 0 ? node.label : node.tag.length > 0 ? node.tag : node.session.slice(0, 8);
	return node.emoji.length > 0 ? `${node.emoji} ${name}` : name;
}

function nodePlace(node: Pick<GraphNode, "repo" | "cwd">): string {
	return (
		node.repo ??
		node.cwd
			.split("/")
			.filter((part) => part.length > 0)
			.at(-1) ??
		node.cwd
	);
}

function pendingItemOf(raw: unknown): PendingItem | null {
	if (raw === null || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	if (typeof item.at !== "number") return null;
	if (item.kind === "message") {
		const m = item.message as Record<string, unknown> | undefined;
		if (m === undefined || m === null) return null;
		const message = agentMessageOf({
			id: m.id as string,
			value: m.text as string,
			hop: m.hop as number,
			agentReplyTo: m.replyTo as string | undefined,
			from: m.from as AgentSender,
		});
		return message === null ? null : { kind: "message", at: item.at, message };
	}
	// This process wrote the item, and `drainInbox` checks the entry again when it is delivered.
	if (item.kind === "inbox") {
		const entry = item.entry as Partial<InboxEntry> | null | undefined;
		const valid =
			Number.isSafeInteger(item.updateId) &&
			typeof item.summary === "string" &&
			typeof entry?.value === "string" &&
			(entry.kind === "text" || entry.kind === "file");
		return valid ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "lease") {
		return isStateToken(item.lease) && typeof item.command === "string" ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "lead") {
		return typeof item.task === "string" && typeof item.text === "string" ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "launch") {
		const valid =
			isStateToken(item.requestId) &&
			typeof item.text === "string" &&
			typeof item.summary === "string" &&
			REQUEST_STATES.has(item.state as RequestState);
		return valid ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "pr") {
		const owner = item.owner as string;
		const name = item.name as string;
		const number = item.number as number;
		const base = OWNER_PART.test(owner) && NAME_PART.test(name) && Number.isSafeInteger(number) && number > 0;
		if (!base) return null;
		if (item.event === "review") {
			return typeof item.reviewer === "string" && typeof item.verdict === "string" && typeof item.body === "string"
				? (item as unknown as PendingItem)
				: null;
		}
		if (item.event === "comment") {
			return typeof item.author === "string" &&
				typeof item.association === "string" &&
				typeof item.maintainer === "boolean" &&
				typeof item.body === "string" &&
				typeof item.url === "string"
				? (item as unknown as PendingItem)
				: null;
		}
		if (item.event === "ci-red") {
			const checks = item.checks;
			return Array.isArray(checks) && checks.length > 0 && checks.every((check) => typeof check === "string")
				? (item as unknown as PendingItem)
				: null;
		}
		return (PR_EVENTS as readonly unknown[]).includes(item.event) ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "release") {
		if (!(RELEASE_REGISTRIES as readonly unknown[]).includes(item.registry) || typeof item.package !== "string") {
			return null;
		}
		if (item.event === "gone") return item as unknown as PendingItem;
		const valid =
			item.event === "published" &&
			typeof item.version === "string" &&
			typeof item.publishedAt === "string" &&
			typeof item.url === "string" &&
			typeof item.prerelease === "boolean" &&
			typeof item.requires === "string";
		return valid ? (item as unknown as PendingItem) : null;
	}
	if (item.kind === "opened") {
		const owner = item.owner as string;
		const name = item.name as string;
		if (!OWNER_PART.test(owner) || !NAME_PART.test(name) || typeof item.filter !== "string") return null;
		if (item.event === "gone") return item as unknown as PendingItem;
		const valid =
			item.event === "opened" &&
			Number.isSafeInteger(item.number) &&
			typeof item.url === "string" &&
			typeof item.title === "string" &&
			typeof item.author === "string" &&
			typeof item.head === "string" &&
			typeof item.state === "string" &&
			typeof item.isDraft === "boolean";
		return valid ? (item as unknown as PendingItem) : null;
	}
	if (item.kind !== "outcome") return null;
	if (!isStateToken(item.source) || typeof item.outcome !== "string" || typeof item.title !== "string") return null;
	if (typeof item.place !== "string" || !(EDGE_TYPES as readonly unknown[]).includes(item.edge)) return null;
	return item as unknown as PendingItem;
}

const OUTCOME_PHRASE: Record<Outcome, string> = {
	pushed: "pushed its branch and waits for the pull request to be opened",
	done: "reported its work done",
	"not-needed": "found that the fix is not needed",
	abandoned: "was abandoned",
	"pr-opened": "opened its pull request",
	merged: "was merged",
	closed: "closed its pull request without merging",
	gone: "has its pull request gone from GitHub, which no longer finds it or its repository",
};

function outcomeSummary(item: Extract<PendingItem, { kind: "outcome" }>): string {
	return `${item.title} ${OUTCOME_PHRASE[item.outcome]}`;
}

/** What the dependent's model reads when a session it depends on reaches an outcome. */
function outcomeText(item: Extract<PendingItem, { kind: "outcome" }>): string {
	const lines = [
		`Automatic dependency update from the session graph, written by no one: ${outcomeSummary(item)} (${item.outcome}). You depend on it through ${item.edge === "upstream" ? "an upstream" : "a waits-on"} edge. It lives in ${item.place}, session ${item.source}.`,
	];
	if (item.link !== undefined) lines.push(`Pull request: ${item.link}`);
	if (item.note !== undefined && item.note.length > 0) lines.push(`Its note: ${item.note}`);
	lines.push(
		"Call session_graph for the whole picture. This is a status update, not a message, so there is no one to reply to.",
	);
	return lines.join("\n");
}

/** What the requester's model reads when a launch request it made reaches an outcome. */
function launchText(item: Extract<PendingItem, { kind: "launch" }>): string {
	return `Automatic upstream-launch update, written by no one: ${item.text} This is a status update, not a message, so there is no one to reply to.`;
}

const PR_EVENT_PHRASE: Record<Exclude<PrEvent, "review" | "comment">, string> = {
	merged: "was merged",
	closed: "was closed without merging",
	"ci-red": "has CI red on its head commit",
	"ci-green": "has CI green on its head commit",
	conflict: "conflicts with its base branch, so GitHub cannot merge it until it is rebased or the conflict is resolved",
	gone: "is gone from GitHub, which no longer finds it or its repository",
};

function prLink(owner: string, name: string, number: number): string {
	return `https://github.com/${owner}/${name}/pull/${number}`;
}

/** The short line a PR-watch event gets on its watcher's resume card. */
function prSummary(item: Extract<PendingItem, { kind: "pr" }>): string {
	const link = prLink(item.owner, item.name, item.number);
	if (item.event === "review") return `pull request ${link} got a review from ${item.reviewer}`;
	if (item.event === "comment") {
		return `pull request ${link} got a ${item.maintainer ? "maintainer comment" : "comment"} from ${item.author} (${item.association})`;
	}
	return `pull request ${link} ${PR_EVENT_PHRASE[item.event]}`;
}

/** What the watcher's model reads when a watched pull request reaches an event. */
function prText(item: Extract<PendingItem, { kind: "pr" }>): string {
	const lines = [`Automatic PR-watch update, written by no one: ${prSummary(item)}.`];
	if (item.event === "review") {
		lines.push(`Verdict: ${item.verdict}.`);
		if (item.body.length > 0) lines.push(`Review body: ${item.body}`);
	}
	if (item.event === "comment") {
		lines.push(`Comment: ${item.url}`);
		if (item.body.length > 0) lines.push(`Comment body: ${item.body}`);
	}
	if (item.event === "ci-red") lines.push(`Failing checks: ${item.checks.join(", ")}.`);
	lines.push("This is a status update, not a message, so there is no one to reply to.");
	return lines.join("\n");
}

const REGISTRY_NAMES: Record<ReleaseRegistry, string> = { "crates.io": "crates.io", github: "GitHub releases" };

/** The short line a subscription's report gets on its subscriber's resume card. */
function subscriptionSummary(item: Extract<PendingItem, { kind: "release" | "opened" }>): string {
	if (item.kind === "release") {
		return item.event === "gone"
			? `${item.package} is gone from ${REGISTRY_NAMES[item.registry]}`
			: `${item.package} ${item.version} was published on ${REGISTRY_NAMES[item.registry]}`;
	}
	return item.event === "gone"
		? `repository ${item.owner}/${item.name} is gone, so no pull request will be opened on it`
		: `pull request ${item.url} was opened on ${item.owner}/${item.name}`;
}

/** What the subscriber's model reads when its subscription reports. */
function subscriptionText(item: Extract<PendingItem, { kind: "release" | "opened" }>): string {
	const tool = item.kind === "release" ? "release_watch" : "pr_watch";
	const lines = [
		`Automatic ${item.kind === "release" ? "release-watch" : "PR-watch"} update, written by no one: ${subscriptionSummary(item)}.`,
	];
	if (item.kind === "release" && item.event === "published") {
		lines.push(`Published at ${item.publishedAt}${item.prerelease ? " as a pre-release" : ""}: ${item.url}`);
		if (item.requires.length > 0) lines.push(`It declares ${item.requires}, which the subscription asked for.`);
	}
	if (item.kind === "opened" && item.event === "opened") {
		lines.push(`Title: ${item.title}`);
		lines.push(
			`Author ${item.author}, head branch \`${item.head}\`, ${item.isDraft ? "a draft, " : ""}matching ${item.filter}.`,
		);
		lines.push(
			item.state === "OPEN"
				? "It is now watched like a pull request you add, so its reviews, comments, CI and merge reach you too."
				: `It is already ${item.state === "MERGED" ? "merged" : "closed"}, so it is not watched.`,
		);
	}
	if (item.kind === "opened" && item.event === "gone") lines.push(`The subscription asked for ${item.filter}.`);
	lines.push(
		`The subscription has ended. Call ${tool} add again to wait for another. This is a status update, not a message, so there is no one to reply to.`,
	);
	return lines.join("\n");
}

/** The short line a launch outcome gets on its requester's resume card. */
function launchSummary(owner: string, name: string, state: LaunchOutcomeState): string {
	const repo = `${owner}/${name}`;
	switch (state) {
		case "launched":
			return `the upstream launch for ${repo} opened a branch`;
		case "failed":
			return `the upstream launch for ${repo} failed`;
		case "cancelled":
			return `the upstream launch request for ${repo} was cancelled`;
		case "already-started":
			return `the upstream launch request for ${repo} was closed as already started`;
		case "expired":
			return `the upstream launch request for ${repo} expired`;
	}
}

/** A PNG's width and height from its IHDR chunk, or null when the bytes are not a PNG. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
	if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

function findChrome(): string | null {
	const configured = process.env.OMP_TELEGRAM_CHROME;
	if (configured !== undefined && existsSync(configured)) return configured;
	for (const candidate of [
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
		"/snap/bin/chromium",
	]) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/** Renders Mermaid text to a PNG with `mmdc`, shrinking it losslessly with `oxipng` when that is installed. */
async function renderMermaid(text: string): Promise<{ ok: true; png: Uint8Array } | { ok: false; error: string }> {
	mkdirSync(RENDER_DIR, { recursive: true, mode: 0o700 });
	const stamp = randomUUID();
	const input = join(RENDER_DIR, `${stamp}.mmd`);
	const output = join(RENDER_DIR, `${stamp}.png`);
	const puppeteer = join(RENDER_DIR, `${stamp}.puppeteer.json`);
	const settings = join(RENDER_DIR, `${stamp}.mermaid.json`);
	try {
		writeFileSync(input, text, { mode: 0o600 });
		// At its natural width, since fitting a wide graph into mmdc's 800-pixel page shrinks its text. Over its
		// text or edge cap, Mermaid draws a notice in place of the graph and mmdc still succeeds, so neither caps.
		const limits = { maxTextSize: Number.MAX_SAFE_INTEGER, maxEdges: Number.MAX_SAFE_INTEGER };
		writeFileSync(settings, JSON.stringify({ ...limits, flowchart: { useMaxWidth: false } }), { mode: 0o600 });
		const args = ["-i", input, "-o", output, "-c", settings, "-s", "2", "-b", "white"];
		const chrome = findChrome();
		if (chrome !== null) {
			writeFileSync(puppeteer, JSON.stringify({ executablePath: chrome }), { mode: 0o600 });
			args.push("-p", puppeteer);
		}
		try {
			await execFileAsync("mmdc", args, { cwd: homedir(), timeout: MMDC_TIMEOUT_MS });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			return {
				ok: false,
				error:
					code === "ENOENT"
						? "mmdc is not installed, so there is no diagram. Install it with `npm i -g @mermaid-js/mermaid-cli`."
						: `mmdc failed, so there is no diagram: ${clip((error as Error).message, 300)}`,
			};
		}
		await run("oxipng", ["-q", "-o", "2", "--strip", "safe", output]);
		return { ok: true, png: new Uint8Array(readFileSync(output)) };
	} finally {
		for (const path of [input, output, puppeteer, settings]) rmSync(path, { force: true });
	}
}

/** Colons are illegal in filenames on Windows and awkward in shells; the rest of ISO-8601 sorts as it reads. */
function utcStamp(at: number): string {
	return new Date(at)
		.toISOString()
		.replace(/\.\d{3}Z$/u, "Z")
		.replaceAll(":", "-");
}

/** Both ways a session is identified: the tag routing uses, the emoji the chat shows. */
function fileOwner(tag: string, emoji: string): string {
	const named = tag.length === 0 ? "unknown" : tag;
	return emoji.length === 0 ? named : `${named}-${emoji}`;
}

const STANDARD_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z__[^_]+__[^_]+__(?:u\d+__)?/u;

/**
 * One shape for every file this extension writes or uploads: when, what, whose, which update, then
 * the original name, so a chat search or a `grep` on any of those finds it.
 */
function standardFileName(parts: {
	at: number;
	kind: string;
	owner: string;
	updateId?: number;
	original: string;
}): string {
	// A file received from Telegram can be sent back, and two stacked prefixes name nothing extra.
	const bare = parts.original.replace(STANDARD_NAME, "");
	const dot = bare.lastIndexOf(".");
	const stem = (dot > 0 ? bare.slice(0, dot) : bare).replaceAll(/[^\w-]/gu, "_").slice(0, 60) || "file";
	const ext =
		dot > 0
			? bare
					.slice(dot)
					.replaceAll(/[^\w.]/gu, "_")
					.slice(0, 16)
			: "";
	const update = parts.updateId === undefined ? "" : `u${parts.updateId}__`;
	return `${utcStamp(parts.at)}__${parts.kind}__${parts.owner}__${update}${stem}${ext}`;
}

function loadConfig(): Config | null {
	if (!existsSync(CONFIG_PATH)) return null;
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	} catch {
		return null;
	}
	if (parsed === null || typeof parsed !== "object") return null;
	const raw = parsed as Record<string, unknown>;
	if (typeof raw.token !== "string" || !/^\d+:[A-Za-z0-9_-]{25,}$/u.test(raw.token)) return null;
	if (typeof raw.chatId !== "number") return null;
	return {
		token: raw.token,
		chatId: raw.chatId,
		offset: typeof raw.offset === "number" ? raw.offset : 0,
		quietSeconds: typeof raw.quietSeconds === "number" ? raw.quietSeconds : 45,
		notifyOnTurnEnd: raw.notifyOnTurnEnd !== false,
		streamDrafts: raw.streamDrafts !== false,
		// Opt-in: a permanently pinned message is too strong an opinion to impose by default.
		pinnedDashboard: raw.pinnedDashboard === true,
		dashboardSeconds: typeof raw.dashboardSeconds === "number" ? raw.dashboardSeconds : 30,
		userName: typeof raw.userName === "string" && raw.userName.trim().length > 0 ? raw.userName.trim() : null,
		leases: leasePolicyOf(raw.leases),
		github: {
			ownOwners: lowercaseNames(raw.github, "ownOwners") ?? [],
			coverageRequired: lowercaseNames(raw.github, "coverageRequired") ?? ["connetto-rs/connetto-rs"],
			alertWorkflows: alertWorkflowsOf(raw.github),
		},
		tts: ttsOf(raw.tts),
		stt: sttOf(raw.stt),
	};
}

function sttOf(raw: unknown): Config["stt"] {
	if (raw === null || typeof raw !== "object" || !("url" in raw)) return null;
	const { url } = raw;
	if (typeof url !== "string" || !/^https?:\/\/\S+$/u.test(url)) return null;
	const model = "model" in raw && typeof raw.model === "string" ? raw.model.trim() : "";
	return { url: url.replace(/\/+$/u, ""), model: model.length > 0 ? model : "phonon-2.5" };
}

function ttsOf(raw: unknown): Config["tts"] {
	if (raw === null || typeof raw !== "object" || !("url" in raw)) return null;
	const { url } = raw;
	if (typeof url !== "string" || !/^https?:\/\/\S+$/u.test(url)) return null;
	const voice = "voice" in raw && typeof raw.voice === "string" ? raw.voice.trim() : "";
	return { url: url.replace(/\/+$/u, ""), voice: voice.length > 0 ? voice : "default" };
}

function voiceModeOn(): boolean {
	try {
		const parsed: unknown = JSON.parse(readFileSync(VOICE_MODE_FILE, "utf8"));
		return typeof parsed === "object" && parsed !== null && "on" in parsed && parsed.on === true;
	} catch {
		return false;
	}
}

/** The valid `owner/name/file.yml` entries of `alertWorkflows`. A workflow file keeps its case, which GitHub compares. */
function alertWorkflowsOf(raw: unknown): AlertWorkflow[] {
	const entries = (raw as { alertWorkflows?: unknown } | null | undefined)?.alertWorkflows;
	if (!Array.isArray(entries)) return [];
	return entries.flatMap((entry) => {
		const [owner = "", name = "", file = "", ...rest] = typeof entry === "string" ? entry.trim().split("/") : [];
		const valid = OWNER_PART.test(owner) && NAME_PART.test(name) && WORKFLOW_FILE.test(file) && rest.length === 0;
		return valid ? [{ owner, name, file }] : [];
	});
}

/** The lowercased nonempty strings of the array under `key`, null when there is no array. */
function lowercaseNames(raw: unknown, key: string): string[] | null {
	if (raw === null || typeof raw !== "object") return null;
	const names = (raw as Record<string, unknown>)[key];
	return Array.isArray(names)
		? names
				.filter((name): name is string => typeof name === "string" && name.trim().length > 0)
				.map((name) => name.trim().toLowerCase())
		: null;
}

function leasePolicyOf(raw: unknown): LeasePolicy {
	const policy = { ...DEFAULT_LEASE_POLICY };
	if (typeof raw !== "object" || raw === null) return policy;
	for (const key of Object.keys(policy) as Array<keyof LeasePolicy>) {
		const value = (raw as Record<string, unknown>)[key];
		if (typeof value === "number" && Number.isFinite(value) && value >= 0) policy[key] = value;
	}
	return policy;
}

/**
 * Rewrites the config file with what `change` returns, or leaves it alone on null. Returns the
 * record the file holds afterwards, or null on a torn read, which the next caller retries.
 */
function patchConfig(
	change: (record: Record<string, unknown>) => Record<string, unknown> | null,
): Record<string, unknown> | null {
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	} catch {
		return null;
	}
	if (parsed === null || typeof parsed !== "object") return null;
	const record = parsed as Record<string, unknown>;
	const next = change(record);
	if (next === null) return record;
	writeFileAtomic(CONFIG_PATH, `${JSON.stringify(next, null, 2)}\n`, 0o600);
	return next;
}

/** `path` with the home directory written as `~`. */
function homeRelative(path: string): string {
	return path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path;
}

/** The card offering `release`: its text without any refusal note, and the text it shows now. */
interface UpdateCard {
	messageId: number;
	release: string;
	text: string;
	shown: string;
}

interface UpdateState {
	checkedAt: number;
	skipped: string | null;
	card: UpdateCard | null;
}

function readUpdateState(): UpdateState {
	const raw = readJsonFile(UPDATE_FILE) as Partial<Record<keyof UpdateState, unknown>> | null;
	const card = raw?.card as Partial<Record<keyof UpdateCard, unknown>> | null | undefined;
	return {
		checkedAt: typeof raw?.checkedAt === "number" ? raw.checkedAt : 0,
		skipped: typeof raw?.skipped === "string" ? raw.skipped : null,
		card:
			typeof card === "object" &&
			card !== null &&
			isTelegramMessageId(card.messageId) &&
			typeof card.release === "string" &&
			typeof card.text === "string" &&
			typeof card.shown === "string"
				? { messageId: card.messageId, release: card.release, text: card.text, shown: card.shown }
				: null,
	};
}

function changeUpdateState(change: Partial<UpdateState>): void {
	writePrivateJson(STATE_DIR, basename(UPDATE_FILE), { ...readUpdateState(), ...change });
}

/** Read from the file at each use, so `Stop checking` and a hand edit reach whichever process holds the lock. */
function updatesWanted(): boolean {
	return (readJsonFile(CONFIG_PATH) as { updates?: unknown } | null)?.updates !== "off";
}

interface TelegramFailure {
	method: string;
	status: number;
	description: string;
	/** Seconds Telegram asks to wait before repeating the request, given with a 429. */
	retryAfter?: number;
}

interface TelegramEnvelope {
	ok?: unknown;
	result?: unknown;
	description?: unknown;
	parameters?: { retry_after?: unknown };
}

/** Set while a tool the agent is blocked on runs, so its calls refuse a long throttle instead of waiting it out. */
const agentWaiting = new AsyncLocalStorage<true>();
/** Set for work nobody waits on, such as the board, crash cards and unpin retries, which yields to everything else. */
const backgroundWork = new AsyncLocalStorage<true>();
/** Tells whether the message `deliverUntilTaken` is sending is still current. An outdated one is not sent again. */
const stillCurrent = new AsyncLocalStorage<() => boolean>();
/** Telegram's deadline and the pacing that follows it, shared by every omp process. */
const THROTTLE_FILE = join(STATE_DIR, "throttle.json");
/** Held for the instant a process reads and rewrites `THROTTLE_FILE`, so two claims never book one slot. */
const THROTTLE_LOCK_FILE = join(STATE_DIR, "throttle.lock");
/** The lock is held for a synchronous read and write, so one this old belongs to a process that died holding it. */
const THROTTLE_LOCK_STALE_MS = 2_000;
/** Methods that neither wait on nor write the chat-wide throttle. */
const THROTTLE_EXEMPT: Record<string, true> = {
	answerCallbackQuery: true,
	getFile: true,
	getUpdates: true,
	sendChatAction: true,
	setMyCommands: true,
	setChatMenuButton: true,
};
/** The longest a tool the agent is blocked on waits out the shared throttle before its call is refused. */
const AGENT_THROTTLE_WAIT_MS = 30_000;
/** One send per second, the most Telegram's FAQ allows a bot in one chat. */
const PACE_GAP_MS = 1_000;
/** How long past Telegram's deadline sends stay paced, so the sends it held back cannot burst into the next 429. */
const PACE_TAIL_MS = 30_000;

/**
 * `until` is Telegram's deadline. Until `paceUntil` every send takes a slot, and `next` is the first slot no send
 * has booked yet.
 */
interface ThrottleState {
	until: number;
	paceUntil: number;
	next: number;
}

function readThrottle(): ThrottleState {
	const raw = readJsonFile(THROTTLE_FILE) as Partial<Record<keyof ThrottleState, unknown>> | null;
	const at = (value: unknown): number => (typeof value === "number" ? value : 0);
	return { until: at(raw?.until), paceUntil: at(raw?.paceUntil), next: at(raw?.next) };
}

/** Runs `change` on the shared throttle state while holding `THROTTLE_LOCK_FILE`, and writes back what it returns. */
async function changeThrottle<T>(
	change: (state: ThrottleState) => { state: ThrottleState | null; result: T },
): Promise<T> {
	const lock = resolve(THROTTLE_LOCK_FILE);
	if (!lock.startsWith(`${resolve(STATE_DIR)}${sep}`))
		throw new Error("The throttle lock lies outside the state directory");
	return withFileLock(lock, THROTTLE_LOCK_STALE_MS, () => {
		const { state, result } = change(readThrottle());
		if (state !== null) writeFileAtomic(THROTTLE_FILE, JSON.stringify(state), 0o600);
		return result;
	});
}

/** Seconds the shared throttle and the slots booked after it still hold a send back, for a refusal. Empty when none. */
function throttleNote(): string {
	const state = readThrottle();
	const now = Date.now();
	const left = Math.ceil((Math.max(state.until, now < state.paceUntil ? state.next : 0) - now) / 1000);
	return left > 0 ? ` Telegram is throttling this bot for ${left} more ${left === 1 ? "second" : "seconds"}.` : "";
}

/** The first failure of the current Telegram outage, shared by every omp process and removed by Telegram's next answer. */
const OUTAGE_FILE = join(STATE_DIR, "outage.json");

/** Records how Telegram fails, keeping the first failure so the outage's age stays true. */
function noteOutage(how: string): void {
	if (readJsonFile(OUTAGE_FILE) !== null) return;
	writeFileAtomic(OUTAGE_FILE, JSON.stringify({ since: Date.now(), how: clip(how, 120) }), 0o600);
}

/** Ends the outage, since Telegram answered. */
function endOutage(): void {
	if (existsSync(OUTAGE_FILE)) removePrivateStatePath(STATE_DIR, STATE_DIR, basename(OUTAGE_FILE));
}

/** How long Telegram has been down, for a tool result. Empty while it answers. */
function outageNote(): string {
	const raw = readJsonFile(OUTAGE_FILE) as { since?: unknown; how?: unknown } | null;
	if (typeof raw?.since !== "number" || typeof raw.how !== "string") return "";
	const minutes = Math.max(1, Math.round((Date.now() - raw.since) / 60_000));
	return ` Telegram has been down for ${minutes} ${minutes === 1 ? "minute" : "minutes"} and ${raw.how}, so nothing reaches the chat until it answers again.`;
}

/**
 * Waits until a non-exempt call may go, and returns null, or returns the time that holds it back when it must be
 * refused instead, as an outdated message always is. After a 429 every waiting send would fire in the same instant
 * the deadline passes and earn the next 429, so until `paceUntil` each takes a slot one `PACE_GAP_MS` after the
 * last. Background work takes only a slot nobody has booked ahead of it, so answers, cards and turn ends go first.
 */
async function admit(lifetime?: AbortSignal): Promise<number | null> {
	const agent = agentWaiting.getStore() === true;
	const background = backgroundWork.getStore() === true;
	let slot = 0;
	for (;;) {
		const state = readThrottle();
		const now = Date.now();
		const ending = lifetime?.aborted === true;
		if (stillCurrent.getStore()?.() === false) return Math.max(state.until, now);
		if (now < state.until) {
			if (ending || (agent && state.until - now > AGENT_THROTTLE_WAIT_MS)) return state.until;
			// A new 429 voids the slot, which was booked against the old deadline.
			slot = 0;
			await sleepMs(Math.min(250, state.until - now));
			continue;
		}
		if (slot > 0) {
			if (now >= slot) return null;
			if (ending) return slot;
			await sleepMs(Math.min(250, slot - now));
			continue;
		}
		if (now >= state.paceUntil) return null;
		const booked = await changeThrottle((current) => {
			const at = Date.now();
			const free = Math.max(at, current.until, current.next);
			if ((background || ending) && free > at) return { state: null, result: null };
			return { state: { ...current, next: free + PACE_GAP_MS }, result: free };
		});
		if (booked === null) {
			if (ending) return Math.max(state.next, now);
			await sleepMs(250);
			continue;
		}
		if (agent && booked - Date.now() > AGENT_THROTTLE_WAIT_MS) return booked;
		slot = booked;
	}
}

/** Retries a short throttle once by re-invoking `send`, whose request body is spent by its first attempt. */
async function sendWithRetry(
	method: string,
	send: () => Promise<Response>,
	lifetime?: AbortSignal,
): Promise<{ response: Response; envelope: TelegramEnvelope | null }> {
	const exempt = Object.hasOwn(THROTTLE_EXEMPT, method);
	for (let attempt = 0; ; attempt++) {
		const heldUntil = exempt ? null : await admit(lifetime);
		if (heldUntil !== null) {
			const retryAfter = Math.max(1, Math.ceil((heldUntil - Date.now()) / 1000));
			return {
				response: new Response(null, { status: 429 }),
				envelope: {
					ok: false,
					description: `Too Many Requests: retry after ${retryAfter}, held back because Telegram told an omp session to wait`,
					parameters: { retry_after: retryAfter },
				},
			};
		}
		let response: Response;
		try {
			response = await send();
		} catch (error) {
			// A shutdown aborts its own calls, which says nothing about Telegram.
			if (lifetime?.aborted !== true) noteOutage("cannot be reached");
			throw error;
		}
		const payload: unknown = await response.json().catch(() => null);
		const envelope = payload !== null && typeof payload === "object" ? (payload as TelegramEnvelope) : null;
		if (response.status >= 500) {
			const description = typeof envelope?.description === "string" ? ` ${envelope.description}` : "";
			noteOutage(`answers ${response.status}${description}`);
		} else if (response.status !== 429) {
			endOutage();
		}
		const retryAfter = envelope?.parameters?.retry_after;
		if (!exempt && response.status === 429 && typeof retryAfter === "number") {
			const until = Date.now() + retryAfter * 1000;
			await changeThrottle((current) => ({
				state:
					until > current.until
						? { ...current, until, paceUntil: Math.max(current.paceUntil, until + PACE_TAIL_MS) }
						: null,
				result: undefined,
			}));
		}
		if (attempt > 0 || response.status !== 429 || typeof retryAfter !== "number" || retryAfter > 30) {
			return { response, envelope };
		}
		if (exempt) await sleepMs((retryAfter + 0.5) * 1000);
	}
}

/**
 * The one place a Telegram call is made. Every caller decides what a failure means from the
 * description, rather than from the bare absence of a result.
 */
async function callTelegramRaw<T>(
	config: Config,
	method: string,
	body: Record<string, unknown>,
	timeoutMs: number,
	onFailure: (failure: TelegramFailure) => void,
): Promise<T | null> {
	const { response, envelope } = await sendWithRetry(
		method,
		() =>
			fetch(`https://api.telegram.org/bot${config.token}/${method}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(timeoutMs),
			}),
		config.lifetime,
	);
	if (!response.ok || envelope === null || envelope.ok !== true) {
		const retryAfter = envelope?.parameters?.retry_after;
		onFailure({
			method,
			status: response.status,
			description: typeof envelope?.description === "string" ? envelope.description : "no description",
			...(typeof retryAfter === "number" && retryAfter >= 0 ? { retryAfter } : {}),
		});
		return null;
	}
	return envelope.result as T;
}

/** Renders the keyboard for one question. Selected labels get a check mark so multi-select reads correctly. */
function questionKeyboard(ask: PendingAsk, question: AskQuestion): InlineButton[][] {
	const chosen = ask.selected[ask.index] ?? new Set<string>();
	const optionButtons = question.options.map((option, optionIndex) => {
		const mark = question.multi === true && chosen.has(option.label) ? "[x] " : "";
		const stance = stanceOf(question, option, optionIndex);
		const suffix = stance === null ? "" : ` ${stance.marker}`;
		const button: InlineButton = {
			text: buttonText(`${mark}${option.label}`, suffix),
			callback_data: `o:${ask.askId}:${ask.index}:${optionIndex}`,
		};
		if (stance?.style !== undefined) button.style = stance.style;
		return button;
	});
	const rows = packRows(optionButtons);
	if (question.multi === true) {
		rows.push([{ text: "Done", callback_data: `d:${ask.askId}:${ask.index}`, style: "success" }]);
	}
	return rows;
}

function deadButton(text: string): InlineButton {
	return { text: buttonText(text), callback_data: SETTLED_CALLBACK, disabled: {} };
}

/** What a settled card keeps of its buttons: the tapped ones, ticked and dead. */
function chosenKeyboard(labels: string[]): InlineButton[][] {
	return packRows(labels.map((label) => deadButton(`\u2713 ${label}`)));
}

/** The one dead button of a card that closed without a tap, naming the reason. */
function closedKeyboard(reason: string): InlineButton[][] {
	return [[deadButton(reason)]];
}

const execFileAsync = promisify(execFile);

/** Runs `command` from the home directory, because the omp process may sit in a worktree deleted since it started. */
async function run(command: string, args: string[], timeout = 300_000): Promise<RunResult> {
	try {
		const { stdout } = await execFileAsync(command, args, {
			cwd: homedir(),
			encoding: "utf8",
			timeout,
			maxBuffer: 64 * 1024 * 1024,
		});
		return { ok: true, stdout: stdout.toString().trim(), stderr: "" };
	} catch (error) {
		const e = error as { stdout?: unknown; stderr?: unknown; message?: string };
		const text = (value: unknown): string => (value === undefined || value === null ? "" : value.toString().trim());
		return { ok: false, stdout: text(e.stdout), stderr: text(e.stderr) || e.message || "command failed" };
	}
}

let githubLogin: Promise<string> | undefined;

async function ownsGithubRepository(cfg: Config, owner: string): Promise<boolean> {
	if (cfg.github.ownOwners.includes(owner.toLowerCase())) return true;
	githubLogin ??= run("gh", ["api", "user", "--jq", ".login"], ACTION_REQUEST_TIMEOUT_MS).then((result) =>
		result.ok ? result.stdout.toLowerCase() : "",
	);
	return owner.toLowerCase() === (await githubLogin);
}

async function githubJson<T>(args: string[]): Promise<T> {
	const result = await run("gh", args, ACTION_REQUEST_TIMEOUT_MS);
	if (!result.ok) throw new Error(clip(result.stderr, 400));
	try {
		return JSON.parse(result.stdout) as T;
	} catch {
		throw new Error("GitHub returned unreadable data");
	}
}

/** The pull requests of an organization merged on one day, given as 2026-01-31. */
async function searchMerges(org: string, day: string): Promise<Merge[]> {
	const query =
		"query($q: String!, $endCursor: String) { search(query: $q, type: ISSUE, first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { url headRefName mergedAt } } } }";
	const found = await run(
		"gh",
		[
			"api",
			"graphql",
			"--paginate",
			"-f",
			`query=${query}`,
			"-f",
			`q=org:${org} is:pr merged:${day}`,
			"--jq",
			".data.search.nodes[]",
		],
		ACTION_REQUEST_TIMEOUT_MS,
	);
	if (!found.ok) throw new Error(clip(found.stderr, 200));
	return found.stdout
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const pull = JSON.parse(line) as { url: string; headRefName: string; mergedAt: string };
			return { url: pull.url, branch: pull.headRefName, at: Date.parse(pull.mergedAt) };
		});
}

/** How many merges since the freeze of a task were plan work, and how many were not. */
async function mergeCounts(slug: string, freeze: Freeze, rows: string[]): Promise<string> {
	mkdirSync(MERGES_DIR, { recursive: true, mode: 0o700 });
	const merges = await readMerges(join(MERGES_DIR, `${slug}.json`), freeze, Date.now(), (day) =>
		searchMerges(freeze.org, day),
	);
	const recorded = new Map<string, string>();
	for (const request of allRequests()) {
		if (request.kind === "pr" && request.url !== "" && request.slice !== undefined)
			recorded.set(request.url.toLowerCase(), request.slice);
	}
	const { plan, other } = countMerges(merges, freeze, rows, recorded);
	return `${plan} plan ${plan === 1 ? "merge" : "merges"} and ${other} ${other === 1 ? "other" : "others"}`;
}

async function invalidGithubLabels(repo: string, labels: string[]): Promise<string> {
	const available = await githubJson<Array<{ name: string }>>([
		"label",
		"list",
		"-R",
		repo,
		"--limit",
		"1000",
		"--json",
		"name",
	]);
	const valid = available.map((label) => label.name);
	const unknown = labels.filter((label) => !valid.includes(label));
	return unknown.length > 0
		? `Unknown labels ${unknown.join(", ")}. Choose repository labels ${valid.join(", ") || "(none)"}.`
		: "";
}

function parseIssueYaml(source: string): unknown {
	return (globalThis as typeof globalThis & { Bun: { YAML: { parse(text: string): unknown } } }).Bun.YAML.parse(source);
}

async function issueTemplates(repo: string): Promise<{ repo: string; names: string[]; blank: boolean }> {
	type Entry = { name: string; type: string };
	const entries = async (repository: string): Promise<Entry[]> => {
		const result = await run(
			"gh",
			["api", `repos/${repository}/contents/.github/ISSUE_TEMPLATE`],
			ACTION_REQUEST_TIMEOUT_MS,
		);
		if (!result.ok) {
			if (/HTTP 404/u.test(result.stderr)) return [];
			throw new Error(clip(result.stderr, 400));
		}
		return JSON.parse(result.stdout) as Entry[];
	};
	let source = repo;
	let files = await entries(source);
	if (files.length === 0) {
		source = `${repo.split("/")[0]}/.github`;
		files = await entries(source);
	}
	const configuration = files.find((entry) => entry.type === "file" && /^config\.ya?ml$/iu.test(entry.name));
	const settings = configuration
		? (parseIssueYaml(await issueTemplateText(source, configuration.name)) as { blank_issues_enabled?: boolean } | null)
		: null;
	const names = files
		.filter(
			(entry) => entry.type === "file" && /\.(md|ya?ml)$/iu.test(entry.name) && !/^config\.ya?ml$/iu.test(entry.name),
		)
		.map((entry) => entry.name);
	return { repo: source, names, blank: settings?.blank_issues_enabled !== false };
}

async function issueTemplateText(repo: string, template: string): Promise<string> {
	const file = await githubJson<{ content: string; encoding: string }>([
		"api",
		`repos/${repo}/contents/.github/ISSUE_TEMPLATE/${encodeURIComponent(template)}`,
	]);
	if (file.encoding !== "base64" || typeof file.content !== "string")
		throw new Error("GitHub did not return the template contents");
	return Buffer.from(file.content, "base64").toString("utf8");
}

/** Resolves the repository owning a PR's branch within its fork network. */
async function prHeadRepository(repo: string, head: string): Promise<string> {
	const separator = head.indexOf(":");
	let headRepo = repo;
	if (separator >= 0 && head.slice(0, separator).toLowerCase() !== repo.split("/")[0]?.toLowerCase()) {
		const repository = await githubJson<{ source?: { full_name: string } }>(["api", `repos/${repo}`]);
		const network = repository.source?.full_name ?? repo;
		if (network.split("/")[0]?.toLowerCase() === head.slice(0, separator).toLowerCase()) headRepo = network;
		else {
			const pages = await githubJson<Array<Array<{ full_name: string; owner: { login: string } }>>>([
				"api",
				`repos/${network}/forks?per_page=100`,
				"--paginate",
				"--slurp",
			]);
			const fork = pages
				.flat()
				.find((candidate) => candidate.owner.login.toLowerCase() === head.slice(0, separator).toLowerCase());
			if (fork === undefined)
				throw new Error(
					"The head owner has no fork of this repository. Supply a pushed branch in the repository's fork network.",
				);
			headRepo = fork.full_name;
		}
	}
	return headRepo;
}

/** Lists the Cargo manifests of a commit as paths keyed by blob. */
async function cargoManifests(repo: string, sha: string): Promise<Map<string, string>> {
	const listing = await githubJson<{ truncated: boolean; tree: { path: string; type: string; sha: string }[] }>([
		"api",
		`repos/${repo}/git/trees/${sha}?recursive=1`,
	]);
	if (listing.truncated) throw new Error(`GitHub lists only part of the files of ${sha}.`);
	return new Map(
		listing.tree
			.filter((entry) => entry.type === "blob" && /(?:^|\/)Cargo\.toml$/u.test(entry.path))
			.map((entry) => [entry.sha, entry.path]),
	);
}

/** Reads the branch dependencies of manifests in one query. */
async function manifestDependencies(repo: string, manifests: ReadonlyMap<string, string>) {
	if (manifests.size === 0) return [];
	const { TOML } = (globalThis as typeof globalThis & { Bun: { TOML: { parse(text: string): unknown } } }).Bun;
	const [owner, name] = repo.split("/");
	const blobs = [...manifests.keys()].map((sha, index) => `b${index}: object(oid: "${sha}") { ... on Blob { text } }`);
	const answer = await githubJson<{ data: { repository: Record<string, { text: string | null } | null> } }>([
		"api",
		"graphql",
		"-f",
		`query=query { repository(owner: "${owner}", name: "${name}") { ${blobs.join(" ")} } }`,
	]);
	return [...manifests.values()].flatMap((path, index) => {
		const text = answer.data.repository[`b${index}`]?.text;
		if (typeof text !== "string") throw new Error(`GitHub did not return ${path}.`);
		try {
			return branchDependencies(path, text, TOML.parse);
		} catch {
			// Cargo builds nothing from a manifest it cannot parse, such as a test fixture.
			return [];
		}
	});
}

/** Reads the default branch of a dependency's repository on any git host. */
async function dependencyDefaultBranch(url: string): Promise<string> {
	const key = gitRepositoryKey(url);
	const result = key.startsWith("github.com/")
		? await run(
				"gh",
				["api", `repos/${key.slice("github.com/".length)}`, "--jq", ".default_branch"],
				ACTION_REQUEST_TIMEOUT_MS,
			)
		: await run(
				"env",
				[
					"GIT_TERMINAL_PROMPT=0",
					"GIT_SSH_COMMAND=ssh -oBatchMode=yes",
					"git",
					"ls-remote",
					"--symref",
					"--",
					url,
					"HEAD",
				],
				ACTION_REQUEST_TIMEOUT_MS,
			);
	const branch = key.startsWith("github.com/")
		? result.stdout
		: /^ref: refs\/heads\/(.+)\tHEAD$/mu.exec(result.stdout)?.[1];
	if (!result.ok || !branch)
		throw new Error(`The default branch of ${url} could not be read. ${clip(result.stderr, 200)}`.trim());
	return branch;
}

/**
 * Says why the git dependencies a head adds hold its merge, empty when none does. `settled` is false when the
 * manifests could not be compared, so the answer has to be asked for again.
 */
async function dependencyHoldOf(
	repo: string,
	base: string,
	head: { repo: string; ref: string; sha: string },
): Promise<{ hold: string; settled: boolean }> {
	try {
		const manifests = await cargoManifests(head.repo, head.sha);
		if (manifests.size === 0) return { hold: "", settled: true };
		const comparison = await githubJson<{ base_commit: { sha: string }; merge_base_commit: { sha: string } }>([
			"api",
			`repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head.ref)}`,
		]);
		const commits = [...new Set([comparison.base_commit.sha, comparison.merge_base_commit.sha])];
		const carried = new Map(
			(await Promise.all(commits.map((commit) => cargoManifests(repo, commit)))).flatMap((entries) => [...entries]),
		);
		const changed = new Map([...manifests].filter(([sha]) => !carried.has(sha)));
		const candidates = await manifestDependencies(head.repo, changed);
		if (candidates.length === 0) return { hold: "", settled: true };
		const added = addedBranchDependencies(candidates, await manifestDependencies(repo, carried));
		const repositories = new Map(added.map(({ git }) => [gitRepositoryKey(git), git]));
		const defaults = new Map(
			await Promise.all(
				[...repositories].map(async ([key, url]) => [key, await dependencyDefaultBranch(url)] as const),
			),
		);
		const held = added.filter(({ git, branch }) => defaults.get(gitRepositoryKey(git)) !== branch);
		return { hold: describeHeldDependencies(held), settled: true };
	} catch (error) {
		return {
			hold: `The Cargo manifests could not be compared with the base, which holds the merge until they are. ${clip(String(error), 400)}`,
			settled: false,
		};
	}
}

async function prHeadSha(repo: string, head: string): Promise<string> {
	const headRepo = await prHeadRepository(repo, head);
	const separator = head.indexOf(":");
	const branch = separator < 0 ? head : head.slice(separator + 1);
	const remote = await githubJson<{ commit?: { sha?: string } }>([
		"api",
		`repos/${headRepo}/branches/${encodeURIComponent(branch)}`,
	]);
	const sha = remote.commit?.sha;
	if (typeof sha !== "string" || !/^[a-f0-9]{40,64}$/iu.test(sha))
		throw new Error("The head branch is not on GitHub. Push it before proposing the PR.");
	return sha;
}

async function openPrForHead(repo: string, head: string): Promise<string> {
	const separator = head.indexOf(":");
	const owner = separator < 0 ? repo.split("/")[0] : head.slice(0, separator);
	const branch = separator < 0 ? head : head.slice(separator + 1);
	const found = await githubJson<Array<{ url: string; headRepositoryOwner: { login: string } }>>([
		"pr",
		"list",
		"-R",
		repo,
		"--head",
		branch,
		"--state",
		"open",
		"--limit",
		"10000",
		"--json",
		"url,headRepositoryOwner",
	]);
	if (
		!Array.isArray(found) ||
		found.some(
			(pr) =>
				typeof pr.url !== "string" ||
				prWatchKeyOf(pr.url) === null ||
				typeof pr.headRepositoryOwner?.login !== "string",
		)
	)
		throw new Error("GitHub returned an unreadable PR list");
	return found.find((pr) => pr.headRepositoryOwner.login.toLowerCase() === owner?.toLowerCase())?.url ?? "";
}

async function prTemplates(repo: string): Promise<string> {
	type Entry = { name: string; path: string; type: string };
	const entries = (path: string): Promise<Entry[]> =>
		githubJson(["api", `repos/${repo}/contents${path.length > 0 ? `/${path}` : ""}`]);
	const root = await entries("");
	const locations = [root];
	for (const entry of root) {
		if (entry.type === "dir" && [".github", "docs"].includes(entry.name.toLowerCase()))
			locations.push(await entries(entry.path));
	}
	const templates: string[] = [];
	for (const location of locations) {
		for (const entry of location) {
			if (entry.type === "file" && /^pull_request_template\.md$/iu.test(entry.name)) templates.push(entry.path);
			if (entry.type === "dir" && entry.name.toLowerCase() === "pull_request_template") {
				for (const template of await entries(entry.path)) {
					if (template.type === "file" && /\.md$/iu.test(template.name)) templates.push(template.path);
				}
			}
		}
	}
	return templates.join(", ") || "none";
}

/** A pause between subprocess retries that yields the thread, so the Telegram poller keeps running. */
async function sleepMs(ms: number): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The hash of the extension files a process loaded. omp keeps the code of a merge from before in every
 * process it started, so a process re-reads these files each tick and compares the hash with its own. Every module
 * beside `index.ts` counts, so a merge that only adds one still reads as new code to every older process, and the
 * first six keep their historical order so processes started before modules were listed agree on the hash.
 */
function codeStampOfFiles(): string {
	const known = ["index.ts", "render.ts", "graph.ts", "priority.ts", "lease.ts", "lock.ts"];
	const extra = readdirSync(EXTENSION_DIR)
		.filter((name) => name.endsWith(".ts") && !known.includes(name))
		.sort();
	const hash = createHash("sha256");
	for (const name of [...known, ...extra]) {
		hash.update(readFileSync(new URL(`./${name}`, import.meta.url).pathname));
	}
	return hash.digest("hex");
}

/** The parent of `pid`, 0 when the kernel says none: the field after the last `)` of `/proc/pid/stat`. */
function parentOf(pid: number): number {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		const ppid = Number(fields[1]);
		return Number.isFinite(ppid) ? ppid : 0;
	} catch {
		return 0;
	}
}

/** The first three words of a command line, enough to tell omp's own children from anything else. */
type ChildArgv = [program: string, flag: string, script: string];

/**
 * For every parent the kernel currently knows, the start of its children's command lines, in one scan of the
 * root of /proc, where a process's children live and not under its own directory.
 */
function childArgvByParent(): Map<number, ChildArgv[]> {
	const out = new Map<number, ChildArgv[]>();
	let names: string[];
	try {
		names = readdirSync("/proc");
	} catch {
		return out;
	}
	for (const name of names) {
		if (!/^\d+$/u.test(name)) continue;
		const child = Number(name);
		const parent = parentOf(child);
		if (parent <= 0) continue;
		let words: string[] = [];
		try {
			words = readFileSync(`/proc/${child}/cmdline`, "utf8").split("\0");
		} catch {}
		const [program = "", flag = "", script = ""] = words;
		const children = out.get(parent) ?? [];
		children.push([program, flag, script]);
		out.set(parent, children);
	}
	return out;
}

/**
 * Whether a child is one of omp's own: a `__omp_worker_` process, named as the program or as the omp binary's first
 * argument, or the Python eval kernel, which omp runs as `python -u <tmp>/omp-python-runner-<uid>/runner-<id>.py`.
 */
function isOmpWorker([program, flag, script]: ChildArgv): boolean {
	if (program.startsWith("__omp_worker_") || flag.startsWith("__omp_worker_")) return true;
	return flag === "-u" && basename(dirname(script)).startsWith("omp-python-runner-");
}

/** Polls `probe` until it holds or `limitMs` is up, measured on the clock the tests advance. */
async function waitUntil(probe: () => Promise<boolean> | boolean, limitMs: number): Promise<boolean> {
	const deadline = Date.now() + limitMs;
	for (;;) {
		if (await probe()) return true;
		if (Date.now() >= deadline) return false;
		await sleepMs(500);
	}
}

/** Failures already announced, by id and reason, so a retried wave does not report the same trouble twice. */
const reportedRestartFailures = new Map<string, string>();

/** A remote url names `owner/name` whether it is ssh or https, with or without `.git`. */
function sameRepo(url: string, repo: string): boolean {
	const normalised = url
		.trim()
		.replace(/\.git$/u, "")
		.toLowerCase();
	const target = repo.toLowerCase();
	return normalised.endsWith(`:${target}`) || normalised.endsWith(`/${target}`);
}

/** Where one remote fetches from and pushes to, which differ when it has a `pushurl`. */
interface RemoteUrls {
	fetch: string;
	push: string;
}

/** Remote names and their urls, as `git remote -v` lists them. */
function parseRemotes(listing: string): Map<string, RemoteUrls> {
	const remotes = new Map<string, RemoteUrls>();
	for (const line of listing.split("\n")) {
		const match = /^(\S+)\t(\S+) \((fetch|push)\)$/u.exec(line);
		if (match?.[1] === undefined || match[2] === undefined) continue;
		const urls = remotes.get(match[1]) ?? { fetch: match[2], push: match[2] };
		urls[match[3] === "push" ? "push" : "fetch"] = match[2];
		remotes.set(match[1], urls);
	}
	return remotes;
}

function remoteFor(remotes: Map<string, RemoteUrls>, repo: string, side: keyof RemoteUrls): string | undefined {
	for (const [name, urls] of remotes) if (sameRepo(urls[side], repo)) return name;
	return undefined;
}

/** The first preferred name no remote holds, numbered past the first preference when all are held. */
function freeRemoteName(remotes: ReadonlyMap<string, unknown>, preferred: string[]): string {
	const free = preferred.find((name) => !remotes.has(name));
	if (free !== undefined) return free;
	let n = 2;
	while (remotes.has(`${preferred[0]}-${n}`)) n++;
	return `${preferred[0]}-${n}`;
}

/** Excludes a path through the checkout's private exclude, shared across worktrees, never through tracked `.gitignore`. */
function excludePath(gitDirectory: string, entry: string): boolean {
	const file = join(gitDirectory, "info", "exclude");
	let current = "";
	try {
		current = readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
	}
	if (current.split("\n").some((line) => line.trim() === entry.trim())) return true;
	try {
		mkdirSync(join(gitDirectory, "info"), { recursive: true });
		writeFileSync(file, `${current}${current.length === 0 || current.endsWith("\n") ? "" : "\n"}${entry}\n`);
		return true;
	} catch {
		return false;
	}
}

/** A short kebab identifier for the branch and worktree, derived from the problem when the caller gives none. */
function upstreamSlug(text: string, name: string): string {
	const base = text
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, "-")
		.replace(/^-+|-+$/gu, "")
		.slice(0, 40)
		.replace(/-+$/u, "");
	return base.length > 0 ? base : `${name.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}-fix`;
}

interface LaunchArgs {
	owner: string;
	name: string;
	slug: string;
	doc: string;
	problem: string;
}

const THINKING_SUFFIX = /:(off|minimal|low|medium|high|xhigh|max|auto)$/u;

const MODEL_PROPOSAL =
	"Optional `model` proposes the model the launched session runs on, written the way `omp --model` takes it, such as `provider/id`, a bare id or a role alias like `@smol`, each with an optional `:level` thinking suffix. It needs `modelReason`, one sentence on the card saying why that model suits the work. The card then offers Launch on that model beside Launch on the default model, and a launch on the proposed model first checks that its server answers. Propose a cheaper or local model, such as the one the `smol` role names as `@smol:high`, whenever the work is well defined, easy to measure and fully described by the prompt or request document, such as a rebase, a mechanical refactor, a version bump or a fix whose reproduction proves it. Leave `model` out when the work needs judgement the prompt cannot spell out.";

/** Resolves the model an agent proposes for a launched session, or explains the refusal. Neither field means none. */
function proposeModel(
	ctx: ExtensionContext,
	model: unknown,
	reason: unknown,
): { ok: true; model: ProposedModel | null } | { ok: false; error: string } {
	const selector = typeof model === "string" ? model.trim() : "";
	const why = typeof reason === "string" ? reason.trim() : "";
	if (selector.length === 0) {
		if (why.length === 0) return { ok: true, model: null };
		return {
			ok: false,
			error: "`modelReason` needs a `model` to explain. Pass both, or neither to launch on the default model.",
		};
	}
	if (why.length === 0) return { ok: false, error: "Give `modelReason`, one sentence on why `model` suits this work." };
	const resolved = ctx.models.resolve(selector);
	if (resolved === undefined) {
		return {
			ok: false,
			error: `No available model matches \`${selector}\`. Pass a provider/id, a bare id or a role alias such as @smol, optionally with a :level suffix.`,
		};
	}
	const level = THINKING_SUFFIX.exec(selector)?.[1];
	return {
		ok: true,
		model: {
			selector,
			name: level === undefined ? resolved.name : `${resolved.name} \u00B7 ${level}`,
			reason: why,
			baseUrl: resolved.baseUrl,
			defaultName: ctx.models.resolve("@default")?.name ?? "the default model",
		},
	};
}

/** The name of the model a tapped launch runs on, empty when the card proposed none. */
function launchedOn(choice: ModelChoice): string {
	if (choice.model === null) return "";
	return choice.launchModel.length > 0 ? choice.model.name : choice.model.defaultName;
}

/**
 * Asks the proposed model's server for any answer, so a launch on a stopped local server fails before any
 * work. Empty when it answered or when the launch runs on the default model.
 */
async function probeModelServer(choice: ModelChoice): Promise<string> {
	const model = choice.model;
	if (model === null || choice.launchModel.length === 0 || model.baseUrl.length === 0) return "";
	try {
		const response = await fetch(model.baseUrl, { signal: AbortSignal.timeout(5_000) });
		await response.body?.cancel();
		return "";
	} catch (error) {
		const cause =
			error instanceof Error && typeof error.cause === "object" && error.cause !== null && "code" in error.cause
				? error.cause.code
				: undefined;
		return `The server of ${model.name} at ${model.baseUrl} did not answer (${typeof cause === "string" ? cause : String(error)}). Start it, or launch on ${model.defaultName}.`;
	}
}

/** Where the branch goes: the user's own repository, a target the user may push to, or the user's fork. */
type LaunchMode = "own" | "maintainer" | "fork";

type LaunchOutcome =
	| {
			ok: true;
			owner: string;
			name: string;
			login: string;
			mode: LaunchMode;
			pushRepo: string;
			pushRemote: string;
			created: boolean;
			clonePath: string;
			worktreePath: string;
			branch: string;
			/** Where the tab opened, as `session:window`. */
			tab: string;
			/** The id of the launch record the child claims. */
			launch: string;
	  }
	| { ok: false; error: string };

/** Validates the tool's parameters into launch arguments, or an error string a caller reports verbatim. */
function validateLaunchParams(
	p: { repo?: unknown; document?: unknown; problem?: unknown; slug?: unknown },
	cwd: string,
): { ok: true; args: LaunchArgs; docPath: string } | { ok: false; error: string } {
	const repo = typeof p.repo === "string" ? p.repo.trim() : "";
	const match = /^([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)$/u.exec(repo);
	if (match === null) return { ok: false, error: `repo must be the uphill repository as "owner/name", not "${repo}"` };
	const owner = match[1] ?? "";
	const name = match[2] ?? "";
	const document = typeof p.document === "string" ? p.document.trim() : "";
	const docPath = document.length > 0 ? resolve(cwd, document) : "";
	if (docPath.length === 0 || !existsSync(docPath)) {
		return {
			ok: false,
			error: `no request document at ${docPath || "(empty path)"}; write the upstream request document first, then pass its path`,
		};
	}
	let doc = "";
	try {
		doc = readFileSync(docPath, "utf8");
	} catch {
		return { ok: false, error: `could not read the request document at ${docPath}` };
	}
	if (doc.trim().length === 0) {
		return {
			ok: false,
			error:
				"the request document is empty; it must state the problem, examples of the failure, and examples of the corrected behaviour",
		};
	}
	const problem = typeof p.problem === "string" ? p.problem.trim() : "";
	if (problem.length === 0)
		return { ok: false, error: "problem must be one sentence naming what the dependency does wrong" };
	const slug = upstreamSlug(typeof p.slug === "string" && p.slug.trim().length > 0 ? p.slug : problem, name);
	return { ok: true, args: { owner, name, slug, doc, problem }, docPath };
}

interface LaunchTarget {
	login: string;
	mode: LaunchMode;
	/** `owner/name` the branch is pushed to, the fork under its real name when it is one. */
	pushRepo: string;
	created: boolean;
}

/** Resolves where the branch goes: the target itself when the user owns it or may push to it, otherwise the user's fork. */
async function resolveTarget(
	a: LaunchArgs,
): Promise<{ ok: true; target: LaunchTarget } | { ok: false; error: string }> {
	const repo = `${a.owner}/${a.name}`;
	const who = await run("gh", ["api", "user", "-q", ".login"]);
	if (!who.ok || who.stdout.length === 0) {
		return {
			ok: false,
			error: `could not read your GitHub login from gh (${who.stderr || "no output"}); check that gh is authenticated`,
		};
	}
	const login = who.stdout;
	if (a.owner.toLowerCase() === login.toLowerCase()) {
		return { ok: true, target: { login, mode: "own", pushRepo: repo, created: false } };
	}
	const push = await run("gh", ["api", `repos/${repo}`, "--jq", ".permissions.push"]);
	if (!push.ok) {
		return {
			ok: false,
			error: `could not read ${repo} from GitHub (${push.stderr || "no output"}); check the name and that gh is authenticated`,
		};
	}
	if (push.stdout === "true")
		return { ok: true, target: { login, mode: "maintainer", pushRepo: repo, created: false } };
	// A fork keeps whatever name it was given, so it is found among the target's forks the user owns.
	const forks = await run("gh", [
		"api",
		"graphql",
		"-f",
		"query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){forks(first:1,affiliations:[OWNER]){nodes{nameWithOwner}}}}",
		"-f",
		`owner=${a.owner}`,
		"-f",
		`name=${a.name}`,
		"--jq",
		'.data.repository.forks.nodes[0].nameWithOwner // ""',
	]);
	if (!forks.ok) {
		return {
			ok: false,
			error: `could not look up your fork of ${repo} (${forks.stderr || "no output"}); resolve the gh error and retry`,
		};
	}
	const existing = forks.stdout;
	if (existing.length > 0) return { ok: true, target: { login, mode: "fork", pushRepo: existing, created: false } };
	// GitHub names a new fork after its parent unless that name is taken, so the name is read back, not assumed.
	const fork = await run("gh", ["api", "--method", "POST", `repos/${repo}/forks`, "--jq", ".full_name"]);
	if (!fork.ok) return { ok: false, error: `forking ${repo} failed: ${fork.stderr}` };
	if (!/^[\w.-]+\/[\w.-]+$/u.test(fork.stdout)) {
		return { ok: false, error: `forking ${repo} returned no repository name (${fork.stdout || "no output"})` };
	}
	return { ok: true, target: { login, mode: "fork", pushRepo: fork.stdout, created: true } };
}

interface PreparedClone {
	clonePath: string;
	/** `<remote>/<default branch>` of the remote that points at the target. */
	base: string;
	defaultBranch: string;
	/** The remote that points at the push repository. */
	pushRemote: string;
}

/**
 * Ensures the clone at `~/github/<name>` knows the target and the push repository under whatever remote names it
 * already has, adding a missing one only under a free name, then fetches the target and returns the base to branch from.
 */
async function prepareClone(
	a: LaunchArgs,
	target: LaunchTarget,
): Promise<({ ok: true } & PreparedClone) | { ok: false; error: string }> {
	const repo = `${a.owner}/${a.name}`;
	const clonePath = join(homedir(), "github", a.name);
	let remotes: Map<string, RemoteUrls>;
	if (existsSync(clonePath)) {
		const listed = await run("git", ["-C", clonePath, "remote", "-v"]);
		if (!listed.ok) return { ok: false, error: `${clonePath} exists but is not a git checkout` };
		remotes = parseRemotes(listed.stdout);
		const known = [repo, target.pushRepo].some(
			(wanted) => remoteFor(remotes, wanted, "fetch") !== undefined || remoteFor(remotes, wanted, "push") !== undefined,
		);
		if (!known) {
			const wanted = target.pushRepo === repo ? repo : `${repo} or ${target.pushRepo}`;
			const held = [...remotes].map(([name, urls]) => `${name} ${urls.fetch}`).join(", ") || "no remotes";
			return {
				ok: false,
				error: `${clonePath} has no remote pointing at ${wanted} (it has ${held}); it was left untouched, so add such a remote or move it aside, then retry`,
			};
		}
	} else {
		const pushUrl = `git@github.com:${target.pushRepo}.git`;
		const attempts = target.created ? 6 : 1;
		let cloned = await run("git", ["clone", pushUrl, clonePath]);
		// A freshly created fork can lag behind its own API object, so a first clone may 404.
		for (let attempt = 1; attempt < attempts && !cloned.ok; attempt++) {
			await sleepMs(2000);
			cloned = await run("git", ["clone", pushUrl, clonePath]);
		}
		if (!cloned.ok) return { ok: false, error: `git clone ${pushUrl} failed: ${cloned.stderr}` };
		remotes = new Map([["origin", { fetch: pushUrl, push: pushUrl }]]);
	}
	const ensureRemote = async (
		wanted: string,
		side: keyof RemoteUrls,
		preferred: string[],
	): Promise<{ ok: true; name: string } | { ok: false; error: string }> => {
		const held = remoteFor(remotes, wanted, side);
		if (held !== undefined) return { ok: true, name: held };
		const name = freeRemoteName(remotes, preferred);
		const url = `git@github.com:${wanted}.git`;
		const added = await run("git", ["-C", clonePath, "remote", "add", name, url]);
		if (!added.ok) return { ok: false, error: `git remote add ${name} ${url} failed: ${added.stderr}` };
		remotes.set(name, { fetch: url, push: url });
		return { ok: true, name };
	};
	const targetNames = ["upstream", a.owner.toLowerCase()];
	const baseRemote = await ensureRemote(repo, "fetch", targetNames);
	if (!baseRemote.ok) return baseRemote;
	const pushRemote = await ensureRemote(
		target.pushRepo,
		"push",
		target.pushRepo === repo ? targetNames : ["origin", "fork", target.login.toLowerCase()],
	);
	if (!pushRemote.ok) return pushRemote;
	const fetched = await run("git", ["-C", clonePath, "fetch", baseRemote.name]);
	if (!fetched.ok) return { ok: false, error: `git fetch ${baseRemote.name} failed: ${fetched.stderr}` };
	const def = await run("gh", ["repo", "view", repo, "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]);
	if (!def.ok || def.stdout.length === 0) {
		return { ok: false, error: `could not read the default branch of ${repo}: ${def.stderr || "no output"}` };
	}
	return {
		ok: true,
		clonePath,
		base: `${baseRemote.name}/${def.stdout}`,
		defaultBranch: def.stdout,
		pushRemote: pushRemote.name,
	};
}

/** The spawned session's instructions, naming where its branch goes because its skill assumes an own repository or a fork. */
function upstreamKickoff(
	a: LaunchArgs,
	target: LaunchTarget,
	clone: PreparedClone,
	branch: string,
	parent: string,
): string {
	const repo = `${a.owner}/${a.name}`;
	const head = target.mode === "fork" ? `${target.pushRepo.replace("/", ":")}:${branch}` : branch;
	const whose = {
		own: "your own repository",
		maintainer: "the target itself, which you may push to but do not own",
		fork: `your fork of ${repo}`,
	}[target.mode];
	return [
		`You are the upstream agent for ${repo}.`,
		"Read upstream/request.md in this worktree and the skill skill://upstream-agent, then carry out the upstream procedure.",
		`In one sentence, the request is: ${a.problem}`,
		`Push the branch to the remote \`${clone.pushRemote}\`, which is ${target.pushRepo}, ${whose}.`,
		`The pull request opens from https://github.com/${repo}/compare/${clone.defaultBranch}...${head}.`,
		`The session that asked for this fix is ${parent}. Send it your doubts about the request with session_message to "${parent}", and record each step with session_graph status.`,
	].join(" ");
}

/** Opens a named omp tab in the requester's tmux session. */
async function openSessionWindow(
	directory: string,
	title: string,
	tmuxSession: string,
	command: string[],
	environment: string[] = [],
	timeout = 300_000,
): Promise<RunResult> {
	return run(
		"tmux",
		[
			"new-window",
			...(tmuxSession.length > 0 ? ["-t", `${tmuxSession}:`] : []),
			"-c",
			directory,
			"-n",
			title,
			...environment.flatMap((entry) => ["-e", entry]),
			"-P",
			"-F",
			"#{session_name}:#{window_index}",
			"omp",
			...command,
		],
		timeout,
	);
}

/** Fetches the remote a worktree's base tracks, so the base holds what merged since the proposal. */
async function fetchWorktreeBase({ clone, base }: SessionWorktree): Promise<string> {
	const remotes = await run("git", ["-C", clone, "remote"], 10_000);
	if (!remotes.ok) return `Could not list the clone's remotes. ${remotes.stderr}`;
	const remote = remotes.stdout.split("\n").find((name) => name !== "" && base.startsWith(`${name}/`));
	if (remote === undefined) return "";
	const fetched = await run("git", ["-C", clone, "fetch", "--no-tags", remote], ACTION_REQUEST_TIMEOUT_MS);
	return fetched.ok ? "" : `Could not fetch ${remote} for the base. ${fetched.stderr}`;
}

function sessionPromptPath(request: SessionRequest): string {
	return `.omp-session-${request.id}.md`;
}

async function validateSessionDestination(request: Pick<SessionRequest, "dir" | "worktree">): Promise<string> {
	if (request.worktree === null) {
		try {
			if (statSync(request.dir).isDirectory()) return "";
		} catch {}
		return "Choose an existing directory for dir.";
	}
	const { clone, base, branch } = request.worktree;
	if (!(await run("git", ["-C", clone, "rev-parse", "--git-dir"], 10_000)).ok)
		return "Choose an existing git repository for clone.";
	if (!(await run("git", ["check-ref-format", "--branch", branch], 10_000)).ok || branch.startsWith("-"))
		return "Choose a valid new branch name.";
	if (
		base.startsWith("-") ||
		!(await run("git", ["-C", clone, "rev-parse", "--verify", "--end-of-options", `${base}^{commit}`], 10_000)).ok
	)
		return "Choose a base that resolves to a commit in clone.";
	if ((await run("git", ["-C", clone, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`], 10_000)).ok)
		return "That branch already exists. Choose a new branch.";
	if (existsSync(request.dir)) return "The target path already exists. Choose another branch or remove that path.";
	return "";
}

/**
 * Creates the empty directory and the branch of a new worktree, or neither. Both creations refuse an existing
 * target, so after a success the caller owns the two and may remove them.
 */
async function claimWorktree({ clone, base, branch }: SessionWorktree, directory: string): Promise<string> {
	try {
		mkdirSync(dirname(directory), { recursive: true });
		mkdirSync(directory);
	} catch (error) {
		return `Could not create the worktree directory. ${(error as Error).message}`;
	}
	const created = await run("git", ["-C", clone, "branch", branch, base], ACTION_REQUEST_TIMEOUT_MS);
	if (created.ok) return "";
	rmSync(directory, { recursive: true, force: true });
	return `git branch failed. ${created.stderr}`;
}

/** The file beside a push request that holds what git and its pre-push hook printed. */
function pushLogName(id: string): string {
	return `${id}.push.log`;
}

/**
 * Runs a git command that starts processes of its own, such as a checkout or a hook. A timeout signals the whole
 * process group. The result waits for every process of it, or for git alone when stderr goes to the file `log`, which
 * lets the command keep printing after this process dies.
 */
async function runGitGroup(
	args: string[],
	timeout: number,
	log?: string,
): Promise<{ ok: boolean; stopped: boolean; stderr: string }> {
	const output = log === undefined ? "pipe" : openSync(log, "w", 0o600);
	const child = spawn("git", args, { cwd: homedir(), detached: true, stdio: ["ignore", "ignore", output] });
	if (typeof output === "number") closeSync(output);
	const { promise, resolve } = Promise.withResolvers<{ ok: boolean; stopped: boolean; stderr: string }>();
	let stderr = "";
	let stopped = false;
	let killTimer: NodeJS.Timeout | undefined;
	const signalGroup = (signal: NodeJS.Signals): void => {
		try {
			// A failed spawn has no pid, and its error clears both timers before they signal.
			process.kill(-(child.pid as number), signal);
		} catch {
			// The group has already exited.
		}
	};
	const stopTimer = setTimeout(() => {
		stopped = true;
		signalGroup("SIGTERM");
		killTimer = setTimeout(() => {
			signalGroup("SIGKILL");
			child.stderr?.destroy();
		}, GIT_STOP_GRACE_MS);
	}, timeout);
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	child.once("error", (error) => resolve({ ok: false, stopped, stderr: error.message }));
	child.once("close", (code) => {
		if (log !== undefined) stderr = readFileSync(log, "utf8");
		resolve({ ok: code === 0 && !stopped, stopped, stderr: stderr.trim() || `git exited with code ${code}` });
	});
	const result = await promise;
	clearTimeout(stopTimer);
	// With a log, a stopped hook may still be using its grace after git has exited.
	if (log === undefined) clearTimeout(killTimer);
	return result;
}

/** Checks the claimed branch out into its claimed directory. */
async function fillWorktree({ clone, branch }: SessionWorktree, directory: string): Promise<string> {
	const added = await runGitGroup(["-C", clone, "worktree", "add", directory, branch], WORKTREE_ADD_TIMEOUT_MS);
	if (added.ok) return "";
	if (!added.stopped) return `git worktree add failed. ${added.stderr}`;
	const last = added.stderr.split(/[\r\n]+/u).at(-1);
	return `git worktree add was stopped after ${WORKTREE_ADD_TIMEOUT_MS / 60_000} minutes. Last output: ${last}`;
}

/** Removes a claimed worktree and its branch, whatever state an interrupted checkout left them in. */
async function removeWorktree({ clone, branch }: SessionWorktree, directory: string): Promise<string> {
	// The second --force removes a worktree git still holds locked because its creation was interrupted.
	const removed = await run("git", ["-C", clone, "worktree", "remove", "--force", "--force", directory]);
	if (!removed.ok) {
		// Without its .git file the directory is no worktree, and git refuses to remove it.
		if (existsSync(join(directory, ".git"))) return `Worktree cleanup failed. ${removed.stderr}`;
		try {
			rmSync(directory, { recursive: true, force: true });
		} catch (error) {
			return `Worktree cleanup failed. ${(error as Error).message}`;
		}
	}
	const deleted = await run("git", ["-C", clone, "branch", "-D", branch], ACTION_REQUEST_TIMEOUT_MS);
	return deleted.ok ? "" : `Branch cleanup failed. ${deleted.stderr}`;
}

async function rollbackSessionWorktree(request: SessionRequest): Promise<string> {
	return request.created && request.worktree !== null ? removeWorktree(request.worktree, request.dir) : "";
}

/** Cuts the worktree off the base, carries the request in, and opens the tmux tab, rolling back on failure. */
async function openWorktree(
	a: LaunchArgs,
	target: LaunchTarget,
	clone: PreparedClone,
	parent: string,
	tmuxSession: string,
	launchModel: string,
): Promise<
	{ ok: true; worktreePath: string; branch: string; tab: string; launch: string } | { ok: false; error: string }
> {
	const { clonePath, base } = clone;
	const branch = `upstream/${a.slug}`;
	const worktreeParent = join(homedir(), "github", `${a.name}.upstreams`);
	const worktreePath = join(worktreeParent, a.slug);
	if (existsSync(worktreePath)) {
		return { ok: false, error: `a worktree already exists at ${worktreePath}; remove it or choose another slug` };
	}
	const branchHeld = await run("git", ["-C", clonePath, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
	if (branchHeld.ok) {
		return {
			ok: false,
			error: `${clonePath} already has a branch ${branch}, which may hold an earlier launch's work; delete it or choose another slug`,
		};
	}
	const worktree = { clone: clonePath, base, branch };
	const refusal = await claimWorktree(worktree, worktreePath);
	if (refusal) return { ok: false, error: refusal };
	const rollback = async (error: string): Promise<{ ok: false; error: string }> => {
		const cleanup = await removeWorktree(worktree, worktreePath);
		return { ok: false, error: cleanup ? `${error} ${cleanup}` : error };
	};
	const unfilled = await fillWorktree(worktree, worktreePath);
	if (unfilled) return rollback(unfilled);
	try {
		mkdirSync(join(worktreePath, "upstream"), { recursive: true });
		writeFileSync(join(worktreePath, "upstream", "request.md"), a.doc);
	} catch (error) {
		return rollback(`could not write the request into the worktree: ${(error as Error).message}`);
	}
	excludePath(join(clonePath, ".git"), "upstream/");
	const kickoff = upstreamKickoff(a, target, clone, branch, parent);
	const launch: LaunchRecord = {
		id: randomUUID(),
		parent,
		repo: `${a.owner}/${a.name}`,
		branch: target.mode === "fork" ? `${target.pushRepo.split("/")[0]}:${branch}` : branch,
		problem: a.problem,
		worktree: worktreePath,
		at: Date.now(),
	};
	writePrivateJson(LAUNCHES_DIR, `${launch.id}.json`, launch);
	const window = await openSessionWindow(
		worktreePath,
		`${a.name}\u2191`,
		tmuxSession,
		[...(launchModel.length > 0 ? ["--model", launchModel] : []), "@upstream/request.md", kickoff],
		[`${LAUNCH_ENV}=${launch.id}`],
	);
	if (!window.ok) {
		rmSync(join(LAUNCHES_DIR, `${launch.id}.json`), { force: true });
		return rollback(`tmux new-window failed: ${window.stderr}`);
	}
	return { ok: true, worktreePath, branch, tab: window.stdout, launch: launch.id };
}

/**
 * The mechanical half of the procedure, run on the extension thread but off the synchronous path: resolve where
 * the branch goes, ensure the clone, cut a worktree off the latest default branch, carry the request in, and
 * open a new omp session in a tmux tab. It writes only to GitHub repositories the user may push to and under `~/github`.
 */
async function performUpstreamLaunch(
	a: LaunchArgs,
	parent: string,
	tmuxSession: string,
	launchModel: string,
): Promise<LaunchOutcome> {
	const resolved = await resolveTarget(a);
	if (!resolved.ok) return { ok: false, error: resolved.error };
	const { target } = resolved;
	const prepared = await prepareClone(a, target);
	if (!prepared.ok) return { ok: false, error: prepared.error };
	const opened = await openWorktree(a, target, prepared, parent, tmuxSession, launchModel);
	if (!opened.ok) return { ok: false, error: opened.error };
	return {
		ok: true,
		owner: a.owner,
		name: a.name,
		login: target.login,
		mode: target.mode,
		pushRepo: target.pushRepo,
		pushRemote: prepared.pushRemote,
		created: target.created,
		clonePath: prepared.clonePath,
		worktreePath: opened.worktreePath,
		branch: opened.branch,
		tab: opened.tab,
		launch: opened.launch,
	};
}

export default function notifyTelegram(pi: ExtensionAPI): void {
	const z = pi.zod;

	let config: Config | null = null;
	/** Ends at shutdown, which releases every Telegram call of this instance still waiting out a throttle. */
	const lifetime = new AbortController();
	let sessionTag = "";
	/** The session id whose record, inbox and pending queue this instance owns while `registered`. */
	let sessionId = "";
	/** Owns locks and records. omp can run two processes under one session id until it moves one of them. */
	const instance = randomUUID();
	let registered = false;
	let registering: Promise<void> | null = null;
	/** The id this process saved a turn under without omp moving it, which proves it holds omp's lease on it. */
	let leasedId = "";
	/** Ids this instance left whose inbox, pending queue and message ownership move to the next registration. */
	const leftIds: string[] = [];
	/** Since when this process has run without a gap, so a heartbeat that aged while it slept proves nothing. */
	let awakeSince = Date.now();
	let lastRunAt = awakeSince;
	let silenceWakeGap = 0;
	let silenceInFlight = false;
	let lastLocalInput = Date.now();
	let drawnToken = "";
	let drawnPrev = "";
	let inputMono = 0;
	let editorMono = 0;
	let pollInFlight = false;
	let commandsInFlight = false;
	let drainInFlight = false;
	/** External question keys already answered this session, so the first press on one wins. */
	const externalAnswered = new Set<string>();
	let askSequence = 0;
	let pendingAsk: PendingAsk | null = null;
	let unsubscribeInput: (() => void) | null = null;
	let turnSummary: TurnStatus | null = null;
	let turnTrigger: TurnTrigger = "user";
	let queuedTrigger: TurnTrigger | null = null;
	let standingSeq = 0;
	let standingQuestion: StandingQuestion | null = null;
	let shownStatus: ShownStatus | null = null;
	let closeOfferMessageId: number | null = null;
	/** The message whose close button was tapped, which already shows the tap when the session shuts down. */
	let closeTapMessageId: number | null = null;
	let closeOfferGeneration = 0;
	/** Set once a validated close tap is running, so a queued duplicate cannot run it twice. */
	let closing = false;
	/** When this conductor's closing turn ended, so it closes once its notice is out or the wait for it runs out. */
	let closeAfter: { mono: number; wall: number } | null = null;
	let replyQuestionMessageId: number | null = null;
	let replyQuestionGeneration = 0;
	let statusBlockUsed = false;
	let lastState = "";
	let lastHealth = "";
	let turnHealth = "";
	let lastSummary = "";
	let lastSummaryAt = 0;
	let badgeEmoji = "";
	let badgeOverride = "";
	let badgeCode = "";
	let badgeChosen = false;
	const recentMessages: number[] = [];
	let lastNotifiedAt = 0;
	/** The pane this process runs in, so a restart can drive it; empty outside tmux. */
	const tmuxPane = process.env.TMUX_PANE ?? "";
	/** The hash of the code this process loaded; the disk is re-read each tick and compared against it. */
	const codeStamp = codeStampOfFiles();
	/** A restart wave this instance started, so a heartbeat cannot queue a second. */
	let waveInFlight = false;
	/** Every session a restart wave touched, and what it ended up as. */
	const restartEntries = new Map<string, RestartEntry>();
	let turnActive = false;
	let waitingOnJob = false;
	/** The waits a turn end left the pane sleeping on, re-checked while idle because a card outcome ends one silently. */
	let parkedWaits: string[] = [];
	let parkedCheckedAt = 0;
	/** Set from a step's start to its end, while leads wait so the step's news arrives together at its boundary. */
	let stepRunning = false;
	let sessionAlive = true;
	/** Set by a session_shutdown that a reboot or poweroff caused, so the record stays restorable. */
	let systemShutdownAt = 0;
	/** The state retained before aborting a turn for the machine shutdown. */
	let shutdownState: string | null = null;
	let shutdownPending = false;
	const turnEndDeliveries = new Set<Promise<unknown>>();
	/** What a session restored after a crash is told on its first drain, when it died with work in hand. */
	let crashNote: string | null = null;
	/** The turn that note started: it reaches Telegram only if the agent asks to continue. */
	let recoveryTurn = false;
	let typingSentAt = 0;
	/** When a delivered Telegram entry reached the agent; 0 once the turn carrying its answer ended. */
	let replyOwedAt = 0;
	/** The Telegram message the current turn answers, which every message the session sends in that turn replies to. */
	let answering: number | null = null;
	/** The reply fields that thread a send under the message the turn answers, or none. */
	const thread = (): ReplyThread =>
		answering === null ? {} : { reply_parameters: { message_id: answering, allow_sending_without_reply: true } };
	/** `thread` for a multipart upload, whose fields are strings. */
	const uploadThread = (): { reply_parameters?: string } =>
		answering === null
			? {}
			: { reply_parameters: JSON.stringify({ message_id: answering, allow_sending_without_reply: true }) };
	/** A turn end threads its message under what the turn answered, and the next turn answers nothing until told. */
	const takeThread = (): ReplyThread => {
		const taken = thread();
		answering = null;
		return taken;
	};
	/** A message from the user that reached the agent becomes what the turn answers. */
	const answer = (messageId: number | undefined): void => {
		if (isTelegramMessageId(messageId)) answering = messageId;
	};
	/** Highest hop of an agent message delivered here since the last user input, 0 before any. */
	let chainHop = 0;
	/** Hop of each agent message delivered here, newest last, so an answer continues the chain it answers. */
	const deliveredHops = new Map<string, number>();
	/** Session messages the user is waiting on right now, so typing is claimed only while one is out. */
	let sendsInFlight = 0;
	let sendingTicks = 0;
	let dashboardPublishedAt = 0;
	// A publish in flight in this instance; further ticks must not queue a second one.
	let dashboardInFlight = false;
	let approvalWaiting = false;
	let approvalNotice: ApprovalNotice | null = null;
	let pinnedMessageId: number | null = null;
	let pinPendingUntil = 0;
	let redPinGeneration = 0;
	/** The pin generation of the last turn end that asked the user something, which stays open until it moves. */
	let askedGeneration: number | null = null;
	const redPinOperations = new Set<Promise<unknown>>();
	const unpinsInFlight = new Map<string, Promise<void>>();
	let unpinSweepInFlight = false;
	/** The live session context, for record writes outside event handlers. */
	let sessionCtx: ExtensionContext | null = null;
	let draftId = 0;
	let draftText = "";
	let draftDirty = false;
	let draftSentAt = 0;
	let currentTool = "";
	let askStream: { index: number; buffer: string } | null = null;
	let askPreview = "";
	let turnStartingModel = "unavailable";
	let turnTools = 0;
	const turnUsageByModel = new Map<string, ModelUsage>();
	let turnStartedAt = 0;
	let turnEndedAt = 0;
	const noticedKinds = new Set<string>();
	let activeCompaction: { trigger: string; action: string } | null = null;

	/**
	 * A rejected detached promise is fatal in omp; the token never reaches the log. The work starts outside any tool's
	 * mark, because nothing waits on it, so a throttle holds it back instead of refusing it, and outside any delivery's,
	 * because it does not end with that delivery's message.
	 */
	function detach(start: () => Promise<unknown>, label: string): void {
		const work = agentWaiting.exit(() => stillCurrent.exit(start));
		work.catch((error) => {
			const raw = error instanceof Error ? error.message : String(error);
			pi.logger.warn(`notify-telegram: ${label} failed`, {
				error: config === null ? raw : raw.split(config.token).join("<token>"),
			});
		});
	}

	/** Keeps turn-end delivery and registration alive through a machine shutdown. */
	function detachTurnEnd(start: () => Promise<unknown>, label: string): void {
		const work = agentWaiting.exit(() => stillCurrent.exit(start));
		turnEndDeliveries.add(work);
		detach(async () => {
			try {
				await work;
			} finally {
				turnEndDeliveries.delete(work);
			}
		}, label);
	}

	/** Shows `text` on the tapped button. Nothing waits on it, so the tap's work starts alongside. */
	function acknowledge(cfg: Config, callbackId: string, text: string): void {
		detach(
			() => callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callbackId, text }, 10_000),
			"tap acknowledgement",
		);
	}

	/** `detach` for work nobody waits on, which takes a paced slot only when no other send has one booked. */
	function detachBackground(start: () => Promise<unknown>, label: string): void {
		detach(() => backgroundWork.run(true, start), label);
	}

	function callTelegram<T>(
		cfg: Config,
		method: string,
		body: Record<string, unknown>,
		timeoutMs: number,
	): Promise<T | null> {
		return callTelegramRaw<T>(cfg, method, body, timeoutMs, (failure) =>
			pi.logger.warn("telegram call failed", { ...failure }),
		);
	}

	/** Records the menu settings only after Telegram accepts both requests. */
	async function registerCommands(cfg: Config): Promise<void> {
		if (commandsInFlight || readJsonFile(COMMANDS_FILE) === BOT_COMMANDS_HASH) return;
		commandsInFlight = true;
		try {
			if (
				(await callTelegram<boolean>(cfg, "setMyCommands", { commands: BOT_COMMANDS }, 15_000)) &&
				(await callTelegram<boolean>(cfg, "setChatMenuButton", { menu_button: BOT_MENU_BUTTON }, 15_000))
			) {
				writePrivateJson(STATE_DIR, basename(COMMANDS_FILE), BOT_COMMANDS_HASH);
			}
		} finally {
			commandsInFlight = false;
		}
	}

	function parseSentRecord(parsed: unknown, id: number): SentRecord | null {
		if (parsed === null || typeof parsed !== "object") return null;
		const candidate = parsed as Partial<SentRecord>;
		const session = candidate.session as Partial<SentRecord["session"]> | undefined;
		if (
			candidate.version !== 1 ||
			candidate.id !== id ||
			typeof candidate.at !== "number" ||
			typeof candidate.kind !== "string" ||
			!Object.hasOwn(SENT_KINDS, candidate.kind) ||
			typeof candidate.text !== "string" ||
			session === undefined ||
			!isStateToken(session.id) ||
			typeof session.tag !== "string" ||
			typeof session.emoji !== "string" ||
			typeof session.name !== "string" ||
			typeof session.cwd !== "string"
		) {
			return null;
		}
		return candidate as SentRecord;
	}

	function readSentRecord(id: number): SentRecord | null {
		if (!isTelegramMessageId(id)) return null;
		try {
			return parseSentRecord(JSON.parse(readFileSync(join(SENT_DIR, `${id}.json`), "utf8")), id);
		} catch {
			return null;
		}
	}
	function parseIncomingRecord(parsed: unknown, id: number): IncomingRecord | null {
		if (parsed === null || typeof parsed !== "object") return null;
		const candidate = parsed as Partial<IncomingRecord>;
		const session = candidate.session as Partial<IncomingRecord["session"]> | undefined;
		if (
			candidate.version !== 1 ||
			candidate.id !== id ||
			typeof candidate.at !== "number" ||
			session === undefined ||
			session === null ||
			!isStateToken(session.id)
		) {
			return null;
		}
		return candidate as IncomingRecord;
	}

	async function withSentRecordMarker<T>(work: (acceptEdit: () => void) => Promise<T>, messageId?: number): Promise<T> {
		mkdirSync(SENT_IN_FLIGHT_DIR, { recursive: true, mode: 0o700 });
		const prefix = messageId === undefined ? "new" : `edit-${messageId}`;
		const marker = join(SENT_IN_FLIGHT_DIR, `${prefix}-${randomUUID()}`);
		const previous = messageId === undefined ? null : readSentRecord(messageId);
		writeFileSync(marker, previous === null ? "" : JSON.stringify(previous), { mode: 0o600 });
		const heartbeat = setInterval(() => {
			try {
				const now = new Date();
				utimesSync(marker, now, now);
			} catch {}
		}, HEARTBEAT_MS);
		heartbeat.unref();
		let accepted = false;
		const acceptEdit = (): void => {
			if (messageId === undefined || accepted) return;
			writeFileAtomic(marker, "", 0o600);
			accepted = true;
		};
		try {
			return await work(acceptEdit);
		} finally {
			clearInterval(heartbeat);
			rmSync(marker, { force: true });
		}
	}

	function sentRecordInFlight(messageId: number, includeNew: boolean): boolean {
		if (!existsSync(SENT_IN_FLIGHT_DIR)) return false;
		let active = false;
		for (const entry of readdirSync(SENT_IN_FLIGHT_DIR)) {
			const marker = join(SENT_IN_FLIGHT_DIR, entry);
			try {
				if (Date.now() - statSync(marker).mtimeMs > SENT_MARKER_STALE_MS) unlinkSync(marker);
				else if ((includeNew && entry.startsWith("new-")) || entry.startsWith(`edit-${messageId}-`)) active = true;
			} catch {}
		}
		return active;
	}

	/** `undefined` means no edit, `null` means an accepted edit awaiting publication. */
	function recordBeforePendingEdit(messageId: number): SentRecord | null | undefined {
		if (!existsSync(SENT_IN_FLIGHT_DIR)) return;
		let previous: SentRecord | undefined;
		for (const entry of readdirSync(SENT_IN_FLIGHT_DIR)) {
			if (!entry.startsWith(`edit-${messageId}-`)) continue;
			const marker = join(SENT_IN_FLIGHT_DIR, entry);
			try {
				if (Date.now() - statSync(marker).mtimeMs > SENT_MARKER_STALE_MS) {
					unlinkSync(marker);
					continue;
				}
				const raw = readFileSync(marker, "utf8");
				if (raw.length === 0) return null;
				const candidate = parseSentRecord(JSON.parse(raw) as unknown, messageId);
				if (candidate === null) return null;
				if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(candidate)) return null;
				previous = candidate;
			} catch {
				return null;
			}
		}
		return previous;
	}

	function snapshotSentSession(): SentRecord["session"] {
		const name = workNameOf(badgeCode, badgeOverride, sessionCtx?.sessionManager.getSessionName() ?? "");
		return { id: sessionId, tag: sessionTag, emoji: badgeEmoji, name, cwd: sessionCtx?.cwd ?? "" };
	}

	/** Persists what one Telegram message currently says so a later reaction can recover it. */
	function recordSent(
		id: number,
		kind: SentKind,
		text: string,
		sentSession: SentRecord["session"],
		payload?: unknown,
		replyMarkup?: unknown,
	): void {
		if (!isTelegramMessageId(id)) return;
		const record: SentRecord = {
			version: 1,
			id,
			at: Date.now(),
			kind,
			text,
			session: sentSession,
		};
		if (payload !== undefined) record.payload = payload;
		if (replyMarkup !== undefined) record.replyMarkup = replyMarkup;
		mkdirSync(SENT_DIR, { recursive: true, mode: 0o700 });
		writeFileAtomic(join(SENT_DIR, `${id}.json`), JSON.stringify(record), 0o600);
	}

	/** New messages become reply targets and reaction records atomically with the successful send. */
	function trackSent(
		sent: TelegramMessage | null,
		kind: SentKind,
		text: string,
		sentSession: SentRecord["session"],
		payload?: unknown,
		beforeRecord?: (messageId: number) => void,
		replyMarkup?: unknown,
	): void {
		if (!isTelegramMessageId(sent?.message_id)) return;
		recentMessages.push(sent.message_id);
		if (recentMessages.length > RECENT_MESSAGE_CAP) {
			recentMessages.splice(0, recentMessages.length - RECENT_MESSAGE_CAP);
		}
		beforeRecord?.(sent.message_id);
		if (sessionCtx !== null) writeSessionRecord(sessionCtx);
		recordSent(sent.message_id, kind, text, sentSession, payload, replyMarkup);
		if (SPOKEN_KINDS[kind] === true && voiceModeOn()) {
			readAloud(sent.message_id, text, sentSession, true, (error) =>
				pi.logger.warn("notify-telegram: voice mode could not read a message aloud", { error }),
			);
		}
	}

	/** A message's own buttons, plus a Listen row when it is long, readable and voice notes are on but not automatic. */
	function withListenButton(markup: unknown, kind: SentKind | null | undefined, text: string): unknown {
		if (kind === null || kind === undefined || SPOKEN_KINDS[kind] !== true || config?.tts == null) return markup;
		if (voiceModeOn() || speechText(text).length < LISTEN_MIN_CHARS) return markup;
		const row = [{ text: "\u{1F50A} Listen", callback_data: LISTEN_CALLBACK }];
		if (markup === null || typeof markup !== "object") return { inline_keyboard: [row] };
		const keyboard = "inline_keyboard" in markup && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [];
		return { ...markup, inline_keyboard: [...keyboard, row] };
	}

	/** Marks a message the user is waiting on, which is the one window where typing is not a lie. */
	async function whileSending<T>(work: () => Promise<T>): Promise<T> {
		sendsInFlight += 1;
		try {
			return await work();
		} finally {
			sendsInFlight -= 1;
		}
	}

	/** Retries markup failures as plain text and records only messages with a non-null `kind`. */
	async function sendOrEdit(
		cfg: Config,
		method: "sendMessage" | "editMessageText" | "editMessageCaption",
		body: Record<string, unknown>,
		plain: string,
		keep = "",
		kind: SentKind | null = null,
		payload?: unknown,
		beforeRecord?: (messageId: number) => void,
		sentSession = snapshotSentSession(),
		onRefused?: (failure: TelegramFailure) => void,
	): Promise<TelegramMessage | null> {
		const previousRecord = method === "sendMessage" ? null : readSentRecord(Number(body.message_id));
		const replyMarkup = body.reply_markup ?? previousRecord?.replyMarkup;
		const wireMarkup = withListenButton(replyMarkup, kind ?? previousRecord?.kind, plain + keep);
		const wireBody = wireMarkup === undefined ? body : { ...body, reply_markup: wireMarkup };
		const deliver = async (acceptEdit: () => void): Promise<TelegramMessage | null> => {
			const textField = method === "editMessageCaption" ? "caption" : "text";
			const quiet = method === "editMessageCaption" ? {} : { link_preview_options: { is_disabled: true } };
			const source = fitToTelegram(plain, keep);
			let sentText = source;
			let refusal = "";
			let failed: TelegramFailure | null = null;
			let sent = await callTelegramRaw<TelegramMessage>(
				cfg,
				method,
				{ ...quiet, ...wireBody, [textField]: toTelegramHtml(source), parse_mode: "HTML" },
				15_000,
				(failure) => {
					refusal = failure.description;
					failed = failure;
				},
			);
			if (method !== "sendMessage" && sent === null && refusal.includes("message is not modified")) {
				sent = { message_id: body.message_id } as TelegramMessage;
			}
			if (sent === null && isMarkupFailure(refusal)) {
				pi.logger.warn("telegram: rich send rejected, retrying as plain text", { method, description: refusal });
				const { message_effect_id: _effect, ...safe } = wireBody;
				const fallback = plainStamps(source);
				sent = await callTelegramRaw<TelegramMessage>(
					cfg,
					method,
					{ ...quiet, ...safe, [textField]: fallback },
					15_000,
					(failure) => {
						refusal = failure.description;
						failed = failure;
					},
				);
				sentText = fallback;
			} else if (sent === null) {
				pi.logger.warn("telegram: send refused", { method, description: refusal });
			}
			if (sent !== null) {
				if (method !== "sendMessage") acceptEdit();
				if (method === "sendMessage" && kind !== null) {
					trackSent(sent, kind, sentText, sentSession, payload, beforeRecord, replyMarkup);
				} else if (method !== "sendMessage" && isTelegramMessageId(body.message_id)) {
					const previous = readSentRecord(body.message_id);
					const editedKind = kind ?? previous?.kind;
					if (editedKind !== undefined) {
						beforeRecord?.(body.message_id);
						if (beforeRecord !== undefined && sessionCtx !== null) writeSessionRecord(sessionCtx);
						recordSent(body.message_id, editedKind, sentText, sentSession, payload ?? previous?.payload, replyMarkup);
					}
				}
			}
			if (sent === null && failed !== null) onRefused?.(failed);
			return sent;
		};
		const work = async (acceptEdit: () => void): Promise<TelegramMessage | null> =>
			method === "sendMessage" ? await whileSending(() => deliver(acceptEdit)) : await deliver(acceptEdit);
		if (method === "sendMessage" && kind !== null) return await withSentRecordMarker(work);
		const editedMessageId =
			method !== "sendMessage" &&
			isTelegramMessageId(body.message_id) &&
			(kind !== null || readSentRecord(body.message_id) !== null)
				? body.message_id
				: undefined;
		return editedMessageId === undefined ? await work(() => {}) : await withSentRecordMarker(work, editedMessageId);
	}

	/** What this session is doing right now, in the words `/status` uses. */
	function sessionState(): string {
		if (pendingAsk !== null) return WAITING_ON_QUESTION;
		if (approvalWaiting) return "waiting on a tool approval";
		if (waitingOnJob) return "waiting on a background job";
		if (!turnActive) return "idle";
		return currentTool.length > 0 ? `working (${currentTool})` : "working";
	}

	function writeSessionRecord(ctx: ExtensionContext): void {
		releaseLostId(ctx);
		if (!registered) return;
		lastState = shutdownState ?? sessionState();
		lastHealth = turnHealth;
		const record: SessionRecord = {
			instance,
			moving: false,
			leased: leasedId === sessionId,
			pid: process.pid,
			tag: sessionTag,
			name: ctx.sessionManager.getSessionName() ?? "",
			cwd: ctx.cwd,
			emoji: badgeEmoji,
			emojiChosen: badgeChosen,
			label: badgeOverride,
			code: badgeCode,
			lastNotified: lastNotifiedAt,
			recent: [...recentMessages],
			question: pendingAsk?.messageId ?? null,
			replyQuestion: replyQuestionMessageId,
			standing: standingQuestion,
			closeOffer: closeOfferMessageId,
			shown: shownStatus,
			pinned: pinnedMessageId,
			pinPendingUntil,
			state: lastState,
			health: lastHealth,
			summary: lastSummary,
			summaryAt: lastSummaryAt,
			heartbeat: sessionAlive ? Date.now() : 0,
			systemShutdownAt,
			messaging: AGENT_PROTOCOL,
			boot: BOOT_ID,
			argv: launchSpec.argv,
			tmux: launchSpec.tmuxSession,
			tmuxWindow: launchSpec.tmuxWindow,
			tmuxPane,
			lastInputAt: lastLocalInput,
			codeStamp,
			renderToken: drawnToken,
			renderPrev: drawnPrev,
			inputMono,
			editorMono,
		};
		writeFileAtomic(join(SESSIONS_DIR, `${sessionId}.json`), JSON.stringify(record), 0o600);
	}

	/** The record is the only thing another session can read, so anything it shows has to reach disk. */
	function noteState(): void {
		if (sessionCtx === null || (sessionState() === lastState && turnHealth === lastHealth)) return;
		writeSessionRecord(sessionCtx);
	}
	function closeReplyQuestion(target = replyQuestionMessageId): void {
		if (target !== replyQuestionMessageId) return;
		replyQuestionGeneration += 1;
		if (replyQuestionMessageId === null) return;
		replyQuestionMessageId = null;
		if (sessionCtx !== null) writeSessionRecord(sessionCtx);
	}

	/** Whether a question to the user is still open, delivered or still being sent. */
	function questionOpen(): boolean {
		return standingQuestion !== null || replyQuestionMessageId !== null || askedGeneration === redPinGeneration;
	}

	/** The user's own input answers every open question: it unpins, stops unsent ones and settles the standing one. */
	function retireQuestions(ctx: ExtensionContext, settlement: string, settled: InlineButton[][]): void {
		detach(() => unpinRed(ctx), "answer unpin");
		closeReplyQuestion();
		const standing = standingQuestion;
		if (standing === null) return;
		standingQuestion = null;
		writeSessionRecord(ctx);
		detach(
			() => settleQuestionMessage(standing.messageId, standing.head, settlement, settled),
			"standing-question close",
		);
	}

	/**
	 * A crippled cluster hits every session in the same turn, so provider trouble rides the record
	 * and the board draws it once instead of sending a message per session.
	 */
	function healthNote(text: string): void {
		turnHealth = text;
		noteState();
	}

	function readSessionRecord(id: string, includeMoving = false): SessionRecord | null {
		const path = join(SESSIONS_DIR, `${id}.json`);
		if (!existsSync(path)) return null;
		try {
			const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
			const record = sessionRecordFrom(parsed);
			return !includeMoving && record?.moving === true ? null : record;
		} catch {
			return null;
		}
	}

	/**
	 * A record on disk was written by whatever code that session started with, and omp loads this
	 * extension from a working tree, so a fleet routinely mixes versions. Every field is therefore
	 * filled in here rather than asserted by a cast: one record missing `state` used to throw on
	 * every drain tick, which killed the board and the poll along with it.
	 */
	function sessionRecordFrom(parsed: unknown): SessionRecord | null {
		if (parsed === null || typeof parsed !== "object") return null;
		const raw = parsed as Partial<SessionRecord>;
		const text = (value: unknown): string => (typeof value === "string" ? value : "");
		const count = (value: unknown): number => (typeof value === "number" ? value : 0);
		const messageId = (value: unknown): number | null => (typeof value === "number" ? value : null);
		return {
			instance: text(raw.instance),
			moving: raw.moving === true,
			leased: raw.leased === true,
			pid: count(raw.pid),
			tag: text(raw.tag),
			name: text(raw.name),
			cwd: text(raw.cwd),
			emoji: text(raw.emoji),
			emojiChosen: raw.emojiChosen === true,
			label: text(raw.label),
			code: text(raw.code),
			lastNotified: count(raw.lastNotified),
			recent: Array.isArray(raw.recent) ? raw.recent.filter((m) => typeof m === "number") : [],
			question: messageId(raw.question),
			replyQuestion: messageId(raw.replyQuestion),
			standing: typeof raw.standing === "object" && raw.standing !== null ? raw.standing : null,
			closeOffer: messageId(raw.closeOffer),
			shown:
				typeof raw.shown === "object" && raw.shown !== null
					? {
							messageId: messageId(raw.shown.messageId),
							red: raw.shown.red === true,
							finished: raw.shown.finished === true,
							question: text(raw.shown.question),
						}
					: null,
			pinned: messageId(raw.pinned),
			pinPendingUntil: count(raw.pinPendingUntil),
			state: text(raw.state),
			health: text(raw.health),
			summary: text(raw.summary),
			summaryAt: count(raw.summaryAt),
			heartbeat: count(raw.heartbeat),
			systemShutdownAt: count(raw.systemShutdownAt),
			messaging: count(raw.messaging),
			boot: text(raw.boot),
			argv: Array.isArray(raw.argv) ? raw.argv.filter((a) => typeof a === "string") : [],
			tmux: text(raw.tmux),
			tmuxWindow: typeof raw.tmuxWindow === "number" ? raw.tmuxWindow : null,
			tmuxPane: text(raw.tmuxPane),
			lastInputAt: count(raw.lastInputAt),
			codeStamp: text(raw.codeStamp),
			renderToken: text(raw.renderToken),
			renderPrev: text(raw.renderPrev),
			inputMono: count(raw.inputMono),
			editorMono: count(raw.editorMono),
		};
	}

	/** Reads a complete machine-shutdown plan. */
	function readShutdownPlan(): ShutdownPlan | null {
		const raw = readJsonFile(SHUTDOWN_PLAN_FILE) as Partial<Record<keyof ShutdownPlan, unknown>> | null;
		if (
			raw === null ||
			typeof raw.id !== "string" ||
			!isStateToken(raw.id) ||
			!isStateToken(raw.boot) ||
			(raw.kind !== "poweroff" && raw.kind !== "reboot") ||
			typeof raw.startedAt !== "number" ||
			!Number.isFinite(raw.startedAt) ||
			raw.startedAt < 0 ||
			typeof raw.deadline !== "number" ||
			!Number.isFinite(raw.deadline) ||
			raw.deadline < 0 ||
			(raw.by !== "command" && raw.by !== "inhibitor") ||
			(raw.messageId !== null && !isTelegramMessageId(raw.messageId)) ||
			(raw.state !== "winding" &&
				raw.state !== "powering-off" &&
				raw.state !== "cancelled" &&
				raw.state !== "failed") ||
			typeof raw.error !== "string"
		)
			return null;
		return raw as ShutdownPlan;
	}

	/** Returns the plan while sessions must wind down. */
	function activeShutdownPlan(): ShutdownPlan | null {
		const plan = readShutdownPlan();
		return plan?.boot === BOOT_ID && (plan.state === "winding" || plan.state === "powering-off") ? plan : null;
	}

	/** Stops this session once it can leave its state for restore. */
	function windDown(ctx: ExtensionContext, turnEnded = false): boolean {
		if (shutdownState !== null || shutdownPending) return true;
		if (!registered || !sessionAlive || ownsLock()) return false;
		const plan = activeShutdownPlan();
		if (plan === null) return false;
		const waitingOnUser =
			pendingAsk !== null || approvalWaiting || standingQuestion !== null || replyQuestionMessageId !== null;
		const busy = !turnEnded && !waitingOnUser && (turnActive || waitingOnJob || !ctx.isIdle());
		if (busy && plan.by !== "inhibitor" && Date.now() < plan.deadline) return false;
		shutdownPending = true;
		detach(async () => {
			try {
				if (turnEndDeliveries.size > 0) {
					await Promise.race([Promise.allSettled(turnEndDeliveries), sleepMs(SHUTDOWN_REPORT_WAIT_MS)]);
					if (activeShutdownPlan() === null || ownsLock() || (!busy && turnActive)) return;
				}
				shutdownState = turnEnded && !waitingOnJob ? "idle" : sessionState();
				if (busy && shutdownState === "idle") shutdownState = "working";
				systemShutdownAt = Date.now();
				closing = true;
				writePrivateJson(RESTART_HOLD_DIR, `${sessionId}.json`, { at: systemShutdownAt });
				writeSessionRecord(ctx);
				if (busy) await ctx.abort();
				ctx.shutdown();
			} finally {
				shutdownPending = false;
			}
		}, "machine shutdown");
		return true;
	}

	/** Persists the poller's machine-shutdown decision. */
	function writeShutdownPlan(plan: ShutdownPlan): void {
		if (ownsLock()) writePrivateJson(join(STATE_DIR, "shutdown"), "plan.json", plan);
	}

	let inhibitor: ChildProcess | null = null;
	let inhibitorStarting = false;
	let inhibitorClosed: Promise<void> = Promise.resolve();
	let warnedSetpriv = false;

	/** Releases the delay lock without waiting on the monitor. */
	function stopInhibitor(): void {
		if (inhibitor !== null && !inhibitor.killed) inhibitor.kill("SIGKILL");
	}

	lifetime.signal.addEventListener("abort", stopInhibitor, { once: true });

	/** Releases an inhibitor whose owner or shutdown window has ended. */
	function releaseInhibitor(): void {
		if (inhibitor === null) return;
		const plan = activeShutdownPlan();
		if (
			!ownsLock() ||
			lifetime.signal.aborted ||
			plan?.state === "powering-off" ||
			(plan?.by === "inhibitor" && (Date.now() >= plan.deadline || shutdownSessions().length === 0))
		)
			stopInhibitor();
	}

	/** Starts at most one inhibitor per heartbeat while no wind-down is active. */
	async function startInhibitor(): Promise<void> {
		releaseInhibitor();
		const eligible = (): boolean => ownsLock() && !lifetime.signal.aborted && activeShutdownPlan() === null;
		if (inhibitor !== null || inhibitorStarting || !eligible()) return;
		inhibitorStarting = true;
		try {
			const limit = await run(
				"busctl",
				[
					"get-property",
					"org.freedesktop.login1",
					"/org/freedesktop/login1",
					"org.freedesktop.login1.Manager",
					"InhibitDelayMaxUSec",
				],
				1_000,
			);
			if (!eligible()) return;
			const micros = Number(/^t (\d+)$/u.exec(limit.stdout)?.[1]);
			if (!limit.ok || !Number.isSafeInteger(micros)) {
				pi.logger.warn("notify-telegram shutdown delay limit unavailable", { error: limit.stderr || limit.stdout });
				return;
			}
			const args = [
				"--what=shutdown",
				"--mode=delay",
				"--who=omp-telegram",
				"--why=wind omp sessions down",
				process.env.OMP_TELEGRAM_GDBUS ?? "/usr/bin/gdbus",
				"monitor",
				"--system",
				"--dest",
				"org.freedesktop.login1",
				"--object-path",
				"/org/freedesktop/login1",
			];
			const setpriv = existsSync("/usr/bin/setpriv");
			if (!setpriv && !warnedSetpriv) {
				warnedSetpriv = true;
				pi.logger.warn("notify-telegram setpriv unavailable, inhibitor cleanup requires a graceful exit");
			}
			const child = spawn(
				setpriv ? "/usr/bin/setpriv" : "systemd-inhibit",
				setpriv ? ["--pdeathsig", "TERM", "systemd-inhibit", ...args] : args,
				{ cwd: homedir(), stdio: ["ignore", "pipe", "ignore"] },
			);
			inhibitor = child;
			// The lock lives exactly as long as this process, which exits on its own schedule and kills the child then.
			child.unref();
			// A piped stdout is a net.Socket at runtime, whose unref the Readable type leaves out.
			const stdout = child.stdout as unknown as Socket;
			stdout.unref();
			process.once("exit", stopInhibitor);
			const lines = createInterface({ input: child.stdout });
			inhibitorClosed = new Promise((resolve) => {
				child.once("close", () => {
					lines.close();
					process.removeListener("exit", stopInhibitor);
					inhibitor = null;
					resolve();
				});
			});
			child.once("error", (error) => {
				pi.logger.warn("notify-telegram shutdown inhibitor failed", { error: error.message });
			});
			lines.on("line", (line) => {
				if (!/\.PrepareForShutdown(WithMetadata)? \(true\b/u.test(line)) return;
				detach(async () => {
					if (inhibitor !== child || child.killed || !eligible()) return;
					const startedAt = Date.now();
					writeShutdownPlan({
						id: randomUUID(),
						boot: BOOT_ID,
						kind: "poweroff",
						startedAt,
						deadline: startedAt + Math.max(0, micros / 1000 - SHUTDOWN_REPORT_WAIT_MS),
						by: "inhibitor",
						messageId: null,
						state: "winding",
						error: "",
					});
					releaseInhibitor();
					await shutdownTick();
				}, "external machine shutdown");
			});
		} finally {
			inhibitorStarting = false;
		}
	}

	/** Identifies a process the poller signalled for a wind-down. */
	function shutdownHold(id: string): { plan: string; pid: number; at: number } | null {
		const raw = readJsonFile(join(RESTART_HOLD_DIR, `${id}.json`)) as {
			plan?: unknown;
			pid?: unknown;
			at?: unknown;
		} | null;
		return raw !== null && isStateToken(raw.plan) && typeof raw.pid === "number" && typeof raw.at === "number"
			? { plan: raw.plan, pid: raw.pid, at: raw.at }
			: null;
	}

	/** Lists processes still participating in a machine wind-down. */
	function shutdownSessions(): Array<{ id: string; record: SessionRecord }> {
		return allRecords().filter(
			({ id, record }) =>
				id !== sessionId &&
				isStateToken(id) &&
				(record.heartbeat > 0 || shutdownHold(id)?.pid === record.pid) &&
				processRuns(record.pid),
		);
	}

	/** Moves stopped sessions into their wind-down's restore batch. */
	function offerShutdownSessions(plan: ShutdownPlan): void {
		const terminal = plan.state === "cancelled" || plan.state === "failed";
		for (const { id, record } of allRecords()) {
			if (id === sessionId || !isStateToken(id)) continue;
			const hold = shutdownHold(id);
			let batchId: string;
			if (hold !== null && hold.pid === record.pid) {
				if ((hold.plan === plan.id && !terminal) || processRuns(record.pid)) continue;
				batchId = hold.plan;
			} else {
				if (
					!terminal ||
					record.heartbeat !== 0 ||
					record.systemShutdownAt <= 0 ||
					record.systemShutdownAt < plan.startedAt ||
					record.boot !== BOOT_ID
				)
					continue;
				batchId = plan.id;
			}
			const kept: CrashRecord = {
				record: { ...record, heartbeat: 0, systemShutdownAt: record.systemShutdownAt || hold?.at || plan.startedAt },
				batch: batchId,
				machine: false,
				restoringAt: 0,
				error: "",
				dismissed: false,
			};
			writePrivateJson(CRASH_DIR, `${id}.json`, kept);
			const batch = readCrashBatch(batchId) ?? { at: Date.now(), ids: [], machine: false, messageId: null, shown: "" };
			if (!batch.ids.includes(id)) batch.ids.push(id);
			writePrivateJson(CRASH_BATCH_DIR, `${batchId}.json`, batch);
			removeStatePath(SESSIONS_DIR, `${id}.json`);
			removeStatePath(RESTART_MARKER_DIR, `${id}.json`);
			removeStatePath(RESTART_HOLD_DIR, `${id}.json`);
			markCrashedPane(record.tmuxPane);
		}
	}

	/** Signals overdue processes only while this poller still owns the active plan. */
	async function stopShutdownStragglers(plan: ShutdownPlan): Promise<void> {
		for (const { id, record } of shutdownSessions()) {
			if (record.pid === process.pid || shutdownHold(id)?.pid === record.pid) continue;
			if (
				Date.now() - record.heartbeat <= LOCK_STALE_MS &&
				Date.now() < plan.deadline + SHUTDOWN_REPORT_WAIT_MS + DRAIN_MS
			)
				continue;
			const pane = await paneOf(record);
			if (pane === "") continue;
			await run("tmux", ["set-option", "-p", "-t", pane, "remain-on-exit", "on"], 2_000);
			const current = activeShutdownPlan();
			if (!ownsLock() || current?.id !== plan.id || current.state !== "winding") return;
			const latest = readSessionRecord(id);
			if (latest?.pid !== record.pid || latest.heartbeat === 0 || !processRuns(record.pid)) continue;
			const marker = { at: Date.now(), pid: record.pid, plan: plan.id };
			writePrivateJson(RESTART_MARKER_DIR, `${id}.json`, marker);
			writePrivateJson(RESTART_HOLD_DIR, `${id}.json`, marker);
			try {
				process.kill(record.pid, "SIGTERM");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
					removeStatePath(RESTART_MARKER_DIR, `${id}.json`);
					removeStatePath(RESTART_HOLD_DIR, `${id}.json`);
					throw error;
				}
			}
		}
	}

	let shutdownShown = "";
	let shutdownRender: Promise<void> | null = null;
	let shutdownRenderOwed = false;

	/** Serializes progress updates across commands, callbacks and heartbeats. */
	function shutdownTick(): Promise<void> {
		shutdownRenderOwed = true;
		if (shutdownRender !== null) return shutdownRender;
		shutdownRender = (async () => {
			try {
				do {
					shutdownRenderOwed = false;
					await updateShutdown();
				} while (shutdownRenderOwed);
			} finally {
				shutdownRender = null;
			}
		})();
		return shutdownRender;
	}

	/** Checks authority and live sessions immediately before requesting logind shutdown. */
	async function powerOff(plan: ShutdownPlan, ctx: ExtensionContext): Promise<void> {
		const ownsPlan = (): boolean => {
			const current = activeShutdownPlan();
			return ownsLock() && current?.id === plan.id && current.state === "powering-off";
		};
		if (!ownsPlan()) return;
		const method = plan.kind === "poweroff" ? "PowerOff" : "Reboot";
		const args = ["call", "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager"];
		let error = "";
		if (plan.by !== "inhibitor") {
			const allowed = await run("busctl", [...args, `Can${method}`], 5_000);
			if (!ownsPlan()) return;
			error = allowed.ok
				? allowed.stdout === 's "yes"'
					? ""
					: `logind Can${method} answered ${allowed.stdout}`
				: `logind Can${method} failed (${allowed.stderr})`;
		}
		if (error === "" && shutdownSessions().length > 0) error = "Another session is still running";
		if (error === "") {
			shutdownState = sessionState();
			systemShutdownAt = Date.now();
			closing = true;
			writePrivateJson(RESTART_HOLD_DIR, `${sessionId}.json`, { at: systemShutdownAt });
			writeSessionRecord(ctx);
			if (plan.by === "inhibitor") {
				ctx.shutdown();
				return;
			}
			const result = await run("busctl", [...args, method, "b", "false"], 5_000);
			if (result.ok) {
				ctx.shutdown();
				return;
			}
			error = `logind ${method} failed (${result.stderr})`;
			shutdownState = null;
			systemShutdownAt = 0;
			closing = false;
			removeStatePath(RESTART_HOLD_DIR, `${sessionId}.json`);
			writeSessionRecord(ctx);
		}
		if (ownsPlan()) {
			writeShutdownPlan({ ...plan, state: "failed", error });
			shutdownRenderOwed = true;
		}
	}

	/** Drives the deadline and publishes the current shutdown card. */
	async function updateShutdown(): Promise<void> {
		releaseInhibitor();
		if (!ownsLock() || config === null || sessionCtx === null) return;
		const cfg = config;
		const ctx = sessionCtx;
		let plan = readShutdownPlan();
		if (plan === null || plan.boot !== BOOT_ID || plan.state === "powering-off") return;
		if (plan.state === "winding" && Date.now() >= plan.deadline) await stopShutdownStragglers(plan);
		if (!ownsLock()) return;
		plan = readShutdownPlan();
		if (plan === null || plan.boot !== BOOT_ID || plan.state === "powering-off") return;
		const up = shutdownSessions();
		if (plan.state === "winding" && up.length === 0) {
			plan = { ...plan, state: "powering-off" };
			writeShutdownPlan(plan);
			stopInhibitor();
		}
		offerShutdownSessions(plan);
		const busy = (record: SessionRecord): number =>
			Number(/^(working|waiting on a background job)/u.test(record.state));
		up.sort((a, b) => busy(b.record) - busy(a.record) || badgeOf(a.record).localeCompare(badgeOf(b.record)));
		const lines = [
			plan.by === "inhibitor"
				? "Shutdown started outside Telegram."
				: plan.kind === "poweroff"
					? "Power off requested."
					: "Reboot requested.",
		];
		const rows: InlineButton[][] = [];
		if (plan.state === "winding") {
			lines.push(
				plan.by === "inhibitor"
					? `Sessions get at most ${Math.max(0, Math.ceil((plan.deadline - Date.now()) / 1000))} seconds.`
					: `Deadline ${relativeTime(plan.deadline)}.`,
			);
			for (const { record } of up)
				lines.push(
					`${badgeOf(record)} · ${record.state || "idle"}${Date.now() - record.heartbeat > LOCK_STALE_MS ? " · unresponsive" : ""}`,
				);
			rows.push([
				plan.stopNow === true ? deadButton("\u2713 Stop now") : { text: "Stop now", callback_data: `sn:${plan.id}` },
				{ text: "Cancel", callback_data: `sc:${plan.id}` },
			]);
		} else if (plan.state === "powering-off") {
			lines.push(
				plan.by === "inhibitor"
					? "Sessions are down."
					: plan.kind === "poweroff"
						? "The machine is powering off."
						: "The machine is rebooting.",
			);
		} else {
			const stopped = readCrashBatch(plan.id)?.ids.length ?? 0;
			lines.push(plan.state === "cancelled" ? "Cancelled." : "The machine stayed up.");
			lines.push(`${stopped} ${stopped === 1 ? "session" : "sessions"} stopped.`);
			if (plan.error !== "") lines.push(`${plan.error}.`);
			if (plan.state === "failed")
				lines.push(
					"See the [README polkit rule](https://github.com/LucaCappelletti94/omp-telegram#power-off-permissions).",
				);
			if (stopped > 0) lines.push("Restore or Restore all on the 🚑 card reopens stopped sessions.");
			for (const { id, record } of up) {
				if (shutdownHold(id)?.plan === plan.id) lines.push(`${badgeOf(record)} · stopping`);
			}
		}
		if (plan.state === "cancelled") rows.push(...chosenKeyboard(["Cancel"]));
		else if (plan.state !== "winding" && plan.stopNow === true) rows.push(...chosenKeyboard(["Stop now"]));
		else if (plan.state === "failed") rows.push(...closedKeyboard("Failed"));
		else if (plan.state === "powering-off")
			rows.push(
				...closedKeyboard(
					plan.by === "inhibitor" ? "Sessions down" : plan.kind === "poweroff" ? "Powering off" : "Rebooting",
				),
			);
		const body = {
			chat_id: cfg.chatId,
			text: toTelegramHtml(fitToTelegram(lines.join("\n"), "")),
			parse_mode: "HTML",
			reply_markup: { inline_keyboard: rows },
		};
		const shown = JSON.stringify({ id: plan.id, body });
		if (shown !== shutdownShown) {
			const sending =
				plan.messageId === null
					? callTelegram<TelegramMessage>(cfg, "sendMessage", body, 15_000)
					: callTelegram(cfg, "editMessageText", { ...body, message_id: plan.messageId }, 15_000);
			const sent =
				plan.state === "powering-off"
					? await Promise.race([
							Promise.all([sending.catch(() => null), Promise.allSettled(turnEndDeliveries), inhibitorClosed]).then(
								([message]) => message,
							),
							sleepMs(SHUTDOWN_REPORT_WAIT_MS).then(() => null),
						])
					: await sending;
			if (sent !== null && ownsLock()) {
				const current = readShutdownPlan();
				if (current?.id === plan.id) {
					if (current.messageId === null) {
						current.messageId = (sent as TelegramMessage).message_id;
						writeShutdownPlan(current);
						plan.messageId = current.messageId;
					}
					shutdownShown = shown;
				}
			}
		}
		if (plan.state === "powering-off") {
			await powerOff(plan, ctx);
			return;
		}
		if (ownsLock()) await redrawCrashCards();
	}

	/** Starts a wind-down or points at the one already in progress. */
	async function commandShutdown(cfg: Config, typed: string, kind: ShutdownPlan["kind"]): Promise<void> {
		if (!ownsLock()) return;
		const existing = activeShutdownPlan();
		if (existing !== null) {
			await callTelegram(
				cfg,
				"sendMessage",
				{
					chat_id: cfg.chatId,
					text: "A machine wind-down is already in progress. Use its Stop now or Cancel buttons.",
					...(existing.messageId === null ? {} : { reply_parameters: { message_id: existing.messageId } }),
				},
				15_000,
			);
			return;
		}
		const argument = typed
			.trim()
			.replace(/^\/(shutdown|reboot)(@\w+)?\b/u, "")
			.trim();
		const match = /^(\d+)(s|m|h)$/u.exec(argument);
		const unit = match?.[2];
		const duration =
			argument === "" ? 600_000 : Number(match?.[1]) * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : 1_000);
		const startedAt = Date.now();
		if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isSafeInteger(startedAt + duration)) {
			pollerNotice("Use a positive whole duration such as 90s, 30m or 1h.");
			return;
		}
		writeShutdownPlan({
			id: randomUUID(),
			boot: BOOT_ID,
			kind,
			startedAt,
			deadline: startedAt + duration,
			by: "command",
			messageId: null,
			state: "winding",
			error: "",
		});
		await shutdownTick();
	}

	/** Applies a progress-card press only to its still-active plan. */
	async function answerShutdownCallback(cfg: Config, callback: TelegramCallbackQuery, data: string): Promise<void> {
		if (!ownsLock()) return;
		const match = /^s([nc]):(.+)$/u.exec(data);
		const plan = activeShutdownPlan();
		let toast = "That wind-down is no longer active.";
		if (match !== null && plan?.state === "winding" && plan.id === match[2]) {
			if (match[1] === "c") {
				writeShutdownPlan({ ...plan, state: "cancelled" });
				toast = "Wind-down cancelled. Stopped sessions stay down.";
			} else {
				writeShutdownPlan({ ...plan, deadline: Date.now(), stopNow: true });
				toast = "Stopping the remaining sessions.";
			}
		}
		const current = readShutdownPlan();
		// The tick redraws only the card of a plan from this boot.
		if (current === null || current.boot !== BOOT_ID || current.id !== match?.[2])
			settleStaleTap(callback.message?.message_id);
		await callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callback.id, text: toast }, 10_000);
		detach(() => shutdownTick(), "shutdown card");
	}

	function readCrash(id: string): CrashRecord | null {
		if (!isStateToken(id)) return null;
		const raw = readJsonFile(join(CRASH_DIR, `${id}.json`)) as Partial<Record<keyof CrashRecord, unknown>> | null;
		const record = sessionRecordFrom(raw?.record);
		if (raw === null || record === null || typeof raw.batch !== "string") return null;
		return {
			record,
			batch: raw.batch,
			machine: raw.machine === true,
			restoringAt: typeof raw.restoringAt === "number" ? raw.restoringAt : 0,
			error: typeof raw.error === "string" ? raw.error : "",
			dismissed: raw.dismissed === true,
			tapped: raw.tapped === true,
		};
	}

	function allRecords(): Array<{ id: string; record: SessionRecord }> {
		if (!existsSync(SESSIONS_DIR)) return [];
		const out: Array<{ id: string; record: SessionRecord }> = [];
		for (const entry of readdirSync(SESSIONS_DIR)) {
			if (!entry.endsWith(".json")) continue;
			const record = readSessionRecord(entry.slice(0, -5));
			if (record !== null) out.push({ id: entry.slice(0, -5), record });
		}
		return out;
	}

	function otherLiveRecords(): SessionRecord[] {
		return allRecords()
			.filter(({ id, record }) => id !== sessionId && Date.now() - record.heartbeat <= LOCK_STALE_MS)
			.map(({ record }) => record);
	}

	/** Emoji in use by another live session, keyed to the badge that shows who holds each one. */
	function badgesInUse(): Map<string, SessionRecord> {
		const held = new Map<string, SessionRecord>();
		for (const record of otherLiveRecords()) {
			if (record.emoji.length > 0) held.set(record.emoji, record);
		}
		return held;
	}

	/** Codes heading another live session's name, its badge code or else its omp title card's. */
	function codesInUse(): Map<string, SessionRecord> {
		const held = new Map<string, SessionRecord>();
		for (const record of otherLiveRecords()) {
			const code = record.code.length > 0 ? record.code : (cardOf(record.name)?.code ?? "");
			if (code.length > 0) held.set(code, record);
		}
		return held;
	}

	/**
	 * The palette is a courtesy for a session whose agent has not chosen yet, and a badge is only
	 * worth having while it is unique, so an exhausted palette yields nothing rather than a second
	 * copy of somebody else's emoji. Such a session shows no emoji until its agent picks one.
	 */
	function freeBadge(taken: Set<string>): string {
		return BADGE_PALETTE.find((candidate) => !taken.has(candidate)) ?? "";
	}

	/** The claim file verbatim: breaking one is only safe while it is byte-for-byte the one inspected. */
	function badgeClaimBytes(): string | null {
		try {
			return readFileSync(BADGE_LOCK_FILE, "utf8");
		} catch {
			return null;
		}
	}

	/** What a claim has to prove: who holds it, and when they took it. */
	function badgeClaimOf(raw: string): { token: string; heartbeat: number | null } | null {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (parsed === null || typeof parsed !== "object") return null;
			return {
				token: "token" in parsed && typeof parsed.token === "string" ? parsed.token : "",
				heartbeat: "heartbeat" in parsed && typeof parsed.heartbeat === "number" ? parsed.heartbeat : null,
			};
		} catch {
			return null;
		}
	}

	/** The token of a won claim, or null when the claim is held elsewhere. */
	function takeBadgeClaim(): string | null {
		const token = randomUUID();
		try {
			writeFileSync(BADGE_LOCK_FILE, JSON.stringify({ sessionId, pid: process.pid, token, heartbeat: Date.now() }), {
				flag: "wx",
			});
			return token;
		} catch {}
		const raw = badgeClaimBytes();
		if (raw === null) return null;
		const beat = badgeClaimOf(raw)?.heartbeat ?? null;
		// The claim spans two file writes, so anything older than seconds died holding it. An
		// unreadable claim proves no liveness at all and must not wedge every badge behind it.
		if (beat !== null && Date.now() - beat < BADGE_CLAIM_STALE_MS) return null;
		// Break only the exact file just inspected: a claim written since then carries a fresh random
		// token, and deleting that one would hand two sessions the same emoji.
		if (badgeClaimBytes() === raw) {
			try {
				unlinkSync(BADGE_LOCK_FILE);
			} catch {}
		}
		return null;
	}

	/** Releasing somebody else's claim is what lets a third session in, so ownership is proved first. */
	function releaseBadgeClaim(token: string): boolean {
		const raw = badgeClaimBytes();
		if (raw === null || badgeClaimOf(raw)?.token !== token) return false;
		try {
			unlinkSync(BADGE_LOCK_FILE);
		} catch {}
		return true;
	}

	/**
	 * Claiming a badge reads every live record and then writes this one, and two sessions can
	 * interleave those halves into a shared emoji. An exclusive claim file closes that window:
	 * whoever holds it checks and persists alone, and a caller told the claim was unavailable
	 * retries rather than proceeding, because an unchecked write is the duplicate being prevented.
	 *
	 * No filesystem offers a delete conditional on content, so a claim broken as stale can in
	 * principle be one that a third process had just taken. That is why ownership is proved again
	 * after the work and `undo` puts the record back: a pass whose exclusivity did not hold leaves
	 * nothing behind, and the next attempt decides afresh.
	 */
	async function withBadgeClaim<T>(work: () => T, undo: () => void): Promise<{ ok: true; value: T } | { ok: false }> {
		for (let attempt = 0; attempt < 24; attempt++) {
			const token = takeBadgeClaim();
			if (token !== null) {
				let value: T;
				try {
					value = work();
				} catch (error) {
					releaseBadgeClaim(token);
					undo();
					throw error;
				}
				if (releaseBadgeClaim(token)) return { ok: true, value };
				undo();
				continue;
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		undo();
		return { ok: false };
	}

	/** A session that lost the startup race for the claim shows no emoji until it wins one. */
	async function claimBadgeIfMissing(ctx: ExtensionContext): Promise<void> {
		let placed = false;
		const claimed = await withBadgeClaim(
			() => {
				// Waiting for the claim takes long enough for the agent to have chosen a badge, and a
				// chosen emoji outranks any placeholder this would put in its place.
				if (badgeEmoji.length > 0) return;
				badgeEmoji = freeBadge(new Set(badgesInUse().keys()));
				placed = badgeEmoji.length > 0;
				writeSessionRecord(ctx);
			},
			() => {
				if (!placed) return;
				placed = false;
				badgeEmoji = "";
				writeSessionRecord(ctx);
			},
		);
		if (!claimed.ok) pi.logger.warn("notify-telegram: badge claim still unavailable, this session shows no emoji");
	}

	/** Whether `pid` still runs. A killed omp whose parent never reaped it is a zombie, which kill(pid, 0) still finds. */
	function processRuns(pid: number): boolean {
		if (pid <= 0) return false;
		try {
			process.kill(pid, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
		}
		// A tmux server that lost the window leaves a zombie behind.
		try {
			return !/\) Z /u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
		} catch {
			return true;
		}
	}

	/** Restarts `awakeSince` when this process has not run for a while, as after the machine slept, and says so. */
	function noteWake(): boolean {
		const now = Date.now();
		const gap = now - lastRunAt;
		const woke = gap > WAKE_GAP_MS;
		if (woke) {
			awakeSince = now;
			if (ownsLock()) silenceWakeGap += gap;
		}
		lastRunAt = now;
		return woke;
	}

	/** How long this process has run without a gap, zero when the drain tick has yet to see a wake. */
	function awakeFor(): number {
		const now = Date.now();
		return now - lastRunAt > WAKE_GAP_MS ? 0 : now - awakeSince;
	}

	/**
	 * Another live instance writes the record of `id` and outranks this one. omp lets the first process to
	 * save a session keep it and moves the other on its next save, so a proven lease wins. Between two
	 * instances that have not saved since they started, the smaller instance id wins, so exactly one yields.
	 */
	function heldElsewhere(id: string): boolean {
		const holder = readSessionRecord(id);
		if (holder === null || holder.instance === instance) return false;
		if (holder.heartbeat === 0 || !processRuns(holder.pid)) return false;
		// Sleep stops every process at once, so a live holder is taken for hung only after it missed its
		// heartbeats through a stretch this process was awake for.
		if (Date.now() - holder.heartbeat > LOCK_STALE_MS && awakeFor() > LOCK_STALE_MS) return false;
		const leased = leasedId === id;
		return holder.leased === leased ? holder.instance < instance : holder.leased;
	}

	/** Session id prefixes are timestamps and collide; routing needs a random token. */
	function claimTag(): string {
		const taken = new Set(otherLiveRecords().map((record) => record.tag));
		for (const kept of [readSessionRecord(sessionId)?.tag, sessionTag]) {
			if (kept !== undefined && /^[a-z0-9]{5}$/u.test(kept) && !taken.has(kept)) return kept;
		}
		for (let attempt = 0; attempt < 128; attempt++) {
			const candidate = Math.random().toString(36).slice(2, 7).padEnd(5, "0");
			if (!taken.has(candidate)) return candidate;
		}
		// Beyond 128 collisions the roster is effectively full; a clash is astronomically unlikely.
		return Math.random().toString(36).slice(2, 7).padEnd(5, "0");
	}

	/**
	 * Sets aside for restore a stale record that died, unless its process still runs on this boot, and one a
	 * reboot or poweroff shut down, once the machine booted again. `crashesOnly` leaves a record the user
	 * closed in place, because a resume reads its reply routing and standing question.
	 */
	function reapDeadSessions(crashesOnly: boolean): void {
		if (!existsSync(SESSIONS_DIR)) return;
		const crashed: string[] = [];
		const batch = randomUUID();
		let machine = false;
		for (const entry of readdirSync(SESSIONS_DIR)) {
			if (!entry.endsWith(".json")) continue;
			const id = entry.slice(0, -5);
			if (!isStateToken(id) || id === sessionId) continue;
			const record = readSessionRecord(id, true);
			// A live session refreshes its heartbeat every 15 seconds, so a stale one is gone.
			if (record !== null && Date.now() - record.heartbeat <= LOCK_STALE_MS) continue;
			const hold = readJsonFile(join(RESTART_HOLD_DIR, `${id}.json`)) as { at?: unknown } | null;
			if (hold !== null && typeof hold.at === "number" && Date.now() - hold.at < RESTART_MARKER_MS) continue;
			if (record?.boot === BOOT_ID && shutdownHold(id) !== null) continue;
			const bootKnown = record !== null && record.boot.length > 0 && BOOT_ID.length > 0;
			const restarted = bootKnown && record.boot !== BOOT_ID;
			const halted = record !== null && record.heartbeat === 0 && record.systemShutdownAt > 0;
			// The machine is still going down, and only its next boot offers the session.
			if (halted && bootKnown && !restarted) continue;
			const died = record !== null && record.heartbeat > 0;
			const restorable = died || (halted && restarted);
			if (crashesOnly && !restorable) continue;
			if (died && !restarted && processRuns(record.pid)) continue;
			mkdirSync(REACTION_ROUTE_LOCK_DIR, { recursive: true, mode: 0o700 });
			const closing = reactionRouteClosingFile(id);
			dropStaleFence(closing);
			try {
				writeFileSync(closing, randomUUID(), { flag: "wx", mode: 0o600 });
			} catch {
				continue;
			}
			try {
				const queuedRedos = discardQueuedRedos(id);
				if (queuedRedos > 0) {
					detach(
						() =>
							serviceNotice("Grade kept, but its session ended before the queued redo could reach the agent.", false),
						"dead-session redo notice",
					);
				}
				const dropped = holdDeadInbox(id, record);
				if (dropped.length > 0) {
					const title = titleOf(id);
					detach(
						() =>
							serviceNotice(
								`**${title}** ended before it read ${dropped.join(", ")}, which only a running session can act on, so nothing was done with ${dropped.length === 1 ? "it" : "them"}.`,
								false,
							),
						"dead-session inbox notice",
					);
				}
				if (restorable) {
					const kept: CrashRecord = { record, batch, machine: restarted, restoringAt: 0, error: "", dismissed: false };
					writePrivateJson(CRASH_DIR, `${id}.json`, kept);
					markCrashedPane(record.tmuxPane);
					crashed.push(id);
					machine ||= restarted;
					// The ask died with its process. The restored agent asks again if it still needs to.
					const question = record.question;
					if (question !== null)
						detach(() => settleKeyboard(question, closedKeyboard("Session crashed")), "crashed ask close");
				}
				if (!restorable && record !== null) retireRecordedPin(record);
				unlinkSync(join(SESSIONS_DIR, entry));
				// A crash card's restore resumes voting with the ballot the session last cast.
				if (!restorable) removeStatePath(BALLOT_DIR, `${id}.json`);
				rmSync(join(INBOX_DIR, id), { recursive: true, force: true });
				// The crash card counts held updates itself, and a restore delivers them.
				if (!restorable && listPending(id).items.length > 0) detach(() => raiseResumeCard(id), "resume card");
				rmSync(reactionRouteLockFile(id), { force: true });
			} finally {
				rmSync(closing, { force: true });
			}
		}
		if (crashed.length === 0) return;
		const card: CrashBatch = { at: Date.now(), ids: crashed, machine, messageId: null, shown: "" };
		writePrivateJson(CRASH_BATCH_DIR, `${batch}.json`, card);
	}

	let lastReap = 0;

	/** Removes `name` under `dir` only when it resolves inside the private state directory, since session ids name it. */
	function removeStatePath(dir: string, name: string): void {
		removePrivateStatePath(STATE_DIR, dir, name);
	}

	/** Downloaded files are working input, and sent messages are grading records. Neither is an archive. */
	function reapOldFiles(): void {
		if (Date.now() - lastReap < 3_600_000) return;
		lastReap = Date.now();
		const root = `${resolve(STATE_DIR)}${sep}`;
		for (const [dir, keepMs] of [
			[MEDIA_DIR, MEDIA_KEEP_MS],
			[SENT_DIR, SENT_KEEP_MS],
			[INCOMING_DIR, INCOMING_KEEP_MS],
			// A crash card nobody touched for a week is not coming back.
			[CRASH_DIR, CRASH_KEEP_MS],
			[CRASH_BATCH_DIR, CRASH_KEEP_MS],
			[FROZEN_CARD_DIR, CRASH_KEEP_MS],
			[PENDING_UNPINS_DIR, 3_600_000],
		] as const) {
			if (!existsSync(dir)) continue;
			for (const entry of readdirSync(dir)) {
				const path = resolve(dir, entry);
				if (!path.startsWith(root)) continue;
				try {
					if (Date.now() - statSync(path).mtimeMs <= keepMs) continue;
					if (dir === PENDING_UNPINS_DIR && readJsonFile(path) !== null) continue;
					if (dir === CRASH_DIR && entry.endsWith(".json")) {
						const id = entry.slice(0, -5);
						const kept = readCrash(id);
						if (kept !== null) {
							if (!crashRestored(id, kept, kept.batch)) retireRecordedPin(kept.record);
							clearCrashedPane(kept.record.tmuxPane);
						}
					}
					unlinkSync(path);
				} catch {}
			}
		}
		// A ballot outlives its voter only while a crash card can still restore it.
		for (const entry of listJson(BALLOT_DIR)) {
			const id = entry.slice(0, -5);
			if (readSessionRecord(id, true) === null && readCrash(id) === null) removeStatePath(BALLOT_DIR, entry);
		}
		// A writer killed between the temp write and the rename leaves its temp behind, which no reader wants.
		for (const dir of [SESSIONS_DIR, STATE_DIR]) {
			if (!existsSync(dir)) continue;
			for (const entry of readdirSync(dir)) {
				if (!entry.endsWith(".tmp")) continue;
				const path = resolve(dir, entry);
				if (!path.startsWith(root)) continue;
				try {
					if (Date.now() - statSync(path).mtimeMs > 3_600_000) unlinkSync(path);
				} catch {}
			}
		}
	}

	function badge(ctx: ExtensionContext): string {
		const detail = workNameOf(badgeCode, badgeOverride, ctx.sessionManager.getSessionName() ?? "");
		return badgeLine(badgeEmoji, ctx.cwd, detail, sessionTag);
	}

	/** The same badge for a session this process does not own, rebuilt from its record. */
	function badgeOf(record: SessionRecord): string {
		return badgeLine(record.emoji, record.cwd, workNameOf(record.code, record.label, record.name), record.tag);
	}
	function taskName(ctx: ExtensionContext): string {
		const named = workNameOf(badgeCode, badgeOverride, ctx.sessionManager.getSessionName() ?? "");
		if (named.length > 0) return clip(named, 60);
		const folder =
			ctx.cwd
				.split("/")
				.filter((part) => part.length > 0)
				.pop() ?? ctx.cwd;
		return `${folder} [${sessionTag}]`;
	}

	/** The location shown in notifications, as `session:window.pane`. Re-read per message because windows move. */
	function tmuxLocation(): string | null {
		const pane = process.env.TMUX_PANE;
		if (process.env.TMUX === undefined || pane === undefined) return null;
		try {
			const out = execFileSync(
				"tmux",
				["display-message", "-p", "-t", pane, "#{session_name}\t#{window_index}\t#{pane_index}"],
				{ cwd: homedir(), timeout: 2000 },
			)
				.toString()
				.trim();
			const [session, index, paneIndex] = out.split("\t");
			if (session === undefined || index === undefined || index.length === 0) return null;
			return `${session}:${index}.${paneIndex ?? "0"}`;
		} catch {
			return null;
		}
	}

	/** The bar state the pane advertises for this session, written fire-and-forget so a slow tmux never holds a turn end. */
	function setPaneState(value: PaneState): void {
		const pane = process.env.TMUX_PANE;
		if (pane === undefined) return;
		detach(() => run("tmux", ["set-option", "-p", "-t", pane, "@omp_state", value], 2_000), "pane state");
	}

	/** Clears the pane state, which also drops a crashed an earlier omp left behind in this pane. */
	function clearPaneState(): void {
		const pane = process.env.TMUX_PANE;
		if (pane === undefined) return;
		detach(() => run("tmux", ["set-option", "-p", "-u", "-t", pane, "@omp_state"], 2_000), "pane state clear");
	}

	/** Marks the dead session's pane crashed, which the bar shows while its Restore card is open. */
	function markCrashedPane(pane: string): void {
		if (pane.length === 0) return;
		detach(() => run("tmux", ["set-option", "-p", "-t", pane, "@omp_state", "crashed"], 2_000), "crashed pane");
	}

	/** Drops crashed from a pane only while it still reads crashed, so a value another producer set is kept. */
	function clearCrashedPane(pane: string): void {
		if (pane.length === 0) return;
		detach(async () => {
			const read = await run("tmux", ["display-message", "-p", "-t", pane, "#{@omp_state}"], 2_000);
			if (read.ok && read.stdout === "crashed")
				await run("tmux", ["set-option", "-p", "-u", "-t", pane, "@omp_state"], 2_000);
		}, "crashed pane clear");
	}

	/** Puts this session's pane in front for the user's return, but never while they are typing elsewhere.
	 * Selecting the window alone lands on whichever pane was last active there, so a co-located session would
	 * shadow this one; select-pane makes this session's own pane current inside that window. */
	function focusTmuxWindow(): void {
		if (config === null || Date.now() - lastLocalInput < config.quietSeconds * 1000) return;
		const pane = process.env.TMUX_PANE;
		if (process.env.TMUX === undefined || pane === undefined) return;
		try {
			execFileSync("tmux", ["select-window", "-t", pane, ";", "select-pane", "-t", pane], {
				cwd: homedir(),
				timeout: 2000,
			});
		} catch {}
	}

	function closeSessionButtons(): InlineButton[][] {
		const label = process.env.TMUX === undefined ? "Close this session" : "Close this session and its tmux pane";
		return [
			[{ text: label, callback_data: `k:${sessionTag}`, style: "danger" }],
			[{ text: "Close this session and clear its messages", callback_data: `x:${sessionTag}`, style: "danger" }],
		];
	}

	/** A detached shell outlives omp, so the pane dies only after the process has exited. Killing the pane, not
	 * the window, leaves any sibling sessions sharing that window untouched; a lone pane still takes its tab down. */
	function scheduleTmuxPaneKill(): void {
		const pane = process.env.TMUX_PANE;
		if (process.env.TMUX === undefined || pane === undefined) return;
		if (!/^%\d+$/u.test(pane)) return;
		try {
			spawn("sh", ["-c", `sleep 2; exec tmux kill-pane -t '${pane}'`], {
				cwd: homedir(),
				detached: true,
				stdio: "ignore",
			}).unref();
		} catch {}
	}

	/** The buttons on record for a message, without the Listen row, or undefined when no keyboard is on record. */
	function recordedButtons(messageId: number): InlineButton[] | undefined {
		const markup = readSentRecord(messageId)?.replyMarkup as { inline_keyboard?: InlineButton[][] } | undefined;
		return markup?.inline_keyboard?.flat();
	}

	/** Settles a close offer on the tapped button, so the buttons are dead even if the message cannot be deleted. */
	async function settleCloseTap(messageId: number, tapped: string): Promise<void> {
		closeTapMessageId = messageId;
		if (closeOfferMessageId === messageId) closeOfferMessageId = null;
		const label = recordedButtons(messageId)?.find((button) => button.callback_data === tapped)?.text;
		await settleKeyboard(messageId, chosenKeyboard([label ?? "Close this session"]));
	}

	/** Lets the ordinary shutdown path run and takes the tmux pane with it. */
	async function closeSessionFromTelegram(messageId?: number, tapped = ""): Promise<void> {
		try {
			if (messageId !== undefined) await settleCloseTap(messageId, tapped);
		} finally {
			scheduleTmuxPaneKill();
			sessionCtx?.shutdown();
		}
	}

	/** Removes this session's outgoing and routed incoming messages, reports the refusals, and shuts the pane down. */
	async function closeAndClearFromTelegram(messageId: number, tapped: string): Promise<void> {
		if (config === null) {
			scheduleTmuxPaneKill();
			sessionCtx?.shutdown();
			return;
		}
		detach(() => settleCloseTap(messageId, tapped), "close tap settle");
		const cfg = config;
		const outgoing = new Set<number>();
		for (const name of listJson(SENT_DIR)) {
			const id = Number(name.slice(0, -5));
			const record = readSentRecord(id);
			if (record !== null && record.session.id === sessionId) outgoing.add(id);
		}
		for (const id of recentMessages) outgoing.add(id);
		const incoming = new Set<number>();
		for (const name of listJson(INCOMING_DIR)) {
			const id = Number(name.slice(0, -5));
			if (!isTelegramMessageId(id)) continue;
			const record = parseIncomingRecord(readJsonFile(join(INCOMING_DIR, name)), id);
			if (record !== null && record.session.id === sessionId) incoming.add(id);
		}
		const messages = [...new Set([...outgoing, ...incoming])];
		let refused = 0;
		let removed = 0;
		try {
			for (let offset = 0; offset < messages.length; offset += 100) {
				const batch = messages.slice(offset, offset + 100);
				const accepted = await callTelegram<boolean>(
					cfg,
					"deleteMessages",
					{ chat_id: cfg.chatId, message_ids: batch },
					15_000,
				);
				for (const id of batch) {
					const deleted =
						accepted === true ||
						(await callTelegram<boolean>(cfg, "deleteMessage", { chat_id: cfg.chatId, message_id: id }, 10_000)) ===
							true;
					if (!deleted) {
						refused += 1;
						continue;
					}
					removed += 1;
					if (outgoing.has(id)) forgetSentMessage(id);
					if (incoming.has(id)) writePrivateJson(INCOMING_DIR, `${id}.json`, null);
				}
			}
		} catch (error) {
			// The connection broke mid-clear, so whatever was not confirmed stays in the chat.
			refused = messages.length - removed;
			pi.logger.warn("notify-telegram: clearing the session's messages failed", { error: String(error) });
		}
		try {
			if (refused > 0 && sessionCtx !== null) {
				await serviceNotice(
					`${messageHead(sessionCtx)}\n\nCould not remove ${refused} of ${messages.length} tracked messages. Telegram's deletion limit is 48 hours. The session will close with those messages left in the chat.`,
					false,
				);
			}
		} finally {
			scheduleTmuxPaneKill();
			sessionCtx?.shutdown();
		}
	}

	/** The close offer dies the moment new work starts; a stale destructive button invites accidents. */
	function retireCloseOffer(reason: string): void {
		closeOfferGeneration += 1;
		const messageId = closeOfferMessageId;
		if (messageId === null) return;
		closeOfferMessageId = null;
		if (sessionCtx !== null) writeSessionRecord(sessionCtx);
		detach(() => settleKeyboard(messageId, closedKeyboard(reason)), "close-offer retire");
	}

	/** One line per omp pane, read from the same pane titles that drive the tmux tabs. Listing panes, not windows,
	 * keeps sessions that share a window from collapsing into the window's single active-pane title. */
	function fleetReport(): string | null {
		if (process.env.TMUX === undefined) return null;
		let out: string;
		try {
			out = execFileSync(
				"tmux",
				[
					"list-panes",
					"-a",
					"-F",
					"#{session_name}\t#{window_index}\t#{window_bell_flag}\t#{@omp_priority}\t#{pane_id}\t#{pane_title}",
				],
				{ cwd: homedir(), timeout: 2000 },
			).toString();
		} catch {
			return null;
		}
		const parsed: {
			session: string;
			index: string;
			sep: string;
			bell: boolean;
			label: string;
			priority: boolean;
			pane: string;
		}[] = [];
		const ompPanesPerWindow = new Map<string, number>();
		for (const raw of out.split("\n")) {
			const parts = raw.split("\t");
			if (parts.length < 6) continue;
			const title = parts.slice(5).join("\t");
			if (!title.startsWith("\u03C0 ")) continue;
			const key = `${parts[0]}\t${parts[1]}`;
			ompPanesPerWindow.set(key, (ompPanesPerWindow.get(key) ?? 0) + 1);
			parsed.push({
				session: parts[0] ?? "",
				index: parts[1] ?? "",
				sep: title.slice(2, 3),
				bell: parts[2] === "1",
				label: title.slice(4),
				priority: parts[3] === "high",
				pane: parts[4] as string,
			});
		}
		const rows: {
			session: string;
			index: string;
			state: keyof typeof counts;
			label: string;
			priority: boolean;
			pane: string;
		}[] = [];
		const counts = { working: 0, waiting: 0, finished: 0, idle: 0 };
		for (const pane of parsed) {
			// window_bell_flag is a window property, so list-panes repeats it on every pane in the window.
			// Trust it as finished only where the window holds one omp pane, else the bell cannot name its session.
			const finished = pane.bell && ompPanesPerWindow.get(`${pane.session}\t${pane.index}`) === 1;
			const state =
				pane.sep === "!" ? "waiting" : SPINNER_FRAMES.has(pane.sep) ? "working" : finished ? "finished" : "idle";
			counts[state] += 1;
			rows.push({
				session: pane.session,
				index: pane.index,
				state,
				label: pane.label,
				priority: pane.priority,
				pane: pane.pane,
			});
		}
		if (rows.length === 0) return "\u{1F535} No omp windows in tmux right now.";
		const manySessions = new Set(rows.map((row) => row.session)).size > 1;
		const summary = (
			[
				[counts.working, "working"],
				[counts.waiting, "waiting for you"],
				[counts.finished, "finished"],
				[counts.idle, "idle"],
			] as const
		)
			.filter(([count]) => count > 0)
			.map(([count, word]) => `${count} ${word}`)
			.join(", ");
		const glyphs = { working: "\u{1F7E2}", waiting: "\u{1F534}", finished: "\u2705", idle: "\u26AA" };
		// The focus vote first, with the user's own window marks above it, then whatever wants a human, then what
		// it can hand over, then what is still busy.
		const rank = { waiting: 0, finished: 1, working: 2, idle: 3 };
		const focus = readTally("points");
		const paneSession = new Map(
			allRecords()
				.filter(({ record }) => record.tmuxPane.length > 0)
				.map(({ id, record }) => [record.tmuxPane, id]),
		);
		const panePoints = new Map(rows.map((row) => [row.pane, focus.points.get(paneSession.get(row.pane) ?? "") ?? 0]));
		const marked = new Set(rows.filter((row) => row.priority).map((row) => row.pane));
		const stateRank = new Map(rows.map((row) => [row.pane, rank[row.state]]));
		const order = byPriority(panePoints, marked, (a, b) => (stateRank.get(a) as number) - (stateRank.get(b) as number));
		const lines = rows
			.sort((a, b) => order(a.pane, b.pane))
			.map((row) => {
				const mark = row.priority ? "\u2757 " : "";
				const where = manySessions ? `${row.session}:` : "";
				return `${glyphs[row.state]} ${mark}${where}${row.index} ${row.label}`;
			});
		return `\u{1F39B} ${summary}\n${lines.join("\n")}`;
	}

	/**
	 * The two lines every message from this session opens with, which session is speaking, then what it is
	 * working on, with which model, and where its terminal is. Pass the session's known tmux tab to pin the
	 * location without re-reading tmux, which matters when the head is stored rather than sent at once.
	 */
	function messageHead(ctx: ExtensionContext, tmux?: string | null): string {
		return `${badge(ctx)}\n${sessionContextLine(ctx, tmux)}`;
	}

	function sessionContextLine(ctx: ExtensionContext, tmux?: string | null): string {
		const model = ctx.model === undefined ? "unavailable" : `${ctx.model.provider}/${ctx.model.id}`;
		const location = tmux === undefined ? tmuxLocation() : tmux;
		return `Task: ${taskName(ctx)} | Model: ${model} | Tmux: ${location ?? "not attached"}`;
	}

	function lastAssistantTail(ctx: ExtensionContext): string {
		try {
			if (typeof ctx.sessionManager.getBranch !== "function") return "";
			const branch = ctx.sessionManager.getBranch() as unknown[];
			for (let i = branch.length - 1; i >= 0; i--) {
				const entry = branch[i] as { type?: unknown; message?: { role?: unknown; content?: unknown } };
				if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
				const content = entry.message.content;
				if (!Array.isArray(content)) continue;
				for (let j = content.length - 1; j >= 0; j--) {
					const block = content[j] as { type?: unknown; text?: unknown };
					if (block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
						const tail =
							block.text
								.trim()
								.split(/\n{2,}/)
								.at(-1) ?? "";
						return tail;
					}
				}
			}
		} catch {}
		return "";
	}

	function withHead(ctx: ExtensionContext, title: string, body: string): string {
		return `${messageHead(ctx)}\n\n**${title}**\n${body}`;
	}

	/**
	 * A notice the session makes about itself is tracked, so replying to it routes back here. A
	 * poller-level refusal about someone else's message is not: replying to that would mean nothing.
	 */
	async function serviceNotice(text: string, routable = true): Promise<void> {
		if (config === null) return;
		await sendOrEdit(
			config,
			"sendMessage",
			{ chat_id: config.chatId },
			`\u{1F535} ${text}`,
			"",
			routable ? "notice" : null,
		);
	}

	async function sessionNotice(ctx: ExtensionContext, text: string): Promise<void> {
		await serviceNotice(`${messageHead(ctx)}\n\n${text}`);
	}

	/** A notice the poller owes, sent without holding up the updates queued behind it. Never a reply target. */
	function pollerNotice(text: string): void {
		detach(() => serviceNotice(text, false), "poller notice");
	}

	/** Structured markdown (tables, fences) goes out as a native rich message; anything else keeps the HTML subset path. */
	async function sendStructured(
		cfg: Config,
		body: Record<string, unknown>,
		plain: string,
		keep: string,
		kind: SentKind,
		payload?: unknown,
		beforeRecord?: (messageId: number) => void,
		onRefused?: (failure: TelegramFailure) => void,
	): Promise<TelegramMessage | null> {
		const sentSession = snapshotSentSession();
		if (/```|(^|\n)\|.+\|/.test(plain)) {
			const sent = await whileSending(() =>
				withSentRecordMarker(async () => {
					const accepted = await callTelegram<TelegramMessage>(
						cfg,
						"sendRichMessage",
						{
							...body,
							reply_markup: withListenButton(body.reply_markup, kind, plain + keep),
							rich_message: { markdown: plain + keep },
						},
						15_000,
					);
					if (accepted !== null) {
						trackSent(accepted, kind, plain + keep, sentSession, payload, beforeRecord, body.reply_markup);
					}
					return accepted;
				}),
			);
			if (sent !== null) return sent;
		}
		return await sendOrEdit(cfg, "sendMessage", body, plain, keep, kind, payload, beforeRecord, sentSession, onRefused);
	}

	/** `keep` is a short tail exempt from truncation, so an oversized body cannot swallow the usage footer. */
	async function notify(
		ctx: ExtensionContext,
		kind: SentKind,
		title: string,
		body: string,
		extra: Record<string, unknown> = {},
		keep = "",
		payload?: unknown,
		beforeRecord?: (messageId: number) => void,
		onRefused?: (failure: TelegramFailure) => void,
	): Promise<TelegramMessage | null> {
		if (config === null) return null;
		const sent = await sendStructured(
			config,
			{ chat_id: config.chatId, ...extra },
			withHead(ctx, title, body),
			keep,
			kind,
			payload,
			beforeRecord,
			onRefused,
		);
		lastNotifiedAt = Date.now();
		writeSessionRecord(ctx);
		return sent;
	}

	function finishApprovalNotice(ctx: ExtensionContext, notice: ApprovalNotice): void {
		if (approvalNotice !== notice || notice.messageId === null || notice.resolution === null || config === null) return;
		approvalNotice = null;
		const { approved, reason } = notice.resolution;
		const title = approved ? "Approval granted" : "Approval denied";
		const detail = reason.length > 0 ? `\nReason: ${reason}` : "";
		const cfg = config;
		detach(
			() =>
				sendOrEdit(
					cfg,
					"editMessageText",
					{ chat_id: cfg.chatId, message_id: notice.messageId },
					withHead(ctx, title, `${notice.toolName} was ${approved ? "approved" : "denied"}.${detail}`),
				),
			"approval resolution",
		);
	}

	/** One session's `/status` paragraph, built entirely from its record. */
	function statusLine(record: SessionRecord): string {
		const lines = [badgeOf(record), `State: ${record.state.length > 0 ? record.state : "unknown"}.`];
		if (record.health.length > 0) lines.push(`Provider: ${record.health}.`);
		if (record.summary.length > 0) lines.push(`Last: ${record.summary} (${relativeTime(record.summaryAt)})`);
		if (record.standing !== null) lines.push("A choice question stands open.");
		if (record.pinned !== null) lines.push("A red status is pinned.");
		return lines.join("\n");
	}

	/**
	 * Live sessions in the order the focus vote gives them, the user's own window marks first, and the most
	 * recently heard from first among sessions the vote leaves tied.
	 */
	function liveByFocus(): Array<{ id: string; record: SessionRecord }> {
		const live = allRecords().filter(({ record }) => Date.now() - record.heartbeat <= LOCK_STALE_MS);
		const heard = new Map(live.map(({ id, record }) => [id, record.lastNotified]));
		const { points, marked } = readTally("points");
		const order = byPriority(points, marked, (a, b) => (heard.get(b) as number) - (heard.get(a) as number));
		return live.sort((a, b) => order(a.id, b.id));
	}

	/** Every live session in one message, in focus order. */
	function statusReport(): string {
		const live = liveByFocus();
		if (live.length === 0) return "No live omp sessions.";
		return live.map(({ record }) => statusLine(record)).join("\n\n");
	}

	/** Renders the complete request Luca's inbox button covers. */
	function approvalLine(request: RequestCard): string {
		return inboxLine({
			badge: titleOf(request.requester),
			kind: request.kind,
			repo: request.owner ? `${request.owner}/${request.name}` : request.name,
			reference: `${"branch" in request ? request.branch : "url" in request ? request.url : ""} · ${request.state}`,
			sha: "sha" in request ? request.sha : "",
			summary: isApproval(request)
				? `${request.summary || request.question}${request.kind === "commit" ? `\nCheckout \`${request.worktree}\`` : ""}`
				: request.kind === "push"
					? pushCardBody(request)
					: "",
			condition: isApproval(request) ? request.condition : "",
			coverage:
				request.kind === "push" || request.kind === "pr"
					? readCoverageResult(STATE_DIR, `${request.owner}/${request.name}`, request.sha)
					: null,
		});
	}

	interface ApprovalInbox {
		text: string;
		buttons: InlineButton[][];
		page: number;
		pages: number;
	}

	interface DashboardContent {
		text: string;
		inbox: ApprovalInbox;
	}

	/** Lists durable requests without buttons for hidden approval details. */
	function approvalInbox(selected = readDashboard()?.page ?? 0, listAll = false): ApprovalInbox {
		const entries = allRequests()
			.map((request) => ({ request, standing: requestStanding(request.state) }))
			.filter(({ standing }) => standing !== "settled")
			.sort(
				(left, right) =>
					Number(left.standing !== "waiting") - Number(right.standing !== "waiting") ||
					right.request.at - left.request.at ||
					left.request.id.localeCompare(right.request.id),
			)
			.map(({ request }) => {
				const complete = approvalLine(request);
				const fullCard =
					complete.length > INBOX_PAGE_BUDGET ||
					(request.kind === "push" &&
						(request.count > request.commits.length || request.removedCount > request.removed.length));
				const line =
					fullCard && !listAll
						? `${clip(titleOf(request.requester), 100)} · ${request.kind} · Read full request`
						: complete;
				return { request, line, fullCard };
			});
		const page = inboxPage(entries, selected);
		const visible = listAll ? entries : page.entries;
		const buttons: InlineButton[][] = visible.map(({ request, fullCard }) => [
			{
				text: buttonText(
					`${titleOf(request.requester)} · ${request.kind} · ${fullCard ? "Read full request" : request.name || request.id.slice(0, 8)} · ${request.state}`,
				),
				callback_data: `u:${request.id}:${!fullCard && inboxTap(request.kind) === "approve" ? "l" : "v"}`,
			},
		]);
		if (page.pages > 1)
			buttons.push([
				{ text: "‹", callback_data: `ib:${Math.max(0, page.page - 1)}` },
				{ text: `${page.page + 1}/${page.pages}`, callback_data: `ib:${page.page}` },
				{ text: "›", callback_data: `ib:${Math.min(page.pages - 1, page.page + 1)}` },
			]);
		const taps = readJsonFile(join(STATE_DIR, "user-taps.json"));
		const hour = nightHour(
			Array.isArray(taps) ? taps.filter((tap): tap is number => typeof tap === "number") : [],
			Date.now(),
		);
		const night = nightWindow(hour, Date.now());
		if (night) buttons.push([{ text: "Night batch", callback_data: "night" }]);
		return {
			text: [
				`**Approval inbox${listAll ? "" : ` · ${page.page + 1}/${page.pages}`}**`,
				...visible.map((entry) => entry.line),
				...(night ? ["Night batch available"] : []),
			].join("\n\n"),
			buttons,
			page: page.page,
			pages: page.pages,
		};
	}

	interface NightBatch {
		id: string;
		at: number;
		sessions: string[];
		state: "waiting" | "sending" | "sent";
		sender: number;
		sendingAt: number;
	}
	let nightDeadline: { id: string; until: number } | null = null;

	/** Requests conditional overnight permissions from every live task. */
	async function nightBatch(cfg: Config): Promise<void> {
		await withFileLock(join(STATE_DIR, "night.lock"), 10_000, () => {
			const previous = readJsonFile(join(STATE_DIR, "night.json")) as NightBatch | null;
			if (previous !== null && previous.state !== "sent") return;
			const tasks = listTasks(TASKS_DIR).filter((task) => task.state === "live");
			const sessions = [
				...new Set(
					tasks.flatMap((task) => [task.conductor, ...task.members.map((member) => member.session)]).filter(Boolean),
				),
			];
			const batch: NightBatch = {
				id: randomUUID(),
				at: Date.now(),
				sessions,
				state: "waiting",
				sender: 0,
				sendingAt: 0,
			};
			writePrivateJson(STATE_DIR, "night.json", batch);
			for (const task of tasks) {
				const text = `Luca requested overnight batch ${batch.id}. File conditional approval requests for the commits, pushes and merges expected before morning. End the turn within 15 minutes to include them in this batch.`;
				sendLead(task, text);
				for (const member of task.members)
					if (member.session !== task.conductor) sendLead(task, text, { to: member.session });
			}
		});
		await finishNightBatch(cfg);
	}

	/** Sends the collected inbox after members finish or the collection deadline expires. */
	async function finishNightBatch(cfg: Config): Promise<void> {
		const claimed = await withFileLock(join(STATE_DIR, "night.lock"), 10_000, () => {
			const batch = readJsonFile(join(STATE_DIR, "night.json")) as NightBatch | null;
			if (batch === null || batch.state === "sent") return null;
			if (batch.state === "sending" && processRuns(batch.sender) && monotonicMs() - batch.sendingAt < 45_000)
				return null;
			if (nightDeadline?.id !== batch.id)
				nightDeadline = { id: batch.id, until: monotonicMs() + Math.max(0, batch.at + 15 * 60_000 - Date.now()) };
			const completed = batch.sessions.every(
				(session) => readJsonFile(join(STATE_DIR, "night-turns", `${session}.json`)) === batch.id,
			);
			if (!completed && monotonicMs() < nightDeadline.until) return null;
			const sending: NightBatch = { ...batch, state: "sending", sender: process.pid, sendingAt: monotonicMs() };
			writePrivateJson(STATE_DIR, "night.json", sending);
			return sending;
		});
		if (claimed === null) return;
		const inbox = approvalInbox(0);
		const sent = await callTelegram<TelegramMessage>(
			cfg,
			"sendMessage",
			{
				chat_id: cfg.chatId,
				text: toTelegramHtml(fitToTelegram(inbox.text, "")),
				parse_mode: "HTML",
				reply_markup: { inline_keyboard: inbox.buttons },
			},
			15_000,
		);
		await withFileLock(join(STATE_DIR, "night.lock"), 10_000, () => {
			const current = readJsonFile(join(STATE_DIR, "night.json")) as NightBatch | null;
			if (current?.id === claimed.id && current.state === "sending" && current.sendingAt === claimed.sendingAt)
				writePrivateJson(STATE_DIR, "night.json", {
					...current,
					state: isTelegramMessageId(sent?.message_id) ? "sent" : "waiting",
				});
		});
	}

	/** Computes the fleet's unresolved asks, approvals, merge opportunities and red statuses. */
	function waitingOnUser(): WaitingItem[] {
		const records = allRecords();
		const requests = allRequests();
		const watches: { id: string; label: string; green: boolean; mergeable: boolean; armed: boolean }[] = [];
		for (const session of listSessionDirs(WATCH_DIR)) {
			for (const entry of listJson(join(WATCH_DIR, session))) {
				const watch = prWatchOf(readJsonFile(join(WATCH_DIR, session, entry)));
				if (watch === null || watch.ended) continue;
				const identity = `${watch.owner}/${watch.name}/${watch.number}`;
				const readiness = readJsonFile(
					join(STATE_DIR, "merge-readiness", `${prWatchName(watch.owner, watch.name, watch.number)}.json`),
				) as { head?: string; mergeable?: boolean; green?: boolean } | null;
				watches.push({
					id: identity,
					label: `${watch.url} is green and mergeable`,
					green: readiness?.green === true,
					mergeable: readiness?.head === watch.head && readiness.mergeable === true,
					armed: requests.some(
						(request) =>
							isApproval(request) &&
							request.kind === "merge" &&
							["armed", "running"].includes(request.state) &&
							request.owner === watch.owner &&
							request.name === watch.name &&
							request.number === watch.number,
					),
				});
			}
		}
		return waitingItems({
			asks: records.flatMap(({ id, record }) =>
				[record.question, record.replyQuestion, record.standing?.messageId]
					.filter((message): message is number => typeof message === "number")
					.map((message) => ({ id: `${id}-${message}`, label: `${badgeOf(record)} has an open question` })),
			),
			approvals: requests.map((request) => ({
				id: request.id,
				state: request.state,
				label: `${titleOf(request.requester)} · ${request.kind}`,
			})),
			prs: watches,
			statuses: records.map(({ id, record }) => ({
				id: `${id}-${record.pinned}`,
				label: `${badgeOf(record)} · ${record.summary}`,
				red: record.pinned !== null,
				answered: record.pinned === null,
			})),
		});
	}

	/** Renders the pinned fleet board without clock-dependent text. */
	function dashboardReport(): DashboardContent {
		const waitingLines = [
			...new Set(
				waitingOnUser()
					.filter((item) => !item.id.startsWith("approval:"))
					.map((item) => item.label),
			),
		];
		const live = liveByFocus();
		const inbox = approvalInbox();
		if (waitingLines.length > 0) inbox.text += `\n\n**Waiting on Luca**\n${waitingLines.join("\n")}`;
		if (live.length === 0)
			return { text: fitToTelegram(`${inbox.text}\n\n\u{1F39B} No live omp sessions.`, ""), inbox };
		const lines = live.map(({ record }) => {
			const state = record.state.length > 0 ? record.state : "unknown";
			const flags = [
				record.health,
				record.standing !== null ? "choice open" : "",
				record.pinned !== null ? "red pinned" : "",
			].filter((flag) => flag.length > 0);
			const tail = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
			const said = record.summary.length > 0 ? `\n    ${record.summary} (${relativeTime(record.summaryAt)})` : "";
			return `${badgeOf(record)} \u00B7 ${state}${tail}${said}`;
		});
		// Fitted here rather than at the send, so the text compared, recorded and sent are one
		// string: a board past the limit would otherwise differ every tick and never stop editing.
		const findings = listTasks(TASKS_DIR)
			.filter((task) => task.state === "live")
			.flatMap((task) =>
				task.findings
					.filter((finding) => finding.state === "told")
					.map((finding) => `${task.slug} · ${finding.kind} · ${clip(finding.text.replace(/\s+/gu, " "), 160)}`),
			);
		return {
			text: fitToTelegram(
				`${inbox.text}\n\n\u{1F39B} Fleet\n${lines.join("\n")}${findings.length ? `\n${findings.join("\n")}` : ""}`,
				"",
			),
			inbox,
		};
	}

	function readDashboard(): { messageId: number; text: string; pinned: boolean; page: number } | null {
		if (!existsSync(DASHBOARD_FILE)) return null;
		try {
			const parsed: unknown = JSON.parse(readFileSync(DASHBOARD_FILE, "utf8"));
			if (parsed === null || typeof parsed !== "object") return null;
			const shown = parsed as { messageId?: unknown; text?: unknown; pinned?: unknown; page?: unknown };
			if (typeof shown.messageId !== "number" || typeof shown.text !== "string") return null;
			// A record written before the field existed may owe a pin, so only an explicit true reads as confirmed.
			return {
				messageId: shown.messageId,
				text: shown.text,
				pinned: shown.pinned === true,
				page: typeof shown.page === "number" && Number.isSafeInteger(shown.page) ? Math.max(0, shown.page) : 0,
			};
		} catch {
			return null;
		}
	}

	/**
	 * The board has its own claim rather than riding the poller lock. omp loads this extension from
	 * a working tree, so a fleet routinely mixes code versions, and a session started before the
	 * board existed holds the poller lock for hours while being unable to draw one. Old code never
	 * claims this file, so ownership lands on a session that can actually publish. The message id
	 * lives in a shared file rather than a session record, so the next owner adopts the board.
	 */
	function claimsBoard(): boolean {
		if (ownsLock(DASHBOARD_LOCK_FILE)) {
			refreshLock(DASHBOARD_LOCK_FILE);
			return true;
		}
		return acquireLock(DASHBOARD_LOCK_FILE);
	}

	function maybeDashboard(): void {
		if (config === null || !config.pinnedDashboard || dashboardInFlight || !claimsBoard()) return;
		if (Date.now() - dashboardPublishedAt < config.dashboardSeconds * 1000) return;
		let content: DashboardContent;
		let shown: { messageId: number; text: string; pinned: boolean; page: number } | null;
		try {
			content = dashboardReport();
			shown = readDashboard();
		} catch (error) {
			// Keeping a claim we cannot draw strands the board for every other session, which is the
			// same failure as a lock holder that has no board code at all.
			releaseLock(DASHBOARD_LOCK_FILE);
			pi.logger.warn("notify-telegram: gave up the fleet board", {
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		// Nothing is owed while the board already shows this text with its pin confirmed.
		if (shown !== null && shown.text === content.text && shown.pinned) return;
		dashboardInFlight = true;
		dashboardPublishedAt = Date.now();
		const cfg = config;
		detachBackground(() => publishDashboard(cfg, content, shown), "fleet dashboard");
	}

	/**
	 * What a refused edit says about the message it targeted. A second board or crash card needs its
	 * own place in the chat, and a board needs its own pin, which comes back as an incoming message, so
	 * re-posting on a refusal that says nothing about the message having vanished is expensive and
	 * self-sustaining. Only Telegram naming a missing message earns a replacement.
	 */
	function editVerdict(description: string): "gone" | "current" | "keep" {
		const said = description.toLowerCase();
		if (said.includes("not found") || said.includes("message_id_invalid")) return "gone";
		// The message already carries this text, which is what two publishers of one fleet collide on.
		if (said.includes("not modified")) return "current";
		return "keep";
	}

	async function publishDashboard(
		cfg: Config,
		content: DashboardContent,
		shown: { messageId: number; text: string; pinned: boolean; page: number } | null,
	): Promise<void> {
		try {
			const { text, inbox } = content;
			const rendered = {
				text: toTelegramHtml(text),
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
				reply_markup: { inline_keyboard: inbox.buttons },
			};
			const remember = (messageId: number, pinned: boolean): void =>
				writeFileAtomic(
					DASHBOARD_FILE,
					JSON.stringify({
						messageId,
						text,
						pinned,
						page: Math.min(readDashboard()?.page ?? inbox.page, inbox.pages - 1),
					}),
					0o600,
				);
			// A refused pin leaves the message owed; only a missing message earns a replacement.
			const tryPin = async (messageId: number): Promise<"confirmed" | "owed" | "gone"> => {
				let refusal = "";
				const pinned = await callTelegramRaw<TelegramMessage>(
					cfg,
					"pinChatMessage",
					{ chat_id: cfg.chatId, message_id: messageId, disable_notification: true },
					10_000,
					(failure) => {
						refusal = failure.description;
					},
				);
				if (pinned !== null) return "confirmed";
				const verdict = editVerdict(refusal);
				pi.logger.warn("notify-telegram: the fleet board pin was refused", { description: refusal, verdict });
				return verdict === "gone" ? "gone" : "owed";
			};
			if (shown !== null) {
				if (shown.text === text) {
					if (shown.pinned) return;
					// The text is already shown; only a missing pin is owed.
					const pin = await tryPin(shown.messageId);
					if (pin === "confirmed") return remember(shown.messageId, true);
					if (pin === "owed") return;
					// A message the pin says is gone earns a replacement.
				} else {
					let refusal = "";
					const edited = await callTelegramRaw<TelegramMessage>(
						cfg,
						"editMessageText",
						{ chat_id: cfg.chatId, message_id: shown.messageId, ...rendered },
						10_000,
						(failure) => {
							refusal = failure.description;
						},
					);
					if (edited !== null) {
						const pin = shown.pinned || (await tryPin(shown.messageId)) === "confirmed";
						return remember(shown.messageId, pin);
					}
					const verdict = editVerdict(refusal);
					pi.logger.warn("notify-telegram: the fleet board edit was refused", { description: refusal, verdict });
					if (verdict === "current") {
						const pin = shown.pinned || (await tryPin(shown.messageId)) === "confirmed";
						return remember(shown.messageId, pin);
					}
					// Keeping the board leaves the recorded text stale, which is what makes the next tick retry.
					// The owed pin rides the record through the refusal.
					if (verdict === "keep") return;
				}
			}
			const sent = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{ chat_id: cfg.chatId, ...rendered },
				15_000,
			);
			if (typeof sent?.message_id !== "number") {
				pi.logger.warn("notify-telegram: the fleet board could not be posted", { chatId: cfg.chatId });
				return;
			}
			remember(sent.message_id, (await tryPin(sent.message_id)) === "confirmed");
		} finally {
			dashboardInFlight = false;
		}
	}

	/**
	 * Telegram holds the status for five seconds, so it promises a message in seconds. A turn runs
	 * for minutes: the claim is bounded to the grace after an answer reaches the agent and to a send
	 * that outlives a tick, since one landing sooner needs no announcement.
	 */
	function maybeType(): void {
		if (config === null) return;
		sendingTicks = sendsInFlight > 0 ? sendingTicks + 1 : 0;
		const owed =
			turnActive &&
			replyOwedAt > 0 &&
			Date.now() - replyOwedAt < OWED_TYPING_MS &&
			pendingAsk === null &&
			!approvalWaiting;
		if (!owed && sendingTicks < 2) return;
		if (Date.now() - lastLocalInput < config.quietSeconds * 1000) return;
		if (Date.now() - draftSentAt < 10_000) return;
		if (Date.now() - typingSentAt < TYPING_MS) return;
		typingSentAt = Date.now();
		const cfg = config;
		detach(
			() => callTelegram(cfg, "sendChatAction", { chat_id: cfg.chatId, action: "typing" }, 10_000),
			"typing action",
		);
	}

	/** Telegram's own upload status, for the seconds a file spends going up. */
	function showUploading(action: "upload_photo" | "upload_document" | "record_voice" | "upload_voice"): void {
		if (config === null) return;
		const cfg = config;
		detach(() => callTelegram(cfg, "sendChatAction", { chat_id: cfg.chatId, action }, 10_000), "upload action");
	}

	/** Streams the turn as an ephemeral draft bubble with a native stop control. */
	function maybeDraft(): void {
		if (config === null || !config.streamDrafts || config.chatId <= 0 || sessionCtx === null) return;
		if (!turnActive || pendingAsk !== null || approvalWaiting) return;
		if (Date.now() - lastLocalInput < config.quietSeconds * 1000) return;
		if (!draftDirty || Date.now() - draftSentAt < DRAFT_MS) return;
		draftDirty = false;
		draftSentAt = Date.now();
		const context = messageHead(sessionCtx);
		const tool = currentTool.length > 0 ? `\u25B8 ${currentTool}` : "";
		const prefix = `${context}\n\n`;
		const suffix = tool.length > 0 ? `\n\n${tool}` : "";
		const tailLimit = Math.max(0, TELEGRAM_TEXT_MAX - prefix.length - suffix.length);
		const previewing = askPreview.length > 0;
		const source = previewing ? askPreview : draftText;
		let tail =
			tailLimit === 0 || source.length <= tailLimit
				? source.slice(0, tailLimit)
				: previewing
					? source.slice(0, tailLimit)
					: source.slice(-tailLimit);
		if (previewing) {
			const last = tail.charCodeAt(tail.length - 1);
			if (last >= 0xd800 && last <= 0xdbff) tail = tail.slice(0, -1);
		} else {
			const lead = tail.charCodeAt(0);
			if (lead >= 0xdc00 && lead <= 0xdfff) tail = tail.slice(1);
		}
		const text = tail.length > 0 ? `${prefix}${tail}${suffix}` : `${context}${suffix}`;
		const cfg = config;
		const body = { chat_id: cfg.chatId, draft_id: draftId };
		detach(
			() =>
				(async () => {
					// Unclosed constructs degrade to literal text in toTelegramHtml, so a rendered draft is safe
					// mid-stream; a rejected call still falls back to the raw text rather than dropping the tick.
					const sent = await callTelegram(
						cfg,
						"sendMessageDraft",
						{ ...body, text: toTelegramHtml(text), parse_mode: "HTML" },
						10_000,
					);
					if (sent === null) await callTelegram(cfg, "sendMessageDraft", { ...body, text }, 10_000);
				})(),
			"draft stream",
		);
	}

	/** One notice per kind per turn keeps recovery details concise. */
	function transparencyNotice(kind: string, text: string, ctx: ExtensionContext): void {
		if (config === null || noticedKinds.has(kind)) return;
		if (Date.now() - lastLocalInput < config.quietSeconds * 1000) return;
		noticedKinds.add(kind);
		detach(() => sessionNotice(ctx, text), "transparency notice");
	}

	/** Usage lines stay grouped by model, with the turn's tool count and wall time last. */
	function usageFooter(): string {
		const lines: string[] = [];
		for (const [model, usage] of turnUsageByModel) {
			const parts = [model];
			if (usage.input + usage.output > 0) {
				const [inTokens, outTokens] = [usage.input, usage.output].map((value) =>
					value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value),
				);
				parts.push(`${inTokens} in / ${outTokens} out`);
			}
			if (usage.cost > 0) parts.push(`$${usage.cost >= 0.095 ? usage.cost.toFixed(2) : usage.cost.toFixed(3)}`);
			lines.push(`\`${parts.join(" \u00B7 ")}\``);
		}
		const tail: string[] = [];
		if (turnTools > 0) tail.push(`${turnTools} ${turnTools === 1 ? "tool" : "tools"}`);
		// A stop with no `agent_end` behind it is still running as far as the clock is concerned.
		if (turnStartedAt > 0) {
			tail.push(duration((turnEndedAt > turnStartedAt ? turnEndedAt : Date.now()) - turnStartedAt));
		}
		if (tail.length > 0) lines.push(`\`${tail.join(" \u00B7 ")}\``);
		return lines.length === 0 ? "" : `\n\n${lines.join("\n")}`;
	}

	/** A thumbs-up on the delivered message: received, the turn is running. */
	function ackDelivered(messageId: number | undefined): void {
		if (config === null || typeof messageId !== "number") return;
		const cfg = config;
		detach(
			() =>
				callTelegram(
					cfg,
					"setMessageReaction",
					{ chat_id: cfg.chatId, message_id: messageId, reaction: [{ type: "emoji", emoji: "\u{1F44D}" }] },
					10_000,
				),
			"delivery receipt",
		);
	}

	/**
	 * A green turn plays the effect its agent chose, red gets pinned by the caller. A turn ending
	 * while the user is typing at the terminal still lands, without a sound and without the effect.
	 */
	function urgencyExtras(status: TurnStatus, quiet: boolean): Record<string, unknown> {
		if (quiet) return { disable_notification: true };
		if (status.effect === undefined || config === null || config.chatId <= 0) return {};
		return { message_effect_id: TURN_EFFECTS[status.effect].id };
	}

	function queueUnpin(cfg: Config, messageId: number, notBefore = 0): string {
		const name = `${cfg.chatId}_${messageId}.json`;
		writePrivateJson(PENDING_UNPINS_DIR, name, {
			chatId: cfg.chatId,
			messageId,
			notBefore,
			token: randomUUID(),
		});
		return name;
	}

	async function attemptUnpin(cfg: Config, name: string): Promise<void> {
		const existing = unpinsInFlight.get(name);
		if (existing !== undefined) return await existing;
		const raw = readJsonFile(join(PENDING_UNPINS_DIR, name)) as {
			chatId?: unknown;
			messageId?: unknown;
			notBefore?: unknown;
			token?: unknown;
		} | null;
		if (
			raw === null ||
			raw.chatId !== cfg.chatId ||
			!isTelegramMessageId(raw.messageId) ||
			typeof raw.notBefore !== "number" ||
			raw.notBefore > Date.now() ||
			typeof raw.token !== "string"
		) {
			return;
		}
		const work = (async () => {
			let refusal = "";
			let status = 0;
			const removed = await callTelegramRaw<boolean>(
				cfg,
				"unpinChatMessage",
				{ chat_id: cfg.chatId, message_id: raw.messageId },
				10_000,
				(failure) => {
					refusal = failure.description.toLowerCase();
					status = failure.status;
					pi.logger.warn("telegram call failed", { ...failure });
				},
			);
			const gone = refusal.includes("message to unpin not found") || refusal.includes("message_id_invalid");
			// A refusal that is neither a throttle nor a server error would come back word for word on every retry.
			const final = status > 0 && status !== 429 && status < 500;
			if (removed !== true && !gone && !final) return;
			if (removed !== true && !gone) {
				pi.logger.warn("notify-telegram: an unpin refused for good was given up", {
					messageId: raw.messageId,
					description: refusal,
				});
			}
			const current = readJsonFile(join(PENDING_UNPINS_DIR, name)) as { token?: unknown } | null;
			if (current?.token === raw.token) writePrivateJson(PENDING_UNPINS_DIR, name, null);
		})();
		unpinsInFlight.set(name, work);
		redPinOperations.add(work);
		try {
			await work;
		} finally {
			unpinsInFlight.delete(name);
			redPinOperations.delete(work);
		}
	}

	async function retryPendingUnpins(): Promise<void> {
		if (config === null || unpinSweepInFlight) return;
		const cfg = config;
		unpinSweepInFlight = true;
		try {
			for (const name of listJson(PENDING_UNPINS_DIR)) await attemptUnpin(cfg, name);
		} finally {
			unpinSweepInFlight = false;
		}
	}

	function retireRecordedPin(record: SessionRecord): void {
		if (config === null || record.pinned === null) return;
		const cfg = config;
		const name = queueUnpin(cfg, record.pinned, record.pinPendingUntil);
		detach(() => attemptUnpin(cfg, name), "recorded pin retire");
	}

	/** A red status stays pinned until the next turn touches the session. */
	async function pinRed(ctx: ExtensionContext, sent: TelegramMessage | null, generation: number): Promise<void> {
		if (config === null || typeof sent?.message_id !== "number" || generation !== redPinGeneration || !sessionAlive) {
			return;
		}
		const cfg = config;
		const messageId = sent.message_id;
		pinnedMessageId = messageId;
		pinPendingUntil = Date.now() + PIN_SETTLE_MS;
		writeSessionRecord(ctx);
		const work = (async () => {
			try {
				const pinned = await callTelegram<boolean>(
					cfg,
					"pinChatMessage",
					{ chat_id: cfg.chatId, message_id: messageId, disable_notification: true },
					10_000,
				);
				if (generation === redPinGeneration) {
					pinPendingUntil = 0;
					if (pinned !== true) pinnedMessageId = null;
					writeSessionRecord(ctx);
				}
			} finally {
				if (generation !== redPinGeneration) {
					const name = queueUnpin(cfg, messageId);
					await attemptUnpin(cfg, name);
				}
			}
		})();
		redPinOperations.add(work);
		try {
			await work;
		} finally {
			redPinOperations.delete(work);
		}
	}

	async function unpinRed(ctx: ExtensionContext): Promise<void> {
		redPinGeneration += 1;
		if (config === null) return;
		if (pinnedMessageId === null) return await retryPendingUnpins();
		const name = queueUnpin(config, pinnedMessageId, pinPendingUntil);
		pinnedMessageId = null;
		pinPendingUntil = 0;
		writeSessionRecord(ctx);
		await attemptUnpin(config, name);
	}

	/**
	 * One poller only, or Telegram 409s. Atomic `wx` create; ownership re-read, never cached. The owner is the
	 * extension instance, because two omp processes can report one session id.
	 */
	function readLock(file: string = LOCK_FILE): {
		instance: string;
		pid: number;
		heartbeat: number;
		code: string;
	} | null {
		if (!existsSync(file)) return null;
		try {
			const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
			if (parsed === null || typeof parsed !== "object") return null;
			const raw = parsed as { instance?: unknown; pid?: unknown; heartbeat?: unknown; code?: unknown };
			if (typeof raw.heartbeat !== "number") return null;
			return {
				instance: typeof raw.instance === "string" ? raw.instance : "",
				pid: typeof raw.pid === "number" ? raw.pid : 0,
				heartbeat: raw.heartbeat,
				// A lock an older version wrote names no code, and its holder judges only by its own rules.
				code: typeof raw.code === "string" ? raw.code : "",
			};
		} catch {
			return null;
		}
	}

	function acquireLock(file: string = LOCK_FILE): boolean {
		const mine = JSON.stringify({ instance, sessionId, pid: process.pid, heartbeat: Date.now(), code: codeStamp });
		try {
			writeFileSync(file, mine, { flag: "wx" });
		} catch {
			const held = readLock(file);
			// A fresh heartbeat proves nothing once its process is gone, so a dead holder's lock is free at once.
			// A lock that names no pid leaves only its heartbeat to judge it by.
			const fresh = held !== null && Date.now() - held.heartbeat < LOCK_STALE_MS;
			if (fresh && (held.pid === 0 || processRuns(held.pid))) return false;
			try {
				unlinkSync(file);
			} catch {}
			try {
				writeFileSync(file, mine, { flag: "wx" });
			} catch {
				return false;
			}
		}
		return ownsLock(file);
	}

	function ownsLock(file: string = LOCK_FILE): boolean {
		return readLock(file)?.instance === instance;
	}

	function refreshLock(file: string = LOCK_FILE): void {
		if (!ownsLock(file)) return;
		writeFileAtomic(
			file,
			JSON.stringify({ instance, sessionId, pid: process.pid, heartbeat: Date.now(), code: codeStamp }),
		);
	}

	function releaseLock(file: string = LOCK_FILE): void {
		if (file === LOCK_FILE) stopInhibitor();
		if (!ownsLock(file)) return;
		const path = resolve(file);
		if (!path.startsWith(`${resolve(STATE_DIR)}${sep}`)) return;
		try {
			unlinkSync(path);
		} catch {}
	}

	/** Finds the transcript for a retained session. */
	function transcriptPath(id: string): string {
		return findTranscript(OMP_SESSIONS_DIR, id);
	}

	/**
	 * The pane a session's process runs in. A record names its own pane when it is a valid pane id;
	 * older records name none, so the pane is found by pid, and a shell parent by its ppid.
	 */
	async function paneOf(record: SessionRecord): Promise<string> {
		const candidates: string[] = [];
		if (/^%\d+$/u.test(record.tmuxPane)) candidates.push(record.tmuxPane);
		const self = record.pid;
		const parent = parentOf(self);
		const listed = await run("tmux", ["list-panes", "-a", "-F", "#{pane_id}\t#{pane_pid}\t#{pane_dead}"], 2_000);
		for (const line of listed.stdout.split("\n")) {
			const parts = line.split("\t");
			const pane = parts[0] ?? "";
			if (parts.length < 3 || !/^%\d+$/u.test(pane) || parts[2] !== "0") continue;
			const pid = Number(parts[1]);
			if (pid === self || (parent > 0 && pid === parent)) {
				if (!candidates.includes(pane)) candidates.push(pane);
			}
		}
		for (const pane of candidates) {
			const alive = await run("tmux", ["display-message", "-p", "-t", pane, "#{pane_id}"], 2_000);
			if (alive.ok) return pane;
		}
		return "";
	}

	/** The tab line a restart notice needs, captured from the record the wave read. */
	function restartTab(record: SessionRecord): string {
		const name = workNameOf(record.code, record.label, record.name);
		return record.tmux === "" ? record.cwd : `${record.tmux}:${record.tmuxWindow} (${name})`;
	}

	/**
	 * Whether a session can be restarted. `busy` is a silent skip for the next wave; `fail` is reported,
	 * and the process is left exactly as found.
	 */
	async function restartGate(
		record: SessionRecord,
		id: string,
		pane: string,
		childArgv: Map<number, ChildArgv[]>,
	): Promise<{ kind: "pass" } | { kind: "busy" } | { kind: "fail"; reason: string }> {
		const now = Date.now();
		if (record.state !== "" && record.state !== "idle") return { kind: "busy" };
		if (record.lastInputAt > 0 && now - record.lastInputAt < RESTART_INPUT_MS) return { kind: "busy" };
		if ((childArgv.get(record.pid) ?? []).some((argv) => !isOmpWorker(argv))) return { kind: "busy" };
		// Old code settles an open question on its own shutdown, so a restart would lose the answer.
		if (record.codeStamp === "" && (record.standing !== null || record.closeOffer !== null)) return { kind: "busy" };
		if (pane === "") return { kind: "fail", reason: "no pane for it" };
		const capture = await run("tmux", ["capture-pane", "-p", "-t", pane], 2_000);
		if (capture.stdout.includes("\u23CE select") || capture.stdout.includes("\u238B cancel")) return { kind: "busy" };
		if (record.lastInputAt === 0) {
			// A record no version that wrote `lastInputAt` ever saw; the terminal's own clock says.
			const activity = await run("tmux", ["display-message", "-p", "-t", pane, "#{window_activity}"], 2_000);
			if (activity.ok && /^\d+$/u.test(activity.stdout) && now / 1000 - Number(activity.stdout) < 120) {
				return { kind: "busy" };
			}
		}
		if (!existsSync(record.cwd)) return { kind: "fail", reason: "its folder is gone" };
		if (transcriptPath(id) === "") return { kind: "fail", reason: "no transcript" };
		return { kind: "pass" };
	}

	/** Holds the pane open, kills the old process, and reopens the transcript where the pane will take it. */
	async function performRestart(entry: RestartEntry): Promise<void> {
		const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
		const command = `omp --resume ${quote(entry.transcript)}`;
		// Keys typed before the process is gone would land in its prompt and reach the agent as a message.
		if (!(await waitUntil(() => !processRuns(entry.pid), RESTART_EXIT_WAIT_MS))) {
			entry.outcome = "failed";
			entry.reason = "did not exit after SIGTERM";
			return;
		}
		if (entry.method === "send-keys") {
			// The pane still owns the shell, so the resume runs where the process ran.
			await run("tmux", ["send-keys", "-t", entry.pane, "-l", `cd ${quote(entry.cwd)} && ${command}`], 5_000);
			await run("tmux", ["send-keys", "-t", entry.pane, "Enter"], 5_000);
			return;
		}
		const paneDead = async (): Promise<boolean> =>
			(await run("tmux", ["display-message", "-p", "-t", entry.pane, "#{pane_dead}"], 2_000)).stdout === "1";
		const respawn = async (): Promise<boolean> =>
			(await run("tmux", ["respawn-pane", "-k", "-t", entry.pane, "-c", entry.cwd, command], 10_000)).ok;
		// The hold only bridges the gap between the old process and the resume, so quitting the resume closes the pane.
		const release = async (): Promise<void> => {
			await run("tmux", ["set-option", "-p", "-u", "-t", entry.pane, "remain-on-exit"], 2_000);
		};
		await waitUntil(paneDead, RESTART_PANE_DEAD_WAIT_MS);
		if (await respawn()) return release();
		await waitUntil(paneDead, RESTART_PANE_DEAD_WAIT_MS);
		if (await respawn()) return release();
		await run("tmux", ["set-option", "-p", "-t", entry.pane, "remain-on-exit", "off"], 2_000);
		const target = entry.tmuxSession || "omp";
		const title = `restart ${entry.id.slice(0, 8)}`;
		if ((await run("tmux", ["has-session", "-t", `=${target}`], 2_000)).ok) {
			await run("tmux", ["new-window", "-d", "-t", `=${target}`, "-n", title, "-c", entry.cwd, command], 10_000);
		} else {
			await run("tmux", ["new-session", "-d", "-s", target, "-n", title, "-c", entry.cwd, command], 10_000);
		}
		entry.failNote = "respawn failed, opened a new window";
	}

	/** Marks shutdown for restart, protects its record, holds the pane and sends SIGTERM. */
	async function startRestart(entry: RestartEntry): Promise<void> {
		writePrivateJson(RESTART_MARKER_DIR, `${entry.id}.json`, { at: Date.now(), pid: entry.pid });
		writePrivateJson(RESTART_HOLD_DIR, `${entry.id}.json`, { at: Date.now() });
		if (entry.method === "respawn") {
			// A dead process leaves the pane empty, and tmux closes an empty pane unless it is told to hold it.
			await run("tmux", ["set-option", "-p", "-t", entry.pane, "remain-on-exit", "on"], 2_000);
		}
		try {
			process.kill(entry.pid, "SIGTERM");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") {
				entry.outcome = "failed";
				entry.reason = "the process was already gone";
				return;
			}
			throw error;
		}
		detach(() => performRestart(entry), "restart perform");
	}

	/**
	 * Confirms a restart by the record the resumed process wrote, or reports one the resume never
	 * confirmed. A failure already announced, or a confirmed entry with a fail note, is not repeated.
	 */
	function restartConfirmations(stampNow: string): void {
		const now = Date.now();
		for (const entry of restartEntries.values()) {
			if (entry.outcome === "") {
				const record = readSessionRecord(entry.id);
				const confirmed =
					record !== null &&
					record.pid > 0 &&
					record.pid !== entry.pid &&
					record.codeStamp === stampNow &&
					now - record.heartbeat <= LOCK_STALE_MS;
				if (confirmed) {
					entry.outcome = "confirmed";
					reportedRestartFailures.delete(entry.id);
				} else {
					if (now - entry.restartedAt <= RESTART_CONFIRM_MS) continue;
					entry.outcome = "failed";
					entry.reason = "the resume was not confirmed within 90 s";
				}
			}
			removeStatePath(RESTART_MARKER_DIR, `${entry.id}.json`);
			removeStatePath(RESTART_HOLD_DIR, `${entry.id}.json`);
		}
		const toReport = [...restartEntries.values()].filter((entry) => {
			const note = entry.reason !== "" ? entry.reason : entry.failNote;
			return (
				(entry.outcome === "failed" || entry.failNote !== "") &&
				note !== "" &&
				reportedRestartFailures.get(entry.id) !== note
			);
		});
		if (toReport.length === 0) return;
		pollerNotice(
			`Some tabs could not be restarted\n${toReport
				.map((entry) => `- ${entry.tab} — ${entry.reason !== "" ? entry.reason : entry.failNote}`)
				.join("\n")}`,
		);
		for (const entry of toReport) {
			reportedRestartFailures.set(entry.id, entry.reason !== "" ? entry.reason : entry.failNote);
		}
	}

	/**
	 * The restart wave of the current-code poller: every record that still names other code and a live
	 * process gets its tab reopened on the current code. A poller on older code restarts one session at most,
	 * and only while no session on the disk's code is live, so a current-code poller appears and drives the rest.
	 */
	async function runRestartWave(stampNow: string): Promise<void> {
		try {
			if (activeShutdownPlan() !== null) return;
			for (const [id, entry] of restartEntries) if (entry.outcome !== "") restartEntries.delete(id);
			const older = codeStamp !== stampNow;
			if (older && restartEntries.size > 0) return;
			const candidates: Array<{ id: string; record: SessionRecord }> = [];
			for (const { id, record } of allRecords()) {
				if (id === sessionId || !isStateToken(id)) continue;
				// A record on the current code needs no restart, however tempting its tab looks.
				if (record.codeStamp === stampNow) continue;
				if (restartEntries.has(id)) continue;
				if (Date.now() - record.heartbeat > LOCK_STALE_MS) continue;
				if (record.pid <= 0 || !processRuns(record.pid)) continue;
				candidates.push({ id, record });
			}
			// A failure whose candidate is gone is announced once; a wave that sees it again is new trouble.
			// An id with a restart still in flight keeps its note, whatever the candidate filter says.
			for (const id of [...reportedRestartFailures.keys()]) {
				if (!candidates.some((c) => c.id === id) && !restartEntries.has(id)) reportedRestartFailures.delete(id);
			}
			const failures: Array<{ id: string; tab: string; reason: string }> = [];
			// One /proc scan feeds the child gate of every candidate.
			const childArgv = candidates.length > 0 ? childArgvByParent() : new Map<number, ChildArgv[]>();
			for (const { id, record } of candidates) {
				const pane = await paneOf(record);
				const gate = await restartGate(record, id, pane, childArgv);
				if (gate.kind === "busy") continue;
				if (gate.kind === "fail") {
					failures.push({ id, tab: restartTab(record), reason: gate.reason });
					continue;
				}
				const pidOut = await run("tmux", ["display-message", "-p", "-t", pane, "#{pane_pid}"], 2_000);
				const method: RestartMethod = pidOut.ok && pidOut.stdout === String(record.pid) ? "respawn" : "send-keys";
				const entry: RestartEntry = {
					id,
					pid: record.pid,
					pane,
					method,
					cwd: record.cwd,
					transcript: transcriptPath(id),
					tmuxSession: record.tmux,
					tab: restartTab(record),
					restartedAt: Date.now(),
					outcome: "",
					reason: "",
					failNote: "",
				};
				if (activeShutdownPlan() !== null) break;
				restartEntries.set(id, entry);
				await startRestart(entry);
				if (older) break;
			}
			const freshFailures = failures.filter((f) => reportedRestartFailures.get(f.id) !== f.reason);
			if (freshFailures.length > 0) {
				pollerNotice(
					`Some tabs could not be restarted\n${freshFailures.map((f) => `- ${f.tab} — ${f.reason}`).join("\n")}`,
				);
				for (const f of freshFailures) reportedRestartFailures.set(f.id, f.reason);
			}
		} finally {
			waveInFlight = false;
		}
	}

	/**
	 * Whether a record's session can take a routed update. Sleep stops every process at once, so a heartbeat that
	 * aged while this process slept proves nothing until this process has been awake for as long as a heartbeat may
	 * take, as in `heldElsewhere`. Until then a session whose process still runs counts as live. One that shut down
	 * cleanly, with heartbeat 0, never does.
	 */
	function routable(record: SessionRecord): boolean {
		if (Date.now() - record.heartbeat <= LOCK_STALE_MS) return true;
		return record.heartbeat > 0 && awakeFor() <= LOCK_STALE_MS && processRuns(record.pid);
	}

	/** Replied-to message, then recency. Unresolvable targets are refused, not guessed. */
	function routeMessage(replyTo: number | undefined): string | null {
		const live = allRecords().filter(({ record }) => routable(record));
		if (replyTo !== undefined) {
			return live.find(({ record }) => record.recent?.includes(replyTo) === true)?.id ?? null;
		}
		let best: { id: string; lastNotified: number } | null = null;
		for (const { id, record } of live) {
			if (best === null || record.lastNotified > best.lastNotified) best = { id, lastNotified: record.lastNotified };
		}
		return best === null ? null : best.id;
	}

	function routeByAskId(askId: string): string | null {
		const tag = askId.split("-")[0] ?? "";
		if (tag.length === 0) return null;
		return allRecords().find(({ record }) => record.tag === tag && routable(record))?.id ?? null;
	}

	function deliver(target: string, updateId: number, entry: InboxEntry): void {
		const dir = join(INBOX_DIR, target);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileAtomic(join(dir, `${updateId}.json`), JSON.stringify(entry), 0o600);
	}

	/** Whether an open completion card about the session is this message, whose close buttons act on that session. */
	function completionCardOf(session: string, messageId: number | undefined): boolean {
		return listTasks(TASKS_DIR).some((task) =>
			task.findings.some(
				(finding) =>
					finding.kind === "completed" &&
					(finding.state === "open" || finding.state === "told") &&
					finding.messageId === messageId &&
					finding.sessions.includes(session),
			),
		);
	}

	/**
	 * The toast for a tap on a card its session's record no longer lists as open, or null for an open one. The tap
	 * is delivered either way, because the session alone decides what it does.
	 */
	function closedCardToast(owner: string, data: string, messageId: number): string | null {
		const record = readSessionRecord(owner);
		if (data.startsWith("k:") || data.startsWith("x:"))
			return record?.closeOffer === messageId || completionCardOf(owner, messageId)
				? null
				: "That close offer is no longer current.";
		const open = data.startsWith("c:") ? record?.standing?.id === data.split(":")[1] : record?.question === messageId;
		return open ? null : "That question is closed.";
	}

	/** Keeps the user's half of one uniquely routed exchange so a close-and-clear can clear it too. */
	function trackIncoming(messageId: number, target: string): void {
		if (!isTelegramMessageId(messageId)) return;
		writePrivateJson(INCOMING_DIR, `${messageId}.json`, {
			version: 1,
			id: messageId,
			at: Date.now(),
			session: { id: target },
		});
	}

	/**
	 * Bot API refuses getFile beyond 20 MB, and larger uploads get a notice instead of silence. A throttle, a server
	 * error, an expired link or a broken connection says nothing about the file, whose id Telegram keeps for good,
	 * so those come back as `retry`. Every outcome that loses the file says why in `dropped`. Each path logs its own
	 * reason, so a lost or deferred file always leaves something to diagnose.
	 */
	async function downloadMedia(
		cfg: Config,
		media: IncomingFile,
		updateId: number,
		owner: string,
	): Promise<{ path: string; bytes: Uint8Array } | { retry: true } | { dropped: string }> {
		const log = (reason: string, meta: Record<string, unknown> = {}): void => {
			pi.logger.warn(`notify-telegram: media ${reason}`, { fileId: media.fileId, updateId, ...meta });
		};
		const oversized = { dropped: "That file could not be fetched (20 MB is the ceiling), so it was dropped." };
		if (media.size !== undefined && media.size > MEDIA_MAX_BYTES) {
			log("oversized before download", { size: media.size, ceiling: MEDIA_MAX_BYTES });
			return oversized;
		}
		// A thrown fetch here must not escape, because the message would be dropped with no notice to the user.
		const refused: { failure: TelegramFailure | null } = { failure: null };
		let file: { file_path?: string } | null = null;
		try {
			file = await callTelegramRaw<{ file_path?: string }>(
				cfg,
				"getFile",
				{ file_id: media.fileId },
				30_000,
				(failure) => {
					refused.failure = failure;
					log("getFile refused", { ...failure });
				},
			);
		} catch (error) {
			log("getFile failed", { error: error instanceof Error ? error.message : String(error) });
			return { retry: true };
		}
		const failure = refused.failure;
		if (file === null && failure !== null) {
			if (failure.status === 429 || failure.status >= 500) return { retry: true };
			if (/file is too big/i.test(failure.description)) return oversized;
			return {
				dropped: `That file could not be fetched, because Telegram refused it (${clip(failure.description, 120)}), so it was dropped.`,
			};
		}
		const remote = file?.file_path;
		if (typeof remote !== "string" || remote.length === 0) {
			log("no file path from getFile");
			return { dropped: "That file could not be fetched, because Telegram gave no path for it, so it was dropped." };
		}
		let bytes: Uint8Array;
		try {
			const response = await fetch(`https://api.telegram.org/file/bot${cfg.token}/${remote}`, {
				signal: AbortSignal.timeout(60_000),
			});
			if (!response.ok) {
				log("download rejected", { status: response.status });
				// The link lasts at least an hour, and the next attempt's getFile issues a fresh one.
				if (response.status === 404 || response.status === 429 || response.status >= 500) return { retry: true };
				return {
					dropped: `That file could not be fetched, because its download was refused with status ${response.status}, so it was dropped.`,
				};
			}
			bytes = new Uint8Array(await response.arrayBuffer());
		} catch (error) {
			log("download failed", { error: error instanceof Error ? error.message : String(error) });
			return { retry: true };
		}
		if (bytes.byteLength > MEDIA_MAX_BYTES) {
			log("oversized after download", { bytes: bytes.byteLength, ceiling: MEDIA_MAX_BYTES });
			return oversized;
		}
		const original = (media.name ?? remote).split("/").at(-1) ?? "file";
		mkdirSync(MEDIA_DIR, { recursive: true, mode: 0o700 });
		const path = resolve(MEDIA_DIR, standardFileName({ at: Date.now(), kind: media.kind, owner, updateId, original }));
		if (!path.startsWith(`${resolve(STATE_DIR)}${sep}`)) {
			return { dropped: "That file could not be saved inside the state directory, so it was dropped." };
		}
		writeFileSync(path, bytes, { mode: 0o600 });
		return { path, bytes };
	}

	/** What a voice note says according to the transcription server, empty when it heard nothing, or why it failed. */
	async function transcribe(
		cfg: Config,
		stt: { url: string; model: string },
		audio: { path: string; bytes: Uint8Array },
	): Promise<{ text: string } | { error: string }> {
		const timeout = AbortSignal.timeout(TRANSCRIBE_REQUEST_MS);
		try {
			const form = new FormData();
			form.append("file", new Blob([audio.bytes], { type: "audio/ogg" }), basename(audio.path));
			form.append("model", stt.model);
			const response = await fetch(`${stt.url}/audio/transcriptions`, {
				method: "POST",
				body: form,
				signal: cfg.lifetime === undefined ? timeout : AbortSignal.any([cfg.lifetime, timeout]),
			});
			if (!response.ok) {
				const detail = clip((await response.text()).trim(), 300);
				return {
					error: `the transcription server at ${stt.url} answered HTTP ${response.status}${detail.length > 0 ? `: ${detail}` : ""}`,
				};
			}
			const parsed: unknown = await response.json();
			if (typeof parsed !== "object" || parsed === null || !("text" in parsed) || typeof parsed.text !== "string") {
				return { error: `the transcription server at ${stt.url} answered without a transcript` };
			}
			return { text: parsed.text.trim() };
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return { error: `the transcription server at ${stt.url} could not be reached (${reason})` };
		}
	}

	/** Hands a fetched file to the session it was routed to, exactly as on arrival. */
	function deliverMedia(job: MediaRetry, path: string): void {
		deliver(job.target, job.updateId, {
			kind: "file",
			value: path,
			mime: job.media.mime,
			caption: job.caption,
			messageId: job.messageId,
			replyTo: job.replyTo,
			quote: job.quote,
			replyText: job.replyText,
		});
		trackIncoming(job.messageId, job.target);
	}

	/** Saves a download for the poller to try again, 15 seconds after the first failure and doubling up to 10 minutes. */
	function deferMedia(job: MediaRetry): void {
		const delay = Math.min(15_000 * 2 ** (job.attempts - 1), 600_000);
		writePrivateJson(MEDIA_RETRY_DIR, `${job.updateId}.json`, { ...job, nextAt: Date.now() + delay });
	}

	/** This process wrote the job, so only what reaches a file name, an inbox path or Telegram is checked. */
	function readMediaRetry(raw: unknown): MediaRetry | null {
		const job = raw as Partial<MediaRetry> | null;
		if (job === null || typeof job !== "object" || !Number.isSafeInteger(job.updateId) || !isStateToken(job.target)) {
			return null;
		}
		const media = job.media;
		if (typeof job.owner !== "string" || typeof media?.fileId !== "string" || typeof media.mime !== "string")
			return null;
		if (!["photo", "voice", "audio", "document"].includes(media.kind)) return null;
		return { attempts: 1, nextAt: 0, ...job } as MediaRetry;
	}

	let mediaRetryInFlight = false;

	/** The poller's pass over deferred downloads, each tried once its wait is over. */
	async function retryMedia(): Promise<void> {
		if (config === null || mediaRetryInFlight) return;
		const cfg = config;
		mediaRetryInFlight = true;
		try {
			for (const entry of listJson(MEDIA_RETRY_DIR)) {
				const job = readMediaRetry(readJsonFile(join(MEDIA_RETRY_DIR, entry)));
				if (job === null) {
					removeStatePath(MEDIA_RETRY_DIR, entry);
					continue;
				}
				if (job.nextAt > Date.now()) continue;
				const fetched = await downloadMedia(cfg, job.media, job.updateId, job.owner);
				if ("retry" in fetched) {
					deferMedia({ ...job, attempts: job.attempts + 1 });
					continue;
				}
				removeStatePath(MEDIA_RETRY_DIR, entry);
				if ("path" in fetched) deliverMedia(job, fetched.path);
				else await serviceNotice(fetched.dropped, false);
			}
		} finally {
			mediaRetryInFlight = false;
		}
	}

	/**
	 * Live sessions whose last notification is within a minute of the most recent one. Two turns
	 * finishing together is the only case where a plain message genuinely could belong to either.
	 */
	function ambiguousTargets(): Array<{ id: string; record: SessionRecord }> {
		const live = allRecords().filter(({ record }) => routable(record) && record.lastNotified > 0);
		let newest = 0;
		for (const { record } of live) newest = Math.max(newest, record.lastNotified);
		return live.filter(({ record }) => newest - record.lastNotified <= AMBIGUOUS_WINDOW_MS);
	}

	function heldMessagePath(updateId: string): string {
		return join(PENDING_MESSAGES_DIR, `${updateId}.json`);
	}

	/** The held entry is the exact inbox entry the tap delivers, so a command survives the hold unchanged. */
	function readHeldMessage(updateId: string): InboxEntry | null {
		if (!/^\d+$/u.test(updateId) || !existsSync(heldMessagePath(updateId))) return null;
		try {
			const parsed: unknown = JSON.parse(readFileSync(heldMessagePath(updateId), "utf8"));
			if (parsed === null || typeof parsed !== "object") return null;
			const held = parsed as Partial<InboxEntry>;
			if (held.kind !== "text" && held.kind !== "command") return null;
			if (typeof held.value !== "string" || held.value.length === 0) return null;
			return {
				kind: held.kind,
				value: held.value,
				...(typeof held.messageId === "number" ? { messageId: held.messageId } : {}),
				...(held.voice === true ? { voice: true } : {}),
			};
		} catch {
			return null;
		}
	}

	/** A picker nobody ever tapped leaves the message on disk; it is stale long before this. */
	function reapHeldMessages(): void {
		if (!existsSync(PENDING_MESSAGES_DIR)) return;
		for (const entry of readdirSync(PENDING_MESSAGES_DIR)) {
			try {
				const path = join(PENDING_MESSAGES_DIR, entry);
				if (Date.now() - statSync(path).mtimeMs > HELD_MESSAGE_TTL_MS) unlinkSync(path);
			} catch {}
		}
	}

	/** Holds the entry and asks, rather than guessing and landing it in the wrong session. */
	async function askWhichSession(
		cfg: Config,
		update: TelegramUpdate,
		entry: InboxEntry,
		header: string,
		rivals: Array<{ id: string; record: SessionRecord }>,
	): Promise<void> {
		mkdirSync(PENDING_MESSAGES_DIR, { recursive: true, mode: 0o700 });
		writeFileAtomic(heldMessagePath(String(update.update_id)), JSON.stringify(entry), 0o600);
		// One block per rival and a whole fleet can be rivals, so the list can outgrow one message.
		// It is cut by whole entries and the keyboard is built from the same ones: a shortened list
		// beside a full keyboard would offer a choice the reader cannot see.
		const note = (count: number): string => `\n\n(${count} not listed. Reply to a message from the session you mean.)`;
		const whole = [header, ...rivals.map(({ record }) => statusLine(record))].join("\n\n");
		let listed = rivals;
		let body = whole;
		// Room for the note is reserved only once something must actually be omitted. Reserving it
		// unconditionally costs the last session its place, and its button, to a note nobody needs.
		if (whole.length > TELEGRAM_TEXT_MAX) {
			const worst = note(rivals.length);
			listed = [];
			body = header;
			for (const rival of rivals) {
				const grown = `${body}\n\n${statusLine(rival.record)}`;
				if ((grown + worst).length > TELEGRAM_TEXT_MAX) break;
				body = grown;
				listed.push(rival);
			}
			// A picker with no options is no use, so one entry survives even if it has to be truncated.
			const first = rivals[0];
			if (listed.length === 0 && first !== undefined) {
				listed = [first];
				body = `${header}\n\n${statusLine(first.record)}`;
			}
		}
		const omitted = rivals.length - listed.length;
		// The picker is the held message's only way to the user, so it is sent until Telegram takes it.
		const heldId = String(update.update_id);
		await deliverUntilTaken(
			(onRefused) =>
				callTelegramRaw<TelegramMessage>(
					cfg,
					"sendMessage",
					{
						chat_id: cfg.chatId,
						text: toTelegramHtml(fitToTelegram(omitted > 0 ? body + note(omitted) : body, "")),
						parse_mode: "HTML",
						link_preview_options: { is_disabled: true },
						reply_markup: {
							inline_keyboard: packRows(
								listed.map(({ record }) => ({
									text: buttonText(badgeOf(record)),
									callback_data: `m:${update.update_id}:${record.tag}`,
								})),
							),
						},
					},
					15_000,
					onRefused,
				),
			() => readHeldMessage(heldId) !== null,
		);
	}

	/** A press on the picker delivers the held entry to the chosen session. */
	async function deliverHeldMessage(cfg: Config, callback: TelegramCallbackQuery): Promise<void> {
		const [, rawUpdate = "", tag = ""] = (callback.data ?? "").split(":");
		const held = readHeldMessage(rawUpdate);
		const owner = allRecords().find(({ record }) => record.tag === tag && routable(record));
		const gone = held === null || owner === undefined;
		const stopping = held?.kind === "command";
		const closing = gone
			? "\u{1F535} That message is no longer waiting."
			: `\u{1F535} ${stopping ? "Stopping" : "Sent to"} ${badgeOf(owner.record)}.`;
		if (!gone) {
			deliver(owner.id, Number.parseInt(rawUpdate, 10), held);
			// The tap attributes the held message to one session, so it is uniquely routed now.
			if (typeof held.messageId === "number") trackIncoming(held.messageId, owner.id);
			try {
				unlinkSync(heldMessagePath(rawUpdate));
			} catch {}
		}
		acknowledge(
			cfg,
			callback.id,
			gone ? "That message is no longer waiting." : stopping ? "Stopping it." : "Sending it there.",
		);
		if (typeof callback.message?.message_id !== "number") return;
		const sentSession = gone
			? readSentRecord(callback.message.message_id)?.session
			: {
					id: owner.id,
					tag: owner.record.tag,
					emoji: owner.record.emoji,
					name: owner.record.label || owner.record.name,
					cwd: owner.record.cwd,
				};
		const picker = callback.message.message_id;
		const inline_keyboard = gone ? closedKeyboard("No longer waiting") : chosenKeyboard([badgeOf(owner.record)]);
		// Toasted and delivered already, so the presses queued behind this one need not wait for the edit.
		detach(
			() =>
				settleMessage(picker, (onRefused) =>
					sendOrEdit(
						cfg,
						"editMessageText",
						{ chat_id: cfg.chatId, message_id: picker, reply_markup: { inline_keyboard } },
						closing,
						"",
						sentSession === undefined ? null : "notice",
						undefined,
						undefined,
						sentSession,
						onRefused,
					),
				),
			"session picker close",
		);
	}

	/**
	 * A question asked by something that is not an omp session, its buttons carrying `e:<key>:<choice>`.
	 * The poller holds the only getUpdates consumer, so it is the only thing that can observe the press;
	 * it records the choice to a file the asker polls, then greys the buttons. Sending such a question
	 * is not a scarce operation and stays with the asker, which is why this channel has no send half.
	 */
	async function answerExternalQuestion(cfg: Config, callback: TelegramCallbackQuery): Promise<void> {
		const data = callback.data ?? "";
		// The key holds no colon, so the choice keeps everything after the second one intact.
		const keyEnd = data.indexOf(":", 2);
		const key = keyEnd === -1 ? "" : data.slice(2, keyEnd);
		const choice = keyEnd === -1 ? "" : data.slice(keyEnd + 1);
		const valid = EXTERNAL_KEY.test(key) && choice.length > 0;
		// A destructive asker must act on a single answer, so the first valid press for a key wins:
		// later presses in the same batch only re-acknowledge, never overwrite or re-settle.
		const fresh = valid && !externalAnswered.has(key);
		if (fresh) {
			externalAnswered.add(key);
			// Recorded before the toast, which then reports a delivery this write has already made.
			mkdirSync(EXTERNAL_ANSWERS_DIR, { recursive: true, mode: 0o700 });
			writeFileAtomic(join(EXTERNAL_ANSWERS_DIR, `${key}.json`), JSON.stringify({ choice, at: Date.now() }), 0o600);
		} else if (!valid) {
			pi.logger.warn("telegram: rejected an external answer with a malformed key or choice", {
				data: clip(data, 80),
			});
		}
		await callTelegram(
			cfg,
			"answerCallbackQuery",
			{
				callback_query_id: callback.id,
				text: valid ? (fresh ? "Recorded." : "Already recorded.") : "That button is malformed.",
			},
			10_000,
		);
		const message = callback.message;
		if (!fresh || message === undefined) return;
		// Only the keyboard is edited, so the question's own text and formatting survive untouched.
		const tapped = message.reply_markup?.inline_keyboard.flat().find((button) => button.callback_data === data);
		if (tapped === undefined) return;
		detach(() => settleKeyboard(message.message_id, chosenKeyboard([tapped.text])), "external question close");
	}

	function isStatusQuestion(record: SentRecord): boolean {
		return (
			record.kind === "status" &&
			record.payload !== null &&
			typeof record.payload === "object" &&
			typeof (record.payload as Partial<TurnStatus>).question === "string"
		);
	}

	/** Builds the correction prompt used as either an ask answer or a steer. */
	function redoNote(record: SentRecord, emoji: string[]): string {
		const opening = `The user reacted ${emoji.join(" ")} on Telegram to`;
		const body = record.text.split("\n\n").slice(1).join("\n\n") || record.text;
		const quoted = `\n\n> ${clip(body, PREVIEW_MAX).replaceAll("\n", "\n> ")}`;
		const statusQuestion = isStatusQuestion(record);
		if (record.kind === "question" || record.kind === "standing" || statusQuestion) {
			const viaStatus = record.kind === "question" ? "" : " through notify_status";
			return `${opening} your question, which did not make sense on the phone: restate it with the context and definitions a reader who cannot see the terminal needs, spelling out every term this session introduced, then ask again${viaStatus}.${quoted}`;
		}
		switch (record.kind) {
			case "snippet":
				return `${opening} the snippet you sent, which did not make sense on the phone: send it again with notify_snippet, with a purpose line that says what the text is for and where it goes.${quoted}`;
			case "file":
				return `${opening} the file you sent, which did not make sense on the phone: send it again with notify_file, with a caption that says what it shows and why it matters.${quoted}`;
			case "voice":
				return `${opening} the voice note you sent, which did not make sense when heard: send it again with notify_voice, written to be listened to.${quoted}`;
			default:
				return `${opening} your turn-end status, which did not stand on its own: write it again with notify_status, stating what changed, what is open, and what you need while assuming this message is all the reader sees.${quoted}`;
		}
	}

	function feedbackHasUpdate(updateId: number): boolean {
		let raw = "";
		try {
			raw = readFileSync(FEEDBACK_FILE, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
			throw error;
		}
		for (const row of raw.split("\n")) {
			if (row.length === 0) continue;
			try {
				const candidate = JSON.parse(row) as { updateId?: unknown };
				if (candidate.updateId === updateId) return true;
			} catch {}
		}
		return false;
	}

	function reactionTransactionFile(updateId: number): string {
		return join(REACTION_PENDING_DIR, `${updateId}.json`);
	}

	function readReactionTransaction(updateId: number): ReactionTransaction | null {
		try {
			const parsed = JSON.parse(
				readFileSync(reactionTransactionFile(updateId), "utf8"),
			) as Partial<ReactionTransaction>;
			if (
				parsed.transaction !== 1 ||
				parsed.updateId !== updateId ||
				parsed.feedback === null ||
				typeof parsed.feedback !== "object" ||
				!("updateId" in parsed.feedback) ||
				parsed.feedback.updateId !== updateId ||
				(parsed.kind !== undefined && parsed.kind !== "redo")
			) {
				return null;
			}
			if (parsed.kind === "redo") {
				if (
					typeof parsed.value !== "string" ||
					parsed.value.length === 0 ||
					!isTelegramMessageId(parsed.messageId) ||
					!isRedoTargetKind(parsed.targetKind) ||
					(parsed.targetQuestion !== undefined && typeof parsed.targetQuestion !== "boolean") ||
					(parsed.targetPreEdit !== undefined && typeof parsed.targetPreEdit !== "boolean") ||
					!("redo" in parsed.feedback) ||
					parsed.feedback.redo !== true ||
					!("message" in parsed.feedback)
				) {
					return null;
				}
				const message = parseSentRecord(parsed.feedback.message, parsed.messageId);
				if (
					message === null ||
					message.kind !== parsed.targetKind ||
					parsed.targetQuestion !== isStatusQuestion(message)
				) {
					return null;
				}
			}
			return parsed as ReactionTransaction;
		} catch {
			return null;
		}
	}

	function reactionTransactionTarget(transaction: ReactionTransaction): string | null {
		if (!("message" in transaction.feedback)) return null;
		const message = transaction.feedback.message;
		if (message === null || typeof message !== "object" || !("session" in message)) return null;
		const session = message.session;
		if (session === null || typeof session !== "object" || !("id" in session)) return null;
		return isStateToken(session.id) ? session.id : null;
	}

	function reactionRouteLockFile(target: string): string {
		return join(REACTION_ROUTE_LOCK_DIR, `${target}.lock`);
	}

	function reactionRouteClosingFile(target: string): string {
		return join(REACTION_ROUTE_LOCK_DIR, `${target}.closing`);
	}

	function releaseReactionRouteLock(target: string, token: string): void {
		const path = reactionRouteLockFile(target);
		try {
			if (readFileSync(path, "utf8") === token) unlinkSync(path);
		} catch {}
	}

	/** Removes a fence older than a live one can be, which a dead process left behind. */
	function dropStaleFence(path: string): void {
		const born = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
		if (born !== undefined && Date.now() - born > REACTION_ROUTE_LOCK_STALE_MS) rmSync(path, { force: true });
	}

	function takeReactionRouteLock(target: string, duringShutdown = false): string | null {
		mkdirSync(REACTION_ROUTE_LOCK_DIR, { recursive: true, mode: 0o700 });
		const closing = reactionRouteClosingFile(target);
		if (!duringShutdown) dropStaleFence(closing);
		if (!duringShutdown && existsSync(closing)) return null;
		const path = reactionRouteLockFile(target);
		dropStaleFence(path);
		const token = randomUUID();
		try {
			writeFileSync(path, token, { flag: "wx", mode: 0o600 });
		} catch {
			return null;
		}
		if (!duringShutdown && existsSync(closing)) {
			releaseReactionRouteLock(target, token);
			return null;
		}
		return token;
	}

	function resetReactionRouteForStartup(target: string): void {
		mkdirSync(REACTION_ROUTE_LOCK_DIR, { recursive: true, mode: 0o700 });
		const closing = reactionRouteClosingFile(target);
		rmSync(closing, { force: true });
		writeFileSync(closing, randomUUID(), { flag: "wx", mode: 0o600 });
		try {
			rmSync(reactionRouteLockFile(target), { force: true });
		} finally {
			rmSync(closing, { force: true });
		}
	}

	function ownsOpenReactionRoute(target: string, token: string): boolean {
		if (existsSync(reactionRouteClosingFile(target))) return false;
		try {
			return readFileSync(reactionRouteLockFile(target), "utf8") === token;
		} catch {
			return false;
		}
	}

	function commitReactionTransaction(transaction: ReactionTransaction): boolean {
		if (transaction.kind === "redo") {
			const target = reactionTransactionTarget(transaction);
			if (target === null) throw new Error("Unsafe reaction inbox target");
			const token = takeReactionRouteLock(target);
			if (token === null) throw new Error("Reaction inbox route is busy");
			try {
				const owner = readSessionRecord(target);
				const liveOwner = owner !== null && routable(owner);
				if (!ownsOpenReactionRoute(target, token)) throw new Error("Reaction inbox route is closing");
				const alreadyRecorded = feedbackHasUpdate(transaction.updateId);
				if (!liveOwner) {
					if (!alreadyRecorded) {
						transaction.feedback.redo = false;
						appendFileSync(FEEDBACK_FILE, `${JSON.stringify(transaction.feedback)}\n`, { mode: 0o600 });
					}
					rmSync(reactionTransactionFile(transaction.updateId), { force: true });
					return false;
				}
				if (!alreadyRecorded) {
					if (!ownsOpenReactionRoute(target, token)) throw new Error("Reaction inbox route is closing");
					appendFileSync(FEEDBACK_FILE, `${JSON.stringify(transaction.feedback)}\n`, { mode: 0o600 });
					if (!ownsOpenReactionRoute(target, token)) throw new Error("Reaction inbox route closed during commit");
				}
				const pending = reactionTransactionFile(transaction.updateId);
				const dir = join(INBOX_DIR, target);
				const inbox = join(dir, `${transaction.updateId}.json`);
				mkdirSync(dir, { recursive: true, mode: 0o700 });
				if (!ownsOpenReactionRoute(target, token)) throw new Error("Reaction inbox route is closing");
				renameSync(pending, inbox);
				if (!ownsOpenReactionRoute(target, token)) {
					try {
						renameSync(inbox, pending);
					} catch {}
					throw new Error("Reaction inbox route closed during publication");
				}
				return true;
			} finally {
				releaseReactionRouteLock(target, token);
			}
		}
		if (!feedbackHasUpdate(transaction.updateId)) {
			appendFileSync(FEEDBACK_FILE, `${JSON.stringify(transaction.feedback)}\n`, { mode: 0o600 });
		}
		rmSync(reactionTransactionFile(transaction.updateId), { force: true });
		return true;
	}

	/** Records each reaction change and requests a rewrite for strongly negative grades on agent messages. */
	async function handleReaction(cfg: Config, updateId: number, reaction: TelegramReaction): Promise<false | undefined> {
		if (reaction.chat.id !== cfg.chatId || reaction.user?.id !== cfg.chatId) {
			pi.logger.warn("telegram: rejected a reaction from an unexpected origin", {
				chat: reaction.chat.id,
				from: reaction.user?.id,
			});
			return;
		}
		if (!isTelegramMessageId(updateId)) {
			pi.logger.warn("telegram: rejected a reaction with an invalid update id", { id: updateId });
			return;
		}
		if (!isTelegramMessageId(reaction.message_id)) {
			pi.logger.warn("telegram: rejected a reaction with an invalid message id", { id: reaction.message_id });
			return;
		}
		const pendingExists = existsSync(reactionTransactionFile(updateId));
		const pending = readReactionTransaction(updateId);
		if (pending !== null) {
			try {
				if (!commitReactionTransaction(pending)) {
					pollerNotice("Grade kept, but that session ended before its queued redo could reach the agent.");
				}
			} catch (error) {
				pi.logger.warn("telegram: could not finish a reaction transaction", {
					update: updateId,
					error: error instanceof Error ? error.message : String(error),
				});
				return false;
			}
			return;
		}
		if (pendingExists) {
			// It never validates, so keeping it would hold up every later message forever.
			removeStatePath(REACTION_PENDING_DIR, `${updateId}.json`);
			pi.logger.warn("telegram: rejected a malformed reaction transaction", { update: updateId });
			return;
		}
		const beforeEdit = recordBeforePendingEdit(reaction.message_id);
		if (beforeEdit === null) return false;
		let record = beforeEdit === undefined ? readSentRecord(reaction.message_id) : beforeEdit;
		if (beforeEdit === undefined && sentRecordInFlight(reaction.message_id, record === null)) return false;
		if (beforeEdit === undefined) record = readSentRecord(reaction.message_id) ?? record;
		if (record === null) {
			pollerNotice(
				`Reaction error: that message is not on record, so the reaction was not kept; session messages stay gradable for ${SENT_KEEP_MS / 86_400_000} days.`,
			);
			return;
		}
		try {
			if (feedbackHasUpdate(updateId)) return;
		} catch (error) {
			pi.logger.warn("telegram: could not read reaction history", {
				update: updateId,
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
		const current = gradeReaction(reaction.new_reaction);
		const previous = gradeReaction(reaction.old_reaction);
		const { emoji, grade, ungraded } = current;
		// A voice note reading an earlier message aloud says nothing the agent wrote for it.
		const reading =
			record.kind === "voice" &&
			typeof record.payload === "object" &&
			record.payload !== null &&
			"source" in record.payload;
		const agentWrote = record.kind !== "notice" && record.kind !== "approval" && !reading;
		const wantsRedo = grade !== null && grade <= REDO_GRADE && (previous.grade === null || grade < previous.grade);
		const owner = wantsRedo && agentWrote ? readSessionRecord(record.session.id) : null;
		const liveOwner = owner !== null && routable(owner);
		const statusQuestion = isStatusQuestion(record);
		// A question whose settlement edit is still in flight was answered already, but the user reacted to it as shown,
		// still open, so the grade reaches the agent as a redo all the same.
		const targetOpen =
			record.kind === "question"
				? beforeEdit !== undefined || owner?.question === record.id
				: record.kind === "standing"
					? owner?.standing?.messageId === record.id
					: statusQuestion
						? owner?.replyQuestion === record.id
						: true;
		const redo = liveOwner && targetOpen;
		const line = {
			version: 1,
			updateId,
			at: reaction.date * 1000,
			messageId: reaction.message_id,
			emoji,
			previous: previous.emoji,
			grade,
			redo,
			message: record,
		};
		const redoEntry: InboxEntry | undefined = redo
			? {
					kind: "redo",
					value: redoNote(record, emoji),
					messageId: record.id,
					targetKind: record.kind,
					targetQuestion: statusQuestion,
					targetPreEdit: beforeEdit !== undefined,
				}
			: undefined;
		const transaction: ReactionTransaction = {
			transaction: 1,
			updateId,
			feedback: line,
			...redoEntry,
		};
		let redoRouted = true;
		try {
			mkdirSync(REACTION_PENDING_DIR, { recursive: true, mode: 0o700 });
			writeFileAtomic(reactionTransactionFile(updateId), JSON.stringify(transaction), 0o600);
			redoRouted = commitReactionTransaction(transaction);
		} catch (error) {
			pi.logger.warn("telegram: could not commit a reaction transaction", {
				update: updateId,
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
		if (ungraded.length > 0) {
			const scale = REACTION_SCALE.map(([g, set]) => `${g > 0 ? "+" : ""}${g} ${set.join("")}`).join(" \u00B7 ");
			pollerNotice(
				`Reaction error: ${ungraded.join(" ")} is outside the grading scale, so it was kept without a grade; graded reactions: ${scale}.`,
			);
		}
		if (redo && !redoRouted) {
			pollerNotice("Grade kept, but that session ended before its queued redo could reach the agent.");
		}
		if (wantsRedo && !redo) {
			const reason =
				agentWrote && liveOwner && !targetOpen
					? "Grade kept, but that question is already closed, so it was not reopened."
					: agentWrote
						? "Grade kept, but that session is gone, so nothing was redone."
						: "Grade kept, but those were this bot's own words, so there is nothing to redo.";
			pollerNotice(reason);
		}
	}

	function learnUserName(cfg: Config, name: string | undefined): void {
		const trimmed = name?.trim() ?? "";
		if (cfg.userName !== null || trimmed.length === 0) return;
		// A name already in the file wins, whether learned earlier or written by the user.
		const record = patchConfig((current) =>
			typeof current.userName === "string" && current.userName.trim().length > 0
				? null
				: { ...current, userName: trimmed },
		);
		cfg.userName = typeof record?.userName === "string" ? record.userName.trim() : null;
	}

	let pageEdits: Promise<void> = Promise.resolve();
	/** The task, card or request of each tap whose state change is still waiting for a lock or a check. */
	const tapsInWork = new Set<string>();

	/** A tap that changes a task, a conductor card or a request, one at a time for each of them. */
	async function answerStateTap(
		cfg: Config,
		callback: TelegramCallbackQuery,
		data: string,
		messageId: number,
	): Promise<void> {
		const subject = data.split(":").slice(0, 2).join(":");
		if (tapsInWork.has(subject)) {
			acknowledge(cfg, callback.id, "Your first tap is still being handled.");
			return;
		}
		tapsInWork.add(subject);
		try {
			if (data.startsWith("t:")) await answerTaskCallback(cfg, callback.id, data.slice(2));
			else if (data.startsWith("j:")) await answerJoinCallback(cfg, callback.id, data, messageId);
			else if (data.startsWith("f:")) await answerFindingCallback(cfg, callback.id, data, messageId);
			else if (data.startsWith("v:")) await answerObjectionCallback(cfg, callback.id, data, messageId);
			else await answerRequestCallback(cfg, callback, data);
		} finally {
			tapsInWork.delete(subject);
		}
	}

	async function handleUpdate(cfg: Config, update: TelegramUpdate): Promise<false | undefined> {
		const callback = update.callback_query;
		if (update.message_reaction !== undefined) {
			return await handleReaction(cfg, update.update_id, update.message_reaction);
		}
		if (callback !== undefined && callback.data !== undefined) {
			if (callback.message?.chat.id !== cfg.chatId || callback.from?.id !== cfg.chatId) {
				pi.logger.warn("telegram: rejected a button press from an unexpected origin", {
					chat: callback.message?.chat.id,
					from: callback.from?.id,
				});
				return;
			}
			learnUserName(cfg, callback.from?.first_name);
			const taps = readJsonFile(join(STATE_DIR, "user-taps.json"));
			writePrivateJson(STATE_DIR, "user-taps.json", [
				...(Array.isArray(taps)
					? taps.filter((tap) => typeof tap === "number" && Date.now() - tap < 7 * 86400000)
					: []),
				Date.now(),
			]);
			if (callback.data === "night") {
				acknowledge(cfg, callback.id, "Sending the overnight requests.");
				await nightBatch(cfg);
				return;
			}
			if (/^ib:\d+$/u.test(callback.data)) {
				const shown = readDashboard();
				const inbox = approvalInbox(Number(callback.data.slice(3)));
				const messageId = callback.message.message_id;
				acknowledge(cfg, callback.id, `Page ${inbox.page + 1} of ${inbox.pages}.`);
				if (shown !== null) writeFileAtomic(DASHBOARD_FILE, JSON.stringify({ ...shown, page: inbox.page }), 0o600);
				// Page edits go out in the order of their taps, so the last page tapped is the one left showing.
				pageEdits = pageEdits
					.catch(() => {})
					.then(async () => {
						if (shown !== null) await publishDashboard(cfg, dashboardReport(), readDashboard());
						if (messageId !== shown?.messageId)
							await callTelegram(
								cfg,
								"editMessageText",
								{
									chat_id: cfg.chatId,
									message_id: messageId,
									text: toTelegramHtml(inbox.text),
									parse_mode: "HTML",
									reply_markup: { inline_keyboard: inbox.buttons },
								},
								15_000,
							);
					});
				await pageEdits;
				return;
			}
			if (callback.data.startsWith("m:")) {
				await deliverHeldMessage(cfg, callback);
				return;
			}
			if (callback.data.startsWith("e:")) {
				await answerExternalQuestion(cfg, callback);
				return;
			}
			if (/^s[nc]:/u.test(callback.data)) {
				await answerShutdownCallback(cfg, callback, callback.data);
				return;
			}
			if (/^k[rad]:/u.test(callback.data)) {
				await answerCrashCallback(cfg, callback);
				return;
			}
			if (/^z[rd]:/u.test(callback.data)) {
				await answerFrozenCallback(cfg, callback);
				return;
			}
			if (/^[tjfvu]:/u.test(callback.data)) {
				await answerStateTap(cfg, callback, callback.data, callback.message.message_id);
				return;
			}
			if (/^[rln]:/u.test(callback.data)) {
				await answerResumeCallback(cfg, callback);
				return;
			}
			if (callback.data.startsWith("up:")) {
				await answerUpdateCallback(cfg, callback.id, callback.data, callback.message.message_id);
				return;
			}
			if (callback.data === LISTEN_CALLBACK) {
				const message = callback.message;
				listen(cfg, update.update_id, message.message_id, message.text ?? message.caption);
				await callTelegram(
					cfg,
					"answerCallbackQuery",
					{ callback_query_id: callback.id, text: cfg.tts === null ? "Voice notes are off." : "Reading it aloud." },
					10_000,
				);
				return;
			}
			// A press on a settled card's dead buttons is not a routing failure, and saying the
			// session is gone claims something alarming and untrue.
			if (callback.data === SETTLED_CALLBACK) {
				await callTelegram(
					cfg,
					"answerCallbackQuery",
					{ callback_query_id: callback.id, text: "That card is closed." },
					10_000,
				);
				return;
			}
			const owner = routeByAskId(callback.data.split(":")[1] ?? "");
			const closed = owner === null ? null : closedCardToast(owner, callback.data, callback.message.message_id);
			// Delivered first: every wording below describes work already done, and a toast must not
			// promise a delivery the write that follows it could still fail to make.
			if (owner !== null) {
				deliver(owner, update.update_id, {
					kind: "callback",
					value: callback.data,
					messageId: callback.message?.message_id,
				});
			}
			// The reaper closes only the cards its record names, so a tap on the owner-less card is the
			// first thing that can retire it.
			if (owner === null) {
				const messageId = callback.message.message_id;
				detach(() => settleKeyboard(messageId, closedKeyboard("Session gone")), "orphan ask retire");
			}
			await callTelegram(
				cfg,
				"answerCallbackQuery",
				{
					callback_query_id: callback.id,
					text:
						owner === null
							? "That question's session is gone."
							: closed !== null
								? closed
								: callback.data.startsWith("k:")
									? "Closing the session."
									: callback.data.startsWith("x:")
										? "Closing the session and clearing its messages."
										: callback.data.startsWith("c:")
											? "Starting the next turn."
											: "Sent to that session.",
				},
				10_000,
			);
			return;
		}

		const message = update.message;
		if (message === undefined) return;
		if (message.chat.id !== cfg.chatId) {
			pi.logger.warn("telegram: rejected a message from an unexpected chat", { chat: message.chat.id });
			return;
		}
		learnUserName(cfg, message.chat.first_name);
		if (isChatEvent(message)) return;
		const replyTo = message.reply_to_message?.message_id;
		const text = message.text ?? message.caption;
		// What the reply refers to travels with it, because the session's agent sees only what the entry holds.
		const reference = {
			quote: message.quote?.text,
			replyText: message.reply_to_message?.text ?? message.reply_to_message?.caption,
		};

		const typed = typeof text === "string" ? text : "";
		const command =
			/^\/(hidequestions|status|fleet|stop|listen|voice|deps|resume|conduct|night|pending|shutdown|reboot)\b/u.exec(
				typed.trim(),
			)?.[1];
		if (command === "listen") {
			let target = replyTo ?? null;
			if (target === null) {
				const spoken = allRecords()
					.filter(({ record }) => routable(record))
					.flatMap(({ record }) => record.recent)
					.filter((id) => {
						const kind = readSentRecord(id)?.kind;
						return kind !== undefined && SPOKEN_KINDS[kind] === true;
					});
				target = spoken.length === 0 ? null : Math.max(...spoken);
			}
			listen(cfg, update.update_id, target, reference.replyText, message.message_id);
			return;
		}
		if (command === "voice") {
			const wanted = /^\/voice(?:@\w+)?\s+(on|off)\b/iu.exec(typed.trim())?.[1]?.toLowerCase();
			if (wanted === "on" && cfg.tts === null) {
				pollerNotice(TTS_SETUP_HINT);
				return;
			}
			if (wanted !== undefined) writePrivateJson(STATE_DIR, basename(VOICE_MODE_FILE), { on: wanted === "on" });
			pollerNotice(
				(wanted ?? (voiceModeOn() ? "on" : "off")) === "on"
					? "Voice mode is on: every session message also arrives as a voice note, until /voice off."
					: "Voice mode is off: /listen, or the Listen button under a long message, reads one message aloud, and /voice on reads them all.",
			);
			return;
		}
		if (command === "shutdown" || command === "reboot") {
			await commandShutdown(cfg, typed, command === "shutdown" ? "poweroff" : "reboot");
			return;
		}
		if (command === "deps") {
			// Rendering starts a browser, which must not hold up the updates queued behind this one.
			detach(
				() =>
					sendDependencyGraph(
						cfg,
						(text ?? "")
							.trim()
							.replace(/^\/deps(@\w+)?/u, "")
							.trim(),
					),
				"dependency graph",
			);
			return;
		}
		if (command === "resume") {
			detach(() => sendResumeList(cfg), "resume list");
			return;
		}
		if (command === "conduct") {
			detach(() => conduct(cfg, typed), "conduct");
			return;
		}
		if (command === "night") {
			detach(() => nightBatch(cfg), "night batch");
			return;
		}
		if (command === "pending") {
			detach(() => resendWaitingRequests(cfg), "waiting requests");
			return;
		}
		if (command === "fleet") {
			// Sent directly rather than through sendOrEdit: a fleet listing is not a session message
			// and must stay out of the reply-routing history.
			const report = fitToTelegram(fleetReport() ?? "\u{1F535} No tmux server is reachable from this process.", "");
			detach(
				() =>
					callTelegram(
						cfg,
						"sendMessage",
						{
							chat_id: cfg.chatId,
							text: toTelegramHtml(report),
							parse_mode: "HTML",
							link_preview_options: { is_disabled: true },
						},
						15_000,
					),
				"fleet report",
			);
			return;
		}
		if (command === "stop") {
			// Aborting the wrong turn is worse than guessing: a reply names its target outright, a
			// bare /stop goes to the one session mid-turn, and with several the user picks. A session
			// on its first turn may have sent nothing replyable yet, so a picker is the only way in.
			if (replyTo !== undefined) {
				const target = routeMessage(replyTo);
				if (target === null) {
					pollerNotice("No live omp session owns that message, so nothing was stopped.");
					return;
				}
				deliver(target, update.update_id, { kind: "command", value: command });
				trackIncoming(message.message_id, target);
				return;
			}
			const running = allRecords().filter(
				({ record }) => routable(record) && record.state.length > 0 && record.state !== "idle",
			);
			if (running.length === 0) {
				pollerNotice("No turn is running.");
				return;
			}
			if (running.length === 1 && running[0] !== undefined) {
				deliver(running[0].id, update.update_id, { kind: "command", value: command });
				trackIncoming(message.message_id, running[0].id);
				return;
			}
			detach(
				() =>
					askWhichSession(
						cfg,
						update,
						{ kind: "command", value: command, messageId: message.message_id },
						`\u{1F535} ${running.length} sessions are running a turn. Which one should stop?`,
						running,
					),
				"stop picker",
			);
			return;
		}
		if (command !== undefined) {
			// `/status` answers for the whole fleet from the records, so exactly one session composes it.
			const targets =
				command === "status"
					? [routeMessage(undefined)].filter((id): id is string => id !== null)
					: allRecords()
							.filter(({ record }) => routable(record))
							.map(({ id }) => id);
			for (const target of targets) {
				deliver(target, update.update_id, { kind: "command", value: command });
			}
			// A command delivered to exactly one session is a uniquely routed exchange, while the rest are fleet-wide.
			if (targets.length === 1) {
				const target = targets[0];
				if (target !== undefined) trackIncoming(message.message_id, target);
			}
			return;
		}

		const media = pickMedia(message);
		// A voice note heard by the transcription server goes on as the text it said, routed like typed text.
		let heard: string | null = null;
		if (media !== null) {
			const stt = media.kind === "voice" ? cfg.stt : null;
			const target = routeMessage(replyTo);
			// Heard text can still answer a launch card, which no session record lists.
			if (target === null && stt === null) {
				pollerNotice("No live omp session owns that message, so it was dropped.");
				return;
			}
			const record = target === null ? null : readSessionRecord(target);
			const owner = record === null ? "unknown" : fileOwner(record.tag, record.emoji);
			const fetched = await downloadMedia(cfg, media, update.update_id, owner);
			if ("dropped" in fetched) {
				pollerNotice(fetched.dropped);
				return;
			}
			const job: MediaRetry | null =
				target === null
					? null
					: {
							updateId: update.update_id,
							media,
							target,
							owner,
							messageId: message.message_id,
							caption: message.caption,
							replyTo,
							...reference,
							attempts: 1,
							nextAt: 0,
						};
			if ("retry" in fetched) {
				if (job === null) {
					pollerNotice(
						"That voice note could not be fetched, because Telegram did not hand it over, and no live omp session owns the message it replies to, so it was dropped.",
					);
					return;
				}
				deferMedia(job);
				pollerNotice(
					"That file could not be fetched yet, because Telegram did not hand it over. It will be tried again until it arrives.",
				);
				return;
			}
			if (stt === null) {
				if (job !== null) deliverMedia(job, fetched.path);
				return;
			}
			const transcript = await transcribe(cfg, stt, fetched);
			if ("error" in transcript) {
				if (job === null) {
					pollerNotice(
						`That voice note could not be transcribed, because ${transcript.error}, and no live omp session owns the message it replies to, so it was dropped.`,
					);
					return;
				}
				pollerNotice(
					`That voice note could not be transcribed, because ${transcript.error}, so it arrives as an audio file.`,
				);
				deliverMedia(job, fetched.path);
				return;
			}
			if (transcript.text.length === 0) {
				pollerNotice("Nothing was heard in that voice note, so it was not delivered.");
				return;
			}
			heard = transcript.text;
			const echoed = heard;
			detach(
				() =>
					sendOrEdit(
						cfg,
						"sendMessage",
						{
							chat_id: cfg.chatId,
							reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
						},
						`\u{1F399}\uFE0F ${echoed}`,
						"",
						null,
					),
				"transcript echo",
			);
		}
		const said = heard ?? text;
		const voice = heard === null ? {} : { voice: true };

		if (said === undefined || said.length === 0) {
			pollerNotice(
				"That message type does not reach the agent. Send text, a photo, a voice note, an audio file, or a document.",
			);
			return;
		}

		// A reply to a launch card is the user's own word, held for the request's requester, live or ended.
		if (replyTo !== undefined) {
			const allReqs = allRequests();
			const requested = allReqs.find((entry) => entry.messageId === replyTo);
			if (requested !== undefined) {
				holdReply(requested, said, message.message_id, update.update_id, replyTo, heard !== null);
				trackIncoming(message.message_id, requested.requester);
				return;
			}
		}

		const target = routeMessage(replyTo);
		if (target === null) {
			pollerNotice(
				"No live omp session owns that message, so it was dropped. Reply to a message from the session you mean.",
			);
			return;
		}
		// A plain message with no reply attached is the only one that can be misrouted, and only
		// when two sessions finished together. Ask instead of guessing.
		let routed = target;
		if (replyTo === undefined) {
			const rivals = ambiguousTargets();
			if (rivals.length > 1) {
				// An open question outranks recency: a bare message plainly answers it.
				const asking = rivals.filter(({ record }) => record.state === WAITING_ON_QUESTION);
				if (asking.length !== 1 || asking[0] === undefined) {
					detach(
						() =>
							askWhichSession(
								cfg,
								update,
								{ kind: "text", value: said, messageId: message.message_id, ...voice },
								`\u{1F535} ${rivals.length} sessions finished within a minute of each other, so I did not guess. Which one did you mean?`,
								rivals,
							),
						"session picker",
					);
					return;
				}
				routed = asking[0].id;
			}
		}
		deliver(routed, update.update_id, {
			kind: "text",
			value: said,
			messageId: message.message_id,
			replyTo,
			...reference,
			...voice,
		});
		trackIncoming(message.message_id, routed);
	}

	/**
	 * Settings get edited by hand while sessions run, so a change has to land without a restart.
	 * The offset is the exception: it advances in memory long before it reaches disk, and adopting
	 * a lower value would refetch updates this session has already delivered.
	 */
	function reloadConfig(): void {
		if (config === null) return;
		const fresh = loadConfig();
		// A half-written or hand-mangled file must never disable a working session.
		if (fresh === null) return;
		fresh.offset = Math.max(fresh.offset, config.offset);
		fresh.lifetime = lifetime.signal;
		config = fresh;
	}

	/** Handles one update. One that is malformed or fails is logged and counts as handled, so it holds up nothing. */
	async function handleSafely(cfg: Config, update: TelegramUpdate): Promise<false | undefined> {
		try {
			return await handleUpdate(cfg, update);
		} catch (error) {
			pi.logger.warn("notify-telegram: skipped a malformed update", {
				update: update.update_id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	let drainingUpdates = false;
	/**
	 * Handles the kept messages and reactions in the order they were sent. An update that cannot be handled yet stays
	 * first in line for the next tick. Whoever holds the lock continues with the files another process left.
	 */
	async function drainUpdates(): Promise<void> {
		if (drainingUpdates) return;
		drainingUpdates = true;
		try {
			while (config !== null && !closing && ownsLock()) {
				const ids = listJson(UPDATES_DIR).map((entry) => Number(entry.slice(0, -5)));
				if (ids.length === 0) return;
				const entry = `${Math.min(...ids)}.json`;
				const update = readJsonFile(join(UPDATES_DIR, entry)) as TelegramUpdate | null;
				if (update !== null && (await handleSafely(config, update)) === false) return;
				removeStatePath(UPDATES_DIR, entry);
			}
		} finally {
			drainingUpdates = false;
		}
	}

	/**
	 * Takes updates until Telegram has none. A tap is handled at once. Messages and reactions are kept on disk and
	 * handled in order, so a voice note being transcribed holds up no tap.
	 */
	async function pollOnce(): Promise<void> {
		if (pollInFlight) return;
		pollInFlight = true;
		try {
			while (config !== null && !closing) {
				const updates = await callTelegram<TelegramUpdate[]>(
					config,
					"getUpdates",
					{
						offset: config.offset,
						timeout: LONG_POLL_S,
						allowed_updates: ["message", "callback_query", "message_reaction"],
					},
					(LONG_POLL_S + 10) * 1000,
				);
				if (updates === null || updates.length === 0) return;
				// The long poll can outlive a lock steal; the batch then belongs to the new holder.
				if (!ownsLock()) return;
				const cfg = config;
				let offset = cfg.offset;
				for (const update of updates) {
					offset = Math.max(offset, update.update_id + 1);
					if (update.callback_query !== undefined) detach(() => handleSafely(cfg, update), "button tap");
					else writePrivateJson(UPDATES_DIR, `${update.update_id}.json`, update);
				}
				cfg.offset = offset;
				// A stale poller must never rewind an offset another process already advanced past.
				patchConfig((record) =>
					typeof record.offset === "number" && record.offset >= offset ? null : { ...record, offset },
				);
				detach(() => drainUpdates(), "kept updates");
			}
		} catch (error) {
			pi.logger.debug("telegram poll failed", { error: error instanceof Error ? error.message : String(error) });
		} finally {
			pollInFlight = false;
		}
	}

	/**
	 * Sends the card of the question the ask is on, or with `edit` redraws its selections, until Telegram takes it.
	 * The terminal already shows the question, so nothing waits on this, and it gives up once the ask moves on.
	 * A card that lands after that is settled at once, so no live buttons outlast their question.
	 */
	async function presentQuestion(ask: PendingAsk, edit: boolean): Promise<void> {
		if (config === null) return;
		const index = ask.index;
		const question = ask.questions[index];
		if (question === undefined) return;
		const blocks: string[] = [messageHead(ask.ctx)];
		const position = ask.questions.length > 1 ? ` ${index + 1} of ${ask.questions.length}` : "";
		blocks.push(`\u{1F534} Input needed${position}`);
		const header = question.header?.trim() ?? "";
		blocks.push(header.length > 0 ? `**${header}**\n${question.question}` : question.question);
		if (ask.context.length > 0) blocks.push(ask.context);
		// Every option gets its own section: the button label alone never explains a choice.
		for (const [optionIndex, option] of question.options.entries()) {
			const preview = option.preview?.trim() ?? "";
			const stance = stanceOf(question, option, optionIndex);
			const lines = [stance === null ? `**${option.label}**` : `**${option.label}** ${stance.marker}`];
			lines.push(option.description.trim());
			if (preview.length > 0) {
				const clipped = clip(preview, PREVIEW_MAX);
				// A preview is caller text: a fence run inside it would close the quote and spill the rest.
				const fence = fenceFor(clipped);
				lines.push(`${fence}\n${clipped}\n${fence}`);
				if (preview.length > PREVIEW_MAX) lines.push("(preview truncated)");
			}
			blocks.push(lines.join("\n"));
		}
		const body = blocks.join("\n\n");
		const markup = { inline_keyboard: questionKeyboard(ask, question), force_reply: true };
		const cfg = config;
		const showing = (): boolean => pendingAsk === ask && ask.index === index && !closing;
		ask.renders += 1;
		const render = ask.renders;

		if (edit && ask.messageId !== null) {
			const messageId = ask.messageId;
			await deliverUntilTaken(
				(onRefused) =>
					sendOrEdit(
						cfg,
						"editMessageText",
						{ chat_id: cfg.chatId, message_id: messageId, reply_markup: markup },
						body,
						"",
						"question",
						{ context: ask.context, question },
						undefined,
						undefined,
						onRefused,
					),
				() => showing() && ask.messageId === messageId && ask.renders === render,
			);
			return;
		}
		if (!showing()) return;
		const replyThread = thread();
		const sent = await deliverUntilTaken(
			(onRefused) =>
				sendOrEdit(
					cfg,
					"sendMessage",
					{ ...replyThread, chat_id: cfg.chatId, reply_markup: markup },
					body,
					"",
					"question",
					{ context: ask.context, question },
					(messageId) => {
						if (showing()) ask.messageId = messageId;
					},
					undefined,
					onRefused,
				),
			() => showing() && ask.messageId === null,
		);
		if (sent !== null && ask.messageId !== sent.message_id) {
			await settleQuestionMessage(
				sent.message_id,
				`${messageHead(ask.ctx)}\n\n${question.question}`,
				`${ask.outcome}.`,
				closedKeyboard(ask.outcome),
			);
		}
	}

	/** The latest settlement of each message still being sent, so an older one gives way to it. */
	const settlements = new Map<number, number>();
	let settlementSeq = 0;
	/** The last settlement started for each message, which the next one waits for. */
	const settling = new Map<number, Promise<boolean>>();
	/** The messages showing a settlement of this process, which a late tap leaves as they are. */
	const settledMessages = new Set<number>();

	/** Stops the settlement of a message about to show something else, and resolves once no edit of it is on its way. */
	async function supersedeSettlement(messageId: number): Promise<void> {
		settlements.delete(messageId);
		settledMessages.delete(messageId);
		await settling.get(messageId);
	}

	/**
	 * Sends the edit that settles a message until Telegram takes it or refuses it for good, as for a deleted
	 * message. A newer settlement of the same message or the session ending stops it. The newer one waits for an
	 * edit already on its way, so Telegram never applies the older look last.
	 */
	async function settleMessage(
		messageId: number,
		edit: (onRefused: (failure: TelegramFailure) => void) => Promise<TelegramMessage | null>,
	): Promise<boolean> {
		settlementSeq += 1;
		const generation = settlementSeq;
		settlements.set(messageId, generation);
		const current = (): boolean => settlements.get(messageId) === generation;
		const earlier = settling.get(messageId);
		const attempt = (async (): Promise<boolean> => {
			if (earlier !== undefined) await earlier;
			const taken = current() ? await deliverUntilTaken(edit, current) : null;
			if (taken === null || !current()) return false;
			settledMessages.add(messageId);
			return true;
		})();
		settling.set(messageId, attempt);
		try {
			return await attempt;
		} finally {
			if (current()) settlements.delete(messageId);
			if (settling.get(messageId) === attempt) settling.delete(messageId);
		}
	}

	/** Replaces a message's buttons with its settled look and leaves its text and its Listen button standing. */
	async function settleKeyboard(messageId: number, inline_keyboard: InlineButton[][]): Promise<void> {
		if (config === null) return;
		const cfg = config;
		const shown = readSentRecord(messageId);
		const reply_markup = withListenButton({ inline_keyboard }, shown?.kind, shown?.text ?? "");
		const taken = await settleMessage(messageId, (onRefused) =>
			callTelegramRaw<TelegramMessage>(
				cfg,
				"editMessageReplyMarkup",
				{ chat_id: cfg.chatId, message_id: messageId, reply_markup },
				10_000,
				onRefused,
			),
		);
		// The record carries the settled look, so a later edit cannot bring the retired buttons back.
		const current = readSentRecord(messageId);
		if (!taken) return;
		// A card that still offers a button can be settled by a later tap.
		if (inline_keyboard.flat().some((button) => button.callback_data !== SETTLED_CALLBACK))
			settledMessages.delete(messageId);
		if (current === null) return;
		recordSent(messageId, current.kind, current.text, current.session, current.payload, { inline_keyboard });
	}

	/** Settles the card of a tap that came too late, unless it already shows how it was settled. */
	function settleStaleTap(messageId: number | undefined, reason = "No longer open"): void {
		if (messageId === undefined || settlements.has(messageId) || settledMessages.has(messageId)) return;
		if (recordedButtons(messageId)?.every((button) => button.callback_data === SETTLED_CALLBACK) === true) return;
		detach(() => settleKeyboard(messageId, closedKeyboard(reason)), "stale tap settle");
	}

	/** Settles a question with its result under its text. The question never waits on it, because its answer was taken before. */
	async function settleQuestionMessage(
		messageId: number | null,
		head: string,
		result: string,
		inline_keyboard: InlineButton[][],
	): Promise<void> {
		if (config === null || messageId === null) return;
		const owner = sessionCtx;
		if (pinnedMessageId === messageId && owner !== null) {
			detach(() => unpinRed(owner), "settled pin cleanup");
		}
		const cfg = config;
		await settleMessage(messageId, (onRefused) =>
			sendOrEdit(
				cfg,
				"editMessageText",
				{ chat_id: cfg.chatId, message_id: messageId, reply_markup: { inline_keyboard } },
				`${head}\n\n${result}`,
				"",
				null,
				undefined,
				undefined,
				undefined,
				onRefused,
			),
		);
	}

	/** The current question's message, under the same head the live message carried. Past the last question there is nothing to settle. */
	async function settleAskMessage(
		ask: PendingAsk,
		messageId: number | null,
		result: string,
		reason: string,
	): Promise<void> {
		const question = ask.questions[ask.index];
		if (question === undefined) return;
		const head = `${messageHead(ask.ctx)}\n\n${question.question}`;
		await settleQuestionMessage(messageId, head, result, closedKeyboard(reason));
	}

	/**
	 * Sends a message or an edit until Telegram takes it, for as long as `current` holds and the session neither
	 * closes nor shuts down. A turn end, a question card and a settlement are each the only place their message
	 * shows, so no timer gives them up. A 429 waits exactly its `retry_after`, since an earlier attempt cannot
	 * succeed. A server or network failure backs off from 2 s up to a minute. Any other refusal is final, because
	 * the same request would be refused again.
	 */
	async function deliverUntilTaken(
		send: (onRefused: (failure: TelegramFailure) => void) => Promise<TelegramMessage | null>,
		current: () => boolean,
	): Promise<TelegramMessage | null> {
		const live = (): boolean => !closing && !lifetime.signal.aborted && current();
		let backoffMs = 2_000;
		for (;;) {
			const refused: { failure: TelegramFailure | null } = { failure: null };
			let failed = false;
			let sent: TelegramMessage | null = null;
			try {
				sent = await stillCurrent.run(current, () =>
					send((failure) => {
						refused.failure = failure;
					}),
				);
			} catch (error) {
				failed = true;
				pi.logger.warn("notify-telegram: a send Telegram must take failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
			if (sent !== null) return sent;
			const failure = refused.failure;
			if (!failed && (failure === null || (failure.status !== 429 && failure.status < 500))) return null;
			const throttled = failure?.status === 429 && failure.retryAfter !== undefined;
			const until = Date.now() + (throttled ? (failure?.retryAfter ?? 0) * 1000 : backoffMs);
			if (!throttled) backoffMs = Math.min(backoffMs * 2, 60_000);
			while (Date.now() < until) {
				if (!live()) return null;
				await sleepMs(Math.min(250, until - Date.now()));
			}
			if (!live()) return null;
		}
	}

	/** Blocks nothing: a press starts the next turn. Only the latest stands. */
	async function sendStandingQuestion(
		ctx: ExtensionContext,
		title: string,
		recorded: TurnStatus,
		quiet: boolean,
		pinGeneration: number,
		replyThread: ReplyThread,
		keep: string,
	): Promise<void> {
		if (config === null || recorded.options === undefined) return;
		const superseded = standingQuestion;
		standingSeq += 1;
		const id = `${sessionTag}-n${standingSeq.toString(36)}`;
		const prompt = recorded.question?.trim() || recorded.text;
		// The settled message keeps the same head as the live one, so the chat stays scannable by badge.
		const settlementHead = `${messageHead(ctx)}\n\n${prompt}`;
		// Every option gets its own section: a bare button is a choice the phone cannot judge.
		const blocks = [`${recorded.text}${recorded.question === undefined ? "" : `\n\n${recorded.question}`}`];
		for (const option of recorded.options) {
			const stance = stanceFor(option.recommended === true, option);
			const head = stance === null ? `**${option.label}**` : `**${option.label}** ${stance.marker}`;
			blocks.push(option.description === undefined ? head : `${head}\n${option.description}`);
		}
		const body = withHead(ctx, title, blocks.join("\n\n"));
		const keyboard = packRows(
			recorded.options.map((option, index) => {
				const stance = stanceFor(option.recommended === true, option);
				const button: InlineButton = {
					text: buttonText(option.label, stance === null ? "" : ` ${stance.marker}`),
					callback_data: `c:${id}:${index}`,
				};
				if (stance?.style !== undefined) button.style = stance.style;
				return button;
			}),
		);
		const labels = recorded.options.map((option) => option.label);
		// A newer input, agent start, turn end, or shutdown moves the pin generation. Only the
		// newest turn end may still publish or settle the standing slot.
		const ownsSlot = (): boolean => pinGeneration === redPinGeneration;
		const publishStanding = (messageId: number): void => {
			if (!ownsSlot()) return;
			standingQuestion = { id, messageId, labels, head: settlementHead };
		};
		const cfg = config;
		const sent = await deliverUntilTaken(
			(onRefused) =>
				sendStructured(
					cfg,
					{
						...replyThread,
						chat_id: cfg.chatId,
						reply_markup: { inline_keyboard: keyboard, force_reply: true },
						...urgencyExtras(recorded, quiet),
					},
					body,
					keep,
					"standing",
					recorded,
					publishStanding,
					onRefused,
				),
			ownsSlot,
		);
		if (ownsSlot()) {
			if (sent === null) standingQuestion = { id, messageId: null, labels, head: settlementHead };
		} else if (sent !== null) {
			// A late message may only close its own buttons, never republish the standing slot.
			const superseding = standingQuestion !== null;
			await settleQuestionMessage(
				sent.message_id,
				settlementHead,
				superseding ? "Superseded by a newer question." : "This question is no longer active.",
				closedKeyboard(superseding ? "Superseded" : "No longer open"),
			);
		}
		lastNotifiedAt = Date.now();
		writeSessionRecord(ctx);
		if (recorded.urgency === "red") await pinRed(ctx, sent, pinGeneration);
		if (superseded !== null && ownsSlot()) {
			await settleQuestionMessage(
				superseded.messageId,
				superseded.head,
				"Superseded by a newer question.",
				closedKeyboard("Superseded"),
			);
		}
	}

	function collectResults(ask: PendingAsk): AskResult[] {
		return ask.questions.map((question, index) => ({
			id: question.id,
			question: question.question,
			options: question.options.map((option) => option.label),
			multi: question.multi ?? false,
			selectedOptions: [...(ask.selected[index] ?? new Set<string>())],
			customInput: ask.custom[index],
		}));
	}

	/**
	 * Takes the answer to the current question at once and moves on. The answered card is settled and the next one
	 * sent in the background, so a throttled Telegram never holds an answer back.
	 */
	function advance(ask: PendingAsk): void {
		const messageId = ask.messageId;
		const answered = ask.questions[ask.index];
		const chosen = [...(ask.selected[ask.index] ?? new Set<string>())];
		const shown = ask.custom[ask.index] ?? (chosen.length === 0 ? "no selection" : chosen.join(", "));
		if (answered !== undefined && messageId !== null) {
			const head = `${messageHead(ask.ctx)}\n\n${answered.question}`;
			// A written answer replaces the options ticked before it.
			const written = ask.custom[ask.index] !== undefined;
			const settled =
				written || chosen.length === 0
					? closedKeyboard(written ? "Answered by message" : "Nothing selected")
					: chosenKeyboard(chosen);
			detach(
				() => settleQuestionMessage(messageId, head, `**Answered:** ${shown}`, settled),
				"answered question close",
			);
		}
		ask.messageId = null;
		ask.index += 1;
		if (ask.index >= ask.questions.length) {
			ask.finish(collectResults(ask));
			return;
		}
		writeSessionRecord(ask.ctx);
		detach(() => presentQuestion(ask, false), "next question card");
	}

	/** A tap on an earlier question or on an option that does not exist answers nothing. */
	function applyCallback(ask: PendingAsk, payload: string, messageId: number | undefined): void {
		const [action, tag, rawIndex, rawOption] = payload.split(":");
		const question = ask.questions[ask.index];
		if (tag !== ask.askId || Number.parseInt(rawIndex ?? "", 10) !== ask.index || question === undefined) {
			if (messageId !== ask.messageId) settleStaleTap(messageId);
			return;
		}

		if (action === "d") {
			advance(ask);
			return;
		}
		if (action !== "o") return;

		const optionIndex = Number.parseInt(rawOption ?? "", 10);
		const label = question.options[optionIndex]?.label;
		if (label === undefined) return;
		const selected = ask.selected[ask.index] ?? new Set<string>();
		if (question.multi === true) {
			if (selected.has(label)) selected.delete(label);
			else selected.add(label);
			ask.selected[ask.index] = selected;
			detach(() => presentQuestion(ask, true), "question redraw");
			return;
		}
		ask.selected[ask.index] = new Set([label]);
		advance(ask);
	}

	async function closeReactionRouteForShutdown(keepForRestore: boolean): Promise<number> {
		// A waiting instance never opened the route of the id it reports, which belongs to the holder.
		if (!registered) return 0;
		mkdirSync(REACTION_ROUTE_LOCK_DIR, { recursive: true, mode: 0o700 });
		const closing = resolve(reactionRouteClosingFile(sessionId));
		if (!closing.startsWith(`${resolve(STATE_DIR)}${sep}`)) return 0;
		writeFileSync(closing, randomUUID(), { flag: "wx", mode: 0o600 });
		try {
			const deadline = Date.now() + REACTION_ROUTE_WAIT_MS;
			let token: string | null = null;
			while (token === null && Date.now() < deadline) {
				token = takeReactionRouteLock(sessionId, true);
				if (token === null) await sleepMs(20);
			}
			if (token === null) {
				rmSync(reactionRouteLockFile(sessionId), { force: true });
				token = takeReactionRouteLock(sessionId, true);
				if (token === null) throw new Error("Could not fence the reaction inbox route");
			}
			try {
				const queuedRedos = keepForRestore ? 0 : discardQueuedRedos(sessionId);
				sessionAlive = false;
				if (sessionCtx !== null) writeSessionRecord(sessionCtx);
				return queuedRedos;
			} finally {
				releaseReactionRouteLock(sessionId, token);
			}
		} finally {
			rmSync(closing, { force: true });
		}
	}

	/** The question a tap was pressed on, read back from the message it was pressed on. */
	function tappedQuestion(
		messageId: number | undefined,
	): { question: string; labels: string[]; multi: boolean } | null {
		const asked = (readSentRecord(messageId ?? 0)?.payload as { question?: Partial<ExplainedQuestion> } | undefined)
			?.question;
		if (typeof asked?.question !== "string" || !Array.isArray(asked.options)) return null;
		return {
			question: asked.question,
			labels: asked.options.map((option) => String(option?.label)),
			multi: asked.multi === true,
		};
	}

	/**
	 * Moves what reached a dead session's inbox into its held updates, which its crash card or resume card counts
	 * and its next run delivers. A tap on its question becomes a message giving the answer, because that question
	 * died with the process. Returns what only a running process can act on, which is dropped.
	 */
	function holdDeadInbox(target: string, record: SessionRecord | null): string[] {
		const dir = resolve(INBOX_DIR, target);
		if (!dir.startsWith(`${resolve(STATE_DIR)}${sep}`)) return [];
		if (!existsSync(dir)) return [];
		const held = resolve(PENDING_DIR, target);
		if (!held.startsWith(`${resolve(STATE_DIR)}${sep}`)) return [];
		const dropped: string[] = [];
		let order = 0;
		const hold = (updateId: number, summary: string, entry: InboxEntry): void => {
			const item: PendingItem = { kind: "inbox", at: Date.now() + order++, updateId, summary, entry };
			writePrivateJson(held, `i-${updateId}.json`, item);
		};
		// A multiple-choice question's taps toggle options, so they count once together, at Done or at the end. Only
		// the first answer counts, as on a running session, which discards a tap on a question it already settled.
		const toggles = new Map<number, { updateId: number; question: string; chosen: Set<string> }>();
		const settled = new Set<number>();
		const settleToggles = (messageId: number, done: boolean): void => {
			const open = toggles.get(messageId);
			if (open === undefined) return;
			toggles.delete(messageId);
			settled.add(messageId);
			const chosen = open.chosen.size === 0 ? "no option selected" : [...open.chosen].map((l) => `"${l}"`).join(", ");
			hold(open.updateId, `your answer: ${[...open.chosen].join(", ") || "none"}`, {
				kind: "text",
				value: `After this session ended, the user answered your question "${open.question}" with ${chosen}. That question closed with the session, so this is its answer.${done ? "" : " The user had not pressed Done."}`,
			});
		};
		const names = readdirSync(dir)
			.filter((name) => name.endsWith(".json") || name.endsWith(".json.processing"))
			.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
		for (const name of names) {
			const raw = readJsonFile(join(dir, name)) as Partial<InboxEntry> | null;
			if (raw === null || typeof raw !== "object" || typeof raw.value !== "string" || raw.value.length === 0) continue;
			const updateId = Number.parseInt(name, 10);
			if (raw.kind === "agent") {
				const message = agentMessageOf(raw);
				if (message !== null) {
					const item: PendingItem = { kind: "message", at: Date.now() + order++, message };
					writePrivateJson(held, pendingName("m", message.id), item);
				}
				continue;
			}
			if (raw.kind === "text" || raw.kind === "file") {
				const summary = raw.kind === "text" ? `your message: ${clip(raw.value, 80)}` : "a file you sent";
				hold(updateId, summary, {
					kind: raw.kind,
					value: raw.value,
					messageId: raw.messageId,
					replyTo: raw.replyTo,
					quote: raw.quote,
					replyText: raw.replyText,
					caption: raw.caption,
					mime: raw.mime,
				});
				continue;
			}
			if (raw.kind === "command") {
				dropped.push(`/${raw.value}`);
				continue;
			}
			if (raw.kind !== "callback") continue;
			const [action, first, second, third] = raw.value.split(":");
			if (action === "k" || action === "x") {
				dropped.push("a close tap");
				continue;
			}
			if (action === "c") {
				const standing = record?.standing ?? null;
				const label =
					standing !== null && standing.id === first ? standing.labels[Number.parseInt(second ?? "", 10)] : undefined;
				if (label === undefined) dropped.push("a tap on a question that is no longer on record");
				else hold(updateId, `your answer: ${label}`, { kind: "text", value: label });
				continue;
			}
			const question = tappedQuestion(raw.messageId);
			if ((action !== "o" && action !== "d") || question === null || raw.messageId === undefined) {
				dropped.push("a tap on a question that is no longer on record");
				continue;
			}
			if (settled.has(raw.messageId)) continue;
			const label = question.labels[Number.parseInt(third ?? "", 10)];
			if (!question.multi && (action !== "o" || label === undefined)) continue;
			const open = toggles.get(raw.messageId) ?? { updateId, question: question.question, chosen: new Set<string>() };
			toggles.set(raw.messageId, { ...open, updateId });
			if (!question.multi && label !== undefined) {
				open.chosen.add(label);
				settleToggles(raw.messageId, true);
			} else if (action === "d") {
				settleToggles(raw.messageId, true);
			} else if (label !== undefined && !open.chosen.delete(label)) {
				open.chosen.add(label);
			}
		}
		for (const messageId of [...toggles.keys()]) settleToggles(messageId, false);
		return dropped;
	}

	function discardQueuedRedos(target: string): number {
		const dir = join(INBOX_DIR, target);
		if (!existsSync(dir)) return 0;
		let discarded = 0;
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(".json") && !name.endsWith(".json.processing")) continue;
			const path = join(dir, name);
			try {
				const entry: unknown = JSON.parse(readFileSync(path, "utf8"));
				if (
					entry === null ||
					typeof entry !== "object" ||
					!("kind" in entry) ||
					entry.kind !== "redo" ||
					!("value" in entry) ||
					typeof entry.value !== "string"
				) {
					continue;
				}
				rmSync(path, { force: true });
				discarded += 1;
			} catch (error) {
				pi.logger.warn("notify-telegram: could not reclassify a queued shutdown redo", {
					name,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		return discarded;
	}

	/**
	 * What a reply from Telegram refers to, as a block placed before it in the same user message: the excerpt the
	 * user quoted, or else the whole message of this session they replied to. The sent record holds that message as
	 * this session wrote it, and Telegram's rendering stands in when no record does. Null for a message that
	 * replies to nothing.
	 */
	function replyReference(entry: Partial<InboxEntry>): { type: "text"; text: string } | null {
		if (!isTelegramMessageId(entry.replyTo)) return null;
		if (typeof entry.quote === "string" && entry.quote.trim().length > 0) {
			return {
				type: "text",
				text: `The user's Telegram message below replies to this part of a message you sent:\n\n${entry.quote}`,
			};
		}
		const replied = readSentRecord(entry.replyTo)?.text ?? (typeof entry.replyText === "string" ? entry.replyText : "");
		if (replied.trim().length === 0) return null;
		return { type: "text", text: `The user's Telegram message below replies to this message you sent:\n\n${replied}` };
	}

	/** Tells the user why what they sent did nothing, without holding up the entries queued behind it. */
	function staleNotice(owner: ExtensionContext, text: string): void {
		detach(() => sessionNotice(owner, text), "stale notice");
	}

	/** Sequential: two taps in one poll batch must see each other's state. */
	async function drainInbox(): Promise<void> {
		const owner = sessionCtx;
		if (!registered || drainInFlight || closing || owner === null) return;
		drainInFlight = true;
		try {
			const dir = resolve(INBOX_DIR, sessionId);
			if (!dir.startsWith(`${resolve(STATE_DIR)}${sep}`)) return;
			if (!existsSync(dir)) return;
			const names = readdirSync(dir)
				.filter((entry) => entry.endsWith(".json") || entry.endsWith(".json.processing"))
				.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
			for (const name of names) {
				const queued = join(dir, name.endsWith(".processing") ? name.slice(0, -".processing".length) : name);
				const processing = `${queued}.processing`;
				if (!name.endsWith(".processing")) {
					try {
						renameSync(queued, processing);
					} catch {
						continue;
					}
				}
				let raw = "";
				try {
					raw = readFileSync(processing, "utf8");
				} catch {
					continue;
				}
				let parsed: unknown = null;
				try {
					parsed = JSON.parse(raw);
				} catch {
					rmSync(processing, { force: true });
					pi.logger.warn("notify-telegram: discarded an unparseable inbox entry", { name });
					continue;
				}
				if (parsed === null || typeof parsed !== "object") {
					rmSync(processing, { force: true });
					pi.logger.warn("notify-telegram: discarded an inbox entry that is not an object", {
						name,
						raw: clip(raw, 200),
					});
					continue;
				}
				const entry = parsed as Partial<InboxEntry>;
				if (typeof entry.value !== "string" || entry.value.length === 0) {
					rmSync(processing, { force: true });
					pi.logger.warn("notify-telegram: discarded an inbox entry with no value", { name, raw: clip(raw, 200) });
					continue;
				}
				if (
					entry.kind === "redo" &&
					(!isTelegramMessageId(entry.messageId) ||
						!isRedoTargetKind(entry.targetKind) ||
						(entry.targetQuestion !== undefined && typeof entry.targetQuestion !== "boolean") ||
						(entry.targetPreEdit !== undefined && typeof entry.targetPreEdit !== "boolean"))
				) {
					rmSync(processing, { force: true });
					pi.logger.warn("notify-telegram: discarded a malformed redo entry", { name, raw: clip(raw, 200) });
					continue;
				}
				// Another session wrote this, so it answers no question, owes no Telegram reply and steals
				// no tmux focus. `sendMessage` stays out of the prompt flow and fires no `input`.
				if (entry.kind === "agent") {
					rmSync(processing, { force: true });
					const message = agentMessageOf(entry);
					if (message === null) {
						pi.logger.warn("notify-telegram: discarded a malformed agent message", { name, raw: clip(raw, 200) });
						continue;
					}
					// An agent message steers or starts a turn, so the completion offer is stale on arrival.
					retireCloseOffer("Superseded");
					deliverAgentMessage(message);
					continue;
				}
				if (entry.kind === "text" || entry.kind === "file" || entry.kind === "redo" || entry.kind === "callback") {
					queuedTrigger = "user";
					turnTrigger = "user";
				}
				if (entry.kind !== "redo") rmSync(processing, { force: true });
				// New work voids the close offer, so a tap queued behind it cannot close a session about to start a turn.
				if (
					entry.kind === "text" ||
					entry.kind === "file" ||
					entry.kind === "redo" ||
					(entry.kind === "callback" && !entry.value.startsWith("k:") && !entry.value.startsWith("x:"))
				) {
					retireCloseOffer("Superseded");
				}
				// A reply or an answer means attention is on this session: put its window in front for the return.
				if (
					entry.kind === "text" ||
					(entry.kind === "callback" && !entry.value.startsWith("k:") && !entry.value.startsWith("x:"))
				) {
					focusTmuxWindow();
				}
				// `replyOwedAt` is stamped where the entry reaches the agent, never before: an entry answered
				// locally, such as an unreadable file, leaves no answer for this session to write.

				const ask = pendingAsk;
				if (entry.kind === "command") {
					if (entry.value === "hidequestions") {
						if (ask !== null && ask.messageId !== null) {
							const hidden = ask.messageId;
							ask.messageId = null;
							if (sessionCtx !== null) writeSessionRecord(sessionCtx);
							detach(
								() => settleAskMessage(ask, hidden, "Question hidden. It stays open at the terminal.", "Hidden"),
								"hidden question close",
							);
						}
						const standing = standingQuestion;
						if (standing !== null) {
							standingQuestion = null;
							if (sessionCtx !== null) writeSessionRecord(sessionCtx);
							detach(
								() =>
									settleQuestionMessage(
										standing.messageId,
										standing.head,
										"Question hidden.",
										closedKeyboard("Hidden"),
									),
								"hidden standing question close",
							);
						}
						retireCloseOffer("Hidden");
					}
					const stopping = sessionCtx;
					if (entry.value === "stop" && stopping !== null) {
						if (turnActive) {
							stopping.abort();
							detach(() => sessionNotice(stopping, "Stopping at your request."), "stop notice");
						} else {
							detach(() => sessionNotice(stopping, "No turn is running here."), "stop notice");
						}
					}
					const reporter = sessionCtx;
					if (entry.value === "status" && reporter !== null) {
						// Our own line has to be current before it is read back with everyone else's.
						writeSessionRecord(reporter);
						// Context-prefixed even for the fleet answer, so the reply says which session composed it.
						const report = statusReport();
						detach(() => sessionNotice(reporter, report), "status report");
					}
					const listening = sessionCtx;
					if (entry.value === "listen" && listening !== null && isTelegramMessageId(entry.messageId)) {
						const heard = readSentRecord(entry.messageId);
						const tell = (text: string): void => detach(() => sessionNotice(listening, text), "listen notice");
						const refused =
							heard === null
								? "That message is no longer on record, so there is nothing to read aloud."
								: readAloud(entry.messageId, heard.text, heard.session, true, (error) =>
										tell(`Could not read that message aloud: ${error}.`),
									);
						if (refused !== null) tell(refused);
					}
					continue;
				}
				if (entry.kind === "callback" && (entry.value.startsWith("k:") || entry.value.startsWith("x:"))) {
					const clears = entry.value.startsWith("x:");
					if (closing) continue;
					const tapped = entry.messageId;
					// The conductor's open completion card about this session carries its close buttons too.
					const offered =
						tapped !== undefined && (closeOfferMessageId === tapped || completionCardOf(sessionId, tapped));
					if (!offered) {
						settleStaleTap(tapped);
						continue;
					}
					if (turnActive || pendingAsk !== null) {
						staleNotice(owner, "This session is working, so it stayed open.");
						continue;
					}
					closing = true;
					if (clears) await closeAndClearFromTelegram(tapped, entry.value);
					else await closeSessionFromTelegram(tapped, entry.value);
					return;
				}
				if (entry.kind === "callback" && entry.value.startsWith("c:")) {
					const [, choiceId, rawIndex] = entry.value.split(":");
					const standing = standingQuestion;
					if (standing !== null && standing.id === choiceId) {
						const label = standing.labels[Number.parseInt(rawIndex ?? "", 10)];
						// Close even when the index is unreadable: state is already cleared,
						// and a live-looking keyboard on a dead question misleads.
						if (sessionCtx !== null) {
							retireQuestions(
								sessionCtx,
								label === undefined ? "This question is closed." : `**Chosen:** ${label}`,
								label === undefined ? closedKeyboard("No longer open") : chosenKeyboard([label]),
							);
						}
						if (label !== undefined) {
							pi.sendUserMessage(label);
							answer(entry.messageId);
							replyOwedAt = Date.now();
						}
					} else {
						settleStaleTap(entry.messageId);
					}
					continue;
				}
				if (entry.kind === "callback") {
					if (ask !== null) {
						answer(entry.messageId);
						applyCallback(ask, entry.value, entry.messageId);
						replyOwedAt = Date.now();
					} else {
						settleStaleTap(entry.messageId);
					}
					continue;
				}
				if (entry.kind === "file") {
					const caption = typeof entry.caption === "string" ? entry.caption.trim() : "";
					if (entry.mime?.startsWith("image/") === true) {
						let data = "";
						try {
							data = readFileSync(entry.value).toString("base64");
						} catch {}
						if (data.length === 0) {
							detach(
								() => serviceNotice("An image you sent could not be read back from disk, so it was not delivered."),
								"unreadable image notice",
							);
							continue;
						}
						// No `deliverAs`: omp steers a running turn and starts one when idle. An explicit
						// steer only interrupts, so on a finished session it delivered nothing at all.
						closeReplyQuestion(entry.replyTo);
						answerFromTelegram(owner, entry.replyTo);
						const reference = replyReference(entry);
						pi.sendUserMessage([
							{ type: "image", data, mimeType: entry.mime },
							...(reference === null ? [] : [reference]),
							{ type: "text", text: caption.length > 0 ? caption : "(image sent from Telegram)" },
						]);
					} else {
						const tail = caption.length > 0 ? ` Caption: ${caption}` : "";
						closeReplyQuestion(entry.replyTo);
						answerFromTelegram(owner, entry.replyTo);
						const sent = `The user sent a file from Telegram (${entry.mime ?? "unknown type"}), saved at ${entry.value}.${tail}`;
						const reference = replyReference(entry);
						pi.sendUserMessage(reference === null ? sent : [reference, { type: "text", text: sent }]);
					}
					answer(entry.messageId);
					replyOwedAt = Date.now();
					ackDelivered(entry.messageId);
					continue;
				}
				// A grade on the open question answers it with the request to restate. A grade on any
				// other message is a steer, which omp queues behind a running turn or starts one with.
				if (entry.kind === "redo") {
					const standingStillOpen = entry.targetKind !== "standing" || standingQuestion?.messageId === entry.messageId;
					const statusStillOpen = entry.targetQuestion !== true || replyQuestionMessageId === entry.messageId;
					if (ask !== null && ask.messageId === entry.messageId) {
						focusTmuxWindow();
						ask.custom[ask.index] = entry.value;
						ask.selected[ask.index] = new Set<string>();
						answer(entry.messageId);
						advance(ask);
						rmSync(processing, { force: true });
						replyOwedAt = Date.now();
						continue;
					}
					if (
						(entry.targetKind === "question" || !standingStillOpen || !statusStillOpen) &&
						entry.targetPreEdit !== true
					) {
						rmSync(processing, { force: true });
						staleNotice(owner, "That question is already closed, so the grade was not turned into a redo.");
						continue;
					}
					if (entry.targetQuestion === true) closeReplyQuestion(entry.messageId);
					answerFromTelegram(owner, entry.messageId);
					focusTmuxWindow();
					pi.sendUserMessage(entry.value);
					rmSync(processing, { force: true });
					answer(entry.messageId);
					replyOwedAt = Date.now();
					continue;
				}
				if (entry.kind === "text") closeReplyQuestion(entry.replyTo);
				// The ask blocks the turn, so text arriving now can only be its answer: the question opens
				// the reply field itself, and a plain message routed here by the open question is the same.
				if (ask !== null) {
					ask.custom[ask.index] = entry.value;
					ask.selected[ask.index] = new Set<string>();
					answer(entry.messageId);
					advance(ask);
					replyOwedAt = Date.now();
					continue;
				}
				answerFromTelegram(owner, entry.replyTo);
				const reference = replyReference(entry);
				const said = entry.voice === true ? `Voice note, transcribed: ${entry.value}` : entry.value;
				pi.sendUserMessage(reference === null ? said : [reference, { type: "text", text: said }]);
				answer(entry.messageId);
				replyOwedAt = Date.now();
				ackDelivered(entry.messageId);
			}
		} finally {
			drainInFlight = false;
		}
	}

	/** A Telegram message answers the open question when it replies to that question, to its pin or to nothing. */
	function answerFromTelegram(ctx: ExtensionContext, target: number | undefined): void {
		const open = [standingQuestion?.messageId, replyQuestionMessageId, pinnedMessageId];
		if (target !== undefined && !open.includes(target)) return;
		retireQuestions(ctx, "Answered on Telegram.", closedKeyboard("Answered by message"));
	}

	/** Every tool's Telegram calls are made while the agent waits on it, which `sendWithRetry` reads to fail fast. */
	const registerTool: ExtensionAPI["registerTool"] = (tool) =>
		pi.registerTool({ ...tool, execute: (...args) => agentWaiting.run(true, () => tool.execute(...args)) });

	registerTool({
		name: "ask",
		label: "Ask",
		description:
			'Ask the interactive user one or more questions. Answerable at the terminal or from Telegram, whichever answers first. Set `context` when the question cannot be judged from the option list alone, for example the finding that prompted it or what each alternative costs. Context is shown in both places. Question, option and context text render as Markdown on Telegram. Supported: `inline code` for identifiers, paths and values, triple-backtick fences with a language for multi-line code, **bold**, *italic* or _italic_, ~~strikethrough~~, ||spoiler||, a leading angle bracket for a quoted line, a leading hash for a heading, and [label](https://url) links. Tables, bullet nesting and anything else render as plain text, so prefer a fenced block for tabular output. Mark desirability so a choice reads at a glance, as a three colour semaphore: set `recommended` to the index of the one option you would take, set `lukewarm` on an option that would work but that you would not pick, and set `discouraged` on an option offered only for contrast. Preferable renders green, lukewarm carries an orange marker, and discouraged renders red, all labelled, on Telegram and in the terminal. Leave every mark unset for options that are genuinely equivalent. Every option carries a one-line `description` of what choosing it does or costs: it is not optional, an option without one is refused, nothing is asked, and the refusal names the bare options. Option labels and descriptions name who acts, as in "Agent will rebase the branch" or "User will review the diff" with the user\'s name in place of User when it is known, and never I, me, you, your, we or us, because the user taps an option as their own reply and a pronoun there could mean either side, so such an option is refused too. Options are the paths that are actually open, and the set must hold the one that is best once the work is finished, stated on its own terms and never folded into a cheaper option as a caveat. `recommended` marks that path, not the quickest one. Effort, edit count and churn are never grounds to prefer or to demote an option: a flaw sitting at many call sites is a reason to correct it now, not a reason to keep it. Offer a partial or temporary path only when a named concrete blocker, never cost, rules the complete one out; mark it `lukewarm` or `discouraged`, and let its description say which complete solution it defers and what the deferral costs. Where the repository is not the user\'s to break, a compatibility-keeping option may sit beside the complete one, and its description names the release that drops it. When one path is plainly better and nothing left in the choice is a matter of the user\'s taste or priorities, take it and report it instead of asking.',
		approval: "read",
		strict: true,
		parameters: z.object({
			questions: z
				.array(
					z.object({
						id: z.string(),
						question: z.string(),
						options: z.array(
							z.object({
								label: z.string(),
								description: z.string().optional(),
								preview: z.string().optional(),
								discouraged: z.boolean().optional(),
								lukewarm: z.boolean().optional(),
							}),
						),
						header: z.string().optional(),
						multi: z.boolean().optional(),
						recommended: z.number().optional(),
					}),
				)
				.min(1),
			context: z.string().optional(),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const p = params as { questions: AskQuestion[]; context?: unknown };
			// A button is the whole of what Telegram shows, so an option nobody explained is refused
			// before anything reaches the chat or the terminal, with the reason spelled out: an agent
			// told only "invalid" writes the same lazy list again.
			const where = (question: AskQuestion) =>
				question.id.trim().length > 0 ? `question "${question.id.trim()}"` : "the question";
			const unexplained = p.questions.flatMap((question) => {
				const naked = question.options
					.map((option, index) => ({ option, index }))
					.filter(({ option }) => (option.description ?? "").trim().length === 0)
					.map(({ option, index }) =>
						option.label.trim().length > 0 ? `"${option.label.trim()}"` : `option ${index + 1}`,
					);
				if (naked.length === 0) return [];
				return [`${where(question)} offers ${naked.join(", ")} with no description`];
			});
			// An option reads on Telegram as the user's own reply, so "I" and "you" name nobody.
			const voiced = p.questions.flatMap((question) => {
				const found = voicedOptions(question.options);
				if (found.length === 0) return [];
				return [`${where(question)} says ${found.join(", ")}`];
			});
			if (unexplained.length > 0 || voiced.length > 0) {
				const reasons: string[] = [];
				if (unexplained.length > 0) {
					reasons.push(
						"A description is the line the user reads under the button, and on Telegram the label alone is what arrives, so an undescribed option is a choice the user cannot judge and may tap by mistake. Write one line per option saying what choosing it does or costs, and name what the option gives up rather than repeating the label.",
					);
				}
				if (voiced.length > 0) {
					reasons.push(
						`The user taps an option as their own reply, so I, me, you, your, we or us in it could mean the agent or the user. ${nameTheActor(config?.userName ?? null)}`,
					);
				}
				return {
					content: [
						{
							type: "text" as const,
							text: `Error: nothing was asked because ${[...unexplained, ...voiced].join(", and ")}. ${reasons.join(" ")} Then call ask again with the whole list.`,
						},
					],
					isError: true,
				};
			}
			const questions = p.questions as ExplainedQuestion[];
			const invoke = ctx.invokeTool;
			if (invoke === undefined) throw new Error("Ask tool requires interactive mode");
			const context = typeof p.context === "string" ? p.context.trim() : "";
			const nativeParams = { html: askFormHtml(questions, context) };
			if (config === null) return await invoke(nativeParams, { signal, onUpdate });

			askSequence += 1;
			const remote = Promise.withResolvers<AskResult[]>();
			const ask: PendingAsk = {
				askId: `${sessionTag}-${askSequence.toString(36)}`,
				ctx,
				context,
				questions,
				index: 0,
				messageId: null,
				renders: 0,
				outcome: "No longer open",
				selected: questions.map(() => new Set<string>()),
				custom: questions.map(() => undefined),
				finish: remote.resolve,
			};
			pendingAsk = ask;
			// The terminal shows the question at once, while the card goes out as soon as Telegram takes it.
			detach(() => presentQuestion(ask, false), "question card");
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);

			const abortLocal = new AbortController();
			const localSignal = signal === undefined ? abortLocal.signal : AbortSignal.any([signal, abortLocal.signal]);
			const local = invoke(nativeParams, { signal: localSignal, onUpdate }).then((value) => ({
				kind: "local" as const,
				value,
			}));
			void local.catch(() => undefined);
			const answered = remote.promise.then((results) => ({ kind: "remote" as const, results }));

			try {
				const winner = await Promise.race([local, answered]);
				if (winner.kind === "local") {
					ask.outcome = "Answered at the terminal";
					detach(() => settleAskMessage(ask, ask.messageId, `${ask.outcome}.`, ask.outcome), "terminal-answer edit");
					return winner.value;
				}

				abortLocal.abort();
				// Restate question and context: the transcript is their only record now.
				const lines: string[] = [];
				if (context.length > 0) lines.push(`Context given: ${context}`);
				for (const result of winner.results) {
					const chosen = result.selectedOptions.join(", ") || (result.customInput ?? "no answer");
					lines.push(`${result.question}\n  answered: ${chosen}`);
				}
				lines.push("(answered from Telegram)");
				return {
					content: [{ type: "text", text: lines.join("\n\n") }],
					details: winner.results.length === 1 ? winner.results[0] : { results: winner.results },
				};
			} catch (error) {
				const aborted = error instanceof Error && /cancel|abort/iu.test(error.message);
				if (aborted) ask.outcome = "Cancelled at the terminal";
				const closed = ask.messageId;
				detach(() => settleAskMessage(ask, closed, `${ask.outcome}.`, ask.outcome), "cancelled question close");
				throw error;
			} finally {
				if (pendingAsk === ask) pendingAsk = null;
				// The record still says "waiting on a question" until this runs, which would send
				// the next plain message to a session that is no longer asking anything.
				noteState();
			}
		},
	});

	/**
	 * The sessions a ballot may rank, every one the tally counts as live but this session, shuffled because order
	 * sways a model's vote.
	 */
	function ballotCandidates(): Array<{ id: string; record: SessionRecord }> {
		const others = allRecords().filter(
			({ id, record }) => id !== sessionId && Date.now() - record.heartbeat <= LOCK_STALE_MS,
		);
		for (let i = others.length - 1; i > 0; i--) {
			const j = randomInt(i + 1);
			[others[i], others[j]] = [others[j] as (typeof others)[number], others[i] as (typeof others)[number]];
		}
		return others;
	}

	function candidatesText(candidates: ReadonlyArray<{ record: SessionRecord }>): string {
		if (candidates.length === 0) return "No other omp session is live, so there is nothing to rank.";
		const lines = candidates.map(({ record }) => {
			const said = record.summary.length > 0 ? ` \u2014 last: ${record.summary}` : "";
			return `${badgeOf(record)} \u2014 tag ${record.tag} \u2014 ${record.state}${said}`;
		});
		return `Live sessions to rank, in random order:\n${lines.join("\n")}`;
	}

	/**
	 * Resolves the rankings an agent passed into a ballot of live session ids. `required` refuses a missing ranking
	 * while another session is live, and a ranking left out otherwise keeps what this session last cast. A ballot of
	 * `null` means no other session is live, so nothing is stored.
	 */
	function castBallot(
		focus: unknown,
		resources: unknown,
		required: boolean,
	): { ballot: Ballot | null } | { refusal: string } {
		const candidates = ballotCandidates();
		if (candidates.length === 0) return { ballot: null };
		const liveIds = new Set(candidates.map(({ id }) => id));
		const ended = allRecords().filter(({ id }) => id !== sessionId && !liveIds.has(id));
		const faults: string[] = [];
		const resolveRanking = (name: "focus" | "resources", value: unknown): string[] | null => {
			if (value === undefined) {
				if (required) faults.push(`\`${name}\` is missing`);
				return null;
			}
			if (!Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== "string")) {
				faults.push(`\`${name}\` is not a list naming at least one session`);
				return null;
			}
			const ids: string[] = [];
			for (const entry of value as string[]) {
				const needle = entry.trim();
				const byId = /^[0-9a-f-]{8,36}$/u.test(needle.toLowerCase());
				const names = ({ id, record }: { id: string; record: SessionRecord }): boolean =>
					(record.emoji.length > 0 && record.emoji === needle) ||
					record.tag === needle ||
					(byId && id.toLowerCase().startsWith(needle.toLowerCase()));
				const prefix = byId ? candidates.filter(({ id }) => id.toLowerCase().startsWith(needle.toLowerCase())) : [];
				const hit =
					candidates.find(({ record }) => record.emoji.length > 0 && record.emoji === needle) ??
					candidates.find(({ record }) => record.tag === needle) ??
					(prefix.length === 1 ? prefix[0] : undefined);
				if (hit === undefined && prefix.length > 1) {
					faults.push(`\`${name}\` names ${needle}, which several live sessions' ids start with`);
					continue;
				}
				// A session that ended after the agent read the list counts for nobody, as in the tally, so it is dropped.
				if (hit === undefined && ended.some(names)) continue;
				if (hit === undefined) {
					const own = needle === sessionTag || (badgeEmoji.length > 0 && needle === badgeEmoji);
					faults.push(`\`${name}\` names ${needle}, ${own ? "this session itself" : "no other live session"}`);
				} else if (ids.includes(hit.id)) {
					faults.push(`\`${name}\` names ${needle} twice`);
				} else {
					ids.push(hit.id);
				}
			}
			return ids;
		};
		const f = resolveRanking("focus", focus);
		const r = resolveRanking("resources", resources);
		if (faults.length > 0) {
			return { refusal: `${faults.join(", ")}. ${BALLOT_GUIDE}\n${candidatesText(candidates)}` };
		}
		const previous = ballotOf(readJsonFile(join(BALLOT_DIR, `${sessionId}.json`)));
		return {
			ballot: { focus: f ?? previous?.focus ?? [], resources: r ?? previous?.resources ?? [], at: Date.now() },
		};
	}

	registerTool({
		name: "notify_status",
		label: "Notify Status",
		description:
			"Record the turn-end Telegram notification, which is all the user sees when away from the terminal. Call it once, immediately before finishing a turn. `summary`: one or two plain sentences when no choice is attached, Markdown subset allowed, never naming this session by its code, tag or badge, which the head of every message already shows, so a summary that does is refused. Be proactive about what comes next: name the concrete next steps when some exist. `remaining` lists every piece of work left that this session would do itself, such as the next plan phase, a stacked pull request or a follow-up the turn named, each written as this session's own next action beginning with `Agent` in at most 60 characters, such as \"Agent runs the postgres tests\". On a turn end that waits on nothing each entry becomes one button with that label, which starts it in this session. An entry that does not begin with `Agent`, runs past 60 characters, names any session by code, tag or badge, this one included, or names the user is refused: work another session or an upstream owns is a wait, recorded with `session_graph` or `pr_watch`, and what the user does is a `question` or a red status. While the session waits on anything, a background job included, the entries offer nothing. A green status requires `remaining`, and `[]` says nothing at all remains, the only case in which Telegram offers to close the session. Never invent a next step just to have one to offer. When you believe the work is complete, weigh the follow-ups that fit what the turn was. After a bug fix, offer to hunt for surviving bugs of the same family, to complete the test coverage around the fix, and to run mutation testing to grade that coverage. After a feature, offer the related feature that naturally follows once this one is committed, a switch to a cleaner abstraction you found (a trait, generics, a blanket impl) before committing, a pass hunting for cleaner code, criterion benchmarks, or a strict review of the change as the repository's maintainer would run it. `urgency`: green when done and idle, orange when a reply is wanted, red when blocked on the user. " +
			`A green status also takes \`effect\`, the animation Telegram plays over the summary, chosen for how the turn went: ${EFFECT_GUIDE}. A green status without an effect, or any other status with one, is refused. ` +
			`${BALLOT_GUIDE} Pass both as \`focus\` and \`resources\`: while another session is live a status without them is refused, and \`priority_vote\` with no arguments lists the sessions to rank. ` +
			'Whenever any user action is wanted, also set `question` and 2 to 6 `options` drawn from those real next steps. Every option is an object with a short `label` naming the action and a one-line `description` of what choosing it does or costs, and at most one of `recommended`, `lukewarm` or `discouraged` to colour the button. The description is not optional: the button is the whole of what a phone shows, so an option with no description is refused and no status is recorded. Labels and descriptions name who acts, as in "Agent will rebase the branch" or "User will review the diff" with the user\'s name in place of User when it is known, and never I, me, you, your, we or us, because a tapped button starts the next turn as the user\'s own words and a pronoun there could mean either side, so such an option is refused too. Never use only a phase number or letter, such as `Start Phase 7`. Each description becomes its own section under the summary, and the buttons start the next turn with the most likely choice first. Omit `question` and `options` when there is genuinely nothing to ask, never pad with filler choices. A turn the user did not start sends a new message only when its status asks something new, turns red, or stops waiting on everything, and otherwise it silently edits the last status. A session already red that now needs something else from the user therefore sets `question`. An orange status asks for a reply, so it carries `question` or a choice of its own options, `remaining` entries not counting, and one with neither is refused. The notification must be answerable from a phone without terminal context, so the `summary` names the decision and says why it is needed now. The next steps are held to the same standard as the work: the option that finishes the work properly belongs in the list and carries `recommended`, effort is never a reason to demote it, and any option that leaves a known defect standing says so in its own description and is marked `lukewarm` or `discouraged`. Text the user is meant to copy, an issue body, a PR post, a patch, goes out through `notify_snippet` instead of riding in the summary.',
		approval: "read",
		strict: true,
		parameters: z.object({
			summary: z.string(),
			urgency: z.string(),
			effect: z.string().optional(),
			question: z.string().optional(),
			options: z
				.array(
					z.union([
						z.string(),
						z.object({
							label: z.string(),
							description: z.string().optional(),
							recommended: z.boolean().optional(),
							lukewarm: z.boolean().optional(),
							discouraged: z.boolean().optional(),
						}),
					]),
				)
				.optional(),
			focus: z.array(z.string()).optional(),
			resources: z.array(z.string()).optional(),
			remaining: z.array(z.string()).optional(),
		}),
		async execute(_toolCallId, params) {
			const p = params as {
				summary?: unknown;
				urgency?: unknown;
				effect?: unknown;
				question?: unknown;
				options?: unknown;
				focus?: unknown;
				resources?: unknown;
				remaining?: unknown;
			};
			const summary = typeof p.summary === "string" ? p.summary.trim() : "";
			const raw = typeof p.urgency === "string" ? p.urgency.trim().toLowerCase() : "";
			if (raw !== "red" && raw !== "orange" && raw !== "green") {
				return {
					content: [{ type: "text", text: `Error: urgency must be green, orange or red, not "${raw}"` }],
					isError: true,
				};
			}
			const urgency = raw;
			if (summary.length === 0) {
				return { content: [{ type: "text", text: "Error: summary must not be empty" }], isError: true };
			}
			const effect = parseEffect(urgency, p.effect);
			if ("refusal" in effect) {
				return {
					content: [
						{
							type: "text",
							text: `Error: nothing was recorded because ${effect.refusal}. Call notify_status again with the effect fixed.`,
						},
					],
					isError: true,
				};
			}
			const listed = parseRemaining(urgency, p.remaining);
			if ("refusal" in listed) {
				return {
					content: [
						{
							type: "text",
							text: `Error: nothing was recorded because ${listed.refusal}. Call notify_status again with \`remaining\` set.`,
						},
					],
					isError: true,
				};
			}
			const own = readSessionRecord(sessionId);
			const self: NamedSession = { code: own?.code ?? "", tag: sessionTag, emoji: badgeEmoji, own: true };
			if (mentions(summary, self)) {
				return {
					content: [
						{
							type: "text",
							text: "Error: nothing was recorded because the summary names this session by its code, tag or badge, which the head of every message already shows. Describe the work without naming the session. Call notify_status again with the summary rewritten.",
						},
					],
					isError: true,
				};
			}
			const sessions: NamedSession[] = [
				self,
				...otherLiveRecords().map((record) => ({
					code: record.code,
					tag: record.tag,
					emoji: record.emoji,
					own: false,
				})),
			];
			const unfit = remainingFaults(listed.remaining, config?.userName ?? null, sessions);
			if (unfit.length > 0) {
				return {
					content: [
						{
							type: "text",
							text: `Error: nothing was recorded because ${unfit.join(", and ")}. Each \`remaining\` entry becomes a button that starts it in this session, so it is written as this session's own next action, such as "Agent runs the postgres tests", and work that waits on someone else is not \`remaining\`. Call notify_status again with \`remaining\` rewritten.`,
						},
					],
					isError: true,
				};
			}
			const named = remainingOptions(listed.remaining);
			// A button is the whole of what a phone shows, so an option nobody explained is refused
			// outright: nothing is recorded, and the turn-end block asks for the list again. A list
			// that is merely degenerate, too short to be a choice or too long, still ships: the
			// summary and its question are answerable in plain words.
			const requested = Array.isArray(p.options) ? p.options : [];
			const parsed = requested.map(parseStatusOption);
			const unlabelled = parsed.filter((option) => option === null).length;
			const usable = parsed.filter((option): option is StatusOption => option !== null);
			const bare = usable.filter((option) => option.description === undefined).map((option) => `"${option.label}"`);
			// A tapped button starts the next turn as the user's own words, so "I" and "you" name nobody.
			const voiced = voicedOptions([...usable, ...named]);
			if (unlabelled > 0 || bare.length > 0 || voiced.length > 0) {
				const faults: string[] = [];
				if (unlabelled > 0) faults.push(`${unlabelled} of ${requested.length} carry no label`);
				if (bare.length > 0) faults.push(`${bare.join(", ")} carry no description`);
				if (voiced.length > 0) faults.push(`the options say ${voiced.join(", ")}`);
				const reasons = [
					"Every option is an object with a short label naming the action and a one-line description of what choosing it does or costs.",
				];
				if (voiced.length > 0) {
					reasons.push(
						`A tapped button starts the next turn as the user's own words, so I, me, you, your, we or us in it could mean the agent or the user. ${nameTheActor(config?.userName ?? null)}`,
					);
				}
				return {
					content: [
						{
							type: "text",
							text: `Error: nothing was recorded because ${faults.join(" and ")}. ${reasons.join(" ")} Call notify_status again with the whole list.`,
						},
					],
					isError: true,
				};
			}
			const choices = [...usable, ...named];
			if (named.length > 0 && choices.length > STATUS_OPTIONS_MAX) {
				return {
					content: [
						{
							type: "text",
							text: `Error: nothing was recorded because the options and the one per \`remaining\` entry make ${choices.length} options, more than the ${STATUS_OPTIONS_MAX} a status carries. Group the remaining work into fewer entries or drop options of your own.`,
						},
					],
					isError: true,
				};
			}
			const question = typeof p.question === "string" ? p.question.trim() : "";
			if (urgency === "orange" && question.length === 0 && usable.length < STATUS_OPTIONS_MIN) {
				return {
					content: [
						{
							type: "text",
							text: "Error: nothing was recorded because an orange status asks the user for a reply, and this one carries no `question` and no choice of options, so the user would see a reply wanted with nothing to answer. Set `question` to what the reply should settle, with 2 to 6 options when the answer is a choice. A report that wants nothing from the user is green, and one blocked on an action only the user can take is red.",
						},
					],
					isError: true,
				};
			}
			const cast = castBallot(p.focus, p.resources, true);
			if ("refusal" in cast) {
				return {
					content: [{ type: "text", text: `Error: nothing was recorded because ${cast.refusal}` }],
					isError: true,
				};
			}
			if (cast.ballot !== null && registered) writePrivateJson(BALLOT_DIR, `${sessionId}.json`, cast.ballot);
			const offered =
				choices.length >= STATUS_OPTIONS_MIN || named.length > 0 ? choices.slice(0, STATUS_OPTIONS_MAX) : [];
			const notes: string[] = [];
			if (offered.length > 0 && choices.length > offered.length) {
				notes.push(`only the first ${STATUS_OPTIONS_MAX} options were kept`);
			}
			if (requested.length > 0 && offered.length === 0) {
				notes.push(
					`fewer than ${STATUS_OPTIONS_MIN} options are not a choice, so the summary went out without buttons`,
				);
			}
			const clipped = summary.length > SUMMARY_MAX;
			turnSummary = {
				text: clip(summary, SUMMARY_MAX),
				urgency,
				effect: effect.effect,
				question: question.length > 0 ? question : undefined,
				options: usable.length > 0 ? usable.slice(0, STATUS_OPTIONS_MAX) : undefined,
				remaining: listed.remaining,
			};
			const told = [`Status recorded (${urgency}${offered.length > 0 ? ", with choices" : ""}).`];
			if (clipped) told.push(`The summary was truncated to ${SUMMARY_MAX} characters, write a shorter one.`);
			if (notes.length > 0) told.push(`${notes.join(", and ")}.`);
			const outage = outageNote();
			if (outage !== "") told.push(`${outage.trim()} This status goes out once it does.`);
			return {
				content: [{ type: "text", text: told.join(" ") }],
				details: {
					urgency,
					options: offered.map((option) => option.label),
					truncated: clipped,
					droppedOptions: choices.length - offered.length,
				},
			};
		},
	});

	registerTool({
		name: "priority_vote",
		label: "Priority Vote",
		description: `${BALLOT_GUIDE} With no arguments it lists the live sessions to rank, each with its state and last summary, in an order shuffled per call. Every turn end already casts both rankings through \`notify_status\`. Call this in the middle of a long turn when the picture changes, say a session starts waiting on the user or a long build starts, passing either ranking or both. The poller tallies every live session's ballot with a modified Borda count. The focus order sorts \`/status\`, \`/fleet\` and the pinned board and marks the winner's tmux window, and the resource order sets each session's CPU weight. Windows the user marked as priority outrank every vote.`,
		approval: "read",
		parameters: z.object({
			focus: z.array(z.string()).optional(),
			resources: z.array(z.string()).optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const p = params as { focus?: unknown; resources?: unknown };
			if (p.focus === undefined && p.resources === undefined) {
				return { content: [{ type: "text" as const, text: `${BALLOT_GUIDE}\n${candidatesText(ballotCandidates())}` }] };
			}
			await followSession(ctx);
			if (!registered) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Another omp process holds this session's id until this session saves a turn, so its ballot would count for that process. Try again after this turn.",
						},
					],
					isError: true,
				};
			}
			const cast = castBallot(p.focus, p.resources, false);
			if ("refusal" in cast) {
				return {
					content: [{ type: "text" as const, text: `Nothing was cast because ${cast.refusal}` }],
					isError: true,
				};
			}
			if (cast.ballot === null) {
				return {
					content: [{ type: "text" as const, text: "No other omp session is live, so there is nothing to rank." }],
				};
			}
			writePrivateJson(BALLOT_DIR, `${sessionId}.json`, cast.ballot);
			return {
				content: [
					{
						type: "text" as const,
						text: `Ballot cast, ranking ${cast.ballot.focus.length} sessions for focus and ${cast.ballot.resources.length} for resources. The poller applies it within ${PRIORITY_TICK_MS / 1000} seconds.`,
					},
				],
				details: { focus: cast.ballot.focus, resources: cast.ballot.resources },
			};
		},
	});

	registerTool({
		name: "session_badge",
		label: "Session Badge",
		description:
			"Name this session in Telegram, where every running session competes for the same chat, and in tmux, where the session name heads its window label. `emoji` is one emoji depicting the work as closely as a single glyph can: a rat for a rat's metabolism, a lock for an auth bug, a broom for a cleanup. `code` is 1 to 6 capital letters or digits naming the phase or the key aspect of the work at a glance: the plan phase, issue or pull request when the work has one (R89, PR311, ISS42), else one word cut to its first syllable or leading consonants (FREEZE, CHAIN, FLBK), never the repository name. tmux shows only about a dozen characters of each window label, so the code is what tells this session apart there. `label` is up to 60 characters naming the work, its distinctive words first, never the repository or folder name, which Telegram already shows. The omp session is renamed to `emoji CODE: label`, so tmux and the terminal title show the same badge. Call it as soon as the task is clear, and again when the work becomes something else. The emoji and the code must each be unique among live sessions: one already in use is refused, along with the list of what is taken, so choose the next-best rather than a near-duplicate. A palette emoji is assigned at startup and describes nothing, so leaving it in place is the one wrong answer.",
		approval: "read",
		parameters: z.object({
			emoji: z.string().optional(),
			code: z.string().optional(),
			label: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const p = params as { emoji?: unknown; code?: unknown; label?: unknown };
			const wanted = typeof p.emoji === "string" ? p.emoji.trim() : "";
			const code = typeof p.code === "string" ? p.code.trim().toUpperCase() : null;
			const label = typeof p.label === "string" ? clip(p.label.trim(), 60) : null;
			const refuse = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: { badge: badge(ctx), applied: false },
			});
			if (wanted.length > 0 && !isBadgeEmoji(wanted)) {
				return refuse(
					`"${wanted}" is not a single emoji, so the badge is unchanged. Pass one emoji that depicts the work.`,
				);
			}
			if (code !== null && code.length > 0 && !BADGE_CODE.test(code)) {
				return refuse(
					`"${code}" is not 1 to 6 capital letters or digits, so the badge is unchanged. Pass one short code naming the phase or the key aspect, such as R89, PR311 or FREEZE.`,
				);
			}
			const before = { emoji: badgeEmoji, chosen: badgeChosen, label: badgeOverride, code: badgeCode };
			const claimed = await withBadgeClaim(
				(): { what: "emoji" | "code"; holder: SessionRecord } | null => {
					const rival = wanted.length === 0 ? undefined : badgesInUse().get(wanted);
					if (rival !== undefined) return { what: "emoji", holder: rival };
					const codeRival = code === null || code.length === 0 ? undefined : codesInUse().get(code);
					if (codeRival !== undefined) return { what: "code", holder: codeRival };
					if (wanted.length > 0) {
						badgeEmoji = wanted;
						badgeChosen = true;
					}
					if (code !== null) badgeCode = code;
					if (label !== null) badgeOverride = label;
					writeSessionRecord(ctx);
					return null;
				},
				() => {
					badgeEmoji = before.emoji;
					badgeChosen = before.chosen;
					badgeOverride = before.label;
					badgeCode = before.code;
					writeSessionRecord(ctx);
				},
			);
			if (!claimed.ok) {
				return refuse("Another session is claiming a badge right now, so nothing changed. Call this again.");
			}
			if (claimed.value?.what === "emoji") {
				const taken = [...badgesInUse().keys()].join(" ");
				return refuse(
					`${wanted} is already in use by ${badgeOf(claimed.value.holder)}, so the badge is unchanged. In use: ${taken}. Pick another emoji that depicts this work.`,
				);
			}
			if (claimed.value?.what === "code") {
				const taken = [...codesInUse().keys()].sort().join(" ");
				return refuse(
					`${code} is already in use by ${badgeOf(claimed.value.holder)}, so the badge is unchanged. In use: ${taken}. Pick another code that names this work.`,
				);
			}
			await syncSessionName(ctx, label ?? "");
			return {
				content: [{ type: "text", text: `Badge is now: ${badge(ctx)}` }],
				details: { badge: badge(ctx), applied: true },
			};
		},
	});

	/**
	 * omp shows the session name in the tmux pane title, the terminal title and its resume list, so
	 * a chosen badge renames the session to match Telegram. omp marks an extension's rename as the
	 * user's, which keeps its auto-titler from writing over it.
	 */
	async function syncSessionName(ctx: ExtensionContext, label: string): Promise<void> {
		if (!badgeChosen) return;
		const current = ctx.sessionManager.getSessionName() ?? "";
		const wanted = badgedSessionName(badgeEmoji, badgeCode, label, current);
		if (wanted.length === 0 || wanted === current) return;
		try {
			await pi.setSessionName(wanted);
		} catch (error) {
			pi.logger.warn("notify-telegram: could not rename the omp session after its badge", {
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		writeSessionRecord(ctx);
	}

	/**
	 * The startup badge comes from a fixed palette and says nothing about the work, and only the
	 * model knows what the work is. The request rides the turn as hidden context and stops the
	 * moment an emoji and a code are chosen: a session that complies never sees it twice, one that
	 * ignores it is asked again next turn.
	 */
	pi.on("before_agent_start", async () => {
		if (config === null || (badgeChosen && badgeCode.length > 0)) return undefined;
		const emojis = [...badgesInUse().keys()].join(" ");
		const codes = [...codesInUse().keys()].sort().join(" ");
		const codeAsk =
			"`code` is 1 to 6 capital letters or digits naming the phase or the key aspect of the work (R89, PR311, FREEZE). It opens the tmux window label, where only about a dozen characters show, so it is what tells this session apart there.";
		const held = [
			...(emojis.length === 0 || badgeChosen
				? []
				: [`Emoji held by other live sessions and therefore refused: ${emojis}.`]),
			...(codes.length === 0 ? [] : [`Codes held by other live sessions and therefore refused: ${codes}.`]),
		].join(" ");
		const standing = badgeChosen
			? `This session's badge ${badgeEmoji} has no code. Call session_badge with a code for this task. ${codeAsk}`
			: `${
					badgeEmoji.length === 0
						? "This session carries no emoji in Telegram: every placeholder is already held by another session."
						: `This session shows ${badgeEmoji} in Telegram, a placeholder from a fixed palette that describes nothing.`
				} Call session_badge with an emoji that depicts this task as closely as one glyph can, a code, and a short label naming it, so its notifications and its tmux window are recognisable among the other sessions. ${codeAsk}`;
		return {
			message: {
				customType: "telegram-badge",
				display: false,
				content: held.length === 0 ? standing : `${standing} ${held}`,
			},
		};
	});

	/**
	 * A conductor's role and a member's tasks ride the system prompt, which omp rebuilds every turn, so compaction and
	 * resume keep them.
	 */
	pi.on("before_agent_start", async (event) => {
		const tasks = listTasks(TASKS_DIR);
		const conducted = tasks.find((task) => task.conductor === sessionId);
		const joined = tasks.filter((task) => task.members.some((member) => member.session === sessionId));
		const sections = [
			...(conducted === undefined ? [] : [conductorRole(conducted)]),
			...(joined.length === 0
				? []
				: [
						memberRole(
							joined.map((task) => {
								const record = readSessionRecord(task.conductor);
								return {
									name: task.name,
									conductor: record === null ? task.conductor : `${badgeOf(record)} (tag ${record.tag})`,
								};
							}),
						),
					]),
		];
		if (sections.length === 0) return undefined;
		return { systemPrompt: [...event.systemPrompt, ...sections] };
	});

	// ------------------------------------------------------------------ dependency graph

	const launchSpec: LaunchSpec = { argv: resumeArgs(process.argv.slice(2)), tmuxSession: "", tmuxWindow: null };

	/** Where this pane sits, re-read on every heartbeat because windows move between tabs. */
	async function readTmuxPlace(): Promise<void> {
		if (process.env.TMUX === undefined) return;
		const pane = process.env.TMUX_PANE;
		const shown = await run("tmux", [
			"display-message",
			"-p",
			...(pane === undefined ? [] : ["-t", pane]),
			"#{session_name}\t#{window_index}",
		]);
		if (!shown.ok) return;
		const [name = "", index = ""] = shown.stdout.split("\t");
		launchSpec.tmuxSession = name;
		launchSpec.tmuxWindow = /^\d+$/u.test(index) ? Number(index) : null;
	}

	/** A tab as `session:window`, the way restart notices name it, or nothing when the place is unknown. */
	function tabOf(place: { tmuxSession: string; tmuxWindow: number | null } | undefined): string {
		if (place === undefined || place.tmuxSession === "" || place.tmuxWindow === null) return "";
		return `${place.tmuxSession}:${place.tmuxWindow}`;
	}

	/** ` in tmux `session:window``, or nothing when the tab is unknown. */
	function inTab(tab: string): string {
		return tab === "" ? "" : ` in tmux \`${tab}\``;
	}

	let lastGraphPoll = 0;
	let lastGraphPrune = 0;
	let graphPollInFlight = false;
	let lastWatchPoll = 0;
	let lastWatchPrune = 0;
	let watchPollInFlight = false;
	let openingPollInFlight = false;
	let lastReleasePoll = 0;
	let releasePollInFlight = false;
	let workflowPollInFlight = false;
	/** The release check or release card step running now, so the next one waits for it. */
	let updateWork: Promise<void> | null = null;
	let lastPriorityTick = 0;
	let lastOverlapCheck = 0;
	/** The tally and its effects while they run, so a tick never starts a second one and shutdown can wait for it. */
	let priorityWork: Promise<void> | null = null;

	function isLiveSession(id: string): boolean {
		if (id === sessionId) return sessionAlive;
		const record = readSessionRecord(id);
		return record !== null && Date.now() - record.heartbeat <= LOCK_STALE_MS;
	}

	/** Another session wrote this, so it answers no question and fires no `input`. */
	function deliverAgentMessage(message: AgentMessage): void {
		if (!turnActive && queuedTrigger !== "user") queuedTrigger = "agent";
		chainHop = Math.max(chainHop, message.hop);
		deliveredHops.set(message.id, message.hop);
		if (deliveredHops.size > AGENT_HOPS_KEPT) deliveredHops.delete(deliveredHops.keys().next().value as string);
		pi.sendMessage(
			{
				customType: AGENT_MESSAGE_TYPE,
				content: agentMessageText(message),
				display: true,
				attribution: "agent",
				details: { id: message.id, hop: message.hop, replyTo: message.replyTo, from: message.from },
			},
			{ deliverAs: "aside", triggerTurn: true },
		);
	}

	/** Writes this session's node, the only file this session writes in `nodes/`, refreshing its identity. */
	function saveOwnNode(ctx: ExtensionContext, change: (node: LedgerNode) => void = () => {}): LedgerNode {
		const id = sessionId;
		const now = Date.now();
		const node: LedgerNode = readNode(id) ?? {
			session: id,
			label: taskName(ctx),
			emoji: "",
			tag: "",
			cwd: ctx.cwd,
			status: "working",
			note: "",
			edges: [],
			createdAt: now,
			updatedAt: now,
		};
		change(node);
		if (badgeOverride.length > 0) node.label = workNameOf(badgeCode, badgeOverride, "");
		node.emoji = badgeEmoji;
		node.tag = sessionTag;
		node.cwd = ctx.cwd;
		node.launch = launchSpec;
		node.updatedAt = now;
		writePrivateJson(NODES_DIR, `${id}.json`, node);
		return node;
	}

	function syncOwnNode(ctx: ExtensionContext): void {
		if (!registered) return;
		const node = readNode(sessionId);
		if (node === null) return;
		const relabel = badgeOverride.length > 0 && node.label !== workNameOf(badgeCode, badgeOverride, "");
		const moved =
			node.launch?.tmuxSession !== launchSpec.tmuxSession || node.launch?.tmuxWindow !== launchSpec.tmuxWindow;
		if (relabel || moved || node.emoji !== badgeEmoji || node.tag !== sessionTag || node.cwd !== ctx.cwd) {
			saveOwnNode(ctx);
		}
	}

	/** Ledger nodes, unclaimed launches, and edge ends that only the live registry knows. */
	function graphSnapshot(): { nodes: LedgerNode[]; prs: Map<string, PrRecord> } {
		const now = Date.now();
		const nodes = [...allNodes(), ...allLaunches().map((launch) => launchNode(launch, now))];
		const prs = new Map<string, PrRecord>();
		for (const node of nodes) {
			const pr = readPr(node.session);
			if (pr === null) continue;
			prs.set(node.session, pr);
			node.updatedAt = Math.max(node.updatedAt, pr.changedAt);
		}
		const known = new Set(nodes.map((node) => node.session));
		for (const edge of nodes.flatMap((node) => node.edges)) {
			for (const end of [edge.from, edge.to]) {
				if (known.has(end)) continue;
				known.add(end);
				const record = readSessionRecord(end);
				if (record === null) continue;
				nodes.push({
					session: end,
					label: record.label.length > 0 ? record.label : record.name,
					emoji: record.emoji,
					tag: record.tag,
					cwd: record.cwd,
					status: "working",
					note: "",
					edges: [],
					createdAt: now,
					updatedAt: now,
				});
			}
		}
		return { nodes, prs };
	}

	/**
	 * What wakes this session later besides a background job, each named for its turn-end line. These are the
	 * unfinished sessions it waits on, the pull requests it watches and its launch cards still open to a tap.
	 */
	function pendingWaits(): string[] {
		const waits: string[] = [];
		const { nodes, prs } = graphSnapshot();
		const byId = new Map(nodes.map((node) => [node.session, node]));
		for (const id of blockersOf(nodes, sessionId)) {
			const target = byId.get(id);
			if (target !== undefined && !isFinished(displayedStatus(target, prs.get(id)))) waits.push(nodeTitle(target));
		}
		const watches = join(WATCH_DIR, sessionId);
		for (const entry of listJson(watches)) {
			const watch = prWatchOf(readJsonFile(join(watches, entry)));
			if (watch !== null && !watch.ended) waits.push(`${watch.owner}/${watch.name}#${watch.number}`);
		}
		const openings = join(OPENING_WATCH_DIR, sessionId);
		for (const entry of listJson(openings)) {
			const watch = openingWatchOf(readJsonFile(join(openings, entry)));
			if (watch !== null) waits.push(`a new pull request on ${watch.owner}/${watch.name}`);
		}
		const releases = join(RELEASE_WATCH_DIR, sessionId);
		for (const entry of listJson(releases)) {
			const watch = releaseWatchOf(readJsonFile(join(releases, entry)));
			if (watch !== null) waits.push(`the next ${watch.package} release`);
		}
		for (const request of allRequests()) {
			const waiting =
				request.kind !== "launch"
					? ["pending", "armed", "running", "failed"].includes(request.state)
					: WAITED_LAUNCH_STATES.includes(request.state);
			if (request.requester === sessionId && waiting) {
				waits.push(
					request.kind === "session"
						? `the fresh session card for ${request.title}`
						: isApproval(request)
							? `${request.kind} approval for ${request.kind === "decision" ? request.question : request.kind === "commit" ? request.worktree : request.url}`
							: `the ${request.kind === "pr" ? "PR" : request.kind === "push" ? "push" : "launch"} card for ${request.owner}/${request.name}`,
				);
			}
		}
		return [...new Set(waits)];
	}

	/** Leaves the pane's sleep to the idle re-check, which wakes the session once these waits have all ended. */
	function park(state: PaneState, waits: string[]): void {
		parkedWaits = state === "upstream" ? waits : [];
		parkedCheckedAt = Date.now();
	}

	/**
	 * Wakes an idle session once nothing its pane sleeps on is pending. Most waits end with a wake of their own,
	 * and any turn start forgets the parked list, so this wake comes only for the ones that end silently.
	 */
	function recheckParkedWaits(): void {
		if (parkedWaits.length === 0 || turnActive || waitingOnJob || !registered || !sessionAlive) return;
		if (sessionCtx === null || !sessionCtx.isIdle() || Date.now() - parkedCheckedAt < WAIT_RECHECK_MS) return;
		parkedCheckedAt = Date.now();
		if (pendingWaits().length > 0) return;
		const ended = parkedWaits;
		parkedWaits = [];
		if (!turnActive && queuedTrigger === null) queuedTrigger = "automatic";
		pi.sendMessage(
			{
				customType: DEPENDENCY_MESSAGE_TYPE,
				content: `Automatic dependency update, written by no one: nothing this session waited on is pending any more (${namesList(ended)}). Act on what changed, then end the turn with notify_status. This is a status update, not a message, so there is no one to reply to.`,
				display: true,
				details: { kind: "waits-ended", waits: ended },
			},
			{ deliverAs: "aside", triggerTurn: true },
		);
	}

	/** A badge or tag of a live session, or an id prefix of any live session or graph node, when unambiguous. */
	function resolveSession(to: string): string | null {
		const live = allRecords().filter(({ record }) => routable(record));
		const byBadge =
			live.find(({ record }) => record.emoji.length > 0 && record.emoji === to) ??
			live.find(({ record }) => record.tag === to);
		if (byBadge !== undefined) return byBadge.id;
		const needle = to.toLowerCase();
		if (!/^[0-9a-f-]{8,36}$/u.test(needle)) return null;
		const ids = new Set([...live.map(({ id }) => id), ...allNodes().map((node) => node.session)]);
		const matches = [...ids].filter((id) => id.toLowerCase().startsWith(needle));
		return matches.length === 1 ? (matches[0] as string) : null;
	}

	function listPending(id: string): { items: Array<{ file: string; item: PendingItem }>; bad: string[] } {
		const dir = join(PENDING_DIR, id);
		const items: Array<{ file: string; item: PendingItem }> = [];
		const bad: string[] = [];
		// The sort by time is stable, so names decide between items of the same millisecond.
		for (const entry of listJson(dir).sort()) {
			if (entry === "card.json" || entry === "resuming.json") continue;
			const file = join(dir, entry);
			const item = pendingItemOf(readJsonFile(file));
			if (item === null) bad.push(file);
			else items.push({ file, item });
		}
		items.sort((a, b) => a.item.at - b.item.at);
		return { items, bad };
	}

	function titleOf(id: string): string {
		const node = readNode(id);
		return node === null ? id.slice(0, 8) : nodeTitle(node);
	}

	function updates(count: number): string {
		return count === 1 ? "1 update" : `${count} updates`;
	}

	/** Sends an outcome of `source` to every session with an `upstream` or `waits-on` edge to it. */
	function emitOutcome(source: GraphNode, outcome: Outcome, link: string | undefined): number {
		const { nodes } = graphSnapshot();
		const edges = nodes.flatMap((node) => node.edges);
		const dependents = dependentsOf(nodes, source.session).filter((id) => id !== source.session && isStateToken(id));
		for (const dependent of dependents) {
			const edge = edges.find((e) => e.from === dependent && e.to === source.session && e.type === "upstream")
				? "upstream"
				: "waits-on";
			const item: PendingItem = {
				kind: "outcome",
				at: Date.now(),
				outcome,
				source: source.session,
				title: nodeTitle(source),
				place: nodePlace(source),
				edge,
				link,
				note: source.note.length > 0 ? source.note : undefined,
			};
			writePrivateJson(join(PENDING_DIR, dependent), `o-${source.session}-${outcome}.json`, item);
			if (!isLiveSession(dependent)) detach(() => raiseResumeCard(dependent), "resume card");
		}
		return dependents.length;
	}

	/** Delivers what was held for this session, in the order it happened. */
	function drainPending(): void {
		if (sessionCtx === null || config === null || !sessionAlive || !registered) return;
		if (crashNote !== null) {
			const content = crashNote;
			crashNote = null;
			recoveryTurn = true;
			pi.sendMessage(
				{ customType: CRASH_MESSAGE_TYPE, content, display: true },
				{ deliverAs: "aside", triggerTurn: true },
			);
		}
		const id = sessionId;
		if (!existsSync(join(PENDING_DIR, id))) return;
		const { items, bad } = listPending(id);
		for (const file of bad) {
			rmSync(file, { force: true });
			pi.logger.warn("notify-telegram: discarded a malformed pending item", { file });
		}
		const wake = { deliverAs: "aside", triggerTurn: true } as const;
		// News nobody waits on joins a running turn or waits for the next one, unless the user resumed the
		// session from its card to have what was held read.
		const news =
			!sessionCtx.isIdle() || existsSync(join(PENDING_DIR, id, "resuming.json"))
				? wake
				: ({ deliverAs: "nextTurn", triggerTurn: false } as const);
		// Leads wait out a running step and then arrive together, one aside per task and session they concern.
		const due = stepRunning ? items.filter(({ item }) => item.kind !== "lead") : items;
		const leads: Array<Extract<PendingItem, { kind: "lead" }>> = [];
		for (const { file, item } of due) {
			rmSync(file, { force: true });
			if (item.kind === "message") {
				deliverAgentMessage(item.message);
				continue;
			}
			// Back through the inbox, so it reaches the agent exactly as if it had arrived now.
			if (item.kind === "inbox") {
				deliver(id, item.updateId, item.entry);
				continue;
			}
			// A launch outcome is a status update, so it is written by no one and answers to no one.
			if (item.kind === "launch") {
				const request = readRequest(item.requestId);
				const delivery =
					request !== null && (isApproval(request) || request.kind === "push" || request.kind === "pr") ? wake : news;
				if (delivery.triggerTurn && !turnActive && queuedTrigger === null) queuedTrigger = "automatic";
				pi.sendMessage(
					{ customType: DEPENDENCY_MESSAGE_TYPE, content: launchText(item), display: true, details: item },
					delivery,
				);
				continue;
			}
			// A grant is worth reading only while its reservation holds, which a resumed session has long outlived.
			if (item.kind === "lease") {
				const reserveMs = config.leases.reserveMs;
				if (Date.now() - item.at > reserveMs) continue;
				if (!turnActive && queuedTrigger === null) queuedTrigger = "automatic";
				pi.sendMessage(
					{
						customType: DEPENDENCY_MESSAGE_TYPE,
						content: `Automatic resource-lease update, written by no one: lease ${item.lease} for \`${clip(item.command, 200)}\` is granted. Its slot is reserved for this session for ${duration(reserveMs)}, and the next heavy command this session runs takes it, so run the command again now if it is still needed. This is a status update, not a message, so there is no one to reply to.`,
						display: true,
						details: item,
					},
					wake,
				);
				continue;
			}
			if (item.kind === "lead") {
				leads.push(item);
				continue;
			}
			// A PR-watch event is a status update, so it is written by no one and answers to no one. The watcher acts on
			// every one of them, a green check included, so each starts a turn.
			if (item.kind === "pr") {
				if (!turnActive && queuedTrigger === null) queuedTrigger = "automatic";
				pi.sendMessage(
					{ customType: DEPENDENCY_MESSAGE_TYPE, content: prText(item), display: true, details: item },
					wake,
				);
				continue;
			}
			// A subscription is the session's own wait, so its one report starts a turn.
			if (item.kind === "release" || item.kind === "opened") {
				if (!turnActive && queuedTrigger === null) queuedTrigger = "automatic";
				pi.sendMessage(
					{ customType: DEPENDENCY_MESSAGE_TYPE, content: subscriptionText(item), display: true, details: item },
					wake,
				);
				continue;
			}
			// An upstream parent waits for its child's fix to end, so the push and the opened pull request on the way
			// are news to it. A waits-on dependent acts on every outcome.
			const progress = item.edge === "upstream" && (item.outcome === "pushed" || item.outcome === "pr-opened");
			if ((!progress || news.triggerTurn) && !turnActive && queuedTrigger === null) queuedTrigger = "automatic";
			pi.sendMessage(
				{ customType: DEPENDENCY_MESSAGE_TYPE, content: outcomeText(item), display: true, details: item },
				progress ? news : wake,
			);
		}
		const grouped = new Map<string, typeof leads>();
		for (const lead of leads) {
			const key = `${lead.about ?? ""}\u0000${lead.task}`;
			const group = grouped.get(key);
			if (group === undefined) grouped.set(key, [lead]);
			else group.push(lead);
		}
		// News about tasks as a whole comes first, then each session's in focus order.
		const { points, marked } =
			leads.length > 0 ? readTally("points") : { points: new Map<string, number>(), marked: new Set<string>() };
		const focus = byPriority(points, marked, () => 0);
		const groups = [...grouped.values()].map((group) => ({
			about: (group[0] as (typeof leads)[number]).about ?? "",
			group,
		}));
		groups.sort((x, y) => Number(x.about !== "") - Number(y.about !== "") || focus(x.about, y.about));
		for (const { about, group } of groups) {
			const { task } = group[0] as (typeof leads)[number];
			if (!turnActive && queuedTrigger === null) queuedTrigger = "automatic";
			pi.sendMessage(
				{
					customType: DEPENDENCY_MESSAGE_TYPE,
					content: `Automatic conductor update for the task "${task}", written by no one: ${group.map((lead) => lead.text).join("\n\n")} This is a status update, not a message, so there is no one to reply to.`,
					display: true,
					details: { kind: "lead", about, leads: group },
				},
				{ deliverAs: "aside", triggerTurn: true },
			);
		}
		const resumedByTap = readResumingAt(id) > 0;
		removeStatePath(join(PENDING_DIR, id), "resuming.json");
		const delivered = due.filter(({ item }) => item.kind !== "lease").length;
		if (delivered > 0) {
			const text = `\u2705 Delivered ${updates(delivered)} to **${titleOf(id)}**${inTab(tabOf(launchSpec))}.`;
			const keyboard = resumedByTap ? chosenKeyboard(["Resume"]) : closedKeyboard("Delivered");
			detach(() => settleResumeCard(id, text, keyboard, true), "resume card settle");
		}
	}

	function cardFile(id: string): string {
		return join(PENDING_DIR, id, "card.json");
	}

	function readCardId(id: string): number | null {
		const raw = readJsonFile(cardFile(id)) as { messageId?: unknown } | null;
		return typeof raw?.messageId === "number" ? raw.messageId : null;
	}

	/** A Resume tap whose window open is still running, so a second tap during a slow tmux opens no second window. */
	const resumeInFlight = new Set<string>();
	/** A Restore tap whose window open is still running, so a second tap during a slow tmux opens no second window. */
	const crashInFlight = new Set<string>();

	/** When a Resume tap last opened a window, so a second tap before the session is live opens none. */
	function readResumingAt(id: string): number {
		const raw = readJsonFile(join(PENDING_DIR, id, "resuming.json")) as { at?: unknown } | null;
		return typeof raw?.at === "number" ? raw.at : 0;
	}

	function resumeButtons(id: string, held: boolean): InlineButton[][] {
		const resume: InlineButton = { text: "Resume", callback_data: `r:${id}`, style: "success" };
		const no: InlineButton = { text: "No", callback_data: `n:${id}` };
		return [[resume, held ? deadButton("\u2713 Later") : { text: "Later", callback_data: `l:${id}` }, no]];
	}

	/** One card per ended session: the first held item sends it, later ones edit it. */
	async function raiseResumeCard(id: string): Promise<void> {
		if (config === null || !isStateToken(id)) return;
		// A lease grant expires within minutes, so it never wakes a resume card or rides one.
		const items = listPending(id).items.filter(
			(entry): entry is { file: string; item: Exclude<PendingItem, { kind: "lease" }> } => entry.item.kind !== "lease",
		);
		if (items.length === 0) return;
		const lines = items
			.slice(-5)
			.map(({ item }) =>
				item.kind === "outcome"
					? `- ${outcomeSummary(item)}`
					: item.kind === "launch"
						? `- ${item.summary}`
						: item.kind === "inbox"
							? `- ${item.summary}`
							: item.kind === "pr"
								? `- ${prSummary(item)}`
								: item.kind === "release" || item.kind === "opened"
									? `- ${subscriptionSummary(item)}`
									: item.kind === "lead"
										? `- ${item.task}: ${clip(item.text, 80)}`
										: `- a message from ${item.message.from.emoji.length > 0 ? item.message.from.emoji : item.message.from.tag}: ${clip(item.message.text, 80)}`,
			);
		const text = `\u23F8\uFE0F **${titleOf(id)}**${inTab(tabOf(readNode(id)?.launch))} has ended with ${updates(items.length)} waiting:\n${lines.join("\n")}\n\nResume it to deliver them?`;
		const body = {
			chat_id: config.chatId,
			text: toTelegramHtml(fitToTelegram(text, "")),
			parse_mode: "HTML",
			reply_markup: { inline_keyboard: resumeButtons(id, false) },
		};
		mkdirSync(join(PENDING_DIR, id), { recursive: true, mode: 0o700 });
		try {
			writeFileSync(cardFile(id), "{}", { flag: "wx", mode: 0o600 });
		} catch {
			const messageId = readCardId(id);
			if (messageId === null) return;
			await supersedeSettlement(messageId);
			let refusal = "";
			const edited = await callTelegramRaw(
				config,
				"editMessageText",
				{ ...body, message_id: messageId },
				15_000,
				(failure) => {
					refusal = failure.description;
					pi.logger.warn("telegram call failed", { ...failure });
				},
			);
			if (edited !== null || editVerdict(refusal) !== "gone") return;
			// The card was deleted, so a new one carries the offer.
			writeFileAtomic(cardFile(id), "{}", 0o600);
		}
		const sent = await callTelegram<TelegramMessage>(config, "sendMessage", body, 15_000);
		if (sent === null) {
			rmSync(cardFile(id), { force: true });
			return;
		}
		writeFileAtomic(cardFile(id), JSON.stringify({ messageId: sent.message_id }), 0o600);
	}

	/** Rewrites the resume card. `closes` retires it, so the next held item raises a new one. */
	async function settleResumeCard(
		id: string,
		text: string,
		inline_keyboard: InlineButton[][],
		closes: boolean,
	): Promise<void> {
		if (config === null) return;
		const cfg = config;
		const messageId = readCardId(id);
		if (messageId === null) return;
		if (closes) rmSync(cardFile(id), { force: true });
		await settleMessage(messageId, async (onRefused) => {
			// Another process closed the card meanwhile, and its text is the later one.
			if (!closes && readCardId(id) !== messageId) return null;
			return callTelegramRaw<TelegramMessage>(
				cfg,
				"editMessageText",
				{
					chat_id: cfg.chatId,
					message_id: messageId,
					text: toTelegramHtml(text),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard },
				},
				15_000,
				onRefused,
			);
		});
	}

	async function resumeSession(id: string): Promise<{ ok: true; tab: string } | { ok: false; error: string }> {
		const node = readNode(id);
		if (node?.launch !== undefined) {
			const { argv, tmuxSession, tmuxWindow } = node.launch;
			return openOmp(node.cwd, ["omp", ...argv, "--resume", id], [], tmuxSession, tmuxWindow, nodePlace(node));
		}
		// A session that never wrote its node, such as one that only watched a pull request, still has its transcript.
		const transcript = transcriptPath(id);
		if (transcript === "") return { ok: false, error: "There is no omp session behind it to resume." };
		const cwd = transcriptCwd(transcript);
		if (cwd === "") return { ok: false, error: `Its transcript names no folder to resume it in (${transcript}).` };
		const place = nodePlace(node ?? { cwd });
		return openOmp(cwd, ["omp", "--resume", transcript], [], "", null, place);
	}

	/** Opens an omp window using the recorded or launching tmux session. */
	async function openOmp(
		cwd: string,
		command: string[],
		env: string[],
		tmuxSession: string,
		windowIndex: number | null,
		name: string,
	): Promise<{ ok: true; tab: string } | { ok: false; error: string }> {
		return openWindow(cwd, command, env, tmuxSession || launchSpec.tmuxSession, windowIndex, name, run);
	}

	async function answerResumeCallback(cfg: Config, callback: TelegramCallbackQuery): Promise<void> {
		const data = callback.data ?? "";
		const id = data.slice(2);
		const messageId = callback.message?.message_id;
		const cardId = isStateToken(id) ? readCardId(id) : null;
		// The /resume list carries Resume buttons alone, and stays live.
		const onCard =
			!data.startsWith("r:") ||
			callback.message?.reply_markup?.inline_keyboard.flat().some((button) => button.callback_data === `n:${id}`);
		if (onCard && messageId !== cardId) settleStaleTap(messageId);
		let toast: string;
		if (!isStateToken(id)) {
			toast = "That session is unknown.";
		} else if (data.startsWith("n:")) {
			if (cardId !== messageId) {
				toast = "That resume card is already closed.";
			} else {
				const text = `Dismissed the resume offer for **${titleOf(id)}**. Updates remain available through /resume.`;
				detach(() => settleResumeCard(id, text, chosenKeyboard(["No"]), true), "resume card close");
				toast = "Resume offer dismissed.";
			}
		} else if (isLiveSession(id)) {
			if (cardId === messageId) settleStaleTap(messageId, "Running again");
			toast = "That session is already running, so its updates reach it directly.";
		} else if (data.startsWith("l:")) {
			const count = listPending(id).items.length;
			const text = `\u23F8\uFE0F ${updates(count)} for **${titleOf(id)}** ${count === 1 ? "is" : "are"} held until you resume it. /resume lists it.`;
			detach(() => settleResumeCard(id, text, resumeButtons(id, true), false), "resume card hold");
			toast = "Held until you resume it.";
		} else if (resumeInFlight.has(id) || Date.now() - readResumingAt(id) < RESUME_START_MS) {
			toast = ALREADY_STARTING;
		} else {
			// Stamp before the open so a second tap during a slow tmux opens no second window.
			writePrivateJson(join(PENDING_DIR, id), "resuming.json", { at: Date.now() });
			resumeInFlight.add(id);
			if (cardId !== null) detach(() => settleKeyboard(cardId, chosenKeyboard(["Resume"])), "resume tap settle");
			const title = titleOf(id);
			detach(async () => {
				const resumed = await resumeSession(id);
				resumeInFlight.delete(id);
				if (resumed.ok) {
					writePrivateJson(join(PENDING_DIR, id), "resuming.json", { at: Date.now() });
					const text = `\u25B6\uFE0F Resuming **${title}**${inTab(resumed.tab)}.`;
					await settleResumeCard(id, text, chosenKeyboard(["Resume"]), false);
				} else {
					removeStatePath(join(PENDING_DIR, id), "resuming.json");
					pollerNotice(`Resuming ${title} failed: ${clip(resumed.error, 190)}`);
					await raiseResumeCard(id);
				}
			}, "resume start");
			toast = "Resuming it in a new tmux window.";
		}
		await callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callback.id, text: toast }, 10_000);
	}

	async function sendResumeList(cfg: Config): Promise<void> {
		const waiting = (existsSync(PENDING_DIR) ? readdirSync(PENDING_DIR) : []).filter(
			(id) => isStateToken(id) && !isLiveSession(id) && listPending(id).items.length > 0,
		);
		await callTelegram(
			cfg,
			"sendMessage",
			{
				chat_id: cfg.chatId,
				text:
					waiting.length === 0
						? "\u{1F535} No ended session has updates waiting."
						: `\u23F8\uFE0F ${waiting.length === 1 ? "An ended session has" : `${waiting.length} ended sessions have`} updates waiting. Resume one to deliver them.`,
				...(waiting.length === 0
					? {}
					: {
							reply_markup: {
								inline_keyboard: waiting.map((id) => [
									{
										text: buttonText(`${titleOf(id)} (${listPending(id).items.length})`),
										callback_data: `r:${id}`,
									},
								]),
							},
						}),
			},
			15_000,
		);
	}

	/** What `/conduct` or a task button does for a task that exists, decided under the task lock. */
	type ConductStep = { kind: "live" | "starting" | "open"; task: Task };

	/** A conductor neither live nor already opening is stamped as opening, so two taps meanwhile open one window. */
	function conductStep(task: Task): { task: Task | null; result: ConductStep } {
		if (task.conductor !== "" && isLiveSession(task.conductor)) return { task: null, result: { kind: "live", task } };
		const openedAt = Math.max(task.launchedAt, readResumingAt(task.conductor));
		if (Date.now() - openedAt < RESUME_START_MS) return { task: null, result: { kind: "starting", task } };
		const opening = { ...task, launchedAt: Date.now() };
		return { task: opening, result: { kind: "open", task: opening } };
	}

	/** The tab a live conductor runs in, as `session:window`, or nothing when its record names none. */
	function conductorTab(task: Task): string {
		const record = readSessionRecord(task.conductor);
		return tabOf(record === null ? undefined : { tmuxSession: record.tmux, tmuxWindow: record.tmuxWindow });
	}

	/**
	 * Opens the conductor's window in the task's folder: a new omp told its task, or the conductor's own transcript
	 * resumed. A failed open clears the stamp, so the next `/conduct` tries again at once.
	 */
	async function openConductor(task: Task): Promise<string> {
		const cwd = resolve(TASKS_DIR, task.slug);
		if (cwd.startsWith(`${resolve(TASKS_DIR)}${sep}`)) mkdirSync(cwd, { recursive: true, mode: 0o700 });
		const record = task.conductor === "" ? null : readSessionRecord(task.conductor);
		if (task.conductor !== "") writePrivateJson(join(PENDING_DIR, task.conductor), "resuming.json", { at: Date.now() });
		const opened =
			task.conductor === ""
				? await openOmp(
						cwd,
						[
							"omp",
							`Begin conducting the task "${task.name}". List the live sessions and invite those that work on it.`,
						],
						["-e", `${CONDUCT_ENV}=${task.slug}`],
						"",
						null,
						task.name,
					)
				: await openOmp(
						cwd,
						["omp", ...(record?.argv ?? []), "--resume", task.conductor],
						[],
						record?.tmux ?? "",
						record?.tmuxWindow ?? null,
						task.name,
					);
		const title = `**${task.name}**`;
		if (opened.ok) {
			return `\u{1F3BC} ${task.conductor === "" ? "Conducting" : "Resuming the conductor of"} ${title}${inTab(opened.tab)}.`;
		}
		if (task.conductor !== "") removeStatePath(join(PENDING_DIR, task.conductor), "resuming.json");
		await updateTask(TASKS_DIR, task.slug, (current) => ({ task: { ...current, launchedAt: 0 }, result: null }));
		return `Opening the conductor of ${title} failed: ${clip(opened.error, 300)}`;
	}

	async function sendTaskMessage(
		cfg: Config,
		text: string,
		keyboard: InlineButton[][] = [],
	): Promise<TelegramMessage | null> {
		return callTelegram<TelegramMessage>(
			cfg,
			"sendMessage",
			{
				chat_id: cfg.chatId,
				text: toTelegramHtml(fitToTelegram(text, "")),
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
				...(keyboard.length === 0 ? {} : { reply_markup: { inline_keyboard: keyboard } }),
			},
			15_000,
		);
	}

	/** `/conduct`: a bare one lists the tasks, a named one opens or resumes that task's conductor. */
	async function conduct(cfg: Config, text: string): Promise<void> {
		const { name, brief } = parseConduct(text);
		if (name === "") {
			const tasks = listTasks(TASKS_DIR);
			await sendTaskMessage(
				cfg,
				tasks.length === 0
					? "\u{1F3BC} No task has a conductor yet. Send /conduct with the task's name, and its brief on the lines after it."
					: `\u{1F3BC} ${tasks.length === 1 ? "One task" : `${tasks.length} tasks`}. Tap one to open or resume its conductor.`,
				tasks.map((task) => [
					{
						text: buttonText(task.state === "dormant" ? `${task.name} (dormant)` : task.name),
						callback_data: `t:${task.slug}`,
					},
				]),
			);
			return;
		}
		const slug = taskSlug(name);
		if (slug === "") {
			await sendTaskMessage(cfg, "A task name needs a letter or digit.");
			return;
		}
		const step = await changeTask(TASKS_DIR, slug, (task): { task: Task | null; result: ConductStep | null } => {
			if (task !== null) return conductStep(task);
			if (brief === "") return { task: null, result: null };
			const fresh: Task = {
				name,
				slug,
				brief,
				conductor: "",
				state: "live",
				launchedAt: Date.now(),
				members: [],
				candidates: [],
				led: [],
				closing: false,
				findings: [],
				register: [],
				silenceHours: DEFAULT_SILENCE_HOURS,
				followed: "",
				overlaps: [],
				deadWaits: [],
				finished: [],
			};
			return { task: fresh, result: { kind: "open", task: fresh } };
		});
		if (step === null) {
			await sendTaskMessage(
				cfg,
				`No task is named **${name}** yet. Send /conduct ${name} with its brief on the lines after it to start one.`,
			);
			return;
		}
		const title = `**${step.task.name}**`;
		const outcome =
			step.kind === "live"
				? `\u{1F3BC} ${title} is conducted${inTab(conductorTab(step.task))}.`
				: step.kind === "starting"
					? `\u{1F3BC} The conductor of ${title} is already starting.`
					: await openConductor(step.task);
		const kept = brief !== "" && brief !== step.task.brief ? " Its brief stays as first given." : "";
		await sendTaskMessage(cfg, `${outcome}${kept}`);
	}

	async function answerTaskCallback(cfg: Config, callbackId: string, slug: string): Promise<void> {
		const shown = readTask(TASKS_DIR, slug);
		const expected = shown === null ? null : conductStep(shown).result;
		let toast: string;
		if (expected === null) toast = "That task is gone.";
		else if (expected.kind === "live") {
			const tab = conductorTab(expected.task);
			toast = tab === "" ? "Its conductor is running." : `Its conductor runs in tmux ${tab}.`;
		} else if (expected.kind === "starting") toast = "Its conductor is already starting.";
		else toast = "Opening its conductor in a new tmux window.";
		acknowledge(cfg, callbackId, toast);
		if (expected?.kind !== "open") return;
		const step = await updateTask(TASKS_DIR, slug, conductStep);
		if (step?.kind === "open") await sendTaskMessage(cfg, await openConductor(step.task));
	}

	/**
	 * Queues task news for `to`, defaulting to its conductor or held for the task until a conductor claims it.
	 * `about` names the session the news concerns, so a busy conductor gets that session's leads in one aside.
	 */
	function sendLead(task: Task, text: string, route: { to?: string; about?: string } = {}): void {
		const to = route.to ?? task.conductor;
		const item: PendingItem = { kind: "lead", at: Date.now(), task: task.name, text, about: route.about };
		const dir = to === "" ? join(TASK_PENDING_DIR, task.slug) : join(PENDING_DIR, to);
		writePrivateJson(dir, pendingName("lead", randomUUID().slice(0, 8)), item);
		if (to !== "" && !isLiveSession(to)) detach(() => raiseResumeCard(to), "resume card");
	}

	/** Where a session's transcript is and how many lines it holds, 0 when it has none. */
	function transcriptLines(id: string): { path: string; lines: number } {
		const path = transcriptPath(id);
		let text = "";
		try {
			text = readFileSync(path, "utf8");
		} catch {}
		let lines = 0;
		for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines += 1;
		return { path, lines };
	}

	/** A session joining a task with its transcript line count taken before the task lock. */
	function newMember(session: string, line: number): Member {
		const now = Date.now();
		return {
			session,
			joinedAt: now,
			updatedAt: now,
			updateLine: line,
			checkedAt: 0,
			silenceLed: false,
			reviewLine: line,
		};
	}

	/**
	 * Each live task follows the member with the most focus points, members joined earlier and then by id winning
	 * ties. A member newly on top is followed from its transcript's current end, so its next turn is what gets reviewed.
	 */
	async function followFocus(points: ReadonlyMap<string, number>, marked: ReadonlySet<string>): Promise<void> {
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.state !== "live") continue;
			const joined = new Map(listed.members.map((m) => [m.session, m.joinedAt]));
			const order = byPriority(
				points,
				marked,
				(x, y) => (joined.get(x) as number) - (joined.get(y) as number) || x.localeCompare(y),
			);
			const top = [...joined.keys()].sort(order)[0] ?? "";
			if (top === listed.followed) continue;
			const line = transcriptLines(top).lines;
			await updateTask(TASKS_DIR, listed.slug, (task) => ({
				task: {
					...task,
					followed: top,
					members: task.members.map((m) => (m.session === top ? { ...m, reviewLine: line } : m)),
				},
				result: null,
			}));
		}
	}

	/** The followed member's turn end leads each live task following it with the transcript lines the turn wrote. */
	async function reviewTurn(headline: string): Promise<void> {
		const following = listTasks(TASKS_DIR).filter((task) => task.state === "live" && task.followed === sessionId);
		if (following.length === 0) return;
		const { path, lines } = transcriptLines(sessionId);
		for (const listed of following) {
			const reviewed = listed.members.filter((m) => m.session === sessionId && lines > m.reviewLine);
			for (const me of reviewed) {
				await updateTask(TASKS_DIR, listed.slug, (task) => ({
					task: {
						...task,
						members: task.members.map((m) => (m.session === sessionId ? { ...m, reviewLine: lines } : m)),
					},
					result: null,
				}));
				sendLead(
					listed,
					`${titleOf(sessionId)} (session ${sessionId}), the member you follow, ended a turn: ${headline} Review it in \`${path}:${me.reviewLine + 1}-${lines}\`.`,
					{ about: sessionId },
				);
			}
		}
	}

	/**
	 * Tells each live task's conductor about this session at its turn end, once while the session stays live, so the
	 * conductor can invite it. Its own conductor, a task's members and candidates, and conductors themselves are skipped.
	 */
	async function leadConductors(ctx: ExtensionContext, headline: string): Promise<void> {
		const tasks = listTasks(TASKS_DIR);
		if (!registered || tasks.some((task) => task.conductor === sessionId)) return;
		const text = `${badge(ctx)} (tag ${sessionTag}) in ${ctx.cwd} ended a turn: ${headline} Invite it with the conductor tool if it works on this task.`;
		for (const { slug } of tasks) {
			await updateTask(TASKS_DIR, slug, (task) => {
				const judged =
					task.state !== "live" ||
					task.led.includes(sessionId) ||
					task.members.some((member) => member.session === sessionId) ||
					task.candidates.some((candidate) => candidate.session === sessionId);
				if (judged) return { task: null, result: null };
				const still = task.led.filter((id) => isLiveSession(id));
				sendLead(task, text, { about: sessionId });
				return { task: { ...task, led: [...still, sessionId] }, result: null };
			});
		}
	}

	/** What Luca's tap on an invitation card did to the task and the invited session. */
	type JoinOutcome = { task: Task; session: string; outcome: "joined" | "skipped" | "gone" };

	/** Luca's answer on an invitation card: `j:<card>:y` joins the session, `j:<card>:n` skips it for good. */
	async function answerJoinCallback(cfg: Config, callbackId: string, data: string, messageId: number): Promise<void> {
		const [, card, answer] = data.split(":");
		const open = (task: Task) => task.candidates.find((c) => c.card === card && c.state === "proposed");
		const owner = listTasks(TASKS_DIR).find((task) => open(task) !== undefined);
		const invited = owner === undefined ? undefined : open(owner);
		acknowledge(
			cfg,
			callbackId,
			invited === undefined
				? "That invitation is no longer open."
				: answer !== "y"
					? "Skipped."
					: isLiveSession(invited.session)
						? "Joined."
						: "That session has closed, so nobody joined.",
		);
		const line = invited === undefined ? 0 : transcriptLines(invited.session).lines;
		const settled =
			owner === undefined
				? null
				: await updateTask(TASKS_DIR, owner.slug, (task): { task: Task | null; result: JoinOutcome | null } => {
						const candidate = open(task);
						if (candidate === undefined) return { task: null, result: null };
						const others = task.candidates.filter((c) => c !== candidate);
						const { session } = candidate;
						if (answer !== "y") {
							const skipped = { ...candidate, state: "skipped" as const };
							return {
								task: { ...task, candidates: [...others, skipped] },
								result: { task, session, outcome: "skipped" as const },
							};
						}
						if (!isLiveSession(session)) {
							return { task: { ...task, candidates: others }, result: { task, session, outcome: "gone" as const } };
						}
						const members = [...task.members, newMember(session, line)];
						return {
							task: { ...task, candidates: others, members, closing: false },
							result: { task, session, outcome: "joined" as const },
						};
					});
		if (settled === null) {
			settleStaleTap(messageId);
			return;
		}
		const { task, session, outcome } = settled;
		const title = titleOf(session);
		const wording = {
			joined: {
				card: `\u{1F3BC} **${title}** joined the task **${task.name}**.`,
				lead: `The user joined ${title} to the task. It reads the member instruction from its next turn on.`,
				keyboard: chosenKeyboard(["Join"]),
			},
			skipped: {
				card: `\u{1F3BC} **${title}** was skipped for the task **${task.name}** and will not be proposed again.`,
				lead: `The user skipped ${title}, so it will not be proposed again.`,
				keyboard: chosenKeyboard(["Skip"]),
			},
			gone: {
				card: `\u{1F3BC} **${title}** closed before joining the task **${task.name}**, so nobody joined.`,
				lead: `${title} closed before the user's Join, so nobody joined. Invite it again once it is resumed.`,
				keyboard: closedKeyboard("Session closed"),
			},
		}[outcome];
		sendLead(task, wording.lead);
		const body = {
			chat_id: cfg.chatId,
			message_id: messageId,
			text: toTelegramHtml(wording.card),
			parse_mode: "HTML",
			reply_markup: { inline_keyboard: wording.keyboard },
		};
		detach(
			() =>
				settleMessage(messageId, (onRefused) =>
					callTelegramRaw<TelegramMessage>(cfg, "editMessageText", body, 15_000, onRefused),
				),
			"invitation settle",
		);
	}

	type ToolReply = { content: { type: "text"; text: string }[]; details: Record<string, unknown>; isError?: boolean };

	/** A session as a finding card names it: its badge, tag and tab, or its graph title once its record is gone. */
	function sessionLine(id: string): string {
		const record = readSessionRecord(id);
		if (record === null) return titleOf(id);
		return `${badgeOf(record)} (tag ${record.tag})${inTab(tabOf({ tmuxSession: record.tmux, tmuxWindow: record.tmuxWindow }))}`;
	}

	function findingButtons(finding: Finding): InlineButton[][] {
		const label = "Tell the sessions";
		const tell: InlineButton =
			finding.state === "open"
				? { text: label, callback_data: `f:${finding.id}:t`, style: "primary" }
				: deadButton(`\u2713 ${label}`);
		return [
			[
				...(finding.suggested === "" ? [] : [tell]),
				{ text: "Resolved", callback_data: `f:${finding.id}:r`, style: "success" },
				{ text: "Not a problem", callback_data: `f:${finding.id}:n` },
			],
		];
	}

	/** Sends `text` to each session as a message from `from`, held behind a resume card for a session that has ended. */
	function sendAsConductor(from: AgentSender, sessions: string[], text: string): void {
		for (const target of sessions) {
			const id = randomUUID().replaceAll("-", "").slice(0, 12);
			if (isLiveSession(target)) {
				const entry: InboxEntry = { kind: "agent", value: text, id, hop: 1, from };
				writePrivateJson(join(INBOX_DIR, target), `${Date.now()}-${id}.json`, entry);
				continue;
			}
			const message: AgentMessage = { id, text, hop: 1, from };
			writePrivateJson(join(PENDING_DIR, target), pendingName("m", id), {
				kind: "message",
				at: Date.now(),
				message,
			});
			detach(() => raiseResumeCard(target), "resume card");
		}
	}

	/** The conductor tool's `finding`: one card to Luca about members of the task this session conducts. */
	async function raiseFinding(
		ctx: ExtensionContext,
		conducted: Task,
		params: Record<string, unknown>,
		refuse: (text: string) => ToolReply,
	): Promise<ToolReply> {
		// omp validated the parameters against the tool's schema, so each is its declared type or absent.
		const p = params as {
			kind?: string;
			sessions?: string[];
			text?: string;
			subject?: string;
			message?: string;
			tell?: boolean;
		};
		const kind = (p.kind ?? "").trim();
		const text = (p.text ?? "").trim();
		const subject = (p.subject ?? "").trim();
		const suggested = (p.message ?? "").trim();
		if (!(FINDING_KINDS as readonly string[]).includes(kind))
			return refuse(`\`kind\` is one of ${FINDING_KINDS.join(", ")}.`);
		if (text.length === 0) return refuse("Say in `text` what you found, since the user reads it on the card.");
		if (subject.length === 0) {
			return refuse(
				"Name the finding's `subject`, a short key the user settles it by, such as `overlap:src/lease.ts`.",
			);
		}
		const sessions: string[] = [];
		for (const name of p.sessions ?? []) {
			// A member whose record is gone, as after a crash, is still named by its session id.
			const id = conducted.members.find((member) => member.session === name)?.session ?? resolveSession(name.trim());
			if (id === null || !conducted.members.some((member) => member.session === id)) {
				return refuse(`${name} is not a member of the task "${conducted.name}".`);
			}
			sessions.push(id);
		}
		if (sessions.length === 0) return refuse("Name in `sessions` the members the finding is about.");
		// A completion card carries the member's own close buttons, so it needs that one member's running record.
		const finished = kind === "completed" && sessions.length === 1 ? readSessionRecord(String(sessions[0])) : null;
		if (kind === "completed" && finished === null) {
			return refuse(
				"A completed finding names exactly one member that is still running, whose close buttons the card carries.",
			);
		}
		const finding: Finding = {
			id: randomUUID().replaceAll("-", "").slice(0, 8),
			kind: kind as Finding["kind"],
			sessions,
			subject,
			text,
			suggested,
			messageId: null,
			state: p.tell === true && suggested !== "" ? "told" : "open",
		};
		const prior = await updateTask(TASKS_DIR, conducted.slug, (task) => {
			const known = task.findings.find((f) => f.subject === subject);
			if (known !== undefined) return { task: null, result: known.state };
			return { task: { ...task, findings: [...task.findings, finding] }, result: "new" as const };
		});
		if (prior === null) return refuse(`The task "${conducted.name}" no longer reads.`);
		if (prior !== "new") {
			return refuse(
				prior === "resolved" || prior === "rejected"
					? `The user settled the subject ${subject} as ${prior}, so it is not raised again. Name a new subject if the situation changed.`
					: `The subject ${subject} is already raised and its card is open.`,
			);
		}
		if (finding.state === "told" && kind !== "completed") {
			const from = { session: sessionId, emoji: badgeEmoji, label: taskName(ctx), cwd: ctx.cwd, tag: sessionTag };
			sendAsConductor(from, sessions, suggested);
			return {
				content: [
					{ type: "text", text: `Recorded finding ${finding.id} and sent the suggested message to the sessions.` },
				],
				details: { raised: true, finding: finding.id },
			};
		}
		const body = [
			`**${kind}** in the task **${conducted.name}**, about:`,
			...sessions.map((id) => `- ${sessionLine(id)}`),
			"",
			text,
			...(suggested === "" ? [] : ["", `Suggested message: ${suggested}`]),
		].join("\n");
		const keyboard: InlineButton[][] =
			finished === null
				? findingButtons(finding)
				: [
						[
							{ text: "Close this session", callback_data: `k:${finished.tag}`, style: "danger" },
							{ text: "Close and clear", callback_data: `x:${finished.tag}`, style: "danger" },
						],
						[{ text: "Not done", callback_data: `f:${finding.id}:n` }],
					];
		const sent = await notify(ctx, "notice", "\u{1F50E} Finding", body, {
			reply_markup: { inline_keyboard: keyboard },
		});
		const messageId = isTelegramMessageId(sent?.message_id) ? sent.message_id : null;
		await updateTask(TASKS_DIR, conducted.slug, (task) => ({
			task: {
				...task,
				findings:
					messageId === null
						? task.findings.filter((f) => f.id !== finding.id)
						: task.findings.map((f) => (f.id === finding.id ? { ...f, messageId } : f)),
			},
			result: null,
		}));
		if (messageId === null) return refuse("The finding's card could not be sent, so nothing was raised. Try again.");
		if (finding.state === "told") {
			const from = { session: sessionId, emoji: badgeEmoji, label: taskName(ctx), cwd: ctx.cwd, tag: sessionTag };
			sendAsConductor(from, sessions, suggested);
		}
		return {
			content: [
				{
					type: "text" as const,
					text: `Raised finding ${finding.id} on ${subject}.${finding.state === "told" ? " The suggested message went to the sessions." : ""} The user's answer arrives as an aside written by no one, and a reply to the card as a message.`,
				},
			],
			details: { raised: true, finding: finding.id },
		};
	}

	/** Luca's tap on a finding card: `t` tells the sessions, `r` resolves it, `n` rejects it. */
	async function answerFindingCallback(
		cfg: Config,
		callbackId: string,
		data: string,
		messageId: number,
	): Promise<void> {
		const [, id, action] = data.split(":");
		const owner = listTasks(TASKS_DIR).find((task) => task.findings.some((f) => f.id === id));
		const conductor = owner === undefined ? null : readSessionRecord(owner.conductor);
		const answerable = (finding: Finding | undefined): finding is Finding =>
			finding !== undefined && (finding.state === "open" || (action !== "t" && finding.state === "told"));
		const shown = owner?.findings.find((f) => f.id === id);
		const chosen = action === "r" ? "Resolved" : shown?.kind === "completed" ? "Not done" : "Not a problem";
		acknowledge(
			cfg,
			callbackId,
			!answerable(shown)
				? "That finding is no longer open."
				: action !== "t"
					? `${chosen}.`
					: conductor === null
						? "Nothing was sent, because the conductor is not running."
						: "Sending it to the sessions.",
		);
		const settled =
			owner === undefined || (action === "t" && conductor === null)
				? null
				: await updateTask(TASKS_DIR, owner.slug, (task) => {
						const current = task.findings.find((f) => f.id === id);
						if (!answerable(current)) return { task: null, result: null };
						const state = action === "t" ? "told" : action === "r" ? "resolved" : "rejected";
						const finding = { ...current, state } as Finding;
						const findings = task.findings.map((f) => (f.id === id ? finding : f));
						return { task: { ...task, findings }, result: { task, finding } };
					});
		if (settled === null) {
			const current = listTasks(TASKS_DIR)
				.flatMap((task) => task.findings)
				.find((f) => f.id === id);
			if (current?.state === "told")
				detach(() => settleKeyboard(messageId, findingButtons(current)), "told finding card");
			else if (current?.state !== "open") settleStaleTap(messageId);
		} else {
			const { task, finding } = settled;
			if (finding.state === "told" && conductor !== null) {
				const from = {
					session: task.conductor,
					emoji: conductor.emoji,
					label: conductor.label,
					cwd: conductor.cwd,
					tag: conductor.tag,
				};
				sendAsConductor(from, finding.sessions, finding.suggested);
			} else {
				if (finding.state === "rejected") {
					sendLead(
						task,
						finding.kind === "completed"
							? `The user says ${titleOf(String(finding.sessions[0]))} is not done, so its completion under ${finding.subject} is not raised again. A reply the user writes to its card reaches you as a message.`
							: `The user marked the finding on ${finding.subject} as not a problem. A reply the user writes to its card reaches you as a message.`,
					);
				}
				detach(() => settleKeyboard(messageId, chosenKeyboard([chosen])), "finding settle");
			}
			if (finding.state === "told")
				detach(() => settleKeyboard(messageId, findingButtons(finding)), "told finding card");
		}
	}

	/** The conductor's verdict on a proposed register entry: `accept` it, or `object` with a card for the user. */
	async function conductorVerdict(
		ctx: ExtensionContext,
		conducted: Task,
		params: Record<string, unknown>,
		refuse: (text: string) => ToolReply,
	): Promise<ToolReply> {
		// omp validated the parameters against the tool's schema, so each is its declared type or absent.
		const q = params as { action: string; entry?: string; reason?: string };
		const id = (q.entry ?? "").trim();
		if (id === "") return refuse("Name the proposed entry you judge in `entry`, by the id the register lists.");
		const target = conducted.register.find((e) => e.id === id);
		if (target === undefined) return refuse(`No entry ${id} in the task "${conducted.name}".`);
		if (target.status !== "proposed") return refuse(`Entry ${id} is already ${target.status}, so it takes no verdict.`);
		const author = titleOf(target.author);
		const settle = async (from: Entry["status"], status: Entry["status"], reason: string): Promise<string> =>
			(await updateTask(TASKS_DIR, conducted.slug, (task) => {
				const found = task.register.find((e) => e.id === id)?.status ?? "gone";
				if (found !== from) return { task: null, result: found };
				const register = task.register.map((e) => (e.id === id ? { ...e, status, reason, decidedAt: Date.now() } : e));
				return { task: { ...task, register }, result: "applied" };
			})) ?? "gone";
		if (q.action === "accept") {
			const accepted = await settle("proposed", "accepted", "");
			if (accepted !== "applied") return refuse(`Entry ${id} is already ${accepted}, so it takes no verdict.`);
			if (conducted.members.some((m) => m.session === target.author)) {
				sendLead(conducted, `The conductor accepted your ${target.kind} ${id}, ${target.title}.`, {
					to: target.author,
				});
			}
			return { content: [{ type: "text", text: `Accepted ${target.kind} ${id}.` }], details: {} };
		}
		const reason = (q.reason ?? "").trim();
		if (reason === "") return refuse("Say in `reason` why you object, since the author and the user read it.");
		const objected = await settle("proposed", "objected", reason);
		if (objected !== "applied") return refuse(`Entry ${id} is already ${objected}, so it takes no verdict.`);
		const body = `${author} proposes the ${target.kind} **${target.title}** in the task **${conducted.name}**.${target.body === "" ? "" : `\n${target.body}`}\n\nThe conductor objects: ${reason}`;
		const sent = await notify(ctx, "notice", "\u{1F6D1} Objection", body, {
			reply_markup: {
				inline_keyboard: [
					[
						{ text: "Uphold", callback_data: `v:${id}:u`, style: "danger" },
						{ text: "Overrule", callback_data: `v:${id}:o`, style: "success" },
					],
				],
			},
		});
		if (!isTelegramMessageId(sent?.message_id)) {
			await settle("objected", "proposed", "");
			return refuse("The objection card could not be sent, so nothing changed. Try again.");
		}
		if (conducted.members.some((m) => m.session === target.author)) {
			sendLead(
				conducted,
				`The conductor objects to your ${target.kind} ${id}, ${target.title}: ${reason} Hold off until the user upholds or overrules the objection, and you hear which.`,
				{ to: target.author },
			);
		}
		return {
			content: [
				{ type: "text", text: `Objected to ${target.kind} ${id}. The user upholds or overrules it on Telegram.` },
			],
			details: {},
		};
	}

	/** Luca's tap on an objection card, `v:<entry>:u` upholding the objection and `v:<entry>:o` overruling it. */
	async function answerObjectionCallback(
		cfg: Config,
		callbackId: string,
		data: string,
		messageId: number,
	): Promise<void> {
		const [, id, answer] = data.split(":");
		const isOpen = (entry: Entry): boolean => entry.id === id && entry.status === "objected" && !entry.upheld;
		const owner = listTasks(TASKS_DIR).find((task) => task.register.some(isOpen));
		acknowledge(
			cfg,
			callbackId,
			owner === undefined ? "That objection is no longer open." : answer === "o" ? "Overruled." : "Upheld.",
		);
		const settled =
			owner === undefined
				? null
				: await updateTask(TASKS_DIR, owner.slug, (task) => {
						const target = task.register.find(isOpen);
						if (target === undefined) return { task: null, result: null };
						const ruling = answer === "o" ? { status: "accepted" as const } : { upheld: true };
						const register = task.register.map((e) => (e.id === id ? { ...e, ...ruling, decidedAt: Date.now() } : e));
						return { task: { ...task, register }, result: { task, target } };
					});
		if (settled === null) settleStaleTap(messageId);
		else {
			const { task, target } = settled;
			const chosen = answer === "o" ? "Overrule" : "Uphold";
			if (task.members.some((m) => m.session === target.author)) {
				sendLead(
					task,
					answer === "o"
						? `The user overruled the objection to your ${target.kind} ${id}, ${target.title}, so go ahead.`
						: `The user upheld the objection to your ${target.kind} ${id}, ${target.title}, so do not go ahead with it.`,
					{ to: target.author },
				);
			}
			detach(() => settleKeyboard(messageId, chosenKeyboard([chosen])), "objection settle");
		}
	}

	/** The register's member actions: `register`, `claim`, `propose` and `close` on a task this session belongs to. */
	async function memberAction(
		params: Record<string, unknown>,
		refuse: (text: string) => ToolReply,
	): Promise<ToolReply> {
		// omp validated the parameters against the tool's schema, so each is its declared type or absent.
		const q = params as {
			action: string;
			task?: string;
			title?: string;
			body?: string;
			filter?: string;
			entry?: string;
			outcome?: string;
			by?: string;
			text?: string;
		};
		const reply = (text: string): ToolReply => ({ content: [{ type: "text", text }], details: {} });
		const mine = listTasks(TASKS_DIR).filter((task) => task.members.some((member) => member.session === sessionId));
		if (mine.length === 0) {
			return refuse(
				"This session is a member of no task, so it has no register. A conductor invites sessions into its task.",
			);
		}
		const named = (q.task ?? "").trim();
		const task =
			named === ""
				? mine.length === 1
					? mine[0]
					: undefined
				: mine.find((t) => t.name === named || t.slug === taskSlug(named));
		const names = mine.map((t) => `"${t.name}"`).join(", ");
		if (task === undefined) {
			return refuse(
				named === ""
					? `This session is a member of several tasks, ${names}. Name one in \`task\`.`
					: `This session is not a member of a task named "${named}". Its tasks: ${names}.`,
			);
		}
		const line = (e: Entry): string =>
			`- ${e.id} ${e.kind}, ${e.status}, by ${titleOf(e.author)}: ${e.title}${e.body === "" ? "" : `. ${e.body}`}`;
		if (q.action === "register") {
			const filter = (q.filter ?? "").trim().toLowerCase();
			const shown = task.register.filter((e) => `${e.title}\n${e.body}`.toLowerCase().includes(filter));
			return reply(
				shown.length === 0
					? `No entry of the task "${task.name}" matches.`
					: `The register of "${task.name}":\n${shown.map(line).join("\n")}`,
			);
		}
		if (q.action === "update") {
			const text = (q.text ?? "").trim();
			if (text === "") return refuse("Say in `text` what changed, since your conductor reads it.");
			const { lines } = transcriptLines(sessionId);
			const now = Date.now();
			await updateTask(TASKS_DIR, task.slug, (current) => ({
				task: {
					...current,
					members: current.members.map((m) =>
						m.session === sessionId ? { ...m, updatedAt: now, updateLine: lines, silenceLed: false } : m,
					),
				},
				result: null,
			}));
			if (task.state === "live") {
				sendLead(task, `${titleOf(sessionId)} (session ${sessionId}) sends an update: ${text}`, { about: sessionId });
			}
			return reply(`Sent your update to the conductor of "${task.name}".`);
		}
		if (q.action === "claim" || q.action === "propose") {
			const title = (q.title ?? "").trim();
			if (title === "")
				return refuse("Give the entry a `title`, which the conductor and the other members read in the register.");
			const entry: Entry = {
				id: randomUUID().replaceAll("-", "").slice(0, 8),
				kind: q.action === "claim" ? "claim" : "decision",
				author: sessionId,
				title,
				body: (q.body ?? "").trim(),
				status: "proposed",
				supersedes: "",
				proposedAt: Date.now(),
				decidedAt: 0,
				reason: "",
				upheld: false,
			};
			await updateTask(TASKS_DIR, task.slug, (current) => ({
				task: { ...current, register: [...current.register, entry] },
				result: null,
			}));
			sendLead(
				task,
				`${titleOf(sessionId)} proposes the ${entry.kind} ${entry.id}: ${title}.${entry.body === "" ? "" : ` ${entry.body}`} It stands accepted in ten minutes.`,
				{ about: sessionId },
			);
			const open = [...task.register, entry].filter((e) => e.status === "proposed" || e.status === "accepted");
			return reply(
				`Recorded ${entry.kind} ${entry.id} as proposed. It stands accepted in ten minutes unless the conductor objects. Open entries of "${task.name}":\n${open.map(line).join("\n")}`,
			);
		}
		const id = (q.entry ?? "").trim();
		const target = task.register.find((e) => e.id === id);
		if (target === undefined) return refuse(`No entry ${id} in the task "${task.name}". \`register\` lists them.`);
		if (target.author !== sessionId)
			return refuse(`Entry ${id} is not yours to close, since ${titleOf(target.author)} wrote it.`);
		if (["superseded", "done", "abandoned"].includes(target.status))
			return refuse(`Entry ${id} is already ${target.status}.`);
		const outcome = q.outcome ?? "";
		if (outcome !== "done" && outcome !== "abandoned" && outcome !== "superseded") {
			return refuse("`outcome` is done, abandoned or superseded.");
		}
		if ((outcome === "superseded") !== (target.kind === "decision")) {
			return refuse(
				target.kind === "claim"
					? "A claim closes as done or abandoned."
					: "A decision closes as superseded, by the decision that replaces it.",
			);
		}
		const by = outcome === "superseded" ? (q.by ?? "").trim() : "";
		if (outcome === "superseded" && !task.register.some((e) => e.id === by && e.id !== id && e.kind === "decision")) {
			return refuse("Name in `by` the decision that supersedes this one.");
		}
		await updateTask(TASKS_DIR, task.slug, (current) => ({
			task: {
				...current,
				register: current.register.map((e) =>
					e.id === id ? { ...e, status: outcome, decidedAt: Date.now() } : e.id === by ? { ...e, supersedes: id } : e,
				),
			},
			result: null,
		}));
		sendLead(
			task,
			`${titleOf(sessionId)} closed its ${target.kind} ${id}, ${target.title}, as ${outcome}${by === "" ? "" : `, superseded by ${by}`}.`,
			{ about: sessionId },
		);
		return reply(`Closed ${target.kind} ${id} as ${outcome}.`);
	}

	/** Entries the conductor left unanswered for ten minutes stand accepted, and their authors are told. */
	async function acceptStale(): Promise<void> {
		const now = Date.now();
		const due = (e: Entry): boolean => e.status === "proposed" && now - e.proposedAt >= REGISTER_WAIT_MS;
		for (const listed of listTasks(TASKS_DIR)) {
			if (!listed.register.some(due)) continue;
			await updateTask(TASKS_DIR, listed.slug, (task) => {
				for (const e of task.register.filter((e) => due(e) && task.members.some((m) => m.session === e.author))) {
					sendLead(
						task,
						`Your ${e.kind} ${e.id}, ${e.title}, stands accepted, since the conductor did not object within ten minutes.`,
						{ to: e.author },
					);
				}
				return {
					task: {
						...task,
						register: task.register.map((e) => (due(e) ? { ...e, status: "accepted" as const, decidedAt: now } : e)),
					},
					result: null,
				};
			});
		}
	}

	/** A worktree's changes against its repository's default branch, or null when any git query fails. */
	async function branchFiles(
		cwd: string,
	): Promise<{ repo: string; top: string; branch: string; files: string[] } | null> {
		const git = (...args: string[]) => run("git", ["-C", cwd, ...args], 10_000);
		const origin = await git("config", "--get", "remote.origin.url");
		const base = await git("merge-base", "origin/HEAD", "HEAD");
		if (!origin.ok || !base.ok) return null;
		const [top, branch, changed, untracked] = await Promise.all([
			git("rev-parse", "--show-toplevel"),
			git("rev-parse", "--abbrev-ref", "HEAD"),
			git("diff", "--name-only", base.stdout),
			git("ls-files", "--others", "--exclude-standard", "--full-name", "--", ":/"),
		]);
		if (!top.ok || !branch.ok || !changed.ok || !untracked.ok) return null;
		const files = [...new Set(`${changed.stdout}\n${untracked.stdout}`.split("\n").filter((f) => f !== ""))].sort();
		return { repo: origin.stdout, top: top.stdout, branch: branch.stdout, files };
	}

	/** Prunes obsolete finished keys and leads conductors about finished members not waiting on the user. */
	async function checkFinished(): Promise<void> {
		const { nodes, prs } = graphSnapshot();
		const byId = new Map(nodes.map((node) => [node.session, node]));
		const statusReasons: Partial<Record<DisplayStatus, string>> = {
			done: "its `session_graph` status is done",
			merged: "its pull request merged",
			"not-needed": "its `session_graph` status is not-needed",
			abandoned: "its `session_graph` status is abandoned",
		};
		const idleReason = "its last turn ended green with a close offer, and it has stayed idle for half an hour";
		const now = Date.now();
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.state !== "live") continue;
			const states = new Map<string, string>();
			const looks = listed.members.flatMap(({ session }) => {
				const record = readSessionRecord(session);
				if (record === null) return [];
				const node = byId.get(session);
				const status = node === undefined ? undefined : displayedStatus(node, prs.get(session));
				const reason = status === undefined ? undefined : statusReasons[status];
				const idle = reason === undefined && record.closeOffer !== null && now - record.summaryAt >= FINISHED_IDLE_MS;
				const state = reason === undefined ? (idle ? `idle ${record.summaryAt}` : "") : (status as string);
				states.set(session, `${session} ${state}`);
				if (record.question !== null || record.replyQuestion !== null || record.standing !== null) return [];
				return reason !== undefined || idle ? [{ session, state, reason: reason ?? idleReason }] : [];
			});
			const keep = (key: string): boolean => {
				const state = states.get(key.slice(0, key.indexOf(" ")));
				return state === undefined || state === key;
			};
			if (
				listed.finished.every(keep) &&
				looks.every(({ session, state }) => listed.finished.includes(`${session} ${state}`))
			) {
				continue;
			}
			await updateTask(TASKS_DIR, listed.slug, (task) => {
				if (task.state !== "live") return { task: null, result: null };
				const retained = task.finished.filter(keep);
				const fresh = looks.filter(({ session, state }) => !task.finished.includes(`${session} ${state}`));
				if (retained.length === task.finished.length && fresh.length === 0) return { task: null, result: null };
				for (const { session, reason } of fresh) {
					sendLead(
						task,
						`${titleOf(session)} (session ${session}) looks finished: ${reason}. If its part of the task is done, raise a \`completed\` finding naming it, so the user can close it.`,
						{ about: session },
					);
				}
				const finished = [...retained, ...fresh.map(({ session, state }) => `${session} ${state}`)];
				return { task: { ...task, finished }, result: null };
			});
		}
	}

	/**
	 * Leads each live task's conductor once per `waits-on` edge a member declared to a session that closed before
	 * finishing, one with no record and no crash record kept whose work reached no outcome that ends it.
	 */
	async function checkDeadWaits(): Promise<void> {
		const { nodes, prs } = graphSnapshot();
		const byId = new Map(nodes.map((node) => [node.session, node]));
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.state !== "live") continue;
			const members = new Set(listed.members.map((m) => m.session));
			const dead = nodes
				.filter((node) => members.has(node.session))
				.flatMap((node) => node.edges)
				.filter((edge) => {
					// A pull request the graph still polls wakes the wait when it merges or closes.
					if (edge.type !== "waits-on" || prs.has(edge.to) || byId.get(edge.to)?.pr !== undefined) return false;
					const crash = readCrash(edge.to);
					const target = byId.get(edge.to);
					return (
						readSessionRecord(edge.to, true) === null &&
						(crash === null || crash.dismissed) &&
						(target === undefined || !isFinished(displayedStatus(target, prs.get(edge.to))))
					);
				});
			if (dead.length === 0) continue;
			await updateTask(TASKS_DIR, listed.slug, (task) => {
				const fresh = dead.filter((edge) => !task.deadWaits.includes(`${edge.from} ${edge.to}`));
				for (const edge of fresh) {
					sendLead(
						task,
						`${titleOf(edge.from)} (session ${edge.from}) waits on ${titleOf(edge.to)} (session ${edge.to}), which closed before finishing, so the wait cannot end on its own.`,
						{ about: edge.from },
					);
				}
				const deadWaits = [...task.deadWaits, ...fresh.map((edge) => `${edge.from} ${edge.to}`)];
				return { task: { ...task, deadWaits }, result: null };
			});
		}
	}

	/**
	 * Leads each live task's conductor once per new set of files two members of one repository both change, counting
	 * commits since the default branch, uncommitted changes and untracked files. `only` limits the check to the pairs
	 * holding that member, as at its turn end, and is empty for the poller's check of every pair.
	 */
	async function checkOverlaps(only: string): Promise<void> {
		const folders = new Map(allRecords().map(({ id, record }) => [id, record.cwd]));
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.state !== "live" || (only !== "" && !listed.members.some((m) => m.session === only))) continue;
			const work = new Map<string, { repo: string; top: string; branch: string; files: string[] }>();
			for (const { session } of listed.members.filter((m) => folders.has(m.session))) {
				const found = await branchFiles(folders.get(session) as string);
				if (found !== null) work.set(session, found);
			}
			const shared = new Map<string, string[]>();
			const ids = [...work.keys()].sort();
			for (const [i, x] of ids.entries()) {
				for (const y of ids.slice(i + 1)) {
					if (only !== "" && x !== only && y !== only) continue;
					const [wx, wy] = [work.get(x), work.get(y)] as [
						{ repo: string; top: string; files: string[] },
						{ repo: string; top: string; files: string[] },
					];
					if (wx.repo !== wy.repo || wx.top === wy.top) continue;
					const theirs = new Set(wy.files);
					shared.set(
						`${x} ${y}`,
						wx.files.filter((f) => theirs.has(f)),
					);
				}
			}
			await updateTask(TASKS_DIR, listed.slug, (task) => {
				const current = [...shared].filter(([, files]) => files.length > 0).map(([pair, files]) => ({ pair, files }));
				for (const { pair, files } of current) {
					const before = task.overlaps.find((o) => o.pair === pair)?.files;
					if (JSON.stringify(before) === JSON.stringify(files)) continue;
					const [x, y] = pair.split(" ") as [string, string];
					const [wx, wy] = [work.get(x), work.get(y)] as [{ branch: string; repo: string }, { branch: string }];
					const list = clip(files.map((f) => `\`${f}\``).join(", "), 1500);
					sendLead(
						task,
						`${titleOf(x)} on branch \`${wx.branch}\` and ${titleOf(y)} on branch \`${wy.branch}\` both change ${list} in ${wx.repo}.`,
					);
				}
				const overlaps = [...task.overlaps.filter((o) => !shared.has(o.pair)), ...current];
				return { task: { ...task, overlaps }, result: null };
			});
		}
	}

	/**
	 * Members of a live task silent past its limit lead to its conductor once, with their transcript since their last
	 * update, until the conductor calls `checked` or they update. A member waiting on the user only has its clock restarted.
	 */
	async function checkSilence(): Promise<void> {
		const now = Date.now();
		const gap = silenceWakeGap;
		silenceWakeGap = 0;
		if (gap > 0) {
			for (const listed of listTasks(TASKS_DIR)) {
				await updateTask(TASKS_DIR, listed.slug, (task) => {
					if (task.state !== "live") return { task: null, result: null };
					const members = task.members.map((m) => ({
						...m,
						updatedAt: Math.min(now, m.updatedAt + gap),
						checkedAt: Math.min(now, m.checkedAt + gap),
					}));
					return { task: { ...task, members }, result: null };
				});
			}
		}
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.state !== "live") continue;
			const limit = listed.silenceHours * 3_600_000;
			const due = listed.members.filter((m) => !m.silenceLed && now - Math.max(m.updatedAt, m.checkedAt) >= limit);
			if (due.length === 0) continue;
			// A native ask, a buttonless turn-end question or a standing one leaves the member waiting on the user.
			const waiting = new Set(
				due
					.filter((m) => {
						const record = readSessionRecord(m.session);
						return (
							record !== null && (record.question !== null || record.replyQuestion !== null || record.standing !== null)
						);
					})
					.map((m) => m.session),
			);
			const leads = due
				.filter((m) => !waiting.has(m.session))
				.map((m) => {
					const { path, lines } = transcriptLines(m.session);
					const range =
						lines > m.updateLine
							? `Read what it did since then in \`${path}:${m.updateLine + 1}-${lines}\`.`
							: "Its transcript holds nothing since then.";
					const text = `${titleOf(m.session)} (session ${m.session}) sent no update for ${listed.silenceHours} hours. ${range} Message it only if it did work worth an update or looks stuck, then call the conductor tool with \`action\` \`checked\` and \`session\` ${m.session}.`;
					return { session: m.session, text };
				});
			const silent = new Set(leads.map((lead) => lead.session));
			await updateTask(TASKS_DIR, listed.slug, (current) => {
				const members = current.members.map((m) =>
					waiting.has(m.session) ? { ...m, checkedAt: now } : silent.has(m.session) ? { ...m, silenceLed: true } : m,
				);
				return { task: { ...current, members }, result: null };
			});
			for (const lead of leads) sendLead(listed, lead.text, { about: lead.session });
		}
	}

	registerTool({
		name: "conductor",
		label: "Conductor",
		description:
			"Coordinate the sessions of a task opened with `/conduct`. A member records its work in the task register before starting it: `action` `register` lists the entries, filtered by `filter` text; `claim` records a claim on a piece of work and `propose` a decision, each with a `title` and a `body`, and the answer lists the open entries first; `close` settles one of your own `entry` ids with `outcome` done or abandoned for a claim, or superseded with the replacing decision's id in `by`. An entry the conductor does not object to within ten minutes stands accepted. `update` tells the conductor in `text` what changed, such as a merged pull request, a changed plan or a blocker. A member of several tasks names one in `task`. The conductor's actions: `accept` a proposed `entry`, or `object` to it with a `reason`, which tells its author to hold off and sends the user a card to uphold or overrule the objection. A member silent past the task's limit reaches the conductor with its transcript lines since its last update, `checked` with that member's session id in `session` starts its silence clock again, and `silence` sets the limit in `hours`, 4 until set. `freeze` records the scope freeze of the task's plan, with its date in `since`, the GitHub organization whose merges count in `org`, and in `plans` the absolute paths of the files whose tables list the rows, each with `#` and a heading when only that section counts. Launch cards then show the plan row and the merges since, and `freeze` without `since` lifts it. `invite` proposes the live session named in `session`, by its badge emoji or tag, for the task this session conducts, and `reason` tells the user why it belongs. The user answers Join or Skip on a Telegram card, and the answer arrives as an aside written by no one. A session conducting a task, a member and a session the user skipped cannot be invited. `finding` sends the user one card about members named in `sessions`: `kind` is one of overlap, stacked-parent, dead-wait, duplicate, contradiction, lesson or completed, `text` says what you found, and `subject` is a short key such as `overlap:src/lease.ts`. A subject is raised once, and one the user settled is never raised again, so name a new subject when the situation changes. An optional `message` is what you propose to tell the sessions: the card offers to send it, or `tell` sends it at once, as a message from you. A `completed` finding names the one member that finished, and its card carries that member's close buttons.",
		approval: "read",
		parameters: z.object({
			action: z.string(),
			session: z.string().optional(),
			reason: z.string().optional(),
			kind: z.string().optional(),
			sessions: z.array(z.string()).optional(),
			text: z.string().optional(),
			subject: z.string().optional(),
			message: z.string().optional(),
			tell: z.boolean().optional(),
			task: z.string().optional(),
			title: z.string().optional(),
			body: z.string().optional(),
			filter: z.string().optional(),
			entry: z.string().optional(),
			outcome: z.string().optional(),
			by: z.string().optional(),
			hours: z.number().optional(),
			since: z.string().optional(),
			plans: z.array(z.string()).optional(),
			org: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const refuse = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: { invited: false },
				isError: true,
			});
			if (config === null) {
				return refuse(
					"The conductor tool rides the omp-telegram session registry, which starts only once the bot is paired with `node setup.mjs`.",
				);
			}
			const cfg = config;
			await followSession(ctx);
			const p = params as Record<string, unknown>;
			const session = typeof p.session === "string" ? p.session.trim() : "";
			const reason = typeof p.reason === "string" ? p.reason.trim() : "";
			if (typeof p.action === "string" && ["register", "claim", "propose", "close", "update"].includes(p.action)) {
				return memberAction(p, refuse);
			}
			if (!["invite", "finding", "accept", "object", "silence", "freeze", "checked"].includes(String(p.action))) {
				return refuse(
					"`action` is one of `register`, `claim`, `propose`, `close`, `update`, `invite`, `finding`, `accept`, `object`, `silence`, `freeze` or `checked`.",
				);
			}
			const conducted = listTasks(TASKS_DIR).find((task) => task.conductor === sessionId && task.state === "live");
			if (conducted === undefined) {
				return refuse(
					"This session conducts no live task, so it cannot invite, raise findings, judge entries or check on members. `/conduct` in Telegram opens a conductor.",
				);
			}
			if (p.action === "finding") return raiseFinding(ctx, conducted, p, refuse);
			if (p.action === "accept" || p.action === "object") return conductorVerdict(ctx, conducted, p, refuse);
			if (p.action === "silence") {
				const hours = Number(p.hours);
				if (!(hours > 0)) return refuse("Give `hours`, a positive number of hours a member may go without an update.");
				await updateTask(TASKS_DIR, conducted.slug, (task) => ({
					task: { ...task, silenceHours: hours },
					result: null,
				}));
				return {
					content: [{ type: "text" as const, text: `Members silent for ${hours} hours are now checked on.` }],
					details: {},
				};
			}
			if (p.action === "freeze") {
				const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
				if (words(p.since) === "") {
					await updateTask(TASKS_DIR, conducted.slug, ({ freeze: _lifted, ...task }) => ({ task, result: null }));
					return {
						content: [{ type: "text" as const, text: `The plan of "${conducted.name}" is no longer frozen.` }],
						details: {},
					};
				}
				let freeze: Freeze;
				let rows: string[];
				try {
					freeze = freezeOf(words(p.since), Array.isArray(p.plans) ? p.plans.map(words) : [], words(p.org));
					rows = readPlans(freeze.plans);
				} catch (error) {
					return refuse((error as Error).message);
				}
				await updateTask(TASKS_DIR, conducted.slug, (task) => ({ task: { ...task, freeze }, result: null }));
				const counts = await mergeCounts(conducted.slug, freeze, rows).catch(
					(error) => `no merge count yet, since GitHub did not answer. ${String(error)}`,
				);
				return {
					content: [
						{
							type: "text" as const,
							text: `The plan of "${conducted.name}" is frozen since ${freeze.since} with ${rows.length} rows, and has ${counts}.`,
						},
					],
					details: {},
				};
			}
			if (p.action === "checked") {
				const id = resolveSession(session) ?? session;
				if (!conducted.members.some((m) => m.session === id)) {
					return refuse(
						`${session} is not a member of the task "${conducted.name}". Name it by the session id its silence lead gave.`,
					);
				}
				const now = Date.now();
				await updateTask(TASKS_DIR, conducted.slug, (task) => ({
					task: {
						...task,
						members: task.members.map((m) => (m.session === id ? { ...m, checkedAt: now, silenceLed: false } : m)),
					},
					result: null,
				}));
				return {
					content: [{ type: "text" as const, text: `Checked ${titleOf(id)}. Its silence clock starts again.` }],
					details: {},
				};
			}
			if (reason.length === 0)
				return refuse("Say in `reason` why the session belongs to the task, since the user reads it on the card.");
			if ((badgeEmoji.length > 0 && session === badgeEmoji) || session === sessionTag) {
				return refuse(`${session} is this conductor itself.`);
			}
			const resolved = resolveSession(session);
			const target = allRecords().find(({ id, record }) => id === resolved && id !== sessionId && routable(record));
			if (target === undefined) {
				return refuse(`No live session shows ${session}. session_message without \`to\` lists the live sessions.`);
			}
			const name = badgeOf(target.record);
			const conducting = listTasks(TASKS_DIR).find((task) => task.conductor === target.id);
			if (conducting !== undefined) {
				return refuse(`${name} conducts the task "${conducting.name}", and a conductor never joins a task.`);
			}
			const card = randomUUID().replaceAll("-", "").slice(0, 8);
			const claimed = await updateTask(TASKS_DIR, conducted.slug, (task) => {
				if (task.members.some((member) => member.session === target.id))
					return { task: null, result: "member" as const };
				const known = task.candidates.find((candidate) => candidate.session === target.id);
				if (known !== undefined) return { task: null, result: known.state === "skipped" ? "skipped" : "open" } as const;
				const candidates = [...task.candidates, { session: target.id, card, state: "proposed" as const }];
				return { task: { ...task, candidates }, result: "proposed" as const };
			});
			const refusals = {
				member: `${name} is already a member of the task.`,
				skipped: `The user skipped ${name} for this task, so it is never proposed again.`,
				open: `${name} already has an invitation card open. Wait for the user's answer.`,
			};
			if (claimed === null) return refuse(`The task "${conducted.name}" no longer reads.`);
			if (claimed !== "proposed") return refuse(refusals[claimed]);
			const tab = inTab(tabOf({ tmuxSession: target.record.tmux, tmuxWindow: target.record.tmuxWindow }));
			const text = `${messageHead(ctx)}\n\n\u{1F3BC} **Join ${name} to the task ${conducted.name}?**${tab}\n${reason}`;
			const sent = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{
					chat_id: cfg.chatId,
					text: toTelegramHtml(fitToTelegram(text, "")),
					parse_mode: "HTML",
					link_preview_options: { is_disabled: true },
					reply_markup: {
						inline_keyboard: [
							[
								{ text: "Join", callback_data: `j:${card}:y`, style: "success" },
								{ text: "Skip", callback_data: `j:${card}:n` },
							],
						],
					},
				},
				15_000,
			);
			if (sent === null) {
				await updateTask(TASKS_DIR, conducted.slug, (task) => ({
					task: { ...task, candidates: task.candidates.filter((candidate) => candidate.card !== card) },
					result: null,
				}));
				return refuse("The invitation card could not be sent, so nothing changed. Try again.");
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `Invited ${name}. The user's Join or Skip arrives as an aside written by no one.`,
					},
				],
				details: { invited: true, card },
			};
		},
	});

	function crashTitle(record: SessionRecord): string {
		const name = record.label || record.name || record.cwd.split("/").filter(Boolean).pop() || record.tag;
		return record.emoji.length > 0 ? `${record.emoji} ${name}` : name;
	}

	function readCrashBatch(id: string): CrashBatch | null {
		if (!isStateToken(id)) return null;
		const raw = readJsonFile(join(CRASH_BATCH_DIR, `${id}.json`)) as Partial<Record<keyof CrashBatch, unknown>> | null;
		if (raw === null || typeof raw.at !== "number" || !Array.isArray(raw.ids)) return null;
		return {
			at: raw.at,
			ids: raw.ids.filter((x): x is string => isStateToken(x)),
			machine: raw.machine === true,
			messageId: typeof raw.messageId === "number" ? raw.messageId : null,
			shown: typeof raw.shown === "string" ? raw.shown : "",
			boot: raw.boot === true,
			tapped: raw.tapped === "all" || raw.tapped === "dismiss" ? raw.tapped : undefined,
		};
	}

	/** A crashed session that came back, whether from the card or by hand, or died again onto a newer card. */
	function crashRestored(id: string, kept: CrashRecord, batch: string): boolean {
		const marker = readJsonFile(join(CRASH_DIR, `${id}.restored`)) as { batch?: unknown } | null;
		return kept.batch !== batch || marker?.batch === kept.batch || isLiveSession(id);
	}

	function crashWaiting(id: string, kept: CrashRecord, batch: string): boolean {
		return !kept.dismissed && !crashRestored(id, kept, batch) && Date.now() - kept.restoringAt >= RESUME_START_MS;
	}

	/** The crash-card render in progress, which a render asked for meanwhile follows instead of racing. */
	let crashRender: Promise<void> | null = null;
	let crashRenderOwed = false;

	/** Renders the crash cards once no render is in progress, since one waiting for a paced slot can outlast a heartbeat. */
	function redrawCrashCards(): Promise<void> {
		if (crashRender !== null) {
			crashRenderOwed = true;
			return crashRender;
		}
		crashRender = (async () => {
			try {
				do {
					crashRenderOwed = false;
					await renderCrashCards();
				} while (crashRenderOwed);
			} finally {
				crashRender = null;
			}
		})();
		return crashRender;
	}

	/**
	 * Only the poller sends and edits crash cards. Ten sessions restored at once would otherwise
	 * race their edits and leave the card showing whichever view landed last.
	 */
	async function renderCrashCards(): Promise<void> {
		if (config === null) return;
		const cfg = config;
		const sessions = (n: number): string => (n === 1 ? "1 session" : `${n} sessions`);
		for (const entry of listJson(CRASH_BATCH_DIR)) {
			const batchId = entry.slice(0, -5);
			const batch = readCrashBatch(batchId);
			if (batch === null) continue;
			const lines: string[] = [];
			const rows: InlineButton[][] = [];
			let live = 0;
			let lastSeen = 0;
			let shut = 0;
			for (const id of batch.ids) {
				const kept = readCrash(id);
				if (kept === null) continue;
				const { record } = kept;
				lastSeen = Math.max(lastSeen, record.heartbeat, record.systemShutdownAt);
				if (record.systemShutdownAt > 0) shut += 1;
				const held = listPending(id).items.length;
				const restored = crashRestored(id, kept, batchId);
				if (restored || kept.dismissed) clearCrashedPane(record.tmuxPane);
				const outcome = restored
					? "\u2705 restored"
					: kept.dismissed
						? "dismissed"
						: Date.now() - kept.restoringAt < RESUME_START_MS
							? "\u25B6\uFE0F restoring"
							: kept.restoringAt > 0
								? "\u26A0\uFE0F did not come back within a minute"
								: kept.error.length > 0
									? `\u26A0\uFE0F ${kept.error}`
									: "";
				const place = homeRelative(record.cwd);
				lines.push(
					`- ${crashTitle(record)} \u00B7 \`${place}\` \u00B7 was ${record.state || "idle"}${held > 0 ? ` \u00B7 ${updates(held)} waiting` : ""}${outcome.length > 0 ? ` \u00B7 ${outcome}` : ""}`,
				);
				// Telegram caps callback data at 64 bytes.
				const label = `Restore ${crashTitle(record)}`;
				if (crashWaiting(id, kept, batchId) && id.length <= 61) {
					live += 1;
					rows.push([{ text: buttonText(label), callback_data: `kr:${id}` }]);
				} else if (kept.tapped === true && !kept.dismissed) rows.push(...chosenKeyboard([label]));
			}
			// Every record this card offered has expired, so there is nothing left to show or restore. A tap on
			// its remaining buttons is answered as expired.
			if (lines.length === 0) {
				removeStatePath(CRASH_BATCH_DIR, entry);
				continue;
			}
			if (live > 1) rows.push([{ text: "Restore all", callback_data: `ka:${batchId}`, style: "success" }]);
			if (live > 0) rows.push([{ text: "Dismiss", callback_data: `kd:${batchId}` }]);
			else if (batch.tapped === "all") rows.splice(0, rows.length, ...chosenKeyboard(["Restore all"]));
			else if (batch.tapped === "dismiss") rows.push(...chosenKeyboard(["Dismiss"]));
			else if (rows.length === 0 && batch.shown.includes("callback_data"))
				rows.push(...closedKeyboard("Running again"));
			const died = batch.ids.length - shut;
			const head =
				batch.boot === true
					? "Sessions restored after boot."
					: shut > 0
						? batch.machine
							? `\u{1F691} **The machine restarted.** ${sessions(shut)} shut down with it${died > 0 ? `, and ${sessions(died)} died without shutting down` : ""}.`
							: `\u{1F691} ${sessions(shut)} stopped during a machine wind-down.`
						: batch.machine
							? `\u{1F691} **The machine restarted**, and ${sessions(died)} died without shutting down.`
							: `\u{1F691} ${sessions(died)} died without shutting down.`;
			const foot = live > 0 ? "\n\nRestore reopens a session with `omp --resume` in its tmux tab." : "";
			const text = `${head} Last seen ${relativeTime(lastSeen)}.\n${lines.join("\n")}${foot}`;
			const shown = JSON.stringify({ text, rows });
			if (shown === batch.shown) continue;
			const body = {
				chat_id: cfg.chatId,
				text: toTelegramHtml(fitToTelegram(text, "")),
				parse_mode: "HTML",
				reply_markup: { inline_keyboard: rows },
			};
			const refused: { failure: TelegramFailure | null } = { failure: null };
			const noteRefusal = (failure: TelegramFailure): void => {
				refused.failure = failure;
				pi.logger.warn("telegram call failed", { ...failure });
			};
			const sent =
				batch.messageId === null
					? await callTelegramRaw<TelegramMessage>(cfg, "sendMessage", body, 15_000, noteRefusal)
					: await callTelegramRaw(
							cfg,
							"editMessageText",
							{ ...body, message_id: batch.messageId },
							15_000,
							noteRefusal,
						);
			// A tap may have settled the batch during the send, and only the message id and text are this render's.
			const latest = readCrashBatch(batchId) ?? batch;
			if (sent === null) {
				const failure = refused.failure;
				const verdict = failure === null ? "keep" : editVerdict(failure.description);
				if (batch.messageId !== null && verdict === "gone") {
					writePrivateJson(CRASH_BATCH_DIR, entry, { ...latest, messageId: null, shown: "" });
				} else if (verdict === "current" || (failure !== null && failure.status !== 429 && failure.status < 500)) {
					// The card shows this text already, or Telegram would refuse it the same way again, so only new content is sent.
					writePrivateJson(CRASH_BATCH_DIR, entry, { ...latest, shown });
				}
				continue;
			}
			const messageId = batch.messageId ?? (sent as TelegramMessage).message_id;
			writePrivateJson(CRASH_BATCH_DIR, entry, { ...latest, messageId, shown });
		}
	}

	/**
	 * The toast for one Restore tap, or null when the crash is no longer on record. The window opens
	 * detached after the tap is answered, and the card shows a failure, so the toast never claims an
	 * outcome it has not seen.
	 */
	function restoreCrashed(id: string): string | null {
		const kept = readCrash(id);
		if (kept === null) return null;
		if (crashRestored(id, kept, kept.batch)) return "That session is already running.";
		if (kept.dismissed) return "That session was dismissed. omp --resume still reopens it by hand.";
		if (crashInFlight.has(id) || Date.now() - kept.restoringAt < RESUME_START_MS) return ALREADY_STARTING;
		const { record } = kept;
		const title = crashTitle(record);
		// Stamp before the open so a second tap during a slow tmux opens no second window.
		crashInFlight.add(id);
		writePrivateJson(CRASH_DIR, `${id}.json`, { ...kept, restoringAt: Date.now(), error: "", tapped: true });
		detach(async () => {
			const opened = await openOmp(
				record.cwd,
				["omp", ...record.argv, "--resume", id],
				[],
				record.tmux,
				record.tmuxWindow,
				title,
			);
			crashInFlight.delete(id);
			const current = readCrash(id);
			if (current === null) return;
			writePrivateJson(
				CRASH_DIR,
				`${id}.json`,
				opened.ok
					? { ...current, restoringAt: Date.now(), error: "" }
					: { ...current, restoringAt: 0, error: opened.error, tapped: false },
			);
		}, "crash restore");
		return `Restoring ${title}.`;
	}

	async function answerCrashCallback(cfg: Config, callback: TelegramCallbackQuery): Promise<void> {
		const data = callback.data ?? "";
		const arg = data.slice(3);
		let toast: string | null;
		if ((data.startsWith("kr:") || data.startsWith("ka:")) && activeShutdownPlan() !== null) {
			toast = "A machine shutdown is in progress.";
		} else if (data.startsWith("kr:")) {
			toast = restoreCrashed(arg);
		} else {
			const batch = readCrashBatch(arg);
			if (batch === null) {
				toast = null;
			} else if (data.startsWith("ka:")) {
				let started = 0;
				for (const id of batch.ids) {
					const kept = readCrash(id);
					if (kept === null || !crashWaiting(id, kept, arg)) continue;
					// An in-flight restore outlives the minute the filter allows, and is refused rather than started.
					if (restoreCrashed(id) !== ALREADY_STARTING) started += 1;
				}
				if (started > 0) writePrivateJson(CRASH_BATCH_DIR, `${arg}.json`, { ...batch, tapped: "all" });
				toast = started === 0 ? ALREADY_STARTING : `Restoring ${started === 1 ? "1 session" : `${started} sessions`}.`;
			} else {
				for (const id of batch.ids) {
					const kept = readCrash(id);
					if (kept === null || kept.dismissed || crashRestored(id, kept, arg)) continue;
					retireRecordedPin(kept.record);
					writePrivateJson(CRASH_DIR, `${id}.json`, { ...kept, dismissed: true });
					// What a restore would have adopted is dead now, so its buttons go and its pin comes down.
					const { standing, closeOffer } = kept.record;
					const stuck = standing?.messageId;
					for (const open of [stuck, closeOffer])
						if (typeof open === "number")
							detach(() => settleKeyboard(open, closedKeyboard("Dismissed")), "crash dismiss");
				}
				writePrivateJson(CRASH_BATCH_DIR, `${arg}.json`, { ...batch, tapped: "dismiss" });
				toast = "Dismissed. omp --resume still reopens any of them by hand.";
			}
		}
		if (toast === null) {
			const messageId = callback.message?.message_id;
			// The card of a batch still on record drops the expired row by itself.
			if (!listJson(CRASH_BATCH_DIR).some((entry) => readCrashBatch(entry.slice(0, -5))?.messageId === messageId))
				settleStaleTap(messageId, "No longer on record");
			toast = "That crash is no longer on record.";
		}
		await callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callback.id, text: toast }, 10_000);
		// The redraw may wait for Telegram, and neither the toast nor the presses queued behind it can.
		detach(() => redrawCrashCards(), "crash cards");
	}

	/** What each session's pane showed at the last probe pass, keyed by session and pid so a new process starts fresh. */
	const paneProbes = new Map<string, PaneProbe>();
	let frozenProbeInFlight = false;
	let frozenRenderInFlight = false;
	/** A Restart tap whose respawn is still running, so a second tap opens nothing. */
	const frozenInFlight = new Set<string>();

	function readFrozen(id: string): FrozenCard | null {
		if (!isStateToken(id)) return null;
		const raw = readJsonFile(join(FROZEN_CARD_DIR, `${id}.json`)) as Partial<Record<keyof FrozenCard, unknown>> | null;
		if (raw === null || typeof raw.pid !== "number" || (raw.probe !== "render" && raw.probe !== "input")) return null;
		const record = sessionRecordFrom(raw.record);
		if (record === null) return null;
		const text = (value: unknown): string => (typeof value === "string" ? value : "");
		const count = (value: unknown): number => (typeof value === "number" ? value : 0);
		return {
			pid: raw.pid,
			probe: raw.probe,
			at: count(raw.at),
			shown: text(raw.shown),
			token: text(raw.token),
			evidence: text(raw.evidence),
			launch: text(raw.launch),
			record,
			messageId: typeof raw.messageId === "number" ? raw.messageId : null,
			text: text(raw.text),
			restartingAt: count(raw.restartingAt),
			error: text(raw.error),
			dismissed: raw.dismissed === true,
			drewAgain: raw.drewAgain === true,
		};
	}

	/** Another process now writes the frozen session's record, so the frozen one is gone. */
	function runsAgain(id: string, card: FrozenCard): boolean {
		const live = readSessionRecord(id);
		return live !== null && live.pid !== card.pid && Date.now() - live.heartbeat <= LOCK_STALE_MS;
	}

	/** Probes each live session's pane for a stale render token or dead input. Run by the lock holder only. */
	async function probeFrozen(): Promise<void> {
		if (frozenProbeInFlight) return;
		frozenProbeInFlight = true;
		try {
			const probed = new Set<string>();
			for (const { id, record } of allRecords()) {
				if (!isStateToken(id) || record.renderToken === "" || !/^%\d+$/u.test(record.tmuxPane)) continue;
				if (record.boot !== BOOT_ID || Date.now() - record.heartbeat > LOCK_STALE_MS || !processRuns(record.pid))
					continue;
				const capture = await run("tmux", ["capture-pane", "-p", "-t", record.tmuxPane], 2_000);
				if (!capture.ok || !ownsLock()) continue;
				// Read after the capture, so its tokens are never older than the ones the pane can show.
				const latest = readSessionRecord(id);
				if (latest === null || latest.pid !== record.pid) continue;
				const key = `${id}\u0000${latest.pid}`;
				probed.add(key);
				const { state, verdict } = judgePane(paneProbes.get(key), {
					capture: capture.stdout,
					token: latest.renderToken,
					prev: latest.renderPrev,
					inputAt: latest.inputMono,
					editorAt: latest.editorMono,
					now: monotonicMs(),
					awake: awakeFor(),
				});
				paneProbes.set(key, state);
				const card = readFrozen(id);
				const same = card !== null && card.pid === latest.pid;
				if (verdict.kind === "healthy" && same && !card.drewAgain && !card.dismissed) {
					writePrivateJson(FROZEN_CARD_DIR, `${id}.json`, { ...card, drewAgain: true });
				}
				if (verdict.kind !== "frozen" || (same && !card.drewAgain)) continue;
				// Evidence goes first, since the process a restart ends is the only place it lives.
				const evidence = join(
					FROZEN_DIR,
					id,
					`${new Date(Date.now()).toISOString().replaceAll(":", "-")}-${latest.pid}`,
				);
				mkdirSync(evidence, { recursive: true, mode: 0o700 });
				writeFileSync(join(evidence, "record.json"), JSON.stringify(latest, null, 2), { mode: 0o600 });
				writeFileSync(join(evidence, "pane.txt"), capture.stdout, { mode: 0o600 });
				writeFileSync(
					join(evidence, "probe.json"),
					JSON.stringify({ ...verdict, ...state, now: monotonicMs(), awake: awakeFor() }, null, 2),
					{ mode: 0o600 },
				);
				const logName = new RegExp(`/omp\\.\\d{4}-\\d{2}-\\d{2}\\.${latest.pid}\\.log$`, "u");
				let log = "";
				try {
					for (const fd of readdirSync(`/proc/${latest.pid}/fd`)) {
						try {
							const target = readlinkSync(`/proc/${latest.pid}/fd/${fd}`);
							if (logName.test(target)) log = target;
						} catch {}
					}
				} catch {}
				if (log !== "") {
					const handle = openSync(log, "r");
					try {
						const size = statSync(log).size;
						const tail = Buffer.alloc(Math.min(size, FROZEN_LOG_TAIL_BYTES));
						readSync(handle, tail, 0, tail.length, size - tail.length);
						writeFileSync(join(evidence, basename(log)), tail, { mode: 0o600 });
					} finally {
						closeSync(handle);
					}
				}
				let launch = "";
				try {
					const variable = readFileSync(`/proc/${latest.pid}/environ`, "utf8")
						.split("\0")
						.find((entry) => entry.startsWith(`${LAUNCH_ENV}=`));
					const value = variable?.slice(LAUNCH_ENV.length + 1) ?? "";
					if (isStateToken(value)) launch = value;
				} catch {}
				if (card !== null && !same && card.messageId !== null) {
					const retired = card.messageId;
					detach(() => settleKeyboard(retired, closedKeyboard("Superseded")), "frozen card retire");
				}
				const raised: FrozenCard = {
					pid: latest.pid,
					probe: verdict.probe,
					at: Date.now(),
					shown: verdict.shown,
					token: latest.renderToken,
					evidence,
					launch,
					record: latest,
					messageId: same ? card.messageId : null,
					text: "",
					restartingAt: 0,
					error: "",
					dismissed: false,
					drewAgain: false,
				};
				writePrivateJson(FROZEN_CARD_DIR, `${id}.json`, raised);
				pi.logger.warn("notify-telegram: a session's terminal looks frozen", {
					id,
					pid: latest.pid,
					probe: verdict.probe,
					evidence,
				});
			}
			for (const key of paneProbes.keys()) if (!probed.has(key)) paneProbes.delete(key);
		} finally {
			frozenProbeInFlight = false;
		}
	}

	/** Sends or edits each frozen card whose text changed. Only the poller renders them, like the crash cards. */
	async function redrawFrozenCards(): Promise<void> {
		if (config === null || frozenRenderInFlight) return;
		const cfg = config;
		frozenRenderInFlight = true;
		try {
			for (const entry of listJson(FROZEN_CARD_DIR)) {
				const id = entry.slice(0, -5);
				const card = readFrozen(id);
				if (card === null) continue;
				const { record } = card;
				const restarted = runsAgain(id, card);
				if (restarted) removeStatePath(RESTART_HOLD_DIR, `${id}.json`);
				const exited = !restarted && !processRuns(card.pid);
				const restarting = frozenInFlight.has(id) || Date.now() - card.restartingAt < RESUME_START_MS;
				const outcome = restarted
					? "\u2705 restarted"
					: card.dismissed
						? "dismissed"
						: restarting
							? "\u25B6\uFE0F restarting"
							: card.error.length > 0
								? `\u26A0\uFE0F ${card.error}`
								: card.restartingAt > 0
									? "\u26A0\uFE0F did not come back within a minute"
									: exited
										? "its process exited"
										: card.drewAgain
											? "\u2705 it drew again by itself"
											: "";
				const title = crashTitle(record);
				const offered = !restarted && !card.dismissed && !exited && !card.drewAgain && !restarting && id.length <= 61;
				const rows: InlineButton[][] = offered
					? [
							[{ text: buttonText(`Restart ${title}`), callback_data: `zr:${id}`, style: "success" }],
							[{ text: "Dismiss", callback_data: `zd:${id}` }],
						]
					: !card.text.includes("callback_data")
						? []
						: card.dismissed
							? chosenKeyboard(["Dismiss"])
							: restarting || (restarted && card.restartingAt > 0)
								? chosenKeyboard([`Restart ${title}`])
								: closedKeyboard(restarted ? "Running again" : exited ? "Process exited" : "Drew again");
				const tab =
					record.tmux !== "" && record.tmuxWindow !== null ? inTab(`${record.tmux}:${record.tmuxWindow}`) : "";
				const what =
					card.probe === "render"
						? `stopped drawing its terminal. Its pane still shows \`${card.shown}\` while the session has drawn \`${card.token}\` since`
						: "stopped taking input. A key typed into it changed neither its editor nor its pane for a minute";
				const text = [
					`\u{1F9CA} **${title}**${tab} \u00B7 \`${homeRelative(record.cwd)}\` ${what}. Noticed ${relativeTime(card.at)}.`,
					`Evidence: \`${homeRelative(card.evidence)}\``,
					...(outcome.length > 0 ? [outcome] : []),
					...(offered ? ["", "Restart reopens it with `omp --resume` in the same pane."] : []),
				].join("\n");
				const shown = JSON.stringify({ text, rows });
				if (shown === card.text) continue;
				const body = {
					chat_id: cfg.chatId,
					text: toTelegramHtml(fitToTelegram(text, "")),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: rows },
				};
				let refusal = "";
				const noteRefusal = (failure: TelegramFailure): void => {
					refusal = failure.description;
					pi.logger.warn("telegram call failed", { ...failure });
				};
				const sent =
					card.messageId === null
						? await callTelegramRaw<TelegramMessage>(cfg, "sendMessage", body, 15_000, noteRefusal)
						: await callTelegramRaw(
								cfg,
								"editMessageText",
								{ ...body, message_id: card.messageId },
								15_000,
								noteRefusal,
							);
				// A tap or a probe may have changed the card during the send, and only the message id and text are this render's.
				const latest = readFrozen(id);
				if (latest === null || latest.pid !== card.pid) continue;
				if (sent === null) {
					const verdict = editVerdict(refusal);
					if (card.messageId !== null && verdict === "gone") {
						writePrivateJson(FROZEN_CARD_DIR, entry, { ...latest, messageId: null, text: "" });
					} else if (verdict === "current") {
						writePrivateJson(FROZEN_CARD_DIR, entry, { ...latest, text: shown });
					}
					continue;
				}
				const messageId = card.messageId ?? (sent as TelegramMessage).message_id;
				writePrivateJson(FROZEN_CARD_DIR, entry, { ...latest, messageId, text: shown });
			}
		} finally {
			frozenRenderInFlight = false;
		}
	}

	/**
	 * Respawns the frozen session's own pane with its resume, then kills the old process if tmux left it running.
	 * Returns the reason it failed, empty on success.
	 */
	async function respawnFrozen(id: string, card: FrozenCard): Promise<string> {
		const { record } = card;
		if (!existsSync(record.cwd)) return "its folder is gone";
		const pane = await paneOf(record);
		if (pane === "") return "its pane is gone";
		// The dying process keeps its record and open questions for the resume, and the reaper leaves it alone.
		const marker = { at: Date.now(), pid: card.pid };
		writePrivateJson(RESTART_MARKER_DIR, `${id}.json`, marker);
		writePrivateJson(RESTART_HOLD_DIR, `${id}.json`, marker);
		const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
		const command = ["omp", ...record.argv, "--resume", id].map(quote).join(" ");
		const env = card.launch === "" ? [] : ["-e", `${LAUNCH_ENV}=${card.launch}`];
		const respawned = await run("tmux", ["respawn-pane", "-k", "-t", pane, "-c", record.cwd, ...env, command], 10_000);
		if (!respawned.ok) {
			removeStatePath(RESTART_MARKER_DIR, `${id}.json`);
			removeStatePath(RESTART_HOLD_DIR, `${id}.json`);
			return `tmux refused the respawn: ${clip(respawned.stderr, 120)}`;
		}
		const deadline = monotonicMs() + FROZEN_EXIT_WAIT_MS;
		while (processRuns(card.pid) && monotonicMs() < deadline) await sleepMs(100);
		// Two processes on one transcript corrupt it, so the old one goes even when it ignores the hangup.
		if (processRuns(card.pid)) {
			try {
				process.kill(card.pid, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
		}
		return "";
	}

	async function answerFrozenCallback(cfg: Config, callback: TelegramCallbackQuery): Promise<void> {
		const data = callback.data ?? "";
		const id = data.slice(3);
		const card = readFrozen(id);
		let toast: string;
		let restart: (() => Promise<void>) | null = null;
		if (card === null) {
			settleStaleTap(callback.message?.message_id, "No longer on record");
			toast = "That frozen session is no longer on record.";
		} else if (runsAgain(id, card)) {
			toast = "That session already runs again.";
		} else if (data.startsWith("zd:")) {
			writePrivateJson(FROZEN_CARD_DIR, `${id}.json`, { ...card, dismissed: true });
			toast = "Dismissed. The session keeps running as it is.";
		} else if (card.dismissed) {
			toast = "That freeze was dismissed. omp --resume still reopens it by hand.";
		} else if (frozenInFlight.has(id) || Date.now() - card.restartingAt < RESUME_START_MS) {
			toast = ALREADY_STARTING;
		} else if (!processRuns(card.pid)) {
			toast = "That process has exited.";
		} else if (card.drewAgain) {
			toast = "That session drew again by itself, so nothing was restarted.";
		} else {
			frozenInFlight.add(id);
			writePrivateJson(FROZEN_CARD_DIR, `${id}.json`, { ...card, restartingAt: Date.now(), error: "" });
			restart = async () => {
				const respawned = respawnFrozen(id, card).finally(() => frozenInFlight.delete(id));
				const [error] = await Promise.all([respawned, redrawFrozenCards()]);
				const current = readFrozen(id);
				if (current !== null && current.pid === card.pid && error !== "") {
					writePrivateJson(FROZEN_CARD_DIR, `${id}.json`, { ...current, restartingAt: 0, error });
				}
				await redrawFrozenCards();
			};
			toast = `Restarting ${crashTitle(card.record)}.`;
		}
		await callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callback.id, text: toast }, 10_000);
		// A frozen poller restarts its own pane, so the toast goes out before the respawn ends this process.
		detach(restart ?? (() => redrawFrozenCards()), restart === null ? "frozen cards" : "frozen restart");
	}

	async function sendDependencyGraph(cfg: Config, filter: string): Promise<void> {
		const now = Date.now();
		const { nodes, prs } = graphSnapshot();
		const selected = selectNodes(nodes, prs, filter, now);
		let note = "";
		if (selected.length > 0) {
			const rendered = await renderMermaid(toMermaid(selected, prs, now));
			if (rendered.ok) {
				const size = pngSize(rendered.png);
				const photo =
					rendered.png.byteLength <= PHOTO_MAX_BYTES &&
					size !== null &&
					Math.max(size.width, size.height) <= PHOTO_MAX_SIDE;
				const sent = await uploadTelegram(
					cfg,
					photo ? "sendPhoto" : "sendDocument",
					{ chat_id: cfg.chatId, caption: filter.length > 0 ? `Dependencies matching ${filter}` : "Dependencies" },
					[{ field: photo ? "photo" : "document", name: "dependencies.png", data: rendered.png }],
				);
				if (sent === null) note = "The diagram could not be uploaded.";
			} else {
				note = rendered.error;
			}
		}
		const heading =
			filter.length > 0 ? `\u{1F578}\uFE0F Dependencies matching "${filter}"` : "\u{1F578}\uFE0F Dependencies";
		const body = [heading, statusList(selected, prs), note].filter((part) => part.length > 0).join("\n\n");
		// A year of dependencies outgrows one message, and a cut list would hide exactly the oldest work.
		const chunks: string[] = [];
		let chunk = "";
		for (const line of body.split("\n")) {
			const next = chunk.length === 0 ? line : `${chunk}\n${line}`;
			if (chunk.length > 0 && toTelegramHtml(next).length > STATUS_CHUNK_MAX) {
				chunks.push(chunk);
				chunk = line;
			} else {
				chunk = next;
			}
		}
		if (chunk.trim().length > 0) chunks.push(chunk);
		for (const part of chunks) {
			await callTelegram(
				cfg,
				"sendMessage",
				{
					chat_id: cfg.chatId,
					text: toTelegramHtml(fitToTelegram(part, "")),
					parse_mode: "HTML",
					link_preview_options: { is_disabled: true },
				},
				15_000,
			);
		}
	}

	async function findPr(node: LedgerNode): Promise<string | undefined> {
		if (node.repo === undefined || node.branch === undefined) return undefined;
		const colon = node.branch.indexOf(":");
		const owner = colon > 0 ? node.branch.slice(0, colon).toLowerCase() : undefined;
		const head = colon > 0 ? node.branch.slice(colon + 1) : node.branch;
		const listed = await run("gh", [
			"pr",
			"list",
			"--repo",
			node.repo,
			"--head",
			head,
			"--state",
			"all",
			"--json",
			"number,url,headRepositoryOwner",
			"--limit",
			"20",
		]);
		if (!listed.ok) {
			pi.logger.warn("notify-telegram: gh pr list failed", { repo: node.repo, stderr: clip(listed.stderr, 200) });
			return undefined;
		}
		try {
			const rows = JSON.parse(listed.stdout) as Array<{ url?: unknown; headRepositoryOwner?: { login?: unknown } }>;
			const match = rows.find(
				(row) =>
					typeof row.url === "string" &&
					(owner === undefined ||
						(typeof row.headRepositoryOwner?.login === "string" &&
							row.headRepositoryOwner.login.toLowerCase() === owner)),
			);
			return match?.url as string | undefined;
		} catch {
			return undefined;
		}
	}

	/** The session directories under `root`, each holding one session's watch or subscription files. */
	function listSessionDirs(root: string): string[] {
		if (!existsSync(root)) return [];
		return readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	}

	/** The stored state of a watch file, or null when it does not hold one. */
	function prWatchOf(raw: unknown): PrWatch | null {
		if (raw === null || typeof raw !== "object") return null;
		const w = raw as Record<string, unknown>;
		if (typeof w.owner !== "string" || typeof w.name !== "string") return null;
		if (!OWNER_PART.test(w.owner) || !NAME_PART.test(w.name)) return null;
		if (!Number.isSafeInteger(w.number) || (w.number as number) <= 0) return null;
		if (typeof w.url !== "string" || !isStateToken(w.by) || typeof w.at !== "number") return null;
		if (typeof w.seeded !== "boolean") return null;
		// A file without `ended` holds a live watch.
		if (w.ended !== undefined && typeof w.ended !== "boolean") return null;
		if (w.head !== null && typeof w.head !== "string") return null;
		const redChecks = w.redChecks ?? [];
		if (!Array.isArray(redChecks) || !redChecks.every((name) => typeof name === "string")) return null;
		if (typeof w.greenSent !== "boolean") return null;
		if (!Array.isArray(w.reviews) || !w.reviews.every((id) => typeof id === "string")) return null;
		const comments = w.comments ?? null;
		if (comments !== null && (!Array.isArray(comments) || !comments.every((id) => typeof id === "string"))) {
			return null;
		}
		return {
			url: w.url as string,
			owner: w.owner,
			name: w.name,
			number: w.number as number,
			by: w.by as string,
			at: w.at as number,
			seeded: w.seeded as boolean,
			ended: w.ended === true,
			head: w.head as string | null,
			redChecks,
			greenSent: w.greenSent as boolean,
			// A watch file without the field has reported no conflict.
			conflictSent: w.conflictSent === true,
			reviews: w.reviews as string[],
			comments: comments as string[] | null,
			base: typeof w.base === "string" ? w.base : null,
			baseOid: typeof w.baseOid === "string" ? w.baseOid : null,
			baseSince: typeof w.baseSince === "number" ? w.baseSince : w.at,
			parentMerge: typeof w.parentMerge === "number" ? w.parentMerge : null,
		};
	}

	/**
	 * Makes a session watch the pull request at `url`. An unseeded watch takes what is already true at its first poll
	 * as known, and a fresh one, for a pull request the session has seen nothing of, reports it.
	 */
	function ensureWatch(session: string, url: string, fresh = false): void {
		const key = prWatchKeyOf(url);
		if (key === null) return;
		const dir = join(WATCH_DIR, session);
		const name = prWatchName(key.owner, key.name, key.number);
		if (existsSync(join(dir, `${name}.json`))) return;
		writePrivateJson(dir, `${name}.json`, {
			url,
			owner: key.owner,
			name: key.name,
			number: key.number,
			by: session,
			at: Date.now(),
			seeded: fresh,
			ended: false,
			head: null,
			redChecks: [],
			greenSent: false,
			conflictSent: false,
			reviews: [],
			comments: [],
			base: null,
			baseOid: null,
			baseSince: Date.now(),
			parentMerge: null,
		} satisfies PrWatch);
	}

	/** The branches `session` pushed within the wait, each looked up for a pull request opened for it. */
	function pushedBranchesOf(session: string): PushedBranch[] {
		const raw = readJsonFile(join(PUSHED_DIR, `${session}.json`));
		const now = Date.now();
		return Array.isArray(raw) ? (raw as PushedBranch[]).filter((pushed) => now - pushed.at <= PUSH_WAIT_MS) : [];
	}

	/** Remembers the branches a session pushed, so a pull request opened for one later is watched for it. */
	function recordPushes(session: string, found: Omit<PushedBranch, "at">[]): void {
		const byKey = new Map<string, PushedBranch>();
		for (const pushed of [...pushedBranchesOf(session), ...found.map((branch) => ({ ...branch, at: Date.now() }))]) {
			byKey.set(`${pushed.owner}/${pushed.name}\u0000${pushed.branch}`, pushed);
		}
		writePrivateJson(PUSHED_DIR, `${session}.json`, [...byKey.values()]);
	}

	/**
	 * Watches, fresh, each open pull request opened for a branch a session pushed. Run by the lock holder only, and a run
	 * overlapping a slow one or a lock handover only repeats writes that never overwrite a watch.
	 */
	async function pollPushedBranches(): Promise<void> {
		const waiting: { session: string; pushed: PushedBranch[] }[] = [];
		for (const entry of listJson(PUSHED_DIR)) {
			const session = entry.slice(0, -".json".length);
			const pushed = pushedBranchesOf(session);
			if (pushed.length > 0) waiting.push({ session, pushed });
			else if (!isLiveSession(session)) removeStatePath(PUSHED_DIR, entry);
		}
		if (waiting.length === 0) return;
		// A pull request for a pushed branch is opened after the push, so the search starts a day before the oldest.
		const oldest = Math.min(...waiting.flatMap(({ pushed }) => pushed.map((branch) => branch.at)));
		const since = new Date(oldest - 86_400_000).toISOString().slice(0, 10);
		const heads = new Map<string, string>();
		let after = "";
		for (let page = 0; page < PUSHED_SEARCH_PAGES; page++) {
			const cursor = after === "" ? "" : `, after: ${JSON.stringify(after)}`;
			const query = `query { search(query: ${JSON.stringify(`is:pr is:open author:@me created:>=${since}`)}, type: ISSUE, first: 100${cursor}) { pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { url headRefName headRepository { nameWithOwner } } } } }`;
			const searched = await run("gh", ["api", "graphql", "-f", `query=${query}`], 60_000);
			let answer: PushedSearchAnswer = {};
			try {
				answer = JSON.parse(searched.stdout);
			} catch {}
			const result = answer.data?.search;
			if (result === undefined) {
				pi.logger.warn("notify-telegram: the search for pull requests of pushed branches failed", {
					stderr: clip(searched.stderr, 200),
				});
				return;
			}
			for (const node of result.nodes) {
				// A pull request whose head repository was deleted has no branch to match.
				if (node.headRepository !== null) {
					heads.set(`${node.headRepository.nameWithOwner.toLowerCase()}\u0000${node.headRefName}`, node.url);
				}
			}
			if (!result.pageInfo.hasNextPage) break;
			after = result.pageInfo.endCursor;
		}
		for (const { session, pushed } of waiting) {
			for (const branch of pushed) {
				const url = heads.get(`${`${branch.owner}/${branch.name}`.toLowerCase()}\u0000${branch.branch}`);
				if (url !== undefined) ensureWatch(session, url, true);
			}
		}
	}

	/** Removes the watch and subscription directories whose session has gone stale, at most once a day. */
	function sweepWatches(): void {
		const now = Date.now();
		if (now - lastWatchPrune < GRAPH_PRUNE_MS) return;
		lastWatchPrune = now;
		for (const root of [WATCH_DIR, OPENING_WATCH_DIR, RELEASE_WATCH_DIR]) {
			for (const session of listSessionDirs(root)) {
				if (isLiveSession(session)) continue;
				const dir = join(root, session);
				const newest = Math.max(
					readNode(session)?.updatedAt ?? 0,
					readPr(session)?.changedAt ?? 0,
					...listJson(dir).map((entry) => {
						const at = (readJsonFile(join(dir, entry)) as { at?: unknown } | null)?.at;
						return typeof at === "number" ? at : 0;
					}),
				);
				if (now - newest > GRAPH_RETENTION_MS) removeStatePath(root, session);
			}
		}
	}

	/** The stored state of an opening subscription file, or null when it does not hold one. */
	function openingWatchOf(raw: unknown): OpeningWatch | null {
		if (raw === null || typeof raw !== "object") return null;
		const w = raw as Record<string, unknown>;
		if (typeof w.id !== "string" || typeof w.owner !== "string" || typeof w.name !== "string") return null;
		if (!OWNER_PART.test(w.owner) || !NAME_PART.test(w.name)) return null;
		if (!isStateToken(w.by) || typeof w.at !== "number" || !Number.isSafeInteger(w.after)) return null;
		const filter = [w.author, w.head, w.label, w.title];
		if (!filter.every((value) => value === null || typeof value === "string")) return null;
		return {
			id: w.id,
			owner: w.owner,
			name: w.name,
			author: w.author as string | null,
			head: w.head as string | null,
			label: w.label as string | null,
			title: w.title as string | null,
			by: w.by,
			at: w.at,
			after: w.after as number,
		};
	}

	/** The stored state of a release subscription file, or null when it does not hold one. */
	function releaseWatchOf(raw: unknown): ReleaseWatch | null {
		if (raw === null || typeof raw !== "object") return null;
		const w = raw as Record<string, unknown>;
		if (typeof w.id !== "string" || !(RELEASE_REGISTRIES as readonly unknown[]).includes(w.registry)) return null;
		if (typeof w.package !== "string" || typeof w.prereleases !== "boolean" || typeof w.checked !== "string") {
			return null;
		}
		if (!isStateToken(w.by) || typeof w.at !== "number") return null;
		const registry = w.registry as ReleaseRegistry;
		if (registry === "crates.io" && !CRATE_NAME.test(w.package)) return null;
		if (registry === "github" && githubRepoOf(w.package) === null) return null;
		const requires = w.requires as Partial<Requires> | null | undefined;
		if (
			requires !== null &&
			(typeof requires?.crate !== "string" || (requires.req !== null && typeof requires.req !== "string"))
		) {
			return null;
		}
		return {
			id: w.id,
			registry,
			package: w.package,
			prereleases: w.prereleases,
			requires: requires === null ? null : { crate: requires.crate as string, req: requires.req as string | null },
			by: w.by,
			at: w.at,
			checked: w.checked,
		};
	}

	/** Every valid subscription file under `root`, a malformed one discarded with a warning. */
	function readSubscriptions<T>(
		root: string,
		parse: (raw: unknown) => T | null,
	): { session: string; entry: string; watch: T }[] {
		const out: { session: string; entry: string; watch: T }[] = [];
		for (const session of listSessionDirs(root)) {
			for (const entry of listJson(join(root, session))) {
				const watch = parse(readJsonFile(join(root, session, entry)));
				if (watch === null) {
					removeStatePath(join(root, session), entry);
					pi.logger.warn("notify-telegram: discarded a malformed subscription", { file: join(root, session, entry) });
					continue;
				}
				out.push({ session, entry, watch });
			}
		}
		return out;
	}

	/**
	 * Runs one batched repository query per `WATCH_QUERY_BATCH` repositories, keyed by `owner/name` in lower case. A
	 * failed batch leaves its repositories out.
	 */
	async function queryRepositories<T>(
		repositories: readonly { owner: string; name: string }[],
		build: (entries: readonly RepositoryQueryEntry[]) => string,
		parse: (answer: RepositoryQueryAnswer, aliases: readonly string[]) => Map<string, RepositoryFetch<T>> | null,
		what: string,
	): Promise<Map<string, RepositoryFetch<T>>> {
		const unique = new Map<string, { owner: string; name: string }>();
		for (const repository of repositories) {
			const key = `${repository.owner}/${repository.name}`.toLowerCase();
			if (!unique.has(key)) unique.set(key, repository);
		}
		const entries = [...unique.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, repository], index) => ({ key, alias: `r${index}`, ...repository }));
		const fetched = new Map<string, RepositoryFetch<T>>();
		for (let start = 0; start < entries.length; start += WATCH_QUERY_BATCH) {
			const batch = entries.slice(start, start + WATCH_QUERY_BATCH);
			const queried = await run("gh", ["api", "graphql", "-f", `query=${build(batch)}`], 120_000);
			let answer: RepositoryQueryAnswer = {};
			try {
				answer = JSON.parse(queried.stdout);
			} catch {}
			const answered = parse(
				answer,
				batch.map((entry) => entry.alias),
			);
			if (answered === null) {
				pi.logger.warn(`notify-telegram: a ${what} query failed, so its subscriptions wait for the next poll`, {
					repositories: batch.length,
					stderr: clip(queried.stderr, 200),
				});
				continue;
			}
			for (const entry of batch) {
				const result = answered.get(entry.alias);
				if (result !== undefined) fetched.set(entry.key, result);
			}
		}
		return fetched;
	}

	/** The parts of an `owner/name` repository, or null when it is not one. */
	function githubRepoOf(text: string): { owner: string; name: string } | null {
		const [owner, name, ...rest] = text.split("/");
		if (owner === undefined || name === undefined || rest.length > 0) return null;
		return OWNER_PART.test(owner) && NAME_PART.test(name) ? { owner, name } : null;
	}

	let lastCratesRequest = Number.NEGATIVE_INFINITY;

	/** One crates.io API call, spaced from the previous one, with status 0 when no answer came. */
	async function cratesGet(path: string): Promise<{ status: number; body: unknown }> {
		const wait = lastCratesRequest + CRATES_GAP_MS - monotonicMs();
		if (wait > 0) await sleepMs(wait);
		lastCratesRequest = monotonicMs();
		try {
			const response = await fetch(`${CRATES_API}${path}`, {
				headers: { "User-Agent": CRATES_USER_AGENT, Accept: "application/json" },
				signal: AbortSignal.timeout(30_000),
			});
			let body: unknown = null;
			try {
				body = await response.json();
			} catch {}
			return { status: response.status, body };
		} catch {
			return { status: 0, body: null };
		}
	}

	/** The newest versions of a crate, null when crates.io gave no usable answer, gone when it has no such crate. */
	async function crateVersions(crate: string): Promise<{ versions: ReleaseVersion[] | null; status: number }> {
		const answer = await cratesGet(`/crates/${encodeURIComponent(crate)}/versions?per_page=20&sort=date`);
		return { versions: answer.status === 200 ? crateVersionsOf(answer.body, crate) : null, status: answer.status };
	}

	/** The dependencies of one crate version, null when crates.io gave no usable answer. */
	async function crateDependencies(
		crate: string,
		version: string,
	): Promise<{ dependencies: CrateDependency[] | null; status: number }> {
		const answer = await cratesGet(`/crates/${encodeURIComponent(crate)}/${encodeURIComponent(version)}/dependencies`);
		return { dependencies: answer.status === 200 ? crateDependenciesOf(answer.body) : null, status: answer.status };
	}

	/** Writes a subscription's report for its session and raises the resume card of an ended one. */
	function deliverSubscription(session: string, item: PendingItem): void {
		writePrivateJson(
			join(PENDING_DIR, session),
			`p-${Date.now()}-${randomUUID().replaceAll("-", "").slice(0, 12)}.json`,
			item,
		);
		if (!isLiveSession(session)) detach(() => raiseResumeCard(session), "resume card");
	}

	/**
	 * Reports, once, the first pull request opened on a subscribed repository after the subscription that meets its
	 * filter, and ends the subscription. An open one is then watched for the session.
	 */
	async function pollOpenings(): Promise<void> {
		if (openingPollInFlight) return;
		openingPollInFlight = true;
		try {
			const subscriptions = readSubscriptions(OPENING_WATCH_DIR, openingWatchOf);
			if (subscriptions.length === 0) return;
			const fetched = await queryRepositories(
				subscriptions.map(({ watch }) => watch),
				buildOpeningQuery,
				parseOpeningQuery,
				"pull request opening",
			);
			// The query can outlast a lock handover or a change to a subscription, so only the holder writes, and only
			// over the state it read before the query.
			if (!ownsLock()) return;
			let order = 0;
			for (const { session, entry, watch } of subscriptions) {
				const current = openingWatchOf(readJsonFile(join(OPENING_WATCH_DIR, session, entry)));
				if (current === null || JSON.stringify(current) !== JSON.stringify(watch)) continue;
				const got = fetched.get(`${watch.owner}/${watch.name}`.toLowerCase());
				if (got === undefined || (got.items === null && !got.gone)) continue;
				const filter = describeFilter(watch);
				const base = { kind: "opened", at: Date.now() + order, owner: watch.owner, name: watch.name, filter } as const;
				let item: PendingItem;
				if (got.items === null) {
					item = { ...base, event: "gone" };
				} else {
					const match = nextOpening(watch, got.items);
					if (match === null) continue;
					item = {
						...base,
						event: "opened",
						number: match.number,
						url: match.url,
						title: clip(match.title, 300),
						author: match.author ?? "an unknown author",
						head: match.head,
						state: match.state,
						isDraft: match.isDraft,
					};
					// The session has seen nothing of it, so the watch reports what already happened on it.
					if (match.state === "OPEN") ensureWatch(session, match.url, true);
				}
				order += 1;
				// The report is written before the subscription goes, so a crash in between repeats it rather than losing it.
				deliverSubscription(session, item);
				removeStatePath(join(OPENING_WATCH_DIR, session), entry);
			}
		} finally {
			openingPollInFlight = false;
		}
	}

	/**
	 * Reports, once, the first version of a subscribed package published after the subscription that is not yanked,
	 * is a pre-release only when asked for, and meets its `requires`, and ends the subscription.
	 */
	async function pollReleases(): Promise<void> {
		if (releasePollInFlight) return;
		releasePollInFlight = true;
		try {
			const subscriptions = readSubscriptions(RELEASE_WATCH_DIR, releaseWatchOf);
			if (subscriptions.length === 0) return;
			const github = await queryRepositories(
				subscriptions.flatMap(({ watch }) =>
					watch.registry === "github" ? [githubRepoOf(watch.package) as { owner: string; name: string }] : [],
				),
				buildReleaseQuery,
				parseReleaseQuery,
				"GitHub release",
			);
			const crates = new Map<string, RepositoryFetch<ReleaseVersion>>();
			const dependencies = new Map<string, CrateDependency[]>();
			// crates.io answers 429 when asked too often, and then nothing more is asked of it this poll.
			let throttled = false;
			const crateNames = [
				...new Set(
					subscriptions.flatMap(({ watch }) => (watch.registry === "crates.io" ? [watch.package.toLowerCase()] : [])),
				),
			].sort();
			for (const crate of crateNames) {
				const { versions, status } = await crateVersions(crate);
				if (status === 404) crates.set(crate, { items: null, gone: true, error: "" });
				else if (versions !== null) crates.set(crate, { items: versions, gone: false, error: "" });
				else {
					pi.logger.warn("notify-telegram: crates.io gave no versions, so its subscriptions wait for the next poll", {
						crate,
						status,
					});
					if (status === 429) {
						throttled = true;
						break;
					}
				}
			}
			const decisions: {
				session: string;
				entry: string;
				watch: ReleaseWatch;
				item: PendingItem | null;
				checked: string;
			}[] = [];
			let order = 0;
			for (const { session, entry, watch } of subscriptions) {
				const key = watch.package.toLowerCase();
				const got = watch.registry === "github" ? github.get(key) : crates.get(key);
				if (got === undefined || (got.items === null && !got.gone)) continue;
				const base = {
					kind: "release",
					at: Date.now() + order,
					registry: watch.registry,
					package: watch.package,
				} as const;
				if (got.items === null) {
					order += 1;
					decisions.push({ session, entry, watch, item: { ...base, event: "gone" }, checked: watch.checked });
					continue;
				}
				const crate = watch.package.toLowerCase();
				let next = nextRelease(watch, got.items, (version) => dependencies.get(`${crate}@${version}`));
				while (next.missing !== null && !throttled) {
					const missing = next.missing;
					const fetchedDependencies = await crateDependencies(crate, missing);
					if (fetchedDependencies.dependencies === null) {
						pi.logger.warn("notify-telegram: crates.io gave no dependencies, so the version is judged next poll", {
							crate,
							version: missing,
							status: fetchedDependencies.status,
						});
						throttled = fetchedDependencies.status === 429;
						break;
					}
					dependencies.set(`${crate}@${missing}`, fetchedDependencies.dependencies);
					next = nextRelease(watch, got.items, (version) => dependencies.get(`${crate}@${version}`));
				}
				const report = next.report;
				const item: PendingItem | null =
					report === null
						? null
						: {
								...base,
								event: "published",
								version: report.version,
								publishedAt: report.publishedAt,
								url: report.url,
								prerelease: report.prerelease,
								requires: watch.requires === null ? "" : describeRequires(watch.requires),
							};
				if (item !== null) order += 1;
				decisions.push({ session, entry, watch, item, checked: next.checked });
			}
			// The fetches can outlast a lock handover or a change to a subscription, so only the holder writes, and only
			// over the state it read before them.
			if (!ownsLock()) return;
			for (const { session, entry, watch, item, checked } of decisions) {
				const current = releaseWatchOf(readJsonFile(join(RELEASE_WATCH_DIR, session, entry)));
				if (current === null || JSON.stringify(current) !== JSON.stringify(watch)) continue;
				if (item === null) {
					if (checked !== watch.checked)
						writePrivateJson(join(RELEASE_WATCH_DIR, session), entry, { ...watch, checked });
					continue;
				}
				deliverSubscription(session, item);
				removeStatePath(join(RELEASE_WATCH_DIR, session), entry);
			}
		} finally {
			releasePollInFlight = false;
		}
	}

	/** The runs of a workflow not to report again, or null before its first poll. */
	function reportedRunsOf(entry: string): Set<number> | null {
		const reported = (readJsonFile(join(WORKFLOW_RUN_DIR, entry)) as { reported?: unknown } | null)?.reported;
		return Array.isArray(reported) ? new Set(reported.filter((id): id is number => typeof id === "number")) : null;
	}

	function writeReportedRuns(entry: string, reported: Iterable<number>): void {
		const newest = [...reported].sort((a, b) => b - a).slice(0, REPORTED_RUNS_MAX);
		writePrivateJson(WORKFLOW_RUN_DIR, entry, { reported: newest });
	}

	/** A GitHub API answer as `parse` reads it, null with a warning when there is none. */
	async function workflowAnswer<T>(path: string, parse: (body: unknown) => T | null): Promise<T | null> {
		const answer = await run("gh", ["api", path], 60_000);
		let parsed: T | null = null;
		try {
			parsed = answer.ok ? parse(JSON.parse(answer.stdout)) : null;
		} catch {}
		if (parsed === null) {
			pi.logger.warn("notify-telegram: a workflow run query failed, so its workflow waits for the next poll", {
				path,
				stderr: clip(answer.stderr, 200),
			});
		}
		return parsed;
	}

	/**
	 * Sends one message for each run of a configured workflow on `main` that ended red. The first poll of a workflow
	 * only records the runs that had already ended.
	 */
	async function pollWorkflowRuns(): Promise<void> {
		const cfg = config;
		if (workflowPollInFlight || cfg === null) return;
		workflowPollInFlight = true;
		try {
			for (const workflow of cfg.github.alertWorkflows) {
				const repo = `repos/${workflow.owner}/${workflow.name}/actions`;
				const entry = `${workflow.owner}+${workflow.name}+${workflow.file}.json`;
				const runs = await workflowAnswer(
					`${repo}/workflows/${workflow.file}/runs?branch=main&per_page=20`,
					workflowRunsOf,
				);
				if (runs === null) continue;
				// A fetch or a send can outlast a lock handover, so only the holder sends and writes.
				if (!ownsLock()) return;
				const known = reportedRunsOf(entry);
				if (known === null) {
					writeReportedRuns(
						entry,
						runs.filter((ended) => ended.status === "completed").map((ended) => ended.id),
					);
					continue;
				}
				for (const red of redRuns(runs, known)) {
					const jobs = await workflowAnswer(`${repo}/runs/${red.id}/jobs?per_page=100`, failedJobsOf);
					if (jobs === null) continue;
					if (!ownsLock()) return;
					// Recorded once Telegram has the message, so a crash in between repeats it rather than losing it.
					if ((await sendTaskMessage(cfg, redRunText(workflow, red, jobs))) === null) continue;
					known.add(red.id);
					writeReportedRuns(entry, known);
				}
			}
		} finally {
			workflowPollInFlight = false;
		}
	}

	/** Calls GitHub's asynchronous merge API for the request's pull request. */
	function callMergeAsync(request: ApprovalRequest, method: "GET" | "PUT", rest: string[] = []): Promise<RunResult> {
		const path = `repos/${request.owner}/${request.name}/pulls/${request.number}/merge-async`;
		return run(
			"gh",
			[
				"api",
				"-X",
				method,
				method === "GET" ? `${path}/${request.mergeUuid}` : path,
				"-H",
				"X-GitHub-Api-Version: 2026-03-10",
				...rest,
			],
			ACTION_REQUEST_TIMEOUT_MS,
		);
	}

	/** Asks GitHub to squash the approved head, leaving a merge it has not finished to later polls. */
	async function startMerge(request: ApprovalRequest): Promise<void> {
		const result = await callMergeAsync(request, "PUT", [
			"-f",
			`sha=${request.sha}`,
			"-f",
			"merge_method=squash",
			"-f",
			"merge_action=direct_merge",
		]);
		const answer = mergeAnswer(result.stdout);
		if (answer?.status === "merged") await advanceApproval(request, "success");
		else if (answer?.status === "pending" && answer.head === request.sha)
			await changeRequest(request, { mergeUuid: answer.uuid });
		else {
			const error =
				answer === null
					? result.stderr || "GitHub returned an unreadable merge answer."
					: answer.status === "failed"
						? answer.message
						: `GitHub is already merging another head, ${answer.head}.`;
			await advanceApproval(request, "failure", { error: clip(error, 400) });
		}
	}

	/** Moves the base branch to the approved head, which GitHub records as the pull request's merge. */
	async function fastForwardBase(request: ApprovalRequest, base: string): Promise<void> {
		const branch = base.split("/").map(encodeURIComponent).join("/");
		const result = await run(
			"gh",
			[
				"api",
				"-X",
				"PATCH",
				`repos/${request.owner}/${request.name}/git/refs/heads/${branch}`,
				"-f",
				`sha=${request.sha}`,
				"-F",
				"force=false",
			],
			ACTION_REQUEST_TIMEOUT_MS,
		);
		if (result.ok) await advanceApproval(request, "success");
		else await advanceApproval(request, "failure", { error: clip(result.stderr, 400) });
	}

	/** Why the open pull requests below hold the merge back, empty when they do not, null when GitHub did not answer. */
	async function stackHoldOf(request: ApprovalRequest, data: WatchPrData): Promise<string | null> {
		if (data.openBelow === null) return null;
		if (data.openBelow.length === 0) return "";
		if (data.defaultBranch === "") return null;
		const listed = data.openBelow.map(({ number }) => `#${number}`).join(", ");
		if (data.base === data.defaultBranch || data.openBelow.some(({ isDraft }) => !isDraft))
			return `It waits for the open pull requests below it in its stack: ${listed}.`;
		const comparison = await githubJson<{ status?: unknown }>([
			"api",
			`repos/${request.owner}/${request.name}/compare/${data.baseOid}...${request.sha}`,
		]).catch(() => null);
		if (comparison === null) return null;
		return comparison.status === "ahead"
			? ""
			: `Only drafts are below it in its stack (${listed}), so it lands by fast-forwarding ${data.base}, which has moved on. Rebase the pull request and request approval again.`;
	}

	/** Compares the head's manifests with a base commit once, showing a changed answer on the card. */
	async function refreshDependencyHold(request: ApprovalRequest, base: string): Promise<ApprovalRequest | null> {
		if (request.dependencyBase === base) return request;
		const repo = `${request.owner}/${request.name}`;
		const { hold, settled } = await dependencyHoldOf(repo, base, { repo, ref: request.sha, sha: request.sha });
		const updated = await changeRequest(request, { dependencyHold: hold, dependencyBase: settled ? base : "" });
		if (updated === null || hold === request.dependencyHold) return updated;
		if (hold !== "") tellRequester(updated, `Merge remains armed for ${request.url}. ${hold}`);
		if (config !== null) {
			const cfg = config;
			detach(() => redrawRequestCard(cfg, updated), "approval card");
		}
		return updated;
	}

	/** Names the unresolved review threads of the request's pull request, or answers null when GitHub did not list them. */
	async function threadHoldOf(request: ApprovalRequest): Promise<string | null> {
		const result = await run(
			"gh",
			[
				"api",
				"graphql",
				"--paginate",
				"-f",
				`query=query($endCursor: String) { repository(owner: ${JSON.stringify(request.owner)}, name: ${JSON.stringify(request.name)}) { pullRequest(number: ${request.number}) { reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { isResolved comments(first: 1) { nodes { url } } } } } } }`,
				"--jq",
				".data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[0].url",
			],
			ACTION_REQUEST_TIMEOUT_MS,
		);
		if (!result.ok) return null;
		if (result.stdout === "") return "";
		const urls = result.stdout.split("\n");
		const listed = urls.slice(0, LISTED_THREADS_MAX);
		return [
			`It waits for ${urls.length === 1 ? "an unresolved review thread" : `${urls.length} unresolved review threads`}. Resolve ${urls.length === 1 ? "it" : "them"} on GitHub to release the merge.`,
			...listed.map((url) => `- ${url}`),
			...(urls.length > listed.length ? [`- ${urls.length - listed.length} more`] : []),
		].join("\n");
	}

	/** Settles a running merge from GitHub's result, giving up on one that stays unknown. */
	async function finishMerge(request: ApprovalRequest): Promise<void> {
		const answer = mergeAnswer((await callMergeAsync(request, "GET")).stdout);
		if (answer?.status === "merged") await advanceApproval(request, "success");
		else if (answer?.status === "failed")
			await advanceApproval(request, "failure", { error: clip(answer.message, 400) });
		else if (Date.now() - request.stateAt > MERGE_RESULT_TIMEOUT_MS)
			await advanceApproval(request, "failure", {
				error: "GitHub reported no merge result within ten minutes. The merge may still complete.",
			});
	}

	/** Rechecks each approved head against the complete watch verdict before spending permission. */
	async function pollMergeRequests(watch: PrWatch, data: WatchFetch["data"]): Promise<void> {
		const patchGreen =
			data?.contexts.some((context) =>
				context.__typename === "StatusContext"
					? context.context === "codecov/patch" && context.state === "SUCCESS"
					: context.name === "codecov/patch" && context.status === "COMPLETED" && context.conclusion === "SUCCESS",
			) ?? false;
		const requests = allRequests();
		const armed = requests.some(
			(request) =>
				isApproval(request) &&
				request.kind === "merge" &&
				request.state === "armed" &&
				request.owner === watch.owner &&
				request.name === watch.name &&
				request.number === watch.number,
		);
		const repository = `${watch.owner}/${watch.name}`.toLowerCase();
		const coveragePending =
			armed &&
			data !== null &&
			verdictOf(data) === "green" &&
			!patchGreen &&
			(await readCoverageTarget(repository, data.baseOid)).reported &&
			!(await lacksCoverageUpload(repository, data.headRefOid));
		if (data !== null)
			writePrivateJson(
				join(STATE_DIR, "merge-readiness"),
				`${prWatchName(watch.owner, watch.name, watch.number)}.json`,
				{
					head: data.headRefOid,
					mergeable: data.mergeable === "MERGEABLE",
					green:
						data.state === "OPEN" &&
						!data.isDraft &&
						verdictOf(data) === "green" &&
						data.checksHaveNextPage === false &&
						!coveragePending,
				},
			);
		for (const request of requests) {
			if (
				!isApproval(request) ||
				request.kind !== "merge" ||
				request.owner !== watch.owner ||
				request.name !== watch.name ||
				request.number !== watch.number
			)
				continue;
			if (data?.state === "MERGED") {
				await advanceApproval(request, "merged");
				continue;
			}
			if (data === null || data.state === "CLOSED") {
				await advanceApproval(request, "closed");
				continue;
			}
			if (data.headRefOid !== request.sha) {
				if (!["pending", "armed", "failed", "running"].includes(request.state)) continue;
				// GitHub can answer with the previous head for seconds after a push. A head the approved one descends
				// from is that older read, and the merge stays pinned to the approved head anyway.
				const comparison = await githubJson<{ status?: unknown }>([
					"api",
					`repos/${request.owner}/${request.name}/compare/${data.headRefOid}...${request.sha}`,
				]).catch(() => null);
				if (comparison === null || comparison.status === "ahead") continue;
				await advanceApproval(request, "moved");
				continue;
			}
			if (request.state === "running" && request.mergeUuid !== "") {
				await finishMerge(request);
				continue;
			}
			if (request.state !== "armed") continue;
			if (verdictOf(data) === "red") {
				if (request.redHead !== data.headRefOid) {
					const updated = await changeRequest(request, { redHead: data.headRefOid });
					if (updated !== null)
						tellRequester(updated, `Merge remains armed for ${request.url}. Checks are red for ${request.sha}.`);
				}
				continue;
			}
			if (data.mergeable === "CONFLICTING") {
				if (request.conflictHead !== data.headRefOid) {
					const updated = await changeRequest(request, { conflictHead: data.headRefOid });
					if (updated !== null)
						tellRequester(updated, `Merge remains armed for ${request.url}. The approved head has a merge conflict.`);
				}
				continue;
			}
			// The merge API also merges every open pull request below, and those have no approval here.
			const hold = await stackHoldOf(request, data);
			if (hold === null) continue;
			if (hold !== "") {
				if (request.stackHold !== hold) {
					const updated = await changeRequest(request, { stackHold: hold });
					if (updated !== null) tellRequester(updated, `Merge remains armed for ${request.url}. ${hold}`);
				}
				continue;
			}
			const compared = await refreshDependencyHold(request, data.baseOid);
			if (compared === null || compared.dependencyHold !== "") continue;
			if (
				verdictOf(data) !== "green" ||
				coveragePending ||
				data.checksHaveNextPage !== false ||
				data.mergeable !== "MERGEABLE" ||
				data.isDraft
			)
				continue;
			const threadHold = await threadHoldOf(compared);
			if (threadHold === null) continue;
			if (threadHold !== "") {
				if (compared.threadHold !== threadHold) {
					const updated = await changeRequest(compared, { threadHold });
					if (updated !== null) {
						tellRequester(updated, `Merge remains armed for ${request.url}. ${threadHold}`);
						if (config !== null) {
							const cfg = config;
							detach(() => redrawRequestCard(cfg, updated), "approval card");
						}
					}
				}
				continue;
			}
			const running = await advanceApproval(compared, "green", {
				launchPid: process.pid,
				error: "",
				mergeUuid: "",
			});
			if (running === null) continue;
			if (data.openBelow?.length) await fastForwardBase(running, data.base);
			else await startMerge(running);
		}
	}

	/** Launches the sessions waiting for a pull request once it merges, and closes their cards once it cannot. */
	async function advanceWaitingSession(cfg: Config, request: SessionRequest, fetched: WatchFetch): Promise<void> {
		if (fetched.data?.state === "OPEN" || (fetched.data === null && !fetched.gone)) return;
		if (fetched.data?.state !== "MERGED") {
			const error = `${request.after} ${fetched.gone ? "is gone" : "closed"} without merging.`;
			await settleActionRequest(
				cfg,
				request,
				"stale",
				`Nothing launched for the fresh session "${request.title}". ${error}`,
				{ error },
			);
			return;
		}
		if (request.state === "pending") {
			const merged = await changeRequest(request, { merged: true });
			if (merged !== null) detach(() => redrawRequestCard(cfg, merged), "session card");
			return;
		}
		const running = await changeRequest(request, {
			state: "running",
			stateAt: Date.now(),
			launchPid: process.pid,
			merged: true,
		});
		if (running === null) return;
		detach(() => redrawRequestCard(cfg, running), "session card");
		await runSessionRequest(cfg, running);
	}

	/** Fetches watched pull requests and sends each new event once. */
	async function pollWatches(): Promise<void> {
		if (watchPollInFlight) return;
		watchPollInFlight = true;
		try {
			const keyOf = (pr: Omit<WatchQueryEntry, "alias">) =>
				`${pr.owner}\u0000${pr.name}\u0000${String(pr.number).padStart(20, "0")}\u0000${pr.base ?? ""}`;
			const unique = new Map<string, Omit<WatchQueryEntry, "alias">>();
			const watches: { session: string; entry: string; watch: PrWatch }[] = [];
			for (const session of listSessionDirs(WATCH_DIR)) {
				for (const entry of listJson(join(WATCH_DIR, session))) {
					const watch = prWatchOf(readJsonFile(join(WATCH_DIR, session, entry)));
					if (watch === null) {
						removeStatePath(join(WATCH_DIR, session), entry);
						pi.logger.warn("notify-telegram: discarded a malformed pr watch", {
							file: join(WATCH_DIR, session, entry),
						});
						continue;
					}
					// An ended watch only keeps a later mention of its pull request from starting a second one.
					if (watch.ended) continue;
					const key = keyOf(watch);
					if (!unique.has(key))
						unique.set(key, { owner: watch.owner, name: watch.name, number: watch.number, base: watch.base });
					watches.push({ session, entry, watch });
				}
			}
			const waiting: { key: string; request: SessionRequest }[] = [];
			for (const request of allRequests()) {
				if (request.kind !== "session" || request.merged || !["pending", "armed"].includes(request.state)) continue;
				const target = prWatchKeyOf(request.after);
				if (target === null) continue;
				const pr = { ...target, base: null };
				const key = keyOf(pr);
				if (!unique.has(key)) unique.set(key, pr);
				waiting.push({ key, request });
			}
			if (unique.size === 0) {
				sweepWatches();
				return;
			}
			// Sorted so the same set of watches always gets the same aliases, across ticks and processes.
			const entries: WatchQueryEntry[] = [...unique.values()]
				.sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
				.map((pr, i) => ({ ...pr, alias: `w${i}` }));
			const fetched = new Map<string, WatchFetch>();
			for (let start = 0; start < entries.length; start += WATCH_QUERY_BATCH) {
				const batch = entries.slice(start, start + WATCH_QUERY_BATCH);
				const queried = await run("gh", ["api", "graphql", "-f", `query=${buildWatchQuery(batch)}`], 120_000);
				let answer: WatchQueryAnswer = {};
				try {
					answer = JSON.parse(queried.stdout);
				} catch {}
				const answered = parseWatchQuery(
					answer,
					batch.map((entry) => entry.alias),
				);
				if (answered === null) {
					pi.logger.warn("notify-telegram: a pr watch query failed, so the stored state of its pull requests is kept", {
						pullRequests: batch.length,
						stderr: clip(queried.stderr, 200),
					});
					continue;
				}
				for (const [alias, result] of answered) fetched.set(alias, result);
			}
			// Watches share a fetch only when they remember the same parent branch. A failed batch fetched nothing.
			const byKey = new Map<string, WatchFetch>();
			for (const entry of entries) {
				const result = fetched.get(entry.alias);
				if (result !== undefined) byKey.set(keyOf(entry), result);
			}
			// The query can outlast a lock handover or a change to a watch, so only the holder writes, and only over
			// the state it read before the query.
			if (!ownsLock()) return;
			const cfg = config;
			if (cfg !== null)
				detach(async () => {
					// One at a time, since concurrent fetches in one clone fail on each other's ref locks.
					for (const { key, request } of waiting) {
						const got = byKey.get(key);
						if (got !== undefined) await advanceWaitingSession(cfg, request, got);
					}
				}, "session launch after a merge");
			let order = 0;
			for (const { session, entry, watch } of watches) {
				const current = prWatchOf(readJsonFile(join(WATCH_DIR, session, entry)));
				if (current === null || JSON.stringify(current) !== JSON.stringify(watch)) continue;
				const got = byKey.get(keyOf(watch));
				// A failed batch, or a per-PR error that is not a disappearance, keeps this watch's state.
				if (got === undefined || (got.data === null && !got.gone)) continue;
				await pollMergeRequests(watch, got.data);
				const { events, next } = diffWatch(watch, got.data);
				const parent = parentChange(watch, got.data);
				const live = isLiveSession(session);
				// CI turning red or green and a conflict with the base are news only while the session runs, so an ended
				// one is not woken for them.
				const told = live
					? events
					: events.filter(
							(event) => event.event !== "ci-red" && event.event !== "ci-green" && event.event !== "conflict",
						);
				told.forEach((event) => {
					const item: PendingItem =
						event.event === "review"
							? {
									kind: "pr",
									at: Date.now() + order,
									owner: watch.owner,
									name: watch.name,
									number: watch.number,
									event: "review",
									reviewer: event.reviewer,
									verdict: event.verdict,
									body: clip(event.body, 500),
								}
							: event.event === "comment"
								? {
										kind: "pr",
										at: Date.now() + order,
										owner: watch.owner,
										name: watch.name,
										number: watch.number,
										event: "comment",
										author: event.author,
										association: event.association,
										maintainer: event.maintainer,
										body: clip(event.body, 500),
										url: event.url,
									}
								: event.event === "ci-red"
									? {
											kind: "pr",
											at: Date.now() + order,
											owner: watch.owner,
											name: watch.name,
											number: watch.number,
											event: "ci-red",
											checks: event.checks,
										}
									: {
											kind: "pr",
											at: Date.now() + order,
											owner: watch.owner,
											name: watch.name,
											number: watch.number,
											event: event.event,
										};
					order += 1;
					// The item is written before the watch state, so a crash in between repeats an event rather than losing one.
					writePrivateJson(
						join(PENDING_DIR, session),
						`p-${Date.now()}-${randomUUID().replaceAll("-", "").slice(0, 12)}.json`,
						item,
					);
					if (!live) detach(() => raiseResumeCard(session), "resume card");
				});
				writePrivateJson(join(WATCH_DIR, session), entry, next);
				// Only the member's own stacked pull request leads its conductor about a changed parent.
				const own = prWatchKeyOf(readPr(session)?.url ?? readNode(session)?.pr ?? "");
				if (parent !== null && own?.owner === watch.owner && own.name === watch.name && own.number === watch.number) {
					const pr = `${watch.owner}/${watch.name}#${watch.number}`;
					const what =
						parent.kind === "merged"
							? `stacked on \`${parent.parent}\`, which merged in ${parent.merge.url}. Its current base is \`${parent.base}\`. Check whether it needs a rebase.`
							: `stacked on \`${parent.parent}\`, which moved to ${parent.oid.slice(0, 12)}, so it may need a rebase.`;
					for (const task of listTasks(TASKS_DIR)) {
						if (task.state !== "live" || !task.members.some((m) => m.session === session)) continue;
						sendLead(task, `${titleOf(session)} (session ${session}) has the pull request ${pr} ${what}`, {
							about: session,
						});
					}
				}
			}
			sweepWatches();
		} finally {
			watchPollInFlight = false;
		}
	}

	/** Run by the Telegram lock holder only, so one process polls the watched pull requests. */
	function watchTick(): void {
		const now = Date.now();
		if (now - lastWatchPoll >= WATCH_POLL_MS) {
			lastWatchPoll = now;
			detach(() => pollWatches(), "PR watch poll");
			detach(() => pollOpenings(), "PR opening poll");
		}
		if (now - lastReleasePoll >= RELEASE_POLL_MS) {
			lastReleasePoll = now;
			detach(() => pollReleases(), "release poll");
			detach(() => pollWorkflowRuns(), "workflow run poll");
		}
	}

	/** Refreshes the PR state of every unfinished node, emitting each PR outcome once. */
	async function pollGraph(): Promise<void> {
		if (graphPollInFlight) return;
		graphPollInFlight = true;
		try {
			for (const node of allNodes()) {
				const previous = readPr(node.session);
				if (isFinished(displayedStatus(node, previous ?? undefined))) continue;
				const url = node.pr ?? previous?.url ?? (await findPr(node));
				if (url === undefined) continue;
				// A node without a launch, such as an imported worktree, has no session to hear the news.
				if (node.launch !== undefined) ensureWatch(node.session, url);
				const viewed = await run("gh", [
					"pr",
					"view",
					url,
					"--json",
					"state,isDraft,reviewDecision,latestReviews,statusCheckRollup,url,number",
				]);
				let data: (GhPr & { number?: unknown }) | null = null;
				try {
					data = viewed.ok ? JSON.parse(viewed.stdout) : null;
				} catch {}
				// GitHub saying the repository or the pull request does not exist is final, unlike a failed call.
				const gone = !viewed.ok && /Could not resolve to a (Repository|PullRequest)\b/.test(viewed.stderr);
				const state: PrState | null = gone ? "gone" : data === null ? null : classifyPr(data);
				if (state === null) {
					pi.logger.warn("notify-telegram: could not read a pull request", { url, stderr: clip(viewed.stderr, 200) });
					continue;
				}
				const emitted = previous?.emitted ?? [];
				const outcome = outcomeOfPr(previous?.state, state, emitted);
				// Emitted before the record is written: a crash in between repeats an outcome rather than losing it.
				if (outcome !== null) emitOutcome(node, outcome, url);
				const now = Date.now();
				const record: PrRecord = {
					url,
					number: typeof data?.number === "number" ? data.number : (previous?.number ?? 0),
					state,
					checkedAt: now,
					changedAt: previous !== null && previous.state === state ? previous.changedAt : now,
					emitted: outcome === null ? emitted : [...emitted, outcome],
				};
				writePrivateJson(PR_DIR, `${node.session}.json`, record);
			}
		} finally {
			graphPollInFlight = false;
		}
	}

	function pruneGraph(): void {
		const now = Date.now();
		for (const node of allNodes()) {
			if (isLiveSession(node.session)) continue;
			const pr = readPr(node.session);
			if (now - Math.max(node.updatedAt, pr?.changedAt ?? 0) <= GRAPH_RETENTION_MS) continue;
			rmSync(join(NODES_DIR, `${node.session}.json`), { force: true });
			rmSync(join(PR_DIR, `${node.session}.json`), { force: true });
			rmSync(join(PENDING_DIR, node.session), { recursive: true, force: true });
			// A watch outlives nothing once the session's node is gone.
			removeStatePath(WATCH_DIR, node.session);
		}
		for (const launch of allLaunches()) {
			if (now - launch.at > GRAPH_RETENTION_MS) rmSync(join(LAUNCHES_DIR, `${launch.id}.json`), { force: true });
		}
		for (const request of allRequests()) {
			if (now - request.at <= GRAPH_RETENTION_MS) continue;
			removeStatePath(REQUESTS_DIR, `${request.id}.json`);
			removeStatePath(REQUESTS_DIR, pushLogName(request.id));
		}
	}

	/** Runs one release step at a time, so a check and a tap never change the clone or the card together. */
	function queueUpdateWork(step: () => Promise<void>, label: string): void {
		const work: Promise<void> = (updateWork ?? Promise.resolve())
			.catch(() => {})
			.then(step)
			.finally(() => {
				if (updateWork === work) updateWork = null;
			});
		updateWork = work;
		detach(() => work, label);
	}

	/** Run by the Telegram lock holder only. Checks for a release once a day, and retires the card once checks are off. */
	function updateTick(cfg: Config): void {
		if (updateWork !== null) return;
		const wanted = updatesWanted();
		const state = readUpdateState();
		if (wanted ? Date.now() - state.checkedAt < UPDATE_CHECK_MS : state.card === null) return;
		queueUpdateWork(() => (wanted ? checkRelease(cfg) : retireUpdateCard(cfg)), "release check");
	}

	async function checkRelease(cfg: Config): Promise<void> {
		changeUpdateState({ checkedAt: Date.now() });
		const state = await inspectClone(RELEASE_CLONE, run);
		if (state.kind === "unavailable") {
			pi.logger.warn("notify-telegram: the release check could not compare the clone with a release", {
				reason: clip(state.reason, 300),
			});
			return;
		}
		if (state.kind !== "behind" || state.release === readUpdateState().skipped) {
			await retireUpdateCard(cfg);
			return;
		}
		const text = releaseCardText(state, homeRelative(RELEASE_CLONE));
		const card = readUpdateState().card;
		if (card !== null && card.release === state.release && card.shown === text) return;
		const messageId = await publishUpdateCard(cfg, card?.messageId ?? null, text, updateButtons(state.release));
		if (messageId !== null) changeUpdateState({ card: { messageId, release: state.release, text, shown: text } });
	}

	function updateButtons(release: string): InlineButton[][] {
		return [
			[
				{ text: "Update", callback_data: `up:${release}:u`, style: "success" },
				{ text: "Later", callback_data: `up:${release}:l` },
			],
			[
				{ text: "Skip this release", callback_data: `up:${release}:s` },
				{ text: "Stop checking", callback_data: `up:${release}:o` },
			],
		];
	}

	/**
	 * Edits the card at `messageId` to `text` and `rows`, or sends it silently when there is none or Telegram lost it.
	 * Returns the message that shows it, or null when Telegram took neither.
	 */
	async function publishUpdateCard(
		cfg: Config,
		messageId: number | null,
		text: string,
		rows: InlineButton[][],
	): Promise<number | null> {
		const body = {
			chat_id: cfg.chatId,
			text: toTelegramHtml(fitToTelegram(text, "")),
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
			reply_markup: { inline_keyboard: rows },
		};
		if (messageId !== null) {
			await supersedeSettlement(messageId);
			let refusal = "";
			const edited = await callTelegramRaw(
				cfg,
				"editMessageText",
				{ ...body, message_id: messageId },
				15_000,
				(failure) => {
					refusal = failure.description;
					pi.logger.warn("telegram call failed", { ...failure });
				},
			);
			const verdict = editVerdict(refusal);
			if (edited !== null || verdict === "current") return messageId;
			if (verdict !== "gone") return null;
		}
		const sent = await callTelegram<TelegramMessage>(
			cfg,
			"sendMessage",
			{ ...body, disable_notification: true },
			15_000,
		);
		return sent?.message_id ?? null;
	}

	/** Deletes the live release card, or settles it when Telegram no longer lets it be deleted. */
	async function retireUpdateCard(cfg: Config): Promise<void> {
		const card = readUpdateState().card;
		if (card === null) return;
		const deleted = await callTelegram<boolean>(
			cfg,
			"deleteMessage",
			{ chat_id: cfg.chatId, message_id: card.messageId },
			10_000,
		);
		changeUpdateState({ card: null });
		if (deleted !== true)
			detach(() => settleKeyboard(card.messageId, closedKeyboard("Superseded")), "release card retire");
	}

	/** Replaces the live card with a closing `text` under the tapped button. */
	function settleUpdateCard(cfg: Config, card: UpdateCard, text: string, tapped: string): void {
		changeUpdateState({ card: null });
		const body = {
			chat_id: cfg.chatId,
			message_id: card.messageId,
			text: toTelegramHtml(fitToTelegram(text, "")),
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
			reply_markup: { inline_keyboard: chosenKeyboard([tapped]) },
		};
		detach(
			() =>
				settleMessage(card.messageId, (onRefused) =>
					callTelegramRaw<TelegramMessage>(cfg, "editMessageText", body, 15_000, onRefused),
				),
			"release card settle",
		);
	}

	/** Moves the clone to the card's release, or adds the reason it was refused to the card, which keeps its buttons. */
	async function applyCardRelease(cfg: Config, release: string): Promise<void> {
		const result = await applyRelease(RELEASE_CLONE, run, release);
		const card = readUpdateState().card;
		if (card === null || card.release !== release) return;
		if (!result.ok) {
			const text = `${card.text}\n\n\u26A0\uFE0F Update was refused because ${result.reason}.`;
			const messageId = await publishUpdateCard(cfg, card.messageId, text, updateButtons(release));
			if (messageId !== null) changeUpdateState({ card: { ...card, messageId, shown: text } });
			return;
		}
		const setup = result.setupChanged
			? "\n\nThis release changes `setup.mjs`, so run `node setup.mjs --boot-unit` in the clone to reinstall the boot unit."
			: "";
		settleUpdateCard(
			cfg,
			card,
			`\u2705 The clone at \`${homeRelative(RELEASE_CLONE)}\` moved to **omp-telegram ${release}**. Sessions restart onto it as they go idle.${setup}`,
			"Update",
		);
	}

	/** Luca's tap on a release card. `u` updates, `l` asks again at the next check, `s` skips the release, `o` stops checking. */
	async function answerUpdateCallback(cfg: Config, callbackId: string, data: string, messageId: number): Promise<void> {
		const [, release = "", action = ""] = data.split(":");
		const card = readUpdateState().card;
		const answer = async (text: string): Promise<void> => {
			await callTelegram(cfg, "answerCallbackQuery", { callback_query_id: callbackId, text }, 10_000);
		};
		if (card === null || card.messageId !== messageId || card.release !== release) {
			if (card === null || card.messageId !== messageId) settleStaleTap(messageId, "Superseded");
			await answer("That release card is superseded.");
			return;
		}
		if (action === "u") {
			// Nothing counts as shown until the update ends, so a check after an interrupted one offers the card again.
			changeUpdateState({ card: { ...card, shown: "" } });
			detach(() => settleKeyboard(messageId, chosenKeyboard(["Update"])), "release update tap");
			queueUpdateWork(() => applyCardRelease(cfg, release), "release update");
			await answer(`Updating to ${release}.`);
		} else if (action === "l") {
			queueUpdateWork(async () => {
				changeUpdateState({ card: null });
				detach(() => settleKeyboard(messageId, chosenKeyboard(["Later"])), "release later tap");
			}, "release card later");
			await answer("The card comes back with the next daily check.");
		} else if (action === "s") {
			changeUpdateState({ skipped: release });
			queueUpdateWork(
				async () =>
					settleUpdateCard(
						cfg,
						card,
						`**omp-telegram ${release}** is skipped. A card comes back for a newer release.`,
						"Skip this release",
					),
				"release skip",
			);
			await answer("Skipped.");
		} else if (action === "o") {
			patchConfig((record) => ({ ...record, updates: "off" }));
			queueUpdateWork(
				async () =>
					settleUpdateCard(
						cfg,
						card,
						`Release checks are off, so **omp-telegram ${release}** and later releases raise no card. Setting \`updates\` to \`ask\` in \`notify-telegram.json\` turns them back on.`,
						"Stop checking",
					),
				"release checks off",
			);
			await answer("Release checks are off.");
		}
	}

	/** Run by the Telegram lock holder only, so one process polls GitHub and prunes. */
	function graphTick(): void {
		const now = Date.now();
		if (now - lastGraphPrune >= GRAPH_PRUNE_MS) {
			lastGraphPrune = now;
			pruneGraph();
		}
		if (now - lastGraphPoll >= GRAPH_POLL_MS) {
			lastGraphPoll = now;
			detach(() => pollGraph(), "dependency poll");
			detach(() => pollPushedBranches(), "pushed branch poll");
		}
	}

	/**
	 * Run by the Telegram lock holder only. Tallies both votes over the live sessions, records the focus order for
	 * every view, marks the focus winner's window and weights each live session's pane scope by the resource vote.
	 * Everything is recomputed from the files, so a new lock holder carries on where the last one stopped.
	 */
	function priorityTick(): void {
		const now = Date.now();
		const cfg = config;
		if (cfg === null || priorityWork !== null || now - lastPriorityTick < PRIORITY_TICK_MS) return;
		lastPriorityTick = now;
		const work = applyPriority().finally(() => {
			priorityWork = null;
		});
		priorityWork = work;
		detach(() => work, "priority");
	}

	async function applyPriority(): Promise<void> {
		const live = allRecords().filter(({ record }) => Date.now() - record.heartbeat <= LOCK_STALE_MS);
		const ids = live.map(({ id }) => id);
		const ballots = [...readBallots()];
		const panes = await readPaneMarks();
		const marked = new Set(
			live.filter(({ record }) => panes.get(record.tmuxPane)?.priority === true).map(({ id }) => id),
		);
		const focus = bordaPoints(new Map(ballots.map(([id, ballot]) => [id, ballot.focus])), ids);
		const resources = bordaPoints(new Map(ballots.map(([id, ballot]) => [id, ballot.resources])), ids);
		writeFileAtomic(
			PRIORITY_FILE,
			JSON.stringify({
				points: Object.fromEntries(focus.points),
				resources: Object.fromEntries(resources.points),
				marked: [...marked],
			}),
			0o600,
		);
		await markFocusWinner(live, focus.points, panes);
		await followFocus(focus.points, marked);
		await weightScopes(live, resources, marked);
	}

	/** Each tmux pane's window, whether the user marked that window, and whether it carries the vote's mark. */
	async function readPaneMarks(): Promise<Map<string, { window: string; priority: boolean; vote: boolean }>> {
		const panes = new Map<string, { window: string; priority: boolean; vote: boolean }>();
		if (process.env.TMUX === undefined) return panes;
		const listed = await run(
			"tmux",
			["list-panes", "-a", "-F", "#{pane_id}\t#{window_id}\t#{@omp_priority}\t#{@omp_vote}"],
			2_000,
		);
		if (!listed.ok) return panes;
		for (const line of listed.stdout.split("\n")) {
			const [pane, window, priority, vote] = line.split("\t");
			if (pane === undefined || window === undefined || pane.length === 0) continue;
			panes.set(pane, { window, priority: priority === "high", vote: vote === "top" });
		}
		return panes;
	}

	/**
	 * Sets `@omp_vote top` on the window of the session with the most focus points and unsets it on every other
	 * window. The user's own `@omp_priority` is never written, so a mark the user set stays the user's.
	 */
	async function markFocusWinner(
		live: ReadonlyArray<{ id: string; record: SessionRecord }>,
		points: ReadonlyMap<string, number>,
		panes: ReadonlyMap<string, { window: string; priority: boolean; vote: boolean }>,
	): Promise<void> {
		if (process.env.TMUX === undefined) return;
		const placed = live.flatMap(({ id, record }) => {
			const pane = panes.get(record.tmuxPane);
			return pane === undefined ? [] : [{ id, window: pane.window }];
		});
		const order = byPriority(points, new Set(), (a, b) => a.localeCompare(b));
		const winner = placed.sort((a, b) => order(a.id, b.id))[0];
		const target = winner !== undefined && (points.get(winner.id) as number) > 0 ? winner.window : undefined;
		const voted = new Set([...panes.values()].filter((pane) => pane.vote).map((pane) => pane.window));
		for (const window of voted) {
			if (window !== target) await run("tmux", ["set-option", "-w", "-u", "-t", window, "@omp_vote"], 2_000);
		}
		if (target !== undefined && !voted.has(target)) {
			await run("tmux", ["set-option", "-w", "-t", target, "@omp_vote", "top"], 2_000);
		}
	}

	/** The cgroup v2 path holding `pid`, or null when none can be read. Its last segment is the systemd unit. */
	function cgroupOf(pid: number): { path: string; unit: string } | null {
		let cgroups = "";
		try {
			cgroups = readFileSync(join(SYSTEM_ROOT, `/proc/${pid}/cgroup`), "utf8");
		} catch {}
		// The characters a state token allows, since the unit also names a file under `weighted-scopes/`.
		const found = /^0::(.*\/([A-Za-z0-9][A-Za-z0-9._-]{0,127}))$/mu.exec(cgroups);
		return found === null ? null : { path: found[1] as string, unit: found[2] as string };
	}

	/**
	 * Sets `CPUWeight` on the user-manager unit of each live tmux session's process, its pane's scope, from the
	 * resource vote, and gives the default back to a scope the poller weighted once its session is gone. A unit
	 * the user manager does not know is left alone, and a weight already in place spawns no write.
	 */
	async function weightScopes(
		live: ReadonlyArray<{ id: string; record: SessionRecord }>,
		resources: { points: ReadonlyMap<string, number>; attainable: number },
		marked: ReadonlySet<string>,
	): Promise<void> {
		const want = new Map<string, number>();
		for (const { id, record } of live) {
			if (record.tmuxPane.length === 0) continue;
			const unit = cgroupOf(record.pid)?.unit;
			if (unit === undefined) continue;
			const weight = cpuWeight(resources.points.get(id) as number, resources.attainable, marked.has(id));
			want.set(unit, Math.max(weight, want.get(unit) ?? 0));
		}
		const weighted = new Set(
			existsSync(WEIGHTED_SCOPES_DIR) ? readdirSync(WEIGHTED_SCOPES_DIR).filter(isStateToken) : [],
		);
		const units = [...new Set([...want.keys(), ...weighted])];
		if (units.length === 0) return;
		const shown = await run(
			"systemctl",
			["--user", "show", "-p", "Id", "-p", "LoadState", "-p", "CPUWeight", ...units],
			5_000,
		);
		// A failed read proves nothing about any scope, so every listed one waits for the next tick.
		if (!shown.ok) return;
		const current = new Map<string, number | null>();
		const gone = new Set<string>();
		for (const block of shown.stdout.split("\n\n")) {
			const fields = new Map(
				block.split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const),
			);
			const id = fields.get("Id");
			if (id === undefined) continue;
			if (fields.get("LoadState") !== "loaded") {
				gone.add(id);
				continue;
			}
			const set = Number.parseInt(fields.get("CPUWeight") as string, 10);
			current.set(id, Number.isFinite(set) ? set : null);
		}
		for (const [unit, weight] of want) {
			if (!current.has(unit)) continue;
			const set = current.get(unit) ?? null;
			// A weight set on a live session's scope is the poller's to give back once the session ends.
			if ((set !== null || weight !== 100) && !weighted.has(unit)) {
				weighted.add(unit);
				writePrivateJson(WEIGHTED_SCOPES_DIR, unit, {});
			}
			if ((set ?? 100) === weight) continue;
			// A closing process writes no further weight, so the reset its shutdown sends is the last word.
			if (!sessionAlive) return;
			const written = await run(
				"systemctl",
				["--user", "set-property", "--runtime", unit, `CPUWeight=${weight}`],
				5_000,
			);
			if (!written.ok) pi.logger.warn("cpu weight write failed", { unit, weight, stderr: written.stderr });
		}
		for (const unit of weighted) {
			if (want.has(unit) && current.has(unit)) continue;
			if (current.has(unit)) {
				const reset = await run("systemctl", ["--user", "set-property", "--runtime", unit, "CPUWeight="], 5_000);
				// A scope whose reset failed stays tracked, so the next tick tries again.
				if (!reset.ok) {
					pi.logger.warn("cpu weight reset failed", { unit, stderr: reset.stderr });
					continue;
				}
				removeStatePath(WEIGHTED_SCOPES_DIR, unit);
			} else if (gone.has(unit)) {
				removeStatePath(WEIGHTED_SCOPES_DIR, unit);
			}
		}
	}

	/** The poller's lease pass while it runs, so a tick never starts a second one. */
	let leaseWork: Promise<void> | null = null;

	/**
	 * Reclaims leases whose holder died or never started, and grants free slots to the queue in resource-vote order.
	 * Each grant reaches its session as an aside, since the session was told a grant would wake it.
	 */
	function leaseTick(): void {
		const cfg = config;
		if (cfg === null || leaseWork !== null || !existsSync(join(STATE_DIR, "leases.json"))) return;
		const live = new Set(
			allRecords()
				.filter(({ record }) => Date.now() - record.heartbeat <= LOCK_STALE_MS)
				.map(({ id }) => id),
		);
		const { points, marked } = readTally("resources");
		const ctx = {
			rank: byPriority(points, marked, () => 0),
			machine: readMachine(),
			policy: cfg.leases,
			now: Date.now(),
			live,
			alive: processRuns,
		};
		const work = changeLeases(STATE_DIR, (state) => {
			const settled = settle(state, ctx);
			const changed = JSON.stringify(settled.state) !== JSON.stringify(state);
			return { state: changed ? settled.state : null, result: settled.granted };
		})
			.then((granted) => {
				for (const grant of granted) {
					const item: PendingItem = { kind: "lease", at: Date.now(), lease: grant.id, command: grant.command };
					writePrivateJson(join(PENDING_DIR, grant.session), `lease-${grant.id}.json`, item);
				}
			})
			.finally(() => {
				leaseWork = null;
			});
		leaseWork = work;
		detach(() => work, "leases");
	}

	/**
	 * A conductor takes its task back to live: one opened for a new task finds it in its environment, cleared so a
	 * nested omp cannot claim it again, and one resumed is already named in it.
	 */
	async function claimTask(): Promise<void> {
		const named = process.env[CONDUCT_ENV];
		delete process.env[CONDUCT_ENV];
		const slug = named ?? listTasks(TASKS_DIR).find((task) => task.conductor === sessionId)?.slug;
		if (slug === undefined) return;
		await updateTask(TASKS_DIR, slug, (task) => {
			const held = join(TASK_PENDING_DIR, slug);
			for (const name of listJson(held)) {
				writePrivateJson(join(PENDING_DIR, sessionId), name, readJsonFile(join(held, name)));
				removeStatePath(held, name);
			}
			return {
				task: { ...task, conductor: sessionId, state: "live", launchedAt: 0 },
				result: null,
			};
		});
	}

	/** The requester of the upstream launch or session card that opened this session, and how it launched it. */
	function claimLaunch(ctx: ExtensionContext): { requester: string; how: string } | null {
		const id = process.env[LAUNCH_ENV];
		const card = process.env[SESSION_REQUEST_ENV];
		// Cleared so a shell or a nested omp started from this session cannot claim it again.
		delete process.env[LAUNCH_ENV];
		delete process.env[SESSION_REQUEST_ENV];
		if (card !== undefined) {
			const request = readRequest(card);
			if (request?.kind !== "session") return null;
			const { slice } = request;
			if (slice !== undefined)
				saveOwnNode(ctx, (node) => {
					node.slice = slice;
				});
			return { requester: request.requester, how: "a launch" };
		}
		if (id === undefined || !isStateToken(id)) return null;
		const file = join(LAUNCHES_DIR, `${id}.json`);
		const launch = parseLaunch(readJsonFile(file));
		if (launch === null) return null;
		const self = sessionId;
		saveOwnNode(ctx, (node) => {
			node.label = clip(launch.problem, 80);
			node.repo = launch.repo;
			node.branch = launch.branch;
			if (!node.edges.some((e) => e.type === "upstream" && e.from === launch.parent && e.to === self)) {
				node.edges.push({ from: launch.parent, to: self, type: "upstream", at: launch.at });
			}
		});
		rmSync(file, { force: true });
		return { requester: launch.parent, how: "an upstream launch" };
	}

	/**
	 * Removes the worktree and branch of a launch no session claimed, unless a live session works in the worktree,
	 * the worktree holds a change, or the branch holds a commit no remote-tracking branch has. Answers what it
	 * removed or the check that kept both.
	 */
	async function removeLaunchCheckout(clone: string, worktree: string, branch: string): Promise<string> {
		const held = `worktree \`${worktree}\` and branch \`${branch}\``;
		if (otherLiveRecords().some((record) => record.cwd === worktree || record.cwd.startsWith(`${worktree}/`)))
			return `Kept ${held}, since a live session works in that worktree.`;
		const present = existsSync(worktree);
		if (present) {
			const status = await run("git", ["-C", worktree, "status", "--porcelain"], 10_000);
			if (!status.ok) return `Kept ${held}, since git status failed there: ${clip(status.stderr, 200)}`;
			if (status.stdout.length > 0) return `Kept ${held}, since the worktree holds uncommitted changes.`;
		}
		const ref = `refs/heads/${branch}`;
		const branchHeld = (await run("git", ["-C", clone, "show-ref", "--verify", "--quiet", ref], 10_000)).ok;
		if (branchHeld) {
			const own = await run("git", ["-C", clone, "rev-list", ref, "--not", "--remotes"], 10_000);
			if (!own.ok) return `Kept ${held}, since git rev-list failed: ${clip(own.stderr, 200)}`;
			const count = own.stdout.length === 0 ? 0 : own.stdout.split("\n").length;
			if (count > 0)
				return `Kept ${held}, since the branch holds ${count === 1 ? "a commit" : `${count} commits`} no remote-tracking branch has.`;
		}
		const removed = await run(
			"git",
			present ? ["-C", clone, "worktree", "remove", "--force", worktree] : ["-C", clone, "worktree", "prune"],
			10_000,
		);
		if (!removed.ok)
			return `Kept ${held}, since git worktree ${present ? "remove" : "prune"} failed: ${clip(removed.stderr, 200)}`;
		if (!branchHeld)
			return present
				? `Removed worktree \`${worktree}\`. Branch \`${branch}\` was already gone.`
				: `Worktree \`${worktree}\` and branch \`${branch}\` were already gone.`;
		const deleted = await run("git", ["-C", clone, "branch", "-D", branch], 10_000);
		if (!deleted.ok)
			return `Removed worktree \`${worktree}\` and kept branch \`${branch}\`, since git branch -D failed: ${clip(deleted.stderr, 200)}`;
		return `Removed ${held}.`;
	}

	/** A launched child joins every task its requester belongs to or conducts, keeping a closing conductor open. */
	async function joinRequesterTasks(parent: string, how: string): Promise<void> {
		const self = sessionId;
		const text = `${titleOf(self)} joined as ${how} of ${titleOf(parent)}.`;
		const line = transcriptLines(self).lines;
		for (const listed of listTasks(TASKS_DIR)) {
			if (listed.conductor !== parent && !listed.members.some((member) => member.session === parent)) continue;
			const joined = await updateTask(TASKS_DIR, listed.slug, (task) => {
				if (task.members.some((member) => member.session === self)) return { task: null, result: null };
				const members = [...task.members, newMember(self, line)];
				return { task: { ...task, members, closing: false }, result: task };
			});
			if (joined !== null) sendLead(joined, text);
		}
	}

	/**
	 * What a card says about the frozen plans of this session's tasks, the row the work is for and, on a launch, the
	 * merges so far. A plan or GitHub that does not answer is named on the card, which goes out all the same.
	 */
	async function planLines(slice: string | undefined, branch: string, counted: boolean): Promise<string[]> {
		const lines: string[] = [];
		for (const task of listTasks(TASKS_DIR)) {
			const { freeze } = task;
			if (freeze === undefined) continue;
			if (task.conductor !== sessionId && !task.members.some((member) => member.session === sessionId)) continue;
			try {
				const rows = readPlans(freeze.plans);
				const row = slice === undefined ? branchRow(branch, rows) : namedRow(slice, rows);
				if (row !== null) lines.push(`Plan row \`${row}\``);
				else if (slice === undefined) lines.push("⚠️ **Off-plan.** No plan row was named.");
				else if (slice === "none") lines.push("⚠️ **Off-plan**");
				else lines.push(`⚠️ **Off-plan.** \`${clip(slice, 60)}\` is no row of the frozen plan.`);
				if (counted)
					lines.push(
						`Since the freeze of ${freeze.since}, ${task.name} has ${await mergeCounts(task.slug, freeze, rows)}.`,
					);
			} catch (error) {
				lines.push(`The frozen plan of ${task.name} could not be checked. ${(error as Error).message}`);
			}
		}
		return lines;
	}

	/** A request's age for a listing, as minutes, hours or days. */
	function requestAge(at: number): string {
		const min = Math.floor(Math.max(0, Date.now() - at) / 60_000);
		if (min < 60) return `${Math.max(1, min)}m`;
		const hour = Math.floor(min / 60);
		if (hour < 48) return `${hour}h`;
		return `${Math.floor(hour / 24)}d`;
	}

	function prCardBody(request: PrRequest): string {
		const repo = `${request.owner}/${request.name}`;
		const prepared = preparedPrUrl({ ...request, repo, head: request.branch });
		const fence = fenceFor(request.body);
		const status =
			request.state === "done"
				? `Opened ${request.url}`
				: request.state === "stale"
					? `Stale. Head moved from \`${request.sha}\` to \`${request.currentSha}\`.`
					: request.state === "failed"
						? `Failed. ${clip(request.error, 400)}`
						: request.state === "pending"
							? "Nothing has opened yet."
							: request.state === "running"
								? "Opening the PR."
								: request.state;
		return [
			`🔀 **PR proposal**${request.shared ? " · SHARED REPO" : ""}`,
			...(request.shared ? ["This PR goes public under your name to this project's maintainers."] : []),
			`[${repo}](https://github.com/${repo}) (${request.fork ? "fork" : "upstream"}) · \`${request.base}\` ← \`${request.branch}\` @ \`${request.sha.slice(0, 7)}\``,
			`Title: ${request.title}`,
			`Labels: ${request.labels.join(", ") || "none"}`,
			`Template: ${request.template}`,
			...(request.approvesMerge
				? [
						request.mergeWhenGreen
							? `**Merge when green is on.** Open the PR also approves the squash of \`${request.sha.slice(0, 7)}\` once every check is green and no review thread is unresolved. A new commit voids that approval.`
							: "**Merge when green is off.** The merge needs its own approval.",
					]
				: []),
			...(request.mergeWhenGreen && request.dependencyHold ? [request.dependencyHold] : []),
			...(request.planLines ?? []),
			`[Open the prepared creation page](${prepared.url})`,
			...(prepared.pasteBody ? ["The creation page omits the body. Paste the supplied body."] : []),
			...(request.coverageLeftToCi ? [COVERAGE_LEFT_TO_CI] : []),
			...(request.coverageNotRequired ? [COVERAGE_NOT_REQUIRED] : []),
			...(request.coverageWithoutRust ? [COVERAGE_WITHOUT_RUST] : []),
			status,
			request.document
				? "The PR body is in the Markdown document sent before this card."
				: `${fence}\n${request.body}\n${fence}`,
		].join("\n");
	}

	async function pushGit(worktree: string, arguments_: string[]): Promise<string> {
		const result = await run("git", ["-C", worktree, ...arguments_], ACTION_REQUEST_TIMEOUT_MS);
		if (!result.ok) throw new Error(result.stderr);
		return result.stdout.trim();
	}

	/** Fetches the default branch before resolving a coverage comparison. */
	async function fetchCoverageBase(worktree: string, remote: string, branch: string): Promise<string> {
		const reference = `refs/remotes/${remote}/${branch}`;
		const fetched = await run(
			"git",
			[
				"-C",
				worktree,
				"fetch",
				"--no-tags",
				"--no-recurse-submodules",
				"--",
				remote,
				`+refs/heads/${branch}:${reference}`,
			],
			60_000,
		);
		if (!fetched.ok) throw new Error(fetched.stderr);
		return pushGit(worktree, ["rev-parse", reference]);
	}

	/** Whether `sha` carries the changes of the pushed head `previous` unchanged onto another commit of the base. */
	async function movesOnlyBase(
		worktree: string,
		base: string,
		previous: string,
		mergeBase: string,
		sha: string,
	): Promise<boolean> {
		if (previous === "") return false;
		const previousBase = await pushGit(worktree, ["merge-base", base, previous]);
		if (previousBase === mergeBase) return false;
		const changes = async (from: string, to: string) =>
			patchIdentity(
				await pushGit(worktree, [
					"diff",
					"--no-ext-diff",
					"--no-textconv",
					"--binary",
					"-U0",
					"--find-renames",
					from,
					to,
					"--",
				]),
			);
		return (await changes(previousBase, previous)) === (await changes(mergeBase, sha));
	}

	/** Looks for reports without requiring local copies of remote commits. */
	async function remoteCoverageTarget(repo: string, sha: string) {
		return readCoverageTarget(repo.toLowerCase(), sha, {
			parent: async (commit, signal) => {
				const response = await execFileAsync("gh", ["api", `repos/${repo}/commits/${commit}`], {
					timeout: 5_000,
					signal,
					encoding: "utf8",
					cwd: homedir(),
				});
				const record = JSON.parse(response.stdout) as { parents?: { sha: string }[] };
				return record.parents?.[0]?.sha ?? null;
			},
		});
	}

	/** Selects the runner in the pushed commit rather than the checked-out branch. */
	async function pushCoverageRunner(worktree: string, sha: string) {
		const files = (await pushGit(worktree, ["ls-tree", "--name-only", sha])).split("\n");
		return coverageRunner(
			files.includes("Cargo.toml"),
			!files.includes("Cargo.toml") && files.includes("package.json")
				? await pushGit(worktree, ["show", `${sha}:package.json`])
				: undefined,
		);
	}

	/** Selects the coverage runner at a proposed PR's head. */
	async function prCoverageRunner(target: string, head: string, sha: string) {
		const repo = await prHeadRepository(target, head);
		const files = await githubJson<{ name: string; type: string }[]>(["api", `repos/${repo}/contents?ref=${sha}`]);
		if (!Array.isArray(files)) throw new Error("GitHub did not return repository contents");
		if (files.some((file) => file.name === "Cargo.toml" && file.type === "file")) return "cargo";
		if (!files.some((file) => file.name === "package.json" && file.type === "file")) return null;
		const manifest = await githubJson<{ content: string; encoding: string }>([
			"api",
			`repos/${repo}/contents/package.json?ref=${sha}`,
		]);
		if (manifest.encoding !== "base64") throw new Error("GitHub did not return the package manifest");
		return coverageRunner(false, Buffer.from(manifest.content, "base64").toString("utf8"));
	}

	interface PushRemoteState {
		defaultBranch: string;
		defaultSha: string;
		sha: string;
	}

	/** Reads the remote's default branch and the tip of `branch` in one `ls-remote`. */
	async function pushRemoteState(
		request: Pick<PushRequest, "worktree" | "remote" | "branch">,
	): Promise<PushRemoteState> {
		const ref = `refs/heads/${request.branch}`;
		const output = await pushGit(request.worktree, ["ls-remote", "--symref", "--", request.remote, "HEAD", ref]);
		const state: PushRemoteState = { defaultBranch: "", defaultSha: "", sha: "" };
		for (const line of output.split("\n")) {
			const [value = "", name] = line.split("\t");
			if (name === ref) state.sha = value;
			else if (name !== "HEAD") continue;
			else if (value.startsWith("ref: refs/heads/")) state.defaultBranch = value.slice("ref: refs/heads/".length);
			else state.defaultSha = value;
		}
		return state;
	}

	/** Names why `branch` must not be pushed to a remote in `state`, or returns null. */
	function defaultBranchRefusal(state: PushRemoteState, branch: string): string | null {
		if (!state.defaultBranch || !state.defaultSha)
			return "The remote advertises no default branch. Set the remote default branch before proposing.";
		if (state.defaultBranch === branch)
			return `${branch} is the remote default branch, which notify_push never pushes. Push a feature branch instead.`;
		return null;
	}

	function pushCardBody(request: PushRequest): string {
		const repo = `${request.owner}/${request.name}`;
		const status =
			request.state === "done"
				? `Pushed \`${request.sha}\`.`
				: request.state === "stale"
					? `Stale. Remote moved from \`${request.remoteSha || "(new branch)"}\` to \`${request.currentSha || "(deleted)"}\`.`
					: request.state === "failed"
						? `Failed. ${clip(request.error, 400)}`
						: request.state === "running"
							? "Pushing the reviewed commit."
							: request.state;
		return [
			`📤 **Push proposal**${request.force ? " · **FORCE PUSH**" : ""}${request.shared ? " · SHARED REPO" : ""}`,
			`[${repo}](https://github.com/${repo})`,
			`Push \`${request.branch}\` (${request.count} commits) @ \`${request.sha.slice(0, 7)}\`?`,
			`Checkout \`${request.worktree}\``,
			...request.commits.map((entry) => `- ${entry}`),
			...(request.count > request.commits.length ? [`${request.count - request.commits.length} more commits.`] : []),
			...(request.force
				? [
						`Removes ${request.removedCount} commits from the remote tip \`${request.remoteSha.slice(0, 7)}\``,
						...request.removed.map((entry) => `- ${entry}`),
						...(request.removedCount > request.removed.length
							? [`${request.removedCount - request.removed.length} more removed commits.`]
							: []),
					]
				: []),
			...(request.coverageLeftToCi ? [COVERAGE_LEFT_TO_CI] : []),
			...(request.coverageNotRequired ? [COVERAGE_NOT_REQUIRED] : []),
			...(request.coverageWithoutRust ? [COVERAGE_WITHOUT_RUST] : []),
			`Next: ${request.next}`,
			status,
		].join("\n");
	}

	async function pushDestination(worktree: string, remote: string): Promise<string> {
		const fetchUrl = await pushGit(worktree, ["remote", "get-url", "--all", remote]);
		const pushUrl = await pushGit(worktree, ["remote", "get-url", "--push", "--all", remote]);
		if (fetchUrl !== pushUrl || pushUrl.includes("\n"))
			throw new Error("Use one matching fetch and push URL for the remote.");
		return pushUrl;
	}

	function pushArguments(request: PushRequest): string[] {
		return [
			"-C",
			request.worktree,
			"push",
			...(request.force ? [`--force-with-lease=refs/heads/${request.branch}:${request.remoteSha}`] : []),
			"--",
			request.remote,
			`${request.sha}:refs/heads/${request.branch}`,
		];
	}

	/** The process group of a push still running after its poller died, or null. */
	function survivingPush(request: PushRequest): number | null {
		const commandLine = `${["git", ...pushArguments(request)].join("\0")}\0`;
		let entries: string[];
		try {
			entries = readdirSync("/proc");
		} catch {
			return null;
		}
		for (const entry of entries) {
			try {
				if (readFileSync(`/proc/${entry}/cmdline`, "utf8") === commandLine) return Number(entry);
			} catch {
				// The entry is no process, or the process has exited.
			}
		}
		return null;
	}

	/** Settles a push whose poller died, once its process has ended. One past the push bound is stopped first. */
	async function recoverPushRequest(cfg: Config, request: PushRequest): Promise<void> {
		const group = survivingPush(request);
		if (group !== null) {
			const overdue = Date.now() - request.stateAt - PUSH_TIMEOUT_MS;
			if (overdue < 0) return;
			await run("kill", ["-s", overdue < ACTION_REQUEST_TIMEOUT_MS ? "TERM" : "KILL", "--", `-${group}`]);
			return;
		}
		const claimed = await changeRequest(request, { launchPid: process.pid, stateAt: Date.now() });
		if (claimed !== null) await runPushRequest(cfg, claimed, true);
	}

	async function runPushRequest(cfg: Config, request: PushRequest, recover = false): Promise<void> {
		const log = join(REQUESTS_DIR, pushLogName(request.id));
		try {
			const remoteUrl = await pushGit(request.worktree, ["config", "--get", `remote.${request.remote}.url`]);
			if (remoteUrl !== request.remoteUrl) throw new Error("Remote URL changed. Propose the destination again.");
			if ((await pushDestination(request.worktree, request.remote)) !== request.destination)
				throw new Error("Push destination changed. Propose the destination again.");
			const remoteState = await pushRemoteState(request);
			const currentSha = remoteState.sha;
			if (recover) {
				if (currentSha === request.sha) await settleActionRequest(cfg, request, "done", `Pushed ${request.sha}.`);
				else {
					const printed = existsSync(log) ? clipEnd(readFileSync(log, "utf8").trim(), 300) : "";
					const last = printed && ` Last output:\n${printed}`;
					await settleActionRequest(cfg, request, "failed", `Push interrupted. Retry the proposal.${last}`, {
						error: `Interrupted before the recorded commit reached the remote.${last}`,
					});
				}
				return;
			}
			// A retry that dies before git starts must not report the output of the attempt before it.
			rmSync(log, { force: true });
			if (currentSha !== request.remoteSha) {
				await settleActionRequest(
					cfg,
					request,
					"stale",
					`Remote moved from ${request.remoteSha || "(new branch)"} to ${currentSha || "(deleted)"}. Propose again.`,
					{ currentSha },
				);
				return;
			}
			const refusal = defaultBranchRefusal(remoteState, request.branch);
			if (refusal !== null) throw new Error(refusal);
			await pushGit(request.worktree, ["cat-file", "-e", `${request.sha}^{commit}`]);
			const pushed = await runGitGroup(pushArguments(request), PUSH_TIMEOUT_MS, log);
			if (pushed.stopped) {
				const error = `git push was stopped after ${PUSH_TIMEOUT_MS / 60_000} minutes. Last output:\n${clipEnd(pushed.stderr, 300)}`;
				await settleActionRequest(cfg, request, "failed", `Push failed. ${error}`, { error });
				return;
			}
			if (!pushed.ok) throw new Error(pushed.stderr);
			await settleActionRequest(
				cfg,
				request,
				"done",
				`Pushed ${request.sha} to ${request.owner}/${request.name} branch ${request.branch}.`,
			);
		} catch (error) {
			await settleActionRequest(cfg, request, "failed", `Push failed. ${String(error)}`, { error: String(error) });
		}
	}

	/** Answers false, and changes nothing, when another process changed the request first. */
	async function settleActionRequest<Request extends ActionRequest>(
		cfg: Config,
		request: Request,
		state: ActionRequestState,
		text: string,
		changes: Partial<Request> = {},
	): Promise<boolean> {
		const settled = await changeRequest(request, { ...changes, state, stateAt: Date.now() } as Partial<Request>);
		if (settled === null) return false;
		if (state === "done" && settled.kind === "pr") {
			ensureWatch(request.requester, settled.url);
			if (settled.mergeWhenGreen) await ensureMergeApproval(settled);
			if (settled.mergeWhenGreen && settled.approvesMerge)
				text += ` Its merge at ${settled.sha} is approved and runs once it is green with no unresolved review thread.`;
		}
		tellRequester(settled, text);
		detach(() => redrawRequestCard(cfg, settled), "action card");
		return true;
	}

	async function recoverPrRequest(cfg: Config, request: PrRequest): Promise<void> {
		const claimed = await changeRequest(request, { launchPid: process.pid, stateAt: Date.now() });
		if (claimed === null) return;
		request = claimed;
		try {
			const url = await openPrForHead(`${request.owner}/${request.name}`, request.branch);
			if (url.length > 0) {
				await settleActionRequest(cfg, request, "done", `The PR is open at ${url}.`, { url });
				return;
			}
			await settleActionRequest(cfg, request, "failed", "PR creation was interrupted. Retry the proposal.", {
				error: "Interrupted. GitHub has no open PR from this head.",
			});
		} catch (error) {
			await settleActionRequest(cfg, request, "failed", `PR recovery failed. ${String(error)}`, {
				error: String(error),
			});
		}
	}

	async function runPrRequest(cfg: Config, request: PrRequest): Promise<void> {
		const repo = `${request.owner}/${request.name}`;
		const bodyName = `${request.id}.md`;
		try {
			const sha = await prHeadSha(repo, request.branch);
			const url = await openPrForHead(repo, request.branch);
			if (url.length > 0) {
				await settleActionRequest(cfg, request, "done", `The PR is already open at ${url}.`, { url });
				return;
			}
			if (sha !== request.sha) {
				await settleActionRequest(
					cfg,
					request,
					"stale",
					`The head for ${repo} moved from ${request.sha} to ${sha}. Propose the reviewed head again.`,
					{ currentSha: sha },
				);
				return;
			}
			writeFileAtomic(join(REQUESTS_DIR, bodyName), request.body, 0o600);
			const created = await run(
				"gh",
				[
					"pr",
					"create",
					"--repo",
					repo,
					"--base",
					request.base,
					"--head",
					request.branch,
					"--title",
					request.title,
					"--body-file",
					join(REQUESTS_DIR, bodyName),
					...request.labels.flatMap((label) => ["--label", label]),
				],
				ACTION_REQUEST_TIMEOUT_MS,
			);
			if (!created.ok) throw new Error(created.stderr);
			const opened = created.stdout.split(/\s+/u).find((value) => prWatchKeyOf(value) !== null);
			if (opened === undefined) throw new Error("GitHub did not return the opened PR URL. Retry to recheck the head.");
			await settleActionRequest(cfg, request, "done", `Opened ${opened}.`, { url: opened });
		} catch (error) {
			await settleActionRequest(cfg, request, "failed", `PR creation failed for ${repo}. ${String(error)}`, {
				error: String(error),
			});
		} finally {
			removeStatePath(REQUESTS_DIR, bodyName);
		}
	}

	async function answerActionCallback(
		cfg: Config,
		callback: TelegramCallbackQuery,
		request: ActionRequest,
		action: string,
	): Promise<void> {
		const say = (text: string): void => acknowledge(cfg, callback.id, text);
		// Another process changed the request between the toast and the change, so the card shows what it became.
		const lost = (): void => settleStaleRequestTap(cfg, callback.message?.message_id, readRequest(request.id));
		const launches = action === "l" || (action === "d" && request.kind === "session" && request.model !== null);
		if (request.state === "running") say("That request is already running.");
		else if (request.state === "armed" && action !== "c") say("That session already waits for its pull request.");
		else if (!["pending", "armed", "failed"].includes(request.state)) {
			say(`That request is ${request.state}.`);
			settleStaleRequestTap(cfg, callback.message?.message_id, request);
		} else if (action === "m" && request.kind === "pr" && request.approvesMerge && request.state === "pending") {
			say(`Merge when green is ${request.mergeWhenGreen ? "off" : "on"}.`);
			const switched = await changeRequest(request, { mergeWhenGreen: !request.mergeWhenGreen });
			if (switched === null) lost();
			else detach(() => redrawRequestCard(cfg, switched), "PR card");
		} else if (action === "c") {
			say(
				request.kind === "session"
					? "Not launching yet."
					: request.kind === "push"
						? "Not pushing."
						: "Not opening the PR.",
			);
			const closed = await settleActionRequest(
				cfg,
				request,
				"declined",
				request.kind === "session"
					? `The fresh session proposal "${request.title}" was declined.`
					: `The ${request.kind === "push" ? "push" : "PR"} proposal for ${request.owner}/${request.name} was declined.`,
				{ tapped: action },
			);
			if (!closed) lost();
		} else if (launches && request.kind === "session" && request.after !== "" && !request.merged) {
			say("The session opens when the pull request merges.");
			const armed = await changeRequest(request, {
				tapped: action,
				state: "armed",
				stateAt: Date.now(),
				launchModel: action === "l" && request.model !== null ? request.model.selector : "",
			});
			if (armed === null) lost();
			else detach(() => redrawRequestCard(cfg, armed), "session card");
		} else if (launches) {
			say(
				request.kind === "session"
					? "Rechecking the destination before launching."
					: request.kind === "push"
						? "Rechecking the remote before pushing."
						: "Rechecking the head before opening.",
			);
			const running = await changeRequest(request, {
				state: "running",
				stateAt: Date.now(),
				launchPid: process.pid,
				error: "",
				tapped: action,
				...(request.kind === "session"
					? { created: false, launchModel: action === "l" && request.model !== null ? request.model.selector : "" }
					: {}),
			});
			if (running === null) lost();
			else {
				detach(() => redrawRequestCard(cfg, running), "action card");
				detach(async () => {
					if (running.kind === "push") await runPushRequest(cfg, running);
					else if (running.kind === "session") await runSessionRequest(cfg, running);
					else await runPrRequest(cfg, running);
				}, "card action");
			}
		} else say("Unknown proposal action.");
	}

	function sessionCardBody(request: SessionRequest): string {
		const location =
			request.worktree === null
				? `Directory \`${request.dir}\``
				: `Clone \`${request.worktree.clone}\`\nBase \`${request.worktree.base}\` · branch \`${request.worktree.branch}\`\nDirectory \`${request.dir}\``;
		const fence = fenceFor(request.prompt);
		const prompt = request.document
			? "The prompt is in the Markdown document above."
			: `${fence}\n${request.prompt}\n${fence}`;
		const launched = launchedOn(request);
		const state =
			request.state === "done"
				? `Opened in tmux \`${request.tab}\`${launched ? ` on ${launched}` : ""}.`
				: request.state === "failed"
					? `Failed. ${clip(request.error, 400)}`
					: request.state === "stale"
						? `Nothing launched. ${request.error}`
						: request.state === "armed"
							? `Approved${launched ? ` on ${launched}` : ""}. The session opens when ${request.after} merges.`
							: request.state === "pending" && request.merged
								? `${request.after} has merged, so Launch opens the session at once.`
								: request.state === "pending" && request.after !== ""
									? `Launch approves the session now, and it opens when ${request.after} merges.`
									: `State \`${request.state}\`.`;
		const proposed = request.model === null ? "" : `\nProposed model ${request.model.name}. ${request.model.reason}`;
		const plan = (request.planLines ?? []).map((line) => `\n${line}`).join("");
		return `🧭 **Fresh session proposal**\n${request.title}\n${location}${plan}${proposed}\n${state}\n\n${prompt}`;
	}

	async function runSessionRequest(cfg: Config, running: SessionRequest): Promise<void> {
		let request = running;
		let promptWritten = false;
		let tab: string;
		try {
			const unreachable = await probeModelServer(request);
			if (unreachable) throw new Error(unreachable);
			if (request.after !== "" && request.worktree !== null) {
				const unfetched = await fetchWorktreeBase(request.worktree);
				if (unfetched) throw new Error(unfetched);
			}
			const refusal = await validateSessionDestination(request);
			if (refusal) throw new Error(refusal);
			const { worktree } = request;
			if (worktree !== null) {
				const unclaimed = await claimWorktree(worktree, request.dir);
				if (unclaimed) throw new Error(unclaimed);
				request = { ...request, created: true };
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, request);
				const unfilled = await fillWorktree(worktree, request.dir);
				if (unfilled) throw new Error(unfilled);
			}
			const promptPath = sessionPromptPath(request);
			writeFileSync(join(request.dir, promptPath), request.prompt, { mode: 0o600, flag: "wx" });
			promptWritten = true;
			const common = await run(
				"git",
				["-C", request.dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
				10_000,
			);
			if (common.ok) {
				excludePath(common.stdout, `/${promptPath}`);
				if (!(await run("git", ["-C", request.dir, "check-ignore", "--quiet", "--", promptPath], 10_000)).ok)
					throw new Error("Could not exclude the prompt file. Make the git exclude file writable and retry.");
			}
			const opened = await openSessionWindow(
				request.dir,
				request.title,
				request.tmux,
				[...(request.launchModel.length > 0 ? ["--model", request.launchModel] : []), `@${promptPath}`],
				[`${SESSION_REQUEST_ENV}=${request.id}`],
				ACTION_REQUEST_TIMEOUT_MS,
			);
			if (!opened.ok) throw new Error(`tmux new-window failed. ${opened.stderr}`);
			tab = opened.stdout;
		} catch (error) {
			const cleanup = await rollbackSessionWorktree(request);
			if (!request.created && promptWritten) rmSync(join(request.dir, sessionPromptPath(request)), { force: true });
			const failure = clip(`${String(error)}${cleanup ? ` ${cleanup}` : ""}`, 400);
			await settleActionRequest(cfg, request, "failed", `Fresh session "${request.title}" failed. ${failure}`, {
				error: failure,
			});
			return;
		}
		const launched = launchedOn(request);
		await settleActionRequest(
			cfg,
			request,
			"done",
			`Fresh session "${request.title}" opened in tmux \`${tab}\`${launched ? ` on ${launched}` : ""}.`,
			{
				tab,
				error: "",
			},
		);
	}

	async function recoverSessionRequest(cfg: Config, request: SessionRequest): Promise<void> {
		const claimed = await changeRequest(request, { launchPid: process.pid, stateAt: Date.now() });
		if (claimed === null) return;
		request = claimed;
		const windows = await run(
			"tmux",
			["list-panes", "-a", "-F", "#{session_name}:#{window_index}\t#{pane_start_command}"],
			10_000,
		);
		if (!windows.ok) {
			const error = "Could not inspect tmux after an interrupted launch. Inspect the tabs before retrying.";
			await settleActionRequest(cfg, request, "failed", error, { error });
			return;
		}
		const opened = windows.stdout.split("\n").find((line) => line.includes(`@${sessionPromptPath(request)}`));
		if (opened) {
			const tab = opened.split("\t")[0];
			await settleActionRequest(cfg, request, "done", `Fresh session "${request.title}" opened in tmux \`${tab}\`.`, {
				tab,
				error: "",
			});
			return;
		}
		const cleanup = await rollbackSessionWorktree(request);
		if (!request.created) rmSync(join(request.dir, sessionPromptPath(request)), { force: true });
		const error = clip(`The launch was interrupted before a tab opened.${cleanup ? ` ${cleanup}` : ""}`, 400);
		await settleActionRequest(cfg, request, "failed", error, { error });
	}

	/** Recovers the merge permission paired with an opened PR exactly once. */
	async function ensureMergeApproval(request: PrRequest): Promise<void> {
		const key = prWatchKeyOf(request.url);
		if (key === null) return;
		await createApproval({
			id: `${request.id}-merge`,
			kind: "merge",
			state: request.approvesMerge ? "armed" : "pending",
			...(request.approvesMerge ? { tapped: "l" } : {}),
			requester: request.requester,
			...key,
			sha: request.sha,
			url: request.url,
			head: request.head,
			summary: `Squash ${request.url} when every check is green and it merges cleanly.`,
			dependencyHold: request.dependencyHold ?? "",
		});
	}

	/** Persists an inbox request before publishing its card. */
	async function createApproval(
		input: Partial<ApprovalRequest> & Pick<ApprovalRequest, "kind" | "requester">,
	): Promise<ApprovalRequest> {
		const now = Date.now();
		const request: ApprovalRequest = {
			id: randomUUID(),
			owner: "",
			name: "",
			messageId: null,
			at: now,
			stateAt: now,
			state: "pending",
			error: "",
			head: "",
			launchPid: 0,
			worktree: "",
			summary: "",
			condition: "",
			url: "",
			number: 0,
			sha: "",
			question: "",
			context: "",
			options: [],
			choice: null,
			redHead: "",
			conflictHead: "",
			stackHold: "",
			dependencyHold: "",
			dependencyBase: "",
			threadHold: "",
			mergeUuid: "",
			...input,
		};
		if (parsedLength(toTelegramHtml(requestText(request))) > TELEGRAM_TEXT_MAX)
			throw new Error("The approval card exceeds Telegram's message limit. Shorten its text.");
		mkdirSync(REQUESTS_DIR, { recursive: true, mode: 0o700 });
		const existing = await withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
			const stored = readRequest(request.id);
			if (stored !== null && isApproval(stored)) return stored;
			writePrivateJson(REQUESTS_DIR, `${request.id}.json`, request);
			return null;
		});
		if (existing !== null) return existing;
		if (request.kind === "merge") {
			ensureWatch(request.requester, request.url);
			const directory = join(WATCH_DIR, request.requester);
			const filename = `${prWatchName(request.owner, request.name, request.number)}.json`;
			const watch = prWatchOf(readJsonFile(join(directory, filename)));
			if (watch?.ended) writePrivateJson(directory, filename, { ...watch, ended: false, seeded: false });
		}
		if (config !== null) {
			const sent = await callTelegram<TelegramMessage>(
				config,
				"sendMessage",
				{
					chat_id: config.chatId,
					text: toTelegramHtml(requestText(request)),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: requestButtons(request) },
				},
				15_000,
			);
			if (isTelegramMessageId(sent?.message_id)) {
				const updated = await changeRequest(request, { messageId: sent.message_id });
				if (updated !== null) return updated;
			}
		}
		return request;
	}

	/** Applies one durable event and reports its outcome to the requesting member. */
	async function advanceApproval(
		request: ApprovalRequest,
		event: ApprovalEvent,
		changes: Partial<ApprovalRequest> = {},
	): Promise<ApprovalRequest | null> {
		const state = approvalTransition(request.kind, request.state, event);
		if (state === request.state) return null;
		const choice = changes.choice ?? null;
		const tapped = event === "decline" ? "c" : event !== "approve" ? undefined : choice === null ? "l" : `o${choice}`;
		const updated = await changeRequest(request, {
			...changes,
			...(tapped === undefined ? {} : { tapped }),
			...(state === "stale" && event === "closed" ? { ended: "PR closed" } : {}),
			...(state === "done" && event === "merged" ? { ended: "Merged" } : {}),
			state,
			stateAt: Date.now(),
		});
		if (updated === null) return null;
		if (!(event === "expire" && request.state === "approved"))
			tellRequester(
				updated,
				`${updated.kind} request ${updated.id} ${state}.${updated.choice === null ? "" : ` Luca chose ${updated.options[updated.choice]}.`}${updated.error ? ` ${updated.error}` : ""}`,
			);
		if (config !== null && !(updated.kind === "merge" && event === "approve" && state === "running")) {
			const cfg = config;
			if (event === "retract") detach(() => deleteRequestCard(cfg, updated), "retracted approval card");
			else detach(() => redrawRequestCard(cfg, updated), "approval card");
		}
		return updated;
	}

	/** Handles the exact request approved by Luca's tap. */
	async function answerApprovalCallback(
		cfg: Config,
		callback: TelegramCallbackQuery,
		request: ApprovalRequest,
		action: string,
	): Promise<void> {
		const choice = /^o[0-5]$/u.test(action) ? Number(action.slice(1)) : null;
		const offered =
			action === "c" ||
			(request.kind === "decision" ? choice !== null && choice < request.options.length : action === "l");
		const event = action === "c" ? "decline" : "approve";
		const next = offered ? approvalTransition(request.kind, request.state, event) : request.state;
		const checksWorktree = request.kind === "commit" && action === "l" && request.state === "pending";
		acknowledge(
			cfg,
			callback.id,
			checksWorktree
				? "Checking the worktree."
				: next === request.state
					? `That request is ${request.state}.`
					: `Request ${next}.`,
		);
		if (!offered) return;
		if (checksWorktree) {
			const [tree, head] = await Promise.all([
				run("git", ["-C", request.worktree, "rev-parse", "--is-inside-work-tree"], 10_000),
				run("git", ["-C", request.worktree, "rev-parse", "--verify", "HEAD"], 10_000),
			]);
			if (!tree.ok || tree.stdout !== "true" || (head.ok ? head.stdout : "") !== request.sha) {
				await advanceApproval(request, "moved", {
					error: "The worktree head moved or is unavailable. Request approval again.",
				});
				return;
			}
		}
		const updated = await advanceApproval(request, event, { choice });
		if (updated === null) {
			settleStaleRequestTap(cfg, callback.message?.message_id, readRequest(request.id));
			return;
		}
		if (updated.state !== "running" || updated.kind !== "merge") return;
		const armed = await changeRequest(updated, { state: "armed", stateAt: Date.now() });
		if (armed === null) return;
		ensureWatch(armed.requester, armed.url);
		detach(() => redrawRequestCard(cfg, armed), "approval card");
	}

	registerTool({
		name: "approval",
		label: "Approval Inbox",
		description:
			"Request non-blocking permission for a commit, a head-pinned merge, or a decision. Luca approves the exact request from the fleet inbox. Commit conditions are checked by the member. Merge conditions are checked by the poller, which also waits until every review thread is resolved. Use `retract` before permission is spent, or `list` to read the live inbox.",
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.enum(["request", "retract", "list"]).optional(),
			kind: z.enum(["commit", "merge", "decision"]).optional(),
			id: z.string().optional(),
			worktree: z.string().optional(),
			summary: z.string().optional(),
			condition: z.string().optional(),
			pr: z.string().optional(),
			question: z.string().optional(),
			context: z.string().optional(),
			options: z.array(z.string()).optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const input = params as {
				action?: string;
				kind?: ApprovalKind;
				id?: string;
				worktree?: string;
				summary?: string;
				condition?: string;
				pr?: string;
				question?: string;
				context?: string;
				options?: string[];
			};
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
			if (input.action === "list") return { content: [{ type: "text", text: approvalInbox(undefined, true).text }] };
			if (input.action === "retract") {
				const request = readRequest(input.id ?? "");
				if (request === null || !isApproval(request) || request.requester !== sessionId)
					return fail("Name an approval requested by this session.");
				const updated = await advanceApproval(request, "retract");
				if (updated === null) return fail(`Permission is ${request.state} and cannot retract.`);
				return { content: [{ type: "text", text: `Retracted ${request.id}.` }], details: { id: request.id } };
			}
			if (config === null) return fail("Pair Telegram before requesting approval.");
			if (input.kind !== "commit" && input.kind !== "merge" && input.kind !== "decision")
				return fail("Choose commit, merge or decision.");
			const proposal: Partial<ApprovalRequest> & Pick<ApprovalRequest, "kind" | "requester"> = {
				kind: input.kind,
				requester: sessionId,
				head: messageHead(ctx),
			};
			if (input.kind === "commit") {
				if (!input.worktree || !isAbsolute(input.worktree) || !existsSync(input.worktree) || !input.summary?.trim())
					return fail("Supply an existing absolute worktree and a summary.");
				const [tree, head, remote] = await Promise.all([
					run("git", ["-C", input.worktree, "rev-parse", "--is-inside-work-tree"], 10_000),
					run("git", ["-C", input.worktree, "rev-parse", "--verify", "HEAD"], 10_000),
					run("git", ["-C", input.worktree, "remote", "get-url", "origin"], 10_000),
				]);
				if (!tree.ok || tree.stdout !== "true") return fail("The worktree must be a Git checkout.");
				Object.assign(proposal, {
					worktree: input.worktree,
					summary: input.summary.trim(),
					condition: input.condition?.trim() ?? "",
					name: basename(input.worktree),
					...githubRepoOf(
						remote.stdout
							.replace(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/u, "")
							.replace(/\.git\/?$/u, ""),
					),
					sha: head.ok ? head.stdout : "",
				});
			} else if (input.kind === "decision") {
				if (
					!input.question?.trim() ||
					!input.context?.trim() ||
					!input.options ||
					input.options.length < 2 ||
					input.options.length > 6 ||
					input.options.some((option) => !option.trim())
				)
					return fail("Supply a question, context and two to six nonempty options.");
				Object.assign(proposal, {
					question: input.question.trim(),
					context: input.context.trim(),
					options: input.options,
				});
			} else {
				const key = prWatchKeyOf(input.pr ?? "");
				if (key === null) return fail("Supply a GitHub pull request URL.");
				try {
					const pull = await githubJson<{ headRefOid: string; state: string }>([
						"pr",
						"view",
						String(key.number),
						"--repo",
						`${key.owner}/${key.name}`,
						"--json",
						"headRefOid,state",
					]);
					if (pull.state !== "OPEN" || !/^[a-f0-9]{40,64}$/u.test(pull.headRefOid))
						return fail("The pull request must be open with a readable head.");
					Object.assign(proposal, key, {
						url: input.pr,
						sha: pull.headRefOid,
						summary: `Squash ${input.pr} when every check is green and it merges cleanly.`,
					});
				} catch (error) {
					return fail(`Could not read the pull request. ${String(error)}`);
				}
			}
			try {
				const request = await createApproval(proposal);
				return {
					content: [
						{ type: "text", text: `Approval ${request.id} is pending. Keep working until its outcome arrives.` },
					],
					details: { id: request.id },
				};
			} catch (error) {
				return fail(String(error));
			}
		},
	});

	/** The buttons of a request's card, live while it waits for a tap and settled on the tap or the reason after. */
	function requestButtons(request: RequestCard): InlineButton[][] {
		const offered = offeredRequestButtons(request);
		if (requestStanding(request.state) === "waiting") return offered;
		const buttonOf = (action: string): InlineButton | undefined =>
			offered.flat().find((button) => button.callback_data === `u:${request.id}:${action}`);
		const reason = endedWithoutTap(request);
		const tapped = request.tapped === undefined ? undefined : buttonOf(request.tapped);
		const named =
			request.ended ?? `${request.state.charAt(0).toUpperCase()}${request.state.slice(1)}`.replace("-", " ");
		const settled =
			reason === "" && tapped !== undefined ? chosenKeyboard([tapped.text]) : closedKeyboard(reason || named);
		const decline = buttonOf("c");
		return request.state === "armed" && decline !== undefined ? [...settled, [decline]] : settled;
	}

	/** Why a request closed by itself, empty when it did not. */
	function endedWithoutTap(request: RequestCard): string {
		switch (request.state) {
			case "superseded":
				return "Superseded";
			case "retracted":
				return "Retracted";
			case "expired":
				return "Expired";
			case "stale":
				if (request.ended !== undefined) return request.ended;
				return request.kind === "commit"
					? "Worktree moved"
					: request.kind === "push"
						? "Remote moved"
						: request.kind === "session"
							? "PR closed"
							: "Head moved";
			default:
				return "";
		}
	}

	/** The buttons a request's card offers while it waits for a tap. */
	function offeredRequestButtons(request: RequestCard): InlineButton[][] {
		if (isApproval(request)) {
			const decline = { text: "Not yet", callback_data: `u:${request.id}:c` };
			if (request.kind === "decision")
				return [
					...request.options.map((option, index) => [{ text: option, callback_data: `u:${request.id}:o${index}` }]),
					[decline],
				];
			return [
				[
					{
						text: request.kind === "merge" ? "Approve merge when green" : "Approve commit",
						callback_data: `u:${request.id}:l`,
					},
					decline,
				],
			];
		}
		const proposed = request.kind === "launch" || request.kind === "session" ? request.model : null;
		if (request.kind !== "launch") {
			const launches: InlineButton[] =
				proposed === null
					? [
							{
								text: request.kind === "push" ? "Push" : request.kind === "session" ? "Launch" : "Open the PR",
								callback_data: `u:${request.id}:l`,
								style: "success",
							},
						]
					: [
							{
								text: `Launch on ${proposed.name}`,
								callback_data: `u:${request.id}:l`,
								style: "success",
							},
							{ text: `Launch on ${proposed.defaultName}`, callback_data: `u:${request.id}:d` },
						];
			const notYet: InlineButton = { text: "Not yet", callback_data: `u:${request.id}:c` };
			if (proposed !== null) return [launches, [notYet]];
			const row = [...launches, notYet];
			if (request.kind !== "pr" || !request.approvesMerge || request.state !== "pending") return [row];
			return [
				row,
				[
					{
						text: `Turn ${request.mergeWhenGreen ? "off" : "on"} merge when green`,
						callback_data: `u:${request.id}:m`,
					},
				],
			];
		}
		const cancel: InlineButton[] = [
			{ text: "Cancel", callback_data: `u:${request.id}:c` },
			{ text: "Upstreaming has already started", callback_data: `u:${request.id}:a` },
		];
		if (proposed === null)
			return [[{ text: "Launch", callback_data: `u:${request.id}:l`, style: "success" }, ...cancel]];
		return [
			[
				{ text: `Launch on ${proposed.name}`, callback_data: `u:${request.id}:l`, style: "success" },
				{ text: `Launch on ${proposed.defaultName}`, callback_data: `u:${request.id}:d` },
			],
			cancel,
		];
	}

	/** What the card shows for a request's state. */
	function launchCardBody(request: LaunchRequest): string {
		const repo = `${request.owner}/${request.name}`;
		const tab = inTab(tabOf({ tmuxSession: request.tmux, tmuxWindow: request.tmuxWindow }));
		const launched = launchedOn(request);
		const on = launched ? ` on ${launched}` : "";
		const proposedLine =
			request.model === null ? "" : `\nProposed model ${request.model.name}. ${request.model.reason}`;
		switch (request.state) {
			case "pending":
				return `⬆️ **Upstream launch request**\n${repo} — ${request.problem}\nRequest document \`${request.docPath}\`, requested by ${titleOf(request.requester)}${tab}. Nothing has launched yet.${proposedLine}`;
			case "launching":
				return `⬆️ **Upstream launch**\n${repo} — ${request.problem}\nLaunching \`${request.slug}\`${tab}${on}.`;
			case "launched":
				return `✅ **Upstream launched**\n${repo} — ${request.problem}\nBranch \`${request.branch}\` in tmux \`${request.tab}\`${on}.`;
			case "failed":
				return `❌ **Upstream launch failed**\n${repo} — ${request.problem}\n${clip(request.error, 300)}\nLaunch again, or cancel.${proposedLine}`;
			case "cancelled":
				return `Cancelled. Nothing was launched for ${repo}.`;
			case "already-started":
				return `Upstreaming has already started. Nothing was launched for ${repo}.`;
			case "retracted":
				return request.launch.length > 0
					? `Retracted. The session launched for ${repo} on branch \`${request.branch}\` never started.`
					: `Retracted. Nothing was launched for ${repo}.`;
			case "expired":
				return `This request expired after seven days. Nothing was launched for ${repo}.`;
		}
	}

	/** The card's full text, the requester's head on top and the state body below. */
	function requestText(request: RequestCard): string {
		if (isApproval(request))
			return [
				request.head,
				`**${request.kind} approval** · ${request.state}`,
				request.summary,
				request.state === "pending" || request.state === "armed" ? request.dependencyHold : "",
				request.state === "armed" ? request.threadHold : "",
				request.url,
				request.sha,
				request.worktree,
				request.condition,
				request.question,
				request.context,
				...request.options.map((option, index) => `${index + 1}. ${option}`),
			]
				.filter(Boolean)
				.join("\n");
		let body =
			request.kind === "pr"
				? prCardBody(request)
				: request.kind === "push"
					? pushCardBody(request)
					: request.kind === "session"
						? sessionCardBody(request)
						: launchCardBody(request);
		if (request.kind === "push" || request.kind === "pr") {
			const coverage = readCoverageResult(STATE_DIR, `${request.owner}/${request.name}`, request.sha);
			if (request.coverageApplicable === false)
				body += "\nThe coverage check does not apply because this repository has no supported coverage runner.";
			else if (coverage !== null) body += `\n${coverageLine(coverage)}`;
		}
		return request.head.length > 0 ? `${request.head}\n\n${body}` : body;
	}

	/** The text and buttons a request's card carries in its current state. */
	function requestMessage(request: RequestCard) {
		return {
			text: toTelegramHtml(request.kind !== "launch" ? requestText(request) : fitToTelegram(requestText(request), "")),
			parse_mode: "HTML",
			reply_markup: { inline_keyboard: requestButtons(request) },
		};
	}

	/** Edits the request's card to its current state, which a later redraw of the card replaces. */
	async function redrawRequestCard(cfg: Config, request: RequestCard): Promise<void> {
		const messageId = request.messageId;
		if (messageId === null) return;
		await settleMessage(messageId, (onRefused) =>
			callTelegramRaw<TelegramMessage>(
				cfg,
				"editMessageText",
				{ chat_id: cfg.chatId, message_id: messageId, ...requestMessage(request) },
				15_000,
				onRefused,
			),
		);
	}

	/** Shows a request's current state again on the card whose tap it no longer takes, and nothing on the board. */
	function settleStaleRequestTap(cfg: Config, messageId: number | undefined, request: RequestCard | null): void {
		if (messageId === undefined || messageId === readDashboard()?.messageId) return;
		if (request === null) detach(() => settleKeyboard(messageId, closedKeyboard("Request gone")), "gone request card");
		else if (request.messageId === messageId) detach(() => redrawRequestCard(cfg, request), "stale request card");
	}

	/**
	 * Sends a request's card again at the bottom of the chat and retires the older copy, which stays live when the
	 * send fails. A request that changed during the send gets its new card redrawn.
	 */
	async function resendRequestCard(cfg: Config, request: RequestCard): Promise<boolean> {
		if ((request.kind === "pr" || request.kind === "session") && request.document) {
			const uploaded = await uploadTelegram(cfg, "sendDocument", { chat_id: cfg.chatId }, [
				{
					field: "document",
					name: `${request.kind}-${request.id}.md`,
					data: Buffer.from(request.kind === "pr" ? request.body : request.prompt),
				},
			]);
			if (uploaded === null) return false;
		}
		const message = requestMessage(request);
		const sent = await callTelegram<TelegramMessage>(cfg, "sendMessage", { chat_id: cfg.chatId, ...message }, 15_000);
		if (!isTelegramMessageId(sent?.message_id)) return false;
		const messageId = sent.message_id;
		const current = await withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
			const stored = readRequest(request.id) ?? request;
			writePrivateJson(REQUESTS_DIR, `${request.id}.json`, { ...stored, messageId });
			return stored;
		});
		const older = current.messageId;
		if (older !== null) detach(() => retireRequestCopy(cfg, older), "older request card");
		if (JSON.stringify(requestMessage(current)) !== JSON.stringify(message))
			detach(() => redrawRequestCard(cfg, { ...current, messageId }), "request card");
		return true;
	}

	/** Deletes the older copy of a request's card, or leaves it one dead button when Telegram will not delete it. */
	async function retireRequestCopy(cfg: Config, messageId: number): Promise<void> {
		const target = { chat_id: cfg.chatId, message_id: messageId };
		if ((await callTelegram<boolean>(cfg, "deleteMessage", target, 10_000)) === true) return;
		await settleKeyboard(messageId, closedKeyboard("Sent again below"));
	}

	/** Sends every request waiting for a tap again, the newest last so it ends at the bottom of the chat. */
	async function resendWaitingRequests(cfg: Config): Promise<void> {
		const waits = (request: RequestCard): boolean => requestStanding(request.state) === "waiting";
		const waiting = allRequests()
			.filter(waits)
			.sort((left, right) => left.at - right.at || right.id.localeCompare(left.id));
		if (waiting.length === 0) {
			pollerNotice("No request waits for a tap.");
			return;
		}
		let refused = 0;
		for (const { id } of waiting) {
			const request = readRequest(id);
			if (request === null || !waits(request)) continue;
			if (!(await resendRequestCard(cfg, request))) refused++;
		}
		if (refused > 0)
			pollerNotice(
				`${refused} of ${waiting.length} waiting requests could not be sent again. Send /pending to try once more.`,
			);
	}

	/**
	 * What a request's requester hears when it reaches an outcome. The word is a status update written
	 * by no one. A live requester's own drain delivers it as news that starts no turn, and an ended one holds it
	 * until its resume card delivers it, where it gets its own line. A `quiet` word for an ended requester drops.
	 */
	function tellRequester(request: RequestCard, text: string, quiet = false): void {
		const requester = request.requester;
		if (quiet && !isLiveSession(requester)) return;
		const item: PendingItem = {
			kind: "launch",
			at: Date.now(),
			requestId: request.id,
			state: request.state,
			text,
			summary: isApproval(request)
				? `${request.kind} approval ${request.id} ${request.state}`
				: request.kind === "session"
					? `Fresh session proposal for ${request.title} ${request.state}`
					: request.kind !== "launch"
						? `${request.kind === "push" ? "Push" : "PR"} proposal for ${request.owner}/${request.name} ${request.state}`
						: launchSummary(request.owner, request.name, request.state as LaunchOutcomeState),
		};
		writePrivateJson(
			join(PENDING_DIR, requester),
			`l-${Date.now()}-${randomUUID().replaceAll("-", "").slice(0, 12)}.json`,
			item,
		);
		if (!isLiveSession(requester)) detach(() => raiseResumeCard(requester), "resume card");
	}

	/**
	 * Routes a reply to a launch card back to the requester as the user's own words, the way a plain reply
	 * does. A live requester takes it straight into the inbox, and an ended one keeps it held until a resume,
	 * where its word wakes the resume card.
	 */
	function holdReply(
		request: RequestCard,
		text: string,
		messageId: number,
		updateId: number,
		cardId: number,
		voice: boolean,
	): void {
		const requester = request.requester;
		const entry: InboxEntry = {
			kind: "text",
			value: text,
			messageId,
			replyTo: cardId,
			...(voice ? { voice: true } : {}),
		};
		if (isLiveSession(requester)) {
			deliver(requester, updateId, entry);
			return;
		}
		const item: PendingItem = {
			kind: "inbox",
			at: Date.now(),
			updateId,
			summary:
				request.kind === "session"
					? `your reply to the fresh session proposal for ${request.title}: ${clip(text, 60)}`
					: `your reply to the ${request.kind === "pr" ? "PR proposal" : request.kind === "push" ? "push proposal" : "upstream launch request"} for ${request.owner}/${request.name}: ${clip(text, 60)}`,
			entry,
		};
		writePrivateJson(join(PENDING_DIR, requester), `i-${updateId}.json`, item);
		detach(() => raiseResumeCard(requester), "resume card");
	}

	/**
	 * Runs the launch from the request the Launch tap wrote and settles the card and the requester from
	 * its outcome. The tap blocked every other move of a `launching` request, and the interrupted sweep
	 * only fires when the launch's own process is dead, so the passed request still names this launch.
	 */
	async function runLaunch(cfg: Config, launching: LaunchRequest): Promise<void> {
		const unreachable = await probeModelServer(launching);
		const outcome: LaunchOutcome =
			unreachable.length > 0
				? { ok: false, error: unreachable }
				: await performUpstreamLaunch(
						{
							owner: launching.owner,
							name: launching.name,
							slug: launching.slug,
							doc: launching.doc,
							problem: launching.problem,
						},
						launching.requester,
						launching.tmux,
						launching.launchModel,
					);
		const id = launching.id;
		// The card may have been sent again while the launch ran.
		const messageId = readRequest(id)?.messageId ?? launching.messageId;
		if (outcome.ok) {
			const done: LaunchRequest = {
				...launching,
				messageId,
				state: "launched",
				stateAt: Date.now(),
				branch: outcome.branch,
				tab: outcome.tab,
				launch: outcome.launch,
				clone: outcome.clonePath,
			};
			writePrivateJson(REQUESTS_DIR, `${id}.json`, done);
			detach(() => redrawRequestCard(cfg, done), "launch card");
			tellRequester(
				done,
				`The upstream launch for ${done.owner}/${done.name} opened branch \`${outcome.branch}\` in tmux \`${outcome.tab}\`${launchedOn(done) ? ` on ${launchedOn(done)}` : ""}.`,
			);
		} else {
			const failed: LaunchRequest = {
				...launching,
				messageId,
				state: "failed",
				stateAt: Date.now(),
				error: clip(outcome.error, 400),
			};
			writePrivateJson(REQUESTS_DIR, `${id}.json`, failed);
			detach(() => redrawRequestCard(cfg, failed), "launch card");
			tellRequester(
				failed,
				`The upstream launch for ${failed.owner}/${failed.name} failed: ${clip(outcome.error, 300)}`,
			);
		}
	}

	/** The card's taps, answered from the request file by whoever holds the poller lock. */
	async function answerRequestCallback(cfg: Config, callback: TelegramCallbackQuery, data: string): Promise<void> {
		const rest = data.slice(2);
		const sep = rest.indexOf(":");
		const request = readRequest(sep === -1 ? rest : rest.slice(0, sep));
		const action = sep === -1 ? "" : rest.slice(sep + 1);
		if (request === null) {
			settleStaleRequestTap(cfg, callback.message?.message_id, null);
			acknowledge(cfg, callback.id, "That request is closed.");
			return;
		}
		if (action === "v") {
			const settled = requestStanding(request.state) === "settled";
			acknowledge(cfg, callback.id, settled ? `That request is ${request.state}.` : "Sending the request card.");
			if (!settled && !(await resendRequestCard(cfg, request))) pollerNotice("The request card could not be sent.");
			return;
		}
		if (isApproval(request)) {
			await answerApprovalCallback(cfg, callback, request, action);
			return;
		}
		if (request.kind !== "launch") {
			await answerActionCallback(cfg, callback, request, action);
			return;
		}
		if (request.state === "launching") {
			acknowledge(cfg, callback.id, "That request is already starting.");
			return;
		}
		const open = request.state === "pending" || request.state === "failed";
		const launches = action === "l" || (action === "d" && request.model !== null);
		if (!open || (!launches && action !== "c" && action !== "a")) {
			settleStaleRequestTap(cfg, callback.message?.message_id, request);
			acknowledge(cfg, callback.id, "That request is closed.");
			return;
		}
		const now = Date.now();
		if (launches) {
			// The state write lands before the launch runs, so a tap queued behind it sees `launching`.
			const launching: LaunchRequest = {
				...request,
				tapped: action,
				state: "launching",
				stateAt: now,
				launchPid: process.pid,
				error: "",
				launchModel: action === "l" && request.model !== null ? request.model.selector : "",
			};
			writePrivateJson(REQUESTS_DIR, `${request.id}.json`, launching);
			detach(() => runLaunch(cfg, launching), "upstream launch");
			detach(() => redrawRequestCard(cfg, launching), "launch card");
			acknowledge(cfg, callback.id, "Starting it.");
			return;
		}
		const state: LaunchRequestState = action === "c" ? "cancelled" : "already-started";
		const settled: LaunchRequest = { ...request, tapped: action, state, stateAt: now, error: "" };
		writePrivateJson(REQUESTS_DIR, `${request.id}.json`, settled);
		tellRequester(
			settled,
			state === "cancelled"
				? `The upstream launch request for ${settled.owner}/${settled.name} was cancelled on Telegram.`
				: `The upstream launch request for ${settled.owner}/${settled.name} was closed as already started.`,
			true,
		);
		detach(() => redrawRequestCard(cfg, settled), "launch card");
		acknowledge(cfg, callback.id, state === "cancelled" ? "Cancelled." : "Nothing will be launched.");
	}

	/** The poller's sweep of the request files, covering interrupted launches and the seven-day expiry. */
	function requestTick(): void {
		const now = Date.now();
		const commitHeads = new Map<string, ReturnType<typeof run>>();
		if (config !== null) {
			const cfg = config;
			detach(() => finishNightBatch(cfg), "night batch");
		}
		for (const request of allRequests()) {
			if (
				request.kind === "pr" &&
				request.state === "done" &&
				request.mergeWhenGreen &&
				!readRequest(`${request.id}-merge`)
			)
				detach(() => ensureMergeApproval(request), "merge permission recovery");
			if (isApproval(request)) {
				if (
					request.kind === "merge" &&
					(request.state === "armed" || (request.state === "running" && request.mergeUuid !== ""))
				)
					ensureWatch(request.requester, request.url);
				if (request.kind === "commit" && request.state === "pending" && now - request.at <= REQUEST_EXPIRY_MS) {
					let head = commitHeads.get(request.worktree);
					if (head === undefined) {
						head = run("git", ["-C", request.worktree, "rev-parse", "--verify", "HEAD"], 10_000);
						commitHeads.set(request.worktree, head);
					}
					const checking = head;
					detach(async () => {
						const result = await checking;
						if (!result.ok || result.stdout !== request.sha)
							await advanceApproval(request, "moved", {
								error: "The worktree head moved or is unavailable. Request approval again.",
							});
					}, "commit head check");
				}
				if (["pending", "approved", "armed", "failed"].includes(request.state) && now - request.at > REQUEST_EXPIRY_MS)
					detach(async () => {
						await advanceApproval(request, "expire");
					}, "approval expiry");
				else if (
					request.kind === "merge" &&
					request.state === "running" &&
					request.mergeUuid === "" &&
					now - request.stateAt > ACTION_REQUEST_TIMEOUT_MS * 3 &&
					!processRuns(request.launchPid)
				)
					detach(async () => {
						const recovered = await changeRequest(request, { state: "armed", stateAt: Date.now(), launchPid: 0 });
						if (recovered !== null) ensureWatch(recovered.requester, recovered.url);
					}, "merge recovery");
				continue;
			}
			if (request.kind !== "launch") {
				const cfg = config;
				if (cfg !== null) {
					if (
						request.state === "running" &&
						now - request.stateAt > ACTION_REQUEST_TIMEOUT_MS * 3 &&
						!processRuns(request.launchPid)
					) {
						detach(async () => {
							if (request.kind === "pr") await recoverPrRequest(cfg, request);
							else if (request.kind === "session") await recoverSessionRequest(cfg, request);
							else await recoverPushRequest(cfg, request);
						}, "proposal recovery");
					} else if (["pending", "armed", "failed"].includes(request.state) && now - request.at > REQUEST_EXPIRY_MS) {
						detach(
							() =>
								settleActionRequest(
									cfg,
									request,
									"expired",
									`The ${request.kind === "session" ? "fresh session" : request.kind === "push" ? "push" : "PR"} proposal expired after seven days.`,
								),
							"action expiry",
						);
					}
				}
				continue;
			}
			if (request.state === "launching" && !processRuns(request.launchPid)) {
				// The worktree may be half made, so a retry that hits it reports the collision on the card.
				const failed: LaunchRequest = { ...request, state: "failed", stateAt: now, error: "interrupted" };
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, failed);
				tellRequester(
					failed,
					`The upstream launch for ${failed.owner}/${failed.name} was interrupted while starting and is not running.`,
				);
				const cfg = config;
				if (cfg !== null) detach(() => redrawRequestCard(cfg, failed), "launch card");
				continue;
			}
			if (request.state === "pending" || request.state === "failed") {
				if (now - request.at <= REQUEST_EXPIRY_MS) continue;
				const expired: LaunchRequest = { ...request, state: "expired", stateAt: now };
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, expired);
				tellRequester(
					expired,
					`The upstream launch request for ${expired.owner}/${expired.name} expired after seven days.`,
					true,
				);
				const cfg = config;
				if (cfg !== null) detach(() => redrawRequestCard(cfg, expired), "launch card");
			}
		}
	}

	/** Removes a retracted request's card, editing it to its closure when Telegram will not delete it. */
	async function deleteRequestCard(cfg: Config, request: RequestCard): Promise<void> {
		const messageId = request.messageId;
		if (messageId === null) return;
		const target = { chat_id: cfg.chatId, message_id: messageId };
		if ((await callTelegram<boolean>(cfg, "deleteMessage", target, 10_000)) === true) return;
		detach(() => redrawRequestCard(cfg, request), "retracted request card");
	}

	const EDGE_WORDS: Record<EdgeType, string> = {
		upstream: "upstream",
		"waits-on": "waits on",
		"follows-up": "follows up",
		related: "related",
	};

	registerTool({
		name: "session_graph",
		label: "Session Graph",
		description: `Record and read the dependencies between omp sessions, kept for a year across restarts. \`action\` \`show\` (the default) lists what this session waits on and who waits on it, each with its status and pull request. \`status\` sets this session's \`status\` to one of ${AGENT_STATUSES.join(", ")}, with an optional \`note\` and an optional GitHub pull request URL in \`pr\` whose state is then polled. \`pushed\`, \`done\`, \`not-needed\` and \`abandoned\` are outcomes that wake every session waiting on this one, and so are a PR opening, merging or closing. The one exception is the session that launched this one through upstream_launch: a push or an opened PR joins its running turn or waits for its next one. \`link\` declares an edge from this session of \`type\` \`waits-on\` (this session needs \`to\` to reach an outcome first, and is woken by its outcomes), \`follows-up\` (this session continues the work of \`to\`) or \`related\`. \`unlink\` removes an edge this session declared. \`to\` is a live session's badge emoji or tag, or a session id prefix of at least 8 characters, which also reaches ended sessions. \`find\` lists the sessions whose label, repository or folder contains \`query\`, with their ids. Upstream edges come only from upstream_launch.`,
		approval: "read",
		parameters: z.object({
			action: z.string().optional(),
			status: z.string().optional(),
			note: z.string().optional(),
			pr: z.string().optional(),
			type: z.string().optional(),
			to: z.string().optional(),
			query: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const p = params as Record<string, unknown>;
			const arg = (key: string): string => (typeof p[key] === "string" ? (p[key] as string).trim() : "");
			const reply = (text: string, details: Record<string, unknown> = {}) => ({
				content: [{ type: "text" as const, text }],
				details,
			});
			const refuse = (text: string) => ({ ...reply(text), isError: true });
			if (config === null) {
				return refuse(
					"The dependency graph rides the omp-telegram session registry, which starts only once the bot is paired with `node setup.mjs`.",
				);
			}
			const self = sessionId;
			const action = arg("action").length > 0 ? arg("action") : "show";
			const { nodes, prs } = graphSnapshot();
			const byId = new Map(nodes.map((node) => [node.session, node]));
			const describe = (id: string): string => {
				const node = byId.get(id);
				if (node === undefined) return `session ${id}`;
				const pr = prs.get(id);
				const link = pr?.url ?? node.pr;
				return `${nodeTitle(node)} \u2014 ${displayedStatus(node, pr)} \u2014 ${nodePlace(node)}${link === undefined ? "" : ` \u2014 ${link}`} \u2014 session ${id}`;
			};

			if (action === "show") {
				const edges = [
					...new Map(nodes.flatMap((n) => n.edges).map((e) => [`${e.type} ${e.from} ${e.to}`, e])).values(),
				];
				const blocking = (type: EdgeType) => type === "upstream" || type === "waits-on";
				const sections: [string, string[]][] = [
					[
						"Waits on",
						edges
							.filter((e) => e.from === self && blocking(e.type))
							.map((e) => `- [${EDGE_WORDS[e.type]}] ${describe(e.to)}`),
					],
					[
						"Waited on by",
						edges
							.filter((e) => e.to === self && blocking(e.type))
							.map((e) => `- [${EDGE_WORDS[e.type]}] ${describe(e.from)}`),
					],
					[
						"Other links",
						edges
							.filter((e) => !blocking(e.type) && (e.from === self || e.to === self))
							.map((e) =>
								e.type === "related"
									? `- related to ${describe(e.from === self ? e.to : e.from)}`
									: e.from === self
										? `- this session follows up ${describe(e.to)}`
										: `- ${describe(e.from)} follows up this session`,
							),
					],
				];
				const own = byId.get(self);
				const head =
					own === undefined
						? `This session (${self}) has no node yet. Set a status or declare a link to create it.`
						: `This session: ${describe(self)}${own.note.length > 0 ? `\nNote: ${own.note}` : ""}`;
				const body = sections
					.filter(([, lines]) => lines.length > 0)
					.map(([title, lines]) => `${title}:\n${lines.join("\n")}`);
				return reply([head, ...body].join("\n\n"));
			}

			if (action === "find") {
				const needle = arg("query").toLowerCase();
				if (needle.length === 0) return refuse("Pass the text to look for in `query`.");
				const found = nodes.filter((node) =>
					[node.label, node.repo ?? "", node.cwd, node.branch ?? "", node.session].some((field) =>
						field.toLowerCase().includes(needle),
					),
				);
				return reply(
					found.length === 0
						? `No session matches "${needle}".`
						: found.map((node) => `- ${describe(node.session)}`).join("\n"),
				);
			}

			if (action === "status") {
				const status = arg("status");
				if (!(AGENT_STATUSES as readonly string[]).includes(status)) {
					return refuse(`\`status\` must be one of ${AGENT_STATUSES.join(", ")}.`);
				}
				const pr = arg("pr");
				if (pr.length > 0 && !GITHUB_PR_URL.test(pr)) {
					return refuse("`pr` must be a GitHub pull request URL, such as https://github.com/owner/repo/pull/12.");
				}
				const before = readNode(self)?.status;
				const node = saveOwnNode(ctx, (n) => {
					n.status = status as LedgerNode["status"];
					n.note = clip(arg("note"), 500);
					if (pr.length > 0) n.pr = pr;
				});
				if (pr.length > 0) ensureWatch(self, pr);
				const outcome = outcomeOfStatus(before, status as (typeof AGENT_STATUSES)[number]);
				const woken = outcome === null ? 0 : emitOutcome(node, outcome, node.pr ?? readPr(self)?.url);
				return reply(
					`Recorded status ${status}.${outcome === null ? "" : ` It is an outcome, sent to ${woken} dependent session${woken === 1 ? "" : "s"}.`}`,
					{ status, outcome, woken },
				);
			}

			if (action === "link" || action === "unlink") {
				const type = arg("type") as EdgeType;
				if (type === "upstream")
					return refuse(
						"Upstream edges come only from upstream_launch, and upstream_launch retract clears a launch whose session never started.",
					);
				if (!(["waits-on", "follows-up", "related"] as string[]).includes(type)) {
					return refuse("`type` must be waits-on, follows-up or related.");
				}
				const to = arg("to");
				if (action === "unlink") {
					const own = readNode(self);
					const target = resolveSession(to) ?? "";
					const kept = (own?.edges ?? []).filter(
						(e) =>
							!(
								e.from === self &&
								e.type === type &&
								(e.to === target || (to.length >= 8 && e.to.startsWith(to.toLowerCase())))
							),
					);
					if (own === null || kept.length === own.edges.length) {
						return refuse(`This session declared no ${EDGE_WORDS[type]} edge to ${to}.`);
					}
					saveOwnNode(ctx, (n) => {
						n.edges = kept;
					});
					return reply(`Removed the ${EDGE_WORDS[type]} edge to ${to}.`);
				}
				const target = resolveSession(to);
				if (target === null) {
					return refuse(
						`No live session or graph node answers to ${to}. Use a badge emoji, a tag, or a session id prefix of at least 8 characters from \`find\`.`,
					);
				}
				if (target === self) return refuse("A session cannot depend on itself.");
				if (type === "waits-on") {
					const loop = blockingPath(nodes, self, target);
					if (loop !== null) {
						return refuse(
							`${describe(target)} already waits on this session through ${[...loop, target].map((id) => id.slice(0, 13)).join(" -> ")}, so this link would close a loop that nothing could ever wake. Report the conflict to your user.`,
						);
					}
				}
				saveOwnNode(ctx, (n) => {
					if (!n.edges.some((e) => e.type === type && e.to === target)) {
						n.edges.push({ from: self, to: target, type, at: Date.now() });
					}
				});
				return reply(`Recorded: this session ${EDGE_WORDS[type]} ${describe(target)}.`, { to: target, type });
			}
			return refuse("`action` must be show, status, link, unlink or find.");
		},
	});

	registerTool({
		name: "pr_watch",
		label: "PR Watch",
		description: `Watch pull requests so their news reaches you without polling GitHub. \`action\` \`add\` takes a GitHub pull request URL in \`url\` and answers with the pull request's current state, so you never wait for news you already have. \`remove\` stops watching one you added, and \`list\` shows what this session watches. Every watched pull request sends an update written by no one when it is merged or closed, when any review lands, bots and comment-only ones included, when anyone but you comments in its conversation, with maintainers' comments marked, when a check newly fails on the head commit or its CI turns fully green, and when it starts to conflict with its base branch so GitHub cannot merge it. Each update joins your running turn, or wakes you when idle. The pull requests a \`gh pr create\` in bash opens for you, those opened within a week for a branch you pushed from bash, and the one you name in \`session_graph\` are watched without asking, so other pull requests need \`add\`. To wait for a pull request nobody has opened yet, \`add\` takes \`repo\` as \`owner/name\` instead of \`url\`, narrowed by any of \`author\` and \`label\`, matched whole, and \`head\` and \`title\`, matched as contained text, all ignoring case. It answers with the matching pull requests already open, which it never reports. The first later pull request that matches, checked every minute among the repository's fifty newest, wakes you with its link, title, author and head branch, is then watched like one you add when it is open, and ends the wait. \`list\` names each such wait with an \`id\`, which \`remove\` takes in place of \`url\`.`,
		approval: "read",
		parameters: z.object({
			action: z.string().optional(),
			url: z.string().optional(),
			repo: z.string().optional(),
			author: z.string().optional(),
			head: z.string().optional(),
			label: z.string().optional(),
			title: z.string().optional(),
			id: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const p = params as Record<string, unknown>;
			const arg = (key: string): string => (typeof p[key] === "string" ? (p[key] as string).trim() : "");
			const reply = (text: string, details: Record<string, unknown> = {}) => ({
				content: [{ type: "text" as const, text }],
				details,
			});
			const refuse = (text: string) => ({ ...reply(text), isError: true });
			if (config === null) {
				return refuse(
					"PR watches ride the omp-telegram session registry, which starts only once the bot is paired with `node setup.mjs`.",
				);
			}
			const self = sessionId;
			const dir = join(WATCH_DIR, self);
			const openingDir = join(OPENING_WATCH_DIR, self);
			const action = arg("action").length > 0 ? arg("action") : "list";
			if (action === "list") {
				const rows: string[] = [];
				for (const entry of listJson(dir)) {
					const watch = prWatchOf(readJsonFile(join(dir, entry)));
					if (watch === null || watch.ended) continue;
					rows.push(`- ${watch.url} \u2014 watched for ${requestAge(watch.at)}`);
				}
				for (const entry of listJson(openingDir)) {
					const watch = openingWatchOf(readJsonFile(join(openingDir, entry)));
					if (watch === null) continue;
					rows.push(
						`- the next pull request opened on ${watch.owner}/${watch.name} with ${describeFilter(watch)} \u2014 id \`${watch.id}\`, waited on for ${requestAge(watch.at)}`,
					);
				}
				return reply(
					rows.length === 0
						? "This session watches no pull requests. The pull requests you open with `gh pr create`, those opened for a branch you pushed and the one you name in `session_graph` are watched without asking, so other pull requests need `add`."
						: rows.join("\n"),
				);
			}
			if (action === "remove" && arg("id").length > 0) {
				const id = arg("id");
				if (!listJson(openingDir).includes(`${id}.json`)) {
					return refuse(`This session has no pull request subscription \`${id}\`. \`list\` shows the ids it has.`);
				}
				removeStatePath(openingDir, `${id}.json`);
				return reply(`Stopped waiting for the pull request subscription \`${id}\`.`, { id });
			}
			if (action === "add" && arg("repo").length > 0) {
				if (arg("url").length > 0) {
					return refuse("Pass `url` to watch a pull request that exists, or `repo` to wait for one, not both.");
				}
				const repository = githubRepoOf(arg("repo"));
				if (repository === null) return refuse("`repo` must be a GitHub repository as `owner/name`.");
				const filter: OpeningFilter = { author: null, head: null, label: null, title: null };
				for (const key of ["author", "head", "label", "title"] as const) {
					const value = arg(key);
					if (value.length > SUBSCRIPTION_TEXT_MAX) {
						return refuse(`\`${key}\` holds at most ${SUBSCRIPTION_TEXT_MAX} characters.`);
					}
					filter[key] = value.length > 0 ? value : null;
				}
				const repo = `${repository.owner}/${repository.name}`;
				const id = subscriptionId(
					[repository.owner.toLowerCase(), repository.name.toLowerCase()],
					Object.values(filter).map((value) => value?.toLowerCase() ?? null),
				);
				if (openingWatchOf(readJsonFile(join(openingDir, `${id}.json`))) !== null) {
					return reply(`Already waiting for a pull request on ${repo} with ${describeFilter(filter)} (id \`${id}\`).`, {
						id,
					});
				}
				const fetched = await queryRepositories(
					[repository],
					buildOpeningQuery,
					parseOpeningQuery,
					"pull request opening",
				);
				const got = fetched.get(repo.toLowerCase());
				if (got === undefined || got.items === null) {
					return refuse(
						got?.gone === true
							? `GitHub does not find the repository ${repo}, so no pull request can be opened on it.`
							: `Could not read the pull requests of ${repo} from GitHub (${clip(got?.error ?? "", 200) || "the query failed"}). Check that gh is authenticated and can read it.`,
					);
				}
				const items: OpenedPr[] = got.items;
				writePrivateJson(openingDir, `${id}.json`, {
					id,
					owner: repository.owner,
					name: repository.name,
					...filter,
					by: self,
					at: Date.now(),
					after: Math.max(0, ...items.map((pr) => pr.number)),
				} satisfies OpeningWatch);
				const already = items.filter((pr) => pr.state === "OPEN" && filterMatches(filter, pr));
				const present =
					already.length === 0
						? `No open pull request among the ${items.length} newest on ${repo} matches yet.`
						: `Already open and matching, so never reported by this subscription: ${already.map((pr) => pr.url).join(", ")}. \`add\` one with \`url\` to watch it.`;
				return reply(
					`Waiting for the next pull request opened on ${repo} with ${describeFilter(filter)} (id \`${id}\`).\n${present}\nThe first match wakes you with an update written by no one, an open one is then watched like a pull request you add, and the subscription ends.`,
					{ id, already: already.map((pr) => pr.url) },
				);
			}
			const url = arg("url");
			if (url.length === 0) {
				return refuse(
					"Pass the GitHub pull request URL in `url`, or `repo` with `add` to wait for one to be opened, or `id` with `remove` to end that wait.",
				);
			}
			const key = prWatchKeyOf(url);
			if (key === null) {
				return refuse("`url` must be a GitHub pull request URL, such as https://github.com/owner/repo/pull/12.");
			}
			if (action === "remove") {
				const name = prWatchName(key.owner, key.name, key.number);
				const watched = prWatchOf(readJsonFile(join(dir, `${name}.json`)));
				if (watched === null || watched.ended) {
					return refuse(`This session does not watch ${key.owner}/${key.name}#${key.number}.`);
				}
				const armed = allRequests().some(
					(request) =>
						isApproval(request) &&
						request.kind === "merge" &&
						request.requester === sessionId &&
						request.owner === key.owner &&
						request.name === key.name &&
						request.number === key.number &&
						["armed", "running"].includes(request.state),
				);
				if (armed)
					return reply(
						`Merge approval retains the watch for ${key.owner}/${key.name}#${key.number}. Retract the merge approval to stop it.`,
						{ url },
					);
				removeStatePath(dir, `${name}.json`);
				return reply(`Stopped watching ${key.owner}/${key.name}#${key.number}.`, { url });
			}
			if (action !== "add") return refuse("`action` must be add, remove or list.");
			const name = prWatchName(key.owner, key.name, key.number);
			const existing = prWatchOf(readJsonFile(join(dir, `${name}.json`)));
			if (existing !== null && !existing.ended) {
				return reply(`Already watching ${key.owner}/${key.name}#${key.number}.`, { url });
			}
			const alias = "w0";
			const queried = await run(
				"gh",
				[
					"api",
					"graphql",
					"-f",
					`query=${buildWatchQuery([{ alias, owner: key.owner, name: key.name, number: key.number }])}`,
				],
				60_000,
			);
			let answer: WatchQueryAnswer = {};
			try {
				answer = JSON.parse(queried.stdout);
			} catch {}
			const fetched = parseWatchQuery(answer, [alias]);
			if (fetched === null) {
				return refuse(
					`Could not read the pull request from GitHub (${clip(queried.stderr, 200) || "no output"}); check that gh is authenticated and can read ${key.owner}/${key.name}.`,
				);
			}
			const got = fetched.get(alias) as WatchFetch;
			if (got.data === null) {
				return refuse(
					`GitHub does not find pull request ${key.owner}/${key.name}#${key.number}, so there is nothing to watch (${clip(got.error, 200)}).`,
				);
			}
			const data = got.data;
			if (data.state !== "OPEN") {
				return reply(
					`Pull request ${key.owner}/${key.name}#${key.number} is already ${data.state === "MERGED" ? "merged" : "closed"}, so there is nothing to watch.`,
					{ state: data.state.toLowerCase() },
				);
			}
			// The watch is seeded with what add saw, so the first poll reports only what is new.
			const verdict = verdictOf(data);
			const reviewCount = data.reviews.length;
			const commentCount = data.comments.length;
			writePrivateJson(dir, `${name}.json`, {
				url,
				owner: key.owner,
				name: key.name,
				number: key.number,
				by: self,
				at: Date.now(),
				seeded: true,
				ended: false,
				head: data.headRefOid,
				redChecks: verdict === "red" ? failingCheckNames(data.contexts) : [],
				greenSent: verdict === "green",
				conflictSent: data.mergeable === "CONFLICTING",
				reviews: data.reviews.map((review) => review.id),
				comments: data.comments.map((comment) => comment.id),
			});
			const state = data.isDraft ? "open (draft)" : "open";
			const ci =
				verdict === "red"
					? `CI red on ${failingCheckNames(data.contexts).join(", ")}`
					: verdict === "green"
						? "CI green"
						: "CI still running";
			const seen = `${reviewCount === 1 ? "1 review" : `${reviewCount} reviews`} and ${commentCount === 1 ? "1 comment" : `${commentCount} comments`}`;
			const conflict = data.mergeable === "CONFLICTING" ? ", in conflict with its base branch" : "";
			return reply(
				`Watching ${key.owner}/${key.name}#${key.number} (${url}).\nCurrent state: ${state}, ${ci}${conflict}, ${seen} already seen.\nA merge or close wakes you with an update written by no one. A new review or comment, a newly failing check, the CI turning green on a new head, or a new conflict with its base branch joins your running turn or waits for your next one.`,
				{ url, state },
			);
		},
	});

	registerTool({
		name: "release_watch",
		label: "Release Watch",
		description: `Wait for the next version of a package without polling its registry. \`action\` \`add\` takes \`registry\`, \`crates.io\` or \`github\`, and \`package\`, a crate name or a GitHub repository as \`owner/name\` whose releases count. It answers with the newest version already published, which it never reports. The first version published after it that is not yanked wakes you with an update written by no one naming the package, version, publication time and link, and the subscription then ends. Pre-releases count only with \`prereleases\` set to true, and GitHub draft releases never. On crates.io, \`requires\` narrows it to versions declaring a dependency, an object with \`crate\` and optionally \`req\`, the exact requirement such as \`=422.0.0\` compared without spaces, and \`add\` says whether the newest version already declares it. Registries are checked every five minutes. A version published after this session ended is held for its resume card. \`list\` names each subscription with an \`id\`, which \`remove\` takes.`,
		approval: "read",
		parameters: z.object({
			action: z.string().optional(),
			registry: z.string().optional(),
			package: z.string().optional(),
			prereleases: z.boolean().optional(),
			requires: z.object({ crate: z.string(), req: z.string().optional() }).optional(),
			id: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const p = params as Record<string, unknown>;
			const arg = (key: string): string => (typeof p[key] === "string" ? (p[key] as string).trim() : "");
			const reply = (text: string, details: Record<string, unknown> = {}) => ({
				content: [{ type: "text" as const, text }],
				details,
			});
			const refuse = (text: string) => ({ ...reply(text), isError: true });
			if (config === null) {
				return refuse(
					"Release watches ride the omp-telegram session registry, which starts only once the bot is paired with `node setup.mjs`.",
				);
			}
			const self = sessionId;
			const dir = join(RELEASE_WATCH_DIR, self);
			const action = arg("action").length > 0 ? arg("action") : "list";
			if (action === "list") {
				const rows: string[] = [];
				for (const entry of listJson(dir)) {
					const watch = releaseWatchOf(readJsonFile(join(dir, entry)));
					if (watch === null) continue;
					const narrowed = [
						watch.prereleases ? "pre-releases included" : "",
						watch.requires === null ? "" : `declaring ${describeRequires(watch.requires)}`,
					].filter((part) => part.length > 0);
					rows.push(
						`- the next ${watch.package} version on ${REGISTRY_NAMES[watch.registry]}${narrowed.length > 0 ? ` (${narrowed.join(", ")})` : ""} \u2014 id \`${watch.id}\`, waited on for ${requestAge(watch.at)}`,
					);
				}
				return reply(rows.length === 0 ? "This session waits for no release." : rows.join("\n"));
			}
			if (action === "remove") {
				const id = arg("id");
				if (id.length === 0 || !listJson(dir).includes(`${id}.json`)) {
					return refuse(`This session has no release subscription \`${id}\`. \`list\` shows the ids it has.`);
				}
				removeStatePath(dir, `${id}.json`);
				return reply(`Stopped waiting for the release subscription \`${id}\`.`, { id });
			}
			if (action !== "add") return refuse("`action` must be add, remove or list.");
			const registry = arg("registry");
			if (!(RELEASE_REGISTRIES as readonly string[]).includes(registry)) {
				return refuse("`registry` must be `crates.io` or `github`.");
			}
			const packageName = arg("package");
			const repository = registry === "github" ? githubRepoOf(packageName) : null;
			if (registry === "crates.io" && !CRATE_NAME.test(packageName)) {
				return refuse("`package` must be a crate name as crates.io accepts it.");
			}
			if (registry === "github" && repository === null) {
				return refuse("`package` must be a GitHub repository as `owner/name` for the `github` registry.");
			}
			if (p.prereleases !== undefined && typeof p.prereleases !== "boolean") {
				return refuse("`prereleases` must be true or false.");
			}
			const prereleases = p.prereleases === true;
			let requires: Requires | null = null;
			if (p.requires !== undefined) {
				if (registry !== "crates.io")
					return refuse("`requires` reads crates.io dependency lists, so it needs `crates.io`.");
				const given = p.requires as { crate?: unknown; req?: unknown } | null;
				const crate = typeof given?.crate === "string" ? given.crate.trim() : "";
				const req = typeof given?.req === "string" ? given.req.trim() : "";
				if (!CRATE_NAME.test(crate)) return refuse("`requires.crate` must be a crate name as crates.io accepts it.");
				if ((given?.req !== undefined && typeof given?.req !== "string") || req.length > SUBSCRIPTION_TEXT_MAX) {
					return refuse(`\`requires.req\` must be a requirement of at most ${SUBSCRIPTION_TEXT_MAX} characters.`);
				}
				requires = { crate, req: req.length > 0 ? req : null };
			}
			const id = subscriptionId([registry, ...packageName.toLowerCase().split("/")], {
				prereleases,
				requires: requires === null ? null : { crate: requires.crate.toLowerCase(), req: requires.req },
			});
			if (releaseWatchOf(readJsonFile(join(dir, `${id}.json`))) !== null) {
				return reply(`Already waiting for the next ${packageName} version (id \`${id}\`).`, { id });
			}
			let versions: ReleaseVersion[];
			if (repository !== null) {
				const fetched = await queryRepositories([repository], buildReleaseQuery, parseReleaseQuery, "GitHub release");
				const got = fetched.get(packageName.toLowerCase());
				if (got === undefined || got.items === null) {
					return refuse(
						got?.gone === true
							? `GitHub does not find the repository ${packageName}, so nothing can be released there.`
							: `Could not read the releases of ${packageName} from GitHub (${clip(got?.error ?? "", 200) || "the query failed"}). Check that gh is authenticated and can read it.`,
					);
				}
				versions = got.items;
			} else {
				const fetched = await crateVersions(packageName);
				if (fetched.versions === null) {
					return refuse(
						fetched.status === 404
							? `crates.io has no crate ${packageName}, so nothing can be published under it.`
							: `Could not read the versions of ${packageName} from crates.io (${fetched.status === 0 ? "no answer" : `HTTP ${fetched.status}`}). Try again shortly.`,
					);
				}
				versions = fetched.versions;
			}
			const newest = newestRelevant(versions, prereleases);
			let present =
				newest === null
					? `${packageName} has no ${prereleases ? "" : "stable "}version published yet.`
					: `The newest ${prereleases ? "" : "stable "}version is ${newest.version}, published at ${newest.publishedAt}.`;
			if (requires !== null && newest !== null) {
				const { dependencies } = await crateDependencies(packageName, newest.version);
				present +=
					dependencies === null
						? ` Its dependencies could not be read from crates.io, so whether it declares ${describeRequires(requires)} is unknown.`
						: meetsRequires(requires, dependencies)
							? ` It already declares ${describeRequires(requires)}, so this subscription waits for a later one that does too.`
							: ` It does not declare ${describeRequires(requires)}.`;
			}
			writePrivateJson(dir, `${id}.json`, {
				id,
				registry: registry as ReleaseRegistry,
				package: packageName,
				prereleases,
				requires,
				by: self,
				at: Date.now(),
				checked: newestPublication(versions),
			} satisfies ReleaseWatch);
			return reply(
				`Waiting for the next ${packageName} version on ${REGISTRY_NAMES[registry as ReleaseRegistry]}${requires === null ? "" : ` declaring ${describeRequires(requires)}`} (id \`${id}\`).\n${present}\nThe first version published after it wakes you with an update written by no one, and the subscription ends.`,
				{ id, newest: newest?.version ?? null },
			);
		},
	});

	registerTool({
		name: "session_message",
		label: "Session Message",
		description: `Message another live omp session on this machine, addressed by the badge emoji it shows in Telegram, or by its tag when it has none. Call it with no \`to\` to list the live sessions with their badge, tag, state and folder. With \`to\` and \`text\`, the message reaches that session's agent at its next step without interrupting its tool calls, and wakes it when idle. Every message gets an \`id\`, and an answer passes it as \`reply_to\`. A chain of messages without a user prompt ends after ${AGENT_MAX_HOPS} hops and a send beyond that is refused, so report to your user instead of relaying further. In a turn your user started, a message without \`reply_to\` starts a new chain. Each message costs its recipient a turn, so send questions, answers and handoffs, never acknowledgements. \`text\` holds at most ${AGENT_TEXT_MAX} characters. For longer content, write a file and send its path.`,
		approval: "read",
		parameters: z.object({
			to: z.string().optional(),
			text: z.string().optional(),
			reply_to: z.string().optional(),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			if (config === null) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Session messaging rides the omp-telegram session registry, which starts only once the bot is paired with `node setup.mjs`.",
						},
					],
					details: { sent: false },
					isError: true,
				};
			}
			await followSession(ctx);
			if (!registered) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Another omp process holds this session's id until this session saves a turn, so a reply would reach that process instead. Try again after this turn.",
						},
					],
					details: { sent: false },
					isError: true,
				};
			}
			const p = params as { to?: unknown; text?: unknown; reply_to?: unknown };
			const to = typeof p.to === "string" ? p.to.trim() : "";
			const text = typeof p.text === "string" ? p.text.trim() : "";
			const replyTo = typeof p.reply_to === "string" && p.reply_to.trim().length > 0 ? p.reply_to.trim() : undefined;
			const live = allRecords().filter(({ id, record }) => id !== sessionId && routable(record));
			const peers =
				live.length === 0
					? "No other omp session is live."
					: `Live sessions:\n${live
							.map(
								({ record }) =>
									`${badgeOf(record)} \u2014 tag ${record.tag} \u2014 ${record.state.length > 0 ? record.state : "idle"} \u2014 ${record.cwd}${
										record.summary.length > 0
											? `\n    last status ${Math.max(0, Math.round((Date.now() - record.summaryAt) / 60_000))} min ago: ${record.summary}`
											: ""
									}`,
							)
							.join("\n")}`;
			const refuse = (reason: string) => ({
				content: [{ type: "text" as const, text: reason }],
				details: { sent: false },
				isError: true,
			});
			if (to.length === 0) {
				if (text.length > 0) return refuse(`Name the recipient in \`to\` by its badge emoji or tag. ${peers}`);
				return {
					content: [{ type: "text" as const, text: `This session is ${badge(ctx)}.\n${peers}` }],
					details: {
						peers: live.map(({ record }) => ({
							emoji: record.emoji,
							tag: record.tag,
							label: record.label,
							cwd: record.cwd,
							state: record.state,
						})),
					},
				};
			}
			const self = sessionId;
			const ownId = to.length >= 8 && self.startsWith(to.toLowerCase());
			if ((badgeEmoji.length > 0 && to === badgeEmoji) || to === sessionTag || ownId) {
				return refuse(`${to} is this session's own address. ${peers}`);
			}
			const resolved = resolveSession(to);
			const target = resolved === null ? undefined : live.find(({ id }) => id === resolved);
			// An ended session in the dependency graph gets the message held until it resumes.
			const held = resolved !== null && target === undefined && readNode(resolved) !== null ? resolved : null;
			if (target === undefined && held === null) {
				return refuse(`No live session shows ${to}, and no session in the dependency graph has that id. ${peers}`);
			}
			if (target !== undefined && target.record.messaging < AGENT_PROTOCOL) {
				return refuse(
					`${badgeOf(target.record)} runs an omp-telegram without session messaging and would read the message as user input. It can receive messages after a restart.`,
				);
			}
			if (text.length === 0) return refuse("The message is empty. Put its body in `text`.");
			if (text.length > AGENT_TEXT_MAX) {
				return refuse(
					`The message has ${text.length} characters and the limit is ${AGENT_TEXT_MAX}. Write it to a file and send the path.`,
				);
			}
			if (replyTo !== undefined && !AGENT_MESSAGE_ID.test(replyTo)) {
				return refuse(`"${replyTo}" is not a message id. Pass the id of the message this answers.`);
			}
			// A turn the user started answers to the user, so only an answer continues a chain. A turn an agent
			// message started continues the highest hop it read, which bounds a loop with no human in it.
			const hop =
				turnTrigger === "user" ? (replyTo === undefined ? 0 : (deliveredHops.get(replyTo) ?? 0)) + 1 : chainHop + 1;
			if (hop > AGENT_MAX_HOPS) {
				return refuse(
					`This message would be hop ${hop} of a chain limited to ${AGENT_MAX_HOPS} without a user prompt, so it was not sent. Report to your user instead.`,
				);
			}
			const id = randomUUID().replaceAll("-", "").slice(0, 12);
			const from = { session: sessionId, emoji: badgeEmoji, label: taskName(ctx), cwd: ctx.cwd, tag: sessionTag };
			if (held !== null) {
				const recipient = held;
				const message: AgentMessage = { id, text, hop, replyTo, from };
				writePrivateJson(join(PENDING_DIR, recipient), pendingName("m", id), {
					kind: "message",
					at: Date.now(),
					message,
				});
				detach(() => raiseResumeCard(recipient), "resume card");
				return {
					content: [
						{
							type: "text" as const,
							text: `${titleOf(recipient)} has ended, so message ${id} is held for it and the user was asked on Telegram whether to resume it. It arrives when that session resumes.`,
						},
					],
					details: { sent: true, held: true, delivered: false, id, hop, to },
				};
			}
			if (target === undefined) return refuse(`No live session shows ${to}. ${peers}`);
			const entry: InboxEntry = { kind: "agent", value: text, id, hop, agentReplyTo: replyTo, from };
			const dir = join(INBOX_DIR, target.id);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			const file = join(dir, `${Date.now()}-${id}.json`);
			writeFileAtomic(file, JSON.stringify(entry), 0o600);
			const delivered = await awaitDrain(file, signal);
			const recipient = badgeOf(target.record);
			return {
				content: [
					{
						type: "text" as const,
						text: delivered
							? `Delivered message ${id} to ${recipient}, hop ${hop} of ${AGENT_MAX_HOPS}. An answer arrives here as a new message quoting ${id}.`
							: `Message ${id} is queued for ${recipient}, which has not picked it up within ${AGENT_DELIVERY_WAIT_MS / 1000} s. It arrives when that session next drains its inbox and is lost if the session ends first.`,
					},
				],
				details: { sent: true, delivered, id, hop, to },
			};
		},
	});

	/** Multipart upload for outbound files; JSON callTelegram cannot carry bytes. */
	async function uploadTelegram<T>(
		cfg: Config,
		method: string,
		fields: Record<string, string | number>,
		files: Array<{ field: string; name: string; data: Uint8Array }>,
	): Promise<T | null> {
		try {
			const { response, envelope } = await sendWithRetry(
				method,
				() => {
					const form = new FormData();
					for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
					for (const file of files) {
						form.append(file.field, new Blob([file.data as Uint8Array<ArrayBuffer>]), file.name);
					}
					return fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, {
						method: "POST",
						body: form,
						signal: AbortSignal.timeout(120_000),
					});
				},
				cfg.lifetime,
			);
			if (envelope === null || envelope.ok !== true) {
				pi.logger.warn("telegram upload failed", { method, status: response.status });
				return null;
			}
			return envelope.result as T;
		} catch (error) {
			const raw = error instanceof Error ? error.message : String(error);
			pi.logger.warn("telegram upload failed", { method, error: raw.split(cfg.token).join("<token>") });
			return null;
		}
	}

	/** Uploads and tracks a file, retrying rejected photos as documents. */
	async function uploadFileMessage(
		cfg: Config,
		file: { name: string; caption: string; data: Uint8Array },
		sentSession = snapshotSentSession(),
		photoFallback?: { name: string; caption: string },
	): Promise<TelegramMessage | null> {
		const kind = photoFallback === undefined ? "document" : "photo";
		showUploading(photoFallback === undefined ? "upload_document" : "upload_photo");
		return withSentRecordMarker(async () => {
			let caption = file.caption;
			let accepted = await uploadTelegram<TelegramMessage>(
				cfg,
				photoFallback === undefined ? "sendDocument" : "sendPhoto",
				{ ...uploadThread(), chat_id: cfg.chatId, caption, [kind]: "attach://f0" },
				[{ field: "f0", name: file.name, data: file.data }],
			);
			if (accepted === null && photoFallback !== undefined) {
				caption = photoFallback.caption;
				showUploading("upload_document");
				accepted = await uploadTelegram<TelegramMessage>(
					cfg,
					"sendDocument",
					{ ...uploadThread(), chat_id: cfg.chatId, caption, document: "attach://f0" },
					[{ field: "f0", name: photoFallback.name, data: file.data }],
				);
			}
			if (accepted !== null) trackSent(accepted, "file", caption, sentSession);
			return accepted;
		});
	}

	/** Ogg Opus of `input` from the speech server, or why there is none. A busy server is asked again for a while. */
	async function synthesize(
		cfg: Config,
		tts: { url: string; voice: string },
		input: string,
	): Promise<Uint8Array | string> {
		const busyUntil = monotonicMs() + SPEECH_BUSY_WAIT_MS;
		for (;;) {
			const timeout = AbortSignal.timeout(SPEECH_REQUEST_MS);
			try {
				const response = await fetch(`${tts.url}/audio/speech`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ model: "tts-1", input, voice: tts.voice, response_format: "opus" }),
					signal: cfg.lifetime === undefined ? timeout : AbortSignal.any([cfg.lifetime, timeout]),
				});
				if (response.ok) return new Uint8Array(await response.arrayBuffer());
				const detail = clip((await response.text()).trim(), 300);
				if (response.status !== 429 || monotonicMs() >= busyUntil) {
					return `the speech server at ${tts.url} answered HTTP ${response.status}${detail.length > 0 ? `: ${detail}` : ""}`;
				}
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				return `the speech server at ${tts.url} could not be reached (${reason})`;
			}
			await sleepMs(SPEECH_BUSY_RETRY_MS);
		}
	}

	/** What a voice note says: the session's folder and name, then the message as speech. */
	function spokenMessage(session: SentRecord["session"] | null, text: string): string {
		const body = speechText(text);
		if (body.length === 0 || session === null) return body;
		const intro = [basename(session.cwd), speechText(session.name)].filter((part) => part.length > 0).join(", ");
		return intro.length === 0 ? body : `${intro}.\n\n${body}`;
	}

	/**
	 * Reads `spoken` aloud as voice notes in order, each captioned and sent with `reply`. The notes are `owner`'s own
	 * session messages, or untracked without one. Stops at the first failure, naming it.
	 */
	async function sendVoiceNotes(
		cfg: Config,
		tts: { url: string; voice: string },
		spoken: string,
		caption: string,
		reply: { reply_parameters?: string },
		owner: { session: SentRecord["session"]; payload: unknown } | null,
	): Promise<{ messageIds: number[]; error: string | null }> {
		const chunks = speechChunks(spoken);
		const messageIds: number[] = [];
		for (const [index, chunk] of chunks.entries()) {
			showUploading("record_voice");
			const audio = await synthesize(cfg, tts, chunk);
			if (typeof audio === "string") return { messageIds, error: audio };
			const part = chunks.length > 1 ? `part ${index + 1} of ${chunks.length}` : "";
			const fields = {
				...reply,
				chat_id: cfg.chatId,
				...(caption.length > 0 || part.length > 0
					? { caption: [caption, part].filter((line) => line.length > 0).join("\n") }
					: {}),
				voice: "attach://f0",
			};
			const files = [{ field: "f0", name: `voice-${index + 1}.ogg`, data: audio }];
			showUploading("upload_voice");
			const sent =
				owner === null
					? await uploadTelegram<TelegramMessage>(cfg, "sendVoice", fields, files)
					: await withSentRecordMarker(async () => {
							const accepted = await uploadTelegram<TelegramMessage>(cfg, "sendVoice", fields, files);
							if (accepted !== null) trackSent(accepted, "voice", chunk, owner.session, owner.payload);
							return accepted;
						});
			if (sent === null)
				return { messageIds, error: `Telegram refused the voice note.${throttleNote()}${outageNote()}` };
			messageIds.push(sent.message_id);
		}
		return { messageIds, error: null };
	}

	/**
	 * Starts reading message `messageId` aloud as voice notes replying to it, this session's own when `own`, and
	 * answers why nothing was started. A failure once started goes to `failed`.
	 */
	function readAloud(
		messageId: number,
		text: string,
		session: SentRecord["session"] | null,
		own: boolean,
		failed: (error: string) => void,
	): string | null {
		const cfg = config;
		const tts = cfg?.tts;
		if (cfg === null || tts === null || tts === undefined) return TTS_SETUP_HINT;
		const speaker = own ? snapshotSentSession() : session;
		const spoken = spokenMessage(speaker, text);
		if (spoken.length === 0) return "That message has nothing to read aloud.";
		const caption = speaker === null ? "" : badgeLine(speaker.emoji, speaker.cwd, speaker.name, speaker.tag);
		const reply = { reply_parameters: JSON.stringify({ message_id: messageId, allow_sending_without_reply: true }) };
		detach(async () => {
			const owner = own && speaker !== null ? { session: speaker, payload: { source: messageId } } : null;
			const { error } = await sendVoiceNotes(cfg, tts, spoken, caption, reply, owner);
			if (error !== null) failed(error);
		}, "read aloud");
		return null;
	}

	/** Has message `target` read aloud by the live session that sent it, or by this poller without tracking. */
	function listen(
		cfg: Config,
		updateId: number,
		target: number | null,
		quoted: string | undefined,
		incoming?: number,
	): void {
		if (cfg.tts === null) {
			pollerNotice(TTS_SETUP_HINT);
			return;
		}
		if (target === null) {
			pollerNotice("No session message to read aloud yet.");
			return;
		}
		const sent = readSentRecord(target);
		if (sent !== null && SPOKEN_KINDS[sent.kind] !== true) {
			pollerNotice(
				sent.kind === "voice"
					? "That is a voice note already."
					: `That message is a ${sent.kind}, which is not read aloud.`,
			);
			return;
		}
		const owner = sent === null ? null : readSessionRecord(sent.session.id);
		if (sent !== null && owner !== null && routable(owner)) {
			deliver(sent.session.id, updateId, { kind: "command", value: "listen", messageId: target });
			if (incoming !== undefined) trackIncoming(incoming, sent.session.id);
			return;
		}
		const refused = readAloud(target, sent?.text ?? quoted ?? "", sent?.session ?? null, false, (error) =>
			pollerNotice(`Could not read that message aloud: ${error}.`),
		);
		if (refused !== null) pollerNotice(refused);
	}

	registerTool({
		name: "notify_file",
		label: "Notify File",
		description:
			"Send files from disk to the user's Telegram chat, for artifacts the user should see on their phone: a screenshot, a rendered diff, a report, a build output. `paths`: 1 to 10 file paths under the session workspace or the system tmp directory (copy anything else into the workspace first). Images arrive as photos and several images become one album, everything else arrives as a document (50 MB per file, 100 MB per call). Each file is renamed `<UTC stamp>__<kind>__<session>__<original name>` and carries that name in its caption, so the user can search for it. `caption`: optional short plain text shown with the first file. `mode`: `auto` lets Telegram compress and downscale a recognised image into a photo, `document` uploads the original bytes untouched under the same standard name, which is what a user asking for a lossless or full-resolution image wants.",
		approval: "read",
		strict: true,
		parameters: z.object({
			paths: z.array(z.string()).min(1).max(10),
			caption: z.string().optional(),
			mode: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const p = params as { paths: string[]; caption?: unknown; mode?: unknown };
			if (config === null) {
				return { content: [{ type: "text", text: "Error: Telegram is not configured" }], isError: true };
			}
			const cfg = config;
			const requestedMode = typeof p.mode === "string" ? p.mode.trim().toLowerCase() : "";
			const mode = requestedMode.length === 0 ? "auto" : requestedMode;
			if (mode !== "auto" && mode !== "document") {
				return {
					content: [{ type: "text", text: `Error: mode must be auto or document, not "${requestedMode}"` }],
					isError: true,
				};
			}
			const requestedCaption = typeof p.caption === "string" ? p.caption.trim() : "";
			const context = messageHead(ctx);
			const sentSession = snapshotSentSession();
			const separator = requestedCaption.length > 0 ? "\n\n" : "";
			const at = Date.now();
			const owner = fileOwner(sessionTag, badgeEmoji);
			const nameOf = (original: string, kind: string): string => standardFileName({ at, kind, owner, original });
			const allowedRoots = [ctx.cwd, tmpdir(), MEDIA_DIR];
			const loaded: Array<{ path: string; original: string; data: Uint8Array; photo: boolean }> = [];
			let totalBytes = 0;
			for (const requested of p.paths) {
				const path = resolve(ctx.cwd, requested);
				if (!allowedRoots.some((root) => path === root || path.startsWith(`${root}/`))) {
					return {
						content: [
							{
								type: "text",
								text: `Error: ${path} is outside the workspace and tmp directories. Copy the file into the workspace first.`,
							},
						],
						isError: true,
					};
				}
				let size = 0;
				try {
					const info = statSync(path);
					if (!info.isFile()) {
						return { content: [{ type: "text", text: `Error: ${path} is not a regular file` }], isError: true };
					}
					size = info.size;
				} catch {
					return { content: [{ type: "text", text: `Error: cannot read ${path}` }], isError: true };
				}
				if (size > 50 * 1024 * 1024) {
					return { content: [{ type: "text", text: `Error: ${path} exceeds the 50 MB upload limit` }], isError: true };
				}
				totalBytes += size;
				if (totalBytes > 100 * 1024 * 1024) {
					return {
						content: [{ type: "text", text: "Error: the batch exceeds the 100 MB total limit" }],
						isError: true,
					};
				}
				let data: Uint8Array;
				try {
					data = readFileSync(path);
				} catch {
					return { content: [{ type: "text", text: `Error: cannot read ${path}` }], isError: true };
				}
				const original = path.split("/").at(-1) ?? "file";
				// Document delivery is the caller's explicit choice, so no extension or size test applies.
				const photo =
					mode === "auto" && /\.(png|jpe?g|gif|webp|bmp)$/iu.test(original) && data.byteLength <= 10 * 1024 * 1024;
				loaded.push({ path, original, data, photo });
			}

			// Telegram strips a photo's filename, so the name rides in the caption; its room is
			// reserved before the caller's text is clipped, at the longer of the two kind words.
			const longest = Math.max(...loaded.map((file) => nameOf(file.original, "document").length));
			const callerLimit = Math.max(0, CAPTION_MAX - context.length - separator.length - longest - 2);
			const callerCaption = clip(requestedCaption, callerLimit);
			const head = callerCaption.length > 0 ? `${context}${separator}${callerCaption}` : context;
			const captionOf = (name: string, lead: boolean): string => (lead ? `${head}\n\n${name}` : name);

			const base: Record<string, string | number> = { chat_id: config.chatId };
			const sentIds: number[] = [];
			if (loaded.length > 1 && loaded.every((file) => file.photo)) {
				const names = loaded.map((file) => nameOf(file.original, "photo"));
				const media = loaded.map((_file, index) => ({
					type: "photo",
					media: `attach://f${index}`,
					caption: captionOf(names[index] ?? "", index === 0),
				}));
				showUploading("upload_photo");
				const sent = await withSentRecordMarker(async () => {
					const accepted = await uploadTelegram<TelegramMessage[]>(
						cfg,
						"sendMediaGroup",
						{ ...uploadThread(), ...base, media: JSON.stringify(media) },
						loaded.map((file, index) => ({
							field: `f${index}`,
							name: names[index] ?? file.original,
							data: file.data,
						})),
					);
					if (accepted !== null) {
						for (const [index, message] of accepted.entries()) {
							trackSent(message, "file", media[index]?.caption ?? "", sentSession);
						}
					}
					return accepted;
				});
				if (sent === null) {
					return {
						content: [
							{ type: "text", text: `Error: Telegram rejected the album upload.${throttleNote()}${outageNote()}` },
						],
						isError: true,
					};
				}
				for (const message of sent) sentIds.push(message.message_id);
			} else {
				for (const [index, file] of loaded.entries()) {
					const kind = file.photo ? "photo" : "document";
					const name = nameOf(file.original, kind);
					const fallback = file.photo ? nameOf(file.original, "document") : undefined;
					const sent = await uploadFileMessage(
						cfg,
						{ name, caption: captionOf(name, index === 0), data: file.data },
						sentSession,
						fallback === undefined ? undefined : { name: fallback, caption: captionOf(fallback, index === 0) },
					);
					if (sent === null) {
						return {
							content: [
								{
									type: "text",
									text: `Error: Telegram rejected the upload of ${file.path}.${throttleNote()}${outageNote()}`,
								},
							],
							isError: true,
						};
					}
					sentIds.push(sent.message_id);
				}
			}
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [{ type: "text", text: `Sent ${loaded.length} file${loaded.length === 1 ? "" : "s"} to Telegram.` }],
				details: { messageIds: sentIds },
			};
		},
	});

	const replyEntry = z.object({ thread: z.string(), quote: z.string(), reply: z.string() });
	type ReplyDraft = {
		at: number;
		version: string;
		delivered: boolean;
		replies: Array<{ thread: string; quote: string; reply: string }>;
	};
	/** Reads retained reply sets shared by sessions. */
	function readReplyDraft(name: string): ReplyDraft | null {
		const value = readJsonFile(join(REPLIES_DIR, name)) as Partial<ReplyDraft> | null;
		if (
			value === null ||
			typeof value.at !== "number" ||
			typeof value.version !== "string" ||
			typeof value.delivered !== "boolean" ||
			!Array.isArray(value.replies) ||
			!value.replies.every(
				(entry) =>
					entry !== null &&
					typeof entry.thread === "string" &&
					typeof entry.quote === "string" &&
					typeof entry.reply === "string",
			)
		)
			return null;
		return value as ReplyDraft;
	}

	registerTool({
		name: "notify_replies",
		label: "Review Reply Set",
		description:
			"Keep a shared review reply set and send the whole set as one Markdown document. `pr` must be `owner/repo#N` with a positive number. `replies` contains `thread` (review comment URL or `path:line`, the entry key), `quote` (the reviewer's short excerpt), and `reply` (verbatim text the user will post). `action` defaults to `set`, merging by thread, replacing known threads in place and appending new threads. An empty `reply` removes its thread. Repeated threads in one call use the last entry. Unchanged sets send nothing. `clear` drops the set without sending an empty document and ignores `replies`. Sets expire seven days after their last change. A malformed PR, invalid thread, empty merged set, or reply beginning with `that`, `this` or `it` is refused. Posted replies must name their subject in the reviewer's own words. Results name the file, count and added, replaced or removed threads. Failed uploads retain the set for retry with the same parameters.",
		approval: "read",
		strict: true,
		parameters: z.object({
			pr: z.string(),
			replies: z.array(replyEntry),
			action: z.enum(["set", "clear"]).optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const requested = params as {
				pr: string;
				replies: Array<{ thread: string; quote: string; reply: string }>;
				action?: "set" | "clear";
			};
			const fail = (text: string) => ({
				content: [{ type: "text" as const, text: `Error: ${text}` }],
				isError: true,
			});
			if (config === null) return fail("Configure Telegram before sending replies.");
			const match = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+)#([1-9][0-9]*)$/u.exec(requested.pr);
			if (match === null) return fail("Use a PR reference in owner/repo#N form with a positive number.");
			const action = requested.action ?? "set";
			if (action === "set") {
				for (const entry of requested.replies) {
					if (!/^(?:https:\/\/[^\s]+|[^\r\n]+:[1-9][0-9]*)$/u.test(entry.thread)) {
						return fail("Use a review comment URL or path:line for each thread.");
					}
					if (/^\s*(?:that|this|it)\b/iu.test(entry.reply)) {
						return fail(
							"A posted reply must name its subject in the reviewer's own words. Replace the opening pronoun.",
						);
					}
				}
			}
			const cfg = config;
			const stateName = `${match[1]?.toLowerCase()}__${match[2]?.toLowerCase()}__${match[3]}.json`;
			const name = `replies-${match[2]}-${match[3]}.md`;
			mkdirSync(REPLIES_DIR, { recursive: true, mode: 0o700 });
			const lock = join(REPLIES_DIR, "drafts.lock");
			const merged = await withFileLock(lock, 5_000, () => {
				for (const entry of listJson(REPLIES_DIR)) {
					const parsed = readReplyDraft(entry);
					if (parsed !== null && Date.now() - parsed.at >= REPLY_EXPIRY_MS) {
						removePrivateStatePath(STATE_DIR, REPLIES_DIR, entry);
					}
				}
				const previous = readReplyDraft(stateName);
				const replies = [...(previous?.replies ?? [])];
				if (action === "clear") {
					if (previous !== null) removePrivateStatePath(STATE_DIR, REPLIES_DIR, stateName);
					return { draft: null, added: [], replaced: [], removed: replies.map((entry) => entry.thread), empty: false };
				}
				for (const entry of requested.replies) {
					const index = replies.findIndex((kept) => kept.thread === entry.thread);
					if (entry.reply.length === 0) {
						if (index !== -1) replies.splice(index, 1);
					} else if (index === -1) replies.push(entry);
					else replies[index] = entry;
				}
				const old = previous?.replies ?? [];
				const added = replies
					.filter((entry) => !old.some((kept) => kept.thread === entry.thread))
					.map((entry) => entry.thread);
				const replaced = replies
					.filter((entry) =>
						old.some(
							(kept) => kept.thread === entry.thread && (kept.reply !== entry.reply || kept.quote !== entry.quote),
						),
					)
					.map((entry) => entry.thread);
				const removed = old
					.filter((entry) => !replies.some((kept) => kept.thread === entry.thread))
					.map((entry) => entry.thread);
				if (replies.length === 0) return { draft: null, added, replaced, removed, empty: true };
				const changed = JSON.stringify(old) !== JSON.stringify(replies);
				const draft = changed ? { at: Date.now(), version: randomUUID(), delivered: false, replies } : previous;
				if (changed) writePrivateJson(REPLIES_DIR, stateName, draft);
				return { draft, added, replaced, removed, empty: false };
			});
			if (merged.empty) return fail("The merged set is empty. Add a reply or use action clear to drop the set.");
			const count = merged.draft?.replies.length ?? 0;
			const changes = [
				merged.added.length > 0 ? `Added ${merged.added.join(", ")}.` : "",
				merged.replaced.length > 0 ? `Replaced ${merged.replaced.join(", ")}.` : "",
				merged.removed.length > 0 ? `Removed ${merged.removed.join(", ")}.` : "",
			]
				.filter(Boolean)
				.join(" ");
			const summary = `${name}, ${count} ${count === 1 ? "reply" : "replies"}.`;
			if (merged.draft === null || merged.draft.delivered) {
				return { content: [{ type: "text", text: `${summary} ${changes || "Unchanged, nothing sent."}` }] };
			}
			const draft = merged.draft;
			const document = `# Replies on ${requested.pr}\n\n${draft.replies
				.map(
					(entry, index) =>
						`## ${index + 1}. ${entry.thread}\n\n${entry.quote
							.split("\n")
							.map((line) => `> ${line}`)
							.join("\n")}\n\n${entry.reply}`,
				)
				.join("\n\n")}`;
			const caption = clip(
				`${messageHead(ctx)}\n\n${requested.pr} · ${count} ${count === 1 ? "reply" : "replies"}`,
				CAPTION_MAX,
			);
			const sent = await uploadFileMessage(cfg, { name, caption, data: new TextEncoder().encode(document) });
			if (sent === null)
				return fail(`Telegram rejected ${name}. Retry the same parameters.${throttleNote()}${outageNote()}`);
			await withFileLock(lock, 5_000, () => {
				const current = readReplyDraft(stateName);
				if (current !== null && current.version === draft.version) {
					writePrivateJson(REPLIES_DIR, stateName, { ...current, delivered: true });
				}
			});
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [{ type: "text", text: `Sent ${summary} ${changes}`.trim() }],
				details: {
					messageId: sent.message_id,
					file: name,
					count,
					added: merged.added,
					replaced: merged.replaced,
					removed: merged.removed,
				},
			};
		},
	});

	function forgetSentMessage(messageId: number): void {
		writePrivateJson(SENT_DIR, `${messageId}.json`, null);
		const index = recentMessages.indexOf(messageId);
		if (index !== -1) recentMessages.splice(index, 1);
		if (closeOfferMessageId === messageId) closeOfferMessageId = null;
		if (standingQuestion?.messageId === messageId) standingQuestion = null;
		if (pinnedMessageId === messageId) {
			redPinGeneration += 1;
			pinnedMessageId = null;
			pinPendingUntil = 0;
		}
		if (approvalNotice?.messageId === messageId) approvalNotice = null;
		closeReplyQuestion(messageId);
		if (sessionCtx !== null) writeSessionRecord(sessionCtx);
	}

	registerTool({
		name: "notify_message",
		label: "Manage Telegram Message",
		description:
			"List, edit or delete Telegram messages sent by this session. `action` defaults to `list`, returning message IDs and source text, newest first. `limit` is 1–50, default 20, and `before` pages through older IDs. For `edit` or `delete`, pass `message_id` from this list or a send tool's result. Editing takes `text` as the complete replacement body without the session head, which is added automatically. Markdown is supported, and a file edit changes its caption without reuploading. Existing buttons are preserved. Include the fenced payload when replacing a copyable snippet. Active native questions cannot be edited or deleted. Only messages owned by this session are accepted. Telegram can refuse deletion of messages older than 48 hours.",
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.enum(["list", "edit", "delete"]).optional(),
			message_id: z.number().int().positive().optional(),
			text: z.string().optional(),
			before: z.number().int().positive().optional(),
			limit: z.number().int().min(1).max(50).optional(),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const p = params as {
				action?: unknown;
				message_id?: unknown;
				text?: unknown;
				before?: unknown;
				limit?: unknown;
			};
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
			if (config === null) return fail("Telegram is not configured.");
			if (signal?.aborted === true) return fail("Message operation cancelled.");
			const action = p.action ?? "list";
			if (action === "list") {
				const limit = p.limit ?? 20;
				if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
					return fail("`limit` must be an integer from 1 to 50.");
				}
				if (p.before !== undefined && !isTelegramMessageId(p.before)) {
					return fail("`before` must be a positive message ID.");
				}
				const before = p.before;
				const owned = listJson(SENT_DIR)
					.map((entry) => readSentRecord(Number(entry.slice(0, -5))))
					.filter(
						(record): record is SentRecord =>
							record !== null && record.session.id === sessionId && (before === undefined || record.id < before),
					)
					.sort((a, b) => b.id - a.id);
				const messages = owned.slice(0, limit).map(({ id, kind, text }) => ({ id, kind, text }));
				const nextBefore = owned.length > limit ? messages.at(-1)?.id : undefined;
				return {
					content: [{ type: "text", text: JSON.stringify({ messages, nextBefore }) }],
					details: { messages, nextBefore },
				};
			}
			if (action !== "edit" && action !== "delete") return fail("`action` must be `list`, `edit` or `delete`.");
			if (!isTelegramMessageId(p.message_id)) return fail("`message_id` must be a positive message ID.");
			const messageId = p.message_id;
			const previous = readSentRecord(messageId);
			if (previous?.session.id !== sessionId) {
				return fail("No retained message owned by this session has that ID.");
			}
			if (pendingAsk?.messageId === messageId) {
				return fail("This native question is still active. Answer or cancel it before changing its message.");
			}
			if (sentRecordInFlight(messageId, false)) return fail("Another operation is changing this message.");
			const cfg = config;
			if (action === "delete") {
				let refusal = "";
				const deleted = await withSentRecordMarker(async (acceptEdit) => {
					const accepted = await callTelegramRaw<boolean>(
						cfg,
						"deleteMessage",
						{ chat_id: cfg.chatId, message_id: messageId },
						15_000,
						(failure) => {
							refusal = failure.description;
						},
					);
					if (accepted === true) {
						acceptEdit();
						forgetSentMessage(messageId);
					}
					return accepted === true;
				}, messageId);
				if (!deleted) return fail(`Telegram refused deletion. ${refusal}${throttleNote()}${outageNote()}`);
			} else {
				const text = typeof p.text === "string" ? p.text.trim() : "";
				if (text.length === 0) return fail("`text` must contain the replacement message body.");
				const source = `${messageHead(ctx)}\n\n${text}`;
				const caption = previous.kind === "file" || previous.kind === "voice";
				const max = caption ? CAPTION_MAX : TELEGRAM_TEXT_MAX;
				if (source.length > max) return fail(`The replacement including the session head exceeds ${max} characters.`);
				const edited = await sendOrEdit(
					cfg,
					caption ? "editMessageCaption" : "editMessageText",
					{ chat_id: cfg.chatId, message_id: messageId },
					source,
					"",
					previous.kind,
					{ text },
				);
				if (edited === null) return fail(`Telegram refused the edit.${throttleNote()}${outageNote()}`);
				if (standingQuestion?.messageId === messageId) {
					standingQuestion.head = source;
					writeSessionRecord(ctx);
				}
			}
			return {
				content: [{ type: "text", text: `${action === "edit" ? "Edited" : "Deleted"} message ${messageId}.` }],
				details: { messageId },
			};
		},
	});

	/** Sends an intact copy block, with optional document delivery above the message limit. */
	async function sendSnippet(
		params: { purpose?: unknown; text: string; language?: unknown },
		ctx: ExtensionContext,
		documentPath?: string,
	): Promise<{
		content: Array<{ type: "text"; text: string }>;
		isError?: boolean;
		details?: { messageId: number; characters: number; delivery: "snippet" | "document" };
	}> {
		const p = params;
		if (config === null) {
			return { content: [{ type: "text", text: "Error: Telegram is not configured" }], isError: true };
		}
		const purpose = typeof p.purpose === "string" ? clip(p.purpose.trim(), SNIPPET_PURPOSE_MAX) : "";
		// Trailing newlines are invisible in a code block and only cost room, never meaning.
		const payload = p.text.replace(/\n+$/, "");
		const language = typeof p.language === "string" ? p.language.trim() : "";
		if (purpose.length === 0) {
			return {
				content: [{ type: "text", text: 'Error: purpose must say where the text goes, such as "PR body for #9"' }],
				isError: true,
			};
		}
		if (payload.trim().length === 0) {
			return { content: [{ type: "text", text: "Error: text must not be empty" }], isError: true };
		}
		if (!/^[A-Za-z0-9_+-]*$/u.test(language)) {
			return {
				content: [
					{ type: "text", text: `Error: language must be a bare fence tag such as ts or bash, not "${language}"` },
				],
				isError: true,
			};
		}
		const fence = fenceFor(payload);
		// Everything above the block is a plain label, and a backtick run in a session name or in
		// the purpose would open a fence that swallows the payload's own opener, leaving the text
		// meant for copying outside the block.
		const label = `${messageHead(ctx)}\n\n**\u{1F4CB} Copy: ${purpose}**`.replaceAll("`", "");
		const plain = `${label}\n${fence}${language}\n${payload}\n${fence}`;
		// The same budget `fitToTelegram` fits against, checked here so an oversized payload is
		// refused whole rather than arriving cut in half.
		const size = plain.length;
		if (size > TELEGRAM_TEXT_MAX) {
			if (documentPath !== undefined) {
				const name = standardFileName({
					at: Date.now(),
					kind: "document",
					owner: fileOwner(sessionTag, badgeEmoji),
					original: basename(documentPath),
				});
				const caption = `${clip(messageHead(ctx), Math.max(0, CAPTION_MAX - name.length - 2))}\n\n${name}`;
				const sent = await uploadFileMessage(config, {
					name,
					caption,
					data: Buffer.from(String(p.text), "utf8"),
				});
				if (sent === null) {
					return {
						content: [
							{
								type: "text",
								text: `Error: Telegram rejected the document.${throttleNote()}${outageNote()} Send the saved file with notify_file.`,
							},
						],
						isError: true,
					};
				}
				lastNotifiedAt = Date.now();
				writeSessionRecord(ctx);
				return {
					content: [{ type: "text", text: "Sent as a document." }],
					details: { messageId: sent.message_id, characters: payload.length, delivery: "document" },
				};
			}
			const room = Math.max(0, payload.length - (size - TELEGRAM_TEXT_MAX));
			return {
				content: [
					{
						type: "text",
						text: `Error: nothing was sent, because the message would be ${size} characters against Telegram's ${TELEGRAM_TEXT_MAX} and text meant for pasting must never be cut. Send about ${room} characters or fewer, split it over several calls, or write it to a file and send that with notify_file.`,
					},
				],
				isError: true,
			};
		}
		const sent = await sendOrEdit(config, "sendMessage", { ...thread(), chat_id: config.chatId }, plain, "", "snippet");
		if (sent === null) {
			return {
				content: [{ type: "text", text: `Error: Telegram rejected the snippet.${throttleNote()}${outageNote()}` }],
				isError: true,
			};
		}
		lastNotifiedAt = Date.now();
		writeSessionRecord(ctx);
		return {
			content: [{ type: "text", text: `Sent ${payload.length} characters as a copyable block.` }],
			details: { messageId: sent.message_id, characters: payload.length, delivery: "snippet" },
		};
	}

	/**
	 * Text the user has to paste somewhere else. The message ends on a single fenced block holding
	 * the payload verbatim, so the copy control Telegram draws on that block yields exactly the
	 * payload and nothing of ours. It deliberately skips `sendStructured`: a payload must not be
	 * handed to a markdown renderer whose fence rules are not the ones measured here, and it is
	 * never truncated, because half an issue body is worse than none.
	 */
	registerTool({
		name: "notify_snippet",
		label: "Notify Snippet",
		description:
			"Send the user text they are meant to copy: an issue body, a PR post, a review reply, a patch, a command, a config block. It arrives as one Telegram message whose last element is a single fenced block holding the text verbatim, so the block's copy control yields exactly the payload with nothing of yours around it. `purpose`: a short line naming what the text is and where it goes, such as `PR body for #9` or `reply to the review comment`. `text`: the payload itself, unprefixed and unquoted, with no leading `>` or `!` markers. `language`: an optional bare fence tag such as `ts`, `md` or `bash` for colouring, and left off for prose. Markdown inside the payload is shown, never rendered, and a payload carrying its own fence still arrives as one block. One block per call, so send several by calling several times. Nothing is ever truncated: a payload too large for one message is refused, with the room that is left, and anything bigger belongs in a file sent through `notify_file`.",
		approval: "read",
		strict: true,
		parameters: z.object({
			purpose: z.string(),
			text: z.string(),
			language: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return sendSnippet(params as { purpose?: unknown; text: string; language?: unknown }, ctx);
		},
	});

	registerTool({
		name: "notify_voice",
		label: "Notify Voice",
		description:
			"Send the user a voice note reading `text` aloud, for when the user cannot read the screen, such as while driving, or asks to hear something. Write `text` to be heard: plain sentences, since code blocks are skipped, links read as their label, URLs as their host, and emoji not at all. The note opens with the session's folder and name and carries the badge line as its caption. Text longer than about 1500 characters arrives as numbered parts that play in sequence. Fails when no speech server is configured, when it refuses, or when nothing is left to say.",
		approval: "read",
		strict: true,
		parameters: z.object({ text: z.string() }),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const fail = (text: string) => ({ content: [{ type: "text" as const, text: `Error: ${text}` }], isError: true });
			const cfg = config;
			if (cfg === null) return fail("Telegram is not configured");
			const tts = cfg.tts;
			if (tts === null) return fail(TTS_SETUP_HINT);
			const { text } = params as { text: string };
			const session = snapshotSentSession();
			const spoken = spokenMessage(session, text);
			if (spoken.length === 0) {
				return fail("`text` has nothing left to say once code blocks, link targets and emoji are left out.");
			}
			const caption = badgeLine(session.emoji, session.cwd, session.name, session.tag);
			const { messageIds, error } = await sendVoiceNotes(cfg, tts, spoken, caption, uploadThread(), {
				session,
				payload: { text },
			});
			if (messageIds.length > 0) {
				lastNotifiedAt = Date.now();
				writeSessionRecord(ctx);
			}
			if (error !== null) {
				const partial =
					messageIds.length > 0 ? ` The first ${messageIds.length} went out: ${messageIds.join(", ")}.` : "";
				return { ...fail(`${error}.${partial}`), details: { messageIds } };
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `Sent ${messageIds.length === 1 ? "a voice note" : `${messageIds.length} voice notes`}: ${messageIds.join(", ")}.`,
					},
				],
				details: { messageIds },
			};
		},
	});

	registerTool({
		name: "notify_review",
		label: "Notify Review",
		description:
			"Save and deliver a review containing only defects that must change before approval. `pr` is owner/repo#N. `verdict` is Approve or Request changes. Approve requires empty `notes` and no `summary`. Request changes requires at least one note or a nonempty `summary`, a short top-level comment. Each note has `path`, a positive `line` number or ascending start-end string, nonempty `text`, and optional verbatim `suggestion`. The document starts with the verdict, followed by the summary and path:line note headings with fenced suggestions. Writes reviews/pr-N.md at the session's git top level and adds /reviews/ once to the common git info/exclude. Refuses outside a git worktree, invalid fields or verdict combinations, and filesystem failures. Correct the fields or use a git worktree before retrying. Delivers a copyable md snippet, or a document above Telegram's message limit, and reports the saved path and delivery method. Telegram failures leave the file available for notify_file.",
		approval: "read",
		strict: true,
		parameters: z.object({
			pr: z.string(),
			verdict: z.enum(["Approve", "Request changes"]),
			summary: z.string().optional(),
			notes: z.array(
				z.object({
					path: z.string(),
					line: z.union([z.number(), z.string()]),
					text: z.string(),
					suggestion: z.string().optional(),
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const request = params as {
				pr: string;
				verdict: "Approve" | "Request changes";
				summary?: string;
				notes: Array<{ path: string; line: number | string; text: string; suggestion?: string }>;
			};
			const refuse = (text: string) => ({
				content: [{ type: "text" as const, text: `Error: ${text}` }],
				isError: true,
			});
			if (config === null) return refuse("Telegram is not configured. Configure Telegram before sending a review.");
			const reference = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#([1-9]\d*)$/u.exec(request.pr);
			if (!reference) return refuse("pr must be owner/repo#N. Supply a complete pull request reference.");
			const summary = request.summary?.trim() ?? "";
			if (
				(request.verdict === "Approve" && (request.notes.length > 0 || request.summary !== undefined)) ||
				(request.verdict === "Request changes" && request.notes.length === 0 && summary.length === 0)
			) {
				return refuse(
					"A review carries only defects that must change before approval. Use Approve without notes or summary, or Request changes with a note or summary.",
				);
			}
			for (const note of request.notes) {
				const range = typeof note.line === "string" ? /^([1-9]\d*)-([1-9]\d*)$/u.exec(note.line) : null;
				const validLine =
					typeof note.line === "number"
						? Number.isSafeInteger(note.line) && note.line > 0
						: range !== null && Number.isSafeInteger(Number(range[2])) && Number(range[1]) <= Number(range[2]);
				if (!note.path.trim() || /[\r\n]/u.test(note.path) || !note.text.trim() || !validLine) {
					return refuse(
						"Each note needs a single-line path, a positive line number or ascending start-end range, and defect text. Correct the note before retrying.",
					);
				}
			}
			const top = await run("git", ["-C", ctx.cwd, "rev-parse", "--show-toplevel"], 10_000);
			if (!top.ok) return refuse("The session is outside a git worktree. Run notify_review from a git worktree.");
			const common = await run("git", ["-C", ctx.cwd, "rev-parse", "--git-common-dir"], 10_000);
			if (!common.ok) return refuse("Cannot find the common git directory. Restore git metadata before retrying.");
			const sections: string[] = [request.verdict];
			if (summary) sections.push(summary);
			for (const note of request.notes) {
				let section = `### ${note.path}:${note.line}\n${note.text}`;
				if (note.suggestion !== undefined) {
					const fence = fenceFor(note.suggestion);
					section += `\n\n${fence}suggestion\n${note.suggestion}\n${fence}`;
				}
				sections.push(section);
			}
			const document = sections.join("\n\n");
			const path = join(top.stdout, "reviews", `pr-${reference[3]}.md`);
			try {
				const gitDirectory = resolve(ctx.cwd, common.stdout);
				const exclude = join(gitDirectory, "info", "exclude");
				mkdirSync(dirname(exclude), { recursive: true });
				await withFileLock(`${exclude}.lock`, 10_000, () => {
					if (!excludePath(gitDirectory, "/reviews/")) throw new Error(`Cannot update ${exclude}`);
				});
				mkdirSync(dirname(path), { recursive: true });
				writeFileAtomic(path, document, 0o600);
			} catch (error) {
				return refuse(`Cannot save ${path}. Check filesystem permissions and retry. ${String(error)}`);
			}
			const sent = await sendSnippet(
				{ purpose: `Review for ${request.pr}`, text: document, language: "md" },
				ctx,
				path,
			);
			if (sent.isError) {
				return { ...sent, content: [{ type: "text", text: `${sent.content[0]?.text} Saved review at ${path}.` }] };
			}
			return {
				...sent,
				content: [{ type: "text", text: `Wrote ${path} and delivered it as a ${sent.details?.delivery}.` }],
			};
		},
	});

	registerTool({
		name: "coverage_check",
		label: "Patch Coverage",
		description:
			"Estimate patch coverage for a clean `worktree` before proposing its push or PR. `remote` defaults to the current branch's push remote, then `origin`. Fetches that remote's default branch, which supplies the comparison unless `base` is given. A root `Cargo.toml` selects `cargo llvm-cov --release --workspace`, or `cargo llvm-cov nextest --workspace` with the workflow's profiles when a coverage command in `.github/workflows` runs nextest, with the features and `--exclude` members of those commands, which `args` naming profiles, features, exclusions or `--package` replace, otherwise a `package.json` coverage script selects `npm run coverage` and `coverage/lcov.info`. Optional `args` are appended to the runner under a resource lease. Changed Rust source files the report does not name are listed as not measured. Codecov counts partial lines as misses and stable `lcov` has no branch data.",
		approval: "read",
		strict: true,
		parameters: z.object({
			worktree: z.string(),
			base: z.string().optional(),
			remote: z.string().optional(),
			args: z.array(z.string()).optional(),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
			const input = params as { worktree: string; base?: string; remote?: string; args?: string[] };
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
			if (!isAbsolute(input.worktree)) return fail("Supply an absolute `worktree` path.");
			try {
				const worktree = await pushGit(input.worktree, ["rev-parse", "--show-toplevel"]);
				if (await pushGit(worktree, ["status", "--porcelain"]))
					return fail("Commit or remove worktree changes before running `coverage_check`.");
				const runner = readCoverageRunner(worktree);
				if (runner === null)
					return fail("The coverage check does not apply because this repository has no supported coverage runner.");
				const branch = await pushGit(worktree, ["branch", "--show-current"]);
				let remote = input.remote;
				if (!remote) {
					const configured = await run(
						"git",
						["-C", worktree, "config", "--get", `branch.${branch}.pushRemote`],
						ACTION_REQUEST_TIMEOUT_MS,
					);
					const defaultPush = configured.ok
						? configured
						: await run("git", ["-C", worktree, "config", "--get", "remote.pushDefault"], ACTION_REQUEST_TIMEOUT_MS);
					const tracking = defaultPush.ok
						? defaultPush
						: await run(
								"git",
								["-C", worktree, "config", "--get", `branch.${branch}.remote`],
								ACTION_REQUEST_TIMEOUT_MS,
							);
					remote = tracking.ok && tracking.stdout ? tracking.stdout : "origin";
				}
				if (!/^[\w.-]+$/u.test(remote) || remote.startsWith("-")) return fail("Supply a configured `remote` name.");
				const remoteUrl = await pushGit(worktree, ["config", "--get", `remote.${remote}.url`]);
				const repository =
					/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(
						remoteUrl,
					);
				if (!repository?.[1]) return fail("Use a GitHub remote.");
				const repo = repository[1].toLowerCase();
				const sha = await pushGit(worktree, ["rev-parse", "HEAD"]);
				const remoteState = await pushRemoteState({ worktree, remote, branch });
				const fetchedBase = await fetchCoverageBase(worktree, remote, remoteState.defaultBranch);
				const reference = input.base || fetchedBase;
				if (reference.startsWith("-")) return fail("Supply a valid `base`.");
				const base = await pushGit(worktree, ["merge-base", reference, sha]);
				const output =
					runner === "cargo"
						? coveragePath(STATE_DIR, repo, sha).replace(/\.json$/u, ".lcov")
						: join(worktree, "coverage/lcov.info");
				mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
				const workflow = runner === "cargo" ? readWorkflowSelection(worktree) : null;
				const cargo = cargoRunner(workflow, input.args ?? []);
				const selected =
					runner === "cargo" ? [...cargoSelection(workflow, input.args ?? []), ...(input.args ?? [])] : [];
				const arguments_ =
					runner === "cargo"
						? [...cargo, "--lcov", "--output-path", output, ...selected]
						: ["run", "coverage", ...(input.args?.length ? ["--", ...input.args] : [])];
				const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
				let command = `cd ${quote(worktree)} && ${runner === "cargo" ? `CARGO_TARGET_DIR=${quote(join(worktree, "target/llvm-cov-target"))} cargo` : "npm"} ${arguments_.map(quote).join(" ")}`;
				if (config !== null) {
					const { points, marked } = readTally("resources");
					const context = {
						rank: byPriority(points, marked, () => 0),
						machine: readMachine(),
						policy: config.leases,
						now: Date.now(),
					};
					const request = {
						session: sessionId,
						id: `l-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
						command,
						cwd: worktree,
					};
					const outcome = await changeLeases(STATE_DIR, (state) => {
						const admitted = admitLease(state, request, context);
						return { state: admitted.state, result: admitted.outcome };
					});
					if (outcome.kind !== "grant")
						return fail(
							`Queued as resource lease ${outcome.id}. No coverage command ran. Retry \`coverage_check\` when the grant arrives.`,
						);
					command = wrapLeased(command, outcome.id, LEASE_MODULE, STATE_DIR);
				}
				rmSync(output, { force: true });
				await execFileAsync("bash", ["-c", command], {
					cwd: worktree,
					encoding: "utf8",
					timeout: 3_600_000,
					maxBuffer: 64 * 1024 * 1024,
					signal,
				});
				if (
					sha !== (await pushGit(worktree, ["rev-parse", "HEAD"])) ||
					(await pushGit(worktree, ["status", "--porcelain"]))
				)
					return fail("The worktree changed during coverage. Commit its changes and rerun `coverage_check`.");
				const diff = await pushGit(worktree, [
					"diff",
					"--no-ext-diff",
					"--no-textconv",
					"-U0",
					"--find-renames",
					base,
					sha,
					"--",
				]);
				let yaml = "";
				for (const filename of ["codecov.yml", ".codecov.yml"]) {
					try {
						yaml = readFileSync(join(worktree, filename), "utf8");
						break;
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					}
				}
				const target = await readCoverageTarget(repo, base, {
					yaml,
					parent: async (commit) =>
						(await pushGit(worktree, ["rev-list", "--parents", "-n", "1", commit])).split(" ")[1] ?? null,
				});
				const result = {
					repo,
					sha,
					base,
					...computePatchCoverage(parseLcov(readFileSync(output, "utf8"), worktree), parseChangedLines(diff)),
					target: target.target,
					at: Date.now(),
				};
				writeCoverageResult(STATE_DIR, result);
				return {
					content: [
						{
							type: "text",
							text: [
								coverageLine(result),
								...(runner === "cargo"
									? [
											`Measured with \`cargo ${[...cargo, ...selected].join(" ")}\`. ${workflow ? "The runner, features and exclusions not in `args` come from the coverage commands in `.github/workflows`." : "`.github/workflows` has no recognised coverage command to read them from."}`,
										]
									: []),
								"This is an estimate. Codecov counts partial lines as misses and stable `lcov` has no branch data.",
								...result.uncovered,
								...(result.unmeasured.length ? ["Changed files the report does not name:", ...result.unmeasured] : []),
							].join("\n"),
						},
					],
					details: result,
				};
			} catch (error) {
				return fail(`Coverage check failed. ${String(error)}`);
			}
		},
	});

	registerTool({
		name: "notify_push",
		label: "Push Proposal",
		description:
			"Propose a GitHub push of `branch` from the checkout at `worktree`. `action` defaults to `propose`, or use `retract` with the returned `id`. A proposal requires `worktree`, the absolute path of the checkout holding the branch, `branch`, the branch to push, and `next`, one nonempty line describing what follows the push. `remote` defaults to `origin`. The card records the checkout, commit, remote tip, the commits the push adds and, for a force push, the commits it removes, marks shared repositories and force pushes, and waits for Push or Not yet. The result names the repository, branch, commit, counts and force flag. Retract the proposal when they differ from the push you meant. Push rechecks the remote and sends the recorded commit, using a force lease only when the card warned of a force push. Refuses an unpaired Telegram account, a relative or non-worktree path, invalid remote or branch, non-GitHub destination, the remote default branch, a remote without a default branch, missing history, unreadable Git state, a commit without a `coverage_check` result where the repository reports coverage and is listed under `github.coverageRequired`, unless the push only merges or rebases onto the default branch and leaves the branch's own changes as they were at the remote tip or a Cargo repository's diff changes no `.rs` file, a push adding no commits, an oversized card, and another running proposal for this destination. Retraction requires a pending or failed proposal belonging to this session. Remote movement makes the card stale, and push failures allow retry.",
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.enum(["propose", "retract"]).optional(),
			id: z.string().optional(),
			remote: z.string().optional(),
			worktree: z.string().optional(),
			branch: z.string().optional(),
			next: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const input = params as Record<string, unknown>;
			const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
			const fail = (message: string) => ({
				content: [{ type: "text" as const, text: `Error: ${message}` }],
				isError: true,
			});
			if (config === null) return fail("Pair Telegram before proposing a push.");
			const cfg = config;
			if (text("action") === "retract") {
				const request = readRequest(text("id"));
				if (request?.kind !== "push") return fail("Pass the id of a recorded push proposal.");
				if (request.requester !== sessionId) return fail("Ask the requesting session to retract this proposal.");
				if (request.state !== "pending" && request.state !== "failed")
					return fail(`This proposal is ${request.state}. Retract only pending or failed proposals.`);
				const retracted = await changeRequest(request, { state: "retracted", stateAt: Date.now() });
				if (retracted === null) return fail("The proposal changed. Read its card before retrying.");
				await deleteRequestCard(cfg, retracted);
				return {
					content: [{ type: "text", text: `Retracted push proposal ${request.id}.` }],
					details: { id: request.id },
				};
			}
			const next = text("next");
			if (!next || /[\r\n]/u.test(next)) return fail("Supply next as one nonempty line.");
			const remote = text("remote") || "origin";
			if (!/^[\w.-]+$/u.test(remote) || remote.startsWith("-")) return fail("Supply a configured remote name.");
			const branch = text("branch");
			if (!branch) return fail("Supply branch, the branch to push.");
			if (!isAbsolute(text("worktree"))) return fail("Supply worktree as the absolute path of the checkout to push.");
			let request: PushRequest;
			try {
				if ((await pushGit(text("worktree"), ["rev-parse", "--is-inside-work-tree"])) !== "true")
					return fail("Pass a git worktree as worktree.");
				const worktree = await pushGit(text("worktree"), ["rev-parse", "--show-toplevel"]);
				await pushGit(worktree, ["check-ref-format", `refs/heads/${branch}`]);
				const remoteUrl = await pushGit(worktree, ["config", "--get", `remote.${remote}.url`]);
				const destination = await pushDestination(worktree, remote);
				const repository =
					/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/u.exec(
						remoteUrl,
					);
				if (repository === null) return fail("Use a GitHub remote URL.");
				const [, owner, name] = repository as unknown as [string, string, string];
				const sha = await pushGit(worktree, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
				const remoteState = await pushRemoteState({ worktree, remote, branch });
				const refusal = defaultBranchRefusal(remoteState, branch);
				if (refusal !== null) return fail(refusal);
				const remoteSha = remoteState.sha;
				const base = remoteSha || remoteState.defaultSha;
				await pushGit(worktree, ["cat-file", "-e", `${base}^{commit}`]);
				const runner = await pushCoverageRunner(worktree, sha);
				const coverageApplicable = runner !== null;
				let coverageLeftToCi = false;
				let coverageNotRequired = false;
				let coverageWithoutRust = false;
				if (coverageApplicable && readCoverageResult(STATE_DIR, `${owner}/${name}`, sha) === null) {
					const reported = await remoteCoverageTarget(`${owner}/${name}`, remoteState.defaultSha);
					if (reported.reported && !cfg.github.coverageRequired.includes(`${owner}/${name}`.toLowerCase())) {
						coverageNotRequired = true;
					} else if (reported.reported) {
						const fetchedBase = await fetchCoverageBase(worktree, remote, remoteState.defaultBranch);
						const mergeBase = await pushGit(worktree, ["merge-base", fetchedBase, sha]);
						const target = await readCoverageTarget(`${owner}/${name}`.toLowerCase(), mergeBase, {
							parent: async (commit) =>
								(await pushGit(worktree, ["rev-list", "--parents", "-n", "1", commit])).split(" ")[1] ?? null,
						});
						if (target.reported) {
							coverageLeftToCi = await movesOnlyBase(worktree, fetchedBase, remoteSha, mergeBase, sha);
							coverageWithoutRust =
								!coverageLeftToCi &&
								runner === "cargo" &&
								!(await pushGit(worktree, ["diff", "--name-only", "--no-renames", "-z", mergeBase, sha, "--"]))
									.split("\0")
									.some((file) => file.endsWith(".rs"));
							if (!coverageLeftToCi && !coverageWithoutRust)
								return fail("Run `coverage_check` for this commit before proposing its push.");
						}
					}
				}
				const count = Number(await pushGit(worktree, ["rev-list", "--count", `${base}..${sha}`]));
				if (count === 0)
					return fail(
						`There is nothing to push. ${branch} at ${sha.slice(0, 7)} adds no commits to the remote ${remoteSha ? "branch" : "default branch"}. Commit to it before proposing.`,
					);
				const force =
					remoteSha !== "" &&
					!(
						await run("git", ["-C", worktree, "merge-base", "--is-ancestor", remoteSha, sha], ACTION_REQUEST_TIMEOUT_MS)
					).ok;
				const listing = async (range: string) =>
					(await pushGit(worktree, ["log", "--format=%h %s", "-20", range]))
						.split("\n")
						.filter(Boolean)
						.map((entry) => clip(entry, 100));
				const commits = await listing(`${base}..${sha}`);
				const removedCount = force
					? Number(await pushGit(worktree, ["rev-list", "--count", `${sha}..${remoteSha}`]))
					: 0;
				const removed = force ? await listing(`${sha}..${remoteSha}`) : [];
				const now = Date.now();
				request = {
					kind: "push",
					coverageApplicable,
					coverageLeftToCi,
					coverageNotRequired,
					coverageWithoutRust,
					id: randomUUID(),
					requester: sessionId,
					owner,
					name,
					worktree,
					remote,
					remoteUrl,
					destination,
					branch,
					sha,
					remoteSha,
					currentSha: "",
					count,
					commits,
					removedCount,
					removed,
					force,
					shared: !(await ownsGithubRepository(cfg, owner)),
					next,
					state: "pending",
					at: now,
					stateAt: now,
					error: "",
					head: messageHead(ctx),
					launchPid: 0,
					messageId: null,
				};
			} catch (error) {
				return fail(
					`Could not prepare the push. ${String(error)}. Check the worktree, fetch remote history and try again.`,
				);
			}
			if (
				parsedLength(toTelegramHtml(requestText({ ...request, state: "failed", error: "x".repeat(400) }))) >
				TELEGRAM_TEXT_MAX
			)
				return fail("Shorten next or branch so the card fits Telegram.");
			mkdirSync(REQUESTS_DIR, { recursive: true, mode: 0o700 });
			const superseded = await withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
				const previous = allRequests().filter(
					(entry): entry is PushRequest =>
						entry.kind === "push" &&
						entry.requester === sessionId &&
						entry.worktree === request.worktree &&
						entry.remote === request.remote &&
						entry.branch === request.branch,
				);
				if (previous.some((entry) => entry.state === "running")) return null;
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, request);
				const replaced = previous.filter((entry) => entry.state === "pending" || entry.state === "failed");
				for (const entry of replaced)
					writePrivateJson(REQUESTS_DIR, `${entry.id}.json`, { ...entry, state: "superseded", stateAt: Date.now() });
				return replaced;
			});
			if (superseded === null) return fail("This branch has a running proposal. Wait for its result before proposing.");
			for (const previous of superseded)
				detach(() => redrawRequestCard(cfg, { ...previous, state: "superseded" }), "push superseded");
			saveOwnNode(ctx);
			const sent = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{
					...thread(),
					chat_id: cfg.chatId,
					text: toTelegramHtml(requestText(request)),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: requestButtons(request) },
				},
				15_000,
			);
			if (sent === null) {
				removeStatePath(REQUESTS_DIR, `${request.id}.json`);
				return fail("Telegram could not send the card. Check the connection and propose again.");
			}
			const current = readRequest(request.id);
			if (current !== null) {
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, { ...current, messageId: sent.message_id });
				if (current.state !== "pending")
					detach(() => redrawRequestCard(cfg, { ...current, messageId: sent.message_id }), "push card");
			}
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			const pushed = `${request.owner}/${request.name} branch ${request.branch} at ${request.sha} from ${request.worktree}, adding ${request.count} commits${request.force ? ` and removing ${request.removedCount} (FORCE PUSH)` : ""}`;
			return {
				content: [
					{
						type: "text",
						text: `Nothing pushed yet. Proposal ${request.id} pushes ${pushed}. Retract it unless that is the push you meant. It awaits Push or Not yet.`,
					},
				],
				details: {
					id: request.id,
					state: "pending",
					card: sent.message_id,
					repository: `${request.owner}/${request.name}`,
					worktree: request.worktree,
					branch: request.branch,
					sha: request.sha,
					remoteSha: request.remoteSha,
					count: request.count,
					removedCount: request.removedCount,
					force: request.force,
				},
			};
		},
	});

	registerTool({
		name: "notify_session",
		label: "Fresh Session Proposal",
		description: `Propose a fresh omp session through a Telegram Launch or Not yet card. \`action\` defaults to \`propose\`, or use \`retract\` with the returned \`id\`. Propose requires a short \`title\` naming the tab and card, the complete first-message \`prompt\`, and exactly one of \`dir\` (an existing directory) or \`worktree\` with \`clone\` (a local git repository), \`base\` (a commit ref) and \`branch\` (a new branch). Worktrees open under ~/github/<clone basename>.worktrees/<branch with slashes replaced by hyphens>. \`after\` names an open pull request by URL. Launch then approves the session at once, and it opens when that pull request merges, with the remote of a base such as \`origin/main\` fetched first. If the pull request closes unmerged, nothing launches and the card says so. Long prompts arrive as Markdown documents before the card. Launch rechecks the destination, creates the worktree when requested, and opens omp in the requester's tmux session with the prompt in a private excluded file. Refuses missing fields, invalid destinations or refs, existing branches or target paths, oversized card headers, unavailable Telegram, and replacement of a running proposal. Correct the input or wait for the running result before retrying. Only the requester can retract a pending or failed proposal. Proposals expire after seven days. Under a task whose plan is frozen, name in \`slice\` the plan row the work is for, or \`none\`. The card shows that row or says off-plan, with the merges since the freeze, and the launched session's PRs take the row. ${MODEL_PROPOSAL}`,
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.enum(["propose", "retract"]).optional(),
			id: z.string().optional(),
			title: z.string().optional(),
			prompt: z.string().optional(),
			dir: z.string().optional(),
			worktree: z.object({ clone: z.string(), base: z.string(), branch: z.string() }).optional(),
			after: z.string().optional(),
			slice: z.string().optional(),
			model: z.string().optional(),
			modelReason: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const input = params as {
				action?: string;
				id?: string;
				title?: string;
				prompt?: string;
				dir?: string;
				worktree?: { clone: string; base: string; branch: string };
				after?: string;
				slice?: string;
				model?: string;
				modelReason?: string;
			};
			const fail = (message: string) => ({
				content: [{ type: "text" as const, text: `Error: ${message}` }],
				isError: true,
			});
			if (config === null) return fail("Pair Telegram before proposing a session.");
			const cfg = config;
			if (input.action === "retract") {
				const request = readRequest(input.id ?? "");
				if (request === null || request.kind !== "session") return fail("Pass the id of a recorded session proposal.");
				if (request.requester !== sessionId)
					return fail("Only the requesting session can retract this proposal. Ask that session to retract it.");
				if (!["pending", "armed", "failed"].includes(request.state))
					return fail(`This proposal is ${request.state}. Only pending, waiting or failed proposals can retract.`);
				const retracted = await changeRequest(request, { state: "retracted", stateAt: Date.now() });
				if (retracted === null)
					return fail("The proposal changed while retracting. Read its current card before retrying.");
				await deleteRequestCard(cfg, retracted);
				return {
					content: [{ type: "text", text: `Retracted session proposal ${request.id}.` }],
					details: { id: request.id, retracted: true },
				};
			}
			const title = input.title?.trim() ?? "";
			const prompt = input.prompt ?? "";
			if (!title || !prompt.trim()) return fail("Supply a short title and the complete nonempty prompt.");
			if ((input.dir !== undefined) === (input.worktree !== undefined))
				return fail("Supply exactly one of dir or worktree.");
			if (input.dir !== undefined && !input.dir.trim()) return fail("Choose an existing directory for dir.");
			const worktree =
				input.worktree === undefined ? null : { ...input.worktree, clone: resolve(ctx.cwd, input.worktree.clone) };
			if (worktree !== null && (!input.worktree?.clone.trim() || !worktree.base.trim() || !worktree.branch.trim()))
				return fail("Supply clone, base and a new branch in worktree.");
			const directory =
				worktree === null
					? resolve(ctx.cwd, input.dir as string)
					: join(homedir(), "github", `${basename(worktree.clone)}.worktrees`, worktree.branch.replaceAll("/", "-"));
			const refusal = await validateSessionDestination({ dir: directory, worktree });
			if (refusal) return fail(refusal);
			const after = input.after?.trim() ?? "";
			if (input.after !== undefined) {
				const target = prWatchKeyOf(after);
				if (target === null) return fail("Pass the GitHub URL of a pull request in after.");
				try {
					const pull = await githubJson<{ state: string }>([
						"pr",
						"view",
						String(target.number),
						"--repo",
						`${target.owner}/${target.name}`,
						"--json",
						"state",
					]);
					if (pull.state !== "OPEN")
						return fail(
							pull.state === "MERGED"
								? `${after} has already merged. Propose the session without after.`
								: `${after} is closed. Name an open pull request in after.`,
						);
				} catch (error) {
					return fail(`Could not read ${after}. ${String(error)}`);
				}
			}
			const proposal = proposeModel(ctx, input.model, input.modelReason);
			if (!proposal.ok) return fail(proposal.error);
			const matching = () =>
				allRequests().filter(
					(request): request is SessionRequest =>
						request.kind === "session" && request.requester === sessionId && request.dir === directory,
				);
			const slice = input.slice?.trim() || undefined;
			const plan = await planLines(slice, worktree?.branch ?? "", true);
			const now = Date.now();
			const request: SessionRequest = {
				kind: "session",
				slice,
				planLines: plan,
				id: randomUUID(),
				requester: sessionId,
				owner: "",
				name: title,
				title,
				prompt,
				dir: directory,
				worktree,
				tmux: launchSpec.tmuxSession,
				tab: "",
				document: false,
				created: false,
				after,
				merged: false,
				model: proposal.model,
				launchModel: "",
				state: "pending",
				at: now,
				stateAt: now,
				error: "",
				head: messageHead(ctx),
				launchPid: 0,
				messageId: null,
			};
			request.document =
				parsedLength(toTelegramHtml(requestText({ ...request, state: "failed", error: "x".repeat(400) }))) >
				TELEGRAM_TEXT_MAX;
			if (
				parsedLength(toTelegramHtml(requestText({ ...request, state: "failed", error: "x".repeat(400) }))) >
				TELEGRAM_TEXT_MAX
			)
				return fail(
					"The card header exceeds Telegram's limit. Shorten the title or destination paths and propose again.",
				);
			mkdirSync(REQUESTS_DIR, { recursive: true, mode: 0o700 });
			const superseded = await withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
				const previous = matching();
				if (previous.some((entry) => entry.state === "running")) return null;
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, request);
				const replaced = previous.filter((entry) => ["pending", "armed", "failed"].includes(entry.state));
				for (const entry of replaced)
					writePrivateJson(REQUESTS_DIR, `${entry.id}.json`, { ...entry, state: "superseded", stateAt: now });
				return replaced;
			});
			if (superseded === null)
				return fail("The proposal for this directory is running. Wait for its result before proposing again.");
			for (const previous of superseded)
				detach(() => redrawRequestCard(cfg, { ...previous, state: "superseded" }), "superseded session card");
			saveOwnNode(ctx);
			if (request.document) {
				const document = await uploadTelegram(
					cfg,
					"sendDocument",
					{ ...uploadThread(), chat_id: cfg.chatId, caption: `Fresh session prompt for ${title}` },
					[{ field: "document", name: `session-${request.id}.md`, data: Buffer.from(prompt) }],
				);
				if (document === null) {
					removeStatePath(REQUESTS_DIR, `${request.id}.json`);
					return fail("Telegram could not send the prompt. Check the bot connection and propose again.");
				}
			}
			const sent = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{
					...thread(),
					chat_id: cfg.chatId,
					text: toTelegramHtml(requestText(request)),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: requestButtons(request) },
				},
				15_000,
			);
			if (sent === null) {
				removeStatePath(REQUESTS_DIR, `${request.id}.json`);
				return fail("Telegram could not send the proposal card. Check the bot connection and propose again.");
			}
			const current = readRequest(request.id);
			if (current !== null) {
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, { ...current, messageId: sent.message_id });
				if (current.state !== "pending")
					detach(() => redrawRequestCard(cfg, { ...current, messageId: sent.message_id }), "session card");
			}
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [
					{
						type: "text",
						text: [
							`Nothing opened yet. Session proposal ${request.id} awaits Launch or Not yet on Telegram.`,
							...plan,
						].join("\n"),
					},
				],
				details: { id: request.id, state: "pending", card: sent.message_id },
			};
		},
	});

	registerTool({
		name: "notify_issue",
		label: "Issue Draft",
		description:
			"Send an issue draft for the user to open, with no action buttons. Supply `repo` as owner/name, a nonempty `title`, and `labels` as an array of existing nonempty repository label names, which may be empty. Optional `template` is a file name in `.github/ISSUE_TEMPLATE`, falling back to the owner's `.github` repository only when the local directory is absent or empty. Supply a nonempty `body` for Markdown templates or a blank issue, or `fields` as a map of form ids to string values for a `YAML` form, never both. Refuses missing repositories, unknown labels or templates, blank issues disabled by `config.yml`, unknown form ids, missing or blank required fields, forms using reserved URL ids `title`/`labels`/`template`/`body`, mismatched `body`/`fields`, invalid templates, and headers too large for Telegram. Correct the named input and retry. Shared repositories are marked SHARED REPO. Prepared URLs over 6000 characters omit draft content, or all query parameters if necessary. Oversized content arrives as a Markdown document before the message. Pair Telegram first and check `gh` authentication or the bot connection if validation or delivery fails. The user opens the issue.",
		approval: "read",
		strict: true,
		parameters: z.object({
			repo: z.string(),
			template: z.string().optional(),
			title: z.string(),
			labels: z.array(z.string()),
			body: z.string().optional(),
			fields: z.record(z.string(), z.string()).optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const input = params as {
				repo: string;
				template?: string;
				title: string;
				labels: string[];
				body?: string;
				fields?: Record<string, string>;
			};
			const fail = (message: string) => ({
				content: [{ type: "text" as const, text: `Error: ${message}` }],
				isError: true,
			});
			if (config === null) return fail("Pair Telegram before sending an issue draft.");
			const repo = input.repo.trim();
			if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) return fail("Pass repo as owner/name.");
			if (!input.title.trim()) return fail("Supply a nonempty title.");
			if (input.labels.some((label) => !label.trim())) return fail("Supply nonempty label names or an empty array.");
			const template = input.template ?? "";
			let content: string;
			let prepared: { url: string; pasteBody: boolean };
			let shared: boolean;
			try {
				const repository = await githubJson<{ fork: boolean }>(["api", `repos/${repo}`]);
				if (typeof repository.fork !== "boolean")
					return fail("GitHub did not find that repository. Check repo and gh authentication.");
				const labelError = await invalidGithubLabels(repo, input.labels);
				if (labelError) return fail(labelError);
				const templates = await issueTemplates(repo);
				if (template && !templates.names.includes(template))
					return fail(`Unknown template ${template}. Choose ${templates.names.join(", ") || "(none)"}.`);
				if (!template && !templates.blank)
					return fail(`Blank issues are disabled. Choose a template from ${templates.names.join(", ") || "(none)"}.`);
				const query: Record<string, string> = { title: input.title, labels: input.labels.join(",") };
				if (template) query.template = template;
				let contentKeys: string[];
				if (/\.ya?ml$/iu.test(template)) {
					if (input.body !== undefined || input.fields === undefined)
						return fail("Supply fields for an issue form and omit body.");
					const form = parseIssueYaml(await issueTemplateText(templates.repo, template)) as {
						body?: Array<{ id?: string; validations?: { required?: boolean } }>;
					};
					if (!Array.isArray(form?.body))
						return fail("The issue form has no body fields. Choose a valid repository template.");
					const entries = form.body.filter((entry) => typeof entry?.id === "string");
					const ids = entries.map((entry) => entry.id as string);
					const unknown = Object.keys(input.fields).filter((id) => !ids.includes(id));
					if (unknown.length)
						return fail(`Unknown form fields ${unknown.join(", ")}. Choose ${ids.join(", ") || "(none)"}.`);
					const missing = entries
						.filter((entry) => entry.validations?.required === true && !input.fields?.[entry.id as string]?.trim())
						.map((entry) => entry.id);
					if (missing.length) return fail(`Supply required form fields ${missing.join(", ")}.`);
					if (ids.some((id) => ["title", "labels", "template", "body"].includes(id)))
						return fail("The form uses reserved URL field ids. Choose a template with distinct ids.");
					contentKeys = Object.keys(input.fields);
					for (const [id, value] of Object.entries(input.fields)) query[id] = value;
					content = entries
						.filter((entry) => Object.hasOwn(input.fields as object, entry.id as string))
						.map((entry) => `## ${entry.id}\n\n${input.fields?.[entry.id as string]}`)
						.join("\n\n");
				} else {
					if (input.fields !== undefined || input.body === undefined || !input.body.trim())
						return fail("Supply a nonempty body for a Markdown or blank issue and omit fields.");
					content = input.body;
					query.body = content;
					contentKeys = ["body"];
				}
				prepared = preparedGithubUrl(`${repo}/issues/new`, query, contentKeys);
				shared = !(await ownsGithubRepository(config, repo.split("/")[0] as string));
			} catch (error) {
				return fail(
					`Could not validate the issue draft. ${String(error)}. Check the repository, template and gh authentication, then retry.`,
				);
			}
			const header = [
				messageHead(ctx),
				"",
				`📝 **Issue draft**${shared ? " · SHARED REPO" : ""}`,
				`[${repo}](https://github.com/${repo})`,
				`Template: ${template || "none"}`,
				`Title: ${input.title}`,
				`Labels: ${input.labels.join(", ") || "none"}`,
				`[Open the prepared creation page](${prepared.url})`,
				...(prepared.pasteBody ? ["Paste the draft into the creation page."] : []),
				"The user opens the issue.",
			].join("\n");
			const fence = fenceFor(content);
			let message = `${header}\n\n${fence}\n${content}\n${fence}`;
			if (parsedLength(toTelegramHtml(message)) > TELEGRAM_TEXT_MAX) {
				message = `${header}\n\nDraft attached as a Markdown document.`;
				if (parsedLength(toTelegramHtml(message)) > TELEGRAM_TEXT_MAX)
					return fail("The issue header exceeds Telegram's message limit. Shorten the title or labels and retry.");
				const document = await uploadTelegram(
					config,
					"sendDocument",
					{ ...uploadThread(), chat_id: config.chatId, caption: `Issue draft for ${repo}` },
					[{ field: "document", name: `issue-${randomUUID()}.md`, data: Buffer.from(content) }],
				);
				if (document === null) return fail("Telegram could not send the draft. Check the bot connection and retry.");
			}
			const sent = await sendOrEdit(
				config,
				"sendMessage",
				{ ...thread(), chat_id: config.chatId },
				message,
				"",
				"snippet",
			);
			if (sent === null) return fail("Telegram could not send the issue draft. Check the bot connection and retry.");
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [{ type: "text", text: "Draft sent. The user opens the issue." }],
				details: { messageId: sent.message_id, url: prepared.url },
			};
		},
	});

	registerTool({
		name: "notify_pr",
		label: "PR Proposal",
		description:
			"Propose one GitHub pull request through a Telegram card, without opening it until the user taps Open the PR. `action` is `propose` by default, or `retract` with the returned `id`. Propose requires `repo` as owner/name for the destination repository, `base` as its target branch, `head` as a pushed branch or owner:branch from a fork, `title`, the complete vetted `body`, and `labels` as an array, which may be empty. The card names the remote commit, repository templates and labels, marks shared repositories, and provides a prepared creation URL and copyable body. `mergeWhenGreen` defaults to true on the user's own repositories, where Open the PR also approves the merge of the proposed commit once it is green, and the card has a button to turn that off. On a shared repository it defaults to false, and true files a merge request that needs its own tap. Bodies that exceed Telegram's message limit arrive as a Markdown document before the card. Prepared URLs over 6000 characters omit the body and require pasting it. Refuses repositories or heads GitHub cannot read, a head without a `coverage_check` result where the repository reports coverage and is listed under `github.coverageRequired`, unless `notify_push` proposed that commit as only moving the base or a Cargo repository's diff changes no `.rs` file, an already-open PR from the head, unavailable labels, a running proposal for the same requester/repository/head, and a header too large for Telegram. Correct those inputs and propose again. Under a task whose plan is frozen, `slice` names the plan row the PR is for, or `none`. Without it the PR takes the row its session was launched for, else the one its branch is named after, and the card shows the row or says off-plan. A new proposal supersedes this requester's pending or failed proposal for the same repository and head. Only the requester can retract a pending or failed card. After the tap the poller rechecks the head, opens the stored text without a checkout, reports the result and watches the PR for the requester. A moved head requires a new proposal. Failed cards offer retry. Cards expire after seven days. Follow the user's repository-opening rules before proposing, especially for shared repositories.",
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.enum(["propose", "retract"]).optional(),
			repo: z.string().optional(),
			base: z.string().optional(),
			head: z.string().optional(),
			title: z.string().optional(),
			body: z.string().optional(),
			labels: z.array(z.string()).optional(),
			mergeWhenGreen: z.boolean().optional(),
			slice: z.string().optional(),
			id: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const input = params as Record<string, unknown>;
			const text = (key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
			const fail = (message: string) => ({
				content: [{ type: "text" as const, text: `Error: ${message}` }],
				isError: true,
			});
			if (config === null) return fail("Pair Telegram before proposing a PR.");
			const cfg = config;
			const action = text("action") || "propose";
			if (action === "retract") {
				const request = readRequest(text("id"));
				if (request === null || request.kind !== "pr") return fail("Pass the id of a recorded PR proposal.");
				if (request.requester !== sessionId)
					return fail("Only the requesting session can retract this proposal. Ask that session to retract it.");
				if (request.state !== "pending" && request.state !== "failed")
					return fail(`This proposal is ${request.state}. Only pending or failed proposals can retract.`);
				const retracted = await changeRequest(request, { state: "retracted", stateAt: Date.now() });
				if (retracted === null)
					return fail("The proposal changed while retracting. Read its current card before retrying.");
				await deleteRequestCard(cfg, retracted);
				return {
					content: [{ type: "text", text: `Retracted PR proposal ${request.id}.` }],
					details: { id: request.id, retracted: true },
				};
			}
			if (action !== "propose") return fail("Use action propose or retract.");
			const repo = text("repo");
			const base = text("base");
			const branch = text("head");
			const title = text("title");
			const body = typeof input.body === "string" ? input.body : "";
			const labels = input.labels;
			if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) return fail("Pass repo as owner/name.");
			if (!base || !branch || !title || !body.trim())
				return fail("Supply base, head, title and the complete nonempty body.");
			if (
				!Array.isArray(labels) ||
				!labels.every((label): label is string => typeof label === "string" && label.trim().length > 0)
			)
				return fail("Supply labels as an array of nonempty names, or an empty array.");
			if (
				[base, branch].some((ref) => ref.startsWith("-") || /[\s~^?*[\]\\`]/u.test(ref)) ||
				base.includes(":") ||
				branch.split(":").length > 2
			)
				return fail("Use valid branch names for base and head, with an optional owner: prefix on head.");
			const [owner, name] = repo.split("/") as [string, string];
			const matching = () =>
				allRequests().filter(
					(request): request is PrRequest =>
						request.kind === "pr" &&
						request.requester === sessionId &&
						`${request.owner}/${request.name}`.toLowerCase() === repo.toLowerCase() &&
						request.branch === branch,
				);
			if (matching().some((request) => request.state === "running"))
				return fail("The proposal for this head is running. Wait for its result before proposing again.");
			let request: PrRequest;
			try {
				const repository = await githubJson<{ fork: boolean }>(["api", `repos/${repo}`]);
				if (typeof repository.fork !== "boolean")
					return fail("GitHub did not find that repository. Check repo and gh authentication.");
				const sha = await prHeadSha(repo, branch);
				const runner = await prCoverageRunner(repo, branch, sha);
				const coverageApplicable = runner !== null;
				let coverageLeftToCi = false;
				let coverageNotRequired = false;
				let coverageWithoutRust = false;
				if (coverageApplicable && readCoverageResult(STATE_DIR, repo.toLowerCase(), sha) === null) {
					const comparison = await githubJson<{
						merge_base_commit?: { sha: string };
						files?: { filename: string; previous_filename?: string }[];
					}>(["api", `repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`]);
					if (comparison.merge_base_commit?.sha) {
						const target = await remoteCoverageTarget(repo, comparison.merge_base_commit.sha);
						if (target.reported && !cfg.github.coverageRequired.includes(repo.toLowerCase())) {
							coverageNotRequired = true;
						} else if (target.reported) {
							coverageLeftToCi = allRequests().some(
								(entry) =>
									entry.kind === "push" &&
									entry.coverageLeftToCi === true &&
									entry.sha === sha &&
									`${entry.owner}/${entry.name}`.toLowerCase() === repo.toLowerCase(),
							);
							coverageWithoutRust =
								!coverageLeftToCi &&
								runner === "cargo" &&
								comparison.files !== undefined &&
								comparison.files.length < COMPARISON_FILES_MAX &&
								!comparison.files.some(
									(file) => file.filename.endsWith(".rs") || file.previous_filename?.endsWith(".rs"),
								);
							if (!coverageLeftToCi && !coverageWithoutRust)
								return fail("Run `coverage_check` for this commit before proposing its PR.");
						}
					}
				}
				const existing = await openPrForHead(repo, branch);
				if (existing) return fail(`A PR from this head is already open at ${existing}. Use that PR instead.`);
				const labelError = await invalidGithubLabels(repo, labels);
				if (labelError) return fail(labelError);
				const template = await prTemplates(repo);
				const shared = !(await ownsGithubRepository(cfg, owner));
				const mergeWhenGreen = typeof input.mergeWhenGreen === "boolean" ? input.mergeWhenGreen : !shared;
				const dependencyHold = mergeWhenGreen
					? (await dependencyHoldOf(repo, base, { repo: await prHeadRepository(repo, branch), ref: branch, sha })).hold
					: "";
				const slice = text("slice") || readNode(sessionId)?.slice;
				const plan = await planLines(slice, branch, false);
				const now = Date.now();
				request = {
					kind: "pr",
					slice,
					planLines: plan,
					coverageApplicable,
					coverageLeftToCi,
					coverageNotRequired,
					coverageWithoutRust,
					mergeWhenGreen,
					approvesMerge: !shared,
					dependencyHold,
					id: randomUUID(),
					requester: sessionId,
					owner,
					name,
					base,
					branch,
					title,
					body,
					labels,
					sha,
					currentSha: "",
					fork: repository.fork,
					shared,
					template,
					document: false,
					url: "",
					state: "pending",
					at: now,
					stateAt: now,
					error: "",
					head: messageHead(ctx),
					launchPid: 0,
					messageId: null,
				};
			} catch (error) {
				return fail(
					`Could not validate the PR proposal. ${String(error)}. Check the repository, pushed head and gh authentication, then propose again.`,
				);
			}
			request.document =
				parsedLength(
					toTelegramHtml(requestText({ ...request, mergeWhenGreen: true, state: "failed", error: "x".repeat(400) })),
				) > TELEGRAM_TEXT_MAX;
			if (
				parsedLength(
					toTelegramHtml(requestText({ ...request, mergeWhenGreen: true, state: "failed", error: "x".repeat(400) })),
				) > TELEGRAM_TEXT_MAX
			)
				return fail(
					"The PR header exceeds Telegram's message limit. Shorten the title or label list and propose again.",
				);
			mkdirSync(REQUESTS_DIR, { recursive: true, mode: 0o700 });
			const superseded = await withFileLock(join(REQUESTS_DIR, "proposals.lock"), 10_000, () => {
				const previous = matching();
				if (previous.some((entry) => entry.state === "running")) return null;
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, request);
				const replaced = previous.filter((entry) => entry.state === "pending" || entry.state === "failed");
				for (const entry of replaced)
					writePrivateJson(REQUESTS_DIR, `${entry.id}.json`, { ...entry, state: "superseded", stateAt: Date.now() });
				return replaced;
			});
			if (superseded === null)
				return fail("The proposal for this head is running. Wait for its result before proposing again.");
			for (const previous of superseded)
				detach(() => redrawRequestCard(cfg, { ...previous, state: "superseded" }), "superseded PR card");
			saveOwnNode(ctx);
			if (request.document) {
				const document = await uploadTelegram(
					cfg,
					"sendDocument",
					{ ...uploadThread(), chat_id: cfg.chatId, caption: `PR body for ${repo}` },
					[{ field: "document", name: `pr-${request.id}.md`, data: Buffer.from(body) }],
				);
				if (document === null) {
					removeStatePath(REQUESTS_DIR, `${request.id}.json`);
					return fail("Telegram could not send the PR body. Check the bot connection and propose again.");
				}
			}
			const sent = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{
					...thread(),
					chat_id: cfg.chatId,
					text: toTelegramHtml(requestText(request)),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: requestButtons(request) },
				},
				15_000,
			);
			if (sent === null) {
				removeStatePath(REQUESTS_DIR, `${request.id}.json`);
				return fail("Telegram could not send the proposal card. Check the bot connection and propose again.");
			}
			const current = readRequest(request.id);
			if (current !== null) {
				writePrivateJson(REQUESTS_DIR, `${request.id}.json`, { ...current, messageId: sent.message_id });
				if (current.state !== "pending")
					detach(() => redrawRequestCard(cfg, { ...current, messageId: sent.message_id }), "PR card");
			}
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [
					{
						type: "text",
						text: `Nothing opened yet. PR proposal ${request.id} awaits Open the PR or Not yet on Telegram.${request.dependencyHold ? `\n${request.dependencyHold}` : ""}${(request.planLines as string[]).map((line) => `\n${line}`).join("")}`,
					},
				],
				details: { id: request.id, state: "pending", card: sent.message_id },
			};
		},
	});

	registerTool({
		name: "upstream_launch",
		label: "Upstream Launch",
		description: `Request, list and retract upstream fixes through a Telegram card that the poller answers, so this call never blocks. \`action\` \`request\` (the default) validates the request, records it and sends the card offering Launch, Cancel and Upstreaming has already started. It returns the request's id at once with nothing launched yet. The decision and the launch's result join your running turn, or wait for your next turn once you have ended it, so end or continue the turn. Call \`list\` for the repository before requesting, and when another session has already started or requested the same upstream fix, retract your own request with \`retract\`. \`action\` \`list\` reports every request and every started upstream session for \`repo\`, or for all repositories when it is omitted. \`action\` \`retract\` withdraws this session's own request by \`id\`, which deletes its card. A launched request whose session has not started an hour after the launch is retracted the same way, which drops it from the graph and removes its worktree and branch unless a live session works there, the worktree holds changes or the branch holds commits no remote-tracking branch has. A failed launch keeps Launch and Cancel on its card, so a retry is one tap, and a pending or failed request expires after seven days. Launch uses the target repository when the user can push there, otherwise finds or creates the user's fork by its parent. It preserves existing remotes in \`~/github/<name>\`, creates a worktree on \`upstream/<slug>\` from the target's default branch, carries the request document and opens an \`omp\` session in a \`tmux\` tab of the requesting session's tmux session with the push remote. It operates under \`~/github\` and leaves this repository untouched. \`repo\` names the upstream repository as \`owner/name\`, \`document\` is the request path relative to this session's working directory, \`problem\` is the one-sentence defect shown on the card, and optional \`slug\` names the branch and worktree, defaulting from \`problem\`. ${MODEL_PROPOSAL}`,
		approval: "read",
		strict: true,
		parameters: z.object({
			action: z.string().optional(),
			repo: z.string().optional(),
			document: z.string().optional(),
			problem: z.string().optional(),
			slug: z.string().optional(),
			id: z.string().optional(),
			model: z.string().optional(),
			modelReason: z.string().optional(),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const p = params as {
				action?: unknown;
				repo?: unknown;
				document?: unknown;
				problem?: unknown;
				slug?: unknown;
				id?: unknown;
				model?: unknown;
				modelReason?: unknown;
			};
			const fail = (text: string): { content: { type: "text"; text: string }[]; isError: true } => ({
				content: [{ type: "text", text: `Error: ${text}` }],
				isError: true,
			});
			const arg = (key: "action" | "repo" | "document" | "problem" | "slug" | "id"): string =>
				typeof p[key] === "string" ? (p[key] as string).trim() : "";
			if (config === null) {
				return fail(
					"Telegram is not configured, and this procedure runs through the bot; start it from a session paired with the Telegram bot.",
				);
			}
			const cfg = config;
			const action = arg("action").length > 0 ? arg("action") : "request";
			if (action === "retract") {
				const requestId = arg("id");
				if (requestId.length === 0) return fail("retract needs the request's `id`");
				const request = readLaunchRequest(requestId);
				if (request === null) return fail(`no request ${requestId} on record`);
				if (request.requester !== sessionId) return fail("only the requesting session may retract its request");
				if (request.state === "launching") return fail("it is already starting");
				if (request.state === "pending" || request.state === "failed") {
					const retracted: LaunchRequest = { ...request, state: "retracted", stateAt: Date.now() };
					writePrivateJson(REQUESTS_DIR, `${request.id}.json`, retracted);
					await deleteRequestCard(cfg, retracted);
					return {
						content: [
							{
								type: "text",
								text: `Retracted request ${request.id} for ${request.owner}/${request.name}. Nothing was launched, and its card is deleted.`,
							},
						],
						details: { retracted: true, id: request.id },
					};
				}
				if (request.state === "launched") {
					const launch = isStateToken(request.launch)
						? parseLaunch(readJsonFile(join(LAUNCHES_DIR, `${request.launch}.json`)))
						: null;
					if (launch === null) return fail("it is already launched, and no unclaimed launch of it is on record");
					if (Date.now() - launch.at <= LAUNCH_STALE_MS) {
						return fail(
							"its session may still be starting. Retract it once the graph shows it not started, an hour after the launch.",
						);
					}
					const retracted = await changeRequest(request, { state: "retracted", stateAt: Date.now() });
					if (retracted === null) return fail("the request changed while retracting, so list it before retrying");
					rmSync(join(LAUNCHES_DIR, `${launch.id}.json`), { force: true });
					const checkout = await removeLaunchCheckout(request.clone, launch.worktree, request.branch);
					await deleteRequestCard(cfg, retracted);
					const tab = request.tab.length > 0 ? ` Its tmux tab \`${request.tab}\` is left as it is.` : "";
					return {
						content: [
							{
								type: "text",
								text: `Retracted request ${request.id} for ${request.owner}/${request.name}. Its launch ${launch.id} never started, so it no longer waits in the graph, and its card is deleted. ${checkout}${tab}`,
							},
						],
						details: { retracted: true, id: request.id, launch: launch.id },
					};
				}
				return fail(`it is already ${request.state === "retracted" ? "retracted" : request.state}`);
			}
			if (action === "list") {
				const repo = arg("repo");
				const wants = (r: string): boolean => repo.length === 0 || r === repo;
				const requests = allLaunchRequests().filter((entry) => wants(`${entry.owner}/${entry.name}`));
				const started = allNodes().filter((node) => node.branch !== undefined && wants(node.repo ?? ""));
				const notStarted = allLaunches().filter((entry) => wants(entry.repo));
				const requestLines =
					requests.length === 0
						? ["- none"]
						: requests.map(
								(entry) =>
									`- ${entry.id} — ${entry.requester} — ${entry.slug} — ${entry.problem} — ${entry.state}, ${requestAge(entry.at)}`,
							);
				const sessionLines =
					started.length + notStarted.length === 0
						? ["- none"]
						: [
								...started.map(
									(node) =>
										`- ${node.session} — ${node.repo ?? ""} — branch \`${node.branch}\` — ${displayedStatus(node)}`,
								),
								...notStarted.map((launch) => {
									const request = requests.find((entry) => entry.launch === launch.id);
									const launchedBy = request === undefined ? "" : `, launched by request ${request.id}`;
									return `- ${launch.id} — ${launch.repo} — branch \`${launch.branch}\` — not started, claimed by no session yet${launchedBy}`;
								}),
							];
				return {
					content: [
						{
							type: "text",
							text: `Requests${repo.length > 0 ? ` for ${repo}` : ""}:\n${requestLines.join("\n")}\nUpstream sessions:\n${sessionLines.join("\n")}`,
						},
					],
					details: { requests: requests.length, sessions: started.length + notStarted.length },
				};
			}
			if (action !== "request") return fail(`unknown action "${action}"`);
			if (process.env.TMUX === undefined) {
				return fail("no tmux session is attached, so the launch tab has nowhere to open; run omp inside tmux");
			}
			const validated = validateLaunchParams(p, ctx.cwd);
			if (!validated.ok) return fail(validated.error);
			const { args, docPath } = validated;
			const proposal = proposeModel(ctx, p.model, p.modelReason);
			if (!proposal.ok) return fail(proposal.error);
			const id = randomUUID();
			const at = Date.now();
			const tab = tabOf(launchSpec);
			const request: LaunchRequest = {
				kind: "launch",
				id,
				requester: sessionId,
				owner: args.owner,
				name: args.name,
				slug: args.slug,
				problem: args.problem,
				doc: args.doc,
				docPath,
				tmux: launchSpec.tmuxSession,
				tmuxWindow: launchSpec.tmuxWindow,
				// The head is stored on the request, so its tab is the one read at session start, not a fresh read.
				head: messageHead(ctx, tab === "" ? null : tab),
				messageId: null,
				state: "pending",
				at,
				stateAt: at,
				error: "",
				branch: "",
				tab: "",
				launch: "",
				clone: "",
				launchPid: 0,
				model: proposal.model,
				launchModel: "",
			};
			writePrivateJson(REQUESTS_DIR, `${id}.json`, request);
			saveOwnNode(ctx);
			const card = await callTelegram<TelegramMessage>(
				cfg,
				"sendMessage",
				{
					...thread(),
					chat_id: cfg.chatId,
					text: toTelegramHtml(fitToTelegram(requestText(request), "")),
					parse_mode: "HTML",
					reply_markup: { inline_keyboard: requestButtons(request) },
				},
				15_000,
			);
			if (card === null) {
				removeStatePath(REQUESTS_DIR, `${id}.json`);
				return fail(
					"could not send the launch card to Telegram, so nothing was requested; check the bot connection and retry",
				);
			}
			writePrivateJson(REQUESTS_DIR, `${id}.json`, { ...request, messageId: card.message_id });
			lastNotifiedAt = Date.now();
			writeSessionRecord(ctx);
			return {
				content: [
					{
						type: "text",
						text: `Nothing launched yet. Request ${id} is pending on its Telegram card, which offers Launch, Cancel and Upstreaming has already started. The decision and the launch's result join your running turn, or wait for your next turn once you have ended it, so end or continue the turn. Call \`list\` for the repository to see other requests and started upstream sessions, and retract this one with \`retract\` when another session covers the same fix.`,
					},
				],
				details: { requested: true, id, state: "pending", card: card.message_id },
			};
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		clearPaneState();
		config = loadConfig();
		if (config === null && existsSync(CONFIG_PATH)) {
			// The file exists but did not parse, which is what a write race looks like. One retry.
			await new Promise((resolve) => setTimeout(resolve, 300));
			config = loadConfig();
		}
		if (config === null) {
			pi.logger.debug("notify-telegram disabled: no usable config at ~/.omp/agent/notify-telegram.json");
			return;
		}
		config.lifetime = lifetime.signal;
		sessionCtx = ctx;
		mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
		try {
			// mkdir applies the mode only at creation; a dir inherited from an older version stays loose otherwise.
			chmodSync(STATE_DIR, 0o700);
		} catch {}
		mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
		sessionAlive = true;
		systemShutdownAt = 0;
		await followSession(ctx);
		if (!registered) {
			pi.logger.info("notify-telegram: another omp process holds this session, waiting until one of them saves", {
				sessionId,
			});
		}
		if (existsSync(LOCK_FILE) && statSync(LOCK_FILE).isDirectory()) {
			removeStatePath(STATE_DIR, basename(LOCK_FILE));
		}
		removeStatePath(STATE_DIR, basename(LEGACY_LOCK_DIR));
		const cfg = config;
		if (acquireLock()) detach(() => registerCommands(cfg), "command menu");
		detach(() => startInhibitor(), "shutdown inhibitor");

		if (ctx.hasUI) {
			unsubscribeInput = ctx.ui.onTerminalInput((data) => {
				lastLocalInput = Date.now();
				// A typed key the editor never shows, while the pane stays as it was, is how dead input looks to the poller.
				if (TYPED_TEXT.test(data)) {
					inputMono = monotonicMs();
					const before = ctx.ui.getEditorText();
					setTimeout(() => {
						if (ctx.ui.getEditorText() !== before) editorMono = monotonicMs();
					}, EDITOR_SAMPLE_MS).unref();
				}
				return undefined;
			});
		}

		// Timers before any network call: a failed start must still receive.
		ctx.setInterval(() => {
			try {
				reloadConfig();
				detach(() => followSession(ctx), "session follow");
				// The token drawn now must be on disk only after it was handed to the TUI, so a pane showing it is current.
				if (ctx.hasUI) {
					drawnPrev = drawnToken;
					drawnToken = renderToken(new Date(Date.now()));
					ctx.ui.setStatus(RENDER_STATUS_KEY, drawnToken);
				}
				writeSessionRecord(ctx);
				if (registered && badgeEmoji.length === 0) detach(() => claimBadgeIfMissing(ctx), "badge claim");
				detach(() => readTmuxPlace(), "tmux place");
				reapOldFiles();
				reapHeldMessages();
				if (ownsLock()) refreshLock();
				else acquireLock();
				noteWake();
				syncOwnNode(ctx);
				const stampNow = codeStampOfFiles();
				// Code older than the disk yields the fleet locks while a session on the current code is live,
				// so the newest poller drives the fleet and restarts the rest.
				if (
					codeStamp !== stampNow &&
					allRecords().some(
						({ record }) => record.codeStamp === stampNow && Date.now() - record.heartbeat <= LOCK_STALE_MS,
					)
				) {
					// A restart this poller started is settled before the lock goes, or no poller ever confirms it.
					if (ownsLock()) restartConfirmations(stampNow);
					releaseLock();
					releaseLock(DASHBOARD_LOCK_FILE);
				}
				detach(() => startInhibitor(), "shutdown inhibitor");
				if (ownsLock()) {
					detach(() => registerCommands(cfg), "command menu");
					graphTick();
					watchTick();
					requestTick();
					updateTick(cfg);
					priorityTick();
					detach(() => sweepMembers(), "member sweep");
					detach(() => acceptStale(), "register acceptance");
					if (!silenceInFlight) {
						silenceInFlight = true;
						detach(async () => {
							try {
								await checkSilence();
							} finally {
								silenceInFlight = false;
							}
						}, "silence check");
					}
					if (Date.now() - lastOverlapCheck >= OVERLAP_CHECK_MS) {
						lastOverlapCheck = Date.now();
						detach(() => checkOverlaps(""), "overlap check");
						detach(() => checkDeadWaits(), "dead wait check");
						detach(() => checkFinished(), "finished check");
					}
					detach(() => shutdownTick(), "machine wind-down");
					reapDeadSessions(true);
					detachBackground(() => retryPendingUnpins(), "pending pin cleanup");
					detachBackground(() => redrawCrashCards(), "crash cards");
					detach(async () => {
						await probeFrozen();
						detachBackground(() => redrawFrozenCards(), "frozen cards");
					}, "frozen probe");
					detach(() => retryMedia(), "media retry");
					restartConfirmations(stampNow);
					if (!waveInFlight) {
						waveInFlight = true;
						detachBackground(() => runRestartWave(stampNow), "restart wave");
					}
				}
			} catch (error) {
				pi.logger.warn("notify-telegram: heartbeat failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}, HEARTBEAT_MS);

		ctx.setInterval(() => {
			try {
				// Every heartbeat aged through the sleep, and routing skips a session whose record looks stale.
				if (noteWake()) writeSessionRecord(ctx);
				detach(() => followSession(ctx), "session follow");
				releaseInhibitor();
				if (windDown(ctx)) return;
				detach(() => drainInbox(), "inbox drain");
				drainPending();
				recheckParkedWaits();
				closeWhenNoticed();
				maybeType();
				maybeDraft();
				maybeDashboard();
				// Re-read rather than trusting a boolean: two pollers caused 918 Telegram conflicts.
				if (ownsLock()) {
					detach(() => pollOnce(), "telegram poll");
					detach(() => drainUpdates(), "kept updates");
					leaseTick();
				} else {
					// A holder whose process is gone frees the lock now, before its heartbeat goes stale.
					const held = readLock();
					if (held !== null && held.pid > 0 && !processRuns(held.pid) && acquireLock()) {
						detach(() => registerCommands(cfg), "command menu");
					}
				}
			} catch (error) {
				pi.logger.warn("notify-telegram: drain failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}, DRAIN_MS);

		await readTmuxPlace();
		if (registered) {
			const launched = claimLaunch(ctx);
			if (launched !== null) await joinRequesterTasks(launched.requester, launched.how);
			await claimTask();
		}
		syncOwnNode(ctx);

		writeSessionRecord(ctx);
		detachBackground(() => retryPendingUnpins(), "startup pin cleanup");
	});

	/** Stops publishing an old id while its retained record protects task membership through the rename. */
	function releaseLostId(ctx: ExtensionContext): void {
		if (!registered) return;
		const live = ctx.sessionManager.getSessionId();
		if (live !== sessionId) {
			registered = false;
			const record = readSessionRecord(sessionId);
			if (record?.instance === instance) {
				writePrivateJson(SESSIONS_DIR, `${sessionId}.json`, { ...record, moving: true });
				leftIds.push(sessionId);
			}
			sessionId = live;
			return;
		}
		if (!heldElsewhere(sessionId)) return;
		registered = false;
		recentMessages.length = 0;
		lastNotifiedAt = 0;
		standingQuestion = null;
		shownStatus = null;
		pinnedMessageId = null;
		pinPendingUntil = 0;
		closeOfferMessageId = null;
		replyQuestionMessageId = null;
	}

	/** Deletes only the records this instance retained for its continuation move. */
	function retireLeftRecords(): void {
		for (const id of leftIds.splice(0)) {
			if (id !== sessionId && readSessionRecord(id, true)?.instance === instance) {
				removeStatePath(SESSIONS_DIR, `${id}.json`);
			}
		}
	}

	/**
	 * omp moves a resumed session to a continuation id on the first save while another omp process holds the
	 * file, and raises no extension event for it. Until then both processes report one id, so the instance
	 * that does not own the record waits instead of writing it, and the id is polled.
	 */
	async function followSession(ctx: ExtensionContext): Promise<void> {
		releaseLostId(ctx);
		if (registered) return;
		// Cleared through `finally`, which runs after this assignment even when the pass never awaits.
		registering ??= (async () => {
			sessionId = ctx.sessionManager.getSessionId();
			if (!heldElsewhere(sessionId)) await register(ctx);
		})().finally(() => {
			registering = null;
		});
		await registering;
	}

	/**
	 * Takes the record at `sessionId`, which a crash, a previous run or an outranked holder left. Its fields win
	 * over what this instance carries from an id it left, and an absent record leaves the carried state.
	 */
	async function register(ctx: ExtensionContext): Promise<void> {
		resetReactionRouteForStartup(sessionId);
		const inbox = resolve(INBOX_DIR, sessionId);
		if (inbox.startsWith(`${resolve(STATE_DIR)}${sep}`)) mkdirSync(inbox, { recursive: true, mode: 0o700 });
		reapDeadSessions(false);
		// A session restored after a crash takes back the record the reaper set aside, tag and open
		// questions included, so everything below reads it as an ordinary resume.
		const crash = readSessionRecord(sessionId) === null ? readCrash(sessionId) : null;
		const marker = readJsonFile(join(CRASH_DIR, `${sessionId}.restored`)) as { batch?: unknown } | null;
		if (crash !== null && marker?.batch !== crash.batch) {
			const adopted: SessionRecord = {
				...crash.record,
				instance,
				moving: false,
				leased: false,
				pid: process.pid,
				heartbeat: Date.now(),
				systemShutdownAt: 0,
			};
			writeFileAtomic(join(SESSIONS_DIR, `${sessionId}.json`), JSON.stringify(adopted), 0o600);
			writePrivateJson(CRASH_DIR, `${sessionId}.restored`, { batch: crash.batch });
			const { state, heartbeat, systemShutdownAt: shutAt } = crash.record;
			if (state.length > 0 && state !== "idle") {
				const when = new Date(Math.max(heartbeat, shutAt)).toLocaleString("sv-SE");
				const wrote = listPending(sessionId).items.some(({ item }) => item.kind === "inbox");
				crashNote = [
					shutAt > 0
						? `This session was shut down around ${when}, because ${crash.machine ? "the machine restarted" : "a machine wind-down stopped it"}.`
						: `This session died without shutting down around ${when}, because ${crash.machine ? "the machine restarted" : "its omp process ended unexpectedly"}.`,
					...(!wrote
						? [
								`It was ${state} at that moment, so that turn was cut off and any command it was running was killed. It has just been restored from its saved transcript, and the user has not yet said whether to go on.`,
								"No user message has arrived since it ended, and the last one in this transcript predates that, so it is no instruction to go on.",
								"In this turn, do not continue, retry or redo any of the work, not even a command that was cut off. Only look at what tells where the work stands.",
								"If work remains, call notify_status with urgency orange, a brief summary of where the work stands, and options that include continuing it, then end the turn with one sentence saying you are waiting for the answer.",
							]
						: [
								`It was ${state} at that moment, so that turn was cut off and any command it was running was killed. It has just been restored from its saved transcript.`,
								"The user wrote after it ended, and what they sent arrives right after this note, so that is the instruction for this turn.",
								"Do not continue, retry or redo any of the cut-off work unless they ask for it, not even a command that was cut off.",
								"If they leave open whether to go on and work remains, call notify_status with urgency orange, a brief summary of where the work stands, and options that include continuing it, then end the turn with one sentence saying you are waiting for the answer.",
							]),
					"If no work remains, end the turn with one sentence saying so, without calling notify_status, and nothing reaches Telegram.",
				].join(" ");
			}
		}
		reapOldFiles();
		sessionTag = claimTag();
		// Base-36 tag as a number: stable across resumes, unique across live sessions.
		draftId = Number.parseInt(sessionTag, 36) + 1;
		const previous = readSessionRecord(sessionId);
		if (previous !== null) {
			badgeOverride = previous.label;
			badgeCode = previous.code;
			standingQuestion =
				previous.standing !== null && typeof previous.standing.id === "string"
					? { ...previous.standing, head: typeof previous.standing.head === "string" ? previous.standing.head : "" }
					: null;
			for (const id of previous.recent) if (!recentMessages.includes(id)) recentMessages.push(id);
			lastNotifiedAt = Math.max(lastNotifiedAt, previous.lastNotified);
			pinnedMessageId = previous.pinned;
			pinPendingUntil = previous.pinPendingUntil;
			closeOfferMessageId = previous.closeOffer;
			shownStatus = previous.shown;
			lastSummary = previous.summary;
			lastSummaryAt = previous.summaryAt;
			replyQuestionMessageId = previous.replyQuestion;
		}
		const left = new Set(leftIds);
		left.delete(sessionId);
		const rename = (ids: string[]): string[] => ids.map((id) => (left.has(id) ? sessionId : id));
		// Queued replies, held agent messages, and the sent and received messages a left id may still list, edit
		// or clear all belong to this conversation.
		for (const id of left) {
			for (const name of listJson(join(INBOX_DIR, id))) {
				const entry = readJsonFile(join(INBOX_DIR, id, name));
				if (entry !== null) writePrivateJson(join(INBOX_DIR, sessionId), name, entry);
			}
			removeStatePath(INBOX_DIR, id);
			for (const name of listJson(join(PENDING_DIR, id))) {
				if (name === "card.json" || name === "resuming.json") continue;
				const item = readJsonFile(join(PENDING_DIR, id, name));
				if (item !== null) writePrivateJson(join(PENDING_DIR, sessionId), name, item);
			}
			removeStatePath(PENDING_DIR, id);
			removeStatePath(REACTION_ROUTE_LOCK_DIR, `${id}.lock`);
			const ballot = ballotOf(readJsonFile(join(BALLOT_DIR, `${id}.json`)));
			if (ballot !== null && !existsSync(join(BALLOT_DIR, `${sessionId}.json`))) {
				writePrivateJson(BALLOT_DIR, `${sessionId}.json`, ballot);
			}
			removeStatePath(BALLOT_DIR, `${id}.json`);
		}
		if (left.size > 0) {
			// Every other session's ballot naming a left id now means this one.
			for (const [voter, ballot] of readBallots()) {
				if (![...ballot.focus, ...ballot.resources].some((id) => left.has(id))) continue;
				writePrivateJson(BALLOT_DIR, `${voter}.json`, {
					...ballot,
					focus: rename(ballot.focus),
					resources: rename(ballot.resources),
				});
			}
			for (const name of listJson(SENT_DIR)) {
				const sent = readSentRecord(Number(name.slice(0, -5)));
				if (sent !== null && left.has(sent.session.id)) {
					writePrivateJson(SENT_DIR, name, { ...sent, session: { ...sent.session, id: sessionId } });
				}
			}
			for (const name of listJson(INCOMING_DIR)) {
				const received = parseIncomingRecord(readJsonFile(join(INCOMING_DIR, name)), Number(name.slice(0, -5)));
				if (received !== null && left.has(received.session.id)) {
					writePrivateJson(INCOMING_DIR, name, { ...received, session: { id: sessionId } });
				}
			}
		}
		registered = true;
		// The badge is claimed and persisted under one claim, so a session starting at the same moment
		// cannot validate the same free emoji before this record exists.
		const claimed = await withBadgeClaim(
			() => {
				const taken = new Set(badgesInUse().keys());
				if (previous !== null && previous.emoji.length > 0 && !taken.has(previous.emoji)) {
					badgeEmoji = previous.emoji;
					badgeChosen = previous.emojiChosen;
				} else if (badgeEmoji.length === 0 || taken.has(badgeEmoji)) {
					badgeEmoji = freeBadge(taken);
					badgeChosen = false;
				}
				writeSessionRecord(ctx);
			},
			() => {
				// Nothing about the badge survives outside the claim: a duplicate emoji defeats the point
				// of having one, so the session starts badge-less and the heartbeat keeps trying. The
				// record itself has to exist regardless, because routing a reply reads it.
				badgeEmoji = "";
				badgeChosen = false;
				writeSessionRecord(ctx);
			},
		);
		if (!claimed.ok) {
			pi.logger.warn("notify-telegram: badge claim unavailable at startup, retrying on the heartbeat");
		}
		if (left.size > 0) {
			const names = (task: Task): boolean =>
				[
					task.conductor,
					...task.led,
					...task.members.map((member) => member.session),
					...task.candidates.map((candidate) => candidate.session),
					...task.register.map((entry) => entry.author),
				].some((id) => left.has(id));
			for (const task of listTasks(TASKS_DIR)) {
				if (!names(task)) continue;
				// The listing came before the lock, so another process may have taken the task meanwhile.
				await updateTask(TASKS_DIR, task.slug, (current) => ({
					task: names(current)
						? {
								...current,
								conductor: left.has(current.conductor) ? sessionId : current.conductor,
								members: current.members.map((m) => (left.has(m.session) ? { ...m, session: sessionId } : m)),
								candidates: current.candidates.map((c) => (left.has(c.session) ? { ...c, session: sessionId } : c)),
								led: rename(current.led),
								register: current.register.map((e) => (left.has(e.author) ? { ...e, author: sessionId } : e)),
								followed: left.has(current.followed) ? sessionId : current.followed,
								overlaps: current.overlaps.map((o) => ({ ...o, pair: rename(o.pair.split(" ")).sort().join(" ") })),
								deadWaits: current.deadWaits.map((key) => rename(key.split(" ")).join(" ")),
								finished: current.finished.map((key) => rename(key.split(" ")).join(" ")),
							}
						: null,
					result: null,
				}));
			}
			// Read first without the lock, so a move that held no lease costs no lock round.
			if (moveSessions(parseLeases(readJsonFile(join(STATE_DIR, "leases.json"))), left, sessionId) !== null) {
				await changeLeases(STATE_DIR, (state) => ({ state: moveSessions(state, left, sessionId), result: null }));
			}
		}
		retireLeftRecords();
	}

	pi.on("input", async (event, ctx) => {
		queuedTrigger = "user";
		turnTrigger = "user";
		// What the user typed at the terminal is what the turn answers now, and it has no Telegram message.
		if (event.source !== "extension") answering = null;
		clearPaneState();
		parkedWaits = [];
		turnSummary = null;
		chainHop = 0;
		statusBlockUsed = false;
		recoveryTurn = false;
		retireQuestions(ctx, "Answered at the terminal.", closedKeyboard("Answered at the terminal"));
	});

	// The agent loop is the only truthful "working" signal: `input` also fires for
	// submissions that never start a turn, which left the typing status stuck on.
	pi.on("agent_start", async (_event, ctx) => {
		clearPaneState();
		parkedWaits = [];
		if (sessionCtx !== null) await followSession(ctx);
		// omp also starts the loop to continue a turn, as after a held stop, and that turn keeps its trigger.
		turnTrigger = queuedTrigger ?? (waitingOnJob ? "job" : turnTrigger);
		queuedTrigger = null;
		writePrivateJson(join(STATE_DIR, "turn-triggers"), `${sessionId}.json`, { trigger: turnTrigger, at: Date.now() });
		turnActive = true;
		waitingOnJob = false;
		statusBlockUsed = false;
		// A turn started by a lease, a PR watch or another session leaves the user's open question standing.
		retireCloseOffer("Superseded");
		approvalWaiting = false;
		typingSentAt = 0;
		draftText = "";
		draftDirty = false;
		currentTool = "";
		askStream = null;
		askPreview = "";
		turnStartingModel = ctx.model === undefined ? "unavailable" : `${ctx.model.provider}/${ctx.model.id}`;
		turnTools = 0;
		turnUsageByModel.clear();
		turnStartedAt = Date.now();
		turnEndedAt = 0;
		noticedKinds.clear();
		// The note describes the turn that hit the trouble, so a fresh turn starts clean.
		turnHealth = "";
		noteState();
	});

	pi.on("turn_start", async () => {
		stepRunning = true;
	});

	// omp starts the next step at once, so the leads held through this one leave now rather than on the next tick.
	pi.on("turn_end", async () => {
		stepRunning = false;
		drainPending();
	});

	pi.on("agent_end", async (event, ctx) => {
		turnActive = false;
		waitingOnJob = event.awaitingAsyncWork === true;
		stepRunning = false;
		replyOwedAt = 0;
		turnEndedAt = Date.now();
		approvalWaiting = false;
		draftText = "";
		draftDirty = false;
		currentTool = "";
		askStream = null;
		askPreview = "";
		noteState();
		// omp titles a session during its first turn, after a badge may already have been chosen.
		await syncSessionName(ctx, "");
		// omp stops a turn that waits on a background job without `session_stop`, yet the turn has ended for the user.
		if (event.awaitingAsyncWork === true) await endTurn(ctx, true);
	});

	pi.on("message_update", async (event) => {
		// The host types these payloads, but the runtime guards stay: harnesses and
		// older hosts may fire sparse events.
		const message: unknown = event.message;
		if (message === null || typeof message !== "object") return;
		if (!("role" in message) || message.role !== "assistant") return;
		if (!("content" in message) || !Array.isArray(message.content)) return;
		let text = "";
		for (const block of message.content) {
			if (block === null || typeof block !== "object" || !("type" in block)) continue;
			if (block.type !== "text" || !("text" in block) || typeof block.text !== "string") continue;
			text = text.length === 0 ? block.text : `${text}\n\n${block.text}`;
		}
		draftText = text;
		draftDirty = true;
		trackAskStream((event as { assistantMessageEvent?: unknown }).assistantMessageEvent, message.content);
	});

	/** Follows a streaming ask tool call so the draft can preview the questions, header first. */
	function trackAskStream(streamEvent: unknown, content: unknown[]): void {
		if (streamEvent === null || typeof streamEvent !== "object") return;
		const ev = streamEvent as { type?: unknown; contentIndex?: unknown; delta?: unknown };
		if (typeof ev.contentIndex !== "number") return;
		if (ev.type === "toolcall_start") {
			// The tool name often lands with the first delta, so the check waits until then.
			askStream = { index: ev.contentIndex, buffer: "" };
			return;
		}
		if (askStream === null || askStream.index !== ev.contentIndex) return;
		if (ev.type === "toolcall_end") {
			askStream = null;
			askPreview = "";
			return;
		}
		if (ev.type !== "toolcall_delta" || typeof ev.delta !== "string") return;
		askStream.buffer += ev.delta;
		const block: unknown = content[askStream.index];
		const name =
			block !== null && typeof block === "object" && "name" in block ? (block as { name?: unknown }).name : undefined;
		if (name !== "ask") {
			// Some other tool's call: stop following it once the name is known.
			if (typeof name === "string") askStream = null;
			return;
		}
		const questions = extractQuestionPreviews(askStream.buffer);
		// The draft this rides in already opens with the session head, badge included.
		const blocks: string[] = ["\u{1F534} Input needed (the question is still being written)"];
		if (questions.length === 1) blocks.push(questions[0] ?? "");
		else if (questions.length > 1) blocks.push(questions.map((q, i) => `${i + 1}. ${q}`).join("\n\n"));
		askPreview = blocks.join("\n\n");
		draftDirty = true;
	}

	pi.on("message_end", async (event, ctx) => {
		const message: unknown = event.message;
		if (message === null || typeof message !== "object") return;
		if (!("role" in message) || message.role !== "assistant") return;
		if (sessionCtx !== null) {
			// The user's message was saved before the model answered it, and omp moves a process that does not
			// hold the session's lease on that save, so the id still reported here is this process's own.
			leasedId = ctx.sessionManager.getSessionId();
			await followSession(ctx);
		}
		if (!("usage" in message)) return;
		const usage: unknown = message.usage;
		if (usage === null || typeof usage !== "object") return;
		const input = "input" in usage && typeof usage.input === "number" ? usage.input : 0;
		const output = "output" in usage && typeof usage.output === "number" ? usage.output : 0;
		const cost =
			"cost" in usage &&
			usage.cost !== null &&
			typeof usage.cost === "object" &&
			"total" in usage.cost &&
			typeof usage.cost.total === "number"
				? usage.cost.total
				: 0;
		if (input === 0 && output === 0 && cost === 0) return;
		const model =
			"provider" in message &&
			typeof message.provider === "string" &&
			"model" in message &&
			typeof message.model === "string"
				? `${message.provider}/${message.model}`
				: turnStartingModel;
		const recorded = turnUsageByModel.get(model);
		if (recorded === undefined) {
			turnUsageByModel.set(model, { input, output, cost });
			return;
		}
		recorded.input += input;
		recorded.output += output;
		recorded.cost += cost;
	});

	/**
	 * Admits a heavy bash command under a resource lease. A granted command first takes its lease, which fails and
	 * runs nothing when approval or scheduling delayed it past the grant's expiry. It then runs as a group in the
	 * session's own shell with the lease holder on fd 9, so the holder lives exactly as long as the command and the
	 * shell keeps its state. A refused one runs nothing, and the poller's grant wakes the session later.
	 *
	 * With the extension disabled for want of a config, no poller runs, so nothing could ever grant a queued command
	 * or reclaim a dead holder, and heavy commands run unleased.
	 */
	pi.on("tool_call", async (event, ctx) => {
		const cfg = config;
		if (cfg === null) return undefined;
		const input = event.input as Record<string, unknown>;
		// An agent that runs a rewritten command again from its transcript gets its plain command leased afresh, or
		// run as it is when it is light, since the written-out take of a lease it does not hold would refuse to run it.
		const command = typeof input.command === "string" ? unwrapLeased(input.command, LEASE_MODULE, STATE_DIR) : null;
		if (event.toolName !== "bash" || command === null) return undefined;
		if (!isHeavy(command)) return command === input.command ? undefined : { input: { ...input, command } };
		const cwd = typeof input.cwd === "string" ? resolve(ctx.cwd, input.cwd) : ctx.cwd;
		const { points, marked } = readTally("resources");
		const leaseCtx = {
			rank: byPriority(points, marked, () => 0),
			machine: readMachine(),
			policy: cfg.leases,
			now: Date.now(),
		};
		const ask = { session: sessionId, id: `l-${randomUUID().replaceAll("-", "").slice(0, 12)}`, command, cwd };
		mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
		const outcome = await changeLeases(STATE_DIR, (state) => {
			const admitted = admitLease(state, ask, leaseCtx);
			return { state: admitted.state, result: admitted.outcome };
		});
		if (outcome.kind === "grant") {
			return { input: { ...input, command: wrapLeased(command, outcome.id, LEASE_MODULE, STATE_DIR) } };
		}
		const waits = [
			...outcome.blockers,
			...(outcome.ahead.length > 0
				? [`${outcome.ahead.map((id) => titleOf(id)).join(", ")} rank ahead in the resource vote and wait too`]
				: []),
		];
		return {
			block: true,
			reason: `Queued as resource lease ${outcome.id}, so nothing ran. Heavy commands share the machine and start in the order of the sessions' resource vote. Waiting because ${waits.join(", and ")}. A grant wakes this session with an update naming the lease and reserves the slot for its next heavy command, so do other work meanwhile or end the turn instead of retrying.`,
		};
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		if (sessionCtx !== null) await followSession(ctx);
		turnTools += 1;
		const intent = typeof event.intent === "string" && event.intent.length > 0 ? `: ${event.intent}` : "";
		currentTool = clip(`${typeof event.toolName === "string" ? event.toolName : "tool"}${intent}`, 80);
		draftDirty = true;
		noteState();
	});

	/**
	 * A session's own pull requests are watched without asking: the one a `gh pr create` printed, and one opened later
	 * for a branch whose push printed GitHub's link to open it.
	 */
	pi.on("tool_result", async (event) => {
		if (!turnActive && waitingOnJob && queuedTrigger === null) queuedTrigger = "job";
		if (config === null || event.toolName !== "bash") return undefined;
		const output = event.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
		const command = String(event.input.command);
		if (/\bgh\s+pr\s+create\b/u.test(command)) {
			for (const [url] of output.matchAll(PR_LINK_IN_TEXT)) ensureWatch(sessionId, url, true);
		}
		const pushed = [...output.matchAll(PUSHED_BRANCH_LINK)].map(([, owner, name, branch]) => ({
			owner: owner as string,
			name: name as string,
			branch: branch as string,
		}));
		if (pushed.length > 0) recordPushes(sessionId, pushed);
		return undefined;
	});

	pi.on("tool_execution_end", async () => {
		currentTool = "";
		draftDirty = true;
		noteState();
	});

	pi.on("auto_retry_start", async (event) => {
		if (typeof event.attempt !== "number" || event.attempt < 2) return;
		healthNote(`retrying (${event.attempt}/${event.maxAttempts})`);
	});

	pi.on("retry_fallback_applied", async (event) => {
		healthNote(`fell back to ${event.to}`);
	});

	pi.on("retry_fallback_succeeded", async (event) => {
		healthNote(`recovered on ${event.model}`);
	});

	pi.on("auto_compaction_start", async (event, ctx) => {
		activeCompaction = { trigger: event.reason, action: event.action };
		transparencyNotice(
			"compaction",
			`Context is being compacted (${event.reason}), the turn may pause briefly. Action: ${event.action}.`,
			ctx,
		);
	});

	pi.on("auto_compaction_end", async (event, ctx) => {
		const compaction = activeCompaction;
		activeCompaction = null;
		if (compaction === null || event.skipped === true || event.willRetry === true) return;
		let failure = "aborted";
		if (event.aborted !== true) {
			if (typeof event.errorMessage !== "string") return;
			failure = clip(event.errorMessage, PREVIEW_MAX);
		}
		const action = typeof event.action === "string" ? event.action : compaction.action;
		transparencyNotice(
			"compaction-fail",
			`Context compaction failed.\nTrigger: ${compaction.trigger}\nAction: ${action}\nFailure: ${failure}`,
			ctx,
		);
	});

	pi.on("session_stop", async (_event, ctx) => {
		const verdict = await endTurn(ctx, false);
		const conducted = listTasks(TASKS_DIR).find((task) => task.conductor === sessionId);
		if (verdict === undefined && conducted?.closing === true)
			closeAfter = { mono: performance.now(), wall: Date.now() };
		return verdict;
	});

	/**
	 * Closes a conductor between turns once its last member left and its notice reached Telegram or
	 * the wait for it runs out. A session that joined meanwhile cleared the task's closing, which keeps it open.
	 */
	function closeWhenNoticed(): void {
		if (closeAfter === null || closing || turnActive) return;
		if (lastNotifiedAt < closeAfter.wall && performance.now() - closeAfter.mono < CLOSE_NOTICE_WAIT_MS) return;
		closeAfter = null;
		const conducted = listTasks(TASKS_DIR).find((task) => task.conductor === sessionId);
		if (conducted?.closing !== true) return;
		closing = true;
		detach(() => closeSessionFromTelegram(undefined), "conductor close");
	}

	/**
	 * Takes `session` out of every task it is a member of and tells each conductor why. The last member leaving
	 * asks a live conductor for its closing notice, and leaves the task of a conductor that is down dormant.
	 */
	async function leaveTasks(session: string, why: string): Promise<void> {
		const title = titleOf(session);
		for (const listed of listTasks(TASKS_DIR)) {
			if (!listed.members.some((member) => member.session === session)) continue;
			const left = await updateTask(TASKS_DIR, listed.slug, (task) => {
				const members = task.members.filter((member) => member.session !== session);
				if (members.length === task.members.length) return { task: null, result: null };
				const last = members.length === 0;
				const heard = isLiveSession(task.conductor);
				const state = last && !heard ? ("dormant" as const) : task.state;
				return {
					task: {
						...task,
						members,
						state,
						closing: last ? heard : task.closing,
						// The leaving author's open claims are free again, and its decisions stand.
						register: task.register.map((e) =>
							e.author === session && e.kind === "claim" && (e.status === "proposed" || e.status === "accepted")
								? { ...e, status: "abandoned" as const, decidedAt: Date.now() }
								: e,
						),
					},
					result: { task, last, heard },
				};
			});
			if (left === null || (left.last && !left.heard)) continue;
			sendLead(
				left.task,
				left.last
					? `${title} ${why}, so the task has no member left. End this turn with your closing notice through notify_status, and this session then closes and the task turns dormant.`
					: `${title} ${why} and left the task.`,
			);
		}
	}

	/** Members that neither a session record nor an open crash card can bring back leave their tasks. */
	async function sweepMembers(): Promise<void> {
		const members = new Set(listTasks(TASKS_DIR).flatMap((task) => task.members.map((member) => member.session)));
		for (const session of members) {
			const crash = readCrash(session);
			if (readSessionRecord(session, true) !== null || (crash !== null && !crash.dismissed)) continue;
			await leaveTasks(session, "can no longer be restored");
		}
	}

	/** The pane state a turn end leaves, red asking for action, orange or a choice or a question asking for a reply. */
	function endTurnPaneState(
		urgency: "green" | "orange" | "red" | null,
		offersChoice: boolean,
		asksReply: boolean,
		waitsOnJob: boolean,
		waitsUpstream: boolean,
	): PaneState {
		if (urgency === "red") return "urgent";
		if (urgency === "orange") return "reply";
		if (offersChoice || asksReply) return "reply";
		if (waitsOnJob) return "sleeping";
		return waitsUpstream ? "upstream" : "done";
	}

	/** Queues the final report before allowing a machine shutdown. */
	async function endTurn(ctx: ExtensionContext, waitsOnJob: boolean) {
		const verdict = await reportTurn(ctx, waitsOnJob);
		if (verdict === undefined) windDown(ctx, true);
		return verdict;
	}

	/**
	 * Delivers a turn-end status as a new message, or as a silent edit of the last one when `edits` names it, and
	 * records it as the status shown unless a later turn end replaced it.
	 */
	async function deliverStatus(
		ctx: ExtensionContext,
		title: string,
		body: string,
		shown: ShownStatus,
		edits: number | null,
		current: () => boolean,
		extra: Record<string, unknown>,
		payload?: TurnStatus,
		beforeRecord?: (messageId: number) => void,
	): Promise<TelegramMessage | null> {
		if (config === null) return null;
		const cfg = config;
		const footer = usageFooter();
		if (edits !== null) {
			// The message shows the new status from here, so a settlement still being retried must not reach it.
			settlements.delete(edits);
			settledMessages.delete(edits);
			const edited = await deliverUntilTaken(
				(onRefused) =>
					sendOrEdit(
						cfg,
						"editMessageText",
						{ chat_id: cfg.chatId, message_id: edits, reply_markup: { inline_keyboard: [] }, ...extra },
						withHead(ctx, title, body),
						footer,
						"status",
						payload,
						undefined,
						undefined,
						onRefused,
					),
				() => shownStatus === shown,
			);
			writeSessionRecord(ctx);
			return edited === null ? null : { ...edited, message_id: edits };
		}
		const sent = await deliverUntilTaken(
			(onRefused) => notify(ctx, "status", title, body, extra, footer, payload, beforeRecord, onRefused),
			current,
		);
		if (sent !== null) recordShown(ctx, shown, sent.message_id);
		return sent;
	}

	/** Names the message that shows `shown`, unless a later turn end replaced it. */
	function recordShown(ctx: ExtensionContext, shown: ShownStatus, messageId: number): void {
		if (shownStatus !== shown) return;
		shown.messageId = messageId;
		writeSessionRecord(ctx);
	}

	/**
	 * Reports a finished turn to Telegram. A turn that waits on a background job cannot be held back for a
	 * status and says the session waits on it. Close is offered only on a green end that waits on nothing,
	 * so a session paused on a job, a session, a pull request, a launch card or a question keeps running.
	 */
	async function reportTurn(ctx: ExtensionContext, waitsOnJob: boolean) {
		const night = readJsonFile(join(STATE_DIR, "night.json")) as NightBatch | null;
		if (night?.state === "waiting" && night.sessions.includes(sessionId)) {
			writePrivateJson(join(STATE_DIR, "night-turns"), `${sessionId}.json`, night.id);
			if (config !== null) {
				const cfg = config;
				detach(() => finishNightBatch(cfg), "night turn end");
			}
		}
		waitingOnJob = waitsOnJob;
		parkedWaits = [];
		turnActive = false;
		// Input taken while this turn ran belongs to it, so it does not mark the next one.
		queuedTrigger = null;
		replyOwedAt = 0;
		approvalWaiting = false;
		// A question an earlier turn left open still waits on the user, whatever this turn ends with.
		const open = questionOpen();
		const waits = pendingWaits();
		const lease =
			parseLeases(readJsonFile(join(STATE_DIR, "leases.json"))).queue.find((entry) => entry.session === sessionId) ??
			null;
		if (turnSummary !== null) {
			turnSummary = presentedStatus(turnSummary, waitsOnJob || lease !== null || waits.length > 0);
		}
		// A turn that ends while a background job runs sleeps on it unless it asked for something.
		if (waitsOnJob) {
			const summary = turnSummary;
			const asksReply = open || (summary === null && /\?\s*$/.test(lastAssistantTail(ctx)));
			setPaneState(
				endTurnPaneState(summary?.urgency ?? null, summary?.options !== undefined, asksReply, true, waits.length > 0),
			);
		}
		if (recoveryTurn) {
			recoveryTurn = false;
			// Nothing left to do after a crash is not news. Only a request to continue reaches Telegram.
			if (turnSummary === null || turnSummary.urgency === "green") {
				turnSummary = null;
				answering = null;
				return;
			}
		}
		// Conductors hear of a session at its turn end whether or not turn ends reach Telegram.
		if (turnSummary !== null) {
			const headline = turnSummary.text.replace(/\n[\s\S]*$/u, "").trim();
			detachTurnEnd(() => leadConductors(ctx, headline), "conductor leads");
			detach(() => checkOverlaps(sessionId), "overlap check");
			// A turn that ends asking the user something waits on the user, and its lines are reviewed with the next turn.
			if (turnSummary.urgency === "green" && turnSummary.options === undefined && turnSummary.question === undefined) {
				detach(() => reviewTurn(headline), "focus review");
			}
		}
		if (config === null || !config.notifyOnTurnEnd) {
			answering = null;
			return;
		}
		const quiet = Date.now() - lastLocalInput < config.quietSeconds * 1000;
		/** Decides how this status reaches the user, and takes over as the status shown. */
		const present = (red: boolean, question: string) => {
			const needs: StatusNeeds = {
				red,
				finished: !red && question === "" && !waitsOnJob && lease === null && waits.length === 0 && !open,
				question,
			};
			const previous = shownStatus;
			const news =
				statusIsNews(turnTrigger, needs, previous, open) ||
				listTasks(TASKS_DIR).some((task) => task.conductor === sessionId && task.closing);
			if (!news && open) return { news, edits: null, shown: previous as ShownStatus };
			// A red status no longer reported loses its pin, and one still unsent is given up.
			if (!red && !open && (pinnedMessageId !== null || (previous !== null && previous.messageId === null))) {
				detach(() => unpinRed(ctx), "resolved status unpin");
			}
			const edits = news ? null : (previous as ShownStatus).messageId;
			shownStatus = { ...needs, messageId: edits };
			return { news, edits, shown: shownStatus };
		};

		if (turnSummary !== null) {
			const question =
				turnSummary.question === undefined && turnSummary.options === undefined
					? ""
					: JSON.stringify([turnSummary.question ?? "", (turnSummary.options ?? []).map((option) => option.label)]);
			const { news, edits, shown } = present(turnSummary.urgency === "red", question);
			if (!news && edits === null) {
				lastSummary = clip((turnSummary.text.split("\n")[0] as string).trim(), STATUS_SUMMARY_MAX);
				lastSummaryAt = Date.now();
				const state = endTurnPaneState(
					turnSummary.urgency,
					false,
					open,
					waitsOnJob || lease !== null,
					waits.length > 0,
				);
				setPaneState(state);
				park(state, waits);
				turnSummary = null;
				answering = null;
				writeSessionRecord(ctx);
				return;
			}
			const replyThread = takeThread();
			const heads = {
				green: "\u{1F7E2} Turn finished",
				orange: "\u{1F7E0} Reply wanted",
				red: "\u{1F534} Action required",
			};
			// A green question without choices waits on the reply as surely as a choice does.
			const asksQuestion = turnSummary.options === undefined && turnSummary.question !== undefined;
			const asks = news && (shown.red || question !== "");
			const lines = waitLines(waitsOnJob, lease, waits);
			const recorded =
				lines.length > 0 ? { ...turnSummary, text: [turnSummary.text, ...lines].join("\n\n") } : turnSummary;
			if (!waitsOnJob) {
				const state = endTurnPaneState(
					recorded.urgency,
					recorded.options !== undefined,
					asksQuestion || open,
					lease !== null,
					waits.length > 0,
				);
				setPaneState(state);
				park(state, waits);
			}
			// Only a turn end that asks replaces the open question. One that asks nothing, as after an automatic
			// wake, leaves it standing, its pin up and its unsent message retrying.
			if (asks) {
				detach(() => unpinRed(ctx), "status unpin");
				closeReplyQuestion();
				if (question !== "") askedGeneration = redPinGeneration;
			}
			const pinGeneration = redPinGeneration;
			const superseded = standingQuestion;
			// Once its send ends, the question is open only as the standing or buttonless message it became.
			const sendEnded = (): void => {
				if (askedGeneration === pinGeneration) askedGeneration = null;
			};
			turnSummary = null;
			// The record keeps the headline only: `/status` lists it beside every other session.
			lastSummary = clip(recorded.text.split("\n")[0]?.trim() ?? "", STATUS_SUMMARY_MAX);
			const offersClose =
				recorded.urgency === "green" && !waitsOnJob && lease === null && waits.length === 0 && !asksQuestion && !open;
			lastSummaryAt = Date.now();
			if (recorded.options === undefined) {
				const closeGeneration = closeOfferGeneration;
				const extra: Record<string, unknown> = news ? { ...replyThread, ...urgencyExtras(recorded, quiet) } : {};
				if (offersClose) extra.reply_markup = { inline_keyboard: closeSessionButtons() };
				// With no buttons the question would otherwise vanish, and a plain reply answers it fine.
				const body = recorded.question === undefined ? recorded.text : `${recorded.text}\n\n${recorded.question}`;
				const replyQuestionToken = recorded.question === undefined ? null : ++replyQuestionGeneration;
				const registerReplyQuestion = (messageId: number): void => {
					if (replyQuestionToken === replyQuestionGeneration) replyQuestionMessageId = messageId;
				};
				const work = deliverStatus(
					ctx,
					heads[recorded.urgency],
					body,
					shown,
					edits,
					() => pinGeneration === redPinGeneration,
					extra,
					recorded,
					replyQuestionToken === null ? undefined : registerReplyQuestion,
				).then((sent) => {
					sendEnded();
					const messageId = isTelegramMessageId(sent?.message_id) ? sent.message_id : null;
					if (offersClose) {
						if (closeGeneration === closeOfferGeneration && !turnActive && !closing) {
							closeOfferMessageId = messageId;
							writeSessionRecord(ctx);
						} else if (messageId !== null) {
							detach(() => settleKeyboard(messageId, closedKeyboard("Superseded")), "late close-offer retire");
						}
					}
					// A buttonless question replaces a standing one only once it shows.
					const replaces =
						asks && sent !== null && pinGeneration === redPinGeneration && standingQuestion === superseded;
					if (replaces && superseded !== null) {
						standingQuestion = null;
						writeSessionRecord(ctx);
						detach(
							() =>
								settleQuestionMessage(
									superseded.messageId,
									superseded.head,
									"Superseded by a newer question.",
									closedKeyboard("Superseded"),
								),
							"superseded standing question close",
						);
					}
					if (recorded.urgency === "red" && news) return pinRed(ctx, sent, pinGeneration);
					return undefined;
				});
				detachTurnEnd(() => work, "turn-end notice");
				return;
			}
			detachTurnEnd(
				() =>
					sendStandingQuestion(ctx, heads[recorded.urgency], recorded, quiet, pinGeneration, replyThread, usageFooter())
						.then(() => {
							const delivered = standingQuestion?.messageId;
							if (typeof delivered === "number") recordShown(ctx, shown, delivered);
						})
						.finally(sendEnded),
				"turn-end question",
			);
			return;
		}

		if (!statusBlockUsed && !waitsOnJob && activeShutdownPlan() === null) {
			statusBlockUsed = true;
			if (pendingAsk === null && /\?\s*$/.test(lastAssistantTail(ctx))) {
				return { decision: "block" as const, reason: QUESTION_STOP_REASON };
			}
			return {
				decision: "block" as const,
				reason:
					'Before finishing, call notify_status with a one-or-two-sentence summary when no choice is attached, never naming this session by its code, tag or badge, and an urgency (green done, orange reply wanted, red blocked), plus, on green, an effect that fits how the turn went and `remaining`, the list of every piece of work left that this session would do itself, such as the next plan phase, a stacked pull request or a follow-up the turn named, each written as its own next action beginning with `Agent` in at most 60 characters. On a turn end that waits on nothing each entry becomes one button that starts it in this session, and `[]` says nothing at all remains, the only case in which Telegram offers to close the session. An entry naming any session or the user is refused: work another session or an upstream owns is a wait recorded with session_graph or pr_watch, and what the user does is a question or a red status. Be proactive about next steps: name the concrete ones when they exist. Never invent a next step just to have one to offer. When you believe the work is complete, weigh the follow-ups that fit what the turn was. After a bug fix, offer to hunt for surviving bugs of the same family, to complete the test coverage around the fix, and to run mutation testing to grade that coverage. After a feature, offer the related feature that naturally follows once this one is committed, a switch to a cleaner abstraction you found (a trait, generics, a blanket impl) before committing, a pass hunting for cleaner code, criterion benchmarks, or a strict review of the change as the repository\'s maintainer would run it. If any user action is wanted, also set question and 2 to 6 options drawn from those real next steps. Every option is an object with a short label naming the action and a one-line description saying what choosing it does or costs: a button is all a phone shows, so an option with no description is refused and nothing is recorded. Labels and descriptions name who acts, as in "Agent will rebase the branch" or "User will review the diff" with the user\'s name in place of User when it is known, and never I, me, you, your, we or us, because a tapped button starts the next turn as the user\'s own words and a pronoun there could mean either side, so such an option is refused too. The notification must be answerable from a phone without terminal context. Never use only a phase number or letter, such as `Start Phase 7`. The buttons start the next turn, and the most likely choice goes first. Omit them when there is genuinely nothing to ask. The next steps are held to the same standard as the work: the option that finishes the work properly belongs in the list and carries `recommended`, effort is never a reason to demote it, and any option that leaves a known defect standing says so in its own description and is marked `lukewarm` or `discouraged`.',
			};
		}

		const tail = lastAssistantTail(ctx);
		const wantsReply = /\?\s*$/.test(tail);
		if (!waitsOnJob) {
			const state = endTurnPaneState(null, false, wantsReply || open, lease !== null, waits.length > 0);
			setPaneState(state);
			park(state, waits);
		}
		const { news, edits, shown } = present(false, wantsReply ? tail : "");
		if (!news && edits === null) {
			answering = null;
			return;
		}
		const replyThread = takeThread();
		const title = wantsReply ? "\u{1F7E0} Reply wanted" : "\u{1F7E2} Turn finished";
		const tailBody =
			tail.length === 0
				? "Awaiting your next instruction."
				: tail.length <= 600
					? tail
					: wantsReply
						? `...${clipEnd(tail, 600)}`
						: `${clip(tail, 600)}...`;
		const lines = waitLines(waitsOnJob, lease, waits);
		const body = [tailBody, ...lines].join("\n\n");
		const generation = redPinGeneration;
		detachTurnEnd(
			() =>
				deliverStatus(
					ctx,
					title,
					body,
					shown,
					edits,
					() => generation === redPinGeneration,
					news ? { ...replyThread, ...(quiet ? { disable_notification: true } : {}) } : {},
				),
			"turn-end notice",
		);
	}

	pi.on("tool_approval_requested", async (event, ctx) => {
		approvalWaiting = true;
		noteState();
		if (config === null) return;
		const tool = event.toolName;
		const notice: ApprovalNotice = {
			toolCallId: event.toolCallId,
			toolName: tool,
			messageId: null,
			resolution: null,
		};
		approvalNotice = notice;
		const reply = { ...thread() };
		const work = notify(ctx, "approval", "\u{1F534} Approval needed", `${tool} is waiting for approval.`, reply).then(
			(sent) => {
				notice.messageId = typeof sent?.message_id === "number" ? sent.message_id : null;
				if (notice.messageId === null && notice.resolution !== null && approvalNotice === notice) {
					approvalNotice = null;
					return;
				}
				finishApprovalNotice(ctx, notice);
			},
		);
		detach(() => work, "approval notice");
	});

	pi.on("tool_approval_resolved", async (event, ctx) => {
		approvalWaiting = false;
		noteState();
		const notice = approvalNotice;
		if (notice === null || notice.toolCallId !== event.toolCallId) return;
		notice.resolution = { approved: event.approved, reason: event.reason?.trim() ?? "" };
		finishApprovalNotice(ctx, notice);
	});

	pi.on("credential_disabled", async (event, ctx) => {
		if (config === null) return;
		const provider =
			event !== null && typeof event === "object" && "provider" in event && typeof event.provider === "string"
				? event.provider
				: "unavailable";
		detach(() => sessionNotice(ctx, `Credential disabled for ${provider}.`), "credential notice");
	});

	pi.on("session_shutdown", async () => {
		// omp allows this handler two seconds, so nothing in it may wait out a Telegram throttle.
		clearPaneState();
		lifetime.abort();
		// systemd says `stopping` once a reboot or poweroff is queued.
		if (sessionCtx !== null && (await run("systemctl", ["is-system-running"], 1_000)).stdout === "stopping") {
			systemShutdownAt = Date.now();
		}
		// A restart wave marked the kill it is about to send, so its resume adopts what this shutdown would retire.
		const marker = readJsonFile(join(RESTART_MARKER_DIR, `${sessionId}.json`)) as { at?: unknown } | null;
		const restartMarked =
			marker !== null && typeof marker.at === "number" && Date.now() - marker.at < RESTART_MARKER_MS;
		if (restartMarked) removeStatePath(RESTART_MARKER_DIR, `${sessionId}.json`);
		const keepForRestore = systemShutdownAt > 0 || restartMarked;
		const queuedRedos = await closeReactionRouteForShutdown(keepForRestore);
		if (queuedRedos > 0) {
			await serviceNotice("Grade kept, but this session ended before its queued redo could reach the agent.", false);
		}
		unsubscribeInput?.();
		unsubscribeInput = null;
		if (!keepForRestore) retireCloseOffer("Session closed");
		const ask = pendingAsk;
		if (ask !== null) {
			pendingAsk = null;
			const messageId = ask.messageId;
			ask.messageId = null;
			if (config !== null) {
				detach(
					() => settleAskMessage(ask, messageId, "This question is no longer active.", "Session closed"),
					"pending-question close",
				);
			}
		}
		// A restore after the reboot or a restart adopts the standing question and the red pin, and a dismiss retires them.
		const standing = keepForRestore ? null : standingQuestion;
		if (standing !== null) {
			standingQuestion = null;
			if (sessionCtx !== null) writeSessionRecord(sessionCtx);
			if (config !== null) {
				detach(
					() =>
						settleQuestionMessage(
							standing.messageId,
							standing.head,
							"**Session closed.**",
							closedKeyboard("Session closed"),
						),
					"standing-question close",
				);
			}
		}
		const closingCtx = sessionCtx;
		if (closingCtx !== null && !keepForRestore) detach(() => unpinRed(closingCtx), "shutdown unpin");
		await Promise.allSettled(redPinOperations);
		if (!keepForRestore) closeReplyQuestion();
		sessionAlive = false;
		// A process that only waited on an id another process holds owns no ballot under it.
		if (registered && !keepForRestore) {
			removeStatePath(BALLOT_DIR, `${sessionId}.json`);
			// Closed by hand, a conductor leaves its task dormant until `/conduct` resumes it.
			const conducted = listTasks(TASKS_DIR).find((task) => task.conductor === sessionId);
			if (conducted !== undefined) {
				await updateTask(TASKS_DIR, conducted.slug, (current) => ({
					task: current.conductor === sessionId ? { ...current, state: "dormant", closing: false } : null,
					result: null,
				}));
			}
			// The close itself answers this session's open completion cards.
			for (const listed of listTasks(TASKS_DIR)) {
				const cards = listed.findings.filter(
					(f): f is Finding & { messageId: number } =>
						f.kind === "completed" &&
						(f.state === "open" || f.state === "told") &&
						f.messageId !== null &&
						f.sessions.includes(sessionId),
				);
				if (cards.length === 0) continue;
				await updateTask(TASKS_DIR, listed.slug, (task) => ({
					task: {
						...task,
						findings: task.findings.map((f) =>
							cards.some((card) => card.id === f.id) ? { ...f, state: "resolved" as const } : f,
						),
					},
					result: null,
				}));
				for (const { messageId } of cards) {
					if (messageId === closeTapMessageId) continue;
					detach(() => settleKeyboard(messageId, closedKeyboard("Session closed")), "completion card settle");
				}
			}
			await leaveTasks(sessionId, "was closed");
		}
		if (sessionCtx !== null) writeSessionRecord(sessionCtx);
		retireLeftRecords();
		// No poller tick follows the last omp's exit, so the scope its shell keeps is given back its defaults here.
		const ownUnit = cgroupOf(process.pid)?.unit;
		if (registered && ownUnit !== undefined) {
			// The marker is read after the pass in flight, which records a weight before writing it.
			if (priorityWork !== null) await Promise.race([priorityWork.catch(() => undefined), sleepMs(500)]);
			if (existsSync(join(WEIGHTED_SCOPES_DIR, ownUnit))) {
				await run("systemctl", ["--user", "set-property", "--runtime", ownUnit, "CPUWeight="], 1_000);
			}
		}
		releaseLock();
		// Handing the board on rather than leaving the next owner to wait out a stale claim.
		releaseLock(DASHBOARD_LOCK_FILE);
	});
}
