import { existsSync, mkdirSync, readFileSync } from "node:fs";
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

/** Measures changed executable lines present in the report. */
export function computePatchCoverage(
	report: Map<string, Map<number, boolean>>,
	changes: Map<string, Set<number>>,
): Pick<CoverageResult, "patch" | "covered" | "coverable" | "uncovered"> {
	let covered = 0;
	let coverable = 0;
	const uncovered: string[] = [];
	for (const [path, lines] of changes) {
		const source = report.get(path);
		for (const line of lines) {
			const hit = source?.get(line);
			if (hit === undefined) continue;
			coverable++;
			if (hit) covered++;
			else uncovered.push(`${path}:${line}`);
		}
	}
	return { patch: coverable === 0 ? null : (covered / coverable) * 100, covered, coverable, uncovered };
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
	const estimate = result.patch === null ? "no coverable changed lines" : `${result.patch.toFixed(2)}%`;
	const target = result.target === null ? "target unavailable" : `target ${result.target.toFixed(2)}%`;
	const gap =
		result.patch !== null && result.target !== null && result.patch < result.target
			? `, gap ${(result.target - result.patch).toFixed(2)} points`
			: "";
	return `Estimated patch coverage ${estimate}, ${target}${gap}, ${result.uncovered.length} uncovered changed lines.`;
}
