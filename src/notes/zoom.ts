import { Point2 } from "../canvas";
import { NoteText } from "./textmap";

/** Blank paper on either side of the note while drawing, in page pixels. */
const PAPER = 640;
const [MIN, MAX] = [0.5, 3];
/** The fingers' distance has to change this much before it counts as zooming, in screen pixels. */
const ZOOM_SLOP = 14;
/** Let go this close to the usual view, and it returns to exactly that. */
const SNAP_ZOOM = 0.06;
const SNAP_PAN = 24;
const BACK_MS = 200;

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** How far the left edge of the view may be from the note's, in page pixels. */
export function clampLeft(left: number, width: number, scale: number): number {
	const [min, max] = [-PAPER, width + PAPER - width / scale];
	return min > max ? (min + max) / 2 : clamp(left, min, max);
}

/**
 * Two fingers on a note that's being drawn on: zoom, and move the page sideways to
 * get at its margins. The text keeps its width, so nothing wraps differently. Only
 * the scroller around it gets wider, and is scaled and moved as a whole.
 */
export class PageZoom {
	private scale = 1;
	/** Page pixels from the note's usual left edge to that of the view. */
	private left = 0;
	private grip: { at: Point2; spread: number; scale: number; zooming: boolean } | null = null;
	private next: { mid: Point2; spread: number } | null = null;
	private frame = 0;
	private padding: [number, number];
	private observer: ResizeObserver;
	private over = false;
	private pane: HTMLElement;

	constructor(private text: NoteText, private win: Window, private changed: () => void) {
		this.pane = text.scroller.parentElement!;
		const css = getComputedStyle(text.scroller);
		this.padding = [parseFloat(css.paddingLeft) || 0, parseFloat(css.paddingRight) || 0];
		this.observer = new ResizeObserver(() => this.show());
		this.observer.observe(this.pane);
		this.show();
	}

	/**
	 * Glide back to how the note is normally shown, then let go of it. Done step by
	 * step rather than as a CSS animation, or ink laid out meanwhile would be off.
	 */
	leave() {
		this.end();
		const { scale, left, win, text: { scroller } } = this;
		const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const height = this.pane.clientHeight;
		const middle = scroller.scrollTop + height / scale / 2;
		const began = performance.now();
		const step = () => {
			const t = calm || (scale === 1 && !left) ? 1 : clamp((performance.now() - began) / BACK_MS, 0, 1);
			const rest = (1 - t) ** 3;
			this.scale = scale ** rest;
			this.left = left * rest;
			this.show();
			if (scale !== 1) scroller.scrollTop = middle - height / this.scale / 2;
			if (t < 1) this.frame = win.requestAnimationFrame(step);
			else this.destroy();
		};
		step();
	}

	/** Back to how the note is normally shown, at once. */
	destroy() {
		if (this.over) return;
		this.over = true;
		this.win.cancelAnimationFrame(this.frame);
		this.observer.disconnect();
		const { text } = this;
		const { scroller } = text;
		text.view = { scale: 1, inset: 0 };
		scroller.removeClass("ck-note-zoomed");
		scroller.setCssStyles({ width: "", height: "", paddingLeft: "", paddingRight: "", transform: "" });
		for (const name of ["--ck-paper", "--ck-unzoom"]) scroller.style.removeProperty(name);
		text.refresh();
		text.resized();
	}

	// ---------- fingers ----------

	start(mid: Point2, spread: number) {
		this.grip = { at: this.pageAt(mid), spread, scale: this.scale, zooming: false };
	}

	move(mid: Point2, spread: number) {
		this.next = { mid, spread };
		this.frame ||= this.win.requestAnimationFrame(() => this.follow());
	}

	end() {
		if (this.frame) this.follow();
		if (!this.grip) return;
		this.grip = null;
		if (Math.abs(this.scale - 1) < SNAP_ZOOM && Math.abs(this.left) < SNAP_PAN) [this.scale, this.left] = [1, 0];
		this.show();
	}

	/** Keep what was between the fingers between them. */
	private follow() {
		this.win.cancelAnimationFrame(this.frame);
		this.frame = 0;
		const { grip, next, pane } = this;
		this.next = null;
		if (!grip || !next) return;
		const { mid, spread } = next;
		if (!grip.zooming && Math.abs(spread - grip.spread) > ZOOM_SLOP) {
			grip.zooming = true;
			grip.spread = spread; // zoom from here, or it would jump
		}
		if (grip.zooming) this.scale = clamp((grip.scale * spread) / Math.max(1, grip.spread), MIN, MAX);
		const box = pane.getBoundingClientRect();
		this.left = grip.at.x - (mid.x - box.left) / this.scale;
		this.show();
		this.text.scroller.scrollTop = grip.at.y - (mid.y - box.top) / this.scale;
	}

	private pageAt(p: Point2): Point2 {
		return this.text.toPage({ clientX: p.x, clientY: p.y });
	}

	private show() {
		const { text, pane, padding } = this;
		const { clientWidth: width, clientHeight: height } = pane;
		if (!width || !height) return; // the other view is showing
		this.left = clampLeft(this.left, width, this.scale);
		const { scale } = this;
		text.view = { scale, inset: PAPER };
		const { scroller } = text;
		scroller.addClass("ck-note-zoomed");
		scroller.style.setProperty("--ck-paper", `${PAPER}px`);
		scroller.style.setProperty("--ck-unzoom", String(1 / scale));
		scroller.setCssStyles({
			width: `${width + PAPER * 2}px`, height: `${height / scale}px`,
			paddingLeft: `${padding[0] + PAPER}px`, paddingRight: `${padding[1] + PAPER}px`,
			transform: `translateX(${(-PAPER - this.left) * scale}px) scale(${scale})`,
		});
		text.refresh();
		text.resized();
		this.changed();
	}
}
