import { App, Modal, Notice, Platform, Setting } from "obsidian";
import { BUILD } from "build-stamp";

const MAX_EVENTS = 30_000;

const STEPS = [
	"Write a few words with your hand resting on the glass, like normal.",
	"Rest your palm first, wait a second, then draw a line. Do it three times.",
	"Hover the Pencil just above the glass, then squeeze it and double-tap it.",
	"Pinch and drag with two fingers.",
	"Tap both name boxes with the Pencil, then with a finger.",
];

type Row = (string | number)[];

/**
 * Records what this iPad reports for Pencil, palm, hover and keyboard input. The
 * result is saved beside the plugin, so it syncs back to the machine building it.
 */
export class InputTestModal extends Modal {
	private rows: Row[] = [];
	private t0 = performance.now();
	private abort = new AbortController();

	constructor(app: App, private dir: string) {
		super(app);
	}

	onOpen() {
		this.titleEl.setText("Pencil and palm test");
		this.modalEl.addClass("ck-test-modal");
		const list = this.contentEl.createEl("ol", { cls: "ck-test-steps" });
		for (const step of STEPS) list.createEl("li", { text: step });

		const pad = this.contentEl.createDiv({ cls: "ck-test-pad" });
		const status = this.contentEl.createDiv({ cls: "ck-test-status", text: "Waiting for input" });
		this.watchPad(pad, status);

		const names = this.contentEl.createDiv({ cls: "ck-test-names" });
		this.watchName(names.createEl("input", { type: "text", value: "Shot 1", attr: { "aria-label": "Name box 1" } }), "input");
		const label = names.createDiv({ cls: "ck-test-label", text: "Shot 2" });
		label.addEventListener("click", () => {
			label.setAttr("contenteditable", "true");
			label.focus();
		});
		this.watchName(label, "label");

		new Setting(this.contentEl).addButton((b) =>
			b.setButtonText("Save results").setCta().onClick(() => void this.save())
		);
	}

	onClose() {
		this.abort.abort();
		this.contentEl.empty();
	}

	private log(...row: Row) {
		if (this.rows.length < MAX_EVENTS) this.rows.push([Math.round(performance.now() - this.t0), ...row]);
	}

	private watchPad(pad: HTMLElement, status: HTMLElement) {
		const signal = this.abort.signal;
		const canvas = pad.createEl("canvas");
		const ctx = canvas.getContext("2d")!;
		const fit = () => {
			const dpr = window.devicePixelRatio || 1;
			canvas.width = pad.clientWidth * dpr;
			canvas.height = pad.clientHeight * dpr;
			ctx.scale(dpr, dpr);
			ctx.lineCap = "round";
		};
		window.requestAnimationFrame(fit);

		const seen = { pen: 0, touch: 0, hover: 0, maxCoalesced: 0, maxPressure: 0 };
		const show = () =>
			status.setText(
				`Pencil ${seen.pen} · touches ${seen.touch} · hover ${seen.hover} · ` +
					`samples per event ${seen.maxCoalesced} · max pressure ${seen.maxPressure.toFixed(2)}`
			);
		const r = (n: number | undefined, d = 2) => (typeof n === "number" ? +n.toFixed(d) : -1);
		const last = new Map<number, { x: number; y: number }>();

		const onPointer = (e: PointerEvent) => {
			const box = pad.getBoundingClientRect();
			const hovering = e.pointerType === "pen" && e.buttons === 0 && e.type === "pointermove";
			const coalesced = e.getCoalescedEvents?.() ?? [];
			const predicted = (e as { getPredictedEvents?: () => PointerEvent[] }).getPredictedEvents?.() ?? [];
			const angles = e as unknown as { altitudeAngle?: number; azimuthAngle?: number };
			this.log(
				e.type, e.pointerType, e.pointerId, e.isPrimary ? 1 : 0, e.button, e.buttons,
				r(e.clientX - box.left, 1), r(e.clientY - box.top, 1), r(e.pressure), r(e.width, 1), r(e.height, 1),
				r(angles.altitudeAngle), r(angles.azimuthAngle), r(e.twist, 0), coalesced.length, predicted.length
			);
			if (e.type === "pointerdown") {
				if (e.pointerType === "pen") seen.pen++;
				else seen.touch++;
			}
			if (hovering) seen.hover++;
			seen.maxCoalesced = Math.max(seen.maxCoalesced, coalesced.length);
			if (e.pointerType === "pen") seen.maxPressure = Math.max(seen.maxPressure, e.pressure);
			show();

			const at = { x: e.clientX - box.left, y: e.clientY - box.top };
			if (e.pointerType === "pen" && e.buttons) {
				const from = last.get(e.pointerId) ?? at;
				ctx.strokeStyle = getComputedStyle(pad).color;
				ctx.lineWidth = 1 + e.pressure * 8;
				ctx.beginPath();
				ctx.moveTo(from.x, from.y);
				ctx.lineTo(at.x, at.y);
				ctx.stroke();
				last.set(e.pointerId, at);
			} else {
				last.delete(e.pointerId);
			}
		};
		for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
			pad.addEventListener(type, onPointer, { signal });
		}

		const onTouch = (e: TouchEvent) => {
			e.preventDefault();
			const box = pad.getBoundingClientRect();
			for (const t of Array.from(e.changedTouches)) {
				const extra = t as unknown as { touchType?: string; altitudeAngle?: number };
				this.log(
					e.type, extra.touchType ?? "?", t.identifier, e.touches.length,
					r(t.clientX - box.left, 1), r(t.clientY - box.top, 1),
					r(t.radiusX, 1), r(t.radiusY, 1), r(t.force), r(extra.altitudeAngle)
				);
				if (extra.touchType !== "stylus" && e.type === "touchstart") {
					ctx.strokeStyle = "rgba(220, 60, 60, 0.7)";
					ctx.lineWidth = 1.5;
					ctx.beginPath();
					ctx.arc(t.clientX - box.left, t.clientY - box.top, Math.max(4, t.radiusX || 0), 0, Math.PI * 2);
					ctx.stroke();
				}
			}
		};
		for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
			pad.addEventListener(type, onTouch, { signal, passive: false });
		}

		// Would show whether a squeeze or double-tap reaches a web view as anything.
		for (const type of ["keydown", "contextmenu", "auxclick", "dblclick", "wheel", "gesturestart"]) {
			window.addEventListener(type, (e) => this.log("other", type, (e as KeyboardEvent).key ?? ""), {
				signal, capture: true,
			});
		}
	}

	private watchName(el: HTMLElement, name: string) {
		const signal = this.abort.signal;
		let pointer = "";
		el.addEventListener("pointerdown", (e) => { pointer = e.pointerType; }, { signal });
		for (const type of ["focus", "blur", "beforeinput"] as const) {
			el.addEventListener(type, () => this.log("name", name, type, pointer), { signal });
		}
		el.addEventListener("click", () => {
			for (const ms of [50, 400, 1000]) {
				window.setTimeout(() => {
					const view = window.visualViewport;
					const keyboard = (Platform as unknown as { mobileSoftKeyboardVisible?: boolean }).mobileSoftKeyboardVisible;
					this.log("keyboard", name, pointer, ms, Math.round(view?.height ?? 0), window.innerHeight, keyboard ? 1 : 0);
				}, ms);
			}
		}, { signal });
	}

	private async save() {
		const p = Platform as unknown as Record<string, unknown>;
		const platform: Record<string, unknown> = {};
		for (const k of ["isIosApp", "isTablet", "isPhone", "isMobile", "model", "osName", "osVersion", "version", "build", "hasPhysicalKeyboard"]) {
			platform[k] = p[k];
		}
		const report = {
			build: BUILD,
			platform,
			ua: navigator.userAgent,
			maxTouchPoints: navigator.maxTouchPoints,
			screen: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
			events: this.rows,
		};
		try {
			await this.app.vault.adapter.write(`${this.dir}/input-test.json`, JSON.stringify(report));
			new Notice(`Saved ${this.rows.length} events. They will sync to your Mac.`);
			this.close();
		} catch (err) {
			new Notice(`Could not save the results: ${String(err)}`, 0);
		}
	}
}
