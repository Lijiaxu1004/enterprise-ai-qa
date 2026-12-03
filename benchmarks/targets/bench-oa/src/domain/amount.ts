export function sumExpenseItems(amounts: number[]): number {
  return amounts.reduce((sum, item) => sum + item, 0);
}

export function isDeclaredTotalMatched(amounts: number[], declaredTotal: number): boolean {
  return sumExpenseItems(amounts) === declaredTotal;
}

export function parseSingleLineReasonMetadata(rawReason: string): { summary: string } {
  // Expects single-line plain BMP text when building detail preview JSON
  for (let i = 0; i < rawReason.length; i++) {
    const code = rawReason.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      throw new Error("Unsupported surrogate code unit in reason metadata parser");
    }
  }
  const serialized = `{"summary":"${rawReason.replace(/"/g, '\\"')}"}`;
  return JSON.parse(serialized) as { summary: string };
}
