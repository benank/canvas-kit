import { CanvasLike, CanvasNodeLike, DragHandlers, Point2 } from "./canvas";
import { AFTER_PEN_UI_MS, PalmFilter } from "./palm";
import { nodeAt } from "./picking";
import { clampZoom } from "./zoom";

/**
 * All Pencil and touch input on an iPad canvas.
 *
 * The Pencil (or a mouse) works the active tool; with the select tool it drives
 * the interactions Obsidian has for a mouse. Fingers navigate: two fingers pan
 * and zoom, a tap selects, a two-finger tap undoes and a three-finger tap redoes.
 * One finger pans too, but only with the select tool, so a hand resting on the
 * glass while drawing can't shift the page. Whatever PalmFilter says is a palm
 * does nothing at all, including pressing buttons.
 *
 * Obsidian's own touch handling ignores a touch whose pointerdown was cancelled,
 * so cancelling it is all that's needed to take over.
 */
export interface Tool {
	/** Draw with the Pencil only, or also place things with one finger. */
	readonly fingers: boolean;
	down(e: PointerEvent): void;
	/** `samples` holds every position since the last call, oldest first. */
	move(e: PointerEvent, samples: PointerEvent[]): void;
	up(e: PointerEvent): void;
	cancel(): void;
	/** A tap, for tools that place things. Runs inside the click event, which is
	 *  the only moment iPadOS lets a page bring up the keyboard. */
	tap?(e: MouseEvent): void;
	/** Pencil hovering above the glass; null when it leaves. */
	hover?(e: PointerEvent | null): void;
}

export interface InputHost {
	canvas: CanvasLike;
	tool(): Tool | null;
	undo(): void;
	redo(): void;
	/** Something other than the current editor was touched. */
	leaveEditor(): void;
}

/** Parts of the page that handle their own taps. */
export const UI =
	".canvas-menu, .canvas-controls, .canvas-card-menu, .ck-bar, .ck-pop, .ck-search, .ck-text-editor, .cp-table-root";
const HANDLES = ".canvas-node-resizer, .canvas-node-connection-point, .canvas-interaction-path";
const EDITING = 'input, textarea, select, [contenteditable="true"], .canvas-node.is-editing';

/** From the first finger down to the last one up. */
const TAP_MS = 400;
const HOLD_MS = 500;
const SLOP = 8; // px a finger may wander and still be tapping
/** A two-finger move that began this recently was really the hand landing. */
const UNDO_PAN_MS = 500;
/** Two-finger spread, in px, that means zooming and not just panning. */
const ZOOM_SLOP = 14;

interface Touch extends Point2 {
	startX: number;
	startY: number;
}

type Mode =
	| "wait" // nothing decided yet
	| "pan" | "pinch"
	| "drag" // moving something, or drawing a selection box
	| "hold" // held still long enough for the menu
	| "tool"
	| "dead"; // ignored until every finger is up

interface Gesture {
	mode: Mode;
	startedAt: number;
	first: PointerEvent;
	most: number; // fingers down at once, at most
	moved: boolean;
	before: { x: number; y: number; zoom: number };
	drag?: DragHandlers;
	// Pan and pinch: the canvas point that must stay under the fingers.
	anchor?: Point2;
	spread?: number;
	baseScale?: number;
	zooming?: boolean;
}

export class InputController {
	private abort = new AbortController();
	private palms = new PalmFilter();
	private touches = new Map<number, Touch>();
	private gesture: Gesture | null = null;
	private hold = 0;
	/** The pointer working the tool. A tool that can be tapped only hears about a
	 *  press once it has moved, because until then it may be a tap. */
	private active: { id: number; tool: Tool; pen: boolean; start: PointerEvent; last: PointerEvent; begun: boolean } | null = null;
	/** Whether the pointer that lifted last may produce a click. */
	private lastUp = { mayClick: true, at: 0 };

	constructor(private host: InputHost) {
		const { wrapperEl } = host.canvas;
		const { signal } = this.abort;
		const on = <K extends keyof HTMLElementEventMap>(
			type: K, fn: (e: HTMLElementEventMap[K]) => void, passive = false
		) => wrapperEl.addEventListener(type, fn, { capture: true, signal, passive });

		on("pointerdown", (e) => this.onDown(e));
		on("pointermove", (e) => this.onMove(e));
		on("pointerup", (e) => this.onUp(e, false));
		on("pointercancel", (e) => this.onUp(e, true));
		on("pointerleave", (e) => {
			if (e.target === wrapperEl && e.pointerType === "pen") this.host.tool()?.hover?.(null);
		});
		on("touchstart", (e) => this.onTouchStart(e));
		on("touchmove", (e) => {
			// Stops Scribble and scrolling from taking over the Pencil mid-stroke.
			if (this.active && e.cancelable) e.preventDefault();
		});
		on("touchend", (e) => this.onTouchEnd(e));
		on("click", (e) => this.onClick(e));
	}

	destroy() {
		this.stop();
		this.abort.abort();
	}

	/** Drop whatever is in progress, for example because the tool changed. */
	stop() {
		this.cancelTool();
		this.killGesture(false);
	}

	private get canvas() {
		return this.host.canvas;
	}

	private get win(): Window {
		return this.canvas.wrapperEl.ownerDocument.defaultView ?? window;
	}

	private setInking(on: boolean) {
		this.canvas.wrapperEl.toggleClass("ck-inking", on);
	}

	// ---------- pointers ----------

	private onDown(e: PointerEvent) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") return this.onFingerDown(e);
		if (e.pointerType === "pen") this.catchPalms(this.palms.penDown());

		const target = e.target as Element;
		const tool = this.host.tool();
		if (target.closest(UI)) return;
		if (!tool) {
			if (e.pointerType !== "pen" || target.closest(EDITING)) return;
			this.host.leaveEditor();
			this.asMouse(e);
			return;
		}
		// Not `isPrimary`: with a palm on the glass, the Pencil may count as second.
		if (e.button !== 0 || this.canvas.readonly) return;
		this.take(e);
		if (this.active) this.endTool(this.active.last, true); // its pointerup never came
		this.host.leaveEditor();
		this.startTool(e, tool);
	}

	private onMove(e: PointerEvent) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") return this.onFingerMove(e);
		const tool = this.host.tool();
		if (e.pointerType === "pen" && !e.buttons) {
			this.palms.penHover(performance.now());
			tool?.hover?.((e.target as Element).closest(UI) ? null : e);
		}
		if (this.active?.id === e.pointerId) {
			this.take(e);
			this.moveTool(e);
		} else if (e.pointerType === "pen" && !tool && !(e.target as Element).closest(UI)) {
			this.asMouse(e);
		}
	}

	private onUp(e: PointerEvent, cancelled: boolean) {
		if (!e.isTrusted) return;
		if (e.pointerType === "touch") return this.onFingerUp(e, cancelled);
		if (e.pointerType === "pen") this.palms.penUp(performance.now());
		this.lifted(true);
		if (this.active?.id === e.pointerId) {
			this.take(e);
			this.endTool(e, cancelled);
		} else if (e.pointerType === "pen" && !this.host.tool() && !(e.target as Element).closest(UI)) {
			this.asMouse(e);
		}
	}

	private lifted(mayClick: boolean) {
		this.lastUp = { mayClick, at: performance.now() };
	}

	private take(e: Event) {
		e.stopImmediatePropagation();
		e.preventDefault();
	}

	/**
	 * Obsidian starts drags, resizes and selection boxes for a mouse, and has a
	 * separate path for touch; a Pencil matches neither. Without a tool, its
	 * events are replaced with a mouse's.
	 */
	private asMouse(e: PointerEvent) {
		if ((e.target as Element).closest(EDITING)) return;
		e.stopImmediatePropagation();
		e.target!.dispatchEvent(
			new PointerEvent(e.type, {
				bubbles: true, cancelable: true, composed: true, view: this.win,
				pointerId: e.pointerId, pointerType: "mouse", isPrimary: true,
				button: e.button, buttons: e.buttons, detail: e.detail,
				clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
				shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey,
			})
		);
	}

	// ---------- tools ----------

	private startTool(e: PointerEvent, tool: Tool) {
		this.active = { id: e.pointerId, tool, pen: e.pointerType !== "touch", start: e, last: e, begun: !tool.tap };
		try {
			this.canvas.wrapperEl.setPointerCapture(e.pointerId);
		} catch {
			// The pointer is already gone; its pointerup or cancel follows.
		}
		tool.hover?.(null);
		if (this.active.begun) {
			this.setInking(true);
			tool.down(e);
		}
	}

	private moveTool(e: PointerEvent) {
		const a = this.active!;
		// iPadOS sends most Pencil moves twice. Drawn twice, the line would double back.
		if (sameSpot(e, a.last) && e.pressure === a.last.pressure) return;
		a.last = e;
		if (!a.begun) {
			if (Math.hypot(e.clientX - a.start.clientX, e.clientY - a.start.clientY) <= SLOP) return;
			a.begun = true;
			this.setInking(true);
			a.tool.down(a.start);
		}
		const all = e.getCoalescedEvents?.() ?? [];
		a.tool.move(e, all.length && sameSpot(e, all[all.length - 1]) ? all : [...all, e]);
	}

	private endTool(e: PointerEvent, cancelled: boolean) {
		const { tool, begun } = this.active!;
		this.active = null;
		this.lifted(!begun && !cancelled); // the click that follows is the tap
		// The bar stays out of reach a moment longer: the hand lifts after the pen.
		this.win.setTimeout(() => !this.active && this.setInking(false), AFTER_PEN_UI_MS);
		if (!begun) return;
		if (cancelled && tool.tap) tool.cancel();
		else tool.up(e); // a cancelled stroke still keeps the ink already drawn
	}

	private cancelTool() {
		if (this.active?.begun) this.active.tool.cancel();
		this.active = null;
		this.setInking(false);
	}

	// ---------- fingers ----------

	private onFingerDown(e: PointerEvent) {
		const size = Math.max(e.width, e.height);
		const now = performance.now();
		const target = e.target as Element;
		if (this.palms.touchDown(e.pointerId, size, now, !!target.closest(UI)) || this.active?.pen) {
			this.take(e);
			return;
		}
		// These handle a finger themselves, and mustn't start a pan underneath.
		if (target.closest(UI) || target.closest(HANDLES) || target.closest(EDITING)) return;
		const tool = this.host.tool();
		if (!tool && this.scrolls(target)) return;
		e.preventDefault();
		this.host.leaveEditor();

		this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY });
		const count = this.touches.size;
		if (count === 1) {
			const { x = 0, y = 0, zoom = 0 } = this.canvas;
			this.gesture = { mode: "wait", startedAt: now, first: e, most: 1, moved: false, before: { x, y, zoom } };
			if (!tool) this.hold = this.win.setTimeout(() => this.onHold(), HOLD_MS);
			return;
		}
		const g = this.gesture;
		if (!g) return;
		g.most = Math.max(g.most, count);
		this.win.clearTimeout(this.hold);
		if (g.mode === "dead" || count > 3) return;
		if (g.mode === "drag" && now - g.startedAt > 250) return; // a stray finger
		if (g.mode === "drag") this.cancelDrag(g);
		this.cancelTool();
		this.startPinch(g);
	}

	private onFingerMove(e: PointerEvent) {
		if (this.palms.touchMove(e.pointerId, Math.max(e.width, e.height))) this.catchPalms([e.pointerId]);
		if (this.palms.isPalm(e.pointerId)) {
			this.take(e);
			return;
		}
		const t = this.touches.get(e.pointerId);
		const g = this.gesture;
		if (!t || !g) return;
		t.x = e.clientX;
		t.y = e.clientY;
		if (!g.moved && Math.hypot(t.x - t.startX, t.y - t.startY) > SLOP) {
			g.moved = true;
			this.win.clearTimeout(this.hold);
			if (g.mode === "wait") this.startOneFinger(g);
			else if (g.mode === "hold") this.startHeldDrag(g);
		}
		if (!g.moved) return;
		if (g.mode === "pan") this.pan(g);
		else if (g.mode === "pinch") this.pinch(g);
		else if (g.mode === "drag" && e.pointerId === g.first.pointerId) g.drag?.move?.(e);
		else if (g.mode === "tool" && this.active?.id === e.pointerId) this.moveTool(e);
	}

	private onFingerUp(e: PointerEvent, cancelled: boolean) {
		const palm = this.palms.isPalm(e.pointerId);
		this.palms.touchUp(e.pointerId);
		this.lifted(!palm);
		if (palm) this.take(e);
		if (!this.touches.delete(e.pointerId)) return;
		const g = this.gesture;
		if (!g) return;
		if (cancelled) g.mode = g.mode === "wait" ? "dead" : g.mode;

		if (g.mode === "drag" && e.pointerId === g.first.pointerId) {
			g.drag?.end?.(e);
			g.drag?.cleanup?.();
			g.drag = undefined;
			g.mode = "dead";
		} else if (g.mode === "tool" && this.active?.id === e.pointerId) {
			this.endTool(e, cancelled);
			g.mode = "dead";
		} else if (g.mode === "pinch" && this.touches.size === 1) {
			// The other finger rarely lifts at the same instant. Let it keep
			// panning only where one finger may.
			if (g.moved && !this.host.tool()) this.startPan(g);
		}
		if (this.touches.size === 0) this.finish(g, e, palm || cancelled);
	}

	/** The last finger lifted. */
	private finish(g: Gesture, e: PointerEvent, spoiled: boolean) {
		this.gesture = null;
		this.win.clearTimeout(this.hold);
		this.canvas.setDragging?.(false);
		const now = performance.now();
		const tool = this.host.tool();
		let mayClick = false;
		if (g.moved || spoiled) {
			// Not a tap of any kind.
		} else if (g.mode === "hold") {
			this.openMenu(g.first);
		} else if (g.mode === "wait") {
			// With a tool out, a tap while the Pencil is near is the hand brushing by.
			mayClick = !tool || !!tool.tap || !this.palms.handIsNear(now);
			if (mayClick && !tool?.tap && e.target === this.canvas.wrapperEl) this.canvas.deselectAll?.();
		} else if (g.mode === "pinch" && now - g.startedAt < TAP_MS && !this.palms.handIsNear(now)) {
			if (g.most === 2) this.host.undo();
			else if (g.most === 3) this.host.redo();
		}
		this.lifted(mayClick);
	}

	private startOneFinger(g: Gesture) {
		const tool = this.host.tool();
		if (tool?.fingers && !this.canvas.readonly) {
			g.mode = "tool";
			this.startTool(g.first, tool);
		} else if (tool) {
			g.mode = "dead";
		} else {
			const held = this.selectedAt(g.first);
			if (held) this.startDrag(g, held.el, held.node);
			else this.startPan(g);
		}
	}

	/** Pan and drag both hide the selection menu until the finger lifts. */
	private startPan(g: Gesture) {
		g.mode = "pan";
		const [t] = this.touches.values();
		g.anchor = this.canvas.posFromClient!(t);
		this.canvas.setDragging?.(true);
	}

	private pan(g: Gesture) {
		const [t] = this.touches.values();
		const at = this.canvas.posFromClient!(t);
		this.canvas.panBy!(g.anchor!.x - at.x, g.anchor!.y - at.y);
	}

	private startPinch(g: Gesture) {
		g.mode = "pinch";
		const { mid, spread } = this.fingers();
		g.anchor = this.canvas.posFromClient!(mid);
		g.spread = spread;
		g.baseScale = this.canvas.scale ?? 1;
		g.zooming = false;
	}

	private fingers() {
		const [a, b] = this.touches.values();
		return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) };
	}

	private pinch(g: Gesture) {
		if (this.touches.size < 2) return;
		const c = this.canvas;
		const { mid, spread } = this.fingers();
		c.setDragging?.(true);
		if (!g.zooming && Math.abs(spread - g.spread!) > ZOOM_SLOP) {
			g.zooming = true;
			g.spread = spread; // zoom from here, or it would jump
		}
		if (g.zooming && g.spread! > 0) {
			const zoom = clampZoom(Math.log2((g.baseScale! * spread) / g.spread!));
			c.zoom = c.tZoom = zoom;
			c.scale = Math.pow(2, zoom);
			c.markViewportChanged!();
			c.pauseAnimation = Date.now() + 200;
		}
		const at = c.posFromClient!(mid);
		c.panBy!(g.anchor!.x - at.x, g.anchor!.y - at.y);
	}

	// ---------- moving things ----------

	/** The selected thing under a finger, unless it fills the view: then there
	 *  would be nowhere left to pan from. */
	private selectedAt(e: PointerEvent): { el: HTMLElement; node?: CanvasNodeLike } | null {
		const c = this.canvas;
		if (c.readonly || !c.selection?.size) return null;
		if (c.selection.size > 1) {
			const box = (e.target as Element).closest<HTMLElement>(".canvas-selection.mod-group-selection");
			return box ? { el: box } : null;
		}
		const [node] = c.selection;
		const el = node.nodeEl;
		if (!el) return null;
		const hit = nodeAt(c, e, 10);
		if (hit !== node && !(isInside(node, c.posFromEvt!(e)) && e.target instanceof Node && el.contains(e.target))) return null;
		const view = c.wrapperEl.getBoundingClientRect();
		const box = el.getBoundingClientRect();
		const fillsX = box.left < view.left && box.right > view.right;
		const fillsY = box.top < view.top && box.bottom > view.bottom;
		return fillsX || fillsY ? null : { el, node };
	}

	private startDrag(g: Gesture, el: HTMLElement, node?: CanvasNodeLike) {
		const drag = this.canvas.handleSelectionDrag?.(g.first, el, node);
		if (!drag) return this.startPan(g);
		g.mode = "drag";
		g.drag = drag;
	}

	private cancelDrag(g: Gesture) {
		g.drag?.cancel?.();
		g.drag?.cleanup?.();
		g.drag = undefined;
	}

	private onHold() {
		const g = this.gesture;
		if (g?.mode === "wait" && !g.moved && this.touches.size === 1) g.mode = "hold";
	}

	/** Held still, then moved: move what's under the finger, or box-select. */
	private startHeldDrag(g: Gesture) {
		const c = this.canvas;
		const node = nodeAt(c, g.first, 10);
		if (node?.nodeEl && !c.readonly) {
			if (!c.selection?.has(node)) c.selectOnly?.(node);
			this.startDrag(g, node.nodeEl, node);
		} else {
			c.deselectAll?.();
			g.drag = c.handleDragToSelect?.(g.first, false, new Set());
			g.mode = g.drag ? "drag" : "dead";
		}
	}

	private openMenu(e: PointerEvent) {
		const el = nodeAt(this.canvas, e, 10)?.nodeEl ?? (e.target as Element);
		el.dispatchEvent(new MouseEvent("contextmenu", {
			bubbles: true, cancelable: true, view: this.win,
			clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
		}));
	}

	// ---------- palms ----------

	/** These touches turned out to be the hand: undo what they started. */
	private catchPalms(ids: number[]) {
		if (!ids.length) return;
		const wasGesture = ids.some((id) => this.touches.has(id));
		for (const id of ids) this.touches.delete(id);
		if (wasGesture) this.killGesture(true);
	}

	private killGesture(putBack: boolean) {
		const g = this.gesture;
		this.win.clearTimeout(this.hold);
		this.gesture = null;
		this.touches.clear();
		if (!g) return;
		if (g.mode === "drag") this.cancelDrag(g);
		if (g.mode === "tool" && !this.active?.pen) this.cancelTool();
		if (g.mode === "pan" || g.mode === "pinch") {
			const { x, y, zoom } = g.before;
			if (putBack && g.moved && performance.now() - g.startedAt < UNDO_PAN_MS) {
				this.canvas.scale = Math.pow(2, zoom);
				this.canvas.setViewport?.(x, y, zoom);
			}
			this.canvas.setDragging?.(false);
		}
	}

	// ---------- the browser's own taps ----------
	// Pointer events come before the matching touch events, and clicks after both.

	private onTouchStart(e: TouchEvent) {
		// While inking: no click at the end, and no Scribble taking the stroke.
		if (this.active?.pen && this.active.begun && e.cancelable) e.preventDefault();
	}

	private onTouchEnd(e: TouchEvent) {
		if (!this.lastUp.mayClick && e.cancelable) e.preventDefault();
	}

	private onClick(e: MouseEvent) {
		if (!e.isTrusted) return;
		if (!this.lastUp.mayClick && performance.now() - this.lastUp.at < 500) {
			this.take(e);
			return;
		}
		const tool = this.host.tool();
		if (!tool || (e.target as Element).closest(UI)) return;
		if (tool.tap && !this.canvas.readonly) {
			this.take(e);
			tool.tap(e);
		}
	}

	/** Whether a finger here should scroll a focused card's contents instead. */
	private scrolls(target: Element): boolean {
		for (let el: Element | null = target; el && el !== this.canvas.wrapperEl; el = el.parentElement) {
			if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue;
			const { overflowX, overflowY } = getComputedStyle(el);
			if (/auto|scroll/.test(overflowX + overflowY)) return true;
		}
		return false;
	}
}

const sameSpot = (a: PointerEvent, b: PointerEvent) => a.clientX === b.clientX && a.clientY === b.clientY;

const isInside = (n: CanvasNodeLike, p: Point2) =>
	p.x >= n.x! && p.y >= n.y! && p.x <= n.x! + n.width! && p.y <= n.y! + n.height!;
