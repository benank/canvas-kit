import { StrokeCapture } from "../capture";
import { Point2 } from "../canvas";
import { Space } from "../drawing";
import { Brush, distanceToStroke, eraseCircle, inPolygon, Stroke, transformStroke, UNITS } from "../ink";
import { Tool } from "../input";
import { LiveLayer } from "../live";
import { BrushSettings, CanvasKitSettings } from "../settings";
import { Anchor } from "./anchor";
import { Column, distanceTo, inMargin, rowsOf, Target, targetOf, Word } from "./classify";
import { Box, relativeTo } from "./fit";
import { boxOfMark, boxOfStrokes, headAt, InkLayer, shiftStrokes, thingAt } from "./layer";
import { InkMark, isLoose, Mark, newId, Span, TextMark } from "./marks";
import { NoteInk } from "./store";
import { NoteText } from "./textmap";

/** What the tools get to work with: one note, in one pane, as it's shown now. */
export interface NoteContext {
	readonly ink: NoteInk;
	readonly text: NoteText;
	readonly layer: InkLayer;
	readonly live: LiveLayer;
	readonly win: Window;
	settings: CanvasKitSettings;
	hideOptions(): void;
	/** Show these as selected, with a menu. */
	/** With `reveal`, bring it into view if part of it isn't. */
	select(picked: Picked | null, reveal?: boolean): void;
	readonly picked: Picked | null;
}

/** Selected ink: whole marks, or some strokes of them (as the layer returns them). */
export type Picked = Map<string, Set<Stroke> | "all">;

/** Page pixels, with drawing precision. */
export const PAGE: Space = { x: 0, y: 0, k: UNITS };

/** Writing goes on in the same mark for this long, and this close by. */
const GOING_ON_MS = 1200;
/** In the margin, the next line of a note may take longer, and starts lower down. */
const NEXT_LINE_MS = 10_000;

// ---------- making marks ----------

const spanOf = (t: { from: number; to: number; whole?: boolean }): Span => ({
	from: { pos: t.from, side: 1 }, to: { pos: t.to, side: -1 }, ...(t.whole ? { whole: true } : {}),
});

/** What's in the note around a box. Looks further when there's nothing. */
function near(text: NoteText, box: Box, em: number): { words: Word[]; solids: Word[] } {
	for (const reach of [4 * em, 40 * em, Infinity]) {
		const [top, bottom] = [box.top - reach, box.bottom + reach];
		const [words, solids] = [text.words(top, bottom), text.solids(top, bottom)];
		if (words.length || solids.length) return { words, solids };
	}
	return { words: [], solids: [] };
}

interface Made {
	mark: InkMark;
	distance: number;
	side?: boolean;
}

/** Turn strokes on the page into a mark that holds on to what they're about. */
export function makeInkMark(text: NoteText, strokes: Stroke[], id = newId()): Made | null {
	const area = boxOfStrokes(strokes);
	if (!area) return null;
	text.refresh();
	const em = text.em();
	const make = (rest: Pick<InkMark, "span" | "fit" | "on">): InkMark | null => {
		const box = boxOfMark(text, rest);
		return box && {
			id, kind: "ink", ...rest, em, strokes: relativeTo(box, strokes), at: [box.left, box.top],
			width: (box.right - box.left) * UNITS, height: (box.bottom - box.top) * UNITS,
		};
	};
	const on = (thing: string, fit: InkMark["fit"], distance: number): Made => ({
		mark: make({ span: null, on: thing, fit })!, distance,
	});
	const y = (area.top + area.bottom) / 2;
	const thing = thingAt(text, (area.left + area.right) / 2, y);
	if (thing) return on(thing, thing.startsWith("image") ? "box" : "free", 0);
	const column = text.column();
	const { words, solids } = near(text, area, em);
	const found = strokes.length === 1
		? targetOf(strokes[0], words, text.text(), em, column, solids)
		: loosely(strokes, area, words, solids, text.text(), em, column);
	const head = headAt(text, y);
	const aside = Math.max(column.left - area.right, 0, area.left - column.right);
	if (head && (!found || found.distance > aside + em)) return on(head, inMargin(area, column) ? "margin" : "free", aside);
	const mark = found && make({ span: spanOf(found), fit: found.fit });
	return mark ? { mark, distance: found.distance, side: found.side } : on("page", "free", Infinity);
}

/** Several strokes that belong together: they stay with what the first was next to,
 *  unless a later one is clearly nearer to something, like an arrow added to a note. */
function loosely(
	strokes: Stroke[], area: Box, words: Word[], solids: Word[], source: string, em: number, column: Column
): Target | null {
	let best: Target | null = null;
	for (const s of strokes) {
		const t = targetOf(s, words, source, em, column, solids);
		if (t && (!best || t.distance < best.distance - em)) best = t;
	}
	if (!best) return null;
	const from = best.from ? source.lastIndexOf("\n", best.from - 1) + 1 : 0;
	const end = source.indexOf("\n", best.to);
	return {
		from, to: end < 0 ? source.length : end, whole: true, distance: best.distance,
		fit: inMargin(area, column) ? "margin" : "free",
	};
}

const gapBetween = (a: Box, b: Box) =>
	Math.hypot(Math.max(a.left - b.right, b.left - a.right, 0), Math.max(a.top - b.bottom, b.top - a.bottom, 0));

/** Replace, add or drop marks by id, keeping the order. */
export function replaced(marks: Mark[], by: Map<string, Mark | null>): Mark[] {
	const next = marks.flatMap((m) => (by.has(m.id) ? by.get(m.id) ?? [] : m));
	const known = new Set(marks.map((m) => m.id));
	for (const [id, m] of by) if (m && !known.has(id)) next.push(m);
	return next;
}

// ---------- pens ----------

export class NotePen implements Tool {
	readonly fingers = false;
	private capture: StrokeCapture | null = null;
	/** The writing that may still be going on. */
	private last: { id: string; at: number; side?: boolean } | null = null;
	/** Highlighting words, from the one it started on. */
	private words: { from: Word; at: Point2; all: Word[]; found: { from: number; to: number } | null } | null = null;

	constructor(protected ctx: NoteContext, private brush: Brush) {}

	private get options(): BrushSettings {
		return this.ctx.settings.note.brushes[this.brush];
	}

	down(e: PointerEvent) {
		const { ctx } = this;
		ctx.hideOptions();
		ctx.select(null);
		ctx.text.refresh();
		if (this.brush === "highlighter" && this.startWords(ctx.text.toPage(e))) return this.draw();
		const { steadiness, snapShapes } = ctx.settings;
		this.capture = new StrokeCapture({
			brush: this.brush, color: this.options.color, width: this.options.size * UNITS, space: PAGE, scale: ctx.text.view.scale,
			steadiness, snapShapes, win: ctx.win, toPoint: (p) => ctx.text.toPage(p), redraw: () => this.draw(),
		}, e);
		this.draw();
	}

	move(e: PointerEvent, all: PointerEvent[]) {
		if (this.words) {
			this.growWords(this.ctx.text.toPage(e));
			this.draw();
		} else if (this.capture?.move(e, all)) {
			this.draw(e.getPredictedEvents?.() ?? []);
		}
	}

	up() {
		const stroke = this.capture?.end();
		const found = this.words?.found;
		this.cancel();
		if (stroke) this.commit(stroke);
		else if (found) this.highlight(found);
	}

	cancel() {
		this.capture?.stop();
		this.capture = null;
		this.words = null;
		this.ctx.live.clear();
	}

	hover(e: PointerEvent | null) {
		const { live, text } = this.ctx;
		live.clear();
		if (e) live.ring(text.toPage(e), this.options.size / 2);
	}

	private draw(predicted: PointerEvent[] = []) {
		const { live, text } = this.ctx;
		live.clear();
		if (this.capture) live.strokes([this.capture.current(predicted)], PAGE);
		if (this.words?.found) live.rows(text.rows(this.words.found.from, this.words.found.to), this.options.color ?? "#f7ee7f");
	}

	// ---------- ink ----------

	private commit(stroke: Stroke) {
		const { ink, text, layer } = this.ctx;
		const now = performance.now();
		const em = text.em();
		const column = text.column();
		const box = boxOfStrokes([stroke])!;
		const goingOn = this.last && ink.marks.find((m) => m.id === this.last!.id);
		const strokes = goingOn ? layer.strokesOf(goingOn.id) : [];
		const area = boxOfStrokes(strokes);
		const gap = area ? gapBetween(area, box) : Infinity;
		const small = Math.max(box.right - box.left, box.bottom - box.top) < em * 2.5;
		const quick = now - (this.last?.at ?? -Infinity) < GOING_ON_MS && gap < em && small;
		const nextLine = area && box.left < area.right && box.right > area.left && gap < em * 3
			&& now - (this.last?.at ?? -Infinity) < NEXT_LINE_MS && inMargin(box, column) && inMargin(area, column);
		const near = (gap < em * 1.6 || nextLine) && !this.last?.side;
		let made = quick ? null : makeInkMark(text, [stroke]);
		// Handwriting is many strokes, and has to stay in one piece.
		if (goingOn && (quick || (made && isLoose(made.mark.fit) && near))) {
			made = makeInkMark(text, [...strokes, stroke], goingOn.id);
		}
		if (!made) return;
		ink.change(replaced(ink.marks, new Map([[made.mark.id, made.mark]])));
		// Only loose ink goes on: a circle or an underline is finished in one stroke.
		// A short line beside the text may be a bracket, or the first letter of a note.
		const goesOn = isLoose(made.mark.fit) || (made.side && small);
		this.last = goesOn ? { id: made.mark.id, at: now, side: made.side } : null;
	}

	// ---------- highlighting words ----------

	private startWords(at: Point2): boolean {
		const { text } = this.ctx;
		const em = text.em();
		const all = text.words(at.y - em * 2, at.y + em * 2);
		const from = closest(all, at);
		if (!from || distanceTo(from.box, at.x, at.y) > em * 0.6) return false;
		this.words = { from, at, all, found: null };
		return true;
	}

	private growWords(at: Point2) {
		const w = this.words!;
		const { text } = this.ctx;
		if (Math.hypot(at.x - w.at.x, at.y - w.at.y) < 4 && !w.found) return;
		const row = w.from.box;
		const height = row.bottom - row.top;
		if (at.y > row.top - height * 0.8 && at.y < row.bottom + height * 0.8) {
			// Along one line, however wobbly: the words mostly covered.
			const [left, right] = [Math.min(at.x, w.at.x), Math.max(at.x, w.at.x)];
			const line = rowsOf(w.all).find((r) => r.includes(w.from)) ?? [];
			const over = line.filter((x) =>
				Math.min(right, x.box.right) - Math.max(left, x.box.left) >= Math.min((x.box.right - x.box.left) * 0.35, 12));
			if (over.length) w.found = { from: over[0].from, to: over[over.length - 1].to };
			return;
		}
		const to = closest(text.words(at.y - height * 2, at.y + height * 2), at);
		if (to) w.found = { from: Math.min(w.from.from, to.from), to: Math.max(w.from.to, to.to) };
	}

	private highlight({ from, to }: { from: number; to: number }) {
		const { ink, text } = this.ctx;
		const color = this.options.color ?? "#f7ee7f";
		const by = new Map<string, Mark | null>();
		// Colouring the same words again replaces what was there, or extends it.
		for (const m of ink.marks) {
			if (m.kind !== "text" || m.span.from.pos >= to || m.span.to.pos <= from) continue;
			const [start, end] = [m.span.from.pos, m.span.to.pos];
			if (m.color === color) {
				from = Math.min(from, start);
				to = Math.max(to, end);
				by.set(m.id, null);
			} else {
				cutText(m, from, to, text).forEach((left, i) => by.set(i ? left.id : m.id, left));
				if (!by.has(m.id)) by.set(m.id, null);
			}
		}
		const mark = makeTextMark(text, from, to, color);
		by.set(mark.id, mark);
		ink.change(replaced(ink.marks, by));
	}
}

function closest(words: Word[], at: Point2): Word | undefined {
	let best: Word | undefined;
	let least = Infinity;
	for (const w of words) {
		// The line under the pen counts for more than the distance along it.
		const dy = Math.max(w.box.top - at.y, 0, at.y - w.box.bottom);
		const dx = Math.max(w.box.left - at.x, 0, at.x - w.box.right);
		if (dy * 8 + dx < least) {
			best = w;
			least = dy * 8 + dx;
		}
	}
	return best;
}

export function makeTextMark(text: NoteText, from: number, to: number, color: string, id = newId()): TextMark {
	const at = text.rows(from, to).flatMap((r) => [r.left, r.top, r.right - r.left, r.bottom - r.top]);
	return { id, kind: "text", span: spanOf({ from, to }), color, at };
}

/** What's left of a highlight without a stretch of its text. */
function cutText(m: TextMark, from: number, to: number, text: NoteText): TextMark[] {
	const source = text.text();
	const parts: [number, number][] = [[m.span.from.pos, Math.min(from, m.span.to.pos)], [Math.max(to, m.span.from.pos), m.span.to.pos]];
	return parts.flatMap(([a, b]) => {
		while (a < b && /\s/.test(source[a])) a++;
		while (b > a && /\s/.test(source[b - 1])) b--;
		return a < b ? [makeTextMark(text, a, b, m.color)] : [];
	}).map((part, i) => (i ? part : { ...part, id: m.id }));
}

// ---------- eraser ----------

export class NoteEraser implements Tool {
	readonly fingers = false;
	private last: Point2 | null = null;
	/** Strokes left in each mark this rub has touched. */
	private left = new Map<string, Stroke[]>();
	private cuts = new Map<string, TextMark[]>();

	constructor(private ctx: NoteContext) {}

	private get radius() {
		return this.ctx.settings.note.eraser.size / 2;
	}

	down(e: PointerEvent) {
		this.ctx.hideOptions();
		this.ctx.select(null);
		this.last = null;
		this.rubTo(e);
	}

	move(_e: PointerEvent, all: PointerEvent[]) {
		for (const s of all) this.rubTo(s);
	}

	up() {
		const { ink, live, text } = this.ctx;
		live.clear();
		const by = new Map<string, Mark | null>();
		for (const [id, strokes] of this.left) {
			const m = ink.marks.find((x) => x.id === id);
			if (m) by.set(id, strokes.length ? keepHold(text, m as InkMark, strokes) : null);
		}
		for (const [id, parts] of this.cuts) {
			by.set(id, null);
			for (const p of parts) by.set(p.id, p);
		}
		this.left.clear();
		this.cuts.clear();
		if (by.size) ink.change(replaced(ink.marks, by));
	}

	cancel() {
		this.up();
	}

	hover(e: PointerEvent | null) {
		const { live, text } = this.ctx;
		live.clear();
		if (e) live.ring(text.toPage(e), this.radius);
	}

	private rubTo(e: PointerEvent) {
		const { live, text } = this.ctx;
		const to = text.toPage(e);
		const from = this.last ?? to;
		this.last = to;
		const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (this.radius * 0.5)));
		for (let i = 1; i <= steps; i++) {
			this.rub({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
		}
		live.clear();
		live.ring(to, this.radius);
	}

	private rub(at: Point2) {
		const { ctx, radius } = this;
		const { ink, layer } = ctx;
		const { whole } = ctx.settings.note.eraser;
		const [cx, cy, r] = [at.x * UNITS, at.y * UNITS, radius * UNITS];
		for (const m of ink.marks) {
			if (m.kind === "text") {
				this.rubText(m, at, whole);
				continue;
			}
			const before = this.left.get(m.id) ?? layer.strokesOf(m.id);
			let hit = false;
			const next = before.flatMap((s) => {
				const left = whole ? (distanceToStroke(s, cx, cy, r) < r ? [] : null) : eraseCircle(s, cx, cy, r);
				if (left) hit = true;
				return left ?? [s];
			});
			if (!hit) continue;
			this.left.set(m.id, next);
			layer.preview(m.id, next);
		}
	}

	/** Highlights lose whole words, as that's what they were made of. */
	private rubText(m: TextMark, at: Point2, whole: boolean) {
		const { text, layer, ink } = this.ctx;
		const near = layer.rowsOf(m.id).some((r) => distanceTo(r, at.x, at.y) < this.radius);
		if (!near) return;
		const parts = this.cuts.get(m.id) ?? [m];
		let next: TextMark[] = [];
		if (!whole) {
			next = parts;
			for (const w of text.words(at.y - this.radius, at.y + this.radius)) {
				if (distanceTo(w.box, at.x, at.y) >= this.radius) continue;
				next = next.flatMap((p) => (w.from < p.span.to.pos && w.to > p.span.from.pos ? cutText(p, w.from, w.to, text) : [p]));
			}
		}
		if (next === parts || (next.length === parts.length && next.every((p, i) => p === parts[i]))) return;
		this.cuts.set(m.id, next);
		layer.layout([
			...ink.marks.filter((x) => !this.cuts.has(x.id)), ...[...this.cuts.values()].flat(),
		]);
		for (const [id, strokes] of this.left) layer.preview(id, strokes);
	}
}

/** The same mark with other strokes, holding on to the same text as before. */
function keepHold(text: NoteText, m: InkMark, strokes: Stroke[]): Mark | null {
	text.refresh();
	const box = boxOfMark(text, m);
	if (!box) return makeInkMark(text, strokes, m.id)?.mark ?? null;
	const span = m.span && { ...m.span, from: copy(m.span.from), to: copy(m.span.to) };
	return {
		...m, span, em: text.em(), strokes: relativeTo(box, strokes), at: [box.left, box.top],
		width: (box.right - box.left) * UNITS, height: (box.bottom - box.top) * UNITS,
	};
}

const copy = (a: Anchor): Anchor => ({ ...a });

// ---------- lasso ----------

type Job =
	| { kind: "draw"; path: Point2[] }
	| { kind: "move"; from: Point2 }
	| { kind: "scale"; corner: Point2; from: number };

/** Draw around ink to pick it; drag it to move it, or its corner to resize it. */
export class NoteLasso implements Tool {
	readonly fingers = false;
	private job: Job | null = null;
	private shift = { x: 0, y: 0, scale: 1 };

	constructor(private ctx: NoteContext) {}

	down(e: PointerEvent) {
		const { ctx } = this;
		ctx.hideOptions();
		const at = ctx.text.toPage(e);
		const box = ctx.picked && boxOfPicked(ctx, ctx.picked);
		const movable = !!box && pickedStrokes(ctx, ctx.picked!).size > 0;
		if (movable && Math.hypot(at.x - box.right, at.y - box.bottom) < 22 / ctx.text.view.scale) {
			const corner = { x: box.left, y: box.top };
			this.job = { kind: "scale", corner, from: Math.max(1, Math.hypot(at.x - corner.x, at.y - corner.y)) };
		} else if (movable && at.x > box.left && at.x < box.right && at.y > box.top && at.y < box.bottom) {
			this.job = { kind: "move", from: at };
		} else {
			ctx.select(null);
			this.job = { kind: "draw", path: [at] };
		}
	}

	move(e: PointerEvent, all: PointerEvent[]) {
		const { job, ctx } = this;
		if (!job) return;
		if (job.kind === "draw") {
			job.path.push(...all.map((s) => ctx.text.toPage(s)));
			ctx.live.clear();
			ctx.live.outline(job.path, false);
			return;
		}
		const at = ctx.text.toPage(e);
		if (job.kind === "move") {
			this.shift = { x: at.x - job.from.x, y: at.y - job.from.y, scale: 1 };
		} else {
			const scale = Math.max(0.05, Math.hypot(at.x - job.corner.x, at.y - job.corner.y) / job.from);
			this.shift = { x: job.corner.x * (1 - scale), y: job.corner.y * (1 - scale), scale };
		}
		this.drawMoving();
	}

	private drawMoving() {
		const { ctx } = this;
		ctx.live.clear();
		for (const [id, strokes] of pickedStrokes(ctx, ctx.picked!)) {
			ctx.layer.hide(id, strokes);
			ctx.live.strokes(moved(strokes, this.shift), PAGE);
		}
	}

	up() {
		const { job, ctx, shift } = this;
		this.job = null;
		this.shift = { x: 0, y: 0, scale: 1 };
		ctx.live.clear();
		if (!job) return;
		if (job.kind === "draw") return this.pick(job.path);
		this.unhide();
		if (shift.x || shift.y || shift.scale !== 1) movePicked(ctx, shift, false);
	}

	cancel() {
		this.job = null;
		this.shift = { x: 0, y: 0, scale: 1 };
		this.ctx.live.clear();
		this.unhide();
	}

	private unhide() {
		for (const id of this.ctx.picked?.keys() ?? []) this.ctx.layer.hide(id, new Set());
	}

	private pick(path: Point2[]) {
		const { layer } = this.ctx;
		if (path.length < 3) return;
		const picked: Picked = new Map();
		for (const id of layer.ids()) {
			const rows = layer.rowsOf(id);
			if (rows.length) {
				if (rows.some((r) => inPolygon((r.left + r.right) / 2, (r.top + r.bottom) / 2, path))) picked.set(id, "all");
				continue;
			}
			const all = layer.strokesOf(id);
			const hits = all.filter((s) => {
				let inside = 0;
				for (let i = 0; i < s.pts.length; i += 2) if (inPolygon(s.pts[i] / UNITS, s.pts[i + 1] / UNITS, path)) inside++;
				return inside * 2 >= s.pts.length / 2; // at least half of it
			});
			if (hits.length) picked.set(id, hits.length === all.length ? "all" : new Set(hits));
		}
		this.ctx.select(picked.size ? picked : null, true);
	}
}

// ---------- changing what's selected ----------

/** The selected strokes of each mark. Text highlights have none. */
export function pickedStrokes(ctx: Pick<NoteContext, "layer">, picked: Picked): Map<string, Set<Stroke>> {
	const out = new Map<string, Set<Stroke>>();
	for (const [id, which] of picked) {
		const strokes = which === "all" ? new Set(ctx.layer.strokesOf(id)) : which;
		if (strokes.size) out.set(id, strokes);
	}
	return out;
}

export function boxOfPicked(ctx: Pick<NoteContext, "layer">, picked: Picked): Box | null {
	const boxes = [...picked].map(([id, which]) =>
		which === "all" ? ctx.layer.boundsOf(id) : boxOfStrokes([...which])).filter((b): b is Box => !!b);
	return boxes.length
		? {
				left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)),
				right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)),
			}
		: null;
}

type Changing = Pick<NoteContext, "ink" | "text" | "layer" | "select">;

const moved = (strokes: Iterable<Stroke>, by: { x: number; y: number; scale: number }) =>
	by.scale === 1
		? shiftStrokes([...strokes], by.x, by.y)
		: [...strokes].map((s) => transformStroke(s, by.x * UNITS, by.y * UNITS, by.scale));

/** Put the selected strokes somewhere else, where they hold on to what's there. */
export function movePicked(ctx: Changing & { picked: Picked | null }, by: { x: number; y: number; scale: number }, copying: boolean) {
	const { ink, layer, text } = ctx;
	if (!ctx.picked) return;
	const changes = new Map<string, Mark | null>();
	const next: Picked = new Map();
	for (const [id, strokes] of pickedStrokes(ctx, ctx.picked)) {
		const rest = layer.strokesOf(id).filter((s) => !strokes.has(s));
		const all = !rest.length && !copying;
		const made = makeInkMark(text, moved(strokes, by), all ? id : undefined);
		if (!made) continue;
		if (!copying && rest.length) changes.set(id, keepHold(text, ink.marks.find((m) => m.id === id) as InkMark, rest));
		changes.set(made.mark.id, made.mark);
		next.set(made.mark.id, "all");
	}
	if (!changes.size) return;
	ink.change(replaced(ink.marks, changes));
	ctx.select(next);
}

export function recolorPicked(ctx: Changing & { picked: Picked | null }, color: string | null) {
	const { ink, layer, text } = ctx;
	if (!ctx.picked) return;
	const changes = new Map<string, Mark | null>();
	const next: Picked = new Map();
	for (const [id, which] of ctx.picked) {
		const m = ink.marks.find((x) => x.id === id);
		if (!m) continue;
		if (m.kind === "text") {
			if (color) changes.set(id, { ...m, color });
			next.set(id, "all");
			continue;
		}
		// By position, as the layer's strokes are placed copies of the mark's own.
		const shown = layer.strokesOf(id);
		if (shown.length === m.strokes.length) {
			const strokes = m.strokes.map((s, i) => (which === "all" || which.has(shown[i]) ? { ...s, color } : s));
			changes.set(id, { ...m, strokes });
		} else {
			changes.set(id, keepHold(text, m, shown.map((s) => (which === "all" || which.has(s) ? { ...s, color } : s))));
		}
		next.set(id, "all");
	}
	ink.change(replaced(ink.marks, changes));
	ctx.select(next);
}

export function removePicked(ctx: Changing & { picked: Picked | null }) {
	const { ink, layer, text } = ctx;
	if (!ctx.picked) return;
	const changes = new Map<string, Mark | null>();
	for (const [id, which] of ctx.picked) {
		const m = ink.marks.find((x) => x.id === id);
		if (!m) continue;
		const rest = which === "all" ? [] : layer.strokesOf(id).filter((s) => !which.has(s));
		changes.set(id, m.kind === "ink" && rest.length ? keepHold(text, m, rest) : null);
	}
	ctx.select(null);
	ink.change(replaced(ink.marks, changes));
}

/** Whether everything selected is highlighting, which has its own colours. */
export const allHighlights = (ink: NoteInk, picked: Picked) =>
	[...picked.keys()].every((id) => {
		const m = ink.marks.find((x) => x.id === id);
		return m?.kind === "text" || m?.strokes.every((s) => s.brush === "highlighter");
	});

