import { App, normalizePath, Notice, TAbstractFile, TFile, TFolder } from "obsidian";
import { Anchor, trackAnchors } from "./anchor";
import { anchorsOf, Mark, markToXml, mergeMarks, NOTE_INK_PREFIX, parseMarks, serializeMarks, settleSpan } from "./marks";

/** Wait this long after a change to the ink before writing it. */
const SAVE_MS = 1000;
/** Text edits only shift anchors, which can also be found again by their words. */
const SETTLE_MS = 6000;
const RETRY_MS = 10_000;
const UNDO_STEPS = 100;

export const plainText = (s: string) => s.replace(/\r\n?/g, "\n");

/** The ink of one open note, shared by every pane that shows it. */
export class NoteInk {
	marks: Mark[] = [];
	/** The note's text that all anchors currently refer to. */
	text = "";
	ready = false;
	/** Panes that show the note in the editor, whose text is always the latest. */
	editors = 0;
	private past: Mark[][] = [];
	private future: Mark[][] = [];
	/** The marks as the file has them, by id. */
	private base = new Map<string, Mark>();
	private inFile = "";
	private listeners = new Set<() => void>();
	private timer = 0;
	private dueAt = 0;
	private failed = false;

	constructor(private store: InkStore, readonly file: TFile) {}

	onChange(run: () => void): () => void {
		this.listeners.add(run);
		return () => this.listeners.delete(run);
	}

	private tell() {
		for (const run of this.listeners) run();
	}

	async load() {
		const { vault } = this.store.app;
		const text = plainText(await vault.cachedRead(this.file));
		const file = this.store.fileFor(this.file) ?? (await this.store.reconnect(this.file, text));
		const data = file ? await vault.read(file) : "";
		if (this.ready) return;
		this.ready = true;
		this.text = text;
		this.marks = parseMarks(data, text) ?? [];
		this.synced(data, this.marks);
		this.tell();
	}

	private synced(data: string, marks: Mark[]) {
		this.inFile = data;
		this.base = new Map(marks.map((m) => [m.id, m]));
	}

	// ---------- changing ----------

	/** One undo step. Marks are never changed in place, only replaced. */
	change(next: Mark[]) {
		if (!this.ready) return;
		this.past.push(this.marks);
		if (this.past.length > UNDO_STEPS) this.past.shift();
		this.future = [];
		this.set(next);
	}

	private set(next: Mark[]) {
		this.marks = next;
		this.saveSoon(SAVE_MS);
		this.tell();
	}

	get canUndo() {
		return this.past.length > 0;
	}

	get canRedo() {
		return this.future.length > 0;
	}

	undo(): boolean {
		return this.step(this.past, this.future);
	}

	redo(): boolean {
		return this.step(this.future, this.past);
	}

	private step(from: Mark[][], to: Mark[][]): boolean {
		const marks = from.pop();
		if (!marks) return false;
		to.push(this.marks);
		this.set(marks);
		return true;
	}

	/** The note's text changed: move the ink along, undone ink included. */
	follow(text: string) {
		if (!this.ready || text === this.text) return;
		const marks = new Set([this.marks, ...this.past, ...this.future].flat());
		const anchors = new Set<Anchor>();
		for (const m of marks) for (const a of anchorsOf(m)) anchors.add(a);
		trackAnchors([...anchors], this.text, text);
		for (const m of marks) if (m.span) settleSpan(m.span, text);
		this.text = text;
		if (this.marks.length) this.saveSoon(SETTLE_MS);
		this.tell();
	}

	// ---------- the file ----------

	private saveSoon(ms: number) {
		const at = performance.now() + ms;
		if (this.timer && ms > SAVE_MS && this.dueAt < at && this.dueAt - performance.now() <= SAVE_MS) return;
		window.clearTimeout(this.timer);
		this.dueAt = at;
		this.timer = window.setTimeout(() => void this.save(), ms);
	}

	/** Write now if anything is waiting. */
	flush() {
		if (this.timer) void this.save();
	}

	private save(): Promise<void> {
		window.clearTimeout(this.timer);
		this.timer = 0;
		return this.store.inTurn(async () => {
			try {
				await this.write();
				this.failed = false;
			} catch (e) {
				console.error("Canvas Kit: couldn't save ink", e);
				if (!this.failed) new Notice(`Couldn't save the ink on "${this.file.basename}" yet. Trying again.`);
				this.failed = true;
				this.saveSoon(RETRY_MS);
			}
		});
	}

	/** What the file holds is only noted down once it has really been written. */
	private async write() {
		const { vault } = this.store.app;
		const path = this.store.pathFor(this.file.path);
		const file = vault.getFileByPath(path);
		let { marks } = this;
		if (!file) {
			if (!marks.length) return this.synced("", marks);
			const data = serializeMarks(marks, this.text);
			await this.store.makeFolder(path);
			await vault.create(path, data);
			return this.synced(data, marks);
		}
		let merged = false;
		const data = await vault.process(file, (there) => {
			if (there && !there.startsWith(NOTE_INK_PREFIX)) throw new Error(`${path} isn't an ink file`);
			// Another device may have drawn on this note since we last read it.
			if (there !== this.inFile) merged = this.takeIn(there);
			marks = this.marks;
			return serializeMarks(marks, this.text);
		});
		this.synced(data, marks);
		if (merged) this.tell();
		if (!this.marks.length) {
			await vault.delete(file);
			this.synced("", []);
		}
	}

	private takeIn(data: string): boolean {
		const theirs = data.trimEnd().endsWith("</svg>") ? parseMarks(data, this.text) : null;
		if (!theirs) return false; // not ink, or cut short by a sync that broke off
		this.marks = mergeMarks(this.base, this.marks, theirs);
		this.synced(data, theirs);
		this.past = [];
		this.future = [];
		return true;
	}

	/** The file changed on disk, because another device's version arrived. */
	async reload() {
		await this.store.inTurn(async () => {
			const file = this.store.fileFor(this.file);
			const data = file ? await this.store.app.vault.read(file) : serializeMarks([], "");
			if (!this.ready || data === this.inFile || (!file && !this.inFile)) return;
			// If the rest of it doesn't come either, what's shown here is written again.
			if (!this.takeIn(data)) return this.saveSoon(RETRY_MS);
			this.tell();
			if (this.marks.some((m) => this.base.get(m.id) !== m) || this.base.size > this.marks.length) this.saveSoon(SAVE_MS);
		});
	}
}

/**
 * Keeps each note's ink under the same path in the ink folder: "Ink/Folder/Note.svg"
 * for "Folder/Note.md". Folders that end up empty are left alone: on iPad, removing
 * one takes everything in it along, including files iCloud hasn't downloaded yet.
 */
export class InkStore {
	private open = new Map<TFile, { ink: NoteInk; users: number }>();
	private queue: Promise<void> = Promise.resolve();

	constructor(readonly app: App, private settings: { inkFolder: string }, private saveSettings: () => void) {}

	/** Register these for as long as the plugin is on. */
	events() {
		const { vault } = this.app;
		const changed = (f: TAbstractFile) => {
			if (!(f instanceof TFile) || f.extension !== "svg") return;
			for (const { ink } of this.open.values()) if (this.pathFor(ink.file.path) === f.path) void ink.reload();
		};
		return [
			vault.on("modify", changed), vault.on("create", changed), vault.on("delete", changed),
			vault.on("rename", (f, from) => this.onRename(f, from)),
		];
	}

	use(file: TFile): NoteInk {
		let entry = this.open.get(file);
		if (!entry) {
			entry = { ink: new NoteInk(this, file), users: 0 };
			this.open.set(file, entry);
			void entry.ink.load();
		}
		entry.users++;
		return entry.ink;
	}

	release(ink: NoteInk) {
		ink.flush();
		const entry = this.open.get(ink.file);
		if (entry && --entry.users === 0) this.open.delete(ink.file);
	}

	/** Leaving the app can stop it at any moment, so don't wait to write. */
	flush() {
		for (const { ink } of this.open.values()) ink.flush();
	}

	/** The ink may be in another folder now. */
	reload() {
		for (const { ink } of this.open.values()) void ink.reload();
	}

	/** File work happens one at a time, so a rename can't overtake a save. */
	inTurn(work: () => Promise<void>): Promise<void> {
		this.queue = this.queue.then(work).catch((e) => console.error("Canvas Kit: note ink", e));
		return this.queue;
	}

	pathFor(note: string): string {
		return normalizePath(`${this.settings.inkFolder}/${note.replace(/\.md$/, "")}.svg`);
	}

	fileFor(note: TFile): TFile | null {
		return this.app.vault.getFileByPath(this.pathFor(note.path));
	}

	async makeFolder(path: string) {
		const { vault } = this.app;
		const folders = path.split("/").slice(0, -1);
		for (let i = 1; i <= folders.length; i++) {
			const folder = folders.slice(0, i).join("/");
			if (!vault.getFolderByPath(folder)) await vault.createFolder(folder).catch(() => undefined); // synced in meanwhile
		}
	}

	private onRename(f: TAbstractFile, from: string) {
		if (f instanceof TFolder && from === this.settings.inkFolder) {
			this.settings.inkFolder = f.path;
			this.saveSettings();
		}
		if (!(f instanceof TFile) || f.extension !== "md") return;
		const old = this.pathFor(from);
		if (!this.app.vault.getFileByPath(old)) return;
		void this.inTurn(async () => {
			const { vault } = this.app;
			const file = vault.getFileByPath(old);
			const path = this.pathFor(f.path);
			if (!file || vault.getFileByPath(path)) return;
			await this.makeFolder(path);
			await vault.rename(file, path);
		});
	}

	/**
	 * Ink whose note was renamed or moved outside Obsidian: its file is still
	 * there, but no note has its path. It belongs here if its words do.
	 */
	async reconnect(note: TFile, text: string): Promise<TFile | null> {
		const { vault } = this.app;
		const root = vault.getFolderByPath(this.settings.inkFolder);
		if (!root || text.length < 40) return null;
		const lonely: TFile[] = [];
		const look = (folder: TFolder) => {
			for (const f of folder.children) {
				if (f instanceof TFolder) look(f);
				else if (f instanceof TFile && f.extension === "svg") {
					const owner = f.path.slice(root.path.length + 1).replace(/\.svg$/, ".md");
					if (!vault.getFileByPath(owner)) lonely.push(f);
				}
			}
		};
		look(root);
		for (const f of lonely) {
			const data = await vault.read(f);
			const held = (parseMarks(data, text) ?? []).filter((m) => m.span);
			const sure = held.filter((m) => {
				const quote = / data-start="[^"]{30,}"/.exec(markToXml(m, text))?.[0];
				return quote && data.includes(quote);
			});
			if (!sure.length || sure.length < held.length * 0.6) continue;
			const path = this.pathFor(note.path);
			if (vault.getFileByPath(path)) return null;
			await this.makeFolder(path);
			await vault.rename(f, path);
			return vault.getFileByPath(path);
		}
		return null;
	}
}
