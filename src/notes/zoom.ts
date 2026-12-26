import { Point2 } from "../canvas";
import { NoteText } from "./textmap";

/** Blank paper on either side of the note, in page pixels. */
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
 * Two fingers on a note: zoom, and move the page sideways to see its margins. The
 * text keeps its width, so nothing wraps differently. Only the scroller around it
 * gets wider, and is scaled and moved as a whole.
 */
export class PageZoom {
	/** Stay once the note is back to normal, ready for the next pinch. */
	keep = false;
	/** Let go of the note for good. */
	over = false;
	private scale = 1;
	/** Page pixels from the note's usual left edge to that of the view. */
	private left = 0;
	private grip: { at: Point2; spread: number; scale: number; zooming: boolean } | null = null;
	private next: { mid: Point2; spread: number } | null = null;
	private frame = 0;
	private padding: { left: number; right: number; top: number };
	private observer: ResizeObserver;
	private leaving = false;
	private pane: HTMLElement;

	constructor(private text: NoteText, private win: Window, private changed: () => void) {
		this.pane = text.scroller.parentElement!;
		const css = getComputedStyle(text.scroller);
		const px = (v: string) => parseFloat(v) || 0;
		this.padding = { left: px(css.paddingLeft), right: px(css.paddingRight), top: px(css.paddingTop) };
		this.observer = new ResizeObserver(() => this.show());
		this.observer.observe(this.pane);
		this.show();
	}

	/** Zoomed or off to the side. */
	get away() {
		return !this.over && (this.scale !== 1 || this.left !== 0);
	}

	/**
	 * Glide back to how the note is normally shown. Done step by step rather than as
	 * a CSS animation, or ink laid out meanwhile would be off. The text at `anchor`,
	 * in screen pixels from the top, stays where it is. While the note is scrolling
	 * that has to be null: setting the position would cut the scrolling short.
	 */
	leave(anchor: number | null = this.pane.clientHeight / 2) {
		if (this.over || this.leaving) return;
		this.rest();
		this.leaving = true;
		const { scale, left, win } = this;
		const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const held = anchor === null || scale === 1 ? null : { at: anchor, y: this.top + anchor / scale };
		const began = performance.now();
		const step = () => {
			const t = calm || !this.away ? 1 : clamp((performance.now() - began) / BACK_MS, 0, 1);
			const rest = (1 - t) ** 3;
			this.scale = scale ** rest;
			this.left = left * rest;
			this.show();
			if (held) this.top = held.y - held.at / this.scale;
			if (t < 1) this.frame = win.requestAnimationFrame(step);
			else this.arrive();
		};
		step();
	}

	/** Back to normal. */
	private arrive() {
		this.rest();
		if (!this.keep) this.destroy();
	}

	/** Stop moving. */
	private rest() {
		this.win.cancelAnimationFrame(this.frame);
		this.frame = 0;
		this.grip = this.next = null;
		this.leaving = false;
	}

	/** Back to how the note is normally shown, at once. */
	destroy() {
		if (this.over) return;
		this.over = true;
		this.rest();
		this.observer.disconnect();
		const { text } = this;
		const { scroller } = text;
		text.view = { scale: 1, left: 0, top: 0 };
		scroller.removeClass("ck-note-zoomed");
		scroller.setCssStyles({ width: "", height: "", paddingLeft: "", paddingRight: "", paddingTop: "", transform: "" });
		for (const name of ["--ck-paper", "--ck-paper-top", "--ck-unzoom"]) scroller.style.removeProperty(name);
		text.refresh();
		text.resized();
	}

	// ---------- fingers ----------

	start(mid: Point2, spread: number) {
		this.rest();
		this.grip = { at: this.pageAt(mid), spread, scale: this.scale, zooming: false };
	}

	move(mid: Point2, spread: number) {
		this.next = { mid, spread };
		this.frame ||= this.win.requestAnimationFrame(() => this.follow());
	}

	end() {
		if (!this.grip) return;
		if (this.next) this.follow();
		this.grip = null;
		if (Math.abs(this.scale - 1) < SNAP_ZOOM && Math.abs(this.left) < SNAP_PAN) [this.scale, this.left] = [1, 0];
		this.show();
		if (!this.away) this.arrive();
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
		this.top = grip.at.y - (mid.y - box.top) / this.scale;
	}

	/** Page position of the top of the view. */
	private get top() {
		return this.text.scroller.scrollTop - this.text.view.top;
	}

	private set top(y: number) {
		this.text.scroller.scrollTop = y + this.text.view.top;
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
		// The phone's buttons float over the top of the note, so the room for them
		// mustn't get smaller with the page.
		const top = padding.top * Math.max(0, 1 / scale - 1);
		text.view = { scale, left: PAPER, top };
		const { scroller } = text;
		scroller.addClass("ck-note-zoomed");
		scroller.style.setProperty("--ck-paper", `${PAPER}px`);
		scroller.style.setProperty("--ck-paper-top", `${top}px`);
		scroller.style.setProperty("--ck-unzoom", String(1 / scale));
		scroller.setCssStyles({
			width: `${width + PAPER * 2}px`, height: `${height / scale}px`,
			paddingLeft: `${padding.left + PAPER}px`, paddingRight: `${padding.right + PAPER}px`,
			paddingTop: top ? `${padding.top + top}px` : "",
			transform: `translateX(${(-PAPER - this.left) * scale}px) scale(${scale})`,
		});
		text.refresh();
		text.resized();
		this.changed();
	}
}
