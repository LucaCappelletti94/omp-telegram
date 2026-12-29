/**
 * Pure helpers of the release and pull-request-opening subscriptions. Nothing here touches the filesystem or the
 * network, so `test/subscriptions.test.mjs` drives it directly.
 */

import { createHash } from "node:crypto";

export const RELEASE_REGISTRIES = ["crates.io", "github"] as const;
export type ReleaseRegistry = (typeof RELEASE_REGISTRIES)[number];

/** A dependency a crates.io version must declare, with its exact requirement when `req` is not null. */
export interface Requires {
	crate: string;
	req: string | null;
}

/** The stored state of one release subscription, one file per subscribing session per filter. */
export interface ReleaseWatch {
	id: string;
	registry: ReleaseRegistry;
	/** A crate name on crates.io, `owner/name` on GitHub. */
	package: string;
	prereleases: boolean;
	requires: Requires | null;
	by: string;
	at: number;
	/** The publication time of the newest version already examined, empty when the package had none. */
	checked: string;
}

export interface OpeningFilter {
	author: string | null;
	head: string | null;
	label: string | null;
	title: string | null;
}

/** The stored state of one subscription to the next matching pull request opened on a repository. */
export interface OpeningWatch extends OpeningFilter {
	id: string;
	owner: string;
	name: string;
	by: string;
	at: number;
	/** The highest pull request number seen at `add`, so only later ones count as opened. */
	after: number;
}

export interface ReleaseVersion {
	version: string;
	publishedAt: string;
	yanked: boolean;
	prerelease: boolean;
	url: string;
}

export interface CrateDependency {
	crate: string;
	req: string;
}

export interface OpenedPr {
	number: number;
	url: string;
	title: string;
	state: string;
	isDraft: boolean;
	head: string;
	author: string | null;
	labels: string[];
}

/** The file name of a subscription, the same for the same filter, so adding it twice keeps one file. */
export function subscriptionId(parts: readonly string[], filter: unknown): string {
	const hash = createHash("sha256").update(JSON.stringify(filter)).digest("hex").slice(0, 12);
	return [...parts, hash].join("+");
}

/** The versions of a crates.io `/versions` answer, or null when it is not one. */
export function crateVersionsOf(body: unknown, crate: string): ReleaseVersion[] | null {
	const versions = (body as { versions?: unknown } | null)?.versions;
	if (!Array.isArray(versions)) return null;
	const out: ReleaseVersion[] = [];
	for (const entry of versions) {
		const { num, created_at: createdAt, yanked } = (entry ?? {}) as Record<string, unknown>;
		if (typeof num !== "string" || typeof createdAt !== "string" || typeof yanked !== "boolean") return null;
		if (Number.isNaN(Date.parse(createdAt))) return null;
		out.push({
			version: num,
			publishedAt: createdAt,
			yanked,
			// A semver pre-release has a `-` before any `+` build metadata.
			prerelease: (num.split("+")[0] as string).includes("-"),
			url: `https://crates.io/crates/${crate}/${num}`,
		});
	}
	return out;
}

/** The dependencies of a crates.io `/dependencies` answer, or null when it is not one. */
export function crateDependenciesOf(body: unknown): CrateDependency[] | null {
	const dependencies = (body as { dependencies?: unknown } | null)?.dependencies;
	if (!Array.isArray(dependencies)) return null;
	const out: CrateDependency[] = [];
	for (const entry of dependencies) {
		const { crate_id: crate, req } = (entry ?? {}) as Record<string, unknown>;
		if (typeof crate !== "string" || typeof req !== "string") return null;
		out.push({ crate, req });
	}
	return out;
}

/**
 * True when a dependency names the crate `requires` asks for, with its requirement when one is given. crates.io
 * compares names without case and with `-` and `_` as one character.
 */
export function meetsRequires(requires: Requires, dependencies: readonly CrateDependency[]): boolean {
	const strip = (req: string) => req.replaceAll(/\s+/gu, "");
	const crateKey = (name: string) => name.toLowerCase().replaceAll("_", "-");
	return dependencies.some(
		(dependency) =>
			crateKey(dependency.crate) === crateKey(requires.crate) &&
			(requires.req === null || strip(dependency.req) === strip(requires.req)),
	);
}

/**
 * The first version to report since `watch.checked` and the publication time examined up to. A version that needs
 * its dependencies before it can be judged, when `dependenciesOf` does not have them, is returned as `missing`, and
 * `checked` stops before it.
 */
export function nextRelease(
	watch: Pick<ReleaseWatch, "registry" | "checked" | "prereleases" | "requires">,
	versions: readonly ReleaseVersion[],
	dependenciesOf: (version: string) => readonly CrateDependency[] | undefined,
): { report: ReleaseVersion | null; checked: string; missing: string | null } {
	const since = watch.checked === "" ? Number.NEGATIVE_INFINITY : Date.parse(watch.checked);
	const fresh = versions
		.filter((version) => Date.parse(version.publishedAt) > since)
		.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
	let checked = watch.checked;
	// A GitHub release keeps its publication time when its pre-release flag is cleared, so a passed-over one is examined again.
	let settled = true;
	for (const version of fresh) {
		if (!version.yanked && (watch.prereleases || !version.prerelease)) {
			if (watch.requires === null) return { report: version, checked: version.publishedAt, missing: null };
			const dependencies = dependenciesOf(version.version);
			if (dependencies === undefined) return { report: null, checked, missing: version.version };
			if (meetsRequires(watch.requires, dependencies)) {
				return { report: version, checked: version.publishedAt, missing: null };
			}
		}
		if (watch.registry === "github" && version.prerelease) settled = false;
		if (settled) checked = version.publishedAt;
	}
	return { report: null, checked, missing: null };
}

/** The newest version a subscription could report, for what `add` tells the agent is already published. */
export function newestRelevant(versions: readonly ReleaseVersion[], prereleases: boolean): ReleaseVersion | null {
	let newest: ReleaseVersion | null = null;
	for (const version of versions) {
		if (version.yanked || (!prereleases && version.prerelease)) continue;
		if (newest === null || Date.parse(version.publishedAt) > Date.parse(newest.publishedAt)) newest = version;
	}
	return newest;
}

/** The publication time of the newest version, empty when there is none. */
export function newestPublication(versions: readonly ReleaseVersion[]): string {
	let newest = "";
	for (const version of versions) {
		if (newest === "" || Date.parse(version.publishedAt) > Date.parse(newest)) newest = version.publishedAt;
	}
	return newest;
}

export interface RepositoryQueryEntry {
	alias: string;
	owner: string;
	name: string;
}

/** The newest pull requests of each repository, by creation, in one batched GraphQL query. */
export function buildOpeningQuery(entries: readonly RepositoryQueryEntry[]): string {
	const fields =
		"pullRequests(first: 50, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number url title state isDraft headRefName author { login } labels(first: 20) { nodes { name } } } }";
	const aliases = entries.map(
		(entry) =>
			`${entry.alias}: repository(owner: ${JSON.stringify(entry.owner)}, name: ${JSON.stringify(entry.name)}) { ${fields} }`,
	);
	return `query {\n${aliases.join("\n")}\n}`;
}

/** The newest releases of each repository, by creation, in one batched GraphQL query. */
export function buildReleaseQuery(entries: readonly RepositoryQueryEntry[]): string {
	const fields =
		"releases(first: 20, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { tagName isPrerelease isDraft publishedAt url } }";
	const aliases = entries.map(
		(entry) =>
			`${entry.alias}: repository(owner: ${JSON.stringify(entry.owner)}, name: ${JSON.stringify(entry.name)}) { ${fields} }`,
	);
	return `query {\n${aliases.join("\n")}\n}`;
}

/** The answer of `gh api graphql` for a batched repository query, absent `data` when the query as a whole failed. */
export interface RepositoryQueryAnswer {
	data?: Record<string, Record<string, { nodes?: unknown } | null> | null> | null;
	errors?: { type?: string; path?: (string | number)[]; message: string }[];
}

/** One repository's result, `items` null when GitHub did not return them, `gone` when it no longer finds the repository. */
export interface RepositoryFetch<T> {
	items: T[] | null;
	gone: boolean;
	error: string;
}

/**
 * The per-alias result of one batched repository query, or null when the query as a whole failed. A list holding a
 * node GitHub returned as null, or one `itemOf` rejects, counts as not returned.
 */
function parseRepositoryQuery<T>(
	answer: RepositoryQueryAnswer,
	aliases: readonly string[],
	connection: string,
	itemOf: (node: Record<string, unknown>) => T | null,
): Map<string, RepositoryFetch<T>> | null {
	const data = answer.data;
	if (!data) return null;
	const errors = answer.errors ?? [];
	const out = new Map<string, RepositoryFetch<T>>();
	for (const alias of aliases) {
		const error = errors.find((candidate) => candidate.path?.[0] === alias);
		const nodes = data[alias]?.[connection]?.nodes;
		let items: T[] | null = null;
		if (Array.isArray(nodes)) {
			const mapped = nodes.map((node) => (node !== null && typeof node === "object" ? itemOf(node) : null));
			items = mapped.includes(null) ? null : (mapped as T[]);
		}
		out.set(alias, {
			items,
			gone: data[alias] === null && error?.type === "NOT_FOUND",
			error: error?.message ?? (items === null ? "GitHub returned the list or one of its items as null" : ""),
		});
	}
	return out;
}

export function parseOpeningQuery(
	answer: RepositoryQueryAnswer,
	aliases: readonly string[],
): Map<string, RepositoryFetch<OpenedPr>> | null {
	return parseRepositoryQuery(answer, aliases, "pullRequests", (node) => {
		const labels = (node.labels as { nodes?: unknown } | null)?.nodes;
		if (
			typeof node.number !== "number" ||
			typeof node.url !== "string" ||
			typeof node.title !== "string" ||
			typeof node.state !== "string" ||
			typeof node.isDraft !== "boolean" ||
			typeof node.headRefName !== "string" ||
			!Array.isArray(labels)
		) {
			return null;
		}
		const names = labels.map((label) => (label as { name?: unknown } | null)?.name);
		if (!names.every((name) => typeof name === "string")) return null;
		const author = (node.author as { login?: unknown } | null)?.login;
		return {
			number: node.number,
			url: node.url,
			title: node.title,
			state: node.state,
			isDraft: node.isDraft,
			head: node.headRefName,
			author: typeof author === "string" ? author : null,
			labels: names as string[],
		};
	});
}

/** GitHub releases as versions. A draft has no publication and is never a version. */
export function parseReleaseQuery(
	answer: RepositoryQueryAnswer,
	aliases: readonly string[],
): Map<string, RepositoryFetch<ReleaseVersion>> | null {
	const parsed = parseRepositoryQuery(answer, aliases, "releases", (node) => {
		if (
			typeof node.tagName !== "string" ||
			typeof node.isPrerelease !== "boolean" ||
			typeof node.isDraft !== "boolean" ||
			typeof node.url !== "string" ||
			(node.publishedAt !== null && typeof node.publishedAt !== "string")
		) {
			return null;
		}
		return {
			version: node.tagName,
			publishedAt: node.isDraft || node.publishedAt === null ? "" : (node.publishedAt as string),
			yanked: false,
			prerelease: node.isPrerelease,
			url: node.url,
		};
	});
	if (parsed === null) return null;
	for (const fetched of parsed.values()) {
		if (fetched.items !== null) fetched.items = fetched.items.filter((release) => release.publishedAt !== "");
	}
	return parsed;
}

/** True when the pull request meets every filter given. */
export function filterMatches(filter: OpeningFilter, pr: OpenedPr): boolean {
	const lower = (text: string) => text.toLowerCase();
	// GraphQL names a bot `dependabot` where the web page says `dependabot[bot]` and gh says `app/dependabot`.
	const login = (text: string) =>
		lower(text)
			.replace(/^app\//u, "")
			.replace(/\[bot\]$/u, "");
	if (filter.author !== null && (pr.author === null || login(pr.author) !== login(filter.author))) return false;
	if (filter.label !== null && !pr.labels.some((label) => lower(label) === lower(filter.label as string))) return false;
	if (filter.head !== null && !lower(pr.head).includes(lower(filter.head))) return false;
	if (filter.title !== null && !lower(pr.title).includes(lower(filter.title))) return false;
	return true;
}

/** The oldest pull request opened after the subscription that meets its filter, or null. */
export function nextOpening(watch: OpeningWatch, prs: readonly OpenedPr[]): OpenedPr | null {
	let first: OpenedPr | null = null;
	for (const pr of prs) {
		if (pr.number > watch.after && filterMatches(watch, pr) && (first === null || pr.number < first.number)) {
			first = pr;
		}
	}
	return first;
}

/** The filter in words, for the agent and the resume card. */
export function describeFilter(filter: OpeningFilter): string {
	const parts: string[] = [];
	if (filter.author !== null) parts.push(`author ${filter.author}`);
	if (filter.label !== null) parts.push(`label "${filter.label}"`);
	if (filter.head !== null) parts.push(`head branch containing "${filter.head}"`);
	if (filter.title !== null) parts.push(`title containing "${filter.title}"`);
	return parts.length === 0 ? "any pull request" : parts.join(", ");
}

/** The `requires` predicate in words. */
export function describeRequires(requires: Requires): string {
	return requires.req === null ? `a dependency on ${requires.crate}` : `${requires.crate} ${requires.req}`;
}

/** A GitHub Actions workflow whose red runs on `main` are reported, `file` being its name under `.github/workflows`. */
export interface AlertWorkflow {
	owner: string;
	name: string;
	file: string;
}

export interface WorkflowRun {
	id: number;
	status: string;
	/** Null until the run completes. */
	conclusion: string | null;
	createdAt: string;
	updatedAt: string;
	url: string;
}

/** The runs of a GitHub workflow runs answer, or null when it is not one. */
export function workflowRunsOf(body: unknown): WorkflowRun[] | null {
	const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
	if (!Array.isArray(runs)) return null;
	const out: WorkflowRun[] = [];
	for (const entry of runs) {
		const run = (entry ?? {}) as Record<string, unknown>;
		const { id, status, conclusion, created_at: createdAt, updated_at: updatedAt, html_url: url } = run;
		if (typeof id !== "number" || typeof status !== "string" || typeof url !== "string") return null;
		if (conclusion !== null && typeof conclusion !== "string") return null;
		if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) return null;
		if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
		out.push({ id, status, conclusion, createdAt, updatedAt, url });
	}
	return out;
}

/**
 * The completed runs to report, oldest first. Every conclusion but `success` is red, except that of a cancelled run a
 * newer one superseded. A cancelled run nobody superseded may have run past its time limit.
 */
export function redRuns(runs: readonly WorkflowRun[], reported: ReadonlySet<number>): WorkflowRun[] {
	const superseded = (run: WorkflowRun): boolean =>
		runs.some((other) => other.id > run.id && Date.parse(other.createdAt) <= Date.parse(run.updatedAt));
	return runs
		.filter(
			(run) =>
				run.status === "completed" &&
				run.conclusion !== "success" &&
				!reported.has(run.id) &&
				!(run.conclusion === "cancelled" && superseded(run)),
		)
		.sort((a, b) => a.id - b.id);
}

const FAILED_JOB_CONCLUSIONS: readonly unknown[] = ["failure", "timed_out", "startup_failure"];

/** The names of the failed jobs, or of the cancelled ones when none failed. Null when `body` is no jobs answer. */
export function failedJobsOf(body: unknown): string[] | null {
	const jobs = (body as { jobs?: unknown } | null)?.jobs;
	if (!Array.isArray(jobs)) return null;
	const failed: string[] = [];
	const cancelled: string[] = [];
	for (const entry of jobs) {
		const { name, conclusion } = (entry ?? {}) as Record<string, unknown>;
		if (typeof name !== "string") return null;
		if (FAILED_JOB_CONCLUSIONS.includes(conclusion)) failed.push(name);
		else if (conclusion === "cancelled") cancelled.push(name);
	}
	return failed.length > 0 ? failed : cancelled;
}

/** The most jobs a red run's message names. */
const NAMED_JOBS_MAX = 10;

/** The Telegram message for a red run. */
export function redRunText(workflow: AlertWorkflow, run: WorkflowRun, jobs: readonly string[]): string {
	const named = jobs.slice(0, NAMED_JOBS_MAX).map((job) => `- \`${job.replaceAll("`", "'")}\``);
	if (jobs.length > named.length) named.push(`- ${jobs.length - named.length} more`);
	return [
		`\u{1F534} **${workflow.owner}/${workflow.name}** \`${workflow.file}\` on \`main\` ended with \`${run.conclusion}\`.`,
		named.length === 0 ? "No job reports a failure." : named.join("\n"),
		`[Open the run](${run.url})`,
	].join("\n\n");
}
