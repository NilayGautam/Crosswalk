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
  it("prints the email with its link, and posts it to the outbox when given one", async () => {
    const outbox = "http://127.0.0.1:8896/";
    const printed: string[] = [];
    const posted: { url: string; body: string }[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
      printed.push(line);
    });
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      posted.push({ url: String(url), body: String(init?.body) });
      return new Response(null, { status: 204 });
    });
    try {
      await new LoggingMailer(outbox).send(resetPasswordEmail("ada@example.com", LINK));
    } finally {
      log.mockRestore();
      sent.mockRestore();
    }
    expect(printed.join("\n")).toContain(LINK);
    expect(posted.map((post) => post.url)).toEqual([outbox]);
    const saved = JSON.parse(posted[0]?.body ?? "null") as { to: string; text: string };
    expect(saved.to).toBe("ada@example.com");
    expect(saved.text).toContain(LINK);
  });

  it("only prints, and calls nothing, without an outbox", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const sent = vi.spyOn(globalThis, "fetch");
    try {
      await new LoggingMailer().send(resetPasswordEmail("ada@example.com", LINK));
      expect(sent).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      sent.mockRestore();
    }
  });
});
