import { CanvasLike, CanvasNodeLike, Point2, Rect } from "./canvas";
import { beforeChange, commitChange } from "./history";
import { setNodeText } from "./table";

/**
 * Plain text on the canvas: a markdown node without the card around it, whose
 * font size follows its width. Edited in a textarea laid over it, so what you
 * type stays where it will end up.
 */

const LINE_HEIGHT = 1.2;
const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const DEFAULT_SIZE = 20;

let measure: CanvasRenderingContext2D | null = null;
function widestLine(lines: string[], size: number): number {
	measure ??= activeDocument.createElement("canvas").getContext("2d")!;
	measure.font = `${size}px ${FONT}`;
	return Math.max(0, ...lines.map((l) => measure!.measureText(l || " ").width));
}

/** The box that hugs some text at a font size. */
function boxFor(text: string, size: number, at: Point2): Rect {
	const lines = text.split("\n");
	return {
		x: Math.round(at.x), y: Math.round(at.y),
		width: Math.max(1, Math.ceil(widestLine(lines, size) + size * 0.15)),
		height: Math.max(1, Math.ceil(lines.length * size * LINE_HEIGHT)),
	};
}

export const isPlainText = (node: CanvasNodeLike) => node.unknownData?.pencilType === "text";

/** Font size and box the text was last fitted at; resizing scales from there. */
function fitOf(node: CanvasNodeLike) {
	const u = node.unknownData ?? {};
	const size = Number(u.pencilTextSize) || DEFAULT_SIZE;
	const width = Number(u.pencilBaseW) || 0;
	const height = Number(u.pencilBaseH) || 0;
	return { size: width ? size * (node.width! / width) : size, ratio: width && height ? width / height : 0 };
}

function setFit(node: CanvasNodeLike, size: number, box: Rect) {
	node.unknownData = {
		...node.unknownData, pencilType: "text", pencilTextSize: size, pencilBaseW: box.width, pencilBaseH: box.height,
	};
}

/** Size a text node's font to its box, and keep the box's shape when resized. */
export function styleTextNode(node: CanvasNodeLike) {
	const { size, ratio } = fitOf(node);
	node.nodeEl?.addClasses(["canvas-pencil-plain", "canvas-pencil-text"]);
	node.nodeEl?.style.setProperty("--cp-text-size", `${size}px`);
	if (ratio) node.aspectRatio = ratio;
}

export class TextEditor {
	private el: HTMLTextAreaElement | null = null;
	private finish: (() => void) | null = null;

	constructor(private canvas: CanvasLike) {}

	get isOpen() {
		return !!this.el;
	}

	/** Start new text. `size` is in canvas units. */
	create(at: Point2, size: number, done?: (node: CanvasNodeLike | null) => void) {
		this.open(at, size, "", null, (text) => {
			if (!text) return done?.(null);
			beforeChange(this.canvas);
			const box = boxFor(text, size, at);
			const node = this.canvas.createTextNode!({ pos: box, size: box, text, save: false, focus: false })!;
			setFit(node, size, box);
			styleTextNode(node);
			commitChange(this.canvas);
			this.fitWhenShown(node);
			done?.(node);
		});
	}

	edit(node: CanvasNodeLike) {
		if (this.canvas.readonly) return;
		const { size } = fitOf(node);
		// 0.x saved soft breaks as <br>.
		const before = (node.text ?? "").replace(/<br\s*\/?>\n?/gi, "\n");
		node.nodeEl?.setCssStyles({ visibility: "hidden" });
		this.open({ x: node.x!, y: node.y! }, size, before, node, (text) => {
			node.nodeEl?.setCssStyles({ visibility: "" });
			if (text === before) return;
			beforeChange(this.canvas);
			if (text) {
				const box = boxFor(text, size, { x: node.x!, y: node.y! });
				setNodeText(node, text);
				setFit(node, size, box);
				node.moveAndResize!(box);
				styleTextNode(node);
				this.fitWhenShown(node);
			} else {
				this.canvas.removeNode?.(node);
			}
			commitChange(this.canvas);
		});
	}

	/** Keep what was typed and close. */
	close() {
		this.finish?.();
	}

	private open(at: Point2, size: number, text: string, node: CanvasNodeLike | null, onClose: (text: string) => void) {
		this.close();
		const { canvas } = this;
		const wrap = canvas.wrapperEl;
		const win = wrap.ownerDocument.defaultView ?? window;
		const el = (this.el = wrap.createEl("textarea", {
			cls: "ck-text-editor", attr: { wrap: "off", spellcheck: "false", rows: "1" },
		}));
		el.value = text;
		const themed = node?.nodeEl?.hasClass("is-themed") ? getComputedStyle(node.nodeEl).getPropertyValue("--canvas-color") : "";
		if (themed) el.setCssStyles({ color: themed });

		// Stay on the text as the page pans or zooms under it.
		let frame = 0;
		let seen = "";
		const place = () => {
			frame = win.requestAnimationFrame(place);
			const { canvasRect, x = 0, y = 0, scale = 1 } = canvas;
			const now = `${x} ${y} ${scale} ${canvasRect!.cx} ${canvasRect!.cy} ${el.value}`;
			if (now === seen) return;
			seen = now;
			const box = wrap.getBoundingClientRect();
			const px = size * scale;
			const lines = el.value.split("\n");
			el.setCssStyles({
				left: `${canvasRect!.cx - box.left + (at.x - x) * scale}px`,
				top: `${canvasRect!.cy - box.top + (at.y - y) * scale}px`,
				fontSize: `${px}px`,
				width: `${Math.ceil(widestLine(lines, px) + px * 0.6 + 2)}px`,
				height: `${Math.ceil(lines.length * px * LINE_HEIGHT)}px`,
			});
		};
		place();
		const unwatch = keepAboveKeyboard(canvas, el);

		this.finish = () => {
			this.finish = null;
			this.el = null;
			win.cancelAnimationFrame(frame);
			unwatch();
			const value = el.value.replace(/\r/g, "").trimEnd();
			el.remove();
			onClose(value.trim() ? value : "");
		};
		el.addEventListener("keydown", (e) => {
			e.stopPropagation(); // canvas shortcuts
			if (e.key === "Escape") this.close();
		});
		el.addEventListener("blur", () => this.close());
		// Straight away, inside the tap: later, iPadOS won't show the keyboard.
		el.focus({ preventScroll: true });
		el.setSelectionRange(el.value.length, el.value.length);
	}

	/** Fit the box to the text as really laid out: bold and headings are wider
	 *  than measured. Only done where the text was just edited, never on load,
	 *  or devices with different fonts would keep rewriting each other's file. */
	private fitWhenShown(node: CanvasNodeLike) {
		const win = this.canvas.wrapperEl.ownerDocument.defaultView ?? window;
		win.setTimeout(() => {
			const el = node.nodeEl?.querySelector<HTMLElement>(".markdown-preview-sizer");
			if (!el || this.isOpen || !el.scrollWidth) return;
			const { size } = fitOf(node);
			const box = { x: node.x!, y: node.y!, width: Math.ceil(el.scrollWidth) + 1, height: Math.ceil(el.scrollHeight) + 1 };
			if (Math.abs(box.width - node.width!) <= 1 && Math.abs(box.height - node.height!) <= 1) return;
			setFit(node, size, box);
			node.moveAndResize!(box);
			styleTextNode(node);
			(this.canvas as { overrideHistory?: () => void }).overrideHistory?.();
		}, 120);
	}
}

/**
 * Keep a field that is being typed in above the on-screen keyboard. iPadOS scrolls
 * the whole app to do that; pin the app in place and move the canvas instead.
 * Returns a function that stops watching.
 */
export function keepAboveKeyboard(canvas: CanvasLike, el: HTMLElement): () => void {
	const doc = el.ownerDocument;
	const win = doc.defaultView ?? window;
	const view = win.visualViewport;
	const abort = new AbortController();
	const { signal } = abort;
	let keyboard = parseFloat(getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) || 0;
	const adjust = () => {
		pinApp(canvas.wrapperEl);
		// In Obsidian the keyboard covers the page without resizing the viewport.
		const visible = Math.min(view ? view.offsetTop + view.height : Infinity, win.innerHeight - keyboard);
		const below = el.getBoundingClientRect().bottom - (visible - 24);
		if (below > 0) canvas.panBy?.(0, below / (canvas.scale || 1));
	};
	for (const type of ["keyboardWillShow", "keyboardDidShow", "keyboardWillHide"]) {
		win.addEventListener(type, (e) => {
			const { keyboardHeight = 0 } = e as Event & { keyboardHeight?: number };
			keyboard = type === "keyboardWillHide" ? 0 : keyboardHeight;
			adjust();
		}, { signal });
	}
	view?.addEventListener("resize", adjust, { signal });
	view?.addEventListener("scroll", adjust, { signal });
	win.addEventListener("scroll", adjust, { capture: true, signal });
	el.addEventListener("input", () => win.requestAnimationFrame(adjust), { signal });
	if (keyboard) win.requestAnimationFrame(adjust);
	return () => {
		abort.abort();
		unscrollApp(canvas.wrapperEl);
	};
}

function pinApp(from: HTMLElement) {
	from.ownerDocument.defaultView?.scrollTo(0, 0);
	for (let el: HTMLElement | null = from; el; el = el.parentElement) {
		if (el.scrollTop) el.scrollTop = 0;
		if (el.scrollLeft) el.scrollLeft = 0;
	}
}

/** iPadOS doesn't always scroll the app back once the keyboard has gone. */
export function unscrollApp(from: HTMLElement) {
	const win = from.ownerDocument.defaultView ?? window;
	pinApp(from);
	for (const ms of [300, 700]) win.setTimeout(() => pinApp(from), ms);
}
