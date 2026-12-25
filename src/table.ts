import { Notice, setIcon } from "obsidian";
import { CanvasLike, CanvasNodeLike, CanvasViewLike } from "./canvas";

export const TABLE_CELL_W = 140;
export const TABLE_CELL_H = 48;

export interface TableHost {
	view: CanvasViewLike;
	restoreViewportPosition: () => void;
	refreshNodeStyles: () => void;
}

export class TableWidget {
	renderedText = "";
	private cells: string[][] = [["", ""], ["", ""]];
	private colW: number[] = [];
	private rowH: number[] = [];
	private editingCell: HTMLTableCellElement | null = null;
	private rootEl: HTMLElement | null = null;
	private tableEl: HTMLTableElement | null = null;
	private addColEl: HTMLElement | null = null;
	private addRowEl: HTMLElement | null = null;
	private colHandles: HTMLElement[] = [];
	private rowHandles: HTMLElement[] = [];
	private colDividers: HTMLElement[] = [];
	private rowDividers: HTMLElement[] = [];
	private insertColDots: HTMLElement[] = [];
	private insertRowDots: HTMLElement[] = [];
	private insertLineEl: HTMLElement | null = null;
	private chromeTracker: ((e: PointerEvent) => void) | null = null;
	// Row/column selection (click a handle to select; then drag to reorder or delete).
	private selected: { axis: "row" | "col"; index: number } | null = null;
	private deleteBtnEl: HTMLElement | null = null;
	private lineSelOutside: ((e: PointerEvent) => void) | null = null;
	private lineSelKey: ((e: KeyboardEvent) => void) | null = null;
	private get doc(): Document {
		return this.nodeEl.ownerDocument;
	}
	private lastSyncedW = 0;
	private lastSyncedH = 0;

	constructor(
		private host: TableHost,
		private node: CanvasNodeLike,
		private content: HTMLElement,
		private nodeEl: HTMLElement
	) {}

	isEditing(): boolean {
		return this.editingCell !== null;
	}

	/** Sweep hook: re-render on external text change, rescale on node resize. */
	syncFromNode() {
		if (this.isEditing()) return;
		const text = this.node.text ?? "";
		if (text !== this.renderedText || !this.tableEl?.isConnected) {
			this.render();
			return;
		}
		// Whole-node resize via the canvas handles scales the grid proportionally.
		const nw = this.node.width ?? 0;
		const nh = this.node.height ?? 0;
		let changed = false;
		if (this.lastSyncedW && nw && Math.abs(nw - this.lastSyncedW) > 3) {
			const f = nw / Math.max(1, sumArr(this.colW));
			this.colW = this.colW.map((w) => Math.max(50, Math.round(w * f)));
			changed = true;
		}
		if (this.lastSyncedH && nh && Math.abs(nh - this.lastSyncedH) > 3) {
			const f = nh / Math.max(1, sumArr(this.rowH));
			this.rowH = this.rowH.map((h) => Math.max(28, Math.round(h * f)));
			changed = true;
		}
		if (changed) {
			this.applySizes();
			this.layout();
			this.persistSizes();
			this.syncNodeSize();
		} else {
			this.layout(); // rows can grow with content
		}
	}

	render() {
		const text = this.node.text ?? "";
		this.renderedText = text;
		const parsed = parseMdTable(text);
		if (parsed) this.cells = parsed;
		this.editingCell = null;
		this.loadSizes();
		this.clearLineSelection(); // drop stale selection + its document listeners

		this.content.empty();
		const root = (this.rootEl = this.content.createDiv({ cls: "cp-table-root" }));
		// Keep canvas shortcuts/deletion away from cell typing.
		root.addEventListener("keydown", (e) => e.stopPropagation());

		const table = (this.tableEl = root.createEl("table", { cls: "cp-table" }));
		const colgroup = table.createEl("colgroup");
		for (let c = 0; c < this.cells[0].length; c++) colgroup.createEl("col");
		this.cells.forEach((row, r) => {
			const tr = table.createEl("tr");
			row.forEach((cellText, c) => {
				const td = tr.createEl("td");
				td.setText(cellText);
				td.addEventListener("pointerdown", (e) => {
					// First click selects the node (bubbles to canvas); a click
					// while selected goes straight into editing this cell.
					if (this.nodeEl.hasClass("is-focused") && e.button === 0) {
						e.stopPropagation();
						e.preventDefault();
						this.editCell(td, r, c);
					}
				});
				// Content growth changes row heights — keep chrome aligned.
				td.addEventListener("input", () =>
					window.requestAnimationFrame(() => this.layout())
				);
			});
		});
		this.applySizes();

		// "+" pills: append column (right edge) / row (bottom edge).
		this.addColEl = root.createDiv({
			cls: "cp-table-add cp-table-add-col",
			attr: { "aria-label": "Add column" },
		});
		setIcon(this.addColEl, "plus");
		this.addColEl.addEventListener("pointerdown", (e) => {
			e.stopPropagation();
			e.preventDefault();
			this.cells.forEach((row) => row.push(""));
			this.colW.push(TABLE_CELL_W);
			this.save();
		});
		this.addRowEl = root.createDiv({
			cls: "cp-table-add cp-table-add-row",
			attr: { "aria-label": "Add row" },
		});
		setIcon(this.addRowEl, "plus");
		this.addRowEl.addEventListener("pointerdown", (e) => {
			e.stopPropagation();
			e.preventDefault();
			this.cells.push(this.cells[0].map(() => ""));
			this.rowH.push(TABLE_CELL_H);
			this.save();
		});

		// Reorder handles (top/left edges) and resize dividers (between cells).
		const cols = this.cells[0].length;
		const rows = this.cells.length;
		this.colHandles = [];
		this.rowHandles = [];
		this.colDividers = [];
		this.rowDividers = [];
		for (let c = 0; c < cols; c++) {
			const h = root.createDiv({
				cls: "cp-table-handle cp-table-handle-col",
				attr: { "aria-label": "Drag to reorder column" },
			});
			this.bindReorder(h, "col", c);
			this.colHandles.push(h);
			if (c < cols - 1) {
				const d = root.createDiv({ cls: "cp-table-divider cp-table-divider-col" });
				this.bindResize(d, "col", c);
				this.colDividers.push(d);
			}
		}
		for (let r = 0; r < rows; r++) {
			const h = root.createDiv({
				cls: "cp-table-handle cp-table-handle-row",
				attr: { "aria-label": "Drag to reorder row" },
			});
			this.bindReorder(h, "row", r);
			this.rowHandles.push(h);
			if (r < rows - 1) {
				const d = root.createDiv({ cls: "cp-table-divider cp-table-divider-row" });
				this.bindResize(d, "row", r);
				this.rowDividers.push(d);
			}
		}

		// Insert dots: one per internal borderline; click inserts a row/column there.
		this.insertColDots = [];
		this.insertRowDots = [];
		this.insertLineEl = root.createDiv({ cls: "cp-insert-line" });
		this.insertLineEl.hide();
		for (let c = 0; c < cols - 1; c++) {
			const dot = root.createDiv({
				cls: "cp-insert cp-insert-col",
				attr: { "aria-label": "Insert column here" },
			});
			setIcon(dot, "plus");
			this.bindInsert(dot, "col", c);
			this.insertColDots.push(dot);
		}
		for (let r = 0; r < rows - 1; r++) {
			const dot = root.createDiv({
				cls: "cp-insert cp-insert-row",
				attr: { "aria-label": "Insert row here" },
			});
			setIcon(dot, "plus");
			this.bindInsert(dot, "row", r);
			this.insertRowDots.push(dot);
		}

		// FigJam-style proximity: only show the chrome adjacent to the pointer,
		// and only while the node is selected. Tracked at the canvas level so the
		// chrome survives the pointer sitting on (or slightly past) the table edge.
		this.bindChromeTracker();
		this.hideChrome();

		window.requestAnimationFrame(() => {
			this.layout();
			this.syncNodeSize();
		});
	}

	// --- proximity-based chrome visibility ---

	/** Track the pointer on the whole canvas so chrome persists when the pointer
	 *  rides the table border or strays slightly outside it. Self-cleaning: the
	 *  listener unhooks itself once this widget's table leaves the DOM. */
	private bindChromeTracker() {
		const wrapper = this.host.view.canvas?.wrapperEl;
		if (!wrapper) return;
		if (this.chromeTracker) wrapper.removeEventListener("pointermove", this.chromeTracker);
		this.chromeTracker = (e: PointerEvent) => {
			if (!this.tableEl?.isConnected) {
				if (this.chromeTracker) {
					wrapper.removeEventListener("pointermove", this.chromeTracker);
					this.chromeTracker = null;
				}
				return;
			}
			this.updateChrome(e);
		};
		wrapper.addEventListener("pointermove", this.chromeTracker);
	}

	private updateChrome(e: PointerEvent) {
		if (!this.nodeEl.hasClass("is-focused")) {
			this.hideChrome();
			return;
		}
		const t = this.tableEl;
		if (!t || !t.isConnected) return;
		const rect = t.getBoundingClientRect();
		const M = 48; // keep edge chrome alive a little outside the table
		if (
			e.clientX < rect.left - M || e.clientX > rect.right + M ||
			e.clientY < rect.top - M || e.clientY > rect.bottom + M
		) {
			this.hideChrome();
			return;
		}
		const x = Math.min(Math.max(e.clientX, rect.left + 1), rect.right - 1);
		const y = Math.min(Math.max(e.clientY, rect.top + 1), rect.bottom - 1);
		let c = 0;
		let r = 0;
		const first = t.rows[0];
		for (let i = 0; i < (first?.cells.length ?? 0); i++) {
			const cr = first.cells[i].getBoundingClientRect();
			if (x >= cr.left && x <= cr.right) { c = i; break; }
		}
		for (let i = 0; i < t.rows.length; i++) {
			const rr = t.rows[i].getBoundingClientRect();
			if (y >= rr.top && y <= rr.bottom) { r = i; break; }
		}
		const cols = this.cells[0].length;
		const rows = this.cells.length;
		this.colHandles.forEach((h, i) => h.toggleClass("is-visible", i === c));
		this.rowHandles.forEach((h, i) => h.toggleClass("is-visible", i === r));
		this.addColEl?.toggleClass("is-visible", c === cols - 1);
		this.addRowEl?.toggleClass("is-visible", r === rows - 1);
		// Dots on the borderlines touching the hovered cell.
		this.insertColDots.forEach((d, i) =>
			d.toggleClass("is-visible", i === c - 1 || i === c)
		);
		this.insertRowDots.forEach((d, i) =>
			d.toggleClass("is-visible", i === r - 1 || i === r)
		);
	}

	private hideChrome() {
		const all = [
			...this.colHandles,
			...this.rowHandles,
			...this.insertColDots,
			...this.insertRowDots,
		];
		if (this.addColEl) all.push(this.addColEl);
		if (this.addRowEl) all.push(this.addRowEl);
		for (const el of all) el.removeClass("is-visible");
		this.insertLineEl?.hide();
	}

	// --- insert between rows/columns ---

	private bindInsert(dot: HTMLElement, axis: "row" | "col", boundary: number) {
		dot.addEventListener("pointerenter", () => this.showInsertLine(axis, boundary));
		dot.addEventListener("pointerleave", () => this.insertLineEl?.hide());
		dot.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.stopPropagation();
			e.preventDefault();
			this.insertLineEl?.hide();
			if (axis === "col") {
				this.cells.forEach((row) => row.splice(boundary + 1, 0, ""));
				this.colW.splice(boundary + 1, 0, TABLE_CELL_W);
			} else {
				this.cells.splice(boundary + 1, 0, this.cells[0].map(() => ""));
				this.rowH.splice(boundary + 1, 0, TABLE_CELL_H);
			}
			this.save();
		});
	}

	/** Highlight the borderline where the insert would happen. */
	private showInsertLine(axis: "row" | "col", boundary: number) {
		const t = this.tableEl;
		const line = this.insertLineEl;
		if (!t || !line) return;
		if (axis === "col") {
			const cell = t.rows[0]?.cells[boundary];
			if (!cell) return;
			line.style.left = `${cell.offsetLeft + cell.offsetWidth - 1.5}px`;
			line.setCssStyles({ top: "0px" });
			line.setCssStyles({ width: "3px" });
			line.style.height = `${t.offsetHeight}px`;
		} else {
			const tr = t.rows[boundary];
			if (!tr) return;
			line.style.top = `${tr.offsetTop + tr.offsetHeight - 1.5}px`;
			line.setCssStyles({ left: "0px" });
			line.setCssStyles({ height: "3px" });
			line.style.width = `${t.offsetWidth}px`;
		}
		line.show();
	}

	// --- sizing ---

	private loadSizes() {
		const cols = this.cells[0].length;
		const rows = this.cells.length;
		const data = this.node.getData?.();
		const pc = data?.pencilCols;
		const pr = data?.pencilRows;
		this.colW =
			Array.isArray(pc) && pc.length === cols ? pc.map((n) => Math.max(50, Number(n) || TABLE_CELL_W)) : [];
		this.rowH =
			Array.isArray(pr) && pr.length === rows ? pr.map((n) => Math.max(28, Number(n) || TABLE_CELL_H)) : [];
		if (this.colW.length !== cols) {
			const nw = this.node.width ?? cols * TABLE_CELL_W;
			this.colW = Array<number>(cols).fill(Math.max(50, Math.round(nw / cols)));
		}
		if (this.rowH.length !== rows) {
			const nh = this.node.height ?? rows * TABLE_CELL_H;
			this.rowH = Array<number>(rows).fill(Math.max(28, Math.round(nh / rows)));
		}
	}

	private applySizes() {
		const t = this.tableEl;
		if (!t) return;
		t.querySelectorAll("col").forEach((c, i) => {
			(c as HTMLElement).style.width = `${this.colW[i] ?? TABLE_CELL_W}px`;
		});
		t.style.width = `${sumArr(this.colW)}px`;
		// On <tr>, height acts as a minimum — content grows rows organically.
		Array.from(t.rows).forEach((tr, r) => {
			tr.style.height = `${this.rowH[r] ?? TABLE_CELL_H}px`;
		});
	}

	/** Position the +/reorder/divider chrome from measured cell geometry. */
	private layout() {
		const t = this.tableEl;
		if (!t || !t.isConnected) return;
		const tw = t.offsetWidth;
		const th = t.offsetHeight;
		if (this.addColEl) {
			this.addColEl.style.left = `${tw + 6}px`;
			this.addColEl.setCssStyles({ top: "0px" });
			this.addColEl.style.height = `${th}px`;
		}
		if (this.addRowEl) {
			this.addRowEl.style.top = `${th + 6}px`;
			this.addRowEl.setCssStyles({ left: "0px" });
			this.addRowEl.style.width = `${tw}px`;
		}
		const first = t.rows[0];
		this.colHandles.forEach((h, i) => {
			const cell = first?.cells[i];
			if (cell) {
				h.style.left = `${cell.offsetLeft + cell.offsetWidth / 2}px`;
			}
		});
		this.colDividers.forEach((d, i) => {
			const cell = first?.cells[i];
			if (cell) {
				d.style.left = `${cell.offsetLeft + cell.offsetWidth - 3}px`;
				d.setCssStyles({ top: "0px" });
				d.style.height = `${th}px`;
			}
		});
		this.rowHandles.forEach((h, r) => {
			const tr = t.rows[r];
			if (tr) h.style.top = `${tr.offsetTop + tr.offsetHeight / 2}px`;
		});
		this.rowDividers.forEach((d, r) => {
			const tr = t.rows[r];
			if (tr) {
				d.style.top = `${tr.offsetTop + tr.offsetHeight - 3}px`;
				d.setCssStyles({ left: "0px" });
				d.style.width = `${tw}px`;
			}
		});
		// Dots are translate-centered, so position by the borderline itself; they
		// share the same -12px axis line as the reorder handles.
		this.insertColDots.forEach((d, i) => {
			const cell = first?.cells[i];
			if (cell) {
				d.style.left = `${cell.offsetLeft + cell.offsetWidth}px`;
				d.setCssStyles({ top: "-12px" });
			}
		});
		this.insertRowDots.forEach((d, r) => {
			const tr = t.rows[r];
			if (tr) {
				d.style.top = `${tr.offsetTop + tr.offsetHeight}px`;
				d.setCssStyles({ left: "-12px" });
			}
		});
		this.positionDeleteBtn(); // follow the handle as the grid re-lays out
	}

	/** Drag a divider to resize the column left of / row above it. */
	private bindResize(div: HTMLElement, axis: "row" | "col", index: number) {
		div.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.stopPropagation();
			e.preventDefault();
			div.setPointerCapture(e.pointerId);
			div.addClass("is-resizing");
			const scale = canvasScale(this.host.view.canvas!);
			const startX = e.clientX;
			const startY = e.clientY;
			const startSize = axis === "col" ? this.colW[index] : this.rowH[index];
			const onMove = (ev: PointerEvent) => {
				if (axis === "col") {
					this.colW[index] = Math.max(
						50,
						Math.round(startSize + (ev.clientX - startX) / scale)
					);
				} else {
					this.rowH[index] = Math.max(
						28,
						Math.round(startSize + (ev.clientY - startY) / scale)
					);
				}
				this.applySizes();
				this.layout();
			};
			const onUp = () => {
				div.removeEventListener("pointermove", onMove);
				div.removeClass("is-resizing");
				this.persistSizes();
				this.syncNodeSize();
			};
			div.addEventListener("pointermove", onMove);
			div.addEventListener("pointerup", onUp, { once: true });
		});
	}

	/** Grow/shrink the node to hug the table, so it never looks boxed. */
	private syncNodeSize() {
		const t = this.tableEl;
		if (!t || !t.isConnected || !this.node.getData || !this.node.setData) return;
		const w = t.offsetWidth;
		const h = t.offsetHeight;
		if (!w || !h) return;
		this.lastSyncedW = w;
		this.lastSyncedH = h;
		try {
			const data = this.node.getData();
			if (
				Math.abs((Number(data.width) || 0) - w) > 2 ||
				Math.abs((Number(data.height) || 0) - h) > 2
			) {
				data.width = w;
				data.height = h;
				this.node.setData(data);
				this.host.view.canvas?.requestSave?.();
			}
		} catch (err) {
			console.warn("Canvas Kit: couldn't sync node size", err);
		}
	}

	private persistSizes() {
		if (!this.node.getData || !this.node.setData) return;
		try {
			const data = this.node.getData();
			data.pencilCols = this.colW.slice();
			data.pencilRows = this.rowH.slice();
			this.node.setData(data);
			this.host.view.canvas?.requestSave?.();
		} catch (err) {
			console.warn("Canvas Kit: couldn't persist table sizes", err);
		}
	}

	private editCell(td: HTMLTableCellElement, r: number, c: number) {
		if (this.editingCell === td) return;
		this.finishEditing();
		this.editingCell = td;
		// Hide the node's selection ring while a cell is active — only the cell
		// should read as selected.
		this.nodeEl.addClass("cp-cell-editing");
		td.contentEditable = "true";
		td.addClass("is-editing-cell");
		td.focus();
		// Caret at end of existing content.
		const range = activeDocument.createRange();
		range.selectNodeContents(td);
		range.collapse(false);
		const sel = window.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(range);

		const commit = () => {
			td.contentEditable = "false";
			td.removeClass("is-editing-cell");
			this.nodeEl.removeClass("cp-cell-editing");
			this.host.restoreViewportPosition();
			if (this.editingCell === td) this.editingCell = null;
			const v = (td.textContent ?? "").trim();
			if (v !== this.cells[r][c]) {
				this.cells[r][c] = v;
				this.save();
			} else {
				this.layout();
				this.syncNodeSize();
			}
		};
		td.addEventListener("blur", commit, { once: true });
		td.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Escape") {
				e.preventDefault();
				td.blur();
			} else if (e.key === "Tab") {
				e.preventDefault();
				td.blur();
				this.editNeighbor(r, c, 0, e.shiftKey ? -1 : 1);
			} else if (e.key === "Enter") {
				e.preventDefault();
				td.blur();
				this.editNeighbor(r, c, 1, 0);
			}
		});
	}

	private editNeighbor(r: number, c: number, dr: number, dc: number) {
		let nr = r + dr;
		let nc = c + dc;
		if (nc >= this.cells[0].length) { nc = 0; nr++; }
		if (nc < 0) { nc = this.cells[0].length - 1; nr--; }
		if (nr < 0 || nr >= this.cells.length) return;
		// After save() the DOM is rebuilt; find the new cell next frame.
		window.requestAnimationFrame(() => {
			const table = this.content.querySelector<HTMLTableElement>(".cp-table");
			const td = table?.rows[nr]?.cells[nc];
			if (td) this.editCell(td, nr, nc);
		});
	}

	private finishEditing() {
		this.editingCell?.blur();
		this.editingCell = null;
	}

	private bindReorder(handle: HTMLElement, axis: "row" | "col", index: number) {
		handle.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.stopPropagation();
			e.preventDefault();
			handle.setPointerCapture(e.pointerId);
			const table = this.tableEl;
			if (!table) return;
			const count = axis === "row" ? this.cells.length : this.cells[0].length;
			const startX = e.clientX;
			const startY = e.clientY;
			const scale = canvasScale(this.host.view.canvas!);
			let dragging = false;
			let ghost: HTMLElement | null = null;
			let target = index;

			const setSrc = (on: boolean) => {
				if (axis === "row") {
					table.rows[index]?.toggleClass("cp-drag-src", on);
				} else {
					for (const row of Array.from(table.rows)) {
						row.cells[index]?.toggleClass("cp-drag-src", on);
					}
				}
			};
			const moveGhost = (ev: PointerEvent) => {
				if (!ghost) return;
				const rr = this.rootEl!.getBoundingClientRect();
				if (axis === "row") {
					ghost.setCssStyles({ left: "0px" });
					ghost.style.top = `${(ev.clientY - rr.top) / scale - ghost.offsetHeight / 2}px`;
				} else {
					ghost.setCssStyles({ top: "0px" });
					ghost.style.left = `${(ev.clientX - rr.left) / scale - ghost.offsetWidth / 2}px`;
				}
			};
			// Drag begins only once the pointer moves past a small threshold — a plain
			// click instead SELECTS the row/column (so it can be deleted).
			const beginDrag = (ev: PointerEvent) => {
				dragging = true;
				this.clearLineSelection();
				handle.addClass("is-dragging");
				ghost = this.makeGhost(axis, index);
				setSrc(true);
				moveGhost(ev);
			};

			const onMove = (ev: PointerEvent) => {
				if (!dragging) {
					if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
					beginDrag(ev);
				} else {
					moveGhost(ev);
				}
				const rect = table.getBoundingClientRect();
				const t =
					axis === "row"
						? (ev.clientY - rect.top) / rect.height
						: (ev.clientX - rect.left) / rect.width;
				target = Math.max(0, Math.min(count - 1, Math.floor(t * count)));
				table.querySelectorAll("tr, td").forEach((el) =>
					el.removeClass("cp-drop-target")
				);
				if (target === index) return;
				if (axis === "row") {
					table.rows[target]?.addClass("cp-drop-target");
				} else {
					for (const row of Array.from(table.rows)) {
						row.cells[target]?.addClass("cp-drop-target");
					}
				}
			};
			const onUp = () => {
				handle.removeEventListener("pointermove", onMove);
				handle.removeEventListener("pointerup", onUp);
				if (!dragging) {
					// A click — select this row/column (toggle off if already selected).
					if (this.selected && this.selected.axis === axis && this.selected.index === index) {
						this.clearLineSelection();
					} else {
						this.selectLine(axis, index);
					}
					return;
				}
				handle.removeClass("is-dragging");
				ghost?.remove();
				setSrc(false);
				if (target !== index) {
					if (axis === "row") {
						const [row] = this.cells.splice(index, 1);
						this.cells.splice(target, 0, row);
						const [h] = this.rowH.splice(index, 1);
						this.rowH.splice(target, 0, h);
					} else {
						for (const row of this.cells) {
							const [cell] = row.splice(index, 1);
							row.splice(target, 0, cell);
						}
						const [w] = this.colW.splice(index, 1);
						this.colW.splice(target, 0, w);
					}
					this.save();
				} else {
					this.render(); // clear drop indicators
				}
			};
			handle.addEventListener("pointermove", onMove);
			handle.addEventListener("pointerup", onUp);
		});
	}

	/** Highlight a clicked row/column and show its delete button. */
	private selectLine(axis: "row" | "col", index: number) {
		this.clearLineSelection();
		const table = this.tableEl;
		const root = this.rootEl;
		if (!table || !root) return;
		this.selected = { axis, index };
		// Highlight the line's cells + its handle.
		const handles = axis === "row" ? this.rowHandles : this.colHandles;
		handles[index]?.addClass("is-selected");
		this.lineCells(axis, index).forEach((td) => td.addClass("cp-line-selected"));

		// Delete button next to the handle.
		const btn = (this.deleteBtnEl = root.createDiv({
			cls: "cp-table-delete",
			attr: { "aria-label": axis === "row" ? "Delete row" : "Delete column" },
		}));
		setIcon(btn, "trash-2");
		btn.addEventListener("pointerdown", (ev) => {
			ev.stopPropagation();
			ev.preventDefault();
			this.deleteLine(axis, index);
		});
		this.positionDeleteBtn();

		// Click anywhere outside the table clears the selection.
		this.lineSelOutside = (ev: PointerEvent) => {
			if (!root.contains(ev.target as Node)) this.clearLineSelection();
		};
		this.doc.addEventListener("pointerdown", this.lineSelOutside, true);
		// Delete / Backspace removes the selected line (and is kept from deleting the
		// whole canvas node).
		this.lineSelKey = (ev: KeyboardEvent) => {
			if ((ev.key === "Delete" || ev.key === "Backspace") && !this.isEditing()) {
				ev.preventDefault();
				ev.stopPropagation();
				this.deleteLine(axis, index);
			} else if (ev.key === "Escape") {
				this.clearLineSelection();
			}
		};
		this.doc.addEventListener("keydown", this.lineSelKey, true);
	}

	/** The <td>s belonging to a given row or column. */
	private lineCells(axis: "row" | "col", index: number): HTMLTableCellElement[] {
		const table = this.tableEl;
		if (!table) return [];
		if (axis === "row") return Array.from(table.rows[index]?.cells ?? []);
		return Array.from(table.rows).map((r) => r.cells[index]).filter(Boolean);
	}

	private positionDeleteBtn() {
		const btn = this.deleteBtnEl;
		const sel = this.selected;
		if (!btn || !sel) return;
		const handle = (sel.axis === "row" ? this.rowHandles : this.colHandles)[sel.index];
		if (!handle) return;
		// Sit just beyond the handle (which is already outside the grid edge).
		if (sel.axis === "row") {
			btn.style.top = handle.style.top;
			btn.setCssStyles({ left: "-34px" });
		} else {
			btn.style.left = handle.style.left;
			btn.setCssStyles({ top: "-34px" });
		}
	}

	private clearLineSelection() {
		if (this.selected) {
			const { axis, index } = this.selected;
			(axis === "row" ? this.rowHandles : this.colHandles)[index]?.removeClass("is-selected");
			this.lineCells(axis, index).forEach((td) => td.removeClass("cp-line-selected"));
		}
		this.selected = null;
		this.deleteBtnEl?.remove();
		this.deleteBtnEl = null;
		if (this.lineSelOutside) {
			this.doc.removeEventListener("pointerdown", this.lineSelOutside, true);
			this.lineSelOutside = null;
		}
		if (this.lineSelKey) {
			this.doc.removeEventListener("keydown", this.lineSelKey, true);
			this.lineSelKey = null;
		}
	}

	private deleteLine(axis: "row" | "col", index: number) {
		const rows = this.cells.length;
		const cols = this.cells[0]?.length ?? 0;
		// Keep at least a 1×1 grid.
		if ((axis === "row" && rows <= 1) || (axis === "col" && cols <= 1)) {
			new Notice("Canvas Kit: a table needs at least one row and column.");
			return;
		}
		if (axis === "row") {
			this.cells.splice(index, 1);
			this.rowH.splice(index, 1);
		} else {
			for (const row of this.cells) row.splice(index, 1);
			this.colW.splice(index, 1);
		}
		this.clearLineSelection();
		this.save();
	}

	/** Detached copy of a row/column that follows the pointer while reordering. */
	private makeGhost(axis: "row" | "col", index: number): HTMLElement {
		const t = this.tableEl!;
		const g = this.rootEl!.createDiv({ cls: "cp-table-ghost" });
		const gt = g.createEl("table", { cls: "cp-table" });
		if (axis === "row") {
			const src = t.rows[index];
			const tr = gt.createEl("tr");
			Array.from(src?.cells ?? []).forEach((cell) => {
				const td = tr.createEl("td");
				td.setText(cell.textContent ?? "");
				td.style.width = `${cell.offsetWidth}px`;
			});
			tr.style.height = `${src?.offsetHeight ?? TABLE_CELL_H}px`;
			g.style.width = `${t.offsetWidth}px`;
		} else {
			Array.from(t.rows).forEach((row) => {
				const cell = row.cells[index];
				const tr = gt.createEl("tr");
				const td = tr.createEl("td");
				td.setText(cell?.textContent ?? "");
				td.style.width = `${cell?.offsetWidth ?? TABLE_CELL_W}px`;
				tr.style.height = `${row.offsetHeight}px`;
			});
			g.style.width = `${t.rows[0]?.cells[index]?.offsetWidth ?? TABLE_CELL_W}px`;
		}
		gt.setCssStyles({ width: "100%" });
		return g;
	}

	private save() {
		const md = mdFromCells(this.cells);
		this.renderedText = md;
		// Write text + grid sizes in one data update when possible.
		if (this.node.getData && this.node.setData) {
			try {
				const data = this.node.getData();
				data.text = md;
				data.pencilCols = this.colW.slice();
				data.pencilRows = this.rowH.slice();
				this.node.setData(data);
			} catch (err) {
				console.warn("Canvas Kit: setData failed, falling back", err);
				setNodeText(this.node, md);
			}
		} else {
			setNodeText(this.node, md);
		}
		this.host.view.canvas?.requestSave?.();
		// Obsidian may re-render the node content after the text change; rebuild
		// our widget over it now and once more after its render settles.
		this.render();
		window.setTimeout(() => {
			if (!this.content.querySelector(".cp-table")) this.render();
			else this.host.refreshNodeStyles();
		}, 150);
	}
}

function canvasScale(canvas: CanvasLike): number {
	if (typeof canvas.posFromEvt !== "function") return 1;
	const rect = canvas.wrapperEl.getBoundingClientRect();
	const a = canvas.posFromEvt({ clientX: rect.left, clientY: rect.top });
	const b = canvas.posFromEvt({ clientX: rect.left + 100, clientY: rect.top });
	const d = b.x - a.x;
	return d !== 0 ? 100 / d : 1; // screen px per canvas unit
}

function sumArr(a: number[]): number {
	return a.reduce((s, n) => s + n, 0);
}

export function setNodeText(node: CanvasNodeLike, text: string) {
	const anyNode = node as unknown as { setText?: (t: string) => void };
	if (typeof anyNode.setText === "function") {
		anyNode.setText(text);
	} else if (node.getData && node.setData) {
		const data = node.getData();
		data.text = text;
		node.setData(data);
	}
}

function parseMdTable(text: string): string[][] | null {
	const lines = text.split("\n").filter((l) => l.trim().startsWith("|"));
	const rows: string[][] = [];
	for (const line of lines) {
		// Skip the header separator row (| --- | --- |).
		if (/^\s*\|[\s:|-]+\|\s*$/.test(line) && line.includes("-")) continue;
		const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
		rows.push(
			inner
				.split(/(?<!\\)\|/)
				.map((c) => c.trim().replace(/\\\|/g, "|"))
		);
	}
	if (!rows.length) return null;
	// Normalize ragged rows to the widest width.
	const width = Math.max(...rows.map((r) => r.length));
	for (const r of rows) while (r.length < width) r.push("");
	return rows;
}

function mdFromCells(cells: string[][]): string {
	const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
	const row = (r: string[]) => "| " + r.map((c) => esc(c) || "   ").join(" | ") + " |";
	return [
		row(cells[0]),
		"|" + cells[0].map(() => " --- ").join("|") + "|",
		...cells.slice(1).map(row),
	].join("\n");
}
