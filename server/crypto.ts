// Server-side credentials: scrypt password hashes with a random salt, random session tokens stored as SHA-256 digests.
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Crypto } from "../src/auth/auth.ts";

const N = 16384;

export const nodeCrypto: Crypto = {
  hashPassword(password) {
    const salt = randomBytes(16);
    const hash = scryptSync(password, salt, 32, { N });
    return `scrypt$${N}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
  },
  verifyPassword(password, stored) {
    const [scheme, n, salt, hash] = stored.split("$");
    if (scheme !== "scrypt" || !n || !salt || !hash) return false;
    const expected = Buffer.from(hash, "base64url");
    const actual = scryptSync(password, Buffer.from(salt, "base64url"), expected.length, { N: Number(n) });
    return timingSafeEqual(actual, expected);
  },
  newToken: () => randomBytes(32).toString("base64url"),
  newId: () => `u-${randomUUID()}`,
  digest: (token) => createHash("sha256").update(token).digest("hex"),
};
