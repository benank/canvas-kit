import { App, Menu, Modal, Setting, setIcon, TFile } from "obsidian";
import { BarHost, BUTTONS, CanvasBar, swatches, ToolId } from "./bar";
import { CanvasLike, CanvasViewLike } from "./canvas";
import { frameData, FrameNode, isGroup } from "./drawing";
import { RATIOS, ratioValue } from "./frames";
import { canStep, stepHistory } from "./history";
import { importImages } from "./images";
import { InputController, InputHost, Tool } from "./input";
import { LiveLayer } from "./live";
import { CanvasSearch } from "./search";
import { BRUSH_SIZES, CanvasKitSettings, INK_COLORS } from "./settings";
import { TextEditor } from "./text";
import { ToolContext } from "./tools/context";
import { EraserTool } from "./tools/eraser";
import { addNextFrame, changeCrop, changeRatio, FrameTool, showIfHidden } from "./tools/frame";
import { InkTool } from "./tools/ink";
import { LassoTool } from "./tools/lasso";
import { TextTool } from "./tools/text";

export interface EditorHost {
	app: App;
	settings: CanvasKitSettings;
	saveSettings(): void;
}

/** The drawing side of one open canvas. Only made on iPad. */
export class Editor implements ToolContext, InputHost, BarHost {
	readonly buttons = BUTTONS;
	readonly sizes = BRUSH_SIZES;
	readonly canvas: CanvasLike;
	readonly live: LiveLayer;
	toolId: ToolId = "select";
	private bar: CanvasBar;
	private input: InputController;
	private search: CanvasSearch;
	private tools: Record<Exclude<ToolId, "select">, Tool>;
	private lasso: LassoTool;
	private abort = new AbortController();

	constructor(private host: EditorHost, private view: CanvasViewLike, private text: TextEditor) {
		this.canvas = view.canvas!;
		const { canvas } = this;
		this.live = new LiveLayer({
			wrapperEl: canvas.wrapperEl,
			scale: () => canvas.scale || 1,
			origin: () => {
				const { canvasRect, x = 0, y = 0, scale = 1 } = canvas;
				return { x: canvasRect!.cx - x * scale, y: canvasRect!.cy - y * scale };
			},
		});
		this.lasso = new LassoTool(this, (tool, el) => this.lassoMenu(tool, el));
		this.tools = {
			pen: new InkTool(this, "pen"),
			pencil: new InkTool(this, "pencil"),
			highlighter: new InkTool(this, "highlighter"),
			eraser: new EraserTool(this),
			lasso: this.lasso,
			frame: new FrameTool(this),
			text: new TextTool(this, text),
		};
		this.input = new InputController(this);
		this.bar = new CanvasBar(this);
		this.search = new CanvasSearch(this.canvas);
		this.canvas.wrapperEl.addClass("ck-editor");
		view.containerEl.addEventListener("keydown", (e) => this.onKey(e), { capture: true, signal: this.abort.signal });
	}

	destroy() {
		this.abort.abort();
		this.setTool("select");
		this.input.destroy();
		this.bar.destroy();
		this.search.destroy();
		this.live.destroy();
		this.canvas.wrapperEl.removeClass("ck-editor");
	}

	get settings() {
		return this.host.settings;
	}

	saveSettings() {
		this.host.saveSettings();
	}

	get barEl() {
		return this.canvas.wrapperEl;
	}

	get brushes() {
		return this.settings.brushes;
	}

	get eraser() {
		return this.settings.eraser;
	}

	get colors() {
		return this.settings;
	}

	// ---------- tools ----------

	setTool(id: ToolId) {
		this.input.stop();
		this.text.close();
		if (id !== "lasso") this.lasso.clear();
		this.live.clear();
		this.toolId = id;
		this.canvas.wrapperEl.dataset.ckTool = id;
		this.bar.update();
	}

	tool(): Tool | null {
		return this.toolId === "select" ? null : this.tools[this.toolId];
	}

	done() {
		this.bar.closeOptions();
		this.setTool("select");
	}

	hideOptions() {
		this.bar.closeOptions();
	}

	get canUndo() {
		return canStep(this.canvas).undo;
	}

	get canRedo() {
		return canStep(this.canvas).redo;
	}

	historyChanged() {
		this.bar.update();
	}

	undo() {
		this.leaveEditor(); // what's being typed is a step as well
		this.lasso.clear();
		stepHistory(this.canvas, "undo");
	}

	redo() {
		this.leaveEditor();
		this.lasso.clear();
		stepHistory(this.canvas, "redo");
	}

	leaveEditor() {
		this.hideOptions();
		this.text.close();
		const { wrapperEl } = this.canvas;
		const focused = wrapperEl.ownerDocument.activeElement as HTMLElement | null;
		if (focused?.isContentEditable && wrapperEl.contains(focused)) focused.blur();
	}

	private onKey(e: KeyboardEvent) {
		const target = e.target as HTMLElement;
		if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
		if (target.isContentEditable || target.closest("input, textarea, select")) return;
		if (e.key === "Escape" && this.toolId !== "select") {
			this.done();
		} else {
			const def = BUTTONS.find((b) => b.key === e.key.toLowerCase());
			if (!def || this.canvas.readonly) return;
			this.bar.press(def.id);
		}
		e.preventDefault();
		e.stopPropagation();
	}

	// ---------- adding things ----------

	importImages() {
		this.done();
		importImages(this.host.app, this.canvas, (this.view as unknown as { file: TFile | null }).file);
	}

	/** Obsidian's own pickers, reached through the buttons this bar covers up. */
	addFromVault(what: "note" | "media") {
		this.done();
		const button = this.canvas.cardMenuEl?.children[what === "note" ? 1 : 2] as HTMLElement | undefined;
		button?.click();
	}

	addCard() {
		this.done();
		const at = this.canvas.posCenter!();
		const size = { width: 320, height: 180 };
		this.canvas.createTextNode!({ pos: { x: Math.round(at.x - 160), y: Math.round(at.y - 90) }, size, save: true, focus: true });
	}

	openSearch() {
		this.search.open();
	}

	askRatio(use: (ratio: string) => void) {
		new RatioModal(this.host.app, (ratio) => {
			const { settings } = this;
			if (!RATIOS.some((r) => r.id === ratio)) {
				settings.customRatios = [ratio, ...settings.customRatios.filter((r) => r !== ratio)].slice(0, 4);
				this.saveSettings();
			}
			use(ratio);
		}).open();
	}

	// ---------- menus ----------

	/** Frame options, added to Obsidian's own menu above a selected frame. */
	extendSelectionMenu(menuEl: HTMLElement) {
		const [node] = this.canvas.selection ?? [];
		if (this.canvas.selection?.size !== 1 || !isGroup(node) || this.canvas.readonly) return;
		menuButton(menuEl, "lucide-proportions", "Frame settings", (el) => this.openFrameSettings(node, el));
		menuButton(menuEl, "lucide-copy-plus", "Add next shot", () => {
			showIfHidden(this.canvas, addNextFrame(this.canvas, node));
		});
	}

	private openFrameSettings(frame: FrameNode, button: HTMLElement) {
		const { ratio, crop } = frameData(frame);
		const menu = new Menu();
		for (const id of new Set([...RATIOS.map((r) => r.id), ...this.settings.customRatios, ...(ratio ? [ratio] : [])])) {
			menu.addItem((i) => i.setTitle(id).setChecked(id === ratio).onClick(() => changeRatio(frame, id)));
		}
		menu.addItem((i) => i.setTitle("Custom ratio…").onClick(() => this.askRatio((id) => changeRatio(frame, id))));
		menu.addItem((i) => i.setTitle("Any shape").setChecked(!ratio).onClick(() => changeRatio(frame, undefined)));
		menu.addSeparator();
		menu.addItem((i) =>
			i.setTitle("Crop drawing to frame").setIcon("lucide-crop").setChecked(crop !== false)
				.onClick(() => changeCrop(frame, crop === false)));
		const box = button.getBoundingClientRect();
		menu.showAtPosition({ x: box.left, y: box.bottom + 4 });
	}

	private lassoMenu(tool: LassoTool, el: HTMLElement) {
		menuButton(el, "lucide-trash-2", "Delete", () => tool.remove());
		menuButton(el, "lucide-files", "Duplicate", () => tool.duplicate());
		if (!tool.hasStrokes) return;
		menuButton(el, "lucide-palette", "Color", (button) => {
			const open = el.querySelector(".canvas-submenu");
			button.toggleClass("is-active", !open);
			if (open) return open.remove();
			const sub = el.createDiv({ cls: "canvas-submenu ck-pop-row" });
			swatches(sub, this.settings, INK_COLORS, undefined, (c) => tool.recolor(c));
		});
	}
}

export function menuButton(parent: HTMLElement, icon: string, label: string, run: (el: HTMLElement) => void) {
	const el = parent.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
	setIcon(el, icon);
	el.addEventListener("click", () => run(el));
}

class RatioModal extends Modal {
	constructor(app: App, private use: (ratio: string) => void) {
		super(app);
	}

	onOpen() {
		let text = "";
		this.setTitle("Custom ratio");
		const submit = () => {
			// "3:2", "3x2", "3 2" or a plain "1.5".
			const nums = text.match(/\d+(\.\d+)?/g) ?? [];
			const ratio = nums.length === 1 ? `${nums[0]}:1` : nums.slice(0, 2).join(":");
			const value = ratioValue(ratio);
			if (value < 0.1 || value > 10) return input.inputEl.focus();
			this.close();
			this.use(ratio);
		};
		let input!: import("obsidian").TextComponent;
		new Setting(this.contentEl)
			.setName("Width : height")
			.addText((t) => {
				input = t;
				t.setPlaceholder("3:2").onChange((v) => (text = v));
				t.inputEl.addEventListener("keydown", (e) => {
					if (e.key === "Enter") submit();
				});
			})
			.addButton((b) => b.setButtonText("Use").setCta().onClick(submit));
		input.inputEl.focus(); // still inside the tap, so the keyboard comes up
	}
}
