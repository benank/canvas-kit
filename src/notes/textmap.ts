import { EditorView } from "@codemirror/view";
import { pairText, Pair } from "./align";
import { Word } from "./classify";
import { Box } from "./fit";

/**
 * Where a note's text is on screen, for both of Obsidian's note views. All boxes
 * are in page pixels: from the top left of the scrolled content, as it is when the
 * page isn't zoomed.
 */
export interface NoteText {
	readonly scroller: HTMLElement;
	/** Screen pixels per page pixel, and how much blank paper was added on the left and on top. */
	view: { scale: number; left: number; top: number };
	/** The scroller has another size. */
	resized(): void;
	/** The note's source, exactly as offsets count it. */
	text(): string;
	/** Text size in pixels. */
	em(): number;
	/** Left and right edge of the text column. */
	column(): { left: number; right: number };
	/** The bottom of everything in the note. */
	bottom(): number;
	/** Page position of a point on screen. */
	toPage(at: { clientX: number; clientY: number }): { x: number; y: number };
	/** Every word of the paragraphs that a horizontal band touches, in reading order. */
	words(top: number, bottom: number): Word[];
	/** Whatever is there without any words: pictures, rules, formulas. */
	solids(top: number, bottom: number): Word[];
	/** The box around a stretch of text; null when it's folded away or far out of view. */
	box(from: number, to: number): Box | null;
	/** The same line by line, for as much as is on screen. */
	rows(from: number, to: number): Box[];
	/** Forget measurements. Call before each round of reading. */
	refresh(): void;
}

/** One paragraph, list or widget that's on screen now. */
interface Block {
	el: HTMLElement;
	from: number;
	to: number;
	run: Run;
}

interface Caret extends Box {
	/** Out of view, so only roughly right. */
	rough?: boolean;
}

const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\S)+/gu;

/** The text nodes of a block, joined up, and how they relate to the source. */
abstract class Run {
	nodes: { node: Text; start: number }[] = [];
	shown = "";

	constructor(root: HTMLElement, skip?: string) {
		const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
			if (!n.data || (skip && n.parentElement?.closest(skip) && root.contains(n.parentElement.closest(skip)))) continue;
			this.nodes.push({ node: n, start: this.shown.length });
			this.shown += n.data;
		}
	}

	/** Source offset of a position in `shown`, or null where only the rendering has text. */
	abstract source(shown: number, side: 1 | -1): number | null;
	/** Position in `shown` of a source offset, or the nearest one on that side. */
	abstract find(source: number, side: 1 | -1): number | null;

	/** Client rects of part of `shown`. */
	rects(from: number, to: number): DOMRect[] {
		const out: DOMRect[] = [];
		for (const { node, start } of this.nodes) {
			const a = Math.max(from, start) - start;
			const b = Math.min(to, start + node.length) - start;
			if (a >= b) continue;
			const range = node.ownerDocument.createRange();
			range.setStart(node, a);
			range.setEnd(node, b);
			for (const r of Array.from(range.getClientRects())) if (r.width > 0) out.push(r);
		}
		return out;
	}
}

/** Text whose every character comes straight from the source: a line in the editor. */
class ExactRun extends Run {
	private at: number[];

	constructor(root: HTMLElement, cm: EditorView) {
		super(root, '[contenteditable="false"]');
		this.at = this.nodes.map((n) => cm.posAtDOM(n.node, 0));
	}

	source(shown: number, side: 1 | -1) {
		for (let i = this.nodes.length - 1; i >= 0; i--) {
			const { start } = this.nodes[i];
			if (start < shown || (start === shown && (side > 0 || !i))) return this.at[i] + shown - start;
		}
		return null;
	}

	find(source: number, side: 1 | -1) {
		let best: number | null = null;
		for (let i = 0; i < this.nodes.length; i++) {
			const { node, start } = this.nodes[i];
			const [from, to] = [this.at[i], this.at[i] + node.length];
			if (side > 0) {
				if (source < to) return start + Math.max(0, source - from);
			} else if (source > from) {
				best = start + Math.min(node.length, source - from);
			}
		}
		return side > 0 && this.nodes.length ? this.shown.length : best;
	}
}

/** Rendered Markdown, matched to its source word by word. */
class PairedRun extends Run {
	private pairs: Pair[];

	constructor(root: HTMLElement, source: string, private from: number) {
		super(root, "svg, .MathJax, mjx-container, .copy-code-button, .edit-block-button");
		this.pairs = pairText(this.shown, source);
	}

	source(shown: number, side: 1 | -1) {
		const p = this.pairs.find((q) =>
			side > 0 ? q.shown <= shown && shown < q.shown + q.length : q.shown < shown && shown <= q.shown + q.length);
		return p ? this.from + p.source + shown - p.shown : null;
	}

	find(source: number, side: 1 | -1) {
		const at = source - this.from;
		if (side > 0) {
			const p = this.pairs.find((q) => q.source + q.length > at) ?? this.pairs[this.pairs.length - 1];
			return p ? p.shown + Math.max(0, Math.min(p.length, at - p.source)) : null;
		}
		let best: Pair | undefined;
		for (const q of this.pairs) if (q.source < at) best = q;
		best ??= this.pairs[0];
		return best ? best.shown + Math.max(0, Math.min(best.length, at - best.source)) : null;
	}
}

abstract class DomText implements NoteText {
	private seen: Block[] | null = null;
	private origin: { x: number; y: number } | null = null;
	view = { scale: 1, left: 0, top: 0 };

	constructor(readonly scroller: HTMLElement) {}

	abstract resized(): void;
	abstract text(): string;
	abstract bottom(): number;
	/** Every block that's in the page now, in order. */
	protected abstract findBlocks(): Block[];
	/** Roughly where an offset is when it isn't in the page. Null when folded away. */
	protected abstract guess(pos: number): { top: number; bottom: number } | null;
	protected abstract columnEl(): HTMLElement;

	refresh() {
		this.seen = null;
		this.origin = null;
	}

	protected blocks(): Block[] {
		return (this.seen ??= this.findBlocks());
	}

	/** Where the page's top left corner is on screen. */
	protected page() {
		if (this.origin) return this.origin;
		const { scroller, view: { scale, left, top } } = this;
		const r = scroller.getBoundingClientRect();
		return (this.origin = {
			x: r.left + (scroller.clientLeft - scroller.scrollLeft + left) * scale,
			y: r.top + (scroller.clientTop - scroller.scrollTop + top) * scale,
		});
	}

	protected toBox(r: { left: number; top: number; right: number; bottom: number }): Box {
		const { x, y } = this.page();
		const { scale } = this.view;
		return { left: (r.left - x) / scale, top: (r.top - y) / scale, right: (r.right - x) / scale, bottom: (r.bottom - y) / scale };
	}

	toPage(at: { clientX: number; clientY: number }) {
		this.origin = null;
		const { x, y } = this.page();
		const { scale } = this.view;
		return { x: (at.clientX - x) / scale, y: (at.clientY - y) / scale };
	}

	em() {
		return parseFloat(getComputedStyle(this.columnEl()).fontSize) || 16;
	}

	column() {
		const el = this.columnEl();
		const { left, right } = this.toBox(el.getBoundingClientRect());
		const css = getComputedStyle(el);
		return { left: left + (parseFloat(css.paddingLeft) || 0), right: right - (parseFloat(css.paddingRight) || 0) };
	}

	words(top: number, bottom: number): Word[] {
		const out: Word[] = [];
		for (const block of this.blocks()) {
			const r = this.toBox(block.el.getBoundingClientRect());
			if (r.bottom < top || r.top > bottom) continue;
			const { run } = block;
			for (const m of run.shown.matchAll(WORD)) {
				const [start, end] = [m.index!, m.index! + m[0].length];
				const from = this.sourceNear(run, start, end, 1);
				const to = this.sourceNear(run, end, start, -1);
				if (from === null || to === null || to <= from) continue;
				const rects = run.rects(start, end);
				if (!rects.length) continue;
				out.push({ from, to, box: this.toBox(union(rects)) });
			}
		}
		return out;
	}

	solids(top: number, bottom: number): Word[] {
		return this.blocks().flatMap(({ el, from, to, run }) => {
			const box = this.toBox(el.getBoundingClientRect());
			if (to <= from || box.bottom < top || box.top > bottom || box.bottom - box.top < 1 || /\S/.test(run.shown)) return [];
			return [{ from, to, box }];
		});
	}

	/** The first position from one end of a word towards the other that the source has. */
	private sourceNear(run: Run, at: number, until: number, side: 1 | -1): number | null {
		for (let i = at; i !== until; i += side) {
			const s = run.source(i, side);
			if (s !== null) return s;
		}
		return null;
	}

	private caret(pos: number, side: 1 | -1): Caret | null {
		const block = this.blockAt(pos, side);
		if (block) {
			const at = block.run.find(pos, side);
			if (at !== null) {
				const [r] = side > 0 ? block.run.rects(at, at + 1) : block.run.rects(at - 1, at).slice(-1);
				if (r) return this.toBox(r);
			}
			// Nothing to hold on to inside: an empty line, or a picture.
			const r = block.el.getBoundingClientRect();
			if (!r.height) return null;
			const box = this.toBox(r);
			return block.run.shown ? { ...box, [side > 0 ? "right" : "left"]: side > 0 ? box.left : box.right } : { ...box, right: box.left };
		}
		const guess = this.guess(pos);
		return guess && { ...this.column(), ...guess, rough: true };
	}

	/** With the cursor on it, a picture's source is shown as well, in a block above it. */
	protected blockAt(pos: number, side: 1 | -1): Block | undefined {
		const all = this.blocks().filter((b) => pos >= b.from && pos <= b.to);
		return side > 0 ? all[0] : all[all.length - 1];
	}

	box(from: number, to: number): Box | null {
		const a = this.caret(from, 1);
		const b = this.caret(to, -1);
		if (!a || !b) return null;
		if (a.rough && b.rough) {
			// Both ends out of view: only worth showing when it runs right across it.
			const seen = this.blocks();
			if (!seen.length || from > seen[0].from || to < seen[seen.length - 1].to) return null;
		}
		const middle = (b.top + b.bottom) / 2;
		if (!a.rough && !b.rough && middle > a.top && middle < a.bottom) {
			return {
				left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
				right: Math.max(a.left, b.right), bottom: Math.max(a.bottom, b.bottom),
			};
		}
		return { ...this.column(), top: a.top, bottom: Math.max(a.top, b.bottom) };
	}

	rows(from: number, to: number): Box[] {
		const out: Box[] = [];
		for (const { run, from: start, to: end } of this.blocks()) {
			if (end <= from || start >= to) continue;
			const a = run.find(Math.max(from, start), 1);
			const b = run.find(Math.min(to, end), -1);
			if (a === null || b === null) continue;
			for (const r of run.rects(a, b)) {
				const box = this.toBox(r);
				const last = out[out.length - 1];
				const middle = (box.top + box.bottom) / 2;
				if (last && middle > last.top && middle < last.bottom) {
					last.left = Math.min(last.left, box.left);
					last.right = Math.max(last.right, box.right);
					last.top = Math.min(last.top, box.top);
					last.bottom = Math.max(last.bottom, box.bottom);
				} else {
					out.push(box);
				}
			}
		}
		return out;
	}
}

function union(rects: DOMRect[]) {
	return {
		left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)),
		right: Math.max(...rects.map((r) => r.right)), bottom: Math.max(...rects.map((r) => r.bottom)),
	};
}

// ---------- the editor: Live Preview and source mode ----------

export class EditorText extends DomText {
	private cache: { doc: unknown; text: string } | null = null;

	constructor(readonly cm: EditorView) {
		super(cm.scrollDOM);
	}

	resized() {
		this.cm.requestMeasure();
	}

	text() {
		const { doc } = this.cm.state;
		if (this.cache?.doc !== doc) this.cache = { doc, text: doc.toString() };
		return this.cache.text;
	}

	protected columnEl() {
		return this.cm.contentDOM;
	}

	bottom() {
		return this.toBox(this.cm.contentDOM.getBoundingClientRect()).bottom;
	}

	protected findBlocks(): Block[] {
		const { cm } = this;
		const { doc } = cm.state;
		const out: Block[] = [];
		for (const el of Array.from(cm.contentDOM.children) as HTMLElement[]) {
			if (el.hasClass("cm-gap")) continue;
			const from = cm.posAtDOM(el, 0);
			if (el.hasClass("cm-line")) {
				out.push({ el, from, to: doc.lineAt(from).to, run: new ExactRun(el, cm) });
			} else {
				// A table, embed or other widget standing in for its source.
				const { to } = cm.lineBlockAt(from);
				out.push({ el, from, to, run: new PairedRun(el, doc.sliceString(from, to), from) });
			}
		}
		return out;
	}

	protected guess(pos: number) {
		const { cm } = this;
		const { from, to } = cm.viewport;
		if (pos >= from && pos <= to) return null; // in view, yet in no block: folded
		const line = cm.state.doc.lineAt(Math.min(pos, cm.state.doc.length));
		const block = cm.lineBlockAt(line.from);
		if (block.from < line.from && cm.state.doc.lineAt(block.from).to < line.from && !Array.isArray(block.type)) return null;
		const top = (cm.documentTop - this.page().y) / this.view.scale + block.top;
		return { top, bottom: top + block.height };
	}
}

// ---------- Reading view ----------

/** The parts of Obsidian's preview renderer that say which source each block shows. */
export interface PreviewRenderer {
	previewEl: HTMLElement;
	sizerEl: HTMLElement;
	text: string;
	lastText: string | null;
	topSpace: number;
	/** Put the sections that are in view into the page. */
	updateVirtualDisplay?: () => void;
	sections: {
		el: HTMLElement; shown: boolean; height: number; start?: { line: number }; end?: { line: number };
	}[];
}

export class ReadingText extends DomText {
	private cache: { raw: string; text: string; lines: number[] } | null = null;
	private runs = new WeakMap<HTMLElement, { shown: string; source: string; from: number; run: Run }>();

	constructor(private renderer: PreviewRenderer) {
		super(renderer.previewEl);
	}

	resized() {
		this.renderer.updateVirtualDisplay?.();
	}

	private source() {
		const raw = this.renderer.lastText ?? this.renderer.text;
		if (this.cache?.raw !== raw) {
			const text = raw.replace(/\r\n?/g, "\n");
			const lines = [0];
			for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
			this.cache = { raw, text, lines };
		}
		return this.cache;
	}

	text() {
		return this.source().text;
	}

	protected columnEl() {
		return this.renderer.sizerEl;
	}

	bottom() {
		return this.toBox(this.renderer.sizerEl.getBoundingClientRect()).bottom;
	}

	private range(s: PreviewRenderer["sections"][number]): [number, number] | null {
		if (!s.start || !s.end || s.el.hasClass("mod-ui")) return null;
		const { text, lines } = this.source();
		const next = lines[s.end.line + 1];
		return [lines[s.start.line] ?? text.length, next === undefined ? text.length : next - 1];
	}

	protected findBlocks(): Block[] {
		const out: Block[] = [];
		for (const s of this.renderer.sections) {
			const range = s.shown && s.el.isConnected ? this.range(s) : null;
			if (!range) continue;
			const [from, to] = range;
			const source = this.text().slice(from, to);
			const shown = s.el.textContent ?? "";
			let known = this.runs.get(s.el);
			// Matching words is slow for long lists, and most blocks never change.
			if (!known || known.shown !== shown || known.source !== source || known.from !== from || !known.run.nodes.every((n) => s.el.contains(n.node))) {
				known = { shown, source, from, run: new PairedRun(s.el, source, from) };
				this.runs.set(s.el, known);
			}
			out.push({ el: s.el, from, to, run: known.run });
		}
		return out;
	}

	protected blockAt(pos: number, side: 1 | -1) {
		const inside = super.blockAt(pos, side);
		if (inside) return inside;
		// Blank lines aren't shown: use whatever comes before.
		if (/\S/.test(this.text().slice(lineStartOf(this.text(), pos), pos + 1))) return undefined;
		return this.blocks().filter((b) => b.to <= pos).pop();
	}

	protected guess(pos: number) {
		let top = this.renderer.topSpace + this.toBox(this.renderer.sizerEl.getBoundingClientRect()).top;
		for (const s of this.renderer.sections) {
			const range = this.range(s);
			if (range && pos >= range[0] && pos <= range[1]) {
				return s.shown && !s.el.isConnected ? { top, bottom: top + s.height } : null;
			}
			if (s.shown) top += s.height;
		}
		return null;
	}
}

const lineStartOf = (text: string, pos: number) => (pos > 0 ? text.lastIndexOf("\n", pos - 1) + 1 : 0);
