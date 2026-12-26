import { Point2 } from "../canvas";
import { NOTE_UI } from "./input";

/**
 * Fingers on a note that isn't being drawn on. Two of them zoom and move the page.
 * One does what it always does, scrolling included, and puts the page back to
 * normal as it goes.
 */
export interface NoteFingersHost {
	el: HTMLElement;
	/** The page is zoomed or off to the side. */
	readonly away: boolean;
	/** Someone else is looking after the fingers. */
	readonly drawing: unknown;
	pinch(mid: Point2, spread: number, starting: boolean): void;
	pinchEnd(): void;
	/** One finger is moving. The page may be scrolling, so leave its position alone. */
	dragged(): void;
}

const SLOP = 8;
/** After this long, a finger is there to select text. */
const HOLD_MS = 450;
/** These have their own use for fingers. So does anything that turns off scrolling. */
const OWN = "input, textarea, select, audio, video, iframe, .pdf-embed";

interface Gesture {
	/** "theirs": the system, or something in the note, is already using the fingers. */
	by: "one" | "two" | "theirs";
	/** Whether the page was away when it began. */
	away: boolean;
	began: number;
	moved: boolean;
	/** Where each finger started. */
	from: Map<number, Point2>;
	pinching: boolean;
	last: TouchEvent;
}

const slid = (now: Gesture, t: Touch) => {
	const from = now.from.get(t.identifier);
	return from ? Math.hypot(t.clientX - from.x, t.clientY - from.y) : 0;
};

/** Whether something around `target`, a wide table for example, can scroll that
 *  way itself: left when `by` is below zero, right when it's above, else either. */
export function scrollsSideways(target: Element, within: HTMLElement, by = 0): boolean {
	return some(target, within, (el, css) => {
		const more = el.scrollWidth - el.clientWidth;
		if (more < 1 || !/auto|scroll/.test(css.overflowX)) return false;
		return by < 0 ? el.scrollLeft > 0 : by > 0 ? el.scrollLeft < more - 1 : true;
	});
}

function some(target: Element, within: HTMLElement, test: (el: Element, css: CSSStyleDeclaration) => boolean): boolean {
	for (let el: Element | null = target; el && el !== within; el = el.parentElement) {
		if (test(el, getComputedStyle(el))) return true;
	}
	return false;
}

export class NoteFingers {
	/** The current gesture, or after it the last one: the page may still be gliding. */
	private now: Gesture | null = null;

	constructor(private host: NoteFingersHost, signal: AbortSignal) {
		const { el } = host;
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, capture = true) =>
			el.addEventListener(type, (e) => {
				if (!host.drawing) fn(e);
			}, { capture, signal, passive: false });
		// All of these are here from the start: iOS decides whether a touch can be
		// kept from scrolling before it's sent.
		on("touchstart", (e) => this.onStart(e));
		on("touchmove", (e) => this.onMove(e));
		on("touchend", (e) => this.onEnd(e));
		on("touchcancel", (e) => this.onEnd(e));
		// Obsidian pulls out a sidebar from the first pixel a finger moves, and the
		// second finger of a pinch would land on that. So it hears of a finger once it
		// has really moved, and not at all when it's coming back from the margin.
		on("touchmove", (e) => {
			if (this.now?.by === "one" && (this.now.away || !this.now.moved)) e.stopPropagation();
		}, false);
		// A finger that's still while the other one moves isn't asking for a menu.
		on("contextmenu", (e) => {
			if (this.now?.by === "two" && this.now.from.size) e.stopImmediatePropagation();
		});
		// From here on, a scrolling page isn't the last finger's doing.
		const forget = () => {
			if (!this.now?.from.size) this.now = null;
		};
		on("wheel", forget);
		on("pointerdown", forget);
		on("scroll", (e) => {
			const page = e.target instanceof Element && e.target.hasClass("ck-note-zoomed");
			if (page && this.now?.by === "one" && this.now.moved) host.dragged();
		});
	}

	/** The fingers on this note, and not on its buttons or on another pane. */
	private touches(e: TouchEvent): Touch[] {
		return Array.from(e.touches).filter((t) =>
			t.target instanceof Element && this.host.el.contains(t.target) && !t.target.closest(NOTE_UI));
	}

	private onStart(e: TouchEvent) {
		const touches = this.touches(e);
		if (!touches.length) return;
		if (touches.length === 1 || !this.now) {
			this.now = {
				by: this.isUsed(touches[0].target as Element) ? "theirs" : "one", away: this.host.away, began: e.timeStamp,
				moved: false, from: new Map(), pinching: false, last: e,
			};
		}
		const { now } = this;
		for (const t of touches) if (!now.from.has(t.identifier)) now.from.set(t.identifier, { x: t.clientX, y: t.clientY });
		if (touches.length === 1 || now.by === "theirs") return;
		this.stopPinch(); // with another finger, it starts afresh
		// Once the note is scrolling or a sidebar is sliding, that goes on. Three
		// fingers are for the system's own undo, copy and paste.
		const taken = !e.cancelable || (now.by === "one" && now.last.defaultPrevented);
		if (taken || touches.length > 2 || touches.some((t) => this.isUsed(t.target as Element))) {
			now.by = "theirs";
			return;
		}
		now.by = "two";
		e.preventDefault();
		e.stopPropagation();
	}

	private onMove(e: TouchEvent) {
		const { now } = this;
		const touches = this.touches(e);
		if (!now || now.by === "theirs" || !touches.length) return;
		now.last = e;
		const far = touches.some((t) => slid(now, t) > SLOP);
		if (now.by === "one") {
			if (now.moved || !far) return;
			now.moved = true;
			if (this.isDrag(e, touches[0])) this.host.dragged();
			return;
		}
		// Until the last finger is up, or that one would scroll the page back to normal.
		if (e.cancelable) e.preventDefault();
		e.stopPropagation();
		if (touches.length < 2 || (!now.pinching && !far)) return;
		const [a, b] = touches;
		const mid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
		this.host.pinch(mid, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), !now.pinching);
		now.pinching = true;
	}

	private onEnd(e: TouchEvent) {
		for (const t of Array.from(e.changedTouches)) this.now?.from.delete(t.identifier);
		if (this.touches(e).length < 2) this.stopPinch();
	}

	private stopPinch() {
		if (this.now?.pinching) this.host.pinchEnd();
		if (this.now) this.now.pinching = false;
	}

	/** Rather than selecting text, or moving something in the note. */
	private isDrag(e: TouchEvent, touch: Touch): boolean {
		const { now, host } = this;
		const from = now!.from.get(touch.identifier)!;
		if (e.timeStamp - now!.began > HOLD_MS) return false;
		if (!host.el.ownerDocument.getSelection()?.isCollapsed) return false;
		if (Math.abs(touch.clientY - from.y) >= Math.abs(touch.clientX - from.x)) return true;
		return !scrollsSideways(touch.target as Element, host.el);
	}

	private isUsed(target: Element): boolean {
		return !!target.closest(OWN) || some(target, this.host.el, (_, css) => css.touchAction === "none");
	}
}
