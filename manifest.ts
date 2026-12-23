/** A git dependency a Cargo manifest takes from a named branch. */
export interface BranchDependency {
	name: string;
	git: string;
	branch: string;
	path: string;
	/** The one-based line of the manifest naming the branch, 0 when it was not found. */
	line: number;
	text: string;
}

const LISTED_DEPENDENCIES = 5;
const LISTED_LINE_LENGTH = 160;

/** The host and path of a git URL, equal for every spelling of one repository. */
export function gitRepositoryKey(url: string): string {
	return url
		.toLowerCase()
		.replace(/^[a-z+]+:\/\//u, "")
		.replace(/^[^/@]*@/u, "")
		.replace(/\/+$/u, "")
		.replace(/\.git$/u, "");
}

/** Finds the line that gives a dependency its branch, inline or in the dependency's own table. */
function branchLine(lines: readonly string[], name: string, branch: string): number {
	let header = "";
	let fallback = 0;
	for (const [index, line] of lines.entries()) {
		const text = line.trim();
		if (text.startsWith("#")) continue;
		if (text.startsWith("[")) header = text.replace(/["'\s]/gu, "").replace(/\].*$/u, "");
		if (!text.includes(`"${branch}"`) && !text.includes(`'${branch}'`)) continue;
		const key = text.replace(/^["']/u, "");
		if (header.endsWith(`.${name}`) || (key.startsWith(name) && /^["']?\s*[.=]/u.test(key.slice(name.length))))
			return index + 1;
		fallback ||= index + 1;
	}
	return fallback;
}

/** Lists the git dependencies a manifest takes from a named branch, patches and target tables included. */
export function branchDependencies(
	path: string,
	source: string,
	parse: (source: string) => unknown,
): BranchDependency[] {
	const lines = source.split(/\r?\n/u);
	const found: BranchDependency[] = [];
	const visit = (value: unknown, name: string): void => {
		if (value === null || typeof value !== "object") return;
		const table = value as Record<string, unknown>;
		if (typeof table.git === "string" && typeof table.branch === "string") {
			const line = branchLine(lines, name, table.branch);
			found.push({
				name,
				git: table.git,
				branch: table.branch,
				path,
				line,
				text: lines[line - 1]?.trim() ?? "",
			});
			return;
		}
		for (const [key, child] of Object.entries(table))
			if (key !== "metadata" || (name !== "package" && name !== "workspace")) visit(child, key);
	};
	visit(parse(source), "");
	return found;
}

/** The dependencies of a head whose repository and branch no base manifest already names, each listed once. */
export function addedBranchDependencies(
	head: readonly BranchDependency[],
	base: readonly BranchDependency[],
): BranchDependency[] {
	const source = ({ git, branch }: BranchDependency) => `${gitRepositoryKey(git)}\n${branch}`;
	const carried = new Set(base.map(source));
	const added = new Map<string, BranchDependency>();
	for (const dependency of head) {
		const key = `${dependency.name}\n${source(dependency)}`;
		if (!carried.has(source(dependency)) && !added.has(key)) added.set(key, dependency);
	}
	return [...added.values()];
}

/** Says which dependencies hold a merge, or nothing without any. */
export function describeHeldDependencies(held: readonly BranchDependency[]): string {
	if (held.length === 0) return "";
	const listed = held.slice(0, LISTED_DEPENDENCIES).map(({ name, branch, path, line, text }) => {
		const shown = text.length > LISTED_LINE_LENGTH ? `${text.slice(0, LISTED_LINE_LENGTH)}…` : text;
		return `- \`${name}\` on branch \`${branch}\`, \`${path}${line ? `:${line}` : ""}\`${shown ? ` \`${shown}\`` : ""}`;
	});
	if (held.length > listed.length) listed.push(`- ${held.length - listed.length} more`);
	return [
		"This head adds git dependencies on branches that are not their repository's default, which holds its merge.",
		...listed,
		"Return them to the default branch in a new commit, which needs its own merge approval.",
	].join("\n");
}
