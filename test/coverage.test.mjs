import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	cargoRunner,
	cargoSelection,
	computePatchCoverage,
	coverageLine,
	coveragePath,
	coverageRunner,
	lacksCoverageUpload,
	parseChangedLines,
	parseCodecovTarget,
	parseLcov,
	parseWorkflowSelection,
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
		{ patch: 50, covered: 1, coverable: 2, uncovered: ["new.rs:4"], unmeasured: [] },
	);
});
test("changed Rust sources absent from the report are unmeasured, except deletions, tests and other languages", () => {
	const change = (path, hunk = "@@ -0,0 +1 @@\n+x") => `--- a/${path}\n+++ b/${path}\n${hunk}\n`;
	const diff = [
		change("src/lib.rs"),
		change("member/src/lib.rs"),
		change("src/shortened.rs", "@@ -1 +0,0 @@\n-x"),
		change("tests/it.rs"),
		change("member/benches/speed.rs"),
		change("examples/demo.rs"),
		change("src/tests.rs"),
		change("src/parser_tests.rs"),
		change("README.md"),
	].join("");
	assert.deepEqual(computePatchCoverage(parseLcov("SF:src/lib.rs\nDA:1,1\nend_of_record"), parseChangedLines(diff)), {
		patch: 100,
		covered: 1,
		coverable: 1,
		uncovered: [],
		unmeasured: ["member/src/lib.rs"],
	});
});
test("workflow selection follows the commands that measure coverage", () => {
	const step = (script) =>
		`jobs:\n  coverage:\n    steps:\n      - name: Coverage\n        run: ${script}\n        env:\n          A: b\n`;
	const block = (...lines) => step(["|", ...lines.map((line) => `          ${line}`)].join("\n"));
	for (const [name, workflows, expected] of [
		["no workflow", [], null],
		["no coverage command", [step("cargo test --all-features")], null],
		["tool installation", [step("cargo install cargo-llvm-cov --features x")], null],
		["commented command", ["      # - run: cargo llvm-cov --all-features\n"], null],
		["all features", [step("cargo llvm-cov --release --all-features --workspace --lcov")], ["--all-features"]],
		["default features", [step("cargo llvm-cov --workspace --all-targets --no-report")], []],
		[
			"toolchain and exclusion",
			[step("cargo +nightly llvm-cov --workspace --exclude xtask --lcov")],
			["--exclude", "xtask"],
		],
		[
			"feature spellings across several commands",
			[
				block(
					"cargo llvm-cov --features git,serde --no-report",
					"cargo llvm-cov --doc --features=serde -F 'extra more'",
				),
				step('"cargo llvm-cov nextest -Flast"'),
			],
			["--features", "git,serde,extra,more,last"],
		],
		[
			"continued lines, wrappers and test arguments",
			[block("nice -n 10 cargo llvm-cov \\", "  --all-features \\", "  -- --features ignored")],
			["--all-features"],
		],
		["folded script", [step(">-\n          cargo llvm-cov\n          --all-features")], ["--all-features"]],
		["plain scalar over two lines", [step("cargo llvm-cov\n          --all-features")], ["--all-features"]],
		["trailing comment", [step("cargo llvm-cov --lcov # --all-features")], []],
		["other commands beside a bare run", [block("rustup show", "", "mkdir -p out; cargo llvm-cov")], []],
		[
			"instrumented environment",
			[
				block(
					"cargo build --features before",
					"source <(cargo +stable llvm-cov show-env --sh)",
					"cargo +stable nextest archive \\",
					"  --all-features",
				),
			],
			["--all-features"],
		],
		[
			"report, cleaning and other manifests",
			[
				block(
					"cargo llvm-cov clean --workspace",
					"cargo llvm-cov --features kept --no-report && cargo llvm-cov report --features dropped",
					"cargo llvm-cov --manifest-path other/Cargo.toml --features dropped",
				),
			],
			["--features", "kept"],
		],
		[
			"default features off in every command",
			[block("cargo llvm-cov --no-default-features --features a", "cargo llvm-cov --no-default-features")],
			["--no-default-features", "--features", "a"],
		],
		[
			"default features and members measured by one command",
			[block("cargo llvm-cov --no-default-features --workspace --exclude a", "cargo llvm-cov --workspace")],
			[],
		],
		["unexpanded expression", [step(`cargo llvm-cov --features \${{ matrix.features }} --lcov`)], []],
	]) {
		const selection = parseWorkflowSelection(workflows);
		assert.deepEqual(selection && [...selection.features, ...selection.exclude], expected, name);
	}
});
test("the runner and its profiles follow the workflow's nextest commands", () => {
	const release = ["llvm-cov", "--release"];
	const nextest = ["llvm-cov", "nextest"];
	const instrumented = "source <(cargo llvm-cov show-env --sh) && cargo nextest run";
	for (const [name, scripts, supplied, expected] of [
		["no workflow", [], [], release],
		["cargo test", ["cargo llvm-cov --profile ci"], [], release],
		["nextest outside coverage", ["cargo nextest run --cargo-profile a", "cargo llvm-cov"], [], release],
		["no named profile", ["cargo llvm-cov nextest"], [], [...nextest, "--release"]],
		["nextest after an option", ["cargo llvm-cov --no-report nextest"], [], [...nextest, "--release"]],
		["archive", ["cargo llvm-cov nextest-archive --cargo-profile=a"], [], [...nextest, "--cargo-profile", "a"]],
		[
			"instrumented environment with both profiles",
			[`${instrumented} --cargo-profile a -P ci -- --profile ignored`],
			[],
			[...nextest, "--cargo-profile", "a", "--profile", "ci"],
		],
		[
			"nextest beside doctests",
			["cargo llvm-cov --doc --profile b", `${instrumented} --cargo-profile a`],
			[],
			[...nextest, "--cargo-profile", "a"],
		],
		[
			"supplied cargo profile",
			[`${instrumented} --cargo-profile a --profile ci`],
			["--cargo-profile=b"],
			[...nextest, "--profile", "ci"],
		],
		[
			"supplied release and nextest profile",
			[`${instrumented} --cargo-profile a --profile ci`],
			["--release", "-P", "b"],
			nextest,
		],
		[
			"supplied test arguments",
			[`${instrumented} --cargo-profile a`],
			["--", "--release"],
			[...nextest, "--cargo-profile", "a"],
		],
	]) {
		const workflows = scripts.map((script) => `jobs:\n  a:\n    steps:\n      - run: ${script}\n`);
		assert.deepEqual(cargoRunner(parseWorkflowSelection(workflows), supplied), expected, name);
	}
});
test("supplied arguments replace the selection they spell out", () => {
	const features = ["--features", "a"];
	const exclude = ["--exclude", "xtask"];
	const workflow = [...features, ...exclude];
	for (const [arguments_, expected] of [
		[[], ["--workspace", ...workflow]],
		[["--lib"], ["--workspace", ...workflow]],
		[["--all-features"], ["--workspace", "--exclude", "xtask"]],
		[["--features=b"], ["--workspace", "--exclude", "xtask"]],
		[["-Fb"], ["--workspace", "--exclude", "xtask"]],
		[
			["--exclude", "other"],
			["--workspace", "--features", "a"],
		],
		[
			["-p", "member"],
			["--features", "a"],
		],
		[["--package=member"], ["--features", "a"]],
		[["--workspace"], workflow],
		[
			["--", "--workspace", "-p"],
			["--workspace", ...workflow],
		],
	]) {
		assert.deepEqual(cargoSelection({ features, exclude }, arguments_), expected, arguments_.join(" "));
	}
	assert.deepEqual(cargoSelection(null, []), ["--workspace"]);
});
test("zero coverable changed lines has no patch percentage", () => {
	assert.deepEqual(computePatchCoverage(new Map(), parseChangedLines("--- a/a\n+++ b/a\n@@ -0,0 +1 @@\n+x")), {
		patch: null,
		covered: 0,
		coverable: 0,
		uncovered: [],
		unmeasured: [],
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

test("only Codecov's missing commit answer means the head has no upload", async () => {
	const urls = [];
	const lacks = (fetch) => lacksCoverageUpload("owner/repo", "head", { fetch, timeoutMs: 20 });
	assert.equal(
		await lacks(async (url) => {
			urls.push(url);
			return { status: 404 };
		}),
		true,
	);
	assert.deepEqual(urls, ["https://api.codecov.io/api/v2/github/owner/repos/repo/commits/head"]);
	for (const status of [200, 429, 503]) assert.equal(await lacks(async () => ({ status })), false);
	assert.equal(
		await lacks(async () => {
			throw new TypeError("fetch failed");
		}),
		false,
	);
	assert.equal(
		await lacks(
			(_url, { signal }) =>
				new Promise((_resolve, reject) => {
					const keepAlive = setTimeout(() => {}, 5_000);
					signal.addEventListener("abort", () => {
						clearTimeout(keepAlive);
						reject(signal.reason);
					});
				}),
		),
		false,
	);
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
		unmeasured: [],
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
			["unmeasured", undefined],
			["unmeasured", [3]],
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
			coverageLine({ patch, target, uncovered: ["lib.rs:4"], unmeasured: [] }),
			`Estimated patch coverage ${expected}, 1 uncovered changed lines.`,
		);
	}
	assert.equal(
		coverageLine({ patch: 100, target: 90, uncovered: [], unmeasured: ["a.rs", "b.rs"] }),
		"Estimated patch coverage 100.00%, target 90.00%, 0 uncovered changed lines, 2 changed Rust files not measured.",
	);
	assert.equal(
		coverageLine({ patch: null, target: 90, uncovered: [], unmeasured: ["a.rs"] }),
		"Estimated patch coverage unknown, target 90.00%, 0 uncovered changed lines, 1 changed Rust files not measured.",
	);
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
			unmeasured: ["member/src/lib.rs"],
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
