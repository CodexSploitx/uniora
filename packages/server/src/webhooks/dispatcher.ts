import { createHash } from "node:crypto";
import { MAX_ORGANIZATION_WEBHOOK_PENDING, WEBHOOK_FAIR_SHARE, endpointWants, signWebhook, webhookBackoffMs, webhookBody } from "@uniora/core";
import type { EventCatalogRepository, OutboxEvent, OutboxRepository, WebhookDelivery, WebhookEndpoint, WebhookStorage, WebhookUrlPolicy } from "@uniora/core";
import type { Logger } from "../logger.js";
import { sendWebhook } from "./send.js";
import type { SendWebhookInput, SendWebhookResult } from "./send.js";

export interface WebhookDispatcherOptions {
  /** The endpoints and their deliveries. */
  webhooks: WebhookStorage;
  /** The events to send: the outbox of your `UnioraStorage`. The dispatcher is its consumer (it completes what it fans out). */
  outbox: OutboxRepository;
  /** `allowInsecureHttp` / `allowPrivateNetworks` for development receivers. Never both on in production. */
  urlPolicy?: WebhookUrlPolicy;
  /**
   * Turns on the webhooks of ORGANIZATIONS (see `createOrganizationWebhookService`): an event that carries an `organizationId` and whose type
   * your application declared in its catalog is also sent to the endpoints of THAT organization that subscribed, and never to another's.
   * Events of UNIORA itself (`member.blocked`...) reach an organization only if you registered them in your catalog on purpose.
   */
  integrations?: {
    /** Your application's event catalog: `integrationStorage.events`. */
    catalog: Pick<EventCatalogRepository, "findByType">;
    /**
     * Which URLs an organization's endpoints may point to, checked again at every send. Defaults to the safe one (`https`, public hosts).
     * The `urlPolicy` above is the OPERATOR's and is never applied to an organization: a private network allowed for your own receivers
     * is not allowed to a customer.
     */
    urlPolicy?: WebhookUrlPolicy;
    /** Deliveries one endpoint may have waiting. Past it nothing more is queued for it and it is switched off (`too_many_pending`). Default 1000. */
    maxPendingPerEndpoint?: number;
    /** Deliveries of one endpoint handed out per claim, so a slow receiver does not take the whole batch. Default 5. */
    fairShare?: number;
  };
  /** What the `user-agent` of every delivery says. Default `uniora-webhooks/1`; make it your product's (`acme-webhooks/1`). */
  userAgent?: string;
  logger?: Logger;
  now?: () => Date;
  /** Deliveries in flight at once. Default 10, at most 50. */
  concurrency?: number;
  /** Deadline of one attempt. Default 10 s, at most 60 s. */
  timeoutMs?: number;
  /** Attempts before a delivery is parked as `dead`. Default 8 (about a day of retries). */
  maxAttempts?: number;
  /** Consecutive failed attempts that disable an endpoint. Default 50. */
  disableAfterFailures?: number;
  /** ...and the endpoint must also have gone this long without a delivery (a burst against a receiver that blinks does not switch a feed off). Default 60 minutes. */
  disableAfterMinutes?: number;
  /** How long to wait when there was nothing to do. Default 1000 ms. */
  pollIntervalMs?: number;
  /** Delivered rows older than this are deleted, from the deliveries and the outbox. Default 7 days. */
  retainDeliveredDays?: number;
  /** Replace the HTTP sender (tests). */
  send?: (input: SendWebhookInput) => Promise<SendWebhookResult>;
}

export interface TickResult {
  /** Outbox events turned into deliveries. */
  readonly fannedOut: number;
  readonly delivered: number;
  readonly failed: number;
}

export interface WebhookDispatcher {
  /** Starts the background loop. Idempotent. */
  start(): void;
  /** Stops it and waits for the attempts in flight. Idempotent. */
  stop(): Promise<void>;
  /** One round: turn pending outbox events into deliveries, then send what is due. For tests, cron-style workers and `runOnce` commands. */
  tick(): Promise<TickResult>;
  /** Sends a `webhook.test` event to ONE endpoint now, outside the queue, so an operator can check a receiver. Never retried. */
  sendTest(endpointId: string): Promise<SendWebhookResult | null>;
}

const DEFAULT_USER_AGENT = "uniora-webhooks/1";
const SAFE_HEADER_ID = /^[\x21-\x7e]{1,200}$/;
const HOUR_MS = 3_600_000;

function bounded(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) throw new RangeError(`webhooks.${name} must be an integer from ${min} to ${max}.`);
  return resolved;
}

export function createWebhookDispatcher(options: WebhookDispatcherOptions): WebhookDispatcher {
  const { webhooks, outbox } = options;
  const log: Logger = options.logger ?? (() => undefined);
  const now = options.now ?? (() => new Date());
  const send = options.send ?? sendWebhook;
  const concurrency = bounded("concurrency", options.concurrency, 10, 1, 50);
  const timeoutMs = bounded("timeoutMs", options.timeoutMs, 10_000, 1000, 60_000);
  const maxAttempts = bounded("maxAttempts", options.maxAttempts, 8, 1, 50);
  const disableAfter = bounded("disableAfterFailures", options.disableAfterFailures, 50, 1, 10_000);
  const disableAfterMs = bounded("disableAfterMinutes", options.disableAfterMinutes, 60, 0, 10_080) * 60_000;
  const pollIntervalMs = bounded("pollIntervalMs", options.pollIntervalMs, 1000, 10, 60_000);
  const retainMs = bounded("retainDeliveredDays", options.retainDeliveredDays, 7, 1, 365) * 24 * HOUR_MS;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  if (!/^[\x21-\x7e][\x20-\x7e]{0,99}$/.test(userAgent)) throw new RangeError("webhooks.userAgent must be 1 to 100 printable ASCII characters.");
  const integrations = options.integrations;
  const maxPending = bounded("integrations.maxPendingPerEndpoint", integrations?.maxPendingPerEndpoint, MAX_ORGANIZATION_WEBHOOK_PENDING, 1, 100_000);
  const fairShare = bounded("integrations.fairShare", integrations?.fairShare, WEBHOOK_FAIR_SHARE, 1, 100);
  /** What the application declared, remembered briefly: an event type registered or retired is noticed within a minute. */
  const declared = new Map<string, { known: boolean; until: number }>();
  const FAN_OUT_BATCH = 50;
  /** Events kept for an endpoint that switched itself off, waiting for the operator: more than this and they are not queued. */
  const MAX_QUEUED_FOR_PAUSED = 5000;
  const CLAIM_BATCH = Math.min(100, concurrency * 4);

  let running = false;
  let loop: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  let lastPrune = 0;

  async function fanOut(): Promise<number> {
    const events = await outbox.claim({ limit: FAN_OUT_BATCH, leaseSeconds: 60, now: now() });
    if (events.length === 0) return 0;
    // An endpoint the worker itself switched off keeps collecting events (up to a bound), so a feed is not lost while the operator looks into it.
    const all = await webhooks.endpoints.search({ limit: 200 });
    const open: WebhookEndpoint[] = [];
    for (const endpoint of all) {
      if (endpoint.status === "enabled") open.push(endpoint);
      else if (endpoint.disabledReason === "too_many_failures" && (await webhooks.deliveries.count({ endpointId: endpoint.id, status: "pending" })) < MAX_QUEUED_FOR_PAUSED) open.push(endpoint);
    }
    const done: string[] = [];
    for (const event of events) {
      try {
        await fanOutOne(event, open);
        done.push(event.id);
      } catch (error) {
        log({ level: "error", msg: "webhook fan-out failed", eventId: event.id, error });
        await outbox
          .fail(event.id, { error: "fan-out to webhook endpoints failed", retryAt: new Date(now().getTime() + webhookBackoffMs(event.attempts)), maxAttempts: 8 })
          .catch(() => undefined);
      }
    }
    // A crash between enqueueing and completing only repeats the fan-out, and the delivery ids make that harmless.
    if (done.length > 0) await outbox.complete(done, now());
    return done.length;
  }

  async function fanOutOne(event: OutboxEvent, endpoints: readonly WebhookEndpoint[]): Promise<void> {
    for (const endpoint of endpoints) {
      if (!endpointWants(endpoint, event)) continue;
      await webhooks.deliveries.enqueue({
        id: `${endpoint.id}:${event.id}`,
        endpointId: endpoint.id,
        eventId: event.id,
        eventType: event.type,
        organizationId: event.organizationId,
        eventCreatedAt: event.createdAt,
        payload: event.payload,
      });
    }
    if (integrations && event.organizationId !== undefined && (await isDeclared(event.type))) await fanOutToOrganization(event, event.organizationId);
  }

  async function isDeclared(type: string): Promise<boolean> {
    const cached = declared.get(type);
    if (cached && cached.until > now().getTime()) return cached.known;
    const known = (await integrations!.catalog.findByType(type)) !== null;
    if (declared.size >= 1000) declared.clear();
    declared.set(type, { known, until: now().getTime() + 60_000 });
    return known;
  }

  /** The endpoints of the event's organization, a page at a time: an organization is never assumed to have few. */
  async function fanOutToOrganization(event: OutboxEvent, organizationId: string): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const page = await webhooks.endpoints.listForEvent(organizationId, { limit: 100, ...(after !== undefined ? { after } : {}) });
      for (const endpoint of page) {
        if (!endpointWants(endpoint, event)) continue;
        // `limit` stops the count at the cap: the answer "at least the cap" costs a page of work however many wait.
        if ((await webhooks.deliveries.count({ endpointId: endpoint.id, status: "pending", limit: maxPending })) >= maxPending) {
          if (endpoint.status === "enabled") {
            await webhooks.endpoints.setStatus(endpoint.id, "disabled", { reason: "too_many_pending" });
            log({ level: "warn", msg: "webhook endpoint of an organization disabled: too many deliveries waiting", endpointId: endpoint.id, organizationId });
          }
          continue;
        }
        await webhooks.deliveries.enqueue({
          id: `${endpoint.id}:${event.id}`,
          endpointId: endpoint.id,
          eventId: event.id,
          eventType: event.type,
          organizationId,
          eventCreatedAt: event.createdAt,
          payload: event.payload,
        });
      }
      if (page.length < 100) return;
      after = page[page.length - 1]!.id;
    }
  }

  async function attempt(delivery: WebhookDelivery, endpoint: WebhookEndpoint): Promise<SendWebhookResult> {
    const secrets = await webhooks.endpoints.signingSecrets(endpoint.id, now());
    if (secrets.length === 0) return { ok: false, durationMs: 0, error: "the endpoint has no secret" };
    const body = webhookBody({ id: delivery.eventId, type: delivery.eventType, organizationId: delivery.organizationId, createdAt: delivery.eventCreatedAt, payload: delivery.payload });
    const timestamp = Math.floor(now().getTime() / 1000);
    // An event id is any text a host's own event chose; a header is not. The body still carries the real id, the header a stable stand-in.
    const headerId = SAFE_HEADER_ID.test(delivery.eventId) ? delivery.eventId : `evt_${createHash("sha256").update(delivery.eventId).digest("hex").slice(0, 32)}`;
    return send({
      url: endpoint.url,
      body,
      timeoutMs,
      // An organization's endpoint is checked against ITS policy, never the operator's.
      ...(endpoint.organizationId !== undefined ? { policy: integrations?.urlPolicy ?? {} } : options.urlPolicy ? { policy: options.urlPolicy } : {}),
      headers: {
        "content-type": "application/json",
        "user-agent": userAgent,
        "webhook-id": headerId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook(secrets, headerId, timestamp, body),
      },
    });
  }

  async function deliverOne(delivery: WebhookDelivery, endpoints: Map<string, WebhookEndpoint | null>): Promise<boolean> {
    // Read again for every delivery: an operator who disabled the endpoint or changed its URL meanwhile is obeyed by what is already claimed too.
    const endpoint = await webhooks.endpoints.findById(delivery.endpointId);
    endpoints.set(delivery.endpointId, endpoint);
    if (!endpoint) return false; // deleted while queued: its deliveries go with it
    if (endpoint.status !== "enabled") return false; // the claim expires and it waits for the endpoint to be enabled
    let result: SendWebhookResult;
    try {
      // Nothing that goes wrong in one attempt (a header the HTTP client refuses, a lookup that never answers) may stop the delivery from being failed and retried.
      result = await Promise.race([
        attempt(delivery, endpoint),
        new Promise<SendWebhookResult>((resolve) => setTimeout(() => resolve({ ok: false, durationMs: timeoutMs, error: `timeout after ${timeoutMs} ms` }), timeoutMs + 2000).unref()),
      ]);
    } catch {
      result = { ok: false, durationMs: 0, error: "the request could not be sent" };
    }
    if (result.ok) {
      await webhooks.deliveries.complete(delivery.id, { httpStatus: result.status ?? 200, durationMs: result.durationMs, at: now() });
      await webhooks.endpoints.recordAttempt(endpoint.id, { success: true, at: now() });
      return true;
    }
    const wait = result.retryAfterSeconds !== undefined ? result.retryAfterSeconds * 1000 : webhookBackoffMs(delivery.attempts);
    const state = await webhooks.deliveries.fail(delivery.id, {
      error: result.error ?? "failed",
      ...(result.status !== undefined ? { httpStatus: result.status } : {}),
      durationMs: result.durationMs,
      retryAt: new Date(now().getTime() + wait),
      maxAttempts,
    });
    // A receiver that asks us to slow down (429/503 with Retry-After) is not a receiver that is down: it does not count towards switching the feed off.
    const after = await webhooks.endpoints.recordAttempt(endpoint.id, { success: false, at: now(), ...(result.retryAfterSeconds === undefined ? { disableAfter, disableAfterMs } : {}) });
    // Hosts and ids only: the URL can carry a secret in its path, and the body is the organization's data.
    if (state === "dead") log({ level: "warn", msg: "webhook delivery gave up", endpointId: endpoint.id, eventId: delivery.eventId, attempts: delivery.attempts, error: result.error });
    if (after && after.status === "disabled" && endpoint.status === "enabled") log({ level: "warn", msg: "webhook endpoint disabled after repeated failures", endpointId: endpoint.id, consecutiveFailures: after.consecutiveFailures });
    endpoints.set(endpoint.id, after ?? endpoint);
    return false;
  }

  async function deliverDue(): Promise<{ delivered: number; failed: number }> {
    // The lease covers the slowest batch: every worker may run `CLAIM_BATCH / concurrency` attempts one after the other.
    const lease = Math.min(3600, Math.ceil(CLAIM_BATCH / concurrency) * (Math.ceil(timeoutMs / 1000) + 2) + 30);
    const due = await webhooks.deliveries.claim({ limit: CLAIM_BATCH, leaseSeconds: lease, now: now(), ...(integrations ? { perEndpoint: fairShare } : {}) });
    if (due.length === 0) return { delivered: 0, failed: 0 };
    const endpoints = new Map<string, WebhookEndpoint | null>();
    let delivered = 0;
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (next < due.length) {
        const delivery = due[next++]!;
        try {
          if (await deliverOne(delivery, endpoints)) delivered += 1;
          else failed += 1;
        } catch (error) {
          // Storage trouble: the lease runs out and the delivery is claimed again.
          log({ level: "error", msg: "webhook delivery bookkeeping failed", endpointId: delivery.endpointId, eventId: delivery.eventId, error });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, worker));
    return { delivered, failed };
  }

  async function housekeeping(): Promise<void> {
    if (now().getTime() - lastPrune < HOUR_MS) return;
    lastPrune = now().getTime();
    const before = new Date(now().getTime() - retainMs);
    await webhooks.deliveries.pruneDelivered(before);
    await outbox.pruneDelivered(before);
  }

  async function tick(): Promise<TickResult> {
    const fannedOut = await fanOut();
    const { delivered, failed } = await deliverDue();
    await housekeeping().catch((error) => log({ level: "error", msg: "webhook housekeeping failed", error }));
    return { fannedOut, delivered, failed };
  }

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function run(): Promise<void> {
    let failures = 0;
    while (running) {
      let busy = false;
      try {
        const result = await tick();
        busy = result.fannedOut + result.delivered + result.failed >= FAN_OUT_BATCH / 2;
        failures = 0;
      } catch (error) {
        failures += 1;
        // The same outage would otherwise log once per poll.
        if (failures === 1 || failures % 60 === 0) log({ level: "error", msg: "webhook dispatcher round failed", error });
      }
      if (running && !busy) await sleep(failures > 0 ? Math.min(30_000, pollIntervalMs * 2 ** Math.min(failures, 5)) : pollIntervalMs);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      loop = run();
    },
    async stop() {
      running = false;
      wake?.();
      // Bounded: one receiver that never answers must not keep a shutdown waiting.
      if (loop) await Promise.race([loop, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs + 5000).unref())]);
      loop = undefined;
    },
    tick,
    async sendTest(endpointId) {
      const endpoint = await webhooks.endpoints.findById(endpointId);
      if (!endpoint) return null;
      const delivery: WebhookDelivery = {
        id: `${endpoint.id}:test`,
        seq: 0,
        endpointId: endpoint.id,
        eventId: `evt_test_${now().getTime().toString(36)}`,
        eventType: "webhook.test",
        eventCreatedAt: now(),
        payload: { message: "This is a test event from UNIORA." },
        status: "pending",
        attempts: 1,
        createdAt: now(),
        availableAt: now(),
      };
      return attempt(delivery, endpoint);
    },
  };
}
