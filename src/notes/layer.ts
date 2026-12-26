import { boundsOf, distanceToStroke, HIGHLIGHT_ALPHA, Stroke, strokePath, transformStroke, UNITS } from "../ink";
import { Box, onPage, placeInk, Placed } from "./fit";
import { InkMark, isGone, Mark, TextMark } from "./marks";
import { NoteText } from "./textmap";
import { Sides } from "./zoom";

const SVG_NS = "http://www.w3.org/2000/svg";
const ROW_PAD = 2; // px a text highlight reaches above and below the letters

/** A mark as it's shown now. */
type Shown =
	| { mark: InkMark; el: SVGGElement; key: string; placed: Placed; strokes?: Stroke[] }
	| { mark: TextMark; el: SVGGElement; key: string; rows: Box[] };

/**
 * Shows a note's ink, in the scrolled content itself so it scrolls with the text.
 * Highlights are blended into the text rather than laid over it.
 */
export class InkLayer {
	readonly el: HTMLElement;
	private under: SVGSVGElement;
	private over: SVGSVGElement;
	private shown = new Map<string, Shown>();
	private hidden = new Map<string, Set<Stroke>>();
	private height = 0;

	constructor(private text: NoteText) {
		const { scroller } = text;
		this.el = scroller.createDiv({ cls: "ck-note-ink" });
		this.under = this.el.createSvg("svg", { cls: "ck-note-under" });
		this.over = this.el.createSvg("svg");
		scroller.addClass("ck-note-page");
	}

	destroy() {
		this.el.remove();
		this.text.scroller.removeClass("ck-note-page");
	}

	/** Measure where the text is and put every mark there. */
	layout(marks: Mark[]) {
		const { text } = this;
		text.refresh();
		const em = text.em();
		const gone = new Set(this.shown.keys());
		// All the reading first, then the writing, so the page is laid out once.
		const todo: (() => void)[] = [];
		for (const mark of marks) {
			if (mark.kind === "text") {
				const rows = text.rows(mark.span.from.pos, mark.span.to.pos);
				if (!rows.length) continue;
				todo.push(() => this.showText(mark, rows));
			} else {
				const place = this.placeOf(mark, em);
				if (!place) continue;
				const placed = placeInk(mark, place);
				todo.push(() => this.showInk(mark, placed));
			}
			gone.delete(mark.id);
		}
		const bottom = text.bottom();
		for (const id of gone) {
			this.shown.get(id)!.el.remove();
			this.shown.delete(id);
		}
		for (const run of todo) run();
		this.order(marks);
		this.fitHeight(bottom);
	}

	private placeOf(mark: InkMark, em: number) {
		const { text } = this;
		const box = boxOfMark(text, mark);
		if (!box) return null;
		if (mark.span && isGone(mark.span) && mark.span.from.pos === mark.span.to.pos) {
			// Its text was deleted. Stay as drawn, in case that comes back.
			const k = em / mark.em / UNITS;
			if (mark.fit !== "margin") box.right = box.left + mark.width * k;
			box.bottom = box.top + mark.height * k;
		}
		const wraps = mark.fit === "line" && mark.span;
		return { box, em, rows: wraps ? text.rows(mark.span!.from.pos, mark.span!.to.pos) : [] };
	}

	/** Room to go on writing below the last line. A note without ink gets no height
	 *  at all, as nothing keeps that right when the text gets shorter. */
	private fitHeight(bottom: number) {
		let lowest = this.shown.size ? bottom : 0;
		for (const s of this.shown.values()) {
			if (!("placed" in s)) continue;
			const b = boundsOf(s.placed.strokes);
			if (b) lowest = Math.max(lowest, s.placed.y + b.maxY * s.placed.scale + 200);
		}
		if (Math.abs(lowest - this.height) < 1) return;
		this.height = lowest;
		this.el.setCssStyles({ height: `${Math.ceil(lowest)}px` });
	}

	private order(marks: Mark[]) {
		for (const parent of [this.under, this.over]) {
			let at: ChildNode | null = parent.firstChild;
			for (const m of marks) {
				const el = this.shown.get(m.id)?.el;
				if (!el || el.parentNode !== parent) continue;
				if (el === at) at = at.nextSibling;
				else parent.insertBefore(el, at);
			}
		}
	}

	private make(mark: Mark): SVGGElement {
		this.shown.get(mark.id)?.el.remove();
		const el = document.createElementNS(SVG_NS, "g");
		const isUnder = mark.kind === "text" || mark.strokes.every((s) => s.brush === "highlighter");
		(isUnder ? this.under : this.over).append(el);
		return el;
	}

	private showText(mark: TextMark, rows: Box[]) {
		const key = mark.color + rows.map((r) => `${r.left.toFixed(1)},${r.top.toFixed(1)},${r.right.toFixed(1)}`).join(";");
		const was = this.shown.get(mark.id);
		if (was?.key === key && was.mark === mark) return;
		const el = was && was.mark.kind === "text" ? was.el : this.make(mark);
		el.replaceChildren(...rows.map((r) => {
			const rect = document.createElementNS(SVG_NS, "rect");
			const set = (name: string, v: number) => rect.setAttribute(name, v.toFixed(1));
			set("x", r.left - 1);
			set("y", r.top - ROW_PAD);
			set("width", r.right - r.left + 2);
			set("height", r.bottom - r.top + ROW_PAD * 2);
			set("rx", 3);
			return rect;
		}));
		el.setAttribute("fill", mark.color);
		this.shown.set(mark.id, { mark, el, key, rows });
	}

	private showInk(mark: InkMark, placed: Placed) {
		const was = this.shown.get(mark.id);
		const moved = `translate(${placed.x.toFixed(2)} ${placed.y.toFixed(2)}) scale(${placed.scale.toFixed(5)})`;
		const key = moved + (placed.strokes === mark.strokes ? "" : JSON.stringify([placed.strokes.length, boundsOf(placed.strokes)]));
		if (was?.key === key && was.mark === mark) return;
		const el = was && was.mark.kind === "ink" ? was.el : this.make(mark);
		if (!was || was.mark !== mark || !("placed" in was) || was.placed.strokes !== placed.strokes) {
			el.replaceChildren(...placed.strokes.map(drawStroke));
		}
		el.setAttribute("transform", moved);
		this.shown.set(mark.id, { mark, el, key, placed });
		const hidden = this.hidden.get(mark.id);
		if (hidden) this.hide(mark.id, hidden);
	}

	// ---------- asking ----------

	/** The strokes of a mark as they are on the page, in drawing units. */
	strokesOf(id: string): Stroke[] {
		const s = this.shown.get(id);
		if (!s || !("placed" in s)) return [];
		return (s.strokes ??= onPage(s.placed));
	}

	rowsOf(id: string): Box[] {
		const s = this.shown.get(id);
		return s && "rows" in s ? s.rows : [];
	}

	ids(): string[] {
		return [...this.shown.keys()];
	}

	/** The box a mark covers on the page. */
	boundsOf(id: string): Box | null {
		const rows = this.rowsOf(id);
		if (rows.length) {
			return {
				left: Math.min(...rows.map((r) => r.left)), top: rows[0].top - ROW_PAD,
				right: Math.max(...rows.map((r) => r.right)), bottom: rows[rows.length - 1].bottom + ROW_PAD,
			};
		}
		return boxOfStrokes(this.strokesOf(id));
	}

	/**
	 * How far ink goes to the left and to the right. What's in the margin counts
	 * wherever in the note it is, or the page would end somewhere else at every
	 * paragraph.
	 */
	reach(marks: Mark[]): Sides {
		const { text } = this;
		text.refresh();
		const [column, em] = [text.column(), text.em()];
		const out = { left: 0, right: 0 };
		for (const m of marks) {
			if (m.kind !== "ink") continue;
			const s = this.shown.get(m.id);
			const placed = s && "placed" in s ? s.placed
				: m.fit === "margin" ? placeInk(m, { box: { ...column, top: 0, bottom: 0 }, rows: [], em }) : null;
			const b = placed && boundsOf(placed.strokes);
			if (!b) continue;
			out.left = Math.min(out.left, placed.x + b.minX * placed.scale);
			out.right = Math.max(out.right, placed.x + b.maxX * placed.scale);
		}
		return out;
	}

	/** The topmost mark at a point, if any. */
	markAt(x: number, y: number, reach: number): Mark | null {
		const all = [...this.shown.values()].reverse();
		for (const s of all) {
			if (!("placed" in s)) continue;
			if (this.strokesOf(s.mark.id).some((k) => distanceToStroke(k, x * UNITS, y * UNITS, reach * UNITS) <= reach * UNITS)) return s.mark;
		}
		for (const s of all) {
			if ("rows" in s && s.rows.some((r) => x >= r.left && x <= r.right && y >= r.top - ROW_PAD && y <= r.bottom + ROW_PAD)) return s.mark;
		}
		return null;
	}

	// ---------- while something is being changed ----------

	/** Show other strokes in a mark's place until the next layout. */
	preview(id: string, strokes: Stroke[]) {
		const s = this.shown.get(id);
		if (!s || !("placed" in s)) return;
		s.el.setAttribute("transform", `scale(${1 / UNITS})`);
		s.el.replaceChildren(...strokes.map(drawStroke));
		s.key = "preview";
		s.placed = { strokes, x: 0, y: 0, scale: 1 / UNITS };
		s.strokes = strokes;
	}

	/** Hide some strokes of a mark (counted as strokesOf() returns them), for example while they're dragged. */
	hide(id: string, strokes: Set<Stroke>) {
		if (strokes.size) this.hidden.set(id, strokes);
		else this.hidden.delete(id);
		const el = this.shown.get(id)?.el;
		const all = this.strokesOf(id);
		all.forEach((s, i) => (el?.children[i] as SVGElement | undefined)?.toggleClass("ck-hidden", strokes.has(s)));
	}
}

function drawStroke(s: Stroke): SVGPathElement {
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", strokePath(s));
	const color = s.color ?? "currentColor";
	if (s.widths) {
		path.setAttribute("fill", color);
		path.setAttribute("stroke", "none");
	} else {
		path.setAttribute("stroke", color);
		path.setAttribute("stroke-width", String(s.width));
		if (s.shape) path.setAttribute("stroke-linejoin", "miter");
	}
	if (s.brush === "highlighter") path.setAttribute("opacity", String(HIGHLIGHT_ALPHA));
	return path;
}

/** The box a mark is drawn against. */
export function boxOfMark(text: NoteText, m: Pick<InkMark, "span" | "on" | "fit">): Box | null {
	const box = m.span ? text.box(m.span.from.pos, m.span.to.pos) : boxOfThing(text, m.on!);
	return box && (m.fit === "margin" ? { ...box, ...text.column() } : box);
}

export function boxOfStrokes(strokes: Stroke[]): Box | null {
	const b = boundsOf(strokes);
	return b && { left: b.minX / UNITS, top: b.minY / UNITS, right: b.maxX / UNITS, bottom: b.maxY / UNITS };
}

export const shiftStrokes = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
	strokes.map((s) => transformStroke(s, dx * UNITS, dy * UNITS));

// ---------- things in a note that aren't text ----------

/** Names for what ink can hold on to besides text. */
export function thingAt(text: NoteText, x: number, y: number): string | null {
	for (const [name, el] of things(text)) {
		const b = pageBox(text, el);
		if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return name;
	}
	return null;
}

/** The title or properties, when a point is level with them. */
export function headAt(text: NoteText, y: number): string | null {
	for (const [name, el] of things(text)) {
		const b = pageBox(text, el);
		if (!name.startsWith("image") && y >= b.top && y <= b.bottom) return name;
	}
	return null;
}

export function boxOfThing(text: NoteText, name: string): Box | null {
	if (name === "page") {
		// The start of the note, for a note with nothing in it yet.
		const { left } = text.column();
		return { left, top: 0, right: left, bottom: 0 };
	}
	for (const [n, el] of things(text)) if (n === name) return pageBox(text, el);
	return null;
}

function* things(text: NoteText): Generator<[string, HTMLElement]> {
	const { scroller } = text;
	const title = scroller.querySelector<HTMLElement>(".inline-title");
	if (title?.offsetHeight) yield ["title", title];
	const properties = scroller.querySelector<HTMLElement>(".metadata-container");
	if (properties?.offsetHeight) yield ["properties", properties];
	const count = new Map<string, number>();
	for (const img of Array.from(scroller.querySelectorAll<HTMLImageElement>("img"))) {
		if (img.offsetWidth < 24) continue;
		const src = img.closest(".internal-embed")?.getAttribute("src") ?? img.getAttribute("src")?.slice(0, 200) ?? "";
		const n = (count.get(src) ?? 0) + 1;
		count.set(src, n);
		yield [`image ${n} ${src}`, img];
	}
}

function pageBox(text: NoteText, el: HTMLElement): Box {
	const r = el.getBoundingClientRect();
	const from = text.toPage({ clientX: r.left, clientY: r.top });
	const to = text.toPage({ clientX: r.right, clientY: r.bottom });
	return { left: from.x, top: from.y, right: to.x, bottom: to.y };
}
