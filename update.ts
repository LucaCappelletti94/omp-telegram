import type { Run } from "./restore.ts";

/** A version as its three numbers, major first. */
export type Version = [number, number, number];

/** How many commit subjects a release card lists before it counts the rest. */
const LISTED_COMMITS = 15;

/** Where a clone stands against the newest release its `origin` publishes. */
export type CloneState =
	| { kind: "unavailable"; reason: string }
	| { kind: "current"; release: string }
	/** On a branch other than `main`, or holding commits the release lacks. */
	| { kind: "elsewhere"; release: string }
	| {
			kind: "behind";
			release: string;
			/** The clone's own position, as `git describe` names it. */
			at: string;
			/** Subjects of the commits the release adds, newest first. */
			commits: string[];
			detached: boolean;
			/** Tracked files carry uncommitted changes. */
			dirty: boolean;
			/** The release changes `setup.mjs`, which writes the boot unit. */
			setupChanged: boolean;
			/** The release page on GitHub, null for an `origin` elsewhere. */
			url: string | null;
	  };

export type MoveResult = { ok: true; setupChanged: boolean } | { ok: false; reason: string };

function versionOfTag(tag: string): Version | null {
	const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(tag);
	return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(left: Version, right: Version): number {
	return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function versionText(version: Version): string {
	return version.join(".");
}

/** The highest `vX.Y.Z` tag in `git ls-remote --tags` output, or null when it lists none. */
export function newestRelease(listing: string): string | null {
	let newest: { tag: string; version: Version } | null = null;
	for (const line of listing.split("\n")) {
		const tag = line.split("\t")[1]?.replace(/^refs\/tags\//u, "") ?? "";
		const version = versionOfTag(tag);
		if (version !== null && (newest === null || compareVersions(version, newest.version) > 0)) {
			newest = { tag, version };
		}
	}
	return newest?.tag ?? null;
}

/** The version `omp --version` prints, such as `omp/19.3.0`. */
export function ompVersionOf(output: string): Version | null {
	const match = /(\d+)\.(\d+)\.(\d+)/u.exec(output);
	return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** The minimum omp a release's `package.json` states in `engines.omp`, null when it states none. */
export function ompFloorOf(manifest: string): { ok: true; floor: Version | null } | { ok: false; reason: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(manifest);
	} catch {
		return { ok: false, reason: "its package.json does not parse" };
	}
	const engines = (parsed as { engines?: { omp?: unknown } } | null)?.engines;
	if (engines?.omp === undefined) return { ok: true, floor: null };
	const range = String(engines.omp);
	const match = /^>=\s*(\d+)\.(\d+)\.(\d+)$/u.exec(range.trim());
	if (match === null) return { ok: false, reason: `its engines.omp range ${range} is not of the form >=X.Y.Z` };
	return { ok: true, floor: [Number(match[1]), Number(match[2]), Number(match[3])] };
}

/** The GitHub release page of `tag` for an `origin` on GitHub, in https or ssh form. */
export function releaseUrl(origin: string, tag: string): string | null {
	const match =
		/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/u.exec(
			origin.trim(),
		);
	return match === null ? null : `https://github.com/${match[1]}/${match[2]}/releases/tag/${tag}`;
}

/**
 * Where the clone at `dir` stands against the newest release of its `origin`. Without `release`, it lists the
 * release tags on `origin` and fetches the newest one, the only write, into `refs/tags`. Given `release`, it reads
 * only the clone, so an Update tap acts on the release its card named.
 */
export async function inspectClone(dir: string, run: Run, release?: string): Promise<CloneState> {
	const git = (...args: string[]) => run("git", ["-C", dir, ...args]);
	const top = await git("rev-parse", "--show-toplevel");
	if (!top.ok) return { kind: "unavailable", reason: `${dir} is not a git clone` };
	let tag = release;
	if (tag === undefined) {
		const listed = await git("ls-remote", "--tags", "--refs", "origin", "v*");
		if (!listed.ok) return { kind: "unavailable", reason: `origin did not answer (${listed.stderr})` };
		const newest = newestRelease(listed.stdout);
		if (newest === null) return { kind: "unavailable", reason: "origin has no release tag" };
		const fetched = await git("fetch", "--quiet", "--no-tags", "origin", `+refs/tags/${newest}:refs/tags/${newest}`);
		if (!fetched.ok) return { kind: "unavailable", reason: `fetching ${newest} failed (${fetched.stderr})` };
		tag = newest;
	}
	const head = await git("rev-parse", "HEAD");
	const target = await git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
	if (!head.ok || !target.ok) return { kind: "unavailable", reason: `the clone does not hold ${tag}` };
	if (head.stdout === target.stdout) return { kind: "current", release: tag };
	const branch = await git("symbolic-ref", "--quiet", "--short", "HEAD");
	if (branch.ok && branch.stdout !== "main") return { kind: "elsewhere", release: tag };
	if (!(await git("merge-base", "--is-ancestor", "HEAD", tag)).ok) return { kind: "elsewhere", release: tag };
	const [status, described, log, setup, origin] = await Promise.all([
		git("status", "--porcelain", "--untracked-files=no"),
		git("describe", "--tags", "--match", "v*", "HEAD"),
		git("log", "--format=%s", `HEAD..${tag}`),
		git("diff", "--name-only", "HEAD", tag, "--", "setup.mjs"),
		git("remote", "get-url", "origin"),
	]);
	return {
		kind: "behind",
		release: tag,
		at: described.ok ? described.stdout : head.stdout.slice(0, 12),
		commits: log.stdout.split("\n").filter((subject) => subject.length > 0),
		detached: !branch.ok,
		dirty: !status.ok || status.stdout.length > 0,
		setupChanged: setup.stdout.length > 0,
		url: releaseUrl(origin.stdout, tag),
	};
}

/**
 * Moves the clone at `dir` to `release` when it is still behind it, clean, and the installed omp meets the release's
 * `engines.omp`. A clone on `main` fast-forwards and a detached one checks the release out. Nothing is reset or stashed.
 */
export async function applyRelease(dir: string, run: Run, release: string): Promise<MoveResult> {
	const state = await inspectClone(dir, run, release);
	if (state.kind === "unavailable") return { ok: false, reason: state.reason };
	if (state.kind === "current") return { ok: false, reason: `the clone is already at ${release}` };
	if (state.kind === "elsewhere") {
		return { ok: false, reason: `the clone is on a branch other than main or holds commits ${release} lacks` };
	}
	if (state.dirty) return { ok: false, reason: "the clone has uncommitted changes to tracked files" };
	const floor = ompFloorOf((await run("git", ["-C", dir, "show", `${release}:package.json`])).stdout);
	if (!floor.ok) return { ok: false, reason: `${release} cannot be checked, because ${floor.reason}` };
	if (floor.floor !== null) {
		const answered = await run("omp", ["--version"]);
		const installed = answered.ok ? ompVersionOf(answered.stdout) : null;
		if (installed === null) return { ok: false, reason: "omp --version did not report a version" };
		if (compareVersions(installed, floor.floor) < 0) {
			return {
				ok: false,
				reason: `${release} needs omp ${versionText(floor.floor)} or newer, and omp ${versionText(installed)} is installed`,
			};
		}
	}
	const moved = state.detached
		? await run("git", ["-C", dir, "checkout", "--quiet", "--detach", `refs/tags/${release}`])
		: await run("git", ["-C", dir, "merge", "--quiet", "--ff-only", `refs/tags/${release}`]);
	if (!moved.ok) return { ok: false, reason: `git refused the move (${moved.stderr})` };
	return { ok: true, setupChanged: state.setupChanged };
}

/** The card offering a release, in the Markdown subset the Telegram renderer reads. */
export function releaseCardText(state: Extract<CloneState, { kind: "behind" }>, place: string): string {
	const listed = state.commits.slice(0, LISTED_COMMITS).map((subject) => `- ${subject}`);
	const rest = state.commits.length - LISTED_COMMITS;
	return [
		`\u{1F195} **omp-telegram ${state.release}** is out. The clone at \`${place}\` is on \`${state.at}\`.`,
		"",
		...listed,
		...(rest > 0 ? [`- and ${rest} more`] : []),
		...(state.url === null ? [] : ["", state.url]),
		...(state.dirty
			? ["", "Update waits until the uncommitted changes to tracked files are committed or discarded."]
			: []),
	].join("\n");
}
