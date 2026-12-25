import { boundsOf, Stroke, strokeToXml, parseStrokes, UNITS } from "../ink";
import { Anchor, Quote, quoteAt, settleAnchor } from "./anchor";

/**
 * Ink on a note, and the SVG file it's kept in. Every mark holds on to a stretch
 * of the note's text, and its strokes are stored relative to the box that text
 * filled when they were drawn.
 */

export interface Span {
	from: Anchor;
	to: Anchor;
	/** Covers whole lines of the source, and goes on doing so as they're edited. */
	whole?: boolean;
}

/**
 * How ink follows its text when that wraps differently or grows:
 * - free: keeps its shape, and moves along (handwriting, arrows)
 * - margin: the same, at a fixed distance from the text column
 * - box: stretches to stay around or beside it (circles, brackets)
 * - line: breaks and wraps like the text (underlines)
 */
export type Fit = "free" | "margin" | "box" | "line";

/** Ink that keeps its shape. */
export const isLoose = (fit: Fit) => fit === "free" || fit === "margin";

export interface InkMark {
	id: string;
	kind: "ink";
	fit: Fit;
	/** Null when it's on something other than text, named by `on`. */
	span: Span | null;
	on?: string;
	/** Size of the box it was drawn against, in drawing units. */
	width: number;
	height: number;
	/** Text size then, in pixels. */
	em: number;
	/** Relative to the box's top left corner. */
	strokes: Stroke[];
	/** Where that corner was on the page, so the file also makes sense by itself. */
	at: number[];
}

export interface TextMark {
	id: string;
	kind: "text";
	span: Span;
	color: string;
	/** x, y, width, height of each highlighted line when it was made. */
	at: number[];
}

export type Mark = InkMark | TextMark;

export const NOTE_INK_PREFIX = '<svg class="ck-note"';
export const TEXT_ALPHA = 0.45;

export const newId = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

export const anchorsOf = (m: Mark): Anchor[] => (m.span ? [m.span.from, m.span.to] : []);

// ---------- writing ----------

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\n": "&#10;", "\t": "&#9;" };
const escape = (s: string) => s.replace(/[&<>"\n\t]/g, (c) => ESCAPES[c]);
const NAMES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#10": "\n", "#9": "\t" };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#10|#9);/g, (_, name: string) => NAMES[name]);

function quoteOf(a: Anchor, text: string, gone: boolean): string {
	const { before, after } = (gone && a.lost) || quoteAt(text, a.pos);
	return `${before.length} ${before}${after}`;
}

export function markToXml(m: Mark, text: string): string {
	let attrs = `id="${m.id}"`;
	if (m.span) {
		const { from, to, whole } = m.span;
		attrs += ` data-from="${from.pos}" data-to="${to.pos}"`;
		const gone = isGone(m.span);
		attrs += ` data-start="${escape(quoteOf(from, text, gone))}" data-end="${escape(quoteOf(to, text, gone))}"`;
		if (whole) attrs += ` data-whole="1"`;
	}
	if (m.kind === "text") {
		let rects = "";
		for (let i = 0; i + 3 < m.at.length; i += 4) {
			const [x, y, width, height] = m.at.slice(i, i + 4).map(Math.round);
			rects += `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="3"/>`;
		}
		return `<g ${attrs} data-kind="text" fill="${m.color}" fill-opacity="${TEXT_ALPHA}" stroke="none">${rects}</g>`;
	}
	if (m.on) attrs += ` data-on="${escape(m.on)}"`;
	attrs += ` data-fit="${m.fit}" data-box="${Math.round(m.width)} ${Math.round(m.height)}" data-em="${m.em}"`;
	const [x, y] = m.at.map((v) => Math.round(v * 10) / 10);
	return `<g ${attrs} transform="translate(${x} ${y}) scale(${1 / UNITS})">${m.strokes.map(strokeToXml).join("")}</g>`;
}

export function serializeMarks(marks: Mark[], text: string): string {
	let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
	const grow = (x: number, y: number) => {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	};
	for (const m of marks) {
		if (m.kind === "text") {
			for (let i = 0; i + 3 < m.at.length; i += 4) {
				grow(m.at[i], m.at[i + 1]);
				grow(m.at[i] + m.at[i + 2], m.at[i + 1] + m.at[i + 3]);
			}
			continue;
		}
		const b = boundsOf(m.strokes);
		if (!b) continue;
		grow(m.at[0] + b.minX / UNITS, m.at[1] + b.minY / UNITS);
		grow(m.at[0] + b.maxX / UNITS, m.at[1] + b.maxY / UNITS);
	}
	if (minX > maxX) [minX, minY, maxX, maxY] = [0, 0, 1, 1];
	const [x, y] = [Math.floor(minX) - 8, Math.floor(minY) - 8];
	const [width, height] = [Math.ceil(maxX) + 8 - x, Math.ceil(maxY) + 8 - y];
	// One mark to a line, so a sync tool or a diff can tell them apart.
	return (
		`${NOTE_INK_PREFIX} xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}"` +
		` width="${width}" height="${height}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">\n` +
		marks.map((m) => markToXml(m, text) + "\n").join("") +
		"</svg>\n"
	);
}

// ---------- reading ----------

function readQuote(raw: string | undefined): Quote {
	const m = /^(\d+) ([\s\S]*)$/.exec(unescape(raw ?? ""));
	if (!m) return { before: "", after: "" };
	return { before: m[2].slice(0, +m[1]), after: m[2].slice(+m[1]) };
}

/** Marks from a file, with each anchor put where its words are in `text` now. */
export function parseMarks(file: string, text: string): Mark[] | null {
	if (!file.startsWith(NOTE_INK_PREFIX)) return null;
	const marks: Mark[] = [];
	for (const [, head, body] of file.matchAll(/<g ([^>]*)>([\s\S]*?)<\/g>/g)) {
		const attr = (name: string) => head.match(new RegExp(`(?:^| )${name}="([^"]*)"`))?.[1];
		const id = attr("id");
		if (!id) continue;
		let span: Span | null = null;
		if (attr("data-from") !== undefined) {
			const from: Anchor = { pos: Number(attr("data-from")) || 0, side: 1 };
			const to: Anchor = { pos: Number(attr("data-to")) || 0, side: -1 };
			settleAnchor(from, readQuote(attr("data-start")), text);
			settleAnchor(to, readQuote(attr("data-end")), text);
			// If only one end was found, the other's offset is stale: keep it nearby.
			if (from.lost && !to.lost) from.pos = lineStart(text, to.pos);
			else if (to.lost && !from.lost) to.pos = lineEnd(text, from.pos);
			span = { from, to };
			if (attr("data-whole")) span.whole = true;
			settleSpan(span, text);
		}
		if (attr("data-kind") === "text") {
			const color = attr("fill") ?? "";
			if (!span || !/^#[0-9a-f]{3,8}$/i.test(color)) continue;
			const at = Array.from(body.matchAll(/<rect x="(-?\d+)" y="(-?\d+)" width="(\d+)" height="(\d+)"/g), (r) => r.slice(1).map(Number)).flat();
			marks.push({ id, kind: "text", span, color, at });
			continue;
		}
		const strokes = parseStrokes(body);
		const on = attr("data-on");
		if (!strokes.length || (!span && !on)) continue;
		const [width, height] = (attr("data-box") ?? "").split(" ").map(Number);
		const at = /translate\((-?[\d.]+) (-?[\d.]+)\)/.exec(attr("transform") ?? "");
		const fit = attr("data-fit");
		const mark: InkMark = {
			id, kind: "ink", fit: fit === "box" || fit === "line" || fit === "margin" ? fit : "free", span,
			width: width || 0, height: height || 0, em: Number(attr("data-em")) || 16, strokes,
			at: at ? [+at[1], +at[2]] : [0, 0],
		};
		if (on) mark.on = unescape(on);
		marks.push(mark);
	}
	return marks;
}

/** Its text isn't in the note any more. When only one end is lost, the other still tells where it is. */
export const isGone = (span: Span) => !!(span.from.lost && span.to.lost);

/** Keep a span the right way round, and whole-line spans whole. */
export function settleSpan(span: Span, text: string) {
	const { from, to } = span;
	if (to.pos < from.pos) to.pos = lineEnd(text, from.pos);
	if (!span.whole || isGone(span)) return;
	from.pos = lineStart(text, from.pos);
	to.pos = lineEnd(text, to.pos);
}

export const lineStart = (text: string, pos: number) => (pos > 0 ? text.lastIndexOf("\n", pos - 1) + 1 : 0);

export function lineEnd(text: string, pos: number): number {
	const end = text.indexOf("\n", pos);
	return end < 0 ? text.length : end;
}

// ---------- two devices ----------

/**
 * Combine this device's marks with a file another device has changed. `base` holds
 * the marks both started from. Marks are never changed in place, so a different
 * object means it was changed here. A mark only one side touched keeps that
 * side's version; if both did, this device's wins.
 */
export function mergeMarks(base: Map<string, Mark>, mine: Mark[], theirs: Mark[]): Mark[] {
	const my = new Map(mine.map((m) => [m.id, m]));
	const there = new Set(theirs.map((t) => t.id));
	const out: Mark[] = [];
	for (const t of theirs) {
		const m = my.get(t.id);
		if (m) out.push(base.get(t.id) === m ? t : m);
		else if (!base.has(t.id)) out.push(t); // new there, not deleted here
	}
	// Gone there: stay deleted, unless new or changed here.
	return [...out, ...mine.filter((m) => !there.has(m.id) && base.get(m.id) !== m)];
}
