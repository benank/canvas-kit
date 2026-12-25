import { Point2 } from "./canvas";
import { Space } from "./drawing";
import { brushWidth, Steady } from "./dynamics";
import { Brush, makeStroke, Sample, simplify, Stroke } from "./ink";
import { Point, quickShapeFor } from "./quickshape";

/** Hold still this long at the end of a stroke to snap it to a shape. */
const SNAP_MS = 500;
const SNAP_WOBBLE = 5; // px

export interface CaptureOptions {
	brush: Brush;
	color: string | null;
	/** Brush size in drawing units. */
	width: number;
	/** The space the stroke is made in. */
	space: Space;
	/** Screen pixels per canvas or page unit. */
	scale: number;
	steadiness: number;
	snapShapes: boolean;
	win: Window;
	/** Position of an event, in canvas or page units. */
	toPoint(e: PointerEvent): Point2;
	/** The line changed without the pen moving: it snapped to a shape. */
	redraw(): void;
}

/** One stroke in the making: turns Pencil readings into a line. */
export class StrokeCapture {
	private samples: Sample[] = [];
	/** The pen's true position, ahead of the steadied line. */
	private tip: Sample | null = null;
	private steady: Steady;
	private time: number;
	private snapTimer = 0;
	private still: Point2 = { x: 0, y: 0 };
	private snapped: Stroke | null = null;

	constructor(private o: CaptureOptions, e: PointerEvent) {
		this.steady = new Steady(o.steadiness);
		this.time = e.timeStamp;
		this.add(e, this.time);
		this.waitForSnap(e);
	}

	/** Returns false once the line has snapped to a shape and no longer follows the pen. */
	move(e: PointerEvent, all: PointerEvent[]): boolean {
		if (this.snapped) return false;
		// Spread the samples over the time since the last event. Their own time
		// stamps aren't dependable: browsers may give them all the same one.
		const span = Math.max(1, e.timeStamp - this.time);
		all.forEach((s, i) => this.add(s, this.time + (span * (i + 1)) / all.length));
		this.time += span;
		if (Math.hypot(e.clientX - this.still.x, e.clientY - this.still.y) > SNAP_WOBBLE) this.waitForSnap(e);
		return true;
	}

	/** The finished stroke. */
	end(): Stroke | null {
		this.stop();
		if (this.snapped) return this.snapped;
		if (this.tip) this.samples.push(this.tip);
		if (!this.samples.length) return null;
		// Fine enough to stay true when zoomed in far beyond where it was drawn.
		const tolerance = Math.max(0.5, Math.min(this.pixel() * 0.15, this.o.width * 0.04));
		return this.build(simplify(this.samples, tolerance, this.pixel() * 14, this.o.width));
	}

	stop() {
		this.o.win.clearTimeout(this.snapTimer);
	}

	/** The line so far, reaching ahead to where the pen is expected next. */
	current(predicted: PointerEvent[] = []): Stroke {
		if (this.snapped) return this.snapped;
		const ahead = this.tip ? [this.tip] : [];
		for (const e of predicted) ahead.push({ ...this.inSpace(e), w: this.tip?.w ?? 1 });
		return this.build([...this.samples, ...ahead]);
	}

	private inSpace(e: PointerEvent): Point2 {
		const p = this.o.toPoint(e);
		const { x, y, k } = this.o.space;
		return { x: (p.x - x) * k, y: (p.y - y) * k };
	}

	private add(e: PointerEvent, time: number) {
		const raw = this.inSpace(e);
		const w = brushWidth(this.o.brush, e);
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
		return this.o.space.k / this.o.scale;
	}

	/** Widths are stored as a share of the stroke's widest point. */
	private build(samples: Sample[], shape?: Stroke["shape"]): Stroke {
		const { brush, color, width } = this.o;
		const widest = samples.reduce((m, s) => Math.max(m, s.w), 0.01);
		return makeStroke(brush, color, width * widest, samples.map((s) => ({ ...s, w: s.w / widest })), shape);
	}

	private waitForSnap(e: PointerEvent) {
		this.still = { x: e.clientX, y: e.clientY };
		this.stop();
		if (this.o.snapShapes) this.snapTimer = this.o.win.setTimeout(() => this.snap(), SNAP_MS);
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
		this.o.redraw();
	}
}
