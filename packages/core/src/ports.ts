import type { Effect } from "effect";
import { Context } from "effect";

import type { MeteredSnapshotPolicyError, QuotaFailure } from "./errors.js";
import type {
  MeteredSnapshotResponse,
  T3QuotaResponse,
  VeniceSnapshot,
} from "./schema.js";

export interface VeniceClientService {
  readonly fetchSnapshot: Effect.Effect<VeniceSnapshot, QuotaFailure>;
}

export class VeniceClient extends Context.Service<
  VeniceClient,
  VeniceClientService
>()("@t3-usage-venice/core/ports/VeniceClient") {}

export interface QuotaCacheService {
  readonly getMeteredSnapshot: Effect.Effect<
    MeteredSnapshotResponse,
    QuotaFailure | MeteredSnapshotPolicyError
  >;
  readonly getQuota: Effect.Effect<T3QuotaResponse, QuotaFailure>;
}

export class QuotaCache extends Context.Service<
  QuotaCache,
  QuotaCacheService
>()("@t3-usage-venice/core/ports/QuotaCache") {}
