import { Point2 } from "../canvas";
import { inPolygon, Stroke, strokeBounds, UNITS } from "../ink";
import { Box } from "./fit";
import { Fit, lineEnd, lineStart } from "./marks";

/**
 * What a stroke is about. Ink holds on loosely, to the paragraph or section it's
 * nearest to, and only to particular words when those are circled or underlined.
 */

export interface Word {
	from: number;
	to: number;
	box: Box;
}

export interface Target {
	from: number;
	to: number;
	whole: boolean;
	fit: Fit;
	/** How far the ink is from that text, in pixels. */
	distance: number;
	/** A line down the side, which could also be a tall first letter. */
	side?: boolean;
}

/** Where the text goes from left to right. */
export interface Column {
	left: number;
	right: number;
}

/** Having this share of a paragraph's words means the whole paragraph. Not more,
 *  as an oval drawn round one cuts its corners. */
const MOST = 0.4;

/** Group words, in reading order, into the lines they're shown on. */
export function rowsOf(words: Word[]): Word[][] {
	const rows: Word[][] = [];
	for (const w of words) {
		const last = rows[rows.length - 1]?.[0];
		const middle = (w.box.top + w.box.bottom) / 2;
		if (last && middle > last.box.top && middle < last.box.bottom) rows[rows.length - 1].push(w);
		else rows.push([w]);
	}
	return rows;
}

/**
 * `stroke` is in page units; `words` are those around it, in reading order, and
 * `solids` whatever is there without words, such as pictures.
 */
export function targetOf(
	stroke: Stroke, words: Word[], text: string, em: number, column: Column, solids: Word[] = []
): Target | null {
	if (!words.length && !solids.length) return null;
	const b = strokeBounds(stroke);
	const box = { left: b.minX / UNITS, top: b.minY / UNITS, right: b.maxX / UNITS, bottom: b.maxY / UNITS };
	return circled(stroke, box, words, text) ?? underlined(box, words, text, em) ?? beside(stroke, box, words, text, em)
		?? nearest(stroke, box, [...linesOf(words, text), ...solids], text, em, column);
}

/** One box for each paragraph, list item or table row. */
function linesOf(words: Word[], text: string): Word[] {
	const lines = new Map<number, Word>();
	for (const w of words) {
		const from = lineStart(text, w.from);
		const line = lines.get(from);
		if (!line) {
			lines.set(from, { from, to: lineEnd(text, w.to), box: { ...w.box } });
			continue;
		}
		line.box.top = Math.min(line.box.top, w.box.top);
		line.box.bottom = Math.max(line.box.bottom, w.box.bottom);
	}
	return [...lines.values()];
}

/** Whether ink is in the margin rather than among the text. */
export const inMargin = (ink: Column, column: Column) => {
	const x = (ink.left + ink.right) / 2;
	return x < column.left || x > column.right;
};

function span(first: Word, last: Word, words: Word[], text: string, fit: Fit): Target {
	let { from } = first;
	let { to } = last;
	const lines: [number, number] = [lineStart(text, from), lineEnd(text, to)];
	const picked = (w: Word) => w.from >= first.from && w.to <= last.to;
	const share = (start: number, end: number) => {
		const all = words.filter((w) => w.from >= start && w.to <= end);
		return all.filter(picked).length / Math.max(1, all.length);
	};
	const many = first.box.bottom <= last.box.top;
	const wholeFrom = share(lines[0], lineEnd(text, from)) >= (many ? MOST : 1);
	const wholeTo = share(lineStart(text, to), lines[1]) >= (many ? MOST : 1);
	if (wholeFrom) from = lines[0];
	if (wholeTo) to = lines[1];
	return { from, to, whole: wholeFrom && wholeTo, fit, distance: 0 };
}

const centre = (b: Box): Point2 => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });

function circled(s: Stroke, box: Box, words: Word[], text: string): Target | null {
	const { pts } = s;
	const size = Math.max(box.right - box.left, box.bottom - box.top) * UNITS;
	const gap = Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]);
	if (pts.length < 8 || (s.shape !== "closed" && gap > size * 0.4)) return null;
	const loop: Point2[] = [];
	for (let i = 0; i < pts.length; i += 2) loop.push({ x: pts[i] / UNITS, y: pts[i + 1] / UNITS });
	const inside = words.filter((w) => {
		const c = centre(w.box);
		return inPolygon(c.x, c.y, loop);
	});
	return inside.length ? span(inside[0], inside[inside.length - 1], words, text, "box") : null;
}

function underlined(box: Box, words: Word[], text: string, em: number): Target | null {
	const [width, height] = [box.right - box.left, box.bottom - box.top];
	if (height > em || width < em * 1.2 || width < height * 3) return null;
	const y = (box.top + box.bottom) / 2;
	let best: Word[] | null = null;
	let off = Infinity;
	for (const row of rowsOf(words)) {
		const { top, bottom } = row[0].box;
		if (y < top || y > bottom + em * 0.8 || Math.abs(y - bottom) >= off) continue;
		const over = row.filter((w) => {
			const shared = Math.min(w.box.right, box.right) - Math.max(w.box.left, box.left);
			return shared >= (w.box.right - w.box.left) * 0.4;
		});
		if (!over.length) continue;
		best = over;
		off = Math.abs(y - bottom);
	}
	return best && span(best[0], best[best.length - 1], words, text, "line");
}

/** A bracket or line down the side of the text. */
function beside(s: Stroke, box: Box, words: Word[], text: string, em: number): Target | null {
	const [width, height] = [box.right - box.left, box.bottom - box.top];
	if (height < em * 2 || width > height * 0.9) return null;
	const rows = rowsOf(words).filter((r) => {
		const { y } = centre(r[0].box);
		return y > box.top && y < box.bottom;
	});
	if (!rows.length) return null;
	const all = rows.flat();
	const crossed = all.filter((w) => centre(w.box).x > box.left && centre(w.box).x < box.right);
	const [left, right] = [Math.min(...all.map((w) => w.box.left)), Math.max(...all.map((w) => w.box.right))];
	// A bracket with long arms has both its ends towards the text, unlike an arrow.
	// A small one is more likely a letter.
	if (width > height * 0.5) {
		const toLeft = centre(box).x > (left + right) / 2;
		const ends = [s.pts[0], s.pts[s.pts.length - 2]].map((x) => x / UNITS - centre(box).x);
		if (height < em * 4 || !ends.every((x) => (toLeft ? x < 0 : x > 0))) return null;
	}
	if (crossed.length > all.length * 0.15 || box.right < left - em * 4 || box.left > right + em * 4) return null;
	return { ...span(all[0], all[all.length - 1], words, text, "box"), side: true };
}

/** The paragraph an end of the stroke is level with, or else closest to. Lines
 *  count as wide as the column, or ink in the margin beside a short heading would
 *  go to the long paragraph below it. An arrow is usually drawn towards what it
 *  points at, so its last end counts for a little more. */
function nearest(s: Stroke, box: Box, lines: Word[], text: string, em: number, column: Column): Target {
	const { pts } = s;
	const ends = [[pts[0], pts[1], em], [pts[pts.length - 2], pts[pts.length - 1], 0]];
	let best = lines[0];
	let distance = Infinity;
	for (const line of lines) {
		for (const [px, py, handicap] of ends) {
			const [x, y] = [px / UNITS, py / UNITS];
			const aside = Math.max(column.left - x, 0, x - column.right);
			const d = aside + Math.max(line.box.top - y, 0, y - line.box.bottom) + handicap;
			if (d >= distance) continue;
			best = line;
			distance = d;
		}
	}
	const fit = inMargin(box, column) ? "margin" : "free";
	return { from: lineStart(text, best.from), to: lineEnd(text, best.to), whole: true, fit, distance };
}

export const distanceTo = (b: Box, x: number, y: number) =>
	Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom));
