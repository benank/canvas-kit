import { scrollsSideways } from "./fingers";
import { NOTE_UI } from "./input";

/** A trackpad, or a mouse that scrolls sideways, on a note. */
export interface NoteTrackpadHost {
	el: HTMLElement;
	/** Move the page sideways. */
	slide(by: number, starting: boolean): void;
	slideEnd(): void;
	/** The note is scrolling up or down. */
	scrolled(): void;
}

/** Sideways movement below this may just be a finger drifting, in pixels. */
const SLOP = 8;
/** Without movement for this long, the fingers have let go. Nothing else tells. */
const PAUSE_MS = 150;
/** Which way it's going is judged by about the last this many pixels. */
const MEMORY = 40;

/**
 * Two fingers on a trackpad. Up and down is left to the browser; sideways, where
 * the note itself has nothing to scroll, moves the page.
 */
export class NoteTrackpad {
	/** The latest movement, and who it's for. */
	private now: { x: number; y: number; by: "page" | "theirs" | null } | null = null;
	private timer = 0;

	constructor(private host: NoteTrackpadHost, signal: AbortSignal) {
		host.el.addEventListener("wheel", (e) => this.onWheel(e), { capture: true, passive: true, signal });
		signal.addEventListener("abort", () => this.win.clearTimeout(this.timer));
	}

	private get win(): Window {
		return this.host.el.ownerDocument.defaultView ?? window;
	}

	private onWheel(e: WheelEvent) {
		const { host, win } = this;
		const target = e.target as Element;
		if (e.ctrlKey || target.closest(NOTE_UI)) return; // ctrl is for pinching
		win.clearTimeout(this.timer);
		this.timer = win.setTimeout(() => this.end(), PAUSE_MS);
		const now = (this.now ??= { x: 0, y: 0, by: null });
		// By distance rather than by event, or a slow movement would never add up.
		const fade = Math.exp(-Math.hypot(e.deltaX, e.deltaY) / MEMORY);
		now.x = now.x * fade + e.deltaX;
		now.y = now.y * fade + e.deltaY;
		if (now.by === "theirs") return;
		const [x, y] = [Math.abs(now.x), Math.abs(now.y)];
		if (now.by === "page") {
			// Going up or down is never quite straight.
			if (x * 3 > y) host.slide(e.deltaX, false);
		} else if (x >= SLOP && x > y) {
			now.by = scrollsSideways(target, host.el, now.x) ? "theirs" : "page";
			if (now.by === "page") host.slide(now.x, true);
		} else if (y >= SLOP) {
			host.scrolled();
		}
	}

	private end() {
		if (this.now?.by === "page") this.host.slideEnd();
		this.now = null;
	}
}
