import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { writeFileAtomic } from "./lock.ts";

export interface CoverageResult {
	repo: string;
	sha: string;
	base: string;
	patch: number | null;
	target: number | null;
	covered: number;
	coverable: number;
	uncovered: string[];
	/** Changed Rust source files the report does not name. */
	unmeasured: string[];
	at: number;
}

/** Selects a coverage runner from root manifests. */
export function coverageRunner(cargo: boolean, manifest?: string): "cargo" | "npm" | null {
	if (cargo) return "cargo";
	if (manifest === undefined) return null;
	const parsed = JSON.parse(manifest) as { scripts?: { coverage?: unknown } };
	return typeof parsed.scripts?.coverage === "string" && parsed.scripts.coverage.trim() ? "npm" : null;
}

/** Reads the coverage runner available in a checkout. */
export function readCoverageRunner(worktree: string): "cargo" | "npm" | null {
	const cargo = existsSync(join(worktree, "Cargo.toml"));
	const manifest = join(worktree, "package.json");
	return coverageRunner(cargo, !cargo && existsSync(manifest) ? readFileSync(manifest, "utf8") : undefined);
}

/** Cargo arguments choosing the runner, the features and the excluded members of a coverage run. */
export interface WorkflowSelection {
	/** The profile arguments of the nextest commands, or `null` when none measures coverage. */
	nextest: { cargo: string[]; runner: string[] } | null;
	features: string[];
	exclude: string[];
}

/** Extracts the script of every `run` step of a GitHub workflow. */
function workflowScripts(yaml: string): string[] {
	const scripts: string[] = [];
	const lines = yaml.split(/\r?\n/u).map((line) => line.replace(/(^|\s)#.*$/u, ""));
	for (let index = 0; index < lines.length; index++) {
		const step = /^(\s*(?:-\s+)?)run:\s*(.*)$/u.exec(lines[index] as string);
		if (!step) continue;
		const column = (step[1] as string).length;
		const header = (step[2] as string).trim();
		const block = /^[|>]/u.test(header);
		const script = block ? [] : [header];
		while (index + 1 < lines.length) {
			const next = lines[index + 1] as string;
			if (next.trim() && next.search(/\S/u) <= column) break;
			script.push(next.trim());
			index++;
		}
		const text = script.join(header.startsWith("|") ? "\n" : " ").trim();
		scripts.push(block ? text : text.replace(/^(["'])(.*)\1$/u, "$2"));
	}
	return scripts;
}

/** The `cargo llvm-cov` subcommands that run nothing. */
const LLVM_COV_IDLE = new Set<string | undefined>(["show-env", "report", "clean"]);
/** The cargo subcommands that build or run code in an instrumented environment. */
const INSTRUMENTED = new Set<string | undefined>(["test", "nextest", "build", "run"]);

/** A cargo command that measures coverage. */
interface CoverageCommand {
	nextest: boolean;
	arguments_: string[];
}

/** Lists the cargo commands that measure coverage in a script. */
function coverageCommands(script: string): CoverageCommand[] {
	const commands: CoverageCommand[] = [];
	let instrumented = false;
	const text = script.replace(/\\\n\s*/gu, " ").replace(/\$\{\{.*?\}\}/gu, "$");
	for (const command of text.split(/\n|&&|\|\|?|;/u)) {
		const words = Array.from(command.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'()<>])+/gu), ([word]) =>
			word.replace(/["']/gu, ""),
		);
		const cargo = words.indexOf("cargo");
		if (cargo < 0) continue;
		const [subcommand, ...rest] = words.slice(cargo + (words[cargo + 1]?.startsWith("+") ? 2 : 1));
		if (subcommand === "llvm-cov") {
			if (rest[0] === "show-env") instrumented = true;
			if (LLVM_COV_IDLE.has(rest[0])) continue;
		} else if (!instrumented || !INSTRUMENTED.has(subcommand)) continue;
		const arguments_ = beforeSeparator(rest);
		if (names(arguments_, "--manifest-path")) continue;
		const nextest =
			subcommand === "nextest" ||
			(subcommand === "llvm-cov" && (arguments_.includes("nextest") || arguments_.includes("nextest-archive")));
		commands.push({ nextest, arguments_ });
	}
	return commands;
}

/** Drops the arguments cargo hands to the test binaries. */
function beforeSeparator(arguments_: readonly string[]): string[] {
	const separator = arguments_.indexOf("--");
	return arguments_.slice(0, separator < 0 ? undefined : separator);
}

/** Whether any of the options appears, with its value attached or apart. */
function names(arguments_: readonly string[], ...options: string[]): boolean {
	return arguments_.some((argument) =>
		options.some(
			(option) => argument === option || argument.startsWith(option.startsWith("--") ? `${option}=` : option),
		),
	);
}

/** Collects the literal values of an option. */
function optionValues(arguments_: readonly string[], long: string, short?: string): string[] {
	const values: string[] = [];
	for (let index = 0; index < arguments_.length; index++) {
		const argument = arguments_[index] as string;
		let value: string | undefined;
		if (argument === long || argument === short) value = arguments_[++index];
		else if (argument.startsWith(`${long}=`)) value = argument.slice(long.length + 1);
		else if (short && argument.startsWith(short)) value = argument.slice(short.length);
		if (value && !value.includes("$")) values.push(value);
	}
	return values;
}

/** Reads the first cargo profile and the first nextest profile that nextest commands name. */
function nextestProfiles(commands: readonly string[][]): WorkflowSelection["nextest"] {
	if (commands.length === 0) return null;
	const [cargo] = commands.flatMap((command) => optionValues(command, "--cargo-profile"));
	const [runner] = commands.flatMap((command) => optionValues(command, "--profile", "-P"));
	return {
		cargo: cargo ? ["--cargo-profile", cargo] : ["--release"],
		runner: runner ? ["--profile", runner] : [],
	};
}

/**
 * Combines the runner, features and exclusions of the coverage commands in GitHub workflows, or answers `null` without any.
 * Nextest runs the tests when one command uses it, since its suites may need a process per test.
 * Default features stay on, and a member stays included, when one command measures them.
 */
export function parseWorkflowSelection(workflows: readonly string[]): WorkflowSelection | null {
	const measured = workflows.flatMap(workflowScripts).flatMap(coverageCommands);
	if (measured.length === 0) return null;
	const nextest = nextestProfiles(measured.filter((command) => command.nextest).map((command) => command.arguments_));
	const commands = measured.map((command) => command.arguments_);
	const features: string[] = [];
	if (commands.some((command) => command.includes("--all-features"))) features.push("--all-features");
	else {
		if (commands.every((command) => command.includes("--no-default-features"))) features.push("--no-default-features");
		const named = new Set(
			commands
				.flatMap((command) => optionValues(command, "--features", "-F"))
				.flatMap((value) => value.split(/[\s,]+/u))
				.filter(Boolean),
		);
		if (named.size) features.push("--features", [...named].join(","));
	}
	const [first, ...others] = commands
		.filter((command) => names(command, "--workspace", "--all"))
		.map((command) => optionValues(command, "--exclude"));
	const exclude = [...new Set(first)].filter((member) => others.every((excluded) => excluded.includes(member)));
	return { nextest, features, exclude: exclude.flatMap((member) => ["--exclude", member]) };
}

/** Reads the coverage selection from a checkout's GitHub workflows. */
export function readWorkflowSelection(worktree: string): WorkflowSelection | null {
	const directory = join(worktree, ".github/workflows");
	if (!existsSync(directory)) return null;
	return parseWorkflowSelection(
		readdirSync(directory)
			.filter((name) => /\.ya?ml$/u.test(name))
			.sort()
			.map((name) => readFileSync(join(directory, name), "utf8")),
	);
}

/** Selects the workflow's `cargo llvm-cov` runner and its profiles, except where supplied arguments choose them. */
export function cargoRunner(workflow: WorkflowSelection | null, supplied: readonly string[]): string[] {
	if (!workflow?.nextest) return ["llvm-cov", "--release"];
	const arguments_ = beforeSeparator(supplied);
	return [
		"llvm-cov",
		"nextest",
		...(names(arguments_, "--release", "-r", "--cargo-profile") ? [] : workflow.nextest.cargo),
		...(names(arguments_, "--profile", "-P") ? [] : workflow.nextest.runner),
	];
}

/** Selects every workspace member with the workflow's features, except where supplied arguments choose. */
export function cargoSelection(workflow: WorkflowSelection | null, supplied: readonly string[]): string[] {
	const arguments_ = beforeSeparator(supplied);
	const features = names(arguments_, "--all-features", "--no-default-features", "--features", "-F")
		? []
		: (workflow?.features ?? []);
	if (names(arguments_, "--package", "-p")) return features;
	return [
		...(names(arguments_, "--workspace", "--all") ? [] : ["--workspace"]),
		...features,
		...(names(arguments_, "--exclude") ? [] : (workflow?.exclude ?? [])),
	];
}

/** Reads executable lines and combines repeated records by covered line. */
export function parseLcov(text: string, worktree = ""): Map<string, Map<number, boolean>> {
	const files = new Map<string, Map<number, boolean>>();
	let lines: Map<number, boolean> | undefined;
	for (const record of text.split(/\r?\n/u)) {
		if (record.startsWith("SF:")) {
			const source = record.slice(3);
			const path = worktree && isAbsolute(source) ? relative(worktree, source) : source.replace(/^\.\//u, "");
			lines = files.get(path) ?? new Map<number, boolean>();
			files.set(path, lines);
		} else if (record === "end_of_record") lines = undefined;
		else if (lines && record.startsWith("DA:")) {
			const [line, hits] = record.slice(3).split(",").map(Number);
			if (line !== undefined && hits !== undefined && Number.isInteger(line) && line > 0 && hits >= 0)
				lines.set(line, lines.get(line) === true || hits > 0);
		}
	}
	return files;
}

/** Decodes Git's C-quoted UTF-8 paths. */
function diffPath(value: string): string {
	if (!value.startsWith('"')) return value;
	const bytes: number[] = [];
	for (let index = 1; index < value.length - 1; index++) {
		if (value[index] !== "\\") {
			const character = String.fromCodePoint(value.codePointAt(index) as number);
			bytes.push(...Buffer.from(character));
			index += character.length - 1;
			continue;
		}
		const octal = /^[0-7]{1,3}/u.exec(value.slice(index + 1));
		if (octal) {
			bytes.push(Number.parseInt(octal[0], 8));
			index += octal[0].length;
		} else {
			const escaped = value[++index] as string;
			bytes.push(
				...Buffer.from(
					({ t: "\t", n: "\n", r: "\r", b: "\b", f: "\f", v: "\v", a: "\x07" } as Record<string, string>)[escaped] ??
						escaped,
				),
			);
		}
	}
	return Buffer.from(bytes).toString("utf8");
}

/** Collects added line numbers from a zero-context Git diff. */
export function parseChangedLines(text: string): Map<string, Set<number>> {
	const files = new Map<string, Set<number>>();
	let lines: Set<number> | undefined;
	let remaining = 0;
	let line = 0;
	for (const record of text.split("\n")) {
		if (record.startsWith("diff --git ")) {
			lines = undefined;
			remaining = 0;
		}
		if (remaining > 0 && /^[ +]/u.test(record)) {
			if (record.startsWith("+")) lines?.add(line);
			line++;
			remaining--;
			continue;
		}
		if (record.startsWith("+++ ")) {
			const path = diffPath(record.slice(4));
			lines = path === "/dev/null" ? undefined : (files.get(path.slice(2)) ?? new Set<number>());
			if (lines) files.set(path.slice(2), lines);
		} else if (record.startsWith("@@ ")) {
			const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(record);
			if (hunk) {
				line = Number(hunk[1]);
				remaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
			}
		}
	}
	return files;
}

/** Reduces a zero-context Git diff to its changed lines, without positions or blob names. */
export function patchIdentity(diff: string): string {
	return diff
		.split("\n")
		.filter((record) => !/^(?:index|similarity index|dissimilarity index) /u.test(record))
		.map((record) => (record.startsWith("@@ ") ? "@@" : record))
		.join("\n");
}

/** Matches the test code `cargo llvm-cov` leaves out of its reports. */
const RUST_TEST_PATH = /(?:^|\/)(?:(?:tests|examples|benches)\/|(?:[\w-]+[_-])?tests\.rs$)/u;

/** Measures changed executable lines and lists the changed Rust sources absent from the report. */
export function computePatchCoverage(
	report: Map<string, Map<number, boolean>>,
	changes: Map<string, Set<number>>,
): Pick<CoverageResult, "patch" | "covered" | "coverable" | "uncovered" | "unmeasured"> {
	let covered = 0;
	let coverable = 0;
	const uncovered: string[] = [];
	const unmeasured: string[] = [];
	for (const [path, lines] of changes) {
		const source = report.get(path);
		if (!source) {
			if (lines.size > 0 && path.endsWith(".rs") && !RUST_TEST_PATH.test(path)) unmeasured.push(path);
			continue;
		}
		for (const line of lines) {
			const hit = source.get(line);
			if (hit === undefined) continue;
			coverable++;
			if (hit) covered++;
			else uncovered.push(`${path}:${line}`);
		}
	}
	return { patch: coverable === 0 ? null : (covered / coverable) * 100, covered, coverable, uncovered, unmeasured };
}

/** Reads a numeric target from Codecov's nested patch configuration. */
export function parseCodecovTarget(yaml: string): number | null {
	const stack: { indent: number; key: string }[] = [];
	for (const line of yaml.split(/\r?\n/u)) {
		const entry = /^( *)([\w]+):(?:\s*(.*))?$/u.exec(line);
		if (!entry) continue;
		const indent = (entry[1] as string).length;
		while (stack.length && (stack.at(-1) as (typeof stack)[number]).indent >= indent) stack.pop();
		const key = entry[2] as string;
		const path = [...stack.map((part) => part.key), key].join(".");
		if (path === "coverage.status.patch.default.target") {
			const value = /^['"]?(\d+(?:\.\d+)?)%?['"]?\s*(?:#.*)?$/u.exec(entry[3] ?? "");
			const target = value ? Number(value[1]) : NaN;
			return target >= 0 && target <= 100 ? target : null;
		}
		stack.push({ indent, key });
	}
	return null;
}

interface TargetOptions {
	fetch?: (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
	parent?: (sha: string, signal: AbortSignal) => Promise<string | null>;
	yaml?: string;
	maxCommits?: number;
	timeoutMs?: number;
}

/** Searches first parents within one deadline before using a configured target. */
export async function readCoverageTarget(
	repo: string,
	base: string,
	options: TargetOptions = {},
): Promise<{ target: number | null; reported: boolean }> {
	const fallback = { target: parseCodecovTarget(options.yaml ?? ""), reported: false };
	const controller = new AbortController();
	const timeout = Math.min(10_000, Math.max(1, options.timeoutMs ?? 5_000));
	const deadline = performance.now() + timeout;
	const expired = Promise.withResolvers<typeof fallback>();
	const timer = setTimeout(() => {
		controller.abort();
		expired.resolve(fallback);
	}, timeout);
	const lookup = async () => {
		let sha: string | null = base;
		for (
			let count = 0;
			sha && count < Math.min(20, options.maxCommits ?? 20) && performance.now() < deadline;
			count++
		) {
			try {
				const response = await (options.fetch ?? fetch)(
					`https://api.codecov.io/api/v2/github/${repo.replace("/", "/repos/")}/commits/${encodeURIComponent(sha)}`,
					{ signal: controller.signal },
				);
				if (controller.signal.aborted) return fallback;
				if (response.ok) {
					const body = (await response.json()) as { totals?: { coverage?: unknown } } | null;
					const value = body?.totals?.coverage;
					if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100)
						return { target: value, reported: true };
				}
				if (controller.signal.aborted) return fallback;
				sha = options.parent ? await options.parent(sha, controller.signal) : null;
			} catch {
				return fallback;
			}
		}
		return fallback;
	};
	try {
		return await Promise.race([lookup(), expired.promise]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/** Whether Codecov answers that it has no record of a commit, which means no CI job uploaded coverage for it. */
export async function lacksCoverageUpload(
	repo: string,
	sha: string,
	options: {
		fetch?: (url: string, init: { signal: AbortSignal }) => Promise<{ status: number }>;
		timeoutMs?: number;
	} = {},
): Promise<boolean> {
	try {
		const response = await (options.fetch ?? fetch)(
			`https://api.codecov.io/api/v2/github/${repo.replace("/", "/repos/")}/commits/${encodeURIComponent(sha)}`,
			{ signal: AbortSignal.timeout(options.timeoutMs ?? 5_000) },
		);
		return response.status === 404;
	} catch {
		return false;
	}
}

/** Resolves the repository-scoped result path. */
export function coveragePath(stateDir: string, repo: string, sha: string): string {
	if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/u.test(repo) || !/^[a-f\d]{40,64}$/u.test(sha))
		throw new Error("Invalid coverage repository or commit");
	return join(stateDir, "coverage", repo.toLowerCase(), `${sha}.json`);
}

/** Reads a result belonging to exactly this repository and commit. */
export function readCoverageResult(stateDir: string, repo: string, sha: string): CoverageResult | null {
	try {
		const result = JSON.parse(readFileSync(coveragePath(stateDir, repo, sha), "utf8")) as CoverageResult;
		return result.repo === repo.toLowerCase() &&
			result.sha === sha &&
			typeof result.base === "string" &&
			typeof result.at === "number" &&
			Array.isArray(result.uncovered) &&
			result.uncovered.every((line) => typeof line === "string") &&
			Array.isArray(result.unmeasured) &&
			result.unmeasured.every((path) => typeof path === "string") &&
			typeof result.covered === "number" &&
			typeof result.coverable === "number" &&
			(result.patch === null || typeof result.patch === "number") &&
			(result.target === null || typeof result.target === "number")
			? result
			: null;
	} catch {
		return null;
	}
}

/** Atomically records one commit's estimate. */
export function writeCoverageResult(stateDir: string, result: CoverageResult): void {
	const path = coveragePath(stateDir, result.repo, result.sha);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	writeFileAtomic(path, JSON.stringify({ ...result, repo: result.repo.toLowerCase() }), 0o600);
}

/** Formats the estimate and any gap for a proposal card. */
export function coverageLine(result: CoverageResult): string {
	const unmeasured = result.unmeasured.length;
	const estimate =
		result.patch !== null ? `${result.patch.toFixed(2)}%` : unmeasured ? "unknown" : "no coverable changed lines";
	const target = result.target === null ? "target unavailable" : `target ${result.target.toFixed(2)}%`;
	const gap =
		result.patch !== null && result.target !== null && result.patch < result.target
			? `, gap ${(result.target - result.patch).toFixed(2)} points`
			: "";
	const missing = unmeasured ? `, ${unmeasured} changed Rust files not measured` : "";
	return `Estimated patch coverage ${estimate}, ${target}${gap}, ${result.uncovered.length} uncovered changed lines${missing}.`;
}
