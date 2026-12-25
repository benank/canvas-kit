import { setIcon } from "obsidian";
import type { Editor } from "./editor";
import { ratioValue, RATIOS } from "./frames";
import { Brush } from "./ink";
import { BRUSH_SIZES, BrushSettings, HIGHLIGHT_COLORS, INK_COLORS } from "./settings";

export type ToolId = "select" | "lasso" | Brush | "eraser" | "frame" | "text";
/** Buttons that do something, or open choices, without becoming the active tool. */
const ACTIONS = ["image", "card", "undo", "redo", "done"] as const;
type ActionId = (typeof ACTIONS)[number];
export type ButtonId = ToolId | ActionId;

export const isAction = (id: ButtonId): id is ActionId => (ACTIONS as readonly string[]).includes(id);

export interface ButtonDef {
	id: ButtonId;
	icon: string;
	label: string;
	key?: string;
	/** Starts a new group, set off by a thin line. */
	split?: boolean;
}

export const HISTORY: ButtonDef[] = [
	{ id: "undo", icon: "lucide-undo-2", label: "Undo", split: true },
	{ id: "redo", icon: "lucide-redo-2", label: "Redo" },
];

export const BUTTONS: ButtonDef[] = [
	{ id: "select", icon: "lucide-mouse-pointer-2", label: "Select", key: "v" },
	{ id: "lasso", icon: "lucide-lasso", label: "Lasso", key: "l" },
	{ id: "pen", icon: "lucide-pen-line", label: "Pen", key: "p", split: true },
	{ id: "pencil", icon: "lucide-pencil", label: "Pencil", key: "b" },
	{ id: "highlighter", icon: "lucide-highlighter", label: "Highlighter", key: "h" },
	{ id: "eraser", icon: "lucide-eraser", label: "Eraser", key: "e" },
	{ id: "frame", icon: "lucide-frame", label: "Frame", key: "f", split: true },
	{ id: "text", icon: "lucide-type", label: "Text", key: "t" },
	{ id: "image", icon: "lucide-image", label: "Image", key: "i" },
	{ id: "card", icon: "lucide-sticky-note", label: "Card or note", key: "c" },
	...HISTORY,
];

const isBrush = (id: ButtonId): id is Brush => id === "pen" || id === "pencil" || id === "highlighter";

/** What a bar needs from whatever it draws on. */
export interface BarHost {
	/** The view the bar floats over. */
	barEl: HTMLElement;
	buttons: ButtonDef[];
	sizes: Record<Brush | "eraser", number[]>;
	toolId: ToolId;
	brushes: Record<Brush, BrushSettings>;
	eraser: { size: number; whole: boolean };
	colors: { customColor: string | null };
	canUndo: boolean;
	canRedo: boolean;
	setTool(id: ToolId): void;
	undo(): void;
	redo(): void;
	saveSettings(): void;
	/** For the `done` button. */
	finish?(): void;
}

/** The slim tool bar, sitting where Obsidian has its own add-card bar. */
export class Bar<H extends BarHost = BarHost> {
	private el: HTMLElement;
	private pop: HTMLElement | null = null;
	private popFor: ButtonId | null = null;
	private buttons = new Map<ButtonId, HTMLButtonElement>();

	constructor(protected host: H) {
		this.el = host.barEl.createDiv({ cls: "ck-bar", attr: { role: "toolbar", "aria-label": "Drawing tools" } });
		for (const def of host.buttons) {
			if (def.split) this.el.createDiv({ cls: "ck-bar-split" });
			const button = this.el.createEl("button", { cls: "clickable-icon ck-bar-button", attr: { "aria-label": def.label } });
			setIcon(button, def.icon);
			if (isBrush(def.id)) button.createSpan({ cls: "ck-bar-tint" });
			button.addEventListener("click", () => this.press(def.id));
			this.buttons.set(def.id, button);
		}
		this.update();
	}

	destroy() {
		this.closeOptions();
		this.el.remove();
	}

	/** Pressing the active tool again shows or hides its options. */
	press(id: ButtonId) {
		const wasOpen = this.popFor === id;
		if (id === "done") return this.host.finish?.();
		if (id === "undo" || id === "redo") {
			this.closeOptions();
			return this.host[id]();
		}
		if (id === "image" || id === "card") {
			this.closeOptions();
			if (!wasOpen) this.openOptions(id);
			return;
		}
		const wasActive = this.host.toolId === id;
		this.closeOptions();
		this.host.setTool(id);
		if (!(wasActive && wasOpen)) this.openOptions(id);
	}

	update() {
		const { brushes, toolId, canUndo, canRedo } = this.host;
		for (const [id, button] of this.buttons) {
			if (id === "undo") button.disabled = !canUndo;
			if (id === "redo") button.disabled = !canRedo;
			if (isAction(id)) continue;
			button.toggleClass("is-active", id === toolId);
			button.setAttr("aria-pressed", String(id === toolId));
			if (isBrush(id)) button.style.setProperty("--ck-tint", brushes[id].color ?? "var(--text-normal)");
		}
	}

	closeOptions() {
		this.pop?.remove();
		this.pop = null;
		this.popFor = null;
	}

	/** Fill the popover of a button that only some bars have. */
	protected moreOptions(_pop: HTMLElement, _id: ButtonId): boolean {
		return false;
	}

	private openOptions(id: ButtonId) {
		const pop = createDiv({ cls: "ck-pop" });
		if (isBrush(id)) this.brushOptions(pop, id);
		else if (id === "eraser") this.eraserOptions(pop);
		else if (!this.moreOptions(pop, id)) return;

		const wrap = this.host.barEl;
		wrap.append(pop);
		this.pop = pop;
		this.popFor = id;
		// Above its button, but never past the edge of the view.
		const button = this.buttons.get(id)!.getBoundingClientRect();
		const view = wrap.getBoundingClientRect();
		const half = pop.offsetWidth / 2;
		const centre = button.left + button.width / 2 - view.left;
		pop.setCssStyles({
			left: `${Math.max(half + 8, Math.min(view.width - half - 8, centre))}px`,
			bottom: `${view.bottom - this.el.getBoundingClientRect().top + 8}px`,
		});
	}

	/** Redraw the open popover after a choice in it. */
	private refresh() {
		const id = this.popFor;
		this.update();
		this.closeOptions();
		if (id) this.openOptions(id);
	}

	private brushOptions(pop: HTMLElement, id: Brush) {
		const brush = this.host.brushes[id];
		const colors = pop.createDiv({ cls: "ck-pop-row" });
		swatches(colors, this.host.colors, id === "highlighter" ? HIGHLIGHT_COLORS : INK_COLORS, brush.color, (c) => {
			brush.color = c;
			this.changed();
		});
		this.sizes(pop, id, brush.size, (size) => {
			brush.size = size;
			this.changed();
		});
	}

	private sizes(pop: HTMLElement, id: Brush | "eraser", current: number, pick: (size: number) => void) {
		const row = pop.createDiv({ cls: "ck-pop-row" });
		const all = this.host.sizes[id];
		all.forEach((size, i) => {
			const el = row.createEl("button", { cls: "ck-size", attr: { "aria-label": `Size ${i + 1} of ${all.length}` } });
			el.createSpan().setCssStyles({ width: `${4 + i * 4}px`, height: `${4 + i * 4}px` });
			el.toggleClass("is-active", size === current);
			el.addEventListener("click", () => pick(size));
		});
	}

	private eraserOptions(pop: HTMLElement) {
		const { eraser } = this.host;
		this.sizes(pop, "eraser", eraser.size, (size) => {
			eraser.size = size;
			this.changed();
		});
		const row = pop.createDiv({ cls: "ck-pop-row" });
		for (const [whole, label] of [[false, "Part of a line"], [true, "Whole lines"]] as const) {
			this.chip(row, label, eraser.whole === whole, () => {
				eraser.whole = whole;
				this.changed();
			});
		}
	}

	protected changed() {
		this.host.saveSettings();
		this.refresh();
	}

	private chip(parent: HTMLElement, text: string, active: boolean, pick: () => void) {
		const el = parent.createEl("button", { cls: "ck-chip", text });
		el.toggleClass("is-active", active);
		el.addEventListener("click", pick);
	}

	protected action(pop: HTMLElement, icon: string, text: string, run: () => void) {
		pop.addClass("ck-pop-actions");
		const el = pop.createEl("button", { cls: "ck-action" });
		setIcon(el.createSpan(), icon);
		el.createSpan({ text });
		el.addEventListener("click", () => {
			this.closeOptions();
			run();
		});
	}
}

/** The bar on a canvas, which also adds frames, pictures and cards. */
export class CanvasBar extends Bar<Editor> {
	protected moreOptions(pop: HTMLElement, id: ButtonId): boolean {
		if (id === "frame") {
			this.frameOptions(pop);
		} else if (id === "image") {
			this.action(pop, "lucide-images", "Photos or files", () => this.host.importImages());
			this.action(pop, "lucide-file-image", "From vault", () => this.host.addFromVault("media"));
		} else if (id === "card") {
			this.action(pop, "lucide-sticky-note", "New card", () => this.host.addCard());
			this.action(pop, "lucide-file-text", "Note from vault", () => this.host.addFromVault("note"));
		} else return false;
		return true;
	}

	private frameOptions(pop: HTMLElement) {
		const { settings } = this.host;
		pop.addClass("ck-pop-ratios");
		for (const id of [...RATIOS.map((r) => r.id), ...settings.customRatios]) {
			const el = pop.createEl("button", { cls: "ck-ratio", attr: { "aria-label": `Frame ${id}` } });
			const ratio = ratioValue(id) || 1;
			el.createSpan({ cls: "ck-ratio-shape" }).setCssStyles({
				width: `${ratio >= 1 ? 26 : 26 * ratio}px`, height: `${ratio >= 1 ? 26 / ratio : 26}px`,
			});
			el.createSpan({ text: id });
			el.toggleClass("is-active", id === settings.frameRatio);
			el.addEventListener("click", () => this.setRatio(id));
		}
		const custom = pop.createEl("button", { cls: "ck-ratio", attr: { "aria-label": "Custom ratio" } });
		setIcon(custom.createSpan({ cls: "ck-ratio-shape ck-ratio-custom" }), "lucide-plus");
		custom.createSpan({ text: "Custom" });
		custom.addEventListener("click", () => this.host.askRatio((id) => this.setRatio(id)));
	}

	private setRatio(id: string) {
		this.host.settings.frameRatio = id;
		this.changed();
	}
}

/** A row of colours to pick from, ending in a colour wheel. `current` undefined = none marked. */
export function swatches(
	parent: HTMLElement, custom: { customColor: string | null }, colors: (string | null)[],
	current: string | null | undefined, pick: (c: string | null) => void
) {
	const known = colors.includes(current ?? null);
	const { customColor } = custom;
	const all = customColor && !colors.includes(customColor) ? [...colors, customColor] : colors;
	for (const c of all) {
		const el = parent.createEl("button", {
			cls: "ck-swatch", attr: { "aria-label": c ?? "Automatic (black or white)" },
		});
		el.style.setProperty("--ck-tint", c ?? "var(--text-normal)");
		el.toggleClass("is-active", current !== undefined && c === current);
		el.addEventListener("click", () => pick(c));
	}
	const wheel = parent.createEl("label", { cls: "ck-swatch ck-swatch-wheel", attr: { "aria-label": "Other color" } });
	const input = wheel.createEl("input", { type: "color" });
	input.value = (known ? customColor : current) ?? "#4a90d9";
	input.addEventListener("change", () => {
		custom.customColor = input.value;
		pick(input.value);
	});
}
