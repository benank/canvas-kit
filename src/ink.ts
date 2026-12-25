import { getStroke } from "perfect-freehand";
import { BBox, Point2, Rect } from "./canvas";

/**
 * Vector ink. A drawing is one SVG string holding many strokes, stored as the
 * text of a canvas text node, so it needs no extra files and still shows (with
 * plain round lines) where the plugin isn't installed.
 *
 * Each stroke keeps its centre line, not its outline: small to store, and exact
 * to erase, move or recolour. Pencil widths are one base-36 character per point.
 */

/** Drawing units per canvas unit: whole numbers in the file, sharp at deep zoom. */
export const UNITS = 20;
export const DRAWING_PREFIX = '<svg class="ck-ink"';
const WIDTH_STEPS = 35;
export const HIGHLIGHT_ALPHA = 0.4;

export type Brush = "pen" | "pencil" | "highlighter";

export interface Stroke {
	brush: Brush;
	/** null = follow the theme's text colour. */
	color: string | null;
	/** Full width in drawing units (for the pencil, the widest it can get). */
	width: number;
	/** x0, y0, x1, y1, ... in whole drawing units. */
	pts: number[];
	/** Pencil only: width at each point, 0..35. */
	widths?: number[];
	/** Snapped shape: drawn with straight segments instead of being smoothed. */
	shape?: "open" | "closed";
}

export interface Drawing {
	/** The window onto the ink that the node's box shows, in drawing units. */
	view: Rect;
	strokes: Stroke[];
}

// ---------- storage ----------

const xmlCache = new WeakMap<Stroke, string>();

export function strokeToXml(s: Stroke): string {
	const cached = xmlCache.get(s);
	if (cached) return cached;
	let d = `M${s.pts[0]} ${s.pts[1]}l`;
	let sep = "";
	const put = (n: number) => {
		d += n < 0 ? String(n) : sep + n;
		sep = " ";
	};
	if (s.pts.length === 2) d += "0 0";
	for (let i = 2; i < s.pts.length; i++) put(s.pts[i] - s.pts[i - 2]);
	if (s.shape === "closed") d += "z";
	let attrs = "";
	if (s.color) attrs += ` stroke="${s.color}"`;
	attrs += ` stroke-width="${s.width}"`;
	if (s.brush === "highlighter") attrs += ` stroke-opacity="${HIGHLIGHT_ALPHA}"`;
	if (s.shape) attrs += ` class="s"`;
	if (s.widths) attrs += ` data-w="${s.widths.map((w) => w.toString(36)).join("")}"`;
	const xml = `<path${attrs} d="${d}"/>`;
	xmlCache.set(s, xml);
	return xml;
}

export function serializeDrawing(d: Drawing): string {
	const { x, y, width, height } = d.view;
	return (
		`${DRAWING_PREFIX} xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}"` +
		` width="${Math.round(width / UNITS)}" height="${Math.round(height / UNITS)}" preserveAspectRatio="none"` +
		` fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
		d.strokes.map(strokeToXml).join("") +
		"</svg>"
	);
}

const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;

function parseStroke(attrs: string): Stroke | null {
	const attr = (name: string) => attrs.match(new RegExp(`(?:^| )${name}="([^"]*)"`))?.[1];
	const nums = attr("d")?.match(/-?\d+/g)?.map(Number);
	const width = Number(attr("stroke-width"));
	if (!nums || nums.length < 4 || nums.length % 2 || !(width > 0)) return null;
	for (let i = 2; i < nums.length; i++) nums[i] += nums[i - 2];
	const pts = nums.length === 4 && nums[0] === nums[2] && nums[1] === nums[3] ? nums.slice(0, 2) : nums;
	const color = attr("stroke");
	const w = attr("data-w");
	const stroke: Stroke = {
		brush: w ? "pencil" : attr("stroke-opacity") ? "highlighter" : "pen",
		color: color && SAFE_COLOR.test(color) ? color : null,
		width,
		pts,
	};
	if (w) {
		stroke.widths = Array.from(w, (c) => parseInt(c, 36) || 0);
		while (stroke.widths.length < pts.length / 2) stroke.widths.push(stroke.widths[stroke.widths.length - 1]);
	}
	if (attr("class") === "s") stroke.shape = attr("d")!.endsWith("z") ? "closed" : "open";
	return stroke;
}

/** Every stroke in a piece of SVG written by strokeToXml(). */
export function parseStrokes(xml: string): Stroke[] {
	return Array.from(xml.matchAll(/<path ([^>]*)\/>/g), (m) => parseStroke(m[1])).filter((s): s is Stroke => !!s);
}

/** `previous` strokes that appear unchanged are reused, so undo only redraws what differs. */
export function parseDrawing(text: string, previous: Stroke[] = []): Drawing | null {
	if (!text.startsWith(DRAWING_PREFIX)) return null;
	const box = text.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/);
	if (!box) return null;
	const known = new Map(previous.map((s) => [strokeToXml(s), s]));
	const strokes: Stroke[] = [];
	for (const m of text.matchAll(/<path ([^>]*)\/>/g)) {
		const s = known.get(m[0]) ?? parseStroke(m[1]);
		known.delete(m[0]); // a repeated stroke still needs its own object
		if (s) strokes.push(s);
	}
	return { view: { x: +box[1], y: +box[2], width: +box[3], height: +box[4] }, strokes };
}

// ---------- outlines ----------

const n1 = (n: number) => Math.round(n * 10) / 10;

/** A curve through the midpoints of the segments, using the points as controls. */
function smoothLine(p: number[]): string {
	const n = p.length;
	if (n === 2) return `M${p[0]} ${p[1]}h0`;
	if (n === 4) return `M${p[0]} ${p[1]}L${p[2]} ${p[3]}`;
	let d = `M${p[0]} ${p[1]}L${(p[0] + p[2]) / 2} ${(p[1] + p[3]) / 2}`;
	for (let i = 2; i < n - 2; i += 2) {
		d += `Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) / 2} ${(p[i + 1] + p[i + 3]) / 2}`;
	}
	return d + `L${p[n - 2]} ${p[n - 1]}`;
}

function straightLine(p: number[], closed: boolean): string {
	let d = `M${p[0]} ${p[1]}`;
	for (let i = 2; i < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
	return closed ? d + "Z" : d;
}

/** The pencil is a filled shape whose edges follow the width at each point. */
function pencilOutline(s: Stroke): string {
	const input: number[][] = [];
	// With thinning 1, perfect-freehand's radius is exactly size * pressure.
	for (let i = 0; i < s.pts.length; i += 2) input.push([s.pts[i], s.pts[i + 1], s.widths![i / 2] / WIDTH_STEPS / 2]);
	const o = getStroke(input, {
		size: s.width, thinning: 1, smoothing: 0.25, streamline: 0, simulatePressure: false, last: true,
	});
	if (o.length < 3) return smoothLine(s.pts);
	let d = `M${n1((o[0][0] + o[1][0]) / 2)} ${n1((o[0][1] + o[1][1]) / 2)}`;
	for (let i = 1; i <= o.length; i++) {
		const a = o[i % o.length];
		const b = o[(i + 1) % o.length];
		d += `Q${n1(a[0])} ${n1(a[1])} ${n1((a[0] + b[0]) / 2)} ${n1((a[1] + b[1]) / 2)}`;
	}
	return d + "Z";
}

const pathCache = new WeakMap<Stroke, string>();

/** SVG path data for a stroke: filled for the pencil, stroked for the others. */
export function strokePath(s: Stroke): string {
	let d = pathCache.get(s);
	if (d === undefined) {
		if (s.widths) d = pencilOutline(s);
		else if (s.shape) d = straightLine(s.pts, s.shape === "closed");
		else d = smoothLine(s.pts);
		pathCache.set(s, d);
	}
	return d;
}

// ---------- capture ----------

/** One pen sample in drawing units; `w` is the width there, 0..1 of the brush. */
export interface Sample extends Point2 {
	w: number;
}

/**
 * Drop samples that don't change the line by more than `tolerance`, but never
 * leave a gap over `maxGap`, so curves stay round. Width counts as a dimension.
 */
export function simplify(samples: Sample[], tolerance: number, maxGap: number, width: number): Sample[] {
	const n = samples.length;
	if (n < 3) return samples.slice();
	const keep = new Uint8Array(n);
	keep[0] = keep[n - 1] = 1;
	const half = width / 2;
	const stack: [number, number][] = [[0, n - 1]];
	while (stack.length) {
		const [a, b] = stack.pop()!;
		if (b - a < 2) continue;
		const p = samples[a];
		const q = samples[b];
		const dx = q.x - p.x;
		const dy = q.y - p.y;
		const dw = (q.w - p.w) * half;
		const len2 = dx * dx + dy * dy + dw * dw;
		let worst = -1;
		let at = -1;
		for (let i = a + 1; i < b; i++) {
			const s = samples[i];
			const ex = s.x - p.x;
			const ey = s.y - p.y;
			const ew = (s.w - p.w) * half;
			const t = len2 ? Math.max(0, Math.min(1, (ex * dx + ey * dy + ew * dw) / len2)) : 0;
			const d = Math.hypot(ex - t * dx, ey - t * dy, ew - t * dw);
			if (d > worst) {
				worst = d;
				at = i;
			}
		}
		const tooLong = Math.hypot(dx, dy) > maxGap;
		if (worst <= tolerance && !tooLong) continue;
		if (worst <= tolerance) at = (a + b) >> 1;
		keep[at] = 1;
		stack.push([a, at], [at, b]);
	}
	return samples.filter((_, i) => keep[i]);
}

export function makeStroke(
	brush: Brush, color: string | null, width: number, samples: Sample[], shape?: Stroke["shape"]
): Stroke {
	const pts: number[] = [];
	const widths: number[] = [];
	for (const s of samples) {
		const x = Math.round(s.x);
		const y = Math.round(s.y);
		const n = pts.length;
		if (n && pts[n - 2] === x && pts[n - 1] === y) continue;
		pts.push(x, y);
		widths.push(Math.max(1, Math.min(WIDTH_STEPS, Math.round(s.w * WIDTH_STEPS))));
	}
	const stroke: Stroke = { brush, color, width: Math.max(1, Math.round(width)), pts };
	if (brush === "pencil" && !shape) stroke.widths = widths;
	else if (brush === "pencil") stroke.brush = "pen";
	if (shape) stroke.shape = shape;
	return stroke;
}

// ---------- geometry ----------

const boundsCache = new WeakMap<Stroke, BBox>();

export function strokeBounds(s: Stroke): BBox {
	let b = boundsCache.get(s);
	if (!b) {
		b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
		for (let i = 0; i < s.pts.length; i += 2) {
			b.minX = Math.min(b.minX, s.pts[i]);
			b.maxX = Math.max(b.maxX, s.pts[i]);
			b.minY = Math.min(b.minY, s.pts[i + 1]);
			b.maxY = Math.max(b.maxY, s.pts[i + 1]);
		}
		const r = s.width / 2;
		b = { minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r };
		boundsCache.set(s, b);
	}
	return b;
}

export function boundsOf(strokes: Iterable<Stroke>): BBox | null {
	let out: BBox | null = null;
	for (const s of strokes) {
		const b = strokeBounds(s);
		out = out
			? {
					minX: Math.min(out.minX, b.minX), minY: Math.min(out.minY, b.minY),
					maxX: Math.max(out.maxX, b.maxX), maxY: Math.max(out.maxY, b.maxY),
				}
			: { ...b };
	}
	return out;
}

const halfWidthAt = (s: Stroke, i: number) =>
	((s.widths ? s.widths[i / 2] / WIDTH_STEPS : 1) * s.width) / 2;

/** Distance from a point to the edge of the ink (0 when on it). */
export function distanceToStroke(s: Stroke, x: number, y: number, giveUpBeyond = Infinity): number {
	const b = strokeBounds(s);
	const away = Math.max(b.minX - x, x - b.maxX, b.minY - y, y - b.maxY);
	if (away > giveUpBeyond) return Infinity;
	const p = s.pts;
	const closed = s.shape === "closed";
	if (p.length === 2) return Math.max(0, Math.hypot(x - p[0], y - p[1]) - halfWidthAt(s, 0));
	let best = Infinity;
	const last = closed ? p.length : p.length - 2;
	for (let i = 0; i < last; i += 2) {
		const j = (i + 2) % p.length;
		const dx = p[j] - p[i];
		const dy = p[j + 1] - p[i + 1];
		const len2 = dx * dx + dy * dy;
		const t = len2 ? Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / len2)) : 0;
		const half = halfWidthAt(s, i) * (1 - t) + halfWidthAt(s, j) * t;
		best = Math.min(best, Math.hypot(x - p[i] - t * dx, y - p[i + 1] - t * dy) - half);
	}
	return Math.max(0, best);
}

export function inPolygon(x: number, y: number, loop: Point2[]): boolean {
	let inside = false;
	for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
		const a = loop[i];
		const b = loop[j];
		if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}

/** The same stroke after x' = x * scale + dx, y' = y * scale + dy. */
export function transformStroke(s: Stroke, dx: number, dy: number, scale = 1): Stroke {
	return {
		...s,
		width: scale === 1 ? s.width : Math.max(1, Math.round(s.width * scale)),
		pts: s.pts.map((v, i) => Math.round(v * scale + (i % 2 ? dy : dx))),
	};
}

/**
 * What is left of a stroke after rubbing a circle over it: `null` if untouched,
 * otherwise the remaining pieces (possibly none).
 */
export function eraseCircle(s: Stroke, cx: number, cy: number, r: number): Stroke[] | null {
	if (distanceToStroke(s, cx, cy, r) >= r) return null;
	// The ends left behind are round and reach half a width past the cut, so cut
	// that much further back: the gap is then as wide as the eraser.
	const mean = s.widths ? s.widths.reduce((a, b) => a + b, 0) / s.widths.length / WIDTH_STEPS : 1;
	r += (s.width * mean) / 2;
	const p = s.shape === "closed" ? [...s.pts, s.pts[0], s.pts[1]] : s.pts;
	const widthAt = (i: number) => s.widths?.[i / 2] ?? WIDTH_STEPS;
	const pieces: { pts: number[]; widths: number[] }[] = [];
	let open: { pts: number[]; widths: number[] } | null = null;
	const add = (x: number, y: number, w: number) => {
		if (!open) pieces.push((open = { pts: [], widths: [] }));
		open.pts.push(Math.round(x), Math.round(y));
		open.widths.push(Math.round(w));
	};
	const inside = (x: number, y: number) => Math.hypot(x - cx, y - cy) < r;
	if (!inside(p[0], p[1])) add(p[0], p[1], widthAt(0));
	for (let i = 0; i + 3 < p.length; i += 2) {
		const [ax, ay, bx, by] = [p[i], p[i + 1], p[i + 2], p[i + 3]];
		const wa = widthAt(i);
		const wb = widthAt(Math.min(i + 2, s.pts.length - 2));
		const dx = bx - ax;
		const dy = by - ay;
		// Where the segment enters and leaves the circle.
		const a = dx * dx + dy * dy;
		const b = 2 * (dx * (ax - cx) + dy * (ay - cy));
		const disc = b * b - 4 * a * ((ax - cx) ** 2 + (ay - cy) ** 2 - r * r);
		if (a > 0 && disc > 0) {
			const root = Math.sqrt(disc);
			const t1 = (-b - root) / (2 * a);
			const t2 = (-b + root) / (2 * a);
			if (t1 > 0 && t1 < 1) {
				add(ax + dx * t1, ay + dy * t1, wa + (wb - wa) * t1);
				open = null;
			}
			if (t2 > 0 && t2 < 1) {
				open = null;
				add(ax + dx * t2, ay + dy * t2, wa + (wb - wa) * t2);
			}
		}
		if (inside(bx, by)) open = null;
		else add(bx, by, wb);
	}
	const lonely = Math.max(s.width, r) / 4;
	return pieces
		.filter((q) => {
			let length = 0;
			for (let i = 2; i < q.pts.length; i += 2) {
				length += Math.hypot(q.pts[i] - q.pts[i - 2], q.pts[i + 1] - q.pts[i - 1]);
			}
			return length > lonely; // crumbs left by the circle's edge
		})
		.map((q) => {
			const piece: Stroke = { ...s, pts: q.pts };
			if (s.widths) piece.widths = q.widths;
			if (s.shape) piece.shape = "open";
			return piece;
		});
}
