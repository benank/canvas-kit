import { Point2 } from "../canvas";
import { StrokeCapture } from "../capture";
import {
	convertStroke, createDrawing, drawingData, DrawingNode, drawingIn, frameAt, frameData, FrameNode, frameScale,
	freeDrawingNear, newSpace, setStrokes, Space, spaceOf,
} from "../drawing";
import { beforeChange, commitChange } from "../history";
import { Brush, Stroke, strokeBounds } from "../ink";
import { Tool } from "../input";
import { ToolContext } from "./context";

/** Pen, pencil and highlighter. */
export class InkTool implements Tool {
	readonly fingers = false;
	private frame: FrameNode | undefined;
	private space!: Space;
	private capture: StrokeCapture | null = null;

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
		const { size, color } = settings.brushes[this.brush];
		this.capture = new StrokeCapture({
			brush: this.brush, color, width: size * brushScale(this.ctx, at) * this.space.k,
			space: this.space, scale: canvas.scale || 1, win: this.win,
			steadiness: settings.steadiness, snapShapes: settings.snapShapes,
			toPoint: (p) => canvas.posFromEvt!(p), redraw: () => this.draw(),
		}, e);
		this.draw();
	}

	move(e: PointerEvent, all: PointerEvent[]) {
		if (this.capture?.move(e, all)) this.draw(e.getPredictedEvents?.() ?? []);
	}

	up() {
		const stroke = this.capture?.end();
		this.capture = null;
		if (stroke) this.commit(stroke);
		else this.ctx.live.clear();
	}

	cancel() {
		this.capture?.stop();
		this.capture = null;
		this.ctx.live.clear();
	}

	hover(e: PointerEvent | null) {
		const { canvas, live, settings } = this.ctx;
		live.clear();
		if (!e) return;
		const at = canvas.posFromEvt!(e);
		live.ring(at, (settings.brushes[this.brush].size * brushScale(this.ctx, at)) / 2);
	}

	private draw(predicted: PointerEvent[] = []) {
		const { live } = this.ctx;
		live.clear();
		if (!this.capture) return;
		const { frame } = this;
		const clip = frame && frameData(frame).crop !== false ? frame : undefined;
		live.strokes([this.capture.current(predicted)], this.space, clip);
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
			if (this.capture) return; // the next stroke has begun and redraws anyway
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
