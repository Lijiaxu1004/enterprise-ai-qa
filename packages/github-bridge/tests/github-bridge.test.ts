import { describe, expect, it } from "vitest";
import { parseAiQaSlashCommand } from "../src/index.js";

describe("@ai-qa/github-bridge slash parser", () => {
  it("parses run, resume, ignore, and stop commands accurately", () => {
    expect(
      parseAiQaSlashCommand("/ai-qa run --mode=L3 --personas=impatient,novice,pm")
    ).toEqual({
      kind: "run",
      mode: "L3",
      personas: ["impatient-mobile-user", "novice-user", "picky-pm"]
    });

    expect(
      parseAiQaSlashCommand('/ai-qa resume --hint="请优先检查表单状态重置逻辑"')
    ).toEqual({
      kind: "resume",
      hint: "请优先检查表单状态重置逻辑"
    });

    expect(
      parseAiQaSlashCommand('/ai-qa ignore #BUG-02 --reason="财务合规强制双确认"')
    ).toEqual({
      kind: "ignore",
      findingId: "BUG-02",
      reason: "财务合规强制双确认"
    });

    expect(parseAiQaSlashCommand("LGTM\n/ai-qa stop")).toEqual({ kind: "stop" });
    expect(parseAiQaSlashCommand("普通代码审查评论")).toBeNull();
  });
});
