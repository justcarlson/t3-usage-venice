import { defineContract, implement } from "@t3-usage-venice/capability";
import { Effect, Schema } from "effect";

import { QuotaFailureSchema } from "./errors.js";
import { QuotaCache } from "./ports.js";
import { T3QuotaResponseSchema } from "./schema.js";

export const fetchQuotaContract = defineContract("check", {
  annotations: {
    idempotent: true,
    openWorld: true,
    readOnly: true,
  },
  description: "Fetch Venice AI balances and emit T3 Code HTTP quota JSON.",
  failure: QuotaFailureSchema,
  input: Schema.Struct({}),
  output: T3QuotaResponseSchema,
});

export const fetchQuotaCapability = implement(
  fetchQuotaContract,
  Effect.fn("t3-usage-venice.check")(function* fetchQuotaCapability() {
    const cache = yield* QuotaCache;

    return yield* cache.getQuota;
  })
);
