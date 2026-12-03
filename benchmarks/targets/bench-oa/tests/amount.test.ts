import { describe, expect, it } from "vitest";
import { isDeclaredTotalMatched, sumExpenseItems } from "../src/domain/amount.js";

describe("expense amount calculation", () => {
  it("sums standard expense items", () => {
    expect(sumExpenseItems([120, 80.5])).toBe(200.5);
    expect(isDeclaredTotalMatched([100, 50.25], 150.25)).toBe(true);
  });

  it("matches raw accumulator output for decimal pairs", () => {
    expect(sumExpenseItems([19.99, 0.02])).toBe(19.99 + 0.02);
  });
});
