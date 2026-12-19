// The pure speech preparation behind voice notes, called directly. No fake server, no session, no sleeping.

import { SPEECH_CHUNK_MAX, speechChunks, speechText } from "../speech.ts";

let fails = 0;
const heading = (title) => {
	console.log(`\n-- ${title}`);
};
const check = (label, ok) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) fails++;
};

heading("session messages");
{
	const status = [
		"\u{1F50A} omp-telegram \u00B7 TTS: Telegram text-to-speech audio",
		"Task: TTS: Telegram text-to-speech audio | Model: anthropic/claude-opus-5-5 | Tmux: 0:9.0",
		"",
		"**\u{1F7E0} Reply wanted**",
		"The app is built.",
		"",
		"`anthropic/claude-opus-5-5 \u00B7 30 in / 10.7k out \u00B7 $0.83`",
		"`17 tools \u00B7 35m 23s`",
	].join("\n");
	check("the head and the usage footer are not read", speechText(status) === "Reply wanted.\nThe app is built.");
	const notice =
		"\u{1F535} \u{1F50A} omp-telegram \u00B7 TTS\nTask: TTS | Model: openai/gpt | Tmux: not attached\n\nStopping.";
	check("a notice head behind its blue light is not read", speechText(notice) === "Stopping.");
	check(
		"a first line is kept when no context line follows it",
		speechText("Plain first line\nsecond line") === "Plain first line.\nsecond line.",
	);
}

heading("markdown");
check(
	"a fence becomes one short spoken line",
	speechText("Before.\n```ts\nconst x = 1;\n```\nAfter.") === "Before.\nCode block skipped.\nAfter.",
);
check(
	"a link keeps its label and drops its target",
	speechText("See [the plan](https://example.com/plan) now.") === "See the plan now.",
);
check("a URL without a host is read as a link", speechText("See https://%zz now.") === "See a link now.");
check(
	"a bare URL is read as its host",
	speechText("Install from https://pippo.tail0b5119.ts.net:8446/voice-lines.apk today.") ===
		"Install from pippo.tail0b5119.ts.net today.",
);
check(
	"emphasis markers are dropped",
	speechText("**bold** and *it* and _also_ and ~~gone~~ and ||hidden||") ===
		"bold and it and also and gone and hidden.",
);
check(
	"inline code keeps its words with underscores read as spaces",
	speechText("Call `notify_voice` now.") === "Call notify voice now.",
);
check(
	"headings, quotes and bullets lose their markers",
	speechText("## Plan\n> quoted\n- first\n* second\n1. third") === "Plan.\nquoted.\nfirst.\nsecond.\n1. third.",
);
check(
	"a table is read row by row without pipes or its rule",
	speechText("| Device | Speed |\n|---|---|\n| M52 | 2x |") === "Device, Speed.\nM52, 2x.",
);
check(
	"a client-side time keeps its fallback text",
	speechText('Sent <tg-time unix="1700000000" format="r">4m ago</tg-time>.') === "Sent 4m ago.",
);
check("middle dots read as pauses", speechText("a \u00B7 b") === "a, b.");
check(
	"a line already ending in punctuation, quoted or not, gets no extra stop",
	speechText('Is it done?\nHe said "yes."\nWait:') === 'Is it done?\nHe said "yes."\nWait:',
);

heading("emoji");
check(
	"pictographs, flags, keycaps and joined sequences are dropped",
	speechText("\u{1F7E2} Done \u{1F468}\u200D\u{1F4BB} \u2764\uFE0F \u{1F1EE}\u{1F1F9} 1\uFE0F\u20E3 ok") === "Done ok.",
);
check(
	"an emoji-only line leaves only the skipped code note",
	speechText("\u{1F389}\n\n```\ncode\n```").trim() === "Code block skipped.",
);
check("empty input is empty", speechText("") === "");

heading("chunks");
{
	check("short text is one chunk", JSON.stringify(speechChunks("One. Two.", 100)) === '["One. Two."]');
	check("blank text has no chunks", speechChunks("  \n ", 100).length === 0);
	const paragraphs = speechChunks(`${"a".repeat(40)}.\n\n${"b".repeat(40)}.`, 60);
	check(
		"paragraphs split before sentences",
		paragraphs.length === 2 && paragraphs[0] === `${"a".repeat(40)}.` && paragraphs[1] === `${"b".repeat(40)}.`,
	);
	const sentences = speechChunks("First sentence here. Second sentence here. Third one.", 45);
	check(
		"a long paragraph splits at sentence ends",
		JSON.stringify(sentences) === '["First sentence here. Second sentence here.","Third one."]',
	);
	const words = speechChunks("alpha beta gamma delta epsilon", 12);
	check(
		"a sentence longer than a chunk splits between words",
		JSON.stringify(words) === '["alpha beta","gamma delta","epsilon"]',
	);
	const giant = speechChunks("x".repeat(25), 10);
	check("a word longer than a chunk is cut", JSON.stringify(giant) === '["xxxxxxxxxx","xxxxxxxxxx","xxxxx"]');
	const long = speechChunks("Word and more words. ".repeat(400));
	check(
		"the default chunk keeps every word within the limit",
		long.every((chunk) => chunk.length <= SPEECH_CHUNK_MAX) &&
			long.join(" ").split(/\s+/).length === "Word and more words. ".repeat(400).trim().split(/\s+/).length,
	);
	check(
		"small paragraphs share a chunk",
		JSON.stringify(speechChunks("One.\n\nTwo.\n\nThree.", 100)) === '["One.\\n\\nTwo.\\n\\nThree."]',
	);
}

if (fails > 0) {
	console.log(`\n${fails} failed`);
	process.exit(1);
}
console.log("\nall passed");
