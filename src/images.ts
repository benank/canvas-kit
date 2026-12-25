import { App, Notice, TFile } from "obsidian";
import { CanvasLike, Rect } from "./canvas";
import { frameAt, isGroup } from "./drawing";
import { beforeChange } from "./history";

/** Let the user pick photos or files, copy them into the vault and place them. */
export function importImages(app: App, canvas: CanvasLike, canvasFile: TFile | null) {
	const input = createEl("input", { type: "file", attr: { accept: "image/*", multiple: "true" } });
	input.addEventListener("change", () => {
		void (async () => {
			let offset = 0;
			for (const f of Array.from(input.files ?? [])) {
				try {
					const path = await app.fileManager.getAvailablePathForAttachment(f.name, canvasFile?.path);
					const file = await app.vault.createBinary(path, await f.arrayBuffer());
					placeImage(canvas, file, await sizeOf(f), offset++);
				} catch (err) {
					console.error("Canvas Kit: couldn't add image", err);
					new Notice(`Couldn't add ${f.name}.`);
				}
			}
		})();
	});
	input.click();
}

async function sizeOf(f: File): Promise<{ width: number; height: number }> {
	const url = URL.createObjectURL(f);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		return { width: img.naturalWidth || 4, height: img.naturalHeight || 3 };
	} catch {
		return { width: 4, height: 3 };
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** Into the selected frame, or the one in the middle of the view, filling as much
 *  of it as fits; with no frame there, at half the height of the view. */
function placeImage(canvas: CanvasLike, file: TFile, size: { width: number; height: number }, offset: number) {
	const [selected] = canvas.selection ?? [];
	const centre = canvas.posCenter!();
	const frame: Rect | undefined = isGroup(selected) ? selected : frameAt(canvas, centre);
	const room = canvas.wrapperEl.clientHeight / 2 / (canvas.scale || 1);
	const area = frame ?? { x: centre.x - room, y: centre.y - room / 2, width: room * 2, height: room };
	const fit = Math.min(area.width / size.width, area.height / size.height);
	const width = Math.round(size.width * fit);
	const height = Math.round(size.height * fit);
	const shift = offset * Math.min(width, height) * 0.08;
	beforeChange(canvas);
	canvas.createFileNode!({
		pos: {
			x: Math.round(area.x + (area.width - width) / 2 + shift), y: Math.round(area.y + (area.height - height) / 2 + shift),
		},
		size: { width, height }, file, save: true, focus: true,
	});
}
