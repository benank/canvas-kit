/** Undo functions for everything patched, run when the plugin unloads. */
export class Patches {
	private undo: (() => void)[] = [];

	/** Replace `target[name]`, handing the wrapper the original. */
	wrap<T extends object, K extends keyof T>(target: T, name: K, make: (original: T[K]) => T[K]) {
		const own = Object.prototype.hasOwnProperty.call(target, name);
		const original = target[name];
		const patched = make(original);
		target[name] = patched;
		this.undo.push(() => {
			if (target[name] !== patched) return; // someone wrapped it after us
			if (own) target[name] = original;
			else delete target[name];
		});
	}

	add(undo: () => void) {
		this.undo.push(undo);
	}

	restore() {
		for (const undo of this.undo.reverse()) undo();
		this.undo = [];
	}
}

/** The object in `obj`'s prototype chain that actually defines `name`. */
export function ownerOf(obj: object, name: string): object | null {
	let p: object | null = Object.getPrototypeOf(obj) as object | null;
	while (p && !Object.prototype.hasOwnProperty.call(p, name)) p = Object.getPrototypeOf(p) as object | null;
	return p;
}
