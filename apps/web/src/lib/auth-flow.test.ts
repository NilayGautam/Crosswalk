import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  errorCode,
  explainAuthError,
  explainSendError,
  needsVerification,
  newPasswordProblem,
  resetLinkFailed,
  verifyEmailPath,
  verifyLinkProblem,
  withNext,
} from "./auth-flow";

describe("verifyEmailPath", () => {
  it("keeps where the person was going, such as the device page the command opened", () => {
    expect(verifyEmailPath("/device/?user_code=ABCD1234")).toBe(
      "/verify-email/?next=%2Fdevice%2F%3Fuser_code%3DABCD1234",
    );
    expect(verifyEmailPath("/canvases/")).toBe("/verify-email/");
  });
});

describe("withNext", () => {
  it("adds the next path only when it is not the usual one", () => {
    expect(withNext("/login/", "/canvases/")).toBe("/login/");
    expect(withNext("/login/", "/device/?user_code=A")).toBe(
      "/login/?next=%2Fdevice%2F%3Fuser_code%3DA",
    );
  });
});

describe("auth errors", () => {
  const unverified = new ApiError("Email not verified", 403, {
    code: "EMAIL_NOT_VERIFIED",
    message: "Email not verified",
  });

  it("reads the code of a refusal", () => {
    expect(errorCode(unverified)).toBe("EMAIL_NOT_VERIFIED");
    expect(errorCode(new ApiError("Nope", 400))).toBeNull();
    expect(errorCode(new Error("Nope"))).toBeNull();
    expect(needsVerification(unverified)).toBe(true);
    expect(needsVerification(new ApiError("Invalid email or password", 401))).toBe(false);
  });

  it("tells a used or expired reset link from a refused password", () => {
    expect(resetLinkFailed(new ApiError("Invalid token", 400, { code: "INVALID_TOKEN" }))).toBe(
      true,
    );
    expect(
      resetLinkFailed(new ApiError("Password too short", 400, { code: "PASSWORD_TOO_SHORT" })),
    ).toBe(false);
  });

  it("explains a log in and a sign up plainly", () => {
    expect(explainAuthError(new ApiError("Invalid email or password", 401), false)).toContain(
      "do not match",
    );
    expect(explainAuthError(new ApiError("User already exists", 422), true)).toContain(
      "already an account",
    );
    expect(explainAuthError(new ApiError("Too many requests", 429), false)).toContain(
      "Wait a minute",
    );
    expect(explainAuthError(new Error("boom"), true)).toBe("Something went wrong. Try again.");
  });

  it("explains a refused request for an email", () => {
    expect(explainSendError(new ApiError("Too many requests", 429))).toContain("Wait a minute");
    expect(explainSendError(new ApiError("Server", 500))).toBe(
      "The email could not be sent. Try again in a moment.",
    );
  });
});

describe("newPasswordProblem", () => {
  it("asks for 8 characters typed the same way twice", () => {
    expect(newPasswordProblem("short", "short")).toBe("Use at least 8 characters.");
    expect(newPasswordProblem("long enough", "long enougj")).toBe(
      "The two passwords do not match.",
    );
    expect(newPasswordProblem("long enough", "long enough")).toBeNull();
  });
});

describe("verifyLinkProblem", () => {
  it("says whether a confirmation link expired or does not work", () => {
    expect(verifyLinkProblem("TOKEN_EXPIRED")).toContain("expired");
    expect(verifyLinkProblem("INVALID_TOKEN")).toContain("does not work");
    expect(verifyLinkProblem("SOMETHING_ELSE")).toContain("does not work");
  });
});
