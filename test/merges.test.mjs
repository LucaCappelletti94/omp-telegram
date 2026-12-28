// Plan rows, branch matching and the stored merges behind the counts on launch cards. No network and no session.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchRow, countMerges, freezeOf, parseFreeze, planRows, readMerges, readPlans } from "../merges.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};
const dir = mkdtempSync(join(tmpdir(), "merges-test-"));
const DAY = 24 * 60 * 60 * 1000;
const at = (text) => Date.parse(text);

heading("plan rows");
const PLAN = `# Plan
| \`X-EARLY\` | before the section |
## 8. Execution graph
| Slice | Repository |
|---|---|
| \`P-KEYS\` | \`widget\` |
| \`P-KEYS-WEB\` | names \`P-OTHER\` too |
### 8.1 Later rows
| \`C-LAST\` | \`gadget\` |
## 11. After the migration
| \`P-PARKED\` | \`widget\` |
`;
check(
	"a named section gives its own rows and those of its subsections",
	planRows(PLAN, "8. Execution graph").join() === "P-KEYS,P-KEYS-WEB,C-LAST",
);
check(
	"no section gives every row of the file",
	planRows(PLAN, "").join() === "X-EARLY,P-KEYS,P-KEYS-WEB,C-LAST,P-PARKED",
);
check("a missing section gives no row", planRows(PLAN, "9. Elsewhere").length === 0);

heading("branches");
const rows = ["P-KEYS", "P-KEYS-WEB", "C-LAST"];
for (const [branch, row] of [
	["pgcat/p-keys", "P-KEYS"],
	["pgcat/p-keys-parity", "P-KEYS"],
	["pgcat/p-keys-web-hub", "P-KEYS-WEB"],
	["fork:p-keys", "P-KEYS"],
	["pgcat/p-keysmith", null],
	["fix/keys", null],
])
	check(`${branch} matches ${row}`, branchRow(branch, rows) === row);

heading("counts");
const freeze = { since: "2026-01-02T12:00:00Z", plans: [{ path: "/plan.md", section: "" }], org: "acme" };
const merge = (number, branch, time) => ({
	url: `https://github.com/acme/widget/pull/${number}`,
	branch,
	at: at(time),
});
{
	const merges = [
		merge(1, "pgcat/p-keys", "2026-01-02T11:59:59Z"),
		merge(2, "pgcat/p-keys", "2026-01-02T12:00:00Z"),
		merge(3, "fix/typo", "2026-01-03T00:00:00Z"),
		merge(4, "fix/keys-again", "2026-01-03T00:00:00Z"),
		merge(5, "pgcat/p-keys-aside", "2026-01-03T00:00:00Z"),
		merge(6, "pgcat/c-last", "2026-01-03T00:00:00Z"),
	];
	const recorded = new Map([
		["https://github.com/acme/widget/pull/4", "p-keys"],
		["https://github.com/acme/widget/pull/5", "none"],
		["https://github.com/acme/widget/pull/6", "P-UNKNOWN"],
	]);
	const counted = countMerges(merges, freeze, rows, recorded);
	check(
		"a recorded row wins over the branch, a merge without one counts by its branch, and earlier merges are left out",
		counted.plan === 2 && counted.other === 3,
	);
}

heading("stored merges");
{
	const path = join(dir, "api.json");
	const days = [];
	let answers = {};
	const search = async (day) => {
		days.push(day);
		return answers[day] ?? [];
	};
	answers = {
		"2026-01-02": [merge(1, "a", "2026-01-02T13:00:00Z")],
		"2026-01-04": [merge(2, "b", "2026-01-04T01:00:00Z")],
	};
	const first = await readMerges(path, freeze, at("2026-01-04T10:00:00Z"), search);
	check(
		"the first read asks for every day since the freeze",
		days.join() === "2026-01-02,2026-01-03,2026-01-04" && first.length === 2,
	);
	days.length = 0;
	answers["2026-01-04"] = [merge(2, "b", "2026-01-04T01:00:00Z"), merge(3, "c", "2026-01-04T11:00:00Z")];
	const second = await readMerges(path, freeze, at("2026-01-05T10:00:00Z"), search);
	check(
		"a later read asks again from the day before the last one and keeps each merge once",
		days.join() === "2026-01-03,2026-01-04,2026-01-05" && second.length === 3,
	);
	days.length = 0;
	const failed = await readMerges(path, freeze, at("2026-01-06T10:00:00Z"), async () => {
		throw new Error("offline");
	}).then(
		() => false,
		() => true,
	);
	const third = await readMerges(path, freeze, at("2026-01-06T10:00:00Z"), search);
	check("a failed read reports it and leaves the stored merges", failed && third.length === 3);
	days.length = 0;
	const moved = await readMerges(path, { ...freeze, org: "other" }, at("2026-01-03T10:00:00Z"), async (day) => {
		days.push(day);
		return [];
	});
	check("another organization starts over", moved.length === 0 && days.join() === "2026-01-02,2026-01-03");
	days.length = 0;
	await readMerges(
		path,
		{ ...freeze, org: "other", since: "2026-01-01T00:00:00Z" },
		at("2026-01-03T10:00:00Z") + DAY,
		search,
	);
	check("an earlier freeze starts over", days[0] === "2026-01-01");
	writeFileSync(path, "{");
	days.length = 0;
	await readMerges(path, freeze, at("2026-01-02T13:00:00Z"), search);
	check(
		"a torn store starts over",
		days.join() === "2026-01-02" && JSON.parse(readFileSync(path, "utf8")).org === "acme",
	);
}

heading("freeze settings");
{
	const plan = join(dir, "plan.md");
	writeFileSync(plan, PLAN);
	const given = freezeOf("2026-01-02", [`${plan}#8. Execution graph`, plan], "acme");
	check(
		"a plan path may name its section after a hash",
		given.plans[0].path === plan &&
			given.plans[0].section === "8. Execution graph" &&
			given.plans[1].section === "" &&
			readPlans(given.plans).includes("P-PARKED"),
	);
	const refused = (since, plans, org) => {
		try {
			readPlans(freezeOf(since, plans, org).plans);
			return "";
		} catch (error) {
			return error.message;
		}
	};
	check("a freeze needs a readable date", refused("soon", [plan], "acme").includes("`since`"));
	check("a freeze needs a plan by absolute path", refused("2026-01-02", ["plan.md"], "acme").includes("absolute"));
	check("a freeze needs at least one plan", refused("2026-01-02", [], "acme").includes("`plans`"));
	check("a freeze needs one organization name", refused("2026-01-02", [plan], "acme widget").includes("`org`"));
	check("a missing plan file is named", refused("2026-01-02", [join(dir, "gone.md")], "acme").includes("gone.md"));
	const empty = join(dir, "empty.md");
	writeFileSync(empty, "# Nothing here\n");
	check("a plan without rows is named", refused("2026-01-02", [empty], "acme").includes("empty.md lists no row."));
	check("a stored freeze reads back", JSON.stringify(parseFreeze(given)) === JSON.stringify(given));
	for (const [label, raw] of [
		["no freeze", undefined],
		["a null freeze", null],
		["a date that is no text", { ...given, since: 5 }],
		["an organization that is no text", { ...given, org: 5 }],
		["plans that are no list", { ...given, plans: plan }],
		["an empty plan", { ...given, plans: [null] }],
		["a plan without a path", { ...given, plans: [{ section: "" }] }],
		["a plan without a section", { ...given, plans: [{ path: plan }] }],
	])
		check(`${label} reads as none`, parseFreeze(raw) === undefined);
	check("a section without rows is named", refused("2026-01-02", [`${plan}#Nowhere`], "acme").includes("Nowhere"));
}
rmSync(dir, { recursive: true, force: true });

if (fails > 0) {
	console.log(`\n${fails} FAILURE(S)`);
	process.exit(1);
}
console.log("\nALL PASS");
