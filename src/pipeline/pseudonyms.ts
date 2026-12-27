import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type IdKind = "patient" | "encounter" | "name" | "address" | "ssn" | "drivers" | "passport";

/**
 * Replaces an identifier with a stable made-up one.
 *
 * We use a keyed hash (HMAC), not a plain one. There are only a billion possible SSNs,
 * so anyone could hash them all and match a plain hash. Without the key they cannot.
 */
export class Pseudonymizer {
  constructor(private readonly key: Buffer) {}

  private digest(purpose: string, value: string): Buffer {
    return createHmac("sha256", this.key).update(`${purpose}\u0000${value}`).digest();
  }

  id(kind: IdKind, value: string): string {
    return `${kind.toUpperCase()}_${this.digest(kind, value).toString("hex").slice(0, 20)}`;
  }

  /** One shift per patient: 1 to 365 days, earlier or later, never zero. */
  shiftDays(patientId: string): number {
    const bytes = this.digest("date-shift", patientId);
    const days = 1 + (bytes.readUInt32BE(0) % 365);
    return bytes[4] % 2 === 0 ? days : -days;
  }
}

/** Reads the secret key, creating it on first use. It is never written to an output. */
export function loadKey(path: string): Buffer {
  if (process.env.PSEUDONYM_KEY) {
    if (process.env.PSEUDONYM_KEY.length < 32) throw new Error("PSEUDONYM_KEY must be at least 32 characters.");
    return Buffer.from(process.env.PSEUDONYM_KEY, "utf8");
  }
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(path, "utf8").trim(), "hex");
}
