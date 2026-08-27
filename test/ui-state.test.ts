import { describe, expect, it } from "vitest";
import { createGenerationGate, createSubmissionLock } from "../public/ui-state.js";

describe("generation gate", () => {
  it("rejects a stale response after a newer auth transition", () => {
    const gate = createGenerationGate();
    const firstStudent = gate.next();
    const secondStudent = gate.next();

    expect(gate.isCurrent(firstStudent)).toBe(false);
    expect(gate.isCurrent(secondStudent)).toBe(true);
  });
});

describe("submission lock", () => {
  it("allows only one upload for a form until it is released", () => {
    const lock = createSubmissionLock();
    const form = {};

    expect(lock.acquire(form)).toBe(true);
    expect(lock.acquire(form)).toBe(false);
    lock.release(form);
    expect(lock.acquire(form)).toBe(true);
  });
});
