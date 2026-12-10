/**
 * The single place in the market-data adapter that touches the network.
 *
 * `Transport` is an interface so tests inject a stub and never make a live call;
 * `HttpTransport` is the only implementation that uses `fetch`. A timeout is
 * enforced with AbortController so a hanging provider cannot hang a caller.
 */
import type { Clock } from './clock.ts';

export interface HttpRequest {
  url: string;
  method: 'GET';
  headers: Record<string, string>;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  /** Lower-cased header names. */
  headers: Record<string, string>;
  /** Parsed JSON body when the response was JSON, otherwise null. */
  body: unknown;
}

export interface Transport {
  send(request: HttpRequest): Promise<HttpResponse>;
}

export class HttpTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`Request exceeded ${timeoutMs}ms`);
    this.name = 'HttpTimeoutError';
  }
}

export class HttpTransport implements Transport {
  private readonly fetchImpl: typeof fetch;
  private readonly clock: Clock;

  constructor(options: { fetchImpl?: typeof fetch; clock?: Clock } = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.clock = options.clock ?? { now: () => Date.now() };
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await this.fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        signal: controller.signal,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      let body: unknown = null;
      const text = await response.text();
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
      }
      return { status: response.status, headers, body };
    } catch (error) {
      if (controller.signal.aborted) throw new HttpTimeoutError(request.timeoutMs);
      throw error;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}
