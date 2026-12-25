import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { pencilWidth, Steady } = await load("src/dynamics.ts");
const WRITING = 1.05; // radians: how a Pencil is usually held

test("ordinary writing pressure uses the middle of the width range", () => {
	const light = pencilWidth(0.08, WRITING);
	const normal = pencilWidth(0.26, WRITING);
	const firm = pencilWidth(0.5, WRITING);
	assert.ok(light < 0.35, `light ${light}`);
	assert.ok(normal > 0.5 && normal < 0.7, `normal ${normal}`);
	assert.equal(firm, 1);
	assert.equal(pencilWidth(1, WRITING), 1, "pressing harder gets no wider");
});

test("laying the pencil flat widens it", () => {
	assert.ok(pencilWidth(0.26, 0.4) > 3 * pencilWidth(0.26, WRITING));
});

test("a steadied line moves forward and never doubles back", () => {
	const steady = new Steady(0.5);
	let last = -1;
	for (let i = 0; i <= 40; i++) {
		const { x } = steady.next({ x: i * 3, y: 0 }, i * 4);
		assert.ok(x >= last);
		last = x;
	}
});
