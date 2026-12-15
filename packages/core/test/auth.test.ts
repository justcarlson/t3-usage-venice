import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Digest } from "effect/crypto";

import { extractBearerToken, verifyBearerToken } from "../src/index.js";

describe("verifyBearerToken", () => {
  it.effect("allows requests when no expected token is configured", () =>
    Effect.gen(function* testUnprotected() {
      expect(yield* verifyBearerToken()).toBe(true);
      expect(yield* verifyBearerToken("Bearer anything", "")).toBe(true);
    }).pipe(Effect.provide(Digest.layerWebCrypto))
  );

  it.effect(
    "accepts matching bearer token and rejects invalid credentials",
    () =>
      Effect.gen(function* testProtected() {
        const secret = "test-quota-token-9f8e7d6c";

        expect(yield* verifyBearerToken(`Bearer ${secret}`, secret)).toBe(true);
        expect(yield* verifyBearerToken(`bearer ${secret}`, secret)).toBe(true);
        expect(yield* verifyBearerToken(undefined, secret)).toBe(false);
        expect(yield* verifyBearerToken(`Basic ${secret}`, secret)).toBe(false);
        expect(yield* verifyBearerToken("Bearer wrong-token", secret)).toBe(
          false
        );
        expect(yield* verifyBearerToken(`Bearer ${secret}x`, secret)).toBe(
          false
        );
        expect(yield* verifyBearerToken("Bearer ", secret)).toBe(false);
      }).pipe(Effect.provide(Digest.layerWebCrypto))
  );

  it("extracts trimmed bearer tokens only", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("Basic abc123")).toBeUndefined();
    expect(extractBearerToken("Bearer   ")).toBeUndefined();
  });
});
