import { CanvasNodeLike, isInkNode, Point2 } from "../canvas";
import {
	drawingData, DrawingNode, frameData, frameOf, isDrawing, previewStrokes, setStrokes, spaceOf,
} from "../drawing";
import { beforeChange, commitChange } from "../history";
import { distanceToStroke, eraseCircle, Stroke } from "../ink";
import { Tool } from "../input";
import { ToolContext } from "./context";
import { brushScale } from "./ink";

/** Rubs out ink under its circle, or whole strokes that it touches. */
export class EraserTool implements Tool {
	readonly fingers = false;
	private radius = 1; // canvas units
	private last: Point2 | null = null;
	/** Drawings changed by this rub, with their strokes from before it. */
	private changed = new Map<DrawingNode, Stroke[]>();
	private removed: CanvasNodeLike[] = [];

	constructor(private ctx: ToolContext) {}

	down(e: PointerEvent) {
		const { canvas } = this.ctx;
		this.ctx.hideOptions();
		if (canvas.selection?.size) canvas.deselectAll?.();
		beforeChange(canvas);
		this.radius = this.radiusAt(canvas.posFromEvt!(e));
		this.last = null;
		this.rubTo(e);
	}

	move(_e: PointerEvent, all: PointerEvent[]) {
		for (const s of all) this.rubTo(s);
	}

	up() {
		const { canvas, live } = this.ctx;
		live.clear();
		for (const node of this.changed.keys()) {
			const { strokes } = drawingData(node);
			if (strokes.length) setStrokes(node, strokes);
			else canvas.removeNode?.(node);
		}
		if (this.changed.size || this.removed.length) commitChange(canvas);
		this.changed.clear();
		this.removed = [];
	}

	cancel() {
		for (const [node, strokes] of this.changed) previewStrokes(node, strokes);
		this.changed.clear();
		this.up();
	}

	hover(e: PointerEvent | null) {
		const { canvas, live } = this.ctx;
		live.clear();
		if (!e) return;
		const at = canvas.posFromEvt!(e);
		live.ring(at, this.radiusAt(at));
	}

	private radiusAt(at: Point2) {
		return (this.ctx.settings.eraser.size * brushScale(this.ctx, at)) / 2;
	}

	private rubTo(e: PointerEvent) {
		const { canvas, live } = this.ctx;
		const to = canvas.posFromEvt!(e);
		const from = this.last ?? to;
		this.last = to;
		// Small enough steps that the circles overlap into a clean band.
		const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (this.radius * 0.5)));
		const path = Array.from({ length: steps }, (_, i) => ({
			x: from.x + ((to.x - from.x) * (i + 1)) / steps, y: from.y + ((to.y - from.y) * (i + 1)) / steps,
		}));
		for (const node of [...(canvas.nodes?.values() ?? [])]) {
			if (isDrawing(node)) this.rubDrawing(node, path);
			else if (isInkNode(node) && path.some((p) => this.touchesOldInk(node, p))) {
				canvas.removeNode?.(node);
				this.removed.push(node);
			}
		}
		live.clear();
		live.ring(to, this.radius);
	}

	private rubDrawing(node: DrawingNode, path: Point2[]) {
		const frame = frameOf(node);
		const cropped = frame && frameData(frame).crop !== false;
		const { x, y, k } = spaceOf(node);
		const r = this.radius * k;
		const before = drawingData(node).strokes;
		let strokes = before;
		for (const p of path) {
			if (cropped && (p.x < frame.x || p.y < frame.y || p.x > frame.x + frame.width || p.y > frame.y + frame.height)) continue;
			const cx = (p.x - x) * k;
			const cy = (p.y - y) * k;
			const next: Stroke[] = [];
			let hit = false;
			for (const s of strokes) {
				const left = this.ctx.settings.eraser.whole
					? distanceToStroke(s, cx, cy, r) < r ? [] : null
					: eraseCircle(s, cx, cy, r);
				if (left) hit = true;
				next.push(...(left ?? [s]));
			}
			if (hit) strokes = next;
		}
		if (strokes === before) return;
		if (!this.changed.has(node)) this.changed.set(node, before);
		previewStrokes(node, strokes);
	}

	/** Ink from Canvas Kit 0.x is one filled outline per node, so it goes whole. */
	private touchesOldInk(node: CanvasNodeLike, p: Point2): boolean {
		const r = this.radius;
		if (p.x < node.x! - r || p.y < node.y! - r || p.x > node.x! + node.width! + r || p.y > node.y! + node.height! + r) return false;
		const { canvasRect, scale = 1, x = 0, y = 0 } = this.ctx.canvas;
		const paths = Array.from(node.contentEl?.querySelectorAll<SVGPathElement>("svg path") ?? []);
		return paths.some((path) => {
			const toPath = path.getScreenCTM()?.inverse();
			if (!toPath) return false;
			return RUB_POINTS.some(([dx, dy]) => {
				const px = canvasRect!.cx + (p.x + dx * r - x) * scale;
				const py = canvasRect!.cy + (p.y + dy * r - y) * scale;
				return path.isPointInFill(new DOMPoint(px, py).matrixTransform(toPath));
			});
		});
	}
}

/** The circle's centre and two rings around it, as a stand-in for its area. */
const RUB_POINTS: [number, number][] = [[0, 0]];
for (let i = 0; i < 12; i++) {
	const a = (i / 12) * Math.PI * 2;
	RUB_POINTS.push([Math.cos(a), Math.sin(a)], [Math.cos(a) / 2, Math.sin(a) / 2]);
}
