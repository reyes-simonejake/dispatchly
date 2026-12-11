import { describe, expect, it } from "vitest";
import { paginate } from "./paginate";

const items = Array.from({ length: 17 }, (_, i) => i + 1);

describe("paginate", () => {
  it("gives the rows and the range of a page", () => {
    expect(paginate(items, 1, 5)).toMatchObject({ rows: [6, 7, 8, 9, 10], from: 6, to: 10, total: 17, pageCount: 4, filler: [] });
  });

  it("pads a short last page so the height does not jump", () => {
    const last = paginate(items, 3, 5);
    expect(last.rows).toEqual([16, 17]);
    expect(last.filler).toHaveLength(3);
  });

  it("clamps when the list shrinks or the page number is nonsense", () => {
    expect(paginate(items.slice(0, 6), 3, 5)).toMatchObject({ pageIndex: 1, rows: [6] });
    expect(paginate(items, -2, 5).pageIndex).toBe(0);
    expect(paginate(items, Number.NaN, 5).pageIndex).toBe(0);
  });

  it("is one page, unpadded, when everything fits", () => {
    expect(paginate(items.slice(0, 3), 0, 5)).toMatchObject({ pageCount: 1, filler: [] });
    expect(paginate([], 0, 5)).toMatchObject({ from: 0, to: 0, pageCount: 1 });
  });
});
