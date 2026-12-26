import { EditorView, ViewUpdate } from "@codemirror/view";
import { App, MarkdownView, Notice, Platform } from "obsidian";
import { Bar, BarHost, ButtonDef, BUTTONS, HISTORY, swatches, ToolId } from "../bar";
import { Point2 } from "../canvas";
import { menuButton } from "../editor";
import { Tool } from "../input";
import { LiveLayer } from "../live";
import { isIPad } from "../platform";
import { CanvasKitSettings, HIGHLIGHT_COLORS, INK_COLORS, NOTE_SIZES } from "../settings";
import { NoteFingers, NoteFingersHost } from "./fingers";
import { InkLayer } from "./layer";
import { NoteInput, NoteInputHost, NOTE_UI } from "./input";
import { InkStore, NoteInk } from "./store";
import { NoteTrackpad, NoteTrackpadHost } from "./trackpad";
import { GAP, PageZoom, roomFor, shiftToShow, Sides } from "./zoom";
import { EditorText, NoteText, PreviewRenderer, ReadingText } from "./textmap";
import {
	allHighlights, boxOfPicked, movePicked, NoteContext, NoteEraser, NoteLasso, NotePen, Picked, pickedStrokes, recolorPicked,
	removePicked,
} from "./tools";

export interface NotePageHost {
	app: App;
	settings: CanvasKitSettings;
	store: InkStore;
	saveSettings(): void;
}

const NOTE_BUTTONS: ButtonDef[] = [
	...BUTTONS.filter((b) => ["lasso", "pen", "pencil", "highlighter", "eraser"].includes(b.id)),
	...HISTORY,
	{ id: "done", icon: "lucide-check", label: "Done", key: "Escape", split: true },
];

/** Things under the pointer that a click is for, rather than for ink on top of them. */
const CLICKABLE = "a, button, input, select, .cm-link, .cm-url, .cm-hmd-internal-link, .clickable-icon, .collapse-indicator";
const TAP_MS = 400;
const SLOP = 8;
const FOCUS_MS = 300;
/** Keys that move the cursor. */
const CURSOR_KEYS = /^(Arrow|Home$|End$|Page)/;

type EditorWithCm = { cm?: EditorView };

/** One pane showing a note, and the ink on it. */
export class NotePage implements NoteInputHost, NoteFingersHost, NoteTrackpadHost, BarHost {
	readonly buttons = NOTE_BUTTONS;
	readonly sizes = NOTE_SIZES;
	readonly el: HTMLElement;
	picked: Picked | null = null;
	/** The drawing tool that's out. Only on iPad. */
	toolId: ToolId = "pen";
	private ink: NoteInk | null = null;
	private text: NoteText | null = null;
	private layer: InkLayer | null = null;
	private stopInk: (() => void) | null = null;
	private stopView: (() => void) | null = null;
	private abort = new AbortController();
	/** Editing and reading are two elements, one of them hidden. */
	private mode = new ResizeObserver(() => this.refresh());
	private button: HTMLElement | null = null;
	drawing: { bar: Bar; input: NoteInput; live: LiveLayer; tools: Partial<Record<ToolId, Tool>> } | null = null;
	private zoom: PageZoom | null = null;
	/** The page was moved to show what got selected, rather than by hand. */
	private lent = false;
	private selection: { box: HTMLElement; menu: HTMLElement } | null = null;
	/** The last thing done here was to ink, so undo is about that. */
	private inkFresh = false;
	private press: { x: number; y: number; at: number } | null = null;

	constructor(private host: NotePageHost, readonly view: MarkdownView) {
		this.el = view.contentEl;
		if (isIPad()) {
			this.button = view.addAction("lucide-pen-tool", "Draw on this note", () => this.toggleDrawing());
			this.button.addClass("ck-draw-action");
		}
		const { signal } = this.abort;
		const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void) =>
			el.addEventListener(type, fn, { capture: true, signal, passive: false });
		on(this.el, "touchstart", (e) => {
			const t = e.touches[0];
			this.press = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
		});
		on(this.el, "touchend", (e) => this.onTouchEnd(e));
		new NoteTrackpad(this, signal);
		if (Platform.isIosApp) {
			new NoteFingers(this, signal);
			// Typing needs the page as it usually is. The cursor comes first, though: it
			// goes to where the finger was.
			on(this.el, "focusin", (e) => {
				if ((e.target as Element).matches(":read-write")) this.win.setTimeout(() => this.settle(), FOCUS_MS);
			});
		}
		on(this.el, "click", (e) => this.onClick(e));
		on(view.containerEl, "keydown", (e) => this.onKey(e));
		for (const child of Array.from(this.el.children)) this.mode.observe(child);
		this.refresh();
	}

	destroy() {
		this.abort.abort();
		this.mode.disconnect();
		this.finish();
		this.detachView();
		this.leaveInk();
		this.button?.remove();
	}

	// ---------- following the pane ----------

	/** Call when the pane may show another note, or show it another way. */
	refresh() {
		const { file } = this.view;
		if (this.ink?.file !== file) {
			this.finish();
			this.detachView();
			this.leaveInk();
			if (file?.extension === "md") {
				this.ink = this.host.store.use(file);
				this.stopInk = this.ink.onChange(() => {
					this.layout();
					this.drawing?.bar.update();
				});
			}
		}
		if (!this.ink) return;
		const cm = (this.view.editor as unknown as EditorWithCm).cm;
		const renderer = (this.view.previewMode as unknown as { renderer?: PreviewRenderer }).renderer;
		const reading = this.view.getMode() === "preview";
		const scroller = reading ? renderer?.previewEl : cm?.scrollDOM;
		if (scroller && this.text?.scroller !== scroller) {
			this.detachView();
			if (reading) this.attachReading(renderer!);
			else this.attachEditor(cm!);
			if (this.drawing) this.holdZoom();
		}
		this.layout();
	}

	private leaveInk() {
		this.stopInk?.();
		this.stopInk = null;
		if (this.ink) this.host.store.release(this.ink);
		this.ink = null;
		this.inkFresh = false;
	}

	private detachView() {
		this.select(null);
		this.zoom?.destroy();
		this.zoom = null;
		this.stopView?.();
		this.stopView = null;
		this.layer?.destroy();
		this.layer = null;
		this.text = null;
	}

	private attachEditor(cm: EditorView) {
		const ink = this.ink!;
		this.text = new EditorText(cm);
		this.layer = new InkLayer(this.text);
		pages.set(cm, this);
		ink.editors++;
		this.stopView = () => {
			pages.delete(cm);
			ink.editors--;
		};
	}

	private attachReading(renderer: PreviewRenderer) {
		this.text = new ReadingText(renderer);
		this.layer = new InkLayer(this.text);
		// Sections come and go while scrolling, before the next paint.
		const changed = () => this.ink?.marks.length && this.layout();
		const nodes = new MutationObserver(changed);
		nodes.observe(renderer.sizerEl, { childList: true, subtree: true });
		const size = new ResizeObserver(changed);
		size.observe(renderer.sizerEl);
		this.stopView = () => {
			nodes.disconnect();
			size.disconnect();
		};
	}

	onEditorUpdate(u: ViewUpdate) {
		const { ink, text } = this;
		if (!ink || !text) return;
		if (u.docChanged) {
			if (this.away && u.view.hasFocus) this.win.requestAnimationFrame(() => this.settle());
			this.inkFresh = false;
			if (!ink.marks.length && !this.drawing) return ink.follow(text.text());
			u.view.requestMeasure({
				key: this, read: () => {
					ink.follow(text.text());
					this.layout();
				},
			});
		} else if (ink.marks.length && (u.geometryChanged || u.viewportChanged)) {
			this.layout();
		}
	}

	private layout() {
		const { ink, text, layer } = this;
		if (!ink?.ready || !text || !layer) return;
		const now = text.text();
		if (now !== ink.text) {
			// Another pane may be ahead of this one; then its text will follow.
			if (text instanceof ReadingText && ink.editors) return;
			return ink.follow(now); // which ends up here again
		}
		layer.layout(ink.marks);
		if (this.picked) this.showSelection();
	}

	get marks() {
		return this.ink?.marks ?? [];
	}

	private get context(): NoteContext | null {
		const { ink, text, layer, drawing, picked } = this;
		if (!ink || !text || !layer) return null;
		return {
			ink, text, layer, picked, live: drawing?.live as LiveLayer, settings: this.host.settings,
			win: this.win,
			hideOptions: () => this.drawing?.bar.closeOptions(),
			select: (p, reveal) => this.select(p, reveal),
		};
	}

	// ---------- drawing ----------

	toggleDrawing() {
		if (this.drawing) this.finish();
		else this.start();
	}

	/** While drawing, the blank paper beside the note is there all the time. */
	private holdZoom() {
		this.openZoom().keep = true;
	}

	private openZoom(): PageZoom {
		if (!this.zoom || this.zoom.over) {
			this.zoom = new PageZoom(this.text!, this.win, () => this.inkRoom(), () => {
				if (this.picked) this.showSelection();
			});
		}
		return this.zoom;
	}

	/** How far the page has to move to see all the ink in its margins. */
	private inkRoom(): Sides {
		return roomFor(this.layer!.reach(this.marks), this.el.clientWidth);
	}

	private closeZoom(anchor?: number | null) {
		if (!this.zoom) return;
		this.zoom.keep = false;
		this.zoom.leave(anchor);
	}

	private get win(): Window {
		return this.el.ownerDocument.defaultView ?? window;
	}

	private start() {
		if (!this.ink?.ready || !this.text) {
			new Notice("This note is still loading. Try again in a moment.");
			return;
		}
		this.select(null);
		(this.el.ownerDocument.activeElement as HTMLElement | null)?.blur();
		this.el.addClasses(["ck-editor", "ck-note-drawing"]);
		this.el.dataset.ignoreSwipe = "true"; // or a sideways stroke would open a sidebar
		const live = new LiveLayer({
			wrapperEl: this.el, scale: () => this.text!.view.scale, origin: () => {
				const p = this.text!.toPage({ clientX: 0, clientY: 0 });
				const { scale } = this.text!.view;
				return { x: -p.x * scale, y: -p.y * scale };
			},
		});
		// Tools outlive a switch between editing and reading, so they ask each time.
		const page = this;
		const ctx = {
			live, settings: this.host.settings, win: this.win,
			get ink() { return page.ink!; },
			get text() { return page.text!; },
			get layer() { return page.layer!; },
			get picked() { return page.picked; },
			hideOptions: () => page.drawing?.bar.closeOptions(),
			select: (p: Picked | null, reveal?: boolean) => page.select(p, reveal),
		} satisfies NoteContext;
		this.drawing = {
			live, input: new NoteInput(this), bar: new Bar<BarHost>(this),
			tools: {
				pen: new NotePen(ctx, "pen"), pencil: new NotePen(ctx, "pencil"), highlighter: new NotePen(ctx, "highlighter"),
				eraser: new NoteEraser(ctx), lasso: new NoteLasso(ctx),
			},
		};
		this.holdZoom();
		this.button?.addClass("is-active");
		this.setTool(this.toolId);
	}

	finish() {
		const { drawing } = this;
		if (!drawing) return;
		this.select(null);
		drawing.input.destroy();
		drawing.bar.destroy();
		drawing.live.destroy();
		this.drawing = null;
		this.closeZoom();
		this.el.removeClasses(["ck-editor", "ck-note-drawing"]);
		delete this.el.dataset.ckTool;
		delete this.el.dataset.ignoreSwipe;
		this.button?.removeClass("is-active");
		this.ink?.flush();
	}

	get barEl() {
		return this.el;
	}

	get brushes() {
		return this.host.settings.note.brushes;
	}

	get eraser() {
		return this.host.settings.note.eraser;
	}

	get colors() {
		return this.host.settings;
	}

	saveSettings() {
		this.host.saveSettings();
	}

	setTool(id: ToolId) {
		if (!this.drawing) return;
		this.drawing.input.stop();
		if (id !== "lasso") this.select(null);
		this.toolId = id;
		this.el.dataset.ckTool = id;
		this.drawing.bar.update();
	}

	tool(): Tool {
		return this.drawing!.tools[this.toolId]!;
	}

	scroller() {
		return this.text!.scroller;
	}

	get canUndo() {
		return !!this.ink?.canUndo;
	}

	get canRedo() {
		return !!this.ink?.canRedo;
	}

	pinch(mid: Point2, spread: number, starting: boolean) {
		if (!this.text) return;
		if (starting) {
			this.lent = false;
			this.openZoom().start(mid, spread);
		} else {
			this.zoom?.move(mid, spread);
		}
	}

	pinchEnd() {
		this.zoom?.end();
	}

	slide(by: number, starting: boolean) {
		if (starting && this.text) {
			const { left, right } = this.inkRoom();
			if (!left && !right && !this.away && !this.drawing) return;
			this.lent = false;
			this.openZoom();
		}
		this.zoom?.slide(by, starting);
	}

	slideEnd() {
		this.zoom?.slideEnd();
	}

	scrolled() {
		this.zoom?.halt();
		if (this.lent && !this.picked && !this.drawing) this.dragged();
	}

	get away() {
		return !!this.zoom?.away;
	}

	dragged() {
		if (this.away) this.closeZoom(null);
	}

	/** Back to normal for typing, with the cursor staying where it is on screen. */
	private settle() {
		if (this.drawing || !this.away || !this.text) return;
		const cm = (this.view.editor as unknown as EditorWithCm).cm;
		const cursor = cm?.hasFocus ? cm.coordsAtPos(cm.state.selection.main.head) : null;
		const pane = this.el.getBoundingClientRect();
		const seen = cursor && cursor.top > pane.top && cursor.bottom < pane.bottom;
		this.closeZoom(seen ? cursor.top - pane.top : undefined);
	}

	undo() {
		this.select(null);
		this.ink?.undo();
	}

	redo() {
		this.select(null);
		this.ink?.redo();
	}

	// ---------- selecting ----------

	/** A finger tapped the note while drawing. */
	tap(at: { clientX: number; clientY: number }) {
		if (!this.pickAt(at, 12)) this.select(null);
		this.drawing?.bar.closeOptions();
	}

	/** Select the ink at a point. False if there's none, or it's selected already. */
	private pickAt(at: { clientX: number; clientY: number }, reach: number): boolean {
		if (!this.text || !this.layer || !this.marks.length) return false;
		const { x, y } = this.text.toPage(at);
		const mark = this.layer.markAt(x, y, reach / this.text.view.scale);
		if (!mark || this.picked?.has(mark.id)) return false;
		this.select(new Map([[mark.id, "all"]]), true);
		return true;
	}

	private onTouchEnd(e: TouchEvent) {
		const { press } = this;
		this.press = null;
		const target = e.target as Element;
		if (this.drawing || !press || e.touches.length || target.closest(NOTE_UI)) return;
		const t = e.changedTouches[0];
		if (e.timeStamp - press.at > TAP_MS || Math.hypot(t.clientX - press.x, t.clientY - press.y) > SLOP) return;
		// The first tap selects the ink. A second one reaches the text below it.
		if (target.closest(CLICKABLE) || !this.pickAt(t, 10)) return this.select(null);
		e.preventDefault();
		e.stopPropagation();
	}

	private onClick(e: MouseEvent) {
		const target = e.target as Element;
		if (this.drawing || target.closest(NOTE_UI) || (e as PointerEvent).pointerType === "touch") return;
		const selecting = !this.el.ownerDocument.getSelection()?.isCollapsed;
		if (selecting || target.closest(CLICKABLE) || !this.pickAt(e, 4)) this.select(null);
	}

	private onKey(e: KeyboardEvent) {
		const { picked, ink } = this;
		const mod = e.metaKey || e.ctrlKey;
		const done = () => {
			e.preventDefault();
			e.stopPropagation();
		};
		if (this.away && CURSOR_KEYS.test(e.key)) this.win.requestAnimationFrame(() => this.settle());
		if (mod && e.key.toLowerCase() === "z" && (this.inkFresh || this.drawing)) {
			if (e.shiftKey ? ink?.redo() : ink?.undo()) {
				this.select(null);
				done();
			}
			return;
		}
		if (e.key === "Escape" && (picked || this.drawing)) {
			if (picked) this.select(null);
			else this.finish();
			return done();
		}
		if (this.drawing && !mod && !e.altKey && !e.repeat) {
			const def = NOTE_BUTTONS.find((b) => b.key === e.key.toLowerCase());
			if (def) {
				this.drawing.bar.press(def.id);
				return done();
			}
		}
		if (!picked || ["Shift", "Meta", "Control", "Alt"].includes(e.key)) return;
		if ((e.key === "Backspace" || e.key === "Delete") && ink && !allHighlights(ink, picked)) {
			// Not for highlights: there the cursor is in the text, which is what's being edited.
			this.remove();
			return done();
		}
		if (!mod) this.select(null);
	}

	select(picked: Picked | null, reveal = false) {
		this.selection?.box.remove();
		this.selection?.menu.remove();
		this.selection = null;
		this.picked = picked;
		if (picked) this.showSelection();
		if (reveal) this.reveal();
	}

	/** Bring the selected ink into view, if part of it isn't. */
	private reveal() {
		const { text, selection, picked } = this;
		const ctx = this.context;
		// Highlighted text is left alone: a click there is also for the cursor.
		if (!ctx || !text || !selection || !picked || !pickedStrokes(ctx, picked).size) return;
		const box = boxOfPicked(ctx, picked)!;
		const clear = this.clearArea();
		const from = text.toPage({ clientX: clear.left, clientY: clear.top });
		const to = text.toPage({ clientX: clear.right, clientY: clear.bottom });
		const { scale } = text.view;
		const x = shiftToShow(from.x, to.x, box.left, box.right, GAP / scale);
		const y = shiftToShow(from.y, to.y, box.top, box.bottom, (selection.menu.offsetHeight + GAP) / scale);
		if (!x && !y) return;
		this.lent ||= !this.away;
		this.openZoom().moveBy(x, y);
	}

	/** The part of the pane that has no buttons or bars over it, on screen. */
	private clearArea() {
		const { left, right, top, bottom } = this.el.getBoundingClientRect();
		const clear = { left, right, top, bottom };
		const doc = this.el.ownerDocument;
		const bars = [
			this.view.containerEl.querySelector(".view-header"), this.el.querySelector(".ck-bar"),
			doc.querySelector(".mobile-navbar"), doc.querySelector(".mobile-toolbar"), doc.querySelector(".status-bar"),
		];
		for (const bar of bars) {
			const r = bar?.getBoundingClientRect();
			if (!r?.height) continue;
			if (r.top + r.bottom < top + bottom) clear.top = Math.max(clear.top, r.bottom);
			else clear.bottom = Math.min(clear.bottom, r.top);
		}
		return clear;
	}

	private showSelection() {
		const { layer, text, picked } = this;
		const ctx = this.context;
		const box = ctx && picked && boxOfPicked(ctx, picked);
		if (!ctx || !box || !layer || !text) return this.select(null);
		if (!this.selection) {
			const el = layer.el.createDiv({ cls: "ck-note-selection" });
			const menu = layer.el.createDiv({ cls: "canvas-menu ck-note-menu ck-lasso-menu" });
			this.buildMenu(menu);
			this.selection = { box: el, menu };
		}
		const { box: el, menu } = this.selection;
		el.toggleClass("is-movable", !!this.drawing && this.toolId === "lasso" && pickedStrokes(ctx, picked).size > 0);
		el.setCssStyles({
			left: `${box.left - 4}px`, top: `${box.top - 4}px`,
			width: `${box.right - box.left + 8}px`, height: `${box.bottom - box.top + 8}px`,
		});
		// Above the ink, or below it when that's out of view.
		const pane = this.el.getBoundingClientRect();
		const from = text.toPage({ clientX: pane.left, clientY: pane.top });
		const to = text.toPage({ clientX: pane.right, clientY: pane.bottom });
		const { scale } = text.view; // the menu itself stays the same size
		const height = menu.offsetHeight / scale;
		const gap = 14 / scale;
		const colors = menu.querySelector<HTMLElement>(".canvas-submenu");
		const half = Math.max(menu.offsetWidth, colors?.offsetWidth ?? 0) / 2 / scale + 8 / scale;
		const fits = box.top - height - gap - 50 / scale > from.y; // with room for the colours
		menu.toggleClass("is-below", !fits);
		menu.setCssStyles({
			left: `${Math.max(from.x + half, Math.min(to.x - half, (box.left + box.right) / 2))}px`,
			top: `${fits ? box.top - gap - menu.offsetHeight : Math.min(box.bottom + gap, to.y - height - gap)}px`,
		});
	}

	private buildMenu(el: HTMLElement) {
		menuButton(el, "lucide-trash-2", "Delete", () => this.remove());
		if (this.drawing && pickedStrokes(this.context!, this.picked!).size) {
			menuButton(el, "lucide-files", "Duplicate", () => {
				this.changed(() => movePicked(this.context!, { x: 20, y: 20, scale: 1 }, true));
			});
		}
		menuButton(el, "lucide-palette", "Color", (button) => {
			const open = el.querySelector(".canvas-submenu");
			button.toggleClass("is-active", !open);
			if (open) {
				open.remove();
				return this.showSelection();
			}
			const sub = el.createDiv({ cls: "canvas-submenu ck-pop-row" });
			const colors = allHighlights(this.ink!, this.picked!) ? HIGHLIGHT_COLORS : INK_COLORS;
			swatches(sub, this.host.settings, colors, undefined, (c) => this.changed(() => recolorPicked(this.context!, c)));
			this.showSelection();
		});
	}

	private changed(run: () => void) {
		run();
		this.inkFresh = true;
	}

	private remove() {
		this.changed(() => removePicked(this.context!));
		this.offerUndo("Ink deleted.");
	}

	removeAll() {
		this.select(null);
		this.changed(() => this.ink?.change([]));
		this.offerUndo("All ink in this note deleted.");
	}

	/** Phones have no undo key, and two fingers only undo while drawing. */
	private offerUndo(message: string) {
		if (this.drawing) return;
		const { ink } = this;
		const notice = new Notice(message, 6000);
		notice.messageEl.createEl("button", { text: "Undo", cls: "ck-notice-button" }).addEventListener("click", () => ink?.undo());
	}
}

/** Which pane each editor belongs to. */
const pages = new WeakMap<EditorView, NotePage>();

/** Tells panes when their text changes, moves or scrolls into view. */
export const noteInkExtension = EditorView.updateListener.of((u) => pages.get(u.view)?.onEditorUpdate(u));
