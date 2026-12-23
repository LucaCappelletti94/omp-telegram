import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addedBranchDependencies,
	branchDependencies,
	describeHeldDependencies,
	gitRepositoryKey,
} from "../manifest.ts";

const git = "https://github.com/owner/traits";
const dependency = (name, branch, extra = {}) => ({
	name,
	git,
	branch,
	path: "Cargo.toml",
	line: 1,
	text: `${name} = {}`,
	...extra,
});

test("branch dependencies are found in every dependency table with the line naming the branch", () => {
	const source = [
		"[package.metadata.docs]",
		'example = { git = "https://github.com/owner/traits", branch = "docs" }',
		"[dependencies]",
		'# traits = { branch = "next" }',
		'renamed = { package = "traits", git = "https://github.com/owner/traits", branch = "next" }',
		'tagged = { git = "https://github.com/owner/traits", tag = "v1" }',
		"[target.'cfg(unix)'.dependencies.traits] # unix",
		'git = "https://github.com/owner/traits"',
		"branch = 'next'",
		'[patch."https://github.com/owner/other"]',
		'"other" = { git = "https://github.com/owner/other", branch = "fix" }',
	].join("\n");
	const parsed = {
		package: { metadata: { docs: { example: { git, branch: "docs" } } } },
		dependencies: { renamed: { package: "traits", git, branch: "next" }, tagged: { git, tag: "v1" } },
		target: { "cfg(unix)": { dependencies: { traits: { git, branch: "next" } } } },
		patch: { "https://github.com/owner/other": { other: { git: "https://github.com/owner/other", branch: "fix" } } },
	};
	assert.deepEqual(
		branchDependencies("Cargo.toml", source, () => parsed).map(({ name, line }) => [name, line]),
		[
			["renamed", 5],
			["traits", 9],
			["other", 11],
		],
	);
});

test("a branch on its own line of an inline table is located, and one spelled with an escape is still reported", () => {
	const source = [
		"[workspace.metadata]",
		"[dependencies]",
		"traits = {",
		'  git = "https://github.com/owner/traits",',
		'  branch = "next",',
		"}",
		'metadata = { git = "https://github.com/owner/traits", branch = "fi\\u0078" }',
	].join("\n");
	const parsed = {
		workspace: { metadata: { example: { git, branch: "docs" } } },
		dependencies: { traits: { git, branch: "next" }, metadata: { git, branch: "fix" } },
	};
	assert.deepEqual(
		branchDependencies("Cargo.toml", source, () => parsed).map(({ name, line, text }) => [name, line, text]),
		[
			["traits", 5, 'branch = "next",'],
			["metadata", 0, ""],
		],
	);
});

test("every spelling of a repository compares equal", () => {
	for (const url of [`${git}/`, `${git}.git`, "ssh://git@github.com/Owner/traits.git"])
		assert.equal(gitRepositoryKey(url), "github.com/owner/traits");
});

test("a base branch excuses every dependency on it and repeats are listed once", () => {
	const head = [
		dependency("traits", "next"),
		dependency("traits", "next", { path: "crates/a/Cargo.toml" }),
		dependency("core", "carried"),
	];
	const base = [dependency("traits", "carried", { git: `${git}.git` })];
	assert.deepEqual(addedBranchDependencies(head, base), [head[0]]);
});

test("the description stays within a card however many dependencies are held", () => {
	assert.equal(describeHeldDependencies([]), "");
	const held = Array.from({ length: 8 }, (_, index) =>
		dependency(`crate-${index}`, "next", { text: "x".repeat(4000) }),
	);
	const text = describeHeldDependencies(held);
	assert.ok(text.includes("3 more") && text.length < 2000);
	assert.ok(describeHeldDependencies([dependency("a", "b", { line: 0, text: "" })]).includes("`Cargo.toml`\n"));
});
