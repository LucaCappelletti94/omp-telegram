// The pure rendering helpers, called directly. No fake server, no session, no sleeping.

import {
	askFormHtml,
	BUTTON_TEXT_MAX,
	badgeLine,
	buttonText,
	clip,
	clipEnd,
	clockTime,
	duration,
	extractQuestionPreviews,
	fenceFor,
	fitToTelegram,
	isMarkupFailure,
	PREPARED_GITHUB_URL_MAX,
	packRows,
	parsedLength,
	plainStamps,
	preparedGithubUrl,
	preparedPrUrl,
	relativeTime,
	stanceOf,
	TELEGRAM_TEXT_MAX,
	toTelegramHtml,
} from "../render.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};

heading("prepared PR URLs");
{
	const fields = {
		repo: "owner/repo",
		base: "release/1",
		head: "fork:fix/a",
		title: "Fix & test",
		body: "a\n```md\n雪",
		labels: ["bug", "needs review"],
	};
	const prepared = preparedPrUrl(fields);
	const parsed = new URL(prepared.url);
	check(
		"prepared PR URL encodes refs and preserves title body and labels",
		parsed.pathname === "/owner/repo/compare/release%2F1...fork%3Afix%2Fa" &&
			parsed.searchParams.get("body") === fields.body &&
			parsed.searchParams.get("title") === fields.title &&
			parsed.searchParams.get("labels") === "bug,needs review" &&
			parsed.searchParams.get("quick_pull") === "1" &&
			!prepared.pasteBody,
	);
	const empty = preparedPrUrl({ ...fields, body: "", labels: [] });
	const overhead = empty.url.length;
	check(
		"prepared PR URL retains body at the cap",
		!preparedPrUrl({ ...fields, labels: [], body: "a".repeat(PREPARED_GITHUB_URL_MAX - overhead) }).pasteBody,
	);
	const long = preparedPrUrl({ ...fields, labels: [], body: "a".repeat(PREPARED_GITHUB_URL_MAX + 1 - overhead) });
	check(
		"prepared PR URL drops only body above the cap",
		long.pasteBody &&
			!new URL(long.url).searchParams.has("body") &&
			new URL(long.url).searchParams.get("title") === fields.title,
	);
	check(
		"prepared PR URL measures encoded Unicode length",
		preparedPrUrl({ ...fields, body: "雪".repeat(700) }).pasteBody,
	);
}

heading("prepared issue URLs");
{
	const path = "owner/repo/issues/new";
	const prepared = preparedGithubUrl(
		path,
		{ template: "bug.yml", title: "雪 & bug", labels: "bug", details: "line\ntext" },
		["details"],
	);
	const parsed = new URL(prepared.url);
	check(
		"issue URL preserves template and form fields",
		parsed.pathname === `/${path}` &&
			parsed.searchParams.get("details") === "line\ntext" &&
			parsed.searchParams.get("template") === "bug.yml",
	);
	const long = preparedGithubUrl(path, { title: "Bug", details: "雪".repeat(700) }, ["details"]);
	check(
		"issue URL drops oversized form contents",
		long.url.length <= PREPARED_GITHUB_URL_MAX && long.pasteBody && !new URL(long.url).searchParams.has("details"),
	);
	const metadata = preparedGithubUrl(path, { title: "x".repeat(7000), body: "text" }, ["body"]);
	check(
		"prepared URL caps oversized metadata with a bare destination",
		metadata.url === `https://github.com/${path}` && metadata.pasteBody,
	);
	const empty = preparedGithubUrl(path, { body: "" }, ["body"]);
	check(
		"issue URL retains body at the cap",
		!preparedGithubUrl(path, { body: "x".repeat(PREPARED_GITHUB_URL_MAX - empty.url.length) }, ["body"]).pasteBody,
	);
	check(
		"issue URL drops body above the cap",
		preparedGithubUrl(path, { body: "x".repeat(PREPARED_GITHUB_URL_MAX + 1 - empty.url.length) }, ["body"]).pasteBody,
	);
}

heading("markdown to telegram html");
check("bold, italic and strikethrough render", toTelegramHtml("**b** *i* ~~s~~") === "<b>b</b> <i>i</i> <s>s</s>");
check("a heading becomes bold", toTelegramHtml("## Title") === "<b>Title</b>");
check("inline code escapes its contents", toTelegramHtml("`a<b>`") === "<code>a&lt;b&gt;</code>");
check(
	"a fence keeps its language",
	toTelegramHtml("```rust\nlet x = 1;\n```") === '<pre><code class="language-rust">let x = 1;</code></pre>',
);
check("a fence without a language has no code element", toTelegramHtml("```\nplain\n```") === "<pre>plain</pre>");
check("emphasis cannot reach inside code", toTelegramHtml("`a *b* c`") === "<code>a *b* c</code>");
check(
	"snake_case survives single-underscore emphasis",
	toTelegramHtml("call some_long_name now").includes("some_long_name"),
);
check("a quote becomes a blockquote", toTelegramHtml("> quoted") === "<blockquote>quoted</blockquote>");
check(
	"consecutive quote lines merge into one blockquote",
	toTelegramHtml("> one\n> two") === "<blockquote>one\ntwo</blockquote>",
);
check("a spoiler renders", toTelegramHtml("||secret||") === "<tg-spoiler>secret</tg-spoiler>");
check(
	"a link keeps its label and escapes quotes in the href",
	toTelegramHtml('[doc](https://e.com/"q")') === '<a href="https://e.com/&quot;q&quot;">doc</a>',
);
check("a stash marker in the input cannot be forged", !toTelegramHtml("\u00000\u0000 `x`").includes("\u0000"));
check("ampersands escape before anything else", toTelegramHtml("a & b") === "a &amp; b");

heading("repository references");
check(
	"owner/repo#N links to that issue or pull request",
	toTelegramHtml("see connetto-rs/sql-traits#808.") ===
		'see <a href="https://github.com/connetto-rs/sql-traits/issues/808">connetto-rs/sql-traits#808</a>.',
);
check(
	"a reference inside inline code stays code",
	toTelegramHtml("`apache/datafusion-sqlparser-rs#3088`") === "<code>apache/datafusion-sqlparser-rs#3088</code>",
);
check(
	"a reference inside a link label is not linked twice",
	toTelegramHtml("[o/r#5](https://e.com/x)") === '<a href="https://e.com/x">o/r#5</a>',
);
check(
	"a URL fragment is not read as a reference",
	toTelegramHtml("https://e.com/a/b#12 and #158") === "https://e.com/a/b#12 and #158",
);
check("a reference whose number runs into letters is not linked", toTelegramHtml("o/r#5a") === "o/r#5a");
check(
	"a repository name with dots and underscores links whole",
	toTelegramHtml("**rust-lang/rust_analyzer.vim#7**") ===
		'<b><a href="https://github.com/rust-lang/rust_analyzer.vim/issues/7">rust-lang/rust_analyzer.vim#7</a></b>',
);

heading("native ask forms");
{
	const html = askFormHtml(
		[
			{
				id: 'storage"&',
				header: "Storage",
				question: "Choose **storage**",
				recommended: 1,
				options: [
					{ label: 'Agent uses "<local>" & disk', description: "One file", discouraged: true },
					{ label: "Agent uses Postgres", description: "Shared **storage**", preview: "SELECT 1" },
				],
			},
			{
				id: "targets",
				question: "Targets?",
				multi: true,
				options: [{ label: "Linux", description: "Server", lukewarm: true }],
			},
			{ id: "notes", question: "Any notes?", options: [] },
		],
		"Context with `x < y`",
	);
	check(
		"context and question markup reach the form",
		html.includes("<code>x &lt; y</code>") && html.includes("<b>storage</b>"),
	);
	check("a question header reaches the form", html.includes("Storage"));
	check(
		"labels and question ids cannot inject form controls",
		html.includes('name="storage&quot;&amp;"') &&
			html.includes('value="Agent uses &quot;&lt;local&gt;&quot; &amp; disk"'),
	);
	check("the recommendation is preselected", html.includes('value="Agent uses Postgres" checked'));
	check(
		"descriptions and previews reach the terminal",
		html.includes("Shared <b>storage</b>") && html.includes("SELECT 1"),
	);
	check("stance labels reach the terminal", html.includes("(discouraged)") && html.includes("(lukewarm)"));
	check("multiple selections use checkboxes", html.includes('type="checkbox" name="targets"'));
	check(
		"a question without choices accepts labeled text",
		html.includes('<textarea name="notes" aria-label="Any notes?"'),
	);
	const hostile = askFormHtml(
		[
			{
				id: "safe",
				question: "</legend><input name=extra>",
				options: [{ label: "</label><input name=extra>", description: "<script>bad</script>" }],
			},
		],
		"</form><input name=extra>",
	);
	check(
		"prose cannot inject controls or scripts",
		!hostile.includes("<input name=extra>") && !hostile.includes("<script>"),
	);
	check("an unmarked choice is not preselected", !hostile.includes(" checked"));
}

heading("fitting a message to the telegram limit");
{
	const short = "a short message";
	check("text under the limit is untouched", fitToTelegram(short, "") === short);
	check("the kept tail is appended when nothing is cut", fitToTelegram(short, "\n\nfooter") === `${short}\n\nfooter`);

	// Escaping costs nothing on the wire, so 900 ampersands are 900 characters and fit whole.
	const dense = "&".repeat(900);
	check("escaping does not spend the budget", fitToTelegram(dense, "") === dense);

	const long = "&".repeat(5000);
	const cut = fitToTelegram(long, "\n\n`12 in / 34 out`");
	check("an oversized body is cut to fit", parsedLength(toTelegramHtml(cut)) <= TELEGRAM_TEXT_MAX);
	check("the cut says it happened", cut.includes("truncated, full text at the terminal"));
	check("the kept tail survives the cut", cut.endsWith("\n\n`12 in / 34 out`"));
	check("the cut keeps as much as it can", cut.length > 4000);

	const fenced = `\`\`\`\n${"&".repeat(5000)}\n\`\`\``;
	const cutFence = fitToTelegram(fenced, "");
	check("a cut inside a fence closes it", (cutFence.match(/```/g) ?? []).length % 2 === 0);
	check("a closed fence renders as one pre block", (toTelegramHtml(cutFence).match(/<pre>/g) ?? []).length === 1);
	check("a cut fenced body fits", parsedLength(toTelegramHtml(cutFence)) <= TELEGRAM_TEXT_MAX);

	const emoji = "\u{1F600}".repeat(3000);
	const cutEmoji = fitToTelegram(emoji, "");
	const lastUnit = cutEmoji.charCodeAt(cutEmoji.indexOf("\n\n(truncated") - 1);
	check("a cut between surrogate halves is pulled back", lastUnit < 0xd800 || lastUnit > 0xdbff);

	// A cut that lands inside a time stamp would ship the tag as literal text. The stamp starts
	// just under the budget so the longest fitting prefix ends inside it.
	const stamped = `${"x".repeat(4040)} (${relativeTime(0)}) ${"y".repeat(100)}`;
	const cutStamp = fitToTelegram(stamped, "");
	check("the probe cut would land inside the stamp", cutStamp.indexOf("(truncated") > 4040);
	check("a cut never lands inside a time stamp", !cutStamp.includes("<tg-time") || cutStamp.includes("</tg-time>"));

	// A stamp inside code ships escaped rather than as a tag, so its full tag text is on the
	// wire and must spend the budget, or the send goes over 4096 and Telegram refuses it.
	const stamp = `<tg-time unix="1730000000" format="r">07:00</tg-time>`;
	const fencedStamp = `${"A".repeat(4082)}\n\`\`\`\n${stamp}\n\`\`\``;
	check(
		"a stamp inside a fence fits on the wire",
		parsedLength(toTelegramHtml(fitToTelegram(fencedStamp, ""))) <= TELEGRAM_TEXT_MAX,
	);
	const inlineStamp = `${"B".repeat(4082)} \`${stamp}\``;
	check(
		"a stamp inside inline code fits on the wire",
		parsedLength(toTelegramHtml(fitToTelegram(inlineStamp, ""))) <= TELEGRAM_TEXT_MAX,
	);

	// Telegram does not count a stamp's tag markup, so neither may the budget: forty stamped rows
	// whose visible text just fits must go out whole rather than lose rows to markup.
	const row = `${"r".repeat(90)} (${relativeTime(0)})`;
	const rows = Array.from({ length: 40 }, () => row).join("\n");
	const visible = rows.replace(/<tg-time[^>]*>|<\/tg-time>/g, "").length;
	check("the probe's visible text fits while its markup does not", visible <= 4096 && rows.length > 4096);
	check("stamp markup costs nothing in the budget", fitToTelegram(rows, "") === rows);

	// Only the exact stamp grammar is a stamp. A literal that merely starts like one is text in
	// every path: it costs budget, it is never dropped at a cut, and the plain form keeps it.
	const lookalike = `${"z".repeat(4020)} <tg-time example ${"w".repeat(100)}`;
	const cutLookalike = fitToTelegram(lookalike, "");
	check("a stamp-like literal is not dropped at a cut", cutLookalike.includes("<tg-time example"));
	const padded = `${"p".repeat(4090)} <tg-time example>`;
	check("a stamp-like literal costs budget", fitToTelegram(padded, "") !== padded);
	check(
		"the plain form keeps a stamp-like literal and unwraps a real stamp",
		plainStamps(`<tg-time example> and ${relativeTime(0)}`) === `<tg-time example> and ${clockTime(0)}`,
	);
}

heading("classifying a telegram refusal");
check(
	"a text-entity complaint is a markup failure",
	isMarkupFailure('Bad Request: can\'t parse entities: Unsupported start tag "b" at byte offset 12'),
);
check(
	"the older message-text wording is too",
	isMarkupFailure("Bad Request: can't parse message text: Can't find end of the entity starting at byte offset 40"),
);
// The plain retry keeps the same keyboard, so re-sending would repeat the identical request.
check("a keyboard complaint is not", !isMarkupFailure("Bad Request: can't parse reply markup JSON object"));
check(
	"a keyboard complaint naming a tag is not either",
	!isMarkupFailure("Bad Request: can't parse reply markup JSON object: Unsupported start tag"),
);
check("a rate limit is not", !isMarkupFailure("Too Many Requests: retry after 60"));
check("a missing message is not", !isMarkupFailure("Bad Request: message to edit not found"));
check("an unrelated refusal naming a tag is not", !isMarkupFailure("Bad Request: sticker set tag is invalid"));
check("a refusal with no description is not", !isMarkupFailure("no description"));

heading("clipping to a length cap");
check("text under the cap is untouched", clip("abc", 10) === "abc");
check("text at the cap is untouched", clip("abcde", 5) === "abcde");
check("a clip between surrogate halves drops the orphan", clip(`ab${"\u{1F600}"}`, 3) === "ab");
check("a clip on a whole pair keeps it", clip(`ab${"\u{1F600}"}cd`, 4) === `ab${"\u{1F600}"}`);

heading("clipping to a length cap from the end");
check("text under the cap is untouched", clipEnd("abc", 10) === "abc");
check("text at the cap is untouched", clipEnd("abcde", 5) === "abcde");
check("the end is what survives", clipEnd("abcdef", 3) === "def");
check("a clip between surrogate halves drops the orphan", clipEnd(`${"\u{1F600}"}ab`, 3) === "ab");
check("a clip on a whole pair keeps it", clipEnd(`ab${"\u{1F600}"}cd`, 4) === `${"\u{1F600}"}cd`);

heading("budgeting a button label against its marker");
check("a label that fits keeps its marker", buttonText("ok", " (preferable)") === "ok (preferable)");
const longMarked = buttonText("x".repeat(80), " \u{1F7E0} (lukewarm)");
check("a long label yields to the marker", longMarked.endsWith(" \u{1F7E0} (lukewarm)"));
check("a budgeted label fits the cap", longMarked.length <= BUTTON_TEXT_MAX);
check("a budgeted cut never orphans a surrogate", buttonText(`${"x".repeat(59)}\u{1F600}`).length === 59);

heading("packing buttons into rows");
const button = (text) => ({ text, callback_data: "x" });
check("one button is one row", packRows([button("Go")]).length === 1);
check("two short labels share a row", packRows([button("Yes"), button("No")]).length === 1);
check("three tiny labels share a row", packRows([button("Yes"), button("No"), button("Maybe")]).length === 1);
check("a long label takes its own row", packRows([button("Yes"), button("A considerably longer label")]).length === 2);
// Three 8-character labels total 24, exactly the three-up cap. Measured in UTF-16 units
// they would total 48 and never share a row.
check(
	"width is counted in characters, not code units",
	packRows([button("\u{1F600}".repeat(8)), button("\u{1F600}".repeat(8)), button("\u{1F600}".repeat(8))]).length === 1,
);
check("no buttons means no rows", packRows([]).length === 0);

heading("previewing a half-streamed ask");
check(
	"a complete question is read",
	extractQuestionPreviews('{"questions":[{"question":"Ship it?"}]}')[0] === "Ship it?",
);
check(
	"a question cut mid-string is still read",
	extractQuestionPreviews('{"questions":[{"question":"Ship the big rel')[0] === "Ship the big rel",
);
check(
	"escaped quotes survive",
	extractQuestionPreviews('{"question":"Ship the \\"big\\" release?"}')[0] === 'Ship the "big" release?',
);
check("escaped newlines become newlines", extractQuestionPreviews('{"question":"a\\nb"}')[0] === "a\nb");
check("unicode escapes decode", extractQuestionPreviews('{"question":"caf\\u00e9"}')[0] === "caf\u00e9");
check("two questions are read in order", extractQuestionPreviews('{"question":"one"},{"question":"two"}').length === 2);
check("a blank question is skipped", extractQuestionPreviews('{"question":"   "}').length === 0);
check("a truncated unicode escape stops the read", extractQuestionPreviews('{"question":"a\\u00"}')[0] === "a");

heading("option stance");
const opts = [{ label: "a" }, { label: "b", lukewarm: true }, { label: "c", discouraged: true }];
const question = { id: "q", question: "?", options: opts, recommended: 0 };
check("the recommended index is preferable", stanceOf(question, opts[0], 0)?.marker === "(preferable)");
check("a lukewarm option is marked lukewarm", stanceOf(question, opts[1], 1)?.marker.includes("lukewarm") === true);
check("a discouraged option is marked discouraged", stanceOf(question, opts[2], 2)?.marker === "(discouraged)");
check("an unmarked option has no stance", stanceOf({ ...question, recommended: undefined }, opts[0], 0) === null);
check(
	"recommended wins over a contradicting discouraged",
	stanceOf({ ...question, recommended: 2 }, opts[2], 2)?.marker === "(preferable)",
);

heading("elapsed and badge text");
check("under a minute reads in seconds", duration(45_000) === "45s");
check("a whole minute drops the seconds", duration(120_000) === "2m");
check("a part minute keeps the seconds", duration(95_000) === "1m 35s");
check("a whole hour drops the minutes", duration(7_200_000) === "2h");
check("a part hour keeps the minutes", duration(5_400_000) === "1h 30m");
check("a negative elapsed clamps to zero", duration(-5_000) === "0s");
// The stamp is a date_time entity: unix seconds carry the instant, the clock time is what a
// client without the entity shows, and the wire text never changes as time passes.
const stampedAt = Date.UTC(2026, 8, 5, 9, 55, 30);
check(
	"a relative stamp is a tg-time tag with whole seconds and a clock fallback",
	relativeTime(stampedAt) ===
		`<tg-time unix="${Math.floor(stampedAt / 1000)}" format="r">${clockTime(stampedAt)}</tg-time>`,
);
check("a relative stamp is stable across ticks", relativeTime(stampedAt) === relativeTime(stampedAt + 999));
check(
	"a tg-time tag passes through the markdown renderer",
	toTelegramHtml(`done (${relativeTime(stampedAt)}) & <b>`) === `done (${relativeTime(stampedAt)}) &amp; &lt;b&gt;`,
);
check(
	"a tg-time tag escapes the text it carries",
	toTelegramHtml('<tg-time unix="1" format="r">a & b</tg-time>') === '<tg-time unix="1" format="r">a &amp; b</tg-time>',
);
check(
	"a tg-time tag wrapping markup is not a tag at all",
	!toTelegramHtml('<tg-time unix="1" format="r"><b>x</tg-time>').includes("<tg-time"),
);
check(
	"a badge names the folder and the detail",
	badgeLine("\u{1F98A}", "/home/dev/work/subql", "index work", "t1") === "\u{1F98A} subql \u00B7 index work",
);
check(
	"a badge falls back to the tag",
	badgeLine("\u{1F98A}", "/home/dev/work/subql", "", "t1") === "\u{1F98A} subql \u00B7 t1",
);
check(
	"a trailing slash does not empty the folder",
	badgeLine("x", "/home/dev/work/subql/", "d", "t") === "x subql \u00B7 d",
);
check(
	"a badge without an emoji does not open with a space",
	badgeLine("", "/home/dev/work/subql", "index work", "t1") === "subql \u00B7 index work",
);
check(
	"a badge detail cut at 60 never ends on half an emoji",
	badgeLine("x", "/d", `${"a".repeat(59)}\u{1F600}`, "t").isWellFormed(),
);

heading("a fence that survives a fence inside it");
check("plain text takes the shortest fence", fenceFor("no ticks here") === "```");
check("a three-tick run inside forces four", fenceFor("before\n```rust\nlet x = 1;\n```\nafter") === "````");
check("a four-tick run inside forces five", fenceFor("x ```` y") === "`````");
check("an inline pair does not lengthen the fence", fenceFor("call `foo` twice") === "```");
check(
	"a longer fence closes only on its own run",
	toTelegramHtml("````\n```\ninner\n```\n````") === "<pre>```\ninner\n```</pre>",
);
check(
	"a longer fence still keeps its language",
	toTelegramHtml("````md\n```\nx\n```\n````") === '<pre><code class="language-md">```\nx\n```</code></pre>',
);
check("an unclosed fence stays literal", toTelegramHtml("```\nhalf a block").includes("```"));
check("a four-tick fence closed by three stays literal", toTelegramHtml("````\nbody\n```") === "````\nbody\n```");
check(
	"a closing run longer than the opener leaves no stray backtick",
	toTelegramHtml("```\nx\n````") === "<pre>x</pre>",
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
