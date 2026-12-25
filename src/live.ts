import { CanvasLike, Point2, Rect } from "./canvas";
import { Space } from "./drawing";
import { HIGHLIGHT_ALPHA, Stroke, strokePath } from "./ink";

/**
 * A see-through bitmap over the whole canvas for whatever changes on every pen
 * movement: the stroke being drawn, the eraser's circle, the lasso. It uses the
 * same outlines as the saved drawing, so nothing shifts when the pen lifts.
 */
export class LiveLayer {
	private el: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private observer: ResizeObserver;
	private ratio = 1;

	constructor(private canvas: CanvasLike) {
		this.el = canvas.wrapperEl.createEl("canvas", { cls: "ck-live" });
		this.ctx = this.el.getContext("2d")!;
		this.observer = new ResizeObserver(() => this.resize());
		this.observer.observe(canvas.wrapperEl);
		this.resize();
	}

	destroy() {
		this.observer.disconnect();
		this.el.remove();
	}

	private resize() {
		const { clientWidth, clientHeight } = this.canvas.wrapperEl;
		this.ratio = Math.min(this.el.ownerDocument.defaultView?.devicePixelRatio ?? 1, 2);
		this.el.width = Math.round(clientWidth * this.ratio);
		this.el.height = Math.round(clientHeight * this.ratio);
	}

	clear() {
		this.ctx.setTransform(1, 0, 0, 1, 0, 0);
		this.ctx.clearRect(0, 0, this.el.width, this.el.height);
	}

	/** Canvas units from here on, or a drawing's own units. */
	private use(space: Space = { x: 0, y: 0, k: 1 }) {
		const { canvasRect, x = 0, y = 0, scale = 1 } = this.canvas;
		const box = this.canvas.wrapperEl.getBoundingClientRect();
		const s = (scale / space.k) * this.ratio;
		this.ctx.setTransform(
			s, 0, 0, s,
			(canvasRect!.cx - box.left + (space.x - x) * scale) * this.ratio,
			(canvasRect!.cy - box.top + (space.y - y) * scale) * this.ratio
		);
	}

	/** `clip` is in canvas units. */
	strokes(strokes: Iterable<Stroke>, space: Space, clip?: Rect) {
		const { ctx } = this;
		ctx.save();
		if (clip) {
			this.use();
			ctx.beginPath();
			ctx.rect(clip.x, clip.y, clip.width, clip.height);
			ctx.clip();
		}
		this.use(space);
		const textColor = getComputedStyle(this.el).color;
		for (const s of strokes) {
			const path = new Path2D(strokePath(s));
			ctx.globalAlpha = s.brush === "highlighter" ? HIGHLIGHT_ALPHA : 1;
			if (s.widths) {
				ctx.fillStyle = s.color ?? textColor;
				ctx.fill(path);
			} else {
				ctx.strokeStyle = s.color ?? textColor;
				ctx.lineWidth = s.width;
				ctx.lineCap = "round";
				ctx.lineJoin = s.shape ? "miter" : "round";
				ctx.stroke(path);
			}
		}
		ctx.restore();
	}

	/** A thin circle, readable on any background. `radius` is in canvas units. */
	ring(at: Point2, radius: number) {
		const { ctx } = this;
		this.use();
		const px = 1 / (this.canvas.scale || 1);
		ctx.beginPath();
		ctx.arc(at.x, at.y, Math.max(radius, 1.5 * px), 0, Math.PI * 2);
		ctx.globalAlpha = 1;
		ctx.lineWidth = 2.5 * px;
		ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
		ctx.stroke();
		ctx.lineWidth = 1 * px;
		ctx.strokeStyle = "rgba(0, 0, 0, 0.6)";
		ctx.stroke();
	}

	/** A dashed outline in canvas units, filled faintly once `closed`. */
	outline(points: Point2[], closed: boolean) {
		if (points.length < 2) return;
		const { ctx } = this;
		this.use();
		const px = 1 / (this.canvas.scale || 1);
		const accent = getComputedStyle(this.el).getPropertyValue("--color-accent").trim() || "#7852ee";
		ctx.beginPath();
		ctx.moveTo(points[0].x, points[0].y);
		for (const p of points) ctx.lineTo(p.x, p.y);
		if (closed) ctx.closePath();
		ctx.fillStyle = accent;
		ctx.globalAlpha = 0.08;
		ctx.fill();
		ctx.globalAlpha = 1;
		ctx.strokeStyle = accent;
		ctx.lineWidth = 1.5 * px;
		ctx.setLineDash([5 * px, 4 * px]);
		ctx.stroke();
		ctx.setLineDash([]);
	}
}
