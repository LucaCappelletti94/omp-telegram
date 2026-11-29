// Release checks against real git repositories in a temporary directory; touches no network.

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	applyRelease,
	inspectClone,
	newestRelease,
	ompFloorOf,
	ompVersionOf,
	releaseCardText,
	releaseUrl,
} from "../update.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};

// The machine's own git settings, such as commit signing, stay out of the repositories built here.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = "Release Suite";
process.env.GIT_AUTHOR_EMAIL = "release@example.invalid";
process.env.GIT_COMMITTER_NAME = "Release Suite";
process.env.GIT_COMMITTER_EMAIL = "release@example.invalid";

const root = mkdtempSync(join(tmpdir(), "update-suite-"));
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const execFileAsync = promisify(execFile);
/** The installed omp the runner reports, null for an omp that does not answer. */
let installedOmp = "omp/19.3.0";
const run = async (command, args) => {
	if (command === "omp") {
		return installedOmp === null
			? { ok: false, stdout: "", stderr: "omp: not found" }
			: { ok: true, stdout: installedOmp, stderr: "" };
	}
	try {
		const { stdout } = await execFileAsync(command, args, { encoding: "utf8" });
		return { ok: true, stdout: stdout.trim(), stderr: "" };
	} catch (error) {
		return {
			ok: false,
			stdout: String(error.stdout ?? "").trim(),
			stderr: String(error.stderr ?? error.message).trim(),
		};
	}
};

let counter = 0;
/** A publisher repository pushing to a bare origin, with `v0.1.0` released and the given clone made from it. */
const world = () => {
	counter += 1;
	const base = join(root, `world-${counter}`);
	const origin = `${base}/origin.git`;
	const publisher = `${base}/publisher`;
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["init", "-q", "-b", "main", publisher]);
	git(publisher, "remote", "add", "origin", origin);
	const commit = (file, text, subject) => {
		writeFileSync(join(publisher, file), text);
		git(publisher, "add", file);
		git(publisher, "commit", "-q", "-m", subject);
	};
	const release = (tag) => {
		git(publisher, "tag", tag);
		git(publisher, "push", "-q", "origin", "main", tag);
	};
	commit("package.json", JSON.stringify({ engines: { omp: ">=18.18.3" } }), "Start");
	commit("setup.mjs", "// setup\n", "Add setup");
	release("v0.1.0");
	const clone = `${base}/clone`;
	execFileSync("git", ["clone", "-q", origin, clone]);
	return { base, origin, publisher, clone, commit, release };
};

heading("release names and versions");
{
	const listed = [
		"a1\trefs/tags/v0.9.0",
		"a2\trefs/tags/v0.10.0",
		"a3\trefs/tags/v1.0.0-rc1",
		"a4\trefs/tags/nightly",
		"a5\trefs/tags/v0.2.0",
	].join("\n");
	check("the newest release is the highest version, compared by number", newestRelease(listed) === "v0.10.0");
	check("a listing with no vX.Y.Z tag has no release", newestRelease("a1\trefs/tags/nightly\n") === null);
	check(
		"omp's version output reads as its three numbers",
		JSON.stringify(ompVersionOf("omp/19.3.0")) === "[19,3,0]" && ompVersionOf("command not found") === null,
	);
	const floor = ompFloorOf(JSON.stringify({ engines: { omp: ">=18.18.3" } }));
	check("engines.omp gives the minimum omp", floor.ok && JSON.stringify(floor.floor) === "[18,18,3]");
	const none = ompFloorOf(JSON.stringify({ engines: { node: ">=23" } }));
	check("a package without engines.omp has no minimum", none.ok && none.floor === null);
	const caret = ompFloorOf(JSON.stringify({ engines: { omp: "^18" } }));
	check("an engines.omp range other than >=X.Y.Z is refused by name", !caret.ok && caret.reason.includes("^18"));
	check("a package.json that does not parse is refused", !ompFloorOf("{").ok);
	check(
		"a GitHub origin links its release page, in https and ssh form",
		releaseUrl("https://github.com/someone/omp-telegram.git", "v0.2.0") ===
			"https://github.com/someone/omp-telegram/releases/tag/v0.2.0" &&
			releaseUrl("git@github.com:someone/omp-telegram.git", "v0.2.0") ===
				"https://github.com/someone/omp-telegram/releases/tag/v0.2.0" &&
			releaseUrl("https://github.com/someone/omp-telegram", "v0.2.0") ===
				"https://github.com/someone/omp-telegram/releases/tag/v0.2.0",
	);
	check("an origin elsewhere has no release link", releaseUrl("/srv/git/omp-telegram.git", "v0.2.0") === null);
}

heading("a clone's place against the newest release");
{
	const plain = mkdtempSync(join(root, "plain-"));
	const notClone = await inspectClone(plain, run);
	check("a folder that is not a git clone is unavailable", notClone.kind === "unavailable");

	const unreleased = world();
	git(unreleased.publisher, "push", "-q", "origin", "--delete", "v0.1.0");
	const noRelease = await inspectClone(unreleased.clone, run);
	check(
		"an origin without a release tag is unavailable and says so",
		noRelease.kind === "unavailable" && noRelease.reason.includes("no release"),
	);

	const gone = world();
	git(gone.clone, "remote", "set-url", "origin", join(gone.base, "missing.git"));
	const unreachable = await inspectClone(gone.clone, run);
	check("an origin that does not answer is unavailable", unreachable.kind === "unavailable");

	const fresh = world();
	const current = await inspectClone(fresh.clone, run);
	check("a clone at the newest release is current", current.kind === "current" && current.release === "v0.1.0");

	fresh.commit("NOTES.md", "one\n", "Note one");
	fresh.commit("NOTES.md", "two\n", "Note two");
	fresh.release("v0.2.0");
	const behind = await inspectClone(fresh.clone, run);
	check(
		"a clone on main behind the newest release lists the commits it lacks, newest first",
		behind.kind === "behind" &&
			behind.release === "v0.2.0" &&
			behind.at === "v0.1.0" &&
			behind.commits.join("|") === "Note two|Note one" &&
			!behind.detached &&
			!behind.dirty &&
			!behind.setupChanged,
	);
	check(
		"the check fetches the release tag into the clone",
		git(fresh.clone, "rev-parse", "v0.2.0^{commit}") === git(fresh.publisher, "rev-parse", "v0.2.0^{commit}"),
	);

	git(fresh.clone, "checkout", "-q", "--detach", "v0.1.0");
	const detached = await inspectClone(fresh.clone, run);
	check("a detached clone at an older release is behind too", detached.kind === "behind" && detached.detached);

	writeFileSync(join(fresh.clone, "scratch.txt"), "mine\n");
	const untracked = await inspectClone(fresh.clone, run);
	check("an untracked file leaves the clone clean", untracked.kind === "behind" && !untracked.dirty);
	writeFileSync(join(fresh.clone, "setup.mjs"), "// edited\n");
	const edited = await inspectClone(fresh.clone, run);
	check("an edit to a tracked file marks the clone dirty", edited.kind === "behind" && edited.dirty);
	git(fresh.clone, "checkout", "-q", "--", "setup.mjs");

	git(fresh.clone, "checkout", "-q", "-b", "mine", "v0.1.0");
	const branch = await inspectClone(fresh.clone, run);
	check("a clone on a branch other than main is elsewhere", branch.kind === "elsewhere");

	git(fresh.clone, "checkout", "-q", "main");
	writeFileSync(join(fresh.clone, "local.txt"), "local\n");
	git(fresh.clone, "add", "local.txt");
	git(fresh.clone, "commit", "-q", "-m", "Local change");
	const ahead = await inspectClone(fresh.clone, run);
	check("a clone with commits not in the release is elsewhere", ahead.kind === "elsewhere");

	const setup = world();
	setup.commit("setup.mjs", "// setup two\n", "Change setup");
	setup.release("v0.2.0");
	const setupChanged = await inspectClone(setup.clone, run);
	check("a release changing setup.mjs says so", setupChanged.kind === "behind" && setupChanged.setupChanged);
	const notHeld = await inspectClone(setup.clone, run, "v9.9.9");
	check("a release the clone does not hold is unavailable", notHeld.kind === "unavailable");

	const brokenFetch = world();
	brokenFetch.commit("NOTES.md", "one\n", "Note one");
	brokenFetch.release("v0.2.0");
	const failingFetch = async (command, args) =>
		args.includes("fetch") ? { ok: false, stdout: "", stderr: "fetch broke" } : await run(command, args);
	const unfetched = await inspectClone(brokenFetch.clone, failingFetch);
	check(
		"a release that cannot be fetched is unavailable",
		unfetched.kind === "unavailable" && unfetched.reason.includes("fetch broke"),
	);
	git(brokenFetch.clone, "checkout", "-q", "--detach", "HEAD~1");
	const untagged = await inspectClone(brokenFetch.clone, run);
	check(
		"a clone at a commit no release tag reaches names its commit",
		untagged.kind === "behind" && untagged.at === git(brokenFetch.clone, "rev-parse", "HEAD").slice(0, 12),
	);
	git(setup.clone, "remote", "set-url", "origin", "https://github.com/someone/omp-telegram.git");
	const offline = await inspectClone(setup.clone, run, "v0.2.0");
	check(
		"a check given the release reads only the clone and links the release page",
		offline.kind === "behind" && offline.url === "https://github.com/someone/omp-telegram/releases/tag/v0.2.0",
	);
}

heading("moving a clone to a release");
{
	const onMain = world();
	onMain.commit("NOTES.md", "one\n", "Note one");
	onMain.release("v0.2.0");
	await inspectClone(onMain.clone, run);
	const moved = await applyRelease(onMain.clone, run, "v0.2.0");
	check(
		"a clone on main fast-forwards to the release and stays on main",
		moved.ok &&
			!moved.setupChanged &&
			git(onMain.clone, "rev-parse", "HEAD") === git(onMain.clone, "rev-parse", "v0.2.0^{commit}") &&
			git(onMain.clone, "symbolic-ref", "--short", "HEAD") === "main",
	);
	const again = await applyRelease(onMain.clone, run, "v0.2.0");
	check("a clone already at the release is refused as current", !again.ok && again.reason.includes("already"));

	const detached = world();
	detached.commit("setup.mjs", "// setup two\n", "Change setup");
	detached.release("v0.2.0");
	git(detached.clone, "checkout", "-q", "--detach", "v0.1.0");
	await inspectClone(detached.clone, run);
	const checkedOut = await applyRelease(detached.clone, run, "v0.2.0");
	check(
		"a detached clone checks the release out, still detached, and reports a changed setup.mjs",
		checkedOut.ok &&
			checkedOut.setupChanged &&
			git(detached.clone, "rev-parse", "HEAD") === git(detached.clone, "rev-parse", "v0.2.0^{commit}") &&
			git(detached.clone, "rev-parse", "--abbrev-ref", "HEAD") === "HEAD",
	);

	const dirty = world();
	dirty.commit("NOTES.md", "one\n", "Note one");
	dirty.release("v0.2.0");
	await inspectClone(dirty.clone, run);
	const before = git(dirty.clone, "rev-parse", "HEAD");
	writeFileSync(join(dirty.clone, "setup.mjs"), "// edited\n");
	const refusedDirty = await applyRelease(dirty.clone, run, "v0.2.0");
	check(
		"a clone with uncommitted edits is refused and left where it was",
		!refusedDirty.ok && refusedDirty.reason.includes("uncommitted") && git(dirty.clone, "rev-parse", "HEAD") === before,
	);
	git(dirty.clone, "checkout", "-q", "--", "setup.mjs");

	const needsNewer = world();
	needsNewer.commit("package.json", JSON.stringify({ engines: { omp: ">=20.1.0" } }), "Need omp 20.1");
	needsNewer.release("v0.2.0");
	await inspectClone(needsNewer.clone, run);
	const tooOld = await applyRelease(needsNewer.clone, run, "v0.2.0");
	check(
		"a release needing a newer omp is refused, naming the required and installed versions",
		!tooOld.ok &&
			tooOld.reason.includes("20.1.0") &&
			tooOld.reason.includes("19.3.0") &&
			git(needsNewer.clone, "rev-parse", "HEAD") === git(needsNewer.clone, "rev-parse", "v0.1.0^{commit}"),
	);
	installedOmp = null;
	const silent = await applyRelease(needsNewer.clone, run, "v0.2.0");
	check("an omp that does not report its version is refused", !silent.ok && silent.reason.includes("omp --version"));
	installedOmp = "omp/20.1.0";
	const newEnough = await applyRelease(needsNewer.clone, run, "v0.2.0");
	check("an omp at the required version is let through", newEnough.ok);
	installedOmp = "omp/19.3.0";

	const ahead = world();
	ahead.commit("NOTES.md", "one\n", "Note one");
	ahead.release("v0.2.0");
	await inspectClone(ahead.clone, run);
	writeFileSync(join(ahead.clone, "local.txt"), "local\n");
	git(ahead.clone, "add", "local.txt");
	git(ahead.clone, "commit", "-q", "-m", "Local change");
	const refusedAhead = await applyRelease(ahead.clone, run, "v0.2.0");
	check("a clone holding its own commits is refused", !refusedAhead.ok && refusedAhead.reason.includes("main"));
	const refusedMissing = await applyRelease(ahead.clone, run, "v9.9.9");
	check("a release the clone does not hold is refused", !refusedMissing.ok && refusedMissing.reason.includes("v9.9.9"));

	const caret = world();
	caret.commit("package.json", JSON.stringify({ engines: { omp: "^20" } }), "Caret range");
	caret.release("v0.2.0");
	await inspectClone(caret.clone, run);
	const unreadable = await applyRelease(caret.clone, run, "v0.2.0");
	check(
		"a release whose engines.omp cannot be read is refused",
		!unreadable.ok && unreadable.reason.includes("cannot be checked"),
	);

	const collision = world();
	collision.commit("NEW.md", "published\n", "Add a new file");
	collision.release("v0.2.0");
	await inspectClone(collision.clone, run);
	writeFileSync(join(collision.clone, "NEW.md"), "mine\n");
	const collided = await applyRelease(collision.clone, run, "v0.2.0");
	check(
		"a move git refuses, such as over an untracked file the release adds, is reported",
		!collided.ok && collided.reason.includes("git refused"),
	);
}

heading("the release card");
{
	const state = {
		kind: "behind",
		release: "v0.3.0",
		at: "v0.2.0",
		commits: Array.from({ length: 20 }, (_, index) => `Change ${20 - index}`),
		detached: false,
		dirty: false,
		setupChanged: false,
		url: "https://github.com/someone/omp-telegram/releases/tag/v0.3.0",
	};
	const text = releaseCardText(state, "~/github/omp-telegram");
	check(
		"the card names the release, the clone and where it stands",
		text.includes("v0.3.0") && text.includes("~/github/omp-telegram") && text.includes("v0.2.0"),
	);
	check(
		"the card lists fifteen commits and counts the rest",
		text.includes("- Change 20") &&
			text.includes("- Change 6") &&
			!text.includes("- Change 5") &&
			text.includes("5 more"),
	);
	check("the card links the release page", text.includes(state.url));
	check("a clean clone's card raises no refusal", !text.includes("uncommitted"));
	const short = releaseCardText({ ...state, commits: ["Only change"] }, "~/github/omp-telegram");
	check(
		"a card with few commits lists them all and counts nothing more",
		short.includes("- Only change") && !short.includes("more"),
	);
	const dirtyText = releaseCardText({ ...state, dirty: true, url: null }, "~/github/omp-telegram");
	check(
		"a dirty clone's card says Update waits for its uncommitted changes",
		dirtyText.includes("uncommitted") && !dirtyText.includes("http"),
	);
}

rmSync(root, { recursive: true, force: true });
console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILURE(S)`);
process.exit(fails === 0 ? 0 : 1);
