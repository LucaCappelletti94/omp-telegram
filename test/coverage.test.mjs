import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	computePatchCoverage,
	coverageLine,
	coveragePath,
	coverageRunner,
	parseChangedLines,
	parseCodecovTarget,
	parseLcov,
	readCoverageResult,
	readCoverageRunner,
	readCoverageTarget,
	writeCoverageResult,
} from "../coverage.ts";

test("coverage runner prefers Cargo and requires a package coverage script", () => {
	assert.equal(coverageRunner(true, '{"scripts":{"coverage":"npm test"}}'), "cargo");
	assert.equal(coverageRunner(false, '{"scripts":{"coverage":"c8 npm test"}}'), "npm");
	assert.equal(coverageRunner(false, '{"scripts":{"test":"node test.mjs"}}'), null);
	assert.equal(coverageRunner(false, '{"scripts":{"coverage":" "}}'), null);
	assert.equal(coverageRunner(false), null);
});

test("lcov merges duplicate records and normalizes worktree paths", () => {
	const report = parseLcov(
		"SF:/work/src/lib.rs\nDA:2,0\nDA:3,2\nend_of_record\nSF:src/lib.rs\nDA:2,1\nDA:4,0\nend_of_record",
		"/work",
	);
	assert.deepEqual(
		[...report.get("src/lib.rs")],
		[
			[2, true],
			[3, true],
			[4, false],
		],
	);
});
test("diff tracks additions under renamed paths and excludes deleted files", () => {
	const diff =
		"diff --git a/old.rs b/new.rs\nrename from old.rs\nrename to new.rs\n--- a/old.rs\n+++ b/new.rs\n@@ -2,2 +2,3 @@\n-old\n-old\n+one\n+two\n+three\ndiff --git a/gone.rs b/gone.rs\n--- a/gone.rs\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
	assert.deepEqual(
		[...parseChangedLines(diff)].map(([path, lines]) => [path, [...lines]]),
		[["new.rs", [2, 3, 4]]],
	);
	assert.deepEqual(
		computePatchCoverage(parseLcov("SF:new.rs\nDA:2,1\nDA:4,0\nend_of_record"), parseChangedLines(diff)),
		{ patch: 50, covered: 1, coverable: 2, uncovered: ["new.rs:4"] },
	);
});
test("zero coverable changed lines has no patch percentage", () => {
	assert.deepEqual(computePatchCoverage(new Map(), parseChangedLines("--- a/a\n+++ b/a\n@@ -0,0 +1 @@\n+x")), {
		patch: null,
		covered: 0,
		coverable: 0,
		uncovered: [],
	});
});
test("quoted diff paths decode git octal UTF-8", () => {
	assert.deepEqual([...parseChangedLines('+++ "b/\\303\\251 file.rs"\n@@ -0,0 +1 @@\n+x').keys()], ["é file.rs"]);
});
test("quoted diff paths preserve Unicode and Git control escapes", () => {
	const encoded = String.raw`b/é😀\t\n\r\b\f\v\a\"\\file.rs`;
	const decoded = 'é😀\t\n\r\b\f\v\x07"\\file.rs';
	assert.deepEqual(
		[...parseChangedLines(`+++ "${encoded}"\n@@ -0,0 +7 @@\n+x`)].map(([path, lines]) => [path, [...lines]]),
		[[decoded, [7]]],
	);
});

test("target accepts numeric bounds and rejects empty or out-of-range configuration", () => {
	for (const [value, expected] of [
		["0", 0],
		['"100%"', 100],
		["85.25% # minimum", 85.25],
		["101", null],
		["", null],
	]) {
		assert.equal(
			parseCodecovTarget(
				`# comment\ncoverage:\n  status:\n    patch:\n      default:\n        target:${value ? ` ${value}` : ""}\n`,
			),
			expected,
		);
	}
	assert.equal(parseCodecovTarget("coverage:\n  status:\n    project:\n      default:\n        target: 90"), null);
});

test("checkout runner handles absent manifests and Cargo precedence over invalid JSON", () => {
	const directory = mkdtempSync(join(tmpdir(), "coverage-runner-"));
	try {
		assert.equal(readCoverageRunner(directory), null);
		writeFileSync(join(directory, "package.json"), '{"scripts":{"coverage":"c8 npm test"}}');
		assert.equal(readCoverageRunner(directory), "npm");
		writeFileSync(join(directory, "package.json"), "{invalid");
		writeFileSync(join(directory, "Cargo.toml"), "");
		assert.equal(readCoverageRunner(directory), "cargo");
		assert.equal(coverageRunner(false, "{}"), null);
		assert.equal(coverageRunner(false, '{"scripts":{"coverage":false}}'), null);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("target reads only the patch default target", () => {
	assert.equal(
		parseCodecovTarget(
			"coverage:\n  status:\n    project:\n      default:\n        target: 99%\n    patch:\n      default:\n        target: '85%' # threshold\n",
		),
		85,
	);
	assert.equal(parseCodecovTarget("coverage:\n  status:\n    patch:\n      default:\n        target: auto\n"), null);
});
test("target walks first parents to the nearest report", async () => {
	const visited = [];
	const result = await readCoverageTarget("owner/repo", "new", {
		fetch: async (url) => {
			visited.push(url.split("/").at(-1));
			return { ok: true, json: async () => ({ totals: { coverage: url.endsWith("/old") ? 91.25 : null } }) };
		},
		parent: async (sha) => (sha === "new" ? "old" : null),
	});
	assert.deepEqual(result, { target: 91.25, reported: true });
	assert.deepEqual(visited, ["new", "old"]);
});
test("ancestor count and elapsed time bound the lookup with yaml fallback", async () => {
	let calls = 0;
	const options = {
		fetch: async () => {
			calls++;
			return { ok: false };
		},
		parent: async (sha) => `${sha}p`,
		maxCommits: 2,
		yaml: "coverage:\n  status:\n    patch:\n      default:\n        target: 80\n",
	};
	assert.deepEqual(await readCoverageTarget("owner/repo", "head", options), { target: 80, reported: false });
	assert.equal(calls, 2);
	const started = performance.now();
	assert.deepEqual(
		await readCoverageTarget("owner/repo", "head", { ...options, timeoutMs: 20, fetch: () => new Promise(() => {}) }),
		{ target: 80, reported: false },
	);
	assert.ok(performance.now() - started < 500);
});
test("target rejects unusable reports without a parent lookup", async () => {
	for (const body of [
		null,
		{},
		{ totals: {} },
		{ totals: { coverage: "90" } },
		{ totals: { coverage: NaN } },
		{ totals: { coverage: -1 } },
		{ totals: { coverage: 101 } },
	]) {
		assert.deepEqual(
			await readCoverageTarget("owner/repo", "head", { fetch: async () => ({ ok: true, json: async () => body }) }),
			{ target: null, reported: false },
		);
	}
});

test("target uses the default fetch and encodes commit names", async (context) => {
	context.mock.method(globalThis, "fetch", async (url) => {
		assert.equal(url, "https://api.codecov.io/api/v2/github/owner/repos/repo/commits/branch%2Fname");
		return { ok: true, json: async () => ({ totals: { coverage: 0 } }) };
	});
	assert.deepEqual(await readCoverageTarget("owner/repo", "branch/name"), { target: 0, reported: true });
});

test("target falls back after fetch, JSON, or ancestry failure", async () => {
	const fail = async () => {
		throw new Error("unavailable");
	};
	for (const options of [
		{ fetch: fail },
		{ fetch: async () => ({ ok: true, json: fail }) },
		{ fetch: async () => ({ ok: false }), parent: fail },
	]) {
		assert.deepEqual(
			await readCoverageTarget("owner/repo", "head", {
				...options,
				yaml: "coverage:\n  status:\n    patch:\n      default:\n        target: 72",
			}),
			{ target: 72, reported: false },
		);
	}
});

test("target stops reading responses and ancestry after deadline expiry", async () => {
	for (const pending of ["fetch", "json"]) {
		let parsed = 0;
		let parents = 0;
		const result = await readCoverageTarget("owner/repo", "head", {
			timeoutMs: 5,
			fetch: async (_url, { signal }) => {
				const response = {
					ok: true,
					json: async () => {
						parsed++;
						if (pending === "json") {
							await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
						}
						return null;
					},
				};
				if (pending === "fetch") {
					await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
				}
				return response;
			},
			parent: async () => {
				parents++;
				return null;
			},
		});
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(result, { target: null, reported: false });
		assert.equal(parsed, pending === "fetch" ? 0 : 1);
		assert.equal(parents, 0);
	}
});

test("persisted results reject malformed fields and path escapes", () => {
	const directory = mkdtempSync(join(tmpdir(), "coverage-invalid-"));
	const result = {
		repo: "owner/repo",
		sha: "a".repeat(40),
		base: "b".repeat(40),
		patch: null,
		target: null,
		covered: 0,
		coverable: 0,
		uncovered: [],
		at: 1,
	};
	try {
		writeCoverageResult(directory, result);
		assert.deepEqual(readCoverageResult(directory, result.repo, result.sha), result);
		for (const [field, value] of [
			["repo", "other/repo"],
			["sha", "c".repeat(40)],
			["base", null],
			["at", "1"],
			["uncovered", null],
			["uncovered", [3]],
			["covered", "0"],
			["coverable", "0"],
			["patch", "50"],
			["target", "90"],
		]) {
			writeFileSync(coveragePath(directory, result.repo, result.sha), JSON.stringify({ ...result, [field]: value }));
			assert.equal(readCoverageResult(directory, result.repo, result.sha), null, field);
		}
		for (const contents of ["null", "{broken"]) {
			writeFileSync(coveragePath(directory, result.repo, result.sha), contents);
			assert.equal(readCoverageResult(directory, result.repo, result.sha), null);
		}
		for (const [repo, sha] of [
			["../repo", result.sha],
			["owner/../../repo", result.sha],
			[result.repo, "../escape"],
			[result.repo, "a".repeat(39)],
		]) {
			assert.throws(() => coveragePath(directory, repo, sha), /Invalid coverage repository or commit/);
			assert.equal(readCoverageResult(directory, repo, sha), null);
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("coverage summaries distinguish missing estimates, targets, and shortfalls", () => {
	for (const [patch, target, expected] of [
		[null, null, "no coverable changed lines, target unavailable"],
		[null, 90, "no coverable changed lines, target 90.00%"],
		[50, null, "50.00%, target unavailable"],
		[50, 90, "50.00%, target 90.00%, gap 40.00 points"],
		[90, 90, "90.00%, target 90.00%"],
		[100, 90, "100.00%, target 90.00%"],
	]) {
		assert.equal(
			coverageLine({ patch, target, uncovered: ["lib.rs:4"] }),
			`Estimated patch coverage ${expected}, 1 uncovered changed lines.`,
		);
	}
});

test("results are isolated by repository and commit", () => {
	const directory = mkdtempSync(join(tmpdir(), "coverage-unit-"));
	try {
		const result = {
			repo: "owner/repo",
			sha: "a".repeat(40),
			base: "b".repeat(40),
			patch: 50,
			target: 90,
			covered: 1,
			coverable: 2,
			uncovered: ["lib.rs:4"],
			at: 1,
		};
		writeCoverageResult(directory, { ...result, repo: "Owner/Repo" });
		assert.deepEqual(readCoverageResult(directory, result.repo, result.sha), result);
		assert.deepEqual(readCoverageResult(directory, "OWNER/REPO", result.sha), result);
		assert.equal(readCoverageResult(directory, "other/repo", result.sha), null);
		assert.equal(readCoverageResult(directory, result.repo, "c".repeat(40)), null);
		assert.equal(readCoverageResult(directory, "../repo", result.sha), null);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
