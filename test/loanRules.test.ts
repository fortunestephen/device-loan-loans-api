import { describe, expect, it } from "vitest";
import { canMoveTo, countAvailability, dueDate } from "../src/lib/loanRules.js";
import { Loan } from "../src/lib/types.js";

describe("dueDate", () => {
  it("adds the loan length in days", () => {
    expect(dueDate(new Date("2026-12-31T15:30:00Z"), 2).toISOString()).toBe("2027-01-02T15:30:00.000Z");
  });
});

describe("countAvailability", () => {
  it("counts only available devices", () => {
    const devices = [
      { id: "1", modelId: "m", assetTag: "a", status: "available" as const },
      { id: "2", modelId: "m", assetTag: "b", status: "reserved" as const },
      { id: "3", modelId: "m", assetTag: "c", status: "onLoan" as const },
    ];
    expect(countAvailability("m", devices)).toEqual({ modelId: "m", available: 1, total: 3 });
  });

  it("handles a model with no devices", () => {
    expect(countAvailability("m", [])).toEqual({ modelId: "m", available: 0, total: 0 });
  });
});

describe("canMoveTo", () => {
  const loan = (status: Loan["status"]) => ({ status }) as Loan;

  it("only collects reserved loans", () => {
    expect(canMoveTo(loan("reserved"), "collected")).toBe(true);
    expect(canMoveTo(loan("collected"), "collected")).toBe(false);
  });

  it("only returns collected loans", () => {
    expect(canMoveTo(loan("collected"), "returned")).toBe(true);
    expect(canMoveTo(loan("reserved"), "returned")).toBe(false);
    expect(canMoveTo(loan("returned"), "returned")).toBe(false);
  });
});
