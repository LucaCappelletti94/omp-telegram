import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	computePatchCoverage,
	coverageRunner,
	parseChangedLines,
	parseCodecovTarget,
	parseLcov,
	readCoverageResult,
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
