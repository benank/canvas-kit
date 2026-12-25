import { setIcon } from "obsidian";
import { CanvasLike, CanvasNodeLike, isInkNode } from "./canvas";
import { isDrawing } from "./drawing";
import { unscrollApp } from "./text";

/** Find text, notes and frame names on the canvas. Its button joins Obsidian's
 *  own controls at the top right. */
export class CanvasSearch {
	private button: HTMLElement;
	private panel: HTMLElement | null = null;
	private count: HTMLElement | null = null;
	private matches: CanvasNodeLike[] = [];
	private index = 0;

	constructor(private canvas: CanvasLike) {
		const controls = canvas.wrapperEl.querySelector(".canvas-controls") ?? canvas.wrapperEl;
		this.button = controls.createDiv({ cls: "canvas-control-group mod-raised" });
		const item = this.button.createDiv({ cls: "canvas-control-item", attr: { "aria-label": "Search canvas" } });
		setIcon(item, "lucide-search");
		item.addEventListener("click", () => (this.panel ? this.close() : this.open()));
	}

	destroy() {
		this.close();
		this.button.remove();
	}

	open() {
		if (this.panel) return;
		const panel = (this.panel = this.canvas.wrapperEl.createDiv({ cls: "ck-search" }));
		const input = panel.createEl("input", {
			type: "search", attr: { placeholder: "Search canvas…", spellcheck: "false", enterkeyhint: "search" },
		});
		this.count = panel.createSpan({ cls: "ck-search-count" });
		const button = (icon: string, label: string, run: () => void) => {
			const el = panel.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
			setIcon(el, icon);
			el.addEventListener("click", run);
		};
		button("lucide-chevron-up", "Previous", () => this.step(-1));
		button("lucide-chevron-down", "Next", () => this.step(1));
		button("lucide-x", "Close search", () => this.close());

		let timer = 0;
		input.addEventListener("input", () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => this.run(input.value), 200);
		});
		input.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Enter") this.step(e.shiftKey ? -1 : 1);
			else if (e.key === "Escape") this.close();
		});
		input.focus({ preventScroll: true });
	}

	close() {
		if (!this.panel) return;
		this.unmark();
		this.panel.remove();
		this.panel = this.count = null;
		this.matches = [];
		unscrollApp(this.canvas.wrapperEl);
	}

	private unmark() {
		this.canvas.wrapperEl.removeClass("ck-searching");
		for (const n of this.matches) n.nodeEl?.removeClasses(["ck-match", "ck-match-current"]);
	}

	private run(query: string) {
		this.unmark();
		const q = query.trim().toLowerCase();
		this.matches = q ? [...(this.canvas.nodes?.values() ?? [])].filter((n) => textOf(n).includes(q)) : [];
		this.index = 0;
		this.count?.setText(q && !this.matches.length ? "None" : "");
		if (!this.matches.length) return;
		this.canvas.wrapperEl.addClass("ck-searching");
		for (const n of this.matches) n.nodeEl?.addClass("ck-match");
		this.show();
	}

	private step(by: number) {
		const n = this.matches.length;
		if (!n) return;
		this.matches[this.index].nodeEl?.removeClass("ck-match-current");
		this.index = (this.index + by + n) % n;
		this.show();
	}

	private show() {
		const node = this.matches[this.index];
		node.nodeEl?.addClass("ck-match-current");
		this.count?.setText(`${this.index + 1} of ${this.matches.length}`);
		const pad = Math.max(120, node.width! * 0.6, node.height! * 0.6);
		this.canvas.zoomToBbox?.({
			minX: node.x! - pad, minY: node.y! - pad, maxX: node.x! + node.width! + pad, maxY: node.y! + node.height! + pad,
		});
	}
}

function textOf(node: CanvasNodeLike): string {
	if (isDrawing(node) || isInkNode(node)) return "";
	const { label, text, file } = node.getData?.() ?? {};
	return [label, text, file].filter((s) => typeof s === "string").join("\n").toLowerCase();
}
