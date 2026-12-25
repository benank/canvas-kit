import { Point2 } from "../canvas";
import {
	convertStroke, createDrawing, drawingData, DrawingNode, drawingIn, frameAt, frameData, FrameNode, frameScale,
	freeDrawingNear, newSpace, setStrokes, Space, spaceOf,
} from "../drawing";
import { brushWidth, Steady } from "../dynamics";
import { beforeChange, commitChange } from "../history";
import { Brush, makeStroke, Sample, simplify, Stroke, strokeBounds } from "../ink";
import { Tool } from "../input";
import { Point, quickShapeFor } from "../quickshape";
import { ToolContext } from "./context";

/** Hold still this long at the end of a stroke to snap it to a shape. */
const SNAP_MS = 500;
const SNAP_WOBBLE = 5; // px

/** Pen, pencil and highlighter. */
export class InkTool implements Tool {
	readonly fingers = false;
	private frame: FrameNode | undefined;
	private space!: Space;
	private width = 1;
	private samples: Sample[] = [];
	/** The pen's true position, ahead of the steadied line. */
	private tip: Sample | null = null;
	private steady!: Steady;
	private time = 0;
	private snapTimer = 0;
	private still: Point2 = { x: 0, y: 0 };
	private snapped: Stroke | null = null;

	constructor(private ctx: ToolContext, private brush: Brush) {}

	private get win() {
		return this.ctx.canvas.wrapperEl.ownerDocument.defaultView ?? window;
	}

	down(e: PointerEvent) {
		const { canvas, settings } = this.ctx;
		this.ctx.hideOptions();
		if (canvas.selection?.size) canvas.deselectAll?.();
		const at = canvas.posFromEvt!(e);
		this.frame = frameAt(canvas, at);
		const drawing = this.frame && drawingIn(this.frame);
		this.space = drawing ? spaceOf(drawing) : newSpace(this.frame ?? at);
		this.width = settings.brushes[this.brush].size * this.scaleHere(at) * this.space.k;
		this.steady = new Steady(settings.steadiness);
		this.samples = [];
		this.snapped = null;
		this.time = e.timeStamp;
		this.add(e, this.time);
		this.waitForSnap(e);
		this.draw();
	}

	move(e: PointerEvent, all: PointerEvent[]) {
		if (this.snapped) return;
		// Spread the samples over the time since the last event. Their own time
		// stamps aren't dependable: browsers may give them all the same one.
		const span = Math.max(1, e.timeStamp - this.time);
		all.forEach((s, i) => this.add(s, this.time + (span * (i + 1)) / all.length));
		this.time += span;
		if (Math.hypot(e.clientX - this.still.x, e.clientY - this.still.y) > SNAP_WOBBLE) this.waitForSnap(e);
		this.draw(e.getPredictedEvents?.() ?? []);
	}

	up(e: PointerEvent) {
		this.win.clearTimeout(this.snapTimer);
		if (!this.snapped && this.tip) this.samples.push(this.tip);
		const stroke = this.snapped ?? this.finished();
		this.samples = [];
		this.tip = null;
		if (stroke) this.commit(stroke);
		else this.ctx.live.clear();
	}

	cancel() {
		this.win.clearTimeout(this.snapTimer);
		this.samples = [];
		this.tip = null;
		this.snapped = null;
		this.ctx.live.clear();
	}

	hover(e: PointerEvent | null) {
		const { canvas, live, settings } = this.ctx;
		live.clear();
		if (!e) return;
		const at = canvas.posFromEvt!(e);
		live.ring(at, (settings.brushes[this.brush].size * this.scaleHere(at)) / 2);
	}

	private scaleHere(at: Point2): number {
		return brushScale(this.ctx, at);
	}

	private add(e: PointerEvent, time: number) {
		const p = this.ctx.canvas.posFromEvt!(e);
		const raw = { x: (p.x - this.space.x) * this.space.k, y: (p.y - this.space.y) * this.space.k };
		const w = brushWidth(this.brush, e);
		this.tip = { ...raw, w };
		const s = this.steady.next(raw, time);
		const last = this.samples[this.samples.length - 1];
		// Slow strokes report many samples per pixel. Half a pixel is plenty.
		if (last && Math.hypot(s.x - last.x, s.y - last.y) < this.pixel() / 2) {
			last.w = Math.max(last.w, w);
			return;
		}
		// Pressure readings jitter more than the line should.
		this.samples.push({ ...s, w: last ? last.w + (w - last.w) * 0.5 : w });
	}

	/** One screen pixel in drawing units. */
	private pixel() {
		return this.space.k / (this.ctx.canvas.scale || 1);
	}

	/** Widths are stored as a share of the stroke's widest point. */
	private build(samples: Sample[], shape?: Stroke["shape"]): Stroke {
		const { color } = this.ctx.settings.brushes[this.brush];
		const widest = samples.reduce((m, s) => Math.max(m, s.w), 0.01);
		return makeStroke(
			this.brush, color, this.width * widest, samples.map((s) => ({ ...s, w: s.w / widest })), shape
		);
	}

	private finished(): Stroke | null {
		if (!this.samples.length) return null;
		// Fine enough to stay true when zoomed in far beyond where it was drawn.
		const tolerance = Math.max(0.5, Math.min(this.pixel() * 0.15, this.width * 0.04));
		return this.build(simplify(this.samples, tolerance, this.pixel() * 14, this.width));
	}

	private draw(predicted: PointerEvent[] = []) {
		const { live, canvas } = this.ctx;
		live.clear();
		let stroke = this.snapped;
		if (!stroke) {
			const ahead = this.tip ? [this.tip] : [];
			for (const e of predicted) {
				const p = canvas.posFromEvt!(e);
				ahead.push({ x: (p.x - this.space.x) * this.space.k, y: (p.y - this.space.y) * this.space.k, w: this.tip?.w ?? 1 });
			}
			stroke = this.build([...this.samples, ...ahead]);
		}
		const { frame } = this;
		live.strokes([stroke], this.space, frame && frameData(frame).crop !== false ? frame : undefined);
	}

	// ---------- shapes ----------

	private waitForSnap(e: PointerEvent) {
		this.still = { x: e.clientX, y: e.clientY };
		this.win.clearTimeout(this.snapTimer);
		if (this.ctx.settings.snapShapes) this.snapTimer = this.win.setTimeout(() => this.snap(), SNAP_MS);
	}

	private snap() {
		const px = this.pixel(); // quickShapeFor's thresholds are in screen pixels
		const shape = quickShapeFor(this.samples.map((s): Point => [s.x / px, s.y / px, 0.5]));
		if (!shape) return;
		const widths = this.samples.map((s) => s.w).sort((a, b) => a - b);
		const w = widths[widths.length >> 1];
		const pts = shape.pts.map(([x, y]) => ({ x: x * px, y: y * px, w }));
		const round = shape.closed && pts.length === 64; // an ellipse
		this.snapped = round
			? this.build([...pts, pts[0]])
			: this.build(simplify(pts, 1, Infinity, 0), shape.closed ? "closed" : "open");
		this.draw();
	}

	// ---------- saving ----------

	private commit(stroke: Stroke) {
		const { canvas, live } = this.ctx;
		beforeChange(canvas);
		const target = this.targetFor(stroke);
		const s = convertStroke(stroke, this.space, spaceOf(target));
		setStrokes(target, [...drawingData(target).strokes, s]);
		(target as { updateZIndex?: () => void }).updateZIndex?.();
		commitChange(canvas);
		// A new drawing appears on Obsidian's next frame; keep the preview until then.
		const clear = (tries: number) => {
			if (this.samples.length) return; // the next stroke has begun and redraws anyway
			if (target.contentEl?.isConnected || !tries) live.clear();
			else this.win.requestAnimationFrame(() => clear(tries - 1));
		};
		clear(5);
	}

	/** The drawing this stroke belongs to: the frame it started in, or else the
	 *  frame most of it is in, or else free ink nearby. */
	private targetFor(stroke: Stroke): DrawingNode {
		const { canvas } = this.ctx;
		const frame = this.frame ?? this.frameMostlyUnder(stroke);
		if (frame) return drawingIn(frame) ?? createDrawing(canvas, frame, frame);
		const b = strokeBounds(stroke);
		const { x, y, k } = this.space;
		const box = { minX: x + b.minX / k, minY: y + b.minY / k, maxX: x + b.maxX / k, maxY: y + b.maxY / k };
		return freeDrawingNear(canvas, box, 60 / (canvas.scale || 1)) ?? createDrawing(canvas, undefined, this.space);
	}

	private frameMostlyUnder(stroke: Stroke): FrameNode | undefined {
		const { pts } = stroke;
		const count = new Map<FrameNode, number>();
		const step = Math.max(1, Math.floor(pts.length / 2 / 24)) * 2;
		let total = 0;
		for (let i = 0; i < pts.length; i += step) {
			total++;
			const at = { x: this.space.x + pts[i] / this.space.k, y: this.space.y + pts[i + 1] / this.space.k };
			const frame = frameAt(this.ctx.canvas, at);
			if (frame) count.set(frame, (count.get(frame) ?? 0) + 1);
		}
		for (const [frame, n] of count) if (n * 2 >= total) return frame;
		return undefined;
	}
}

/** Brush scale at a point: the frame's there, else the biggest frame's. */
export function brushScale({ canvas }: ToolContext, at: Point2): number {
	const here = frameAt(canvas, at);
	if (here) return frameScale(here);
	let biggest = 0;
	for (const node of canvas.nodes?.values() ?? []) {
		if (node.getData?.().type === "group") biggest = Math.max(biggest, frameScale(node as FrameNode));
	}
	return Math.min(1, biggest || 1);
}
