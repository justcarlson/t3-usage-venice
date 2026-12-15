import { Effect } from "effect";
import { Digest } from "effect/crypto";

const textEncoder = new TextEncoder();

const constantTimeEqualBytes = (
  left: Uint8Array,
  right: Uint8Array
): boolean => {
  if (left.length !== right.length) {
    return false;
  }

  let diff = 0;

  for (let index = 0; index < left.length; index += 1) {
    // oxlint-disable-next-line eslint/no-bitwise -- constant-time byte XOR prevents timing side channels.
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }

  return diff === 0;
};

export const extractBearerToken = (
  authorizationHeader?: string
): string | undefined => {
  if (authorizationHeader === undefined) {
    return undefined;
  }

  const trimmed = authorizationHeader.trim();

  if (trimmed.length < 8) {
    return undefined;
  }

  const prefix = trimmed.slice(0, 7).toLowerCase();

  if (prefix !== "bearer ") {
    return undefined;
  }

  const token = trimmed.slice(7).trim();

  return token.length > 0 ? token : undefined;
};

export const verifyBearerToken = Effect.fn("auth.verifyBearerToken")(
  function* verifyToken(authorizationHeader?: string, expectedToken?: string) {
    if (expectedToken === undefined || expectedToken.length === 0) {
      return true;
    }

    const candidate = extractBearerToken(authorizationHeader);

    if (candidate === undefined) {
      return false;
    }

    const digest = yield* Digest.Digest;
    const [candidateDigest, expectedDigest] = yield* Effect.all([
      digest.digest(Digest.sha256, textEncoder.encode(candidate)),
      digest.digest(Digest.sha256, textEncoder.encode(expectedToken)),
    ]).pipe(Effect.orDie);

    return constantTimeEqualBytes(candidateDigest, expectedDigest);
  }
);
