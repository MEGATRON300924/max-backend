import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn()
}));

vi.mock("./max-auth.service.js", () => ({
  maxAuthService: { request: mocks.request }
}));

import { reserveMaxCodeUsage, releaseMaxCodeUsage } from "./max-code-usage.service.js";

describe("Max Code monthly usage bridge", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reserves one request through MAX Auth using a unique idempotency key", async () => {
    mocks.request.mockResolvedValue({ consumed: true });
    const reservation = await reserveMaxCodeUsage("auth-user-1");

    expect(reservation.authSubject).toBe("auth-user-1");
    expect(reservation.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(mocks.request).toHaveBeenCalledWith(
      "auth-user-1",
      "/max-code/usage/consume",
      expect.objectContaining({
        method: "POST",
        body: { idempotencyKey: reservation.idempotencyKey }
      })
    );
  });

  it("does not reserve usage when the MAX Auth identity is missing", async () => {
    await expect(reserveMaxCodeUsage(undefined)).rejects.toMatchObject({
      status: 403,
      code: "MAX_CODE_ACCOUNT_LINK_REQUIRED"
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("releases a reserved request after a MAX system failure", async () => {
    mocks.request.mockResolvedValue({ released: true });
    await releaseMaxCodeUsage({ authSubject: "auth-user-1", idempotencyKey: "request-key-123" });

    expect(mocks.request).toHaveBeenCalledWith(
      "auth-user-1",
      "/max-code/usage/release",
      {
        method: "POST",
        body: { idempotencyKey: "request-key-123" }
      }
    );
  });

  it("does not throw a second error if the refund request itself fails", async () => {
    mocks.request.mockRejectedValue(new Error("MAX Auth unavailable"));
    await expect(
      releaseMaxCodeUsage({ authSubject: "auth-user-1", idempotencyKey: "request-key-123" })
    ).resolves.toBeUndefined();
  });
});
