import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { writeFileAtomic } from "./lock.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A plan file, read whole or under one of its headings. */
export interface PlanSource {
	path: string;
	/** The heading whose tables hold the rows, empty for the whole file. */
	section: string;
}

/** A task's scope freeze, from which merges are counted as plan work or not. */
export interface Freeze {
	since: string;
	plans: PlanSource[];
	/** The GitHub organization whose merges count. */
	org: string;
}

export interface Merge {
	url: string;
	branch: string;
	at: number;
}

/** The merges read so far for one freeze. */
interface MergeStore {
	org: string;
	since: string;
	readAt: number;
	merges: Merge[];
}

/** Checks what a conductor gave for a freeze. Each plan is an absolute path, with `#heading` naming its section. */
export function freezeOf(since: string, plans: string[], org: string): Freeze {
	if (Number.isNaN(Date.parse(since))) throw new Error("Give `since`, the date of the freeze, as 2026-01-31.");
	if (plans.length === 0) throw new Error("Give `plans`, the plan files whose tables list the rows.");
	if (!/^[\w.-]+$/u.test(org)) throw new Error("Give `org`, the one GitHub organization whose merges count.");
	return {
		since,
		org,
		plans: plans.map((plan) => {
			const cut = plan.indexOf("#");
			const path = cut < 0 ? plan : plan.slice(0, cut);
			if (!isAbsolute(path)) throw new Error(`Give ${plan} as an absolute path.`);
			return { path, section: cut < 0 ? "" : plan.slice(cut + 1).trim() };
		}),
	};
}

/** The freeze a task file holds, or nothing when it holds none that reads. */
export function parseFreeze(raw: unknown): Freeze | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const { since, plans, org } = raw as Record<string, unknown>;
	if (typeof since !== "string" || typeof org !== "string" || !Array.isArray(plans)) return undefined;
	if (!plans.every((plan) => typeof plan?.path === "string" && typeof plan.section === "string")) return undefined;
	return { since, org, plans };
}

/** The row ids in the first column of a plan's tables, under `section` and its subsections when one is named. */
export function planRows(markdown: string, section: string): string[] {
	const rows: string[] = [];
	let depth = section === "" ? 1 : 0;
	for (const line of markdown.split("\n")) {
		const heading = /^(#+)\s+(.*?)\s*$/u.exec(line);
		if (heading !== null && section !== "") {
			const level = (heading[1] as string).length;
			if (heading[2] === section) depth = level;
			else if (level <= depth) depth = 0;
		}
		const row = depth > 0 ? /^\|\s*`([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)`\s*\|/u.exec(line)?.[1] : undefined;
		if (row !== undefined) rows.push(row);
	}
	return rows;
}

/** Every row of the plans, failing on a plan that does not read or holds none. */
export function readPlans(plans: PlanSource[]): string[] {
	return plans.flatMap(({ path, section }) => {
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch {
			throw new Error(`The plan ${path} could not be read.`);
		}
		const rows = planRows(text, section);
		if (rows.length === 0)
			throw new Error(`The plan ${path} lists no row${section === "" ? "" : ` under ${section}`}.`);
		return rows;
	});
}

/** The row spelled `slice` in any case, or null when the plan has none. */
export function namedRow(slice: string, rows: string[]): string | null {
	return rows.find((row) => row.toLowerCase() === slice.toLowerCase()) ?? null;
}

/** The row a branch is named after, alone or followed by a suffix, taking the longest that fits. */
export function branchRow(branch: string, rows: string[]): string | null {
	const name = (branch.split(/[/:]/u).at(-1) as string).toLowerCase();
	let found: string | null = null;
	for (const row of rows) {
		if (name !== row.toLowerCase() && !name.startsWith(`${row.toLowerCase()}-`)) continue;
		if (found === null || row.length > found.length) found = row;
	}
	return found;
}

/** Counts the merges since the freeze. `recorded` holds the row a pull request was proposed for, by its URL. */
export function countMerges(
	merges: Merge[],
	freeze: Freeze,
	rows: string[],
	recorded: ReadonlyMap<string, string>,
): { plan: number; other: number } {
	const since = Date.parse(freeze.since);
	let plan = 0;
	let other = 0;
	for (const merge of merges) {
		if (merge.at < since) continue;
		const slice = recorded.get(merge.url.toLowerCase());
		if ((slice === undefined ? branchRow(merge.branch, rows) : namedRow(slice, rows)) === null) other++;
		else plan++;
	}
	return { plan, other };
}

function readStore(path: string, freeze: Freeze): MergeStore {
	try {
		const store = JSON.parse(readFileSync(path, "utf8")) as MergeStore;
		if (store.org === freeze.org && store.since === freeze.since) return store;
	} catch {}
	return { org: freeze.org, since: freeze.since, readAt: 0, merges: [] };
}

/**
 * Every merge since the freeze, kept at `path` so each call asks `search` only for the days since the one before the
 * last read. GitHub answers at most 1000 results per search, so each search covers one day.
 */
export async function readMerges(
	path: string,
	freeze: Freeze,
	now: number,
	search: (day: string) => Promise<Merge[]>,
): Promise<Merge[]> {
	const store = readStore(path, freeze);
	const merges = new Map(store.merges.map((merge) => [merge.url, merge]));
	const from = Math.max(Date.parse(freeze.since), store.readAt - DAY_MS);
	for (let day = Math.floor(from / DAY_MS) * DAY_MS; day <= now; day += DAY_MS) {
		for (const merge of await search(new Date(day).toISOString().slice(0, 10))) merges.set(merge.url, merge);
	}
	const all = [...merges.values()];
	writeFileAtomic(path, JSON.stringify({ ...store, readAt: now, merges: all }), 0o600);
	return all;
}
