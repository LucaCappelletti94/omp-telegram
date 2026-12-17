// The pure release and pull-request-opening subscription helpers, called directly. No fake server, no session.

import {
	buildOpeningQuery,
	crateDependenciesOf,
	crateVersionsOf,
	filterMatches,
	meetsRequires,
	nextOpening,
	nextRelease,
	parseOpeningQuery,
	parseReleaseQuery,
	subscriptionId,
} from "../subscriptions.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};

heading("crates.io versions");
{
	const versions = crateVersionsOf(
		{
			versions: [
				{ num: "1.0.0+build-7", created_at: "2026-12-17T06:07:49.999532Z", yanked: false },
				{ num: "1.0.0-rc.1", created_at: "2026-12-10T00:00:00Z", yanked: false },
			],
		},
		"demo",
	);
	check(
		"a version with a dash only in its build metadata is no pre-release, and a dash before it is",
		versions?.[0].prerelease === false && versions?.[1].prerelease === true,
	);
	check("a version links to its crates.io page", versions?.[0].url === "https://crates.io/crates/demo/1.0.0+build-7");
	check(
		"an answer missing a field, a null entry or an unreadable time is no list of versions",
		crateVersionsOf({ versions: [{ num: "1.0.0", yanked: false }] }, "demo") === null &&
			crateVersionsOf({ versions: [null] }, "demo") === null &&
			crateVersionsOf({ versions: [{ num: "1.0.0", created_at: "yesterday", yanked: false }] }, "demo") === null &&
			crateVersionsOf({ errors: [{ detail: "Not Found" }] }, "demo") === null,
	);
	check(
		"a dependency list with a malformed entry is no dependency list",
		crateDependenciesOf({ dependencies: [{ crate_id: "cc", req: "^1" }] })?.[0].crate === "cc" &&
			crateDependenciesOf({ dependencies: [null] }) === null &&
			crateDependenciesOf({ dependencies: [{ crate_id: "cc" }] }) === null &&
			crateDependenciesOf({ errors: [] }) === null,
	);
}

heading("requires predicate");
{
	const deps = [
		{ crate: "sqlcipher_src", req: "= 422.0.0" },
		{ crate: "cc", req: "^1" },
	];
	check(
		"a requirement matches across dash and underscore, case and spaces",
		meetsRequires({ crate: "SQLCipher-src", req: "=422.0.0" }, deps),
	);
	check("a different requirement does not match", !meetsRequires({ crate: "sqlcipher-src", req: "=421.0.0" }, deps));
	check("a crate alone matches any requirement on it", meetsRequires({ crate: "cc", req: null }, deps));
	check("an absent crate does not match", !meetsRequires({ crate: "libc", req: null }, deps));
}

heading("next release");
{
	const v = (version, publishedAt, extra = {}) => ({
		version,
		publishedAt,
		yanked: false,
		prerelease: version.includes("-"),
		url: `u/${version}`,
		...extra,
	});
	const versions = [
		v("0.7.3", "2026-12-20T00:00:00Z"),
		v("0.7.2-rc.1", "2026-12-19T00:00:00Z"),
		v("0.7.1", "2026-12-18T00:00:00Z", { yanked: true }),
		v("0.7.0", "2026-12-02T00:00:00Z"),
	];
	const base = { checked: "2026-12-02T00:00:00Z", prereleases: false, requires: null };
	const plain = nextRelease(base, versions, () => undefined);
	check(
		"the first version after the subscription that is neither yanked nor an unasked pre-release is reported",
		plain.report?.version === "0.7.3" && plain.missing === null,
	);
	check(
		"an asked-for pre-release is reported before a later stable version",
		nextRelease({ ...base, prereleases: true }, versions, () => undefined).report?.version === "0.7.2-rc.1",
	);
	check(
		"nothing newer than the subscription reports nothing and keeps its mark",
		nextRelease({ ...base, checked: "2026-12-20T00:00:00Z" }, versions, () => undefined).report === null,
	);
	const requires = { crate: "sqlcipher-src", req: "=422.0.0" };
	const waiting = nextRelease({ ...base, requires }, versions, () => undefined);
	check(
		"a version whose dependencies are unknown stops the scan before it",
		waiting.report === null && waiting.missing === "0.7.3" && waiting.checked === "2026-12-19T00:00:00Z",
	);
	const mismatch = nextRelease({ ...base, requires }, versions, () => [{ crate: "sqlcipher-src", req: "=421.0.0" }]);
	check(
		"a version failing the predicate is passed over and marked examined",
		mismatch.report === null && mismatch.missing === null && mismatch.checked === "2026-12-20T00:00:00Z",
	);
	const matched = nextRelease({ ...base, requires }, versions, (version) =>
		version === "0.7.3" ? [{ crate: "sqlcipher-src", req: "=422.0.0" }] : undefined,
	);
	check("a version meeting the predicate is reported", matched.report?.version === "0.7.3");
	const github = { ...base, registry: "github", checked: "2026-12-02T00:00:00Z" };
	const tagged = [v("v2.0.0", "2026-12-19T00:00:00Z", { prerelease: true }), v("v1.0.0", "2026-12-02T00:00:00Z")];
	const passed = nextRelease(github, tagged, () => undefined);
	const promoted = nextRelease(
		{ ...github, checked: passed.checked },
		[{ ...tagged[0], prerelease: false }, tagged[1]],
		() => undefined,
	);
	check(
		"a GitHub pre-release passed over is reported once its flag is cleared",
		passed.report === null && promoted.report?.version === "v2.0.0",
	);
	check(
		"a subscription to a package without versions reports its first one",
		nextRelease({ ...base, checked: "" }, [v("0.1.0", "2026-12-01T00:00:00Z")], () => undefined).report?.version ===
			"0.1.0",
	);
}

heading("GitHub releases and pull requests");
{
	const releases = parseReleaseQuery(
		{
			data: {
				r0: {
					releases: {
						nodes: [
							{ tagName: "v2", isPrerelease: false, isDraft: true, publishedAt: null, url: "d" },
							{ tagName: "v1", isPrerelease: true, isDraft: false, publishedAt: "2026-12-17T06:07:31Z", url: "p" },
						],
					},
				},
				r1: null,
				r2: { releases: { nodes: [null] } },
			},
			errors: [{ type: "NOT_FOUND", path: ["r1"], message: "Could not resolve to a Repository" }],
		},
		["r0", "r1", "r2"],
	);
	check(
		"a draft release is never a version",
		releases?.get("r0").items.length === 1 && releases.get("r0").items[0].prerelease === true,
	);
	check("a repository GitHub does not find is gone", releases?.get("r1").gone === true);
	check(
		"a list holding a null node is not returned and not gone",
		releases?.get("r2").items === null && releases.get("r2").gone === false,
	);
	check(
		"an answer without data fails as a whole",
		parseReleaseQuery({ errors: [{ message: "rate" }] }, ["r0"]) === null,
	);
	check(
		"a release missing a field makes its list unread",
		parseReleaseQuery({ data: { r0: { releases: { nodes: [{ tagName: "v1", isDraft: false }] } } } }, ["r0"]).get("r0")
			.items === null,
	);
	check(
		"names reach the query as JSON strings",
		buildOpeningQuery([{ alias: "r0", owner: "a", name: ".github" }]).includes(
			'repository(owner: "a", name: ".github")',
		),
	);

	const prNode = (number, extra = {}) => ({
		number,
		url: `https://github.com/a/b/pull/${number}`,
		title: "Update sqlcipher-src to 422.0.0",
		state: "OPEN",
		isDraft: false,
		headRefName: "upstream/sqlcipher-src-422",
		author: { login: "LucaCappelletti94" },
		labels: { nodes: [{ name: "Dependencies" }] },
		...extra,
	});
	const prs = parseOpeningQuery(
		{ data: { r0: { pullRequests: { nodes: [prNode(12), prNode(11, { author: null }), prNode(10)] } } } },
		["r0"],
	).get("r0").items;
	const unread = (node) =>
		parseOpeningQuery({ data: { r0: { pullRequests: { nodes: [node] } } } }, ["r0"]).get("r0").items === null;
	check(
		"a pull request missing a field or holding a nameless label makes its list unread",
		unread({ ...prNode(1), labels: null }) && unread({ ...prNode(1), labels: { nodes: [{ name: null }] } }),
	);
	const none = { author: null, head: null, label: null, title: null };
	check("a pull request whose author was deleted has no author", prs[1].author === null);
	check(
		"author and label match whole and ignoring case, head and title as contained text",
		filterMatches({ author: "lucacappelletti94", label: "dependencies", head: "SQLCIPHER", title: "422.0" }, prs[0]) &&
			!filterMatches({ ...none, author: "Luca" }, prs[0]) &&
			!filterMatches({ ...none, label: "Depend" }, prs[0]) &&
			!filterMatches({ ...none, head: "main" }, prs[0]) &&
			!filterMatches({ ...none, title: "bump" }, prs[0]),
	);
	check("a filter on the author never matches a deleted author", !filterMatches({ ...none, author: "ghost" }, prs[1]));
	const bot = { ...prs[0], author: "dependabot" };
	check(
		"an author filter names a bot as GitHub's web page or gh does",
		filterMatches({ ...none, author: "dependabot[bot]" }, bot) &&
			filterMatches({ ...none, author: "app/dependabot" }, bot),
	);
	const watch = { ...none, id: "x", owner: "a", name: "b", by: "s", at: 0, after: 10 };
	check(
		"the oldest matching pull request opened after the subscription is the one reported",
		nextOpening(watch, prs)?.number === 11,
	);
	check(
		"a pull request numbered at or below the mark never counts",
		nextOpening({ ...watch, after: 12 }, prs) === null,
	);
}

heading("subscription ids");
{
	const first = subscriptionId(["a", "b"], [null, "x"]);
	const again = subscriptionId(["a", "b"], [null, "x"]);
	check(
		"the same filter gives the same id, a different one another",
		first === again && first !== subscriptionId(["a", "b"], ["x", null]),
	);
}

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
