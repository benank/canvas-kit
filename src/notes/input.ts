import { Point2 } from "../canvas";
import { Tool } from "../input";
import { AFTER_PEN_UI_MS, PalmFilter } from "../palm";

/**
 * Pencil and touch input on a note while it's being drawn on. The Pencil works
 * the tool. A finger scrolls as always, unless it's part of the hand holding the
 * Pencil. Two fingers zoom and move the page. A tap selects ink, one with two
 * fingers undoes, with three redoes.
 */
export interface NoteInputHost {
	/** Covers the note but not Obsidian's own header. */
	el: HTMLElement;
	scroller(): HTMLElement;
	tool(): Tool;
	undo(): void;
	redo(): void;
	pinch(mid: Point2, spread: number, starting: boolean): void;
	pinchEnd(): void;
	tap(at: { clientX: number; clientY: number }): void;
}

export const NOTE_UI = ".ck-bar, .ck-pop, .ck-note-menu";
const TAP_MS = 400;
const SLOP = 8;

export class NoteInput {
	private abort = new AbortController();
	private palms = new PalmFilter();
	private active: { id: number; pen: boolean; tool: Tool; last: PointerEvent } | null = null;
	/** Whether the finger that landed last may scroll. */
	private mayScroll = true;
	private fingers = new Map<number, { x: number; y: number; startX: number; startY: number }>();
	private tap: { at: number; most: number; spoiled: boolean } | null = null;
	private scrolledAt = -Infinity;
	private pinching = false;

	constructor(private host: NoteInputHost) {
		const { signal } = this.abort;
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) =>
			host.el.addEventListener(type, fn, { capture: true, signal, passive: false });
		on("pointerdown", (e) => this.onDown(e));
		on("pointermove", (e) => this.onMove(e));
		on("pointerup", (e) => this.onUp(e, false));
		on("pointercancel", (e) => this.onUp(e, true));
		on("pointerleave", (e) => {
			if (e.target === host.el && e.pointerType === "pen") host.tool().hover?.(null);
		});
		// These decide whether iPadOS scrolls, clicks, or starts Scribble.
		on("touchstart", (e) => {
			// Pointer events come first, so both fingers of a pinch are known here.
			const own = this.active?.pen || !this.mayScroll || this.fingers.size > 1;
			if (!this.onUi(e) && own && e.cancelable) e.preventDefault();
		});
		on("touchmove", (e) => {
			if ((this.active || this.fingers.size > 1 || this.pinching) && e.cancelable) e.preventDefault();
		});
		// Links, checkboxes, folding and the cursor all wait until drawing is over.
		for (const type of ["mousedown", "click", "dblclick", "contextmenu", "dragstart"] as const) {
			on(type, (e) => {
				if (!this.onUi(e)) this.take(e);
			});
		}
		on("scroll", () => {
			this.scrolledAt = performance.now();
			if (this.tap) this.tap.spoiled = true;
		});
	}

	destroy() {
		this.stop();
		this.abort.abort();
	}

	stop() {
		this.dropFingers();
		this.active?.tool.cancel();
		this.active = null;
		this.host.el.removeClass("ck-inking");
	}

	private get win(): Window {
		return this.host.el.ownerDocument.defaultView ?? window;
	}

	private onUi(e: Event) {
		return e.target instanceof Element && !!e.target.closest(NOTE_UI);
	}

	private take(e: Event) {
		e.stopImmediatePropagation();
		e.preventDefault();
	}

	private onDown(e: PointerEvent) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") return this.onFinger(e);
		if (e.pointerType === "pen" && this.palms.penDown().length) this.dropFingers();
		if (this.onUi(e) || e.button !== 0) return;
		this.take(e);
		if (this.active) this.end(this.active.last, true); // its pointerup never came
		this.holdStill();
		const tool = this.host.tool();
		this.active = { id: e.pointerId, pen: true, tool, last: e };
		try {
			this.host.el.setPointerCapture(e.pointerId);
		} catch {
			// The pointer is already gone; its pointerup or cancel follows.
		}
		tool.hover?.(null);
		this.host.el.addClass("ck-inking");
		tool.down(e);
	}

	/** A page still gliding from the last flick would slide under the pen. */
	private holdStill() {
		if (performance.now() - this.scrolledAt > 200) return;
		const el = this.host.scroller();
		el.setCssStyles({ overflowY: "hidden" });
		this.win.requestAnimationFrame(() => el.setCssStyles({ overflowY: "" }));
	}

	private onMove(e: PointerEvent) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") {
			const palm = this.palms.touchMove(e.pointerId, Math.max(e.width, e.height)) || this.palms.isPalm(e.pointerId);
			const f = this.fingers.get(e.pointerId);
			if (palm) {
				if (this.tap) this.tap.spoiled = true;
				if (f) this.dropFingers();
			} else if (f) {
				[f.x, f.y] = [e.clientX, e.clientY];
				if (this.tap && Math.hypot(f.x - f.startX, f.y - f.startY) > SLOP) this.tap.spoiled = true;
				this.pinch();
			}
			return;
		}
		if (e.pointerType === "pen" && !e.buttons) {
			this.palms.penHover(performance.now());
			this.host.tool().hover?.(this.onUi(e) ? null : e);
		}
		const a = this.active;
		if (a?.id !== e.pointerId) return;
		this.take(e);
		// iPadOS sends most Pencil moves twice. Drawn twice, the line would double back.
		if (sameSpot(e, a.last) && e.pressure === a.last.pressure) return;
		a.last = e;
		const all = e.getCoalescedEvents?.() ?? [];
		a.tool.move(e, all.length && sameSpot(e, all[all.length - 1]) ? all : [...all, e]);
	}

	private onUp(e: PointerEvent, cancelled: boolean) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") return this.onFingerUp(e, cancelled);
		if (e.pointerType === "pen") this.palms.penUp(performance.now());
		if (this.active?.id !== e.pointerId) return;
		this.take(e);
		this.end(e, cancelled);
	}

	private end(e: PointerEvent, _cancelled: boolean) {
		const { tool } = this.active!;
		this.active = null;
		this.win.setTimeout(() => !this.active && this.host.el.removeClass("ck-inking"), AFTER_PEN_UI_MS);
		tool.up(e); // even a cancelled stroke keeps the ink already drawn
	}

	// ---------- fingers ----------

	private onFinger(e: PointerEvent) {
		const now = performance.now();
		const ui = this.onUi(e);
		const palm = this.palms.touchDown(e.pointerId, Math.max(e.width, e.height), now, ui);
		if (ui) {
			if (palm) this.take(e);
			return;
		}
		// With the Pencil this close, a touch is the hand coming down with it.
		this.mayScroll = !palm && !this.active && !this.palms.handIsNear(now);
		if (!this.mayScroll) return this.take(e);
		if (!this.fingers.size) this.tap = { at: now, most: 0, spoiled: false };
		this.endPinch(); // with another finger, it starts afresh
		this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY });
		if (this.tap) this.tap.most = Math.max(this.tap.most, this.fingers.size);
	}

	private onFingerUp(e: PointerEvent, cancelled: boolean) {
		this.palms.touchUp(e.pointerId);
		if (!this.fingers.delete(e.pointerId)) return;
		this.endPinch();
		const { tap } = this;
		if (tap && cancelled) tap.spoiled = true; // scrolling took over
		if (this.fingers.size || !tap) return;
		this.tap = null;
		const now = performance.now();
		if (tap.spoiled || now - tap.at > TAP_MS || this.palms.handIsNear(now)) return;
		if (tap.most === 1) this.host.tap(e);
		else if (tap.most === 2) this.host.undo();
		else if (tap.most === 3) this.host.redo();
	}

	/** Not before a finger has really moved, or a two-finger tap would shift the page. */
	private pinch() {
		if (this.fingers.size < 2 || !this.tap?.spoiled) return;
		const [a, b] = this.fingers.values();
		this.host.pinch({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.hypot(a.x - b.x, a.y - b.y), !this.pinching);
		this.pinching = true;
	}

	private endPinch() {
		if (this.pinching) this.host.pinchEnd();
		this.pinching = false;
	}

	private dropFingers() {
		this.endPinch();
		this.fingers.clear();
		this.tap = null;
	}
}

const sameSpot = (a: PointerEvent, b: PointerEvent) => a.clientX === b.clientX && a.clientY === b.clientY;
