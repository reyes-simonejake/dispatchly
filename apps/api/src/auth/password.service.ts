import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";

/**
 * argon2id password checks. `verify` reads the parameters out of the stored hash, so rehashing with stronger
 * parameters later needs no code change here.
 *
 * Timing: a login for an account that does not exist must cost the same as one with a wrong password, or the
 * response time tells an attacker which emails are registered. `verifyOrDecoy` always runs one real verification.
 */
@Injectable()
export class PasswordService {
  private decoy: Promise<string> | null = null;

  /** True only for a well-formed argon2 hash that matches. A malformed or unusable hash is simply false, never an error. */
  async verify(storedHash: string, password: string): Promise<boolean> {
    if (!storedHash.startsWith("$argon2")) return false;
    try {
      return await verify(storedHash, password);
    } catch {
      return false;
    }
  }

  /** Verifies against `storedHash`, or against a throwaway hash when there is none, and returns false in that case. */
  async verifyOrDecoy(storedHash: string | null, password: string): Promise<boolean> {
    if (storedHash !== null && storedHash.startsWith("$argon2")) return this.verify(storedHash, password);
    this.decoy ??= hash(randomBytes(18).toString("base64url"));
    await this.verify(await this.decoy, password);
    return false;
  }
}
