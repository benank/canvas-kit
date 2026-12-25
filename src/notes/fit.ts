import { boundsOf, Stroke, transformStroke, UNITS } from "../ink";
import { InkMark, isLoose } from "./marks";

/** A box on the page, in CSS pixels from the top left of the scrolled content. */
export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Where the text a mark holds on to is now. */
export interface Place {
	box: Box;
	/** The same, line by line. Only needed for `line` marks. */
	rows: Box[];
	/** Text size, in pixels. */
	em: number;
}

/** Strokes, and the similarity that puts them on the page. */
export interface Placed {
	strokes: Stroke[];
	x: number;
	y: number;
	/** Page pixels per drawing unit. */
	scale: number;
}

/** Text boxes differ by about this much between views without having moved. */
const JITTER = 1.5;

/**
 * One axis: inside the box, positions keep their share of it; outside, their
 * distance to the nearest edge. So a circle still surrounds a paragraph that has
 * grown, with the same margin all round.
 */
export function stretch(v: number, was: number, now: number, scale: number): number {
	if (v <= 0 || was <= 0) return v * scale;
	return v >= was ? now + (v - was) * scale : (v / was) * now;
}

export function placeInk(m: InkMark, place: Place, view: { left: number; right: number }): Placed {
	const { box, rows, em } = place;
	const scale = em / m.em / UNITS;
	const width = box.right - box.left;
	const height = box.bottom - box.top;
	const same = Math.abs(width - m.width * scale) < JITTER && Math.abs(height - m.height * scale) < JITTER;
	if (isLoose(m.fit)) {
		const b = boundsOf(m.strokes)!;
		const [cx, cy] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
		let x = box.left + (same ? 0 : stretch(cx, m.width, width, scale) - cx * scale);
		const y = box.top + (same ? 0 : stretch(cy, m.height, height, scale) - cy * scale);
		// A note in a wide margin still has to be found where there is none.
		x -= Math.max(0, x + b.maxX * scale - view.right);
		x += Math.max(0, view.left - (x + b.minX * scale));
		return { strokes: m.strokes, x, y, scale };
	}
	if (same || (m.fit === "line" && rows.length <= 1 && Math.abs(width - m.width * scale) < JITTER)) {
		return { strokes: m.strokes, x: box.left, y: box.top, scale };
	}
	const k = scale * UNITS;
	const strokes = m.fit === "line" && rows.length > 1
		? m.strokes.flatMap((s) => wrapStroke(s, m, box, rows, k))
		: stretchStrokes(m, width * UNITS, height * UNITS, k);
	return { strokes, x: box.left, y: box.top, scale: 1 / UNITS };
}

/** The ink's outer edges keep their distance to the box, and all between is
 *  spread evenly, so a circle stays round-cornered rather than getting kinks. */
function stretchStrokes(m: InkMark, width: number, height: number, k: number): Stroke[] {
	const b = boundsOf(m.strokes)!;
	const even = (min: number, max: number, was: number, now: number) => {
		const from = stretch(min, was, now, k);
		const by = max > min ? (stretch(max, was, now, k) - from) / (max - min) : k;
		return (v: number) => Math.round(from + (v - min) * by);
	};
	const x = even(b.minX, b.maxX, m.width, width);
	const y = even(b.minY, b.maxY, m.height, height);
	return m.strokes.map((s) => ({
		...s, width: Math.max(1, Math.round(s.width * k)), pts: s.pts.map((v, i) => (i % 2 ? y(v) : x(v))),
	}));
}

/** Lay an underline along text that now takes several lines. */
function wrapStroke(s: Stroke, m: InkMark, box: Box, rows: Box[], k: number): Stroke[] {
	const total = rows.reduce((sum, r) => sum + r.right - r.left, 0) * UNITS;
	const pieces: { row: number; pts: number[]; widths: number[] }[] = [];
	const put = (along: number, y: number, w: number) => {
		let row = 0;
		let x = along;
		while (row < rows.length - 1 && x > (rows[row].right - rows[row].left) * UNITS) {
			x -= (rows[row].right - rows[row].left) * UNITS;
			row++;
		}
		let piece = pieces[pieces.length - 1];
		if (piece?.row !== row) pieces.push((piece = { row, pts: [], widths: [] }));
		const r = rows[row];
		piece.pts.push(
			Math.round((r.left - box.left) * UNITS + x), Math.round((r.bottom - box.top) * UNITS + (y - m.height) * k)
		);
		piece.widths.push(w);
	};
	const { pts } = s;
	for (let i = 0; i < pts.length; i += 2) {
		const w = s.widths?.[i / 2] ?? 0;
		const x = stretch(pts[i], m.width, total, k);
		if (i) {
			// Straight runs hold few points, and each line needs its own.
			const from = stretch(pts[i - 2], m.width, total, k);
			const steps = Math.ceil(Math.abs(x - from) / (8 * UNITS));
			for (let n = 1; n < steps; n++) {
				const t = n / steps;
				const before = s.widths?.[i / 2 - 1] ?? 0;
				put(from + (x - from) * t, pts[i - 1] + (pts[i + 1] - pts[i - 1]) * t, Math.round(before + (w - before) * t));
			}
		}
		put(x, pts[i + 1], w);
	}
	return pieces.map((p) => {
		const piece: Stroke = { ...s, width: Math.max(1, Math.round(s.width * k)), pts: p.pts };
		if (s.widths) piece.widths = p.widths;
		return piece;
	});
}

/** The strokes as they are on the page, in drawing units from its top left. */
export function onPage(p: Placed): Stroke[] {
	return p.strokes.map((s) => transformStroke(s, p.x * UNITS, p.y * UNITS, p.scale * UNITS));
}

/** The reverse: strokes on the page, relative to a box. */
export const relativeTo = (box: Box, strokes: Stroke[]): Stroke[] =>
	strokes.map((s) => transformStroke(s, -box.left * UNITS, -box.top * UNITS));
