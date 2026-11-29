import { describe, expect, it } from "vitest";
import { errorMessage } from "./api";
import {
  decisionLine,
  formatBytes,
  formatDuration,
  formatShare,
  formatUserCode,
  headerNote,
  plural,
  profileLines,
  readDays,
  readNumber,
  readWhole,
  safeNextPath,
  timeAgo,
} from "./format";

describe("headerNote", () => {
  it("says where the column names came from when the person chose the header row", () => {
    expect(headerNote({ sheet: null })).toBeNull();
    expect(headerNote({ sheet: null, header: { row: 1 } })).toBeNull();
    expect(headerNote({ sheet: null, header: { row: 3 } })).toBe("Column names from row 3.");
    expect(headerNote({ sheet: null, header: { none: true } })).toBe(
      "No column names in the file; named by position.",
    );
    expect(headerNote({ sheet: "Codes", header: { none: true } })).toBe(
      "No column names on the sheet; named by position.",
    );
  });
});

describe("plural", () => {
  it("groups thousands and agrees with the count", () => {
    expect(plural(1, "row")).toBe("1 row");
    expect(plural(0, "row")).toBe("0 rows");
    expect(plural(37702, "row")).toBe("37,702 rows");
  });
});

describe("formatShare", () => {
  it("never rounds a small share to zero or a large one to all", () => {
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(0.0004)).toBe("under 1%");
    expect(formatShare(0.333)).toBe("33%");
    expect(formatShare(0.9996)).toBe("over 99%");
    expect(formatShare(1)).toBe("100%");
  });
});

describe("formatDuration", () => {
  it("says how long in words a person reads at a glance", () => {
    expect(formatDuration(0.04)).toBe("under a second");
    expect(formatDuration(1)).toBe("1 second");
    expect(formatDuration(2.44)).toBe("2.4 seconds");
    expect(formatDuration(59.96)).toBe("1 minute");
    expect(formatDuration(60)).toBe("1 minute");
    expect(formatDuration(185.2)).toBe("3 minutes 5 seconds");
  });
});

describe("formatBytes", () => {
  it("says a size on disk in the unit that keeps it short", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(999)).toBe("999 bytes");
    expect(formatBytes(1000)).toBe("1 KB");
    expect(formatBytes(999_600)).toBe("1 MB");
    expect(formatBytes(3_240_000)).toBe("3.2 MB");
    expect(formatBytes(14_400_000_000)).toBe("14 GB");
    expect(formatBytes(2_000_000_000_000_000)).toBe("2,000 TB");
  });
});

describe("profileLines", () => {
  const base = { name: "firm_id", nullRate: 0, distinctCount: 3, uniqueRate: 1 };

  it("describes shape, emptiness, and uniqueness", () => {
    expect(
      profileLines({ ...base, type: "text", shape: "6 digits, some with leading zeros" }),
    ).toEqual(["6 digits, some with leading zeros.", "0% empty.", "Every value is different."]);
  });

  it("counts different values when they repeat", () => {
    expect(
      profileLines({
        ...base,
        type: "integer",
        shape: "whole numbers, 4 digits",
        nullRate: 0.25,
        distinctCount: 21,
        uniqueRate: 0.01,
      }),
    ).toEqual(["Whole numbers, 4 digits.", "25% empty.", "21 different values."]);
  });

  it("says so when a column is empty", () => {
    expect(profileLines({ ...base, type: "empty", shape: "no values", nullRate: 1 })).toEqual([
      "Every cell in this column is empty.",
    ]);
  });
});

describe("timeAgo", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

  it("reads naturally at every scale", () => {
    expect(timeAgo(ago(5), now)).toBe("just now");
    expect(timeAgo(ago(60), now)).toBe("1 minute ago");
    expect(timeAgo(ago(60 * 12), now)).toBe("12 minutes ago");
    expect(timeAgo(ago(3600 * 3), now)).toBe("3 hours ago");
    expect(timeAgo(ago(86400 * 2), now)).toBe("2 days ago");
    expect(timeAgo(ago(86400 * 65), now)).toBe("2 months ago");
    expect(timeAgo(ago(86400 * 800), now)).toBe("2 years ago");
  });

  it("treats a moment in the future as now", () => {
    expect(timeAgo(ago(-30), now)).toBe("just now");
  });
});

describe("formatUserCode", () => {
  it("splits a code into two groups", () => {
    expect(formatUserCode("abcd1234")).toBe("ABCD-1234");
    expect(formatUserCode("ABCD-1234")).toBe("ABCD-1234");
    expect(formatUserCode("abc")).toBe("ABC");
  });
});

describe("safeNextPath", () => {
  it("only allows paths inside the app", () => {
    expect(safeNextPath("/device/?user_code=ABCD1234")).toBe("/device/?user_code=ABCD1234");
    expect(safeNextPath(null)).toBe("/canvases/");
    expect(safeNextPath("https://evil.example")).toBe("/canvases/");
    expect(safeNextPath("//evil.example")).toBe("/canvases/");
    expect(safeNextPath("/.//evil.example")).toBe("/canvases/");
    expect(safeNextPath("/./../\\evil.example")).toBe("/canvases/");
    expect(safeNextPath("/\\evil.example")).toBe("/canvases/");
    expect(safeNextPath("javascript:alert(1)")).toBe("/canvases/");
  });

  it("refuses an address a browser reads as another site once it drops tabs and newlines", () => {
    expect(safeNextPath("/\t/evil.example")).toBe("/canvases/");
    expect(safeNextPath("/\n/evil.example")).toBe("/canvases/");
    expect(safeNextPath("/\r/evil.example")).toBe("/canvases/");
    expect(safeNextPath("\t//evil.example")).toBe("/canvases/");
  });

  it("keeps the query and the fragment of a path inside the app", () => {
    expect(safeNextPath("/project/?id=p1#card")).toBe("/project/?id=p1#card");
  });
});

describe("errorMessage", () => {
  it("prefers the most specific sentence", () => {
    expect(errorMessage({ error: "bad", error_description: "The code has expired." }, 400)).toBe(
      "The code has expired.",
    );
    expect(errorMessage({ message: "Invalid email or password" }, 401)).toBe(
      "Invalid email or password",
    );
    expect(errorMessage(null, 500)).toBe("Something went wrong (500).");
  });
});

describe("reading a number field", () => {
  it("does not take an empty or blank field for zero", () => {
    expect(readNumber("")).toBeNull();
    expect(readNumber("  ")).toBeNull();
    expect(readWhole("")).toBeNull();
    expect(readNumber("0")).toBe(0);
    expect(readWhole("0")).toBe(0);
  });

  it("reads numbers, and whole numbers only as whole", () => {
    expect(readNumber("12.5")).toBe(12.5);
    expect(readWhole("12.5")).toBeNull();
    expect(readWhole("-3")).toBe(-3);
    expect(readNumber("abc")).toBeNull();
    expect(readNumber("Infinity")).toBeNull();
  });
});

describe("readDays", () => {
  it("reads a whole number of 0 or more, and nothing else", () => {
    expect(readDays("")).toBeNull();
    expect(readDays(" ")).toBeNull();
    expect(readDays("7")).toBe(7);
    expect(readDays("0")).toBe(0);
    expect(readDays("-4")).toBeNull();
    expect(readDays("2.5")).toBeNull();
  });
});

describe("decisionLine", () => {
  it("counts a name match's rows by where each decision came from", () => {
    expect(
      decisionLine({ exact: 3, cleaned: 1200, identifier: 0, reviewed: 0, fuzzy: 0, none: 1 }),
    ).toBe("Decided: 3 with equal names, 1,200 equal after cleaning, 1 with no match.");
    expect(
      decisionLine({ exact: 0, cleaned: 0, identifier: 2, reviewed: 0, fuzzy: 0, none: 0 }),
    ).toBe(
      "Decided: 0 with equal names, 0 equal after cleaning, 2 by an identifier alone, 0 with no match.",
    );
    expect(
      decisionLine({ exact: 1, cleaned: 0, identifier: 0, reviewed: 4, fuzzy: 0, none: 2 }),
    ).toBe(
      "Decided: 1 with equal names, 0 equal after cleaning, 4 by a reviewed pair, 2 with no match.",
    );
    expect(
      decisionLine({ exact: 1, cleaned: 2, identifier: 0, reviewed: 0, fuzzy: 5, none: 2 }),
    ).toBe(
      "Decided: 1 with equal names, 2 equal after cleaning, 5 by the closest name, 2 with no match.",
    );
    expect(
      decisionLine({ exact: 1, cleaned: 0, identifier: 0, reviewed: 0, fuzzy: 2, ai: 7, none: 1 }),
    ).toBe(
      "Decided: 1 with equal names, 0 equal after cleaning, 2 by the closest name, 7 by the AI, 1 with no match.",
    );
  });
});
