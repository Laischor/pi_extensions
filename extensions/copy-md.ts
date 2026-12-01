/**
 * Copy the Markdown source of a highlighted transcript selection.
 *
 * Pi's fullscreen UI copies rendered screen lines on selection: Markdown syntax
 * is gone, terminal indentation and soft line wraps come along. This extension
 * takes that clipboard text, finds the matching region in the Markdown source of
 * a message in the session, and replaces the clipboard with just that region.
 *
 * Usage: select text in the transcript, then press Ctrl+Shift+X or run
 * /copy-md. Requires `fullscreenCopyOnSelect: true` (Pi's default), because the
 * rendered selection is the only channel into the highlight.
 */
import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { copyToClipboard } from "@earendil-works/pi-coding-agent";

/* -------------------------------------------------------------------------- */
/* Rendered text -> Markdown source                                            */
/* -------------------------------------------------------------------------- */

export interface MatchResult {
	/** UTF-16 start offset in the source (inclusive). */
	start: number;
	/** UTF-16 end offset in the source (exclusive). */
	end: number;
	/** Fraction of the selection's word characters that were matched (0..1). */
	coverage: number;
	/** True when the normalized selection occurs verbatim in the source. */
	exact: boolean;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const ANSI_CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const INLINE_MARKERS = ["***", "**", "*", "___", "__", "_", "~~", "`"];
const MARKER_WINDOW = 200;
const MAX_CANDIDATES_PER_HEAD = 400;
const MIN_COVERAGE = 0.9;

export function stripAnsi(text: string): string {
	return text.replace(ANSI_OSC, "").replace(ANSI_CSI, "");
}

interface Indexed {
	/** Lowercased word characters only. */
	norm: string;
	/** `map[i]` = UTF-16 offset in the original text of `norm[i]`. */
	map: number[];
}

export function normalize(text: string): Indexed {
	const chars: string[] = [];
	const map: number[] = [];
	let offset = 0;
	for (const char of text) {
		const lower = char.toLowerCase();
		if (WORD_CHAR.test(lower)) {
			chars.push(lower);
			map.push(offset);
		}
		offset += char.length;
	}
	return { norm: chars.join(""), map };
}

interface Alignment {
	matched: number;
	first: number;
	last: number;
}

/** Greedily align `query` against `source.norm` starting at `startIndex`. */
function alignAt(source: Indexed, query: string, startIndex: number): Alignment {
	let i = startIndex;
	let j = 0;
	let first = -1;
	let last = -1;
	while (j < query.length && i < source.norm.length) {
		if (source.norm[i] === query[j]) {
			if (first < 0) first = i;
			last = i;
			i += 1;
			j += 1;
		} else {
			i += 1;
		}
	}
	return { matched: j, first, last };
}

/**
 * Locate a rendered selection in a Markdown source.
 *
 * Both sides are reduced to letters/digits, so `**bold**`, `` `code` `` and
 * soft line wraps no longer matter. Exact substring matches win; otherwise the
 * selection is aligned greedily from anchors, which tolerates characters the
 * renderer adds (bullets, indentation, truncation markers, box drawing).
 */
export function locateInSource(selection: string, source: string, minCoverage = MIN_COVERAGE): MatchResult | undefined {
	const query = normalize(stripAnsi(selection)).norm;
	if (query.length < 3) return undefined;
	const indexed = normalize(source);
	if (indexed.norm.length === 0) return undefined;

	const exactAt = indexed.norm.indexOf(query);
	if (exactAt >= 0) {
		return {
			start: indexed.map[exactAt],
			end: indexed.map[exactAt + query.length - 1] + 1,
			coverage: 1,
			exact: true,
		};
	}

	// Progressively shorter anchors: rendered text may contain characters that
	// never appear in the source, including ones early in the selection.
	const heads = [
		query,
		query.slice(0, Math.max(6, Math.ceil(query.length / 2))),
		query.slice(0, Math.max(4, Math.ceil(query.length / 4))),
	];

	let best: MatchResult | undefined;
	for (const head of heads) {
		let position = indexed.norm.indexOf(head);
		let seen = 0;
		while (position >= 0 && seen < MAX_CANDIDATES_PER_HEAD) {
			seen += 1;
			const alignment = alignAt(indexed, query, position);
			const coverage = alignment.matched / query.length;
			if (alignment.first >= 0 && coverage >= minCoverage) {
				const candidate: MatchResult = {
					start: indexed.map[alignment.first],
					end: indexed.map[alignment.last] + 1,
					coverage,
					exact: false,
				};
				if (
					!best ||
					candidate.coverage > best.coverage ||
					(candidate.coverage === best.coverage && candidate.end - candidate.start < best.end - best.start)
				) {
					best = candidate;
				}
			}
			position = indexed.norm.indexOf(head, position + 1);
		}
		if (best && best.coverage >= 0.999) break;
	}
	return best;
}

function countOccurrences(text: string, marker: string): number {
	let count = 0;
	let position = text.indexOf(marker);
	while (position >= 0) {
		count += 1;
		position = text.indexOf(marker, position + marker.length);
	}
	return count;
}

/** `**` counting ignores `***`, which is its own pair. */
function countMarker(range: string, marker: string): number {
	const scrubbed = marker.includes("*")
		? range.replace(/\*{3,}/g, "")
		: marker.includes("_")
			? range.replace(/_{3,}/g, "")
			: range;
	return countOccurrences(scrubbed, marker);
}

/**
 * Markers are only pulled in from the same paragraph: a `**` on the other side
 * of a blank line belongs to different text, not to the highlighted span.
 */
function paragraphStart(source: string, before: number): number {
	const blank = source.lastIndexOf("\n\n", before);
	const floor = blank < 0 ? 0 : blank + 2;
	return Math.max(floor, before - MARKER_WINDOW);
}

function paragraphEnd(source: string, after: number): number {
	const blank = source.indexOf("\n\n", after);
	const ceiling = blank < 0 ? source.length : blank;
	return Math.min(ceiling, after + MARKER_WINDOW);
}

function findMarker(source: string, marker: string, from: number, direction: 1 | -1): number | undefined {
	if (direction === 1) {
		const position = source.indexOf(marker, from);
		return position >= 0 && position < paragraphEnd(source, from) ? position : undefined;
	}
	const position = source.lastIndexOf(marker, from - marker.length);
	return position >= 0 && position >= paragraphStart(source, from) ? position : undefined;
}

/** Carry non-word characters (punctuation, closing brackets) over from the selection. */
function extendPunctuation(source: string, selection: string, start: number, end: number): [number, number] {
	const text = stripAnsi(selection).replace(/^\s+/, "").replace(/\s+$/, "");
	const firstWord = text.search(WORD_CHAR);
	let lastWord = -1;
	for (let index = text.length - 1; index >= 0; index -= 1) {
		if (WORD_CHAR.test(text[index] ?? "")) {
			lastWord = index;
			break;
		}
	}
	if (firstWord < 0 || lastWord < 0) return [start, end];

	const leading = text.slice(0, firstWord);
	const trailing = text.slice(lastWord + 1);

	let nextEnd = end;
	let matched = 0;
	while (matched < trailing.length && nextEnd < source.length) {
		if (source[nextEnd] === trailing[matched]) {
			nextEnd += 1;
			matched += 1;
		} else if (/\s/.test(source[nextEnd] ?? "")) {
			nextEnd += 1;
		} else {
			break;
		}
	}
	if (matched === trailing.length && trailing.length > 0) end = nextEnd;

	let nextStart = start;
	matched = 0;
	while (matched < leading.length && nextStart > 0) {
		if (source[nextStart - 1] === leading[leading.length - 1 - matched]) {
			nextStart -= 1;
			matched += 1;
		} else if (/\s/.test(source[nextStart - 1] ?? "")) {
			nextStart -= 1;
		} else {
			break;
		}
	}
	if (matched === leading.length && leading.length > 0) start = nextStart;

	return [start, end];
}

/** Pull in the missing opener/closer of `**bold**`, `` `code` ``, and friends. */
function balanceMarkers(source: string, start: number, end: number): [number, number] {
	for (let round = 0; round < 8; round += 1) {
		let changed = false;
		for (const marker of INLINE_MARKERS) {
			// The span begins or ends exactly at a marker: that marker belongs to
			// the styling the user highlighted.
			if (start >= marker.length && source.slice(start - marker.length, start) === marker) {
				start -= marker.length;
				changed = true;
				continue;
			}
			if (source.slice(end, end + marker.length) === marker) {
				end += marker.length;
				changed = true;
				continue;
			}
			if (countMarker(source.slice(start, end), marker) % 2 === 0) continue;

			const closer = findMarker(source, marker, end, 1);
			const opener = findMarker(source, marker, start, -1);
			const closerDistance = closer === undefined ? Number.POSITIVE_INFINITY : closer - end;
			const openerDistance = opener === undefined ? Number.POSITIVE_INFINITY : start - (opener + marker.length);
			if (closerDistance === Number.POSITIVE_INFINITY && openerDistance === Number.POSITIVE_INFINITY) continue;

			if (openerDistance <= closerDistance) {
				start = opener!;
			} else {
				end = closer! + marker.length;
			}
			changed = true;
		}
		if (!changed) break;
	}
	return [start, end];
}

/** Grow a matched range over whole words, punctuation, and paired Markdown markers. */
export function refineRange(source: string, selection: string, match: MatchResult): MatchResult {
	let { start, end } = match;

	while (start > 0 && WORD_CHAR.test(source[start - 1])) start -= 1;
	while (end < source.length && WORD_CHAR.test(source[end])) end += 1;

	[start, end] = extendPunctuation(source, selection, start, end);
	[start, end] = balanceMarkers(source, start, end);

	return { ...match, start, end };
}

/** Final clipboard text: refined range, trimmed, without trailing spaces. */
export function extractMarkdown(source: string, selection: string, match: MatchResult): string {
	const refined = refineRange(source, selection, match);
	return source
		.slice(refined.start, refined.end)
		.replace(/[ \t]+$/gm, "")
		.trim();
}

/* -------------------------------------------------------------------------- */
/* Clipboard + session plumbing                                               */
/* -------------------------------------------------------------------------- */

interface Source {
	role: string;
	text: string;
}

function run(command: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(command, args, { maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
	});
}

async function readClipboard(): Promise<string | null> {
	const attempts: Array<[string, string[]]> =
		process.platform === "darwin"
			? [["pbpaste", []]]
			: process.platform === "win32"
				? [["powershell.exe", ["-NoProfile", "-Command", "Get-Clipboard -Raw"]]]
				: [
						["wl-paste", ["--no-newline"]],
						["xclip", ["-selection", "clipboard", "-o"]],
						["xsel", ["--clipboard", "--output"]],
					];

	for (const [command, args] of attempts) {
		try {
			return await run(command, args);
		} catch {
			// try the next clipboard backend
		}
	}
	return null;
}

type AnyMessage = { role?: string; content?: unknown };

function messageText(message: AnyMessage): string {
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: string; text: string } => {
			return (
				!!block &&
				typeof block === "object" &&
				(block as { type?: unknown }).type === "text" &&
				typeof (block as { text?: unknown }).text === "string"
			);
		})
		.map((block) => block.text)
		.join("\n\n");
}

function markdownSources(ctx: { sessionManager: { getEntries(): unknown[] } }): Source[] {
	const entries = ctx.sessionManager.getEntries();
	const sources: Source[] = [];
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index] as { type?: string; message?: AnyMessage };
		if (entry?.type !== "message" || !entry.message) continue;
		const role = entry.message.role;
		if (role !== "assistant" && role !== "user") continue;
		const text = messageText(entry.message);
		if (text.trim()) sources.push({ role, text });
	}
	return sources;
}

function preview(text: string): string {
	const firstLine = text.split("\n").find((line) => line.trim())?.trim() ?? "";
	return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
}

async function copySelectionMarkdown(ctx: {
	sessionManager: { getEntries(): unknown[] };
	ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
}): Promise<void> {
	const clipboard = (await readClipboard())?.replace(/\r\n/g, "\n") ?? "";
	if (!clipboard.trim()) {
		ctx.ui.notify(
			"Clipboard is empty. Select the text in the transcript first — that puts the rendered text there.",
			"warning",
		);
		return;
	}
	if (normalize(clipboard).norm.length < 6) {
		ctx.ui.notify("Selection is too short to locate in the Markdown. Select a few more words.", "warning");
		return;
	}

	let best: { source: Source; match: MatchResult } | undefined;
	for (const source of markdownSources(ctx)) {
		const match = locateInSource(clipboard, source.text);
		if (!match) continue;
		if (!best || match.coverage > best.match.coverage) best = { source, match };
		if (match.exact) break;
	}

	if (!best) {
		ctx.ui.notify(
			`Could not find that selection in the session's Markdown (${clipboard.trim().length} chars of clipboard text). Select a bit more of it, including the first words.`,
			"error",
		);
		return;
	}

	const markdown = extractMarkdown(best.source.text, clipboard, best.match);
	if (!markdown) {
		ctx.ui.notify("Matched the selection but found no Markdown text for it.", "error");
		return;
	}

	await copyToClipboard(markdown);
	const confidence = best.match.exact ? "exact" : `${Math.round(best.match.coverage * 100)}% match`;
	ctx.ui.notify(
		`Copied ${markdown.length} chars of ${best.source.role} Markdown (${confidence}): ${preview(markdown)}`,
		"info",
	);
}

export default function copyMdExtension(pi: ExtensionAPI): void {
	pi.registerCommand("copy-md", {
		description: "Copy the Markdown source of the selected transcript text",
		handler: async (_args, ctx) => {
			await copySelectionMarkdown(ctx);
		},
	});

	pi.registerShortcut("ctrl+shift+x", {
		description: "Copy the Markdown source of the selected transcript text",
		handler: async (ctx) => {
			await copySelectionMarkdown(ctx);
		},
	});
}
