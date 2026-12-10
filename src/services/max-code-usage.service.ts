import { randomUUID } from "node:crypto";
import { maxAuthService } from "./max-auth.service.js";
import { ApiError } from "../middleware/errors.js";

export type MaxCodeUsageReservation = {
  authSubject: string;
  idempotencyKey: string;
};

/**
 * Reserve one Max Code request in MAX Auth before starting a coding response.
 * The stable key makes retries of this same backend operation idempotent.
 */
export async function reserveMaxCodeUsage(authSubject?: string): Promise<MaxCodeUsageReservation> {
  if (!authSubject) {
    throw new ApiError(403, "MAX_CODE_ACCOUNT_LINK_REQUIRED", "Link this MAX account to MAX Auth to verify Max Code access.");
  }
  const idempotencyKey = randomUUID();
  await maxAuthService.request(authSubject, "/max-code/usage/consume", {
    method: "POST",
    body: { idempotencyKey }
  });
  return { authSubject, idempotencyKey };
}

/** Release a reserved request only when MAX itself failed to complete the response. */
export async function releaseMaxCodeUsage(reservation: MaxCodeUsageReservation) {
  try {
    await maxAuthService.request(reservation.authSubject, "/max-code/usage/release", {
      method: "POST",
      body: { idempotencyKey: reservation.idempotencyKey }
    });
  } catch (error) {
    console.error("[max-code-usage] Failed to release request after a MAX system error", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message : "Unknown release error"
    });
  }
}
