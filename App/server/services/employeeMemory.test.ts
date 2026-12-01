import assert from "node:assert/strict";
import { test } from "node:test";

import { EmployeeMemory } from "../db/entities/EmployeeMemory.js";
import { renderMemoryBlock } from "./employeeMemory.js";

function item(index: number, bodyChars: number): EmployeeMemory {
  return Object.assign(new EmployeeMemory(), {
    id: `memory-${index}`,
    employeeId: "employee",
    title: `Fact ${index}`,
    body: "x".repeat(bodyChars),
    authorUserId: null,
  });
}

test("the omitted count is the items left out, not the lines written", () => {
  // Each item renders to ~2,016 bytes, so four fit under the 8 KiB cap.
  const items = Array.from({ length: 10 }, (_, index) => item(index, 2_000));
  const block = renderMemoryBlock(items);
  const rendered = (block.match(/^- \*\*Fact \d+\*\*$/gm) ?? []).length;
  assert.equal(rendered, 4);
  assert.match(block, new RegExp(`…${10 - rendered} more memory items omitted`));
});

test("nothing is said to be omitted when everything fits", () => {
  const block = renderMemoryBlock([item(1, 10), item(2, 10)]);
  assert.doesNotMatch(block, /omitted/);
  assert.equal(renderMemoryBlock([]), "");
});
