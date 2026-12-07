import { describe, expect, it } from "vitest";
import { csvCell } from "./csv";

describe("csvCell", () => {
  it.each([
    ["=SUM(A1:A9)", "equals"],
    ["+1+1", "plus"],
    ["-2+3", "minus"],
    ["@SUM(1)", "at sign"],
    ["\t=HYPERLINK(\"x\")", "leading TAB"],
    ["\r=cmd|' /C calc'!A0", "leading CR"],
    ["\n=1+1", "leading newline"],
    ["  =1+1", "leading spaces"],
    [" \t +1", "spaces then TAB then plus"],
  ])("prefixes %j (%s)", (input) => {
    expect(csvCell(input)).toBe(`"'${input.replace(/"/g, '""')}"`);
  });

  it("leaves ordinary text and numbers alone", () => {
    expect(csvCell("Rosa Quill")).toBe('"Rosa Quill"');
    expect(csvCell("12 Rizal Street = home")).toBe('"12 Rizal Street = home"');
    expect(csvCell(1500)).toBe('"1500"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
  });

  it("doubles quotes", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
});
