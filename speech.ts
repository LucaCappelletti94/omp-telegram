import { plainStamps } from "./render.ts";

export const SPEECH_CHUNK_MAX = 1500;

const CONTEXT_LINE = /^Task: .* \| Model: .* \| Tmux: /u;
const CODE_SPAN = /`([^`\n]+)`/gu;
const LINK = /\[([^\]\n]+)\]\((?:[^()\s]|\([^()\s]*\))+\)/gu;
const URL_TEXT = /\bhttps?:\/\/[^\s<>()[\]]+/gu;
const KEYCAP = /[0-9#*]\uFE0F?\u20E3/gu;
const EMOJI =
	/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\uFE0E|\uFE0F|\u200D|\u20E3|[\u{E0020}-\u{E007F}]/gu;
const TABLE_RULE = /^\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/u;

/** A URL read aloud as its host, which is the part a listener can place. */
function spokenUrl(url: string): string {
	const trimmed = url.replace(/[.,;:!?'"]+$/u, "");
	try {
		return new URL(trimmed).hostname + url.slice(trimmed.length);
	} catch {
		return "a link";
	}
}

function spokenInline(line: string): string {
	const codes: string[] = [];
	let work = line.replace(CODE_SPAN, (_match, code: string) => {
		codes.push(code.replace(URL_TEXT, spokenUrl).replaceAll("_", " "));
		return `\uE000${codes.length - 1}\uE001`;
	});
	work = work
		.replace(LINK, "$1")
		.replace(URL_TEXT, spokenUrl)
		.replace(/\*\*(.+?)\*\*/gu, "$1")
		.replace(/__(.+?)__/gu, "$1")
		.replace(/~~(.+?)~~/gu, "$1")
		.replace(/\|\|(.+?)\|\|/gu, "$1")
		.replace(/\*(\S(?:.*?\S)?)\*/gu, "$1")
		.replace(/(^|[^\p{L}\p{N}_])_(\S(?:.*?\S)?)_(?=[^\p{L}\p{N}_]|$)/gu, "$1$2")
		.replaceAll(" \u00B7 ", ", ");
	work = work.replace(/\uE000(\d+)\uE001/gu, (_match, index: string) => codes[Number(index)] ?? "");
	return work.replace(KEYCAP, "").replace(EMOJI, "").replace(/\s+/gu, " ").trim();
}

/**
 * What a listener should hear of a message: the session head and the usage footer go, a fence becomes one short
 * line, links keep their label, bare URLs their host, and Markdown markers, table pipes and emoji go.
 */
export function speechText(message: string): string {
	let lines = plainStamps(message).split("\n");
	if (lines.length >= 2 && CONTEXT_LINE.test(lines[1] ?? "")) lines = lines.slice(2);
	while (lines.length > 0 && (lines.at(-1) ?? "").trim().length === 0) lines.pop();
	while (lines.length > 0 && /^`[^`]+`$/u.test((lines.at(-1) ?? "").trim())) lines.pop();
	const spoken: string[] = [];
	let fence: string | null = null;
	for (const raw of lines) {
		const opening = /^\s*(`{3,}|~{3,})/u.exec(raw)?.[1];
		if (fence !== null) {
			if (opening !== undefined && opening[0] === fence[0] && opening.length >= fence.length) fence = null;
			continue;
		}
		if (opening !== undefined) {
			fence = opening;
			spoken.push("Code block skipped.");
			continue;
		}
		let line = raw.trim();
		if (line.startsWith("|")) {
			if (TABLE_RULE.test(line)) continue;
			line = line
				.split("|")
				.map((cell) => cell.trim())
				.filter((cell) => cell.length > 0)
				.join(", ");
		}
		line = spokenInline(
			line
				.replace(/^#{1,6}\s+/u, "")
				.replace(/^(?:>\s?)+/u, "")
				.replace(/^[-*+]\s+/u, ""),
		);
		// A heading or bullet without a stop would run into the next line when spoken.
		spoken.push(line.length === 0 || /[.!?:;,…]["')\]]*$/u.test(line) ? line : `${line}.`);
	}
	return spoken
		.join("\n")
		.replace(/\n{3,}/gu, "\n\n")
		.trim();
}

/** Pieces of `text` no longer than `max`, cut at paragraphs, then line or sentence ends, then words. */
export function speechChunks(text: string, max = SPEECH_CHUNK_MAX): string[] {
	const pieces: Array<{ text: string; separator: string }> = [];
	for (const paragraph of text.trim().split(/\n\s*\n/u)) {
		const trimmed = paragraph.trim();
		if (trimmed.length === 0) continue;
		let separator = "\n\n";
		const add = (piece: string): void => {
			pieces.push({ text: piece, separator });
			separator = " ";
		};
		if (trimmed.length <= max) {
			add(trimmed);
			continue;
		}
		for (const sentence of trimmed.split(/(?<=[.!?])\s+|\n/u)) {
			if (sentence.length <= max) {
				if (sentence.length > 0) add(sentence);
				continue;
			}
			for (const word of sentence.split(/\s+/u)) {
				for (let start = 0; start < word.length; start += max) add(word.slice(start, start + max));
			}
		}
	}
	const chunks: string[] = [];
	let current = "";
	for (const { text: piece, separator } of pieces) {
		if (current.length === 0) current = piece;
		else if (current.length + separator.length + piece.length <= max) current += separator + piece;
		else {
			chunks.push(current);
			current = piece;
		}
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}
