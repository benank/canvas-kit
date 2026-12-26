import { Point2 } from "../canvas";
import { NoteText } from "./textmap";

/** Blank paper on either side of the note, in page pixels. More when ink goes further. */
const PAPER = 640;
/** Room between ink and the edge of the view, once that has moved to show it. */
export const GAP = 24;
const [MIN, MAX] = [0.5, 3];
/** The fingers' distance has to change this much before it counts as zooming, in screen pixels. */
const ZOOM_SLOP = 14;
/** Let go this close to the usual view, and it returns to exactly that. */
const SNAP_ZOOM = 0.06;
const SNAP_PAN = 24;
const BACK_MS = 200;

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Page pixels, to the left and to the right. */
export interface Sides {
	left: number;
	right: number;
}

/** Between which the left edge of the view can be, in page pixels from the note's. */
export function limits(room: Sides, width: number, scale: number): [number, number] {
	const [min, max] = [-room.left, width + room.right - width / scale];
	return min > max ? [(min + max) / 2, (min + max) / 2] : [min, max];
}

/** How far a view this wide has to move to show ink that goes from `left` to `right`. */
export const roomFor = ({ left, right }: Sides, width: number): Sides => ({
	left: left < 0 ? GAP - left : 0, right: right > width ? right + GAP - width : 0,
});

/**
 * How far to move a view of `from` to `to`, so that it shows everything between
 * `min` and `max`, and some room around that. Not at all when it does already.
 * If it doesn't fit, as much as possible is shown.
 */
export function shiftToShow(from: number, to: number, min: number, max: number, gap: number): number {
	const shift = (room: number) => {
		const [a, b] = [min - room - from, max + room - to];
		return clamp(0, Math.min(a, b), Math.max(a, b));
	};
	return shift(0) && shift(clamp((to - from - (max - min)) / 2, 0, gap));
}

/**
 * Zoom a note, and move it sideways to see its margins. The text keeps its width,
 * so nothing wraps differently. Only the scroller around it gets wider, and is
 * scaled and moved as a whole.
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
	/** How far a trackpad can move the page, and how far it still has to in this frame. */
	private track: { min: number; max: number; by: number } | null = null;
	/** What it takes to see all the ink. Never gets less until the note is back to
	 *  normal, or the page would jump when ink is deleted. */
	private ink: Sides = { left: 0, right: 0 };
	private frame = 0;
	private padding: { left: number; right: number; top: number };
	private observer: ResizeObserver;
	private leaving = false;
	private pane: HTMLElement;

	constructor(private text: NoteText, private win: Window, private inkRoom: () => Sides, private changed: () => void) {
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
	 * Glide back to how the note is normally shown. The text at `anchor`, in screen
	 * pixels from the top, stays where it is. While the note is scrolling that has to
	 * be null: setting the position would cut the scrolling short.
	 */
	leave(anchor: number | null = this.pane.clientHeight / 2) {
		if (this.over || this.leaving) return;
		const held = anchor === null || this.scale === 1 ? null : { at: anchor, y: this.top + anchor / this.scale };
		this.glide(1, 0, held && ((scale) => held.y - held.at / scale), true);
	}

	/** Glide to another part of the page, in page pixels from here. */
	moveBy(x: number, y: number) {
		const to = this.top + y;
		this.measure();
		this.glide(this.scale, this.left + x, y ? (_, rest) => to - y * rest : null);
	}

	/** Stop on the way to another part of the page. */
	halt() {
		if (!this.leaving && this.frame && !this.grip && !this.track) this.settled();
	}

	/** Done step by step rather than as a CSS animation, or ink laid out meanwhile
	 *  would be off. `rest` goes from 1 to 0. */
	private glide(toScale: number, toLeft: number, topAt: ((scale: number, rest: number) => number) | null, leaving = false) {
		this.rest();
		this.leaving = leaving;
		const { scale, left, win } = this;
		const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const began = performance.now();
		const step = () => {
			const t = calm || (leaving && !this.away) ? 1 : clamp((performance.now() - began) / BACK_MS, 0, 1);
			const rest = (1 - t) ** 3;
			this.scale = toScale * (scale / toScale) ** rest;
			this.left = toLeft + (left - toLeft) * rest;
			this.show();
			if (topAt) this.top = topAt(this.scale, rest);
			if (t < 1) this.frame = win.requestAnimationFrame(step);
			else this.settled();
		};
		step();
	}

	/** Nothing is moving the page any more. */
	private settled() {
		if (this.away) this.rest();
		else this.arrive();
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
		this.grip = this.next = this.track = null;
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
		this.measure();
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
		this.settled();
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

	// ---------- a trackpad ----------

	/** Move sideways, as far as there's ink to see. */
	slide(by: number, starting: boolean) {
		if (starting) {
			this.rest();
			this.measure();
			// While drawing, or zoomed in by fingers, it can go as far as fingers can.
			const free = this.keep || this.scale !== 1;
			const [min, max] = limits(free ? this.room : this.ink, this.pane.clientWidth, this.scale);
			this.track = { min: Math.min(min, this.left), max: Math.max(max, this.left), by: 0 };
		}
		if (!this.track) return; // something else has moved the page since
		this.track.by += by;
		this.frame ||= this.win.requestAnimationFrame(() => this.roll());
	}

	slideEnd() {
		if (!this.track) return;
		if (this.track.by) this.roll();
		this.settled();
	}

	private roll() {
		this.win.cancelAnimationFrame(this.frame);
		this.frame = 0;
		const { track } = this;
		if (!track) return;
		// On the way back from one side, stop where the note usually is.
		if (this.scale === 1 && this.left < 0) track.max = 0;
		if (this.scale === 1 && this.left > 0) track.min = 0;
		this.left = clamp(this.left + track.by / this.scale, track.min, track.max);
		track.by = 0;
		this.show();
	}

	private measure() {
		const { left, right } = this.inkRoom();
		this.ink = { left: Math.max(this.ink.left, left), right: Math.max(this.ink.right, right) };
	}

	/** How far fingers can move the page. */
	private get room(): Sides {
		return { left: Math.max(PAPER, this.ink.left), right: Math.max(PAPER, this.ink.right) };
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
		const { scale, room } = this;
		this.left = clamp(this.left, ...limits(room, width, scale));
		const paper = Math.ceil(Math.max(room.left, room.right) / PAPER) * PAPER;
		// The phone's buttons float over the top of the note, so the room for them
		// mustn't get smaller with the page.
		const top = padding.top * Math.max(0, 1 / scale - 1);
		text.view = { scale, left: paper, top };
		const { scroller } = text;
		scroller.addClass("ck-note-zoomed");
		scroller.style.setProperty("--ck-paper", `${paper}px`);
		scroller.style.setProperty("--ck-paper-top", `${top}px`);
		scroller.style.setProperty("--ck-unzoom", String(1 / scale));
		scroller.setCssStyles({
			width: `${width + paper * 2}px`, height: `${height / scale}px`,
			paddingLeft: `${padding.left + paper}px`, paddingRight: `${padding.right + paper}px`,
			paddingTop: top ? `${padding.top + top}px` : "",
			transform: `translateX(${(-paper - this.left) * scale}px) scale(${scale})`,
		});
		text.refresh();
		text.resized();
		this.changed();
	}
}
