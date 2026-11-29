import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  existingAccountEmail,
  LoggingMailer,
  resetPasswordEmail,
  verificationEmail,
} from "../src/mail";

const LINK = "https://crosswalk.example/reset-password/?token=abc&next=%2F";

describe("the emails", () => {
  it("each carry the link in a text part and an HTML part, and say to ignore them if unasked", () => {
    for (const email of [
      verificationEmail("ada@example.com", LINK),
      resetPasswordEmail("ada@example.com", LINK),
      existingAccountEmail("ada@example.com", LINK),
    ]) {
      expect(email.to).toBe("ada@example.com");
      expect(email.text).toContain(LINK);
      expect(email.text).toContain("ignore this email");
      expect(email.html).toContain(`href="${LINK.replaceAll("&", "&amp;")}"`);
      expect(email.html).toContain("ignore this email");
    }
    expect(resetPasswordEmail("ada@example.com", LINK).text).toContain("one hour");
  });
});

describe("LoggingMailer", () => {
  it("prints the email with its link, and adds it to the outbox when given one", async () => {
    const outbox = join(mkdtempSync(join(tmpdir(), "crosswalk-mail-")), "outbox.jsonl");
    const printed: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
      printed.push(line);
    });
    try {
      await new LoggingMailer(outbox).send(resetPasswordEmail("ada@example.com", LINK));
    } finally {
      log.mockRestore();
    }
    expect(printed.join("\n")).toContain(LINK);
    const saved = JSON.parse(readFileSync(outbox, "utf8").trim()) as { to: string; text: string };
    expect(saved.to).toBe("ada@example.com");
    expect(saved.text).toContain(LINK);
  });
});
