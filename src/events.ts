// MCP Events extension (SEP-3415, beta): servers publish event types; the host subscribes on the
// person's say-so and hands each event to the agent. Poll and push delivery; webhook needs a backend.
import type { McpConnection } from './mcp.js';

export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';

export interface EventType {
  name: string;
  title?: string;
  description?: string;
  delivery: ('poll' | 'push' | 'webhook')[];
  /** Subscription arguments (JSON Schema). */
  inputSchema?: { type?: string; properties?: Record<string, any>; required?: string[] };
  payloadSchema?: unknown;
}

export interface EventOccurrence { eventId: string; name: string; timestamp: string; data: Record<string, unknown> }

export interface EventHandlers {
  event(e: EventOccurrence): void;
  /** The server says events may have been missed. */
  gap(): void;
  /** Delivery failed; `final` means the subscription has ended. */
  error(message: string, final: boolean): void;
  /** The position to resume from changed: store it to pick up where this left off after a reload. */
  cursor?(cursor: string): void;
}

/** Every event type the server offers (follows `nextCursor`). */
export async function listEventTypes(conn: McpConnection): Promise<EventType[]> {
  const out: EventType[] = [];
  let cursor: string | undefined;
  do {
    const r = await conn.request('events/list', cursor ? { cursor } : {});
    out.push(...(r.events ?? []));
    cursor = r.nextCursor;
  } while (cursor);
  return out;
}

/** Errors that end a subscription instead of being retried: InvalidParams, NotFound, Forbidden, Unsupported. */
const FINAL = new Set([-32602, -32023, -32024, -32026, -32601]);
const MIN_POLL_MS = 1000;
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/**
 * Subscribes, preferring push (`events/stream`) and falling back to poll (`events/poll`). Starts from
 * `cursor` (null: from now), reconnects with the latest cursor after failures, reports each new cursor
 * through `on.cursor`, and returns a function that unsubscribes.
 */
export function subscribe(conn: McpConnection, type: EventType, args: Record<string, unknown>, on: EventHandlers, start: string | null = null): { mode: 'push' | 'poll'; stop(): void } {
  const mode = type.delivery.includes('push') ? 'push' : type.delivery.includes('poll') ? 'poll' : undefined;
  if (!mode) throw new Error(`${type.name} is only delivered by webhook, which needs a backend`);
  const ctl = new AbortController();
  const signal = ctl.signal;
  let cursor = start;
  const move = (c: string | null | undefined) => { if (c && c !== cursor) { cursor = c; on.cursor?.(c); } };
  const seen = new Set<string>(); // replays after a reconnect can repeat events

  const deliver = (e: EventOccurrence & { cursor?: string | null }) => {
    if (seen.has(e.eventId)) return;
    seen.add(e.eventId);
    on.event(e);
    move(e.cursor); // after handing it on, so a reload mid-event replays it rather than losing it
  };
  const failed = (e: any) => {
    const final = FINAL.has(e?.code);
    on.error(e?.message ?? String(e), final);
    return final;
  };

  (async () => {
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        if (mode === 'push') {
          const stop = conn.onEvents(type.name, { event: deliver, gap: on.gap, cursor: move, terminated: (m) => { on.error(m, true); ctl.abort(); } });
          try {
            // The response is a stream of notifications; it stays open until we abort it or the server ends it.
            await conn.request('events/stream', { name: type.name, arguments: args, cursor }, signal, 2 ** 31 - 1);
          } finally { stop(); }
        } else {
          const r = await conn.request('events/poll', { name: type.name, arguments: args, cursor }, signal);
          if (r.truncated) on.gap();
          for (const e of r.events ?? []) deliver(e);
          move(r.cursor);
          backoff = 1000;
          if (!r.hasMore) await sleep(Math.max(r.nextPollMs ?? 30_000, MIN_POLL_MS), signal);
          continue;
        }
      } catch (e) {
        if (signal.aborted || failed(e)) return;
      }
      // A push stream ended, or a request failed: reconnect with the last cursor, after a jittered backoff.
      await sleep(backoff + Math.random() * 1000, signal);
      backoff = Math.min(backoff * 2, 60_000);
    }
  })();
  return { mode, stop: () => ctl.abort() };
}
