import { Point2, Rect } from "./canvas";
import { Space } from "./drawing";
import { HIGHLIGHT_ALPHA, Stroke, strokePath } from "./ink";

/** What a live layer covers: a canvas, or the visible part of a note. */
export interface LiveView {
	wrapperEl: HTMLElement;
	/** Screen pixels per unit. */
	scale(): number;
	/** Where unit (0, 0) is on screen, in client coordinates. */
	origin(): Point2;
}

/**
 * A see-through bitmap over the whole view for whatever changes on every pen
 * movement: the stroke being drawn, the eraser's circle, the lasso. It uses the
 * same outlines as the saved drawing, so nothing shifts when the pen lifts.
 */
export class LiveLayer {
	private el: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private observer: ResizeObserver;
	private ratio = 1;

	constructor(private view: LiveView) {
		this.el = view.wrapperEl.createEl("canvas", { cls: "ck-live" });
		this.ctx = this.el.getContext("2d")!;
		this.observer = new ResizeObserver(() => this.resize());
		this.observer.observe(view.wrapperEl);
		this.resize();
	}

	destroy() {
		this.observer.disconnect();
		this.el.remove();
	}

	private resize() {
		const { clientWidth, clientHeight } = this.view.wrapperEl;
		this.ratio = Math.min(this.el.ownerDocument.defaultView?.devicePixelRatio ?? 1, 2);
		this.el.width = Math.round(clientWidth * this.ratio);
		this.el.height = Math.round(clientHeight * this.ratio);
	}

	clear() {
		this.ctx.setTransform(1, 0, 0, 1, 0, 0);
		this.ctx.clearRect(0, 0, this.el.width, this.el.height);
	}

	/** The view's units from here on, or a drawing's own units. */
	private use(space: Space = { x: 0, y: 0, k: 1 }) {
		const scale = this.view.scale();
		const { x, y } = this.view.origin();
		const box = this.view.wrapperEl.getBoundingClientRect();
		const s = (scale / space.k) * this.ratio;
		this.ctx.setTransform(
			s, 0, 0, s,
			(x - box.left + space.x * scale) * this.ratio,
			(y - box.top + space.y * scale) * this.ratio
		);
	}

	/** `clip` is in the view's units. */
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

	/** Highlighted lines of text, in the view's units. */
	rows(rows: { left: number; top: number; right: number; bottom: number }[], color: string) {
		const { ctx } = this;
		this.use();
		ctx.globalAlpha = HIGHLIGHT_ALPHA;
		ctx.fillStyle = color;
		for (const r of rows) ctx.fillRect(r.left - 1, r.top - 2, r.right - r.left + 2, r.bottom - r.top + 4);
		ctx.globalAlpha = 1;
	}

	/** A thin circle, readable on any background. `radius` is in the view's units. */
	ring(at: Point2, radius: number) {
		const { ctx } = this;
		this.use();
		const px = 1 / this.view.scale();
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

	/** A dashed outline in the view's units, filled faintly once `closed`. */
	outline(points: Point2[], closed: boolean) {
		if (points.length < 2) return;
		const { ctx } = this;
		this.use();
		const px = 1 / this.view.scale();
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
