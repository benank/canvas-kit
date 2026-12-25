import { BBox, CanvasNodeLike, Point2 } from "../canvas";
import {
	convertStroke, createDrawing, drawingData, DrawingNode, drawingIn, frameAt, frameOf, hideStrokes, isDrawing, isGroup,
	setStrokes, Space, spaceOf, toCanvasBox,
} from "../drawing";
import { beforeChange, commitChange } from "../history";
import { boundsOf, Stroke, transformStroke, UNITS } from "../ink";
import { Tool } from "../input";
import { ToolContext } from "./context";

/** Canvas space with drawing precision, for strokes lifted out of their drawings. */
const LIFTED: Space = { x: 0, y: 0, k: UNITS };

type Job =
	| { kind: "draw"; path: Point2[] }
	| { kind: "move"; from: Point2 }
	| { kind: "scale"; corner: Point2; from: number };

/**
 * Draw around strokes to pick them, whichever drawings they're in, along with
 * any cards inside the loop. Drag inside the box to move them, its corner to
 * resize. Strokes dropped on another frame join that frame's drawing.
 */
export class LassoTool implements Tool {
	readonly fingers = false;
	private picked = new Map<DrawingNode, Set<Stroke>>();
	private nodes: CanvasNodeLike[] = [];
	private box: BBox | null = null; // canvas units
	private job: Job | null = null;
	private shift = { x: 0, y: 0, scale: 1 };
	private menuEl: HTMLElement | null = null;
	private viewWatch = 0;

	constructor(private ctx: ToolContext, private buildMenu: (tool: LassoTool, el: HTMLElement) => void) {}

	get hasStrokes() {
		return this.picked.size > 0;
	}

	down(e: PointerEvent) {
		const { canvas } = this.ctx;
		this.ctx.hideOptions();
		if (canvas.selection?.size) canvas.deselectAll?.();
		const at = canvas.posFromEvt!(e);
		const reach = 22 / (canvas.scale || 1);
		const { box } = this;
		this.closeMenu();
		if (box && this.hasStrokes && !this.nodes.length && Math.hypot(at.x - box.maxX, at.y - box.maxY) < reach) {
			const corner = { x: box.minX, y: box.minY };
			this.job = { kind: "scale", corner, from: Math.hypot(at.x - corner.x, at.y - corner.y) };
			this.lift(true);
		} else if (box && at.x > box.minX && at.x < box.maxX && at.y > box.minY && at.y < box.maxY) {
			this.job = { kind: "move", from: at };
			this.lift(true);
		} else {
			this.clear();
			this.job = { kind: "draw", path: [at] };
		}
	}

	move(e: PointerEvent, all: PointerEvent[]) {
		const { canvas } = this.ctx;
		const { job } = this;
		if (!job) return;
		const at = canvas.posFromEvt!(e);
		if (job.kind === "draw") {
			job.path.push(...all.map((s) => canvas.posFromEvt!(s)));
		} else if (job.kind === "move") {
			this.shift = { x: at.x - job.from.x, y: at.y - job.from.y, scale: 1 };
			for (const n of this.nodes) n.nodeEl?.setCssStyles({ translate: `${this.shift.x}px ${this.shift.y}px` });
		} else {
			const scale = Math.max(0.05, Math.hypot(at.x - job.corner.x, at.y - job.corner.y) / job.from);
			this.shift = { x: job.corner.x * (1 - scale), y: job.corner.y * (1 - scale), scale };
		}
		this.draw();
	}

	up() {
		const { job } = this;
		this.job = null;
		if (!job) return;
		if (job.kind === "draw") this.pick(job.path);
		else this.drop();
		this.draw();
		this.openMenu();
	}

	cancel() {
		const moving = this.job && this.job.kind !== "draw";
		this.job = null;
		if (moving) {
			this.lift(false);
			this.shift = { x: 0, y: 0, scale: 1 };
			for (const n of this.nodes) n.nodeEl?.setCssStyles({ translate: "" });
			this.draw();
			this.openMenu();
		} else {
			this.clear();
		}
	}

	/** Forget the selection, for example when the tool changes or after undo. */
	clear() {
		this.lift(false);
		this.picked.clear();
		this.nodes = [];
		this.box = null;
		this.shift = { x: 0, y: 0, scale: 1 };
		this.closeMenu();
		this.ctx.live.clear();
	}

	// ---------- picking ----------

	private pick(path: Point2[]) {
		const { canvas } = this.ctx;
		if (path.length < 3) return;
		const loop = path;
		const within = (x: number, y: number) => inPolygon(x, y, loop);
		for (const node of canvas.nodes?.values() ?? []) {
			if (isDrawing(node)) {
				const { x, y, k } = spaceOf(node);
				const hits = drawingData(node).strokes.filter((s) => {
					let inside = 0;
					for (let i = 0; i < s.pts.length; i += 2) if (within(x + s.pts[i] / k, y + s.pts[i + 1] / k)) inside++;
					return inside * 2 >= s.pts.length / 2; // at least half of it
				});
				if (hits.length) this.picked.set(node, new Set(hits));
			} else if (!isGroup(node) && within(node.x! + node.width! / 2, node.y! + node.height! / 2)) {
				this.nodes.push(node);
			}
		}
		this.measure();
	}

	private measure() {
		const boxes: BBox[] = this.nodes.map((n) => n.getBBox!());
		for (const [node, strokes] of this.picked) {
			const b = boundsOf(strokes);
			if (b) boxes.push(toCanvasBox(node, b));
		}
		this.box = boxes.length
			? {
					minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)),
					maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)),
				}
			: null;
	}

	// ---------- showing ----------

	/** While strokes move they're drawn on the live layer, free of any frame's crop. */
	private lift(up: boolean) {
		for (const [node, strokes] of this.picked) hideStrokes(node, up ? strokes : new Set());
	}

	private lifted(): Stroke[] {
		const { x, y, scale } = this.shift;
		return [...this.picked].flatMap(([node, strokes]) =>
			[...strokes].map((s) => transformStroke(convertStroke(s, spaceOf(node), LIFTED), x * UNITS, y * UNITS, scale))
		);
	}

	private draw() {
		const { live, canvas } = this.ctx;
		live.clear();
		const { job, box, shift } = this;
		if (job?.kind === "draw") return live.outline(job.path, false);
		if (!box) return;
		if (job) live.strokes(this.lifted(), LIFTED);
		const at = (x: number, y: number) => ({ x: x * shift.scale + shift.x, y: y * shift.scale + shift.y });
		const a = at(box.minX, box.minY);
		const b = at(box.maxX, box.maxY);
		live.outline([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], true);
		if (this.hasStrokes && !this.nodes.length) live.ring(b, 6 / (canvas.scale || 1));
	}

	private openMenu() {
		this.closeMenu();
		if (!this.box) return;
		const { canvas } = this.ctx;
		const el = (this.menuEl = canvas.wrapperEl.createDiv({ cls: "canvas-menu ck-lasso-menu" }));
		this.buildMenu(this, el);
		// The live layer doesn't move with the page, so redraw when the page moves.
		let seen = "";
		const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
		const follow = () => {
			if (!this.menuEl || !this.box) return;
			this.viewWatch = win.requestAnimationFrame(follow);
			const now = `${canvas.x} ${canvas.y} ${canvas.scale}`;
			if (now === seen || this.job) return;
			seen = now;
			this.draw();
			const { canvasRect, x = 0, y = 0, scale = 1 } = canvas;
			const view = canvas.wrapperEl.getBoundingClientRect();
			const left = canvasRect!.cx - view.left + ((this.box.minX + this.box.maxX) / 2 - x) * scale;
			const top = canvasRect!.cy - view.top + (this.box.minY - y) * scale;
			const half = el.offsetWidth / 2 + 8;
			el.setCssStyles({
				left: `${Math.min(view.width - half, Math.max(half, left))}px`,
				top: `${Math.min(view.height - 60, Math.max(8, top - el.offsetHeight - 12))}px`,
			});
		};
		follow();
	}

	private closeMenu() {
		(this.ctx.canvas.wrapperEl.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.viewWatch);
		this.menuEl?.remove();
		this.menuEl = null;
	}

	// ---------- changing ----------

	private drop() {
		const { shift } = this;
		this.lift(false);
		this.shift = { x: 0, y: 0, scale: 1 };
		for (const n of this.nodes) n.nodeEl?.setCssStyles({ translate: "" });
		if (!shift.x && !shift.y && shift.scale === 1) return;
		const { canvas } = this.ctx;
		beforeChange(canvas);
		for (const n of this.nodes) {
			n.moveAndResize!({ x: Math.round(n.x! + shift.x), y: Math.round(n.y! + shift.y), width: n.width!, height: n.height! });
		}
		this.place(shift, false);
		commitChange(canvas);
		this.measure();
	}

	/** Put the picked strokes down, moved by `shift`, in whichever drawing they're over. */
	private place(shift: { x: number; y: number; scale: number }, copy: boolean) {
		const { canvas } = this.ctx;
		const next = new Map<DrawingNode, Set<Stroke>>();
		const arriving = new Map<DrawingNode, Stroke[]>();
		for (const [node, strokes] of this.picked) {
			const from = spaceOf(node);
			const moved = [...strokes].map((s) =>
				transformStroke(convertStroke(s, from, LIFTED), shift.x * UNITS, shift.y * UNITS, shift.scale));
			const b = boundsOf(moved)!;
			const frame = frameAt(canvas, { x: (b.minX + b.maxX) / 2 / UNITS, y: (b.minY + b.maxY) / 2 / UNITS });
			const target = frame
				? drawingIn(frame) ?? createDrawing(canvas, frame, frame)
				: frameOf(node) ? createDrawing(canvas, undefined, { x: b.minX / UNITS, y: b.minY / UNITS }) : node;
			const to = spaceOf(target);
			const placed = moved.map((s) => convertStroke(s, LIFTED, to));
			arriving.set(target, [...(arriving.get(target) ?? []), ...placed]);
			next.set(target, new Set([...(next.get(target) ?? []), ...placed]));
		}
		for (const node of new Set([...this.picked.keys(), ...arriving.keys()])) {
			const gone = copy ? undefined : this.picked.get(node);
			const kept = drawingData(node).strokes.filter((s) => !gone?.has(s));
			const strokes = [...kept, ...(arriving.get(node) ?? [])];
			if (strokes.length) setStrokes(node, strokes);
			else canvas.removeNode?.(node);
		}
		this.picked = next;
	}

	duplicate() {
		const { canvas } = this.ctx;
		beforeChange(canvas);
		const by = 24 / (canvas.scale || 1);
		if (this.nodes.length) {
			const c = canvas as typeof canvas & {
				getSelectionData: (s: Set<CanvasNodeLike>) => unknown;
				cloneData: (d: unknown, by: Point2) => Parameters<NonNullable<typeof canvas.importData>>[0];
			};
			const copies = canvas.importData!(c.cloneData(c.getSelectionData(new Set(this.nodes)), { x: by, y: by }), false);
			this.nodes = [...(copies ?? [])];
		}
		this.place({ x: by, y: by, scale: 1 }, true);
		commitChange(canvas);
		this.refresh();
	}

	recolor(color: string | null) {
		const { canvas } = this.ctx;
		beforeChange(canvas);
		for (const [node, strokes] of this.picked) {
			const swap = new Map([...strokes].map((s) => [s, { ...s, color }]));
			setStrokes(node, drawingData(node).strokes.map((s) => swap.get(s) ?? s));
			this.picked.set(node, new Set(swap.values()));
		}
		commitChange(canvas);
		this.refresh();
	}

	remove() {
		const { canvas } = this.ctx;
		beforeChange(canvas);
		for (const n of this.nodes) canvas.removeNode?.(n);
		for (const [node, strokes] of this.picked) {
			const kept = drawingData(node).strokes.filter((s) => !strokes.has(s));
			if (kept.length) setStrokes(node, kept);
			else canvas.removeNode?.(node);
		}
		commitChange(canvas);
		this.picked.clear();
		this.clear();
	}

	private refresh() {
		this.measure();
		this.draw();
		this.openMenu();
	}
}

export function inPolygon(x: number, y: number, loop: Point2[]): boolean {
	let inside = false;
	for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
		const a = loop[i];
		const b = loop[j];
		if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}
