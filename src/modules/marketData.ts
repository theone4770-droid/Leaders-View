import { Candle, ConnectionStatus, MarketSymbol, TickerData, TimeframeId } from '../types/chart';
import { getBucketStartTime } from './timeframeManager';
import {
  DirectMarketFallbackStream,
  fetchDirectCandles,
  fetchDirectTickers,
  parseJsonSafe,
} from './directMarketFallback';

export interface MarketTickEvent {
  market: MarketSymbol;
  price: number;
  volume: number;
  timestamp: number;
  ticker: TickerData;
}

export interface MarketStreamCallbacks {
  onStatusChange: (status: ConnectionStatus) => void;
  onTickersUpdate: (tickers: Partial<Record<MarketSymbol, TickerData>>) => void;
  onTick: (tick: MarketTickEvent) => void;
}

export class MarketDataClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private fallbackDelayTimer: number | null = null;
  private fallbackStream: DirectMarketFallbackStream | null = null;
  private reconnectAttempts = 0;
  private disposed = false;
  private callbacks: MarketStreamCallbacks;
  private lastTickTimestamp: Record<MarketSymbol, number> = { XAUUSD: 0, BTCUSD: 0 };

  constructor(callbacks: MarketStreamCallbacks) {
    this.callbacks = callbacks;
  }

  public connect(): void {
    if (this.disposed) return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.cleanupSocket();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    // Start direct browser live fallback if local /ws does not connect within 2.5s
    if (!this.fallbackStream?.isActive() && this.fallbackDelayTimer === null) {
      this.fallbackDelayTimer = window.setTimeout(() => {
        this.fallbackDelayTimer = null;
        if (!this.disposed && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
          this.ensureFallbackStream();
        }
      }, 2500);
    }

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectAttempts = 0;
        if (this.fallbackDelayTimer !== null) {
          clearTimeout(this.fallbackDelayTimer);
          this.fallbackDelayTimer = null;
        }
        this.fallbackStream?.stop();
        this.startPing();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            connectionStatus?: ConnectionStatus;
            tickers?: Partial<Record<MarketSymbol, TickerData>>;
            market?: MarketSymbol;
            price?: number;
            volume?: number;
            timestamp?: number;
            ticker?: TickerData;
          };

          if (msg.type === 'snapshot') {
            if (msg.connectionStatus) {
              this.callbacks.onStatusChange(msg.connectionStatus);
            }
            if (msg.tickers) {
              this.callbacks.onTickersUpdate(msg.tickers);
            }
          } else if (msg.type === 'status' && msg.connectionStatus) {
            this.callbacks.onStatusChange(msg.connectionStatus);
          } else if (msg.type === 'ticker' && msg.market && msg.ticker) {
            this.callbacks.onTickersUpdate({ [msg.market]: msg.ticker });
          } else if (
            msg.type === 'tick' &&
            msg.market &&
            typeof msg.price === 'number' &&
            typeof msg.timestamp === 'number' &&
            msg.ticker
          ) {
            // Out-of-order protection
            if (msg.timestamp < this.lastTickTimestamp[msg.market]) {
              return;
            }
            this.lastTickTimestamp[msg.market] = msg.timestamp;
            this.callbacks.onTick({
              market: msg.market,
              price: msg.price,
              volume: msg.volume ?? 0,
              timestamp: msg.timestamp,
              ticker: msg.ticker,
            });
          }
        } catch {
          // Ignore malformed message
        }
      };

      ws.onclose = () => {
        this.stopPing();
        if (!this.disposed) {
          this.ensureFallbackStream();
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    } catch {
      this.ensureFallbackStream();
      this.scheduleReconnect();
    }
  }

  private ensureFallbackStream(): void {
    if (this.disposed) return;
    if (!this.fallbackStream) {
      this.fallbackStream = new DirectMarketFallbackStream({
        onStatus: (status) => {
          if (!this.disposed && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
            this.callbacks.onStatusChange(status);
          }
        },
        onTickers: (tickers) => {
          if (!this.disposed && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
            this.callbacks.onTickersUpdate(tickers);
          }
        },
        onTick: (market, price, volume, timestamp, ticker) => {
          if (this.disposed || (this.ws && this.ws.readyState === WebSocket.OPEN)) return;
          if (timestamp < this.lastTickTimestamp[market]) return;
          this.lastTickTimestamp[market] = timestamp;
          this.callbacks.onTick({ market, price, volume, timestamp, ticker });
        },
      });
    }
    this.fallbackStream.start();
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20_000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(20_000, 1200 * Math.pow(1.6, Math.min(this.reconnectAttempts, 6)));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private cleanupSocket(): void {
    this.stopPing();
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.fallbackDelayTimer !== null) {
      clearTimeout(this.fallbackDelayTimer);
      this.fallbackDelayTimer = null;
    }
    this.fallbackStream?.stop();
    this.cleanupSocket();
  }
}

interface PreloadedKlinesPayload {
  candles?: Candle[];
  connectionStatus?: ConnectionStatus;
  error?: string;
}

interface PreloadedKlinesCache {
  url: string;
  resolved?: PreloadedKlinesPayload | null;
  promise: Promise<PreloadedKlinesPayload | null>;
}

interface PreloadedTickersPayload {
  connectionStatus?: ConnectionStatus;
  tickers?: Partial<Record<MarketSymbol, TickerData>>;
}

interface PreloadedTickersCache {
  resolved?: PreloadedTickersPayload | null;
  promise: Promise<PreloadedTickersPayload | null>;
}

declare global {
  interface Window {
    __LV_INITIAL_KLINES__?: PreloadedKlinesCache;
    __LV_INITIAL_TICKERS__?: PreloadedTickersCache;
  }
}

export interface CachedCandlesEntry {
  candles: Candle[];
  connectionStatus: ConnectionStatus;
  fetchedAt: number;
}

const CANDLE_CACHE = new Map<string, CachedCandlesEntry>();
const IN_FLIGHT_KLINES = new Map<string, Promise<{ candles: Candle[]; connectionStatus: ConnectionStatus }>>();
const MAX_CACHE_ENTRIES = 6;
const MAX_CACHED_CANDLES = 500;
export const MAX_CHART_CANDLES = 1200;

function getCacheKey(market: MarketSymbol, interval: TimeframeId): string {
  return `${market}:${interval}`;
}

export function getCachedCandlesEntry(
  market: MarketSymbol,
  interval: TimeframeId
): CachedCandlesEntry | null {
  return CANDLE_CACHE.get(getCacheKey(market, interval)) ?? null;
}

export function setCachedCandlesEntry(
  market: MarketSymbol,
  interval: TimeframeId,
  candles: Candle[],
  connectionStatus: ConnectionStatus
): void {
  if (candles.length === 0) return;
  const trimmed =
    candles.length > MAX_CACHED_CANDLES
      ? candles.slice(candles.length - MAX_CACHED_CANDLES)
      : candles;
  const key = getCacheKey(market, interval);
  // Refresh insertion order for simple LRU eviction
  if (CANDLE_CACHE.has(key)) {
    CANDLE_CACHE.delete(key);
  } else if (CANDLE_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = CANDLE_CACHE.keys().next().value;
    if (oldestKey) CANDLE_CACHE.delete(oldestKey);
  }
  CANDLE_CACHE.set(key, {
    candles: trimmed,
    connectionStatus,
    fetchedAt: Date.now(),
  });
}

/** Synchronously check if index.html's parallel klines fetch already resolved before React mounted */
export function getInitialCandlesSync(
  market: MarketSymbol,
  interval: TimeframeId,
  limit = 400
): CachedCandlesEntry | null {
  const existing = getCachedCandlesEntry(market, interval);
  if (existing) return existing;

  if (typeof window === 'undefined' || !window.__LV_INITIAL_KLINES__) return null;
  const expectedUrl = `/api/klines?market=${encodeURIComponent(market)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const preload = window.__LV_INITIAL_KLINES__;
  if (preload.url === expectedUrl && preload.resolved && Array.isArray(preload.resolved.candles) && preload.resolved.candles.length > 0) {
    window.__LV_INITIAL_KLINES__ = undefined;
    const candles = deduplicateAndSortCandles(preload.resolved.candles);
    const connectionStatus = preload.resolved.connectionStatus ?? 'DELAYED';
    setCachedCandlesEntry(market, interval, candles, connectionStatus);
    return { candles, connectionStatus, fetchedAt: Date.now() };
  }
  return null;
}

export function getInitialTickersSync(): PreloadedTickersPayload | null {
  if (typeof window === 'undefined' || !window.__LV_INITIAL_TICKERS__) return null;
  const resolved = window.__LV_INITIAL_TICKERS__.resolved;
  if (resolved && resolved.tickers) {
    window.__LV_INITIAL_TICKERS__ = undefined;
    return resolved;
  }
  return null;
}

export async function consumeInitialTickersPromise(): Promise<PreloadedTickersPayload | null> {
  if (typeof window !== 'undefined' && window.__LV_INITIAL_TICKERS__) {
    const entry = window.__LV_INITIAL_TICKERS__;
    window.__LV_INITIAL_TICKERS__ = undefined;
    const pre = entry.resolved ?? (await entry.promise);
    if (pre && pre.tickers && Object.keys(pre.tickers).length > 0) {
      return pre;
    }
  }
  try {
    const res = await fetch('/api/tickers', { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (res.ok) {
      const parsed = await parseJsonSafe<PreloadedTickersPayload>(res);
      if (parsed?.tickers && Object.keys(parsed.tickers).length > 0) {
        return parsed;
      }
    }
  } catch {
    // Fall back to CORS-safe live ticker feeds below
  }
  return await fetchDirectTickers();
}

/** Keep all cached timeframes for a market synchronized on live WebSocket ticks */
export function updateCachedCandlesWithTick(
  market: MarketSymbol,
  price: number,
  volume: number,
  timestampMs: number,
  skipInterval?: TimeframeId
): void {
  const prefix = `${market}:`;
  for (const [key, entry] of CANDLE_CACHE.entries()) {
    if (!key.startsWith(prefix)) continue;
    const tf = key.slice(prefix.length) as TimeframeId;
    if (skipInterval && tf === skipInterval) continue;
    applyTickToCandles(entry.candles, price, volume, timestampMs, tf);
    entry.fetchedAt = Date.now();
  }
}

async function fetchBackendKlinesWithRetry(
  url: string,
  signal?: AbortSignal
): Promise<{ candles: Candle[]; connectionStatus: ConnectionStatus } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const res = await fetch(url, {
        signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await parseJsonSafe<{
        candles?: Candle[];
        connectionStatus?: ConnectionStatus;
        error?: string;
      }>(res);
      if (!res.ok) {
        if (res.status >= 500 && attempt === 0) {
          await new Promise((r) => window.setTimeout(r, 350));
          continue;
        }
        return null;
      }
      const candles = deduplicateAndSortCandles(data.candles ?? []);
      if (candles.length === 0) {
        return null;
      }
      return {
        candles,
        connectionStatus: data.connectionStatus ?? 'DELAYED',
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (attempt === 0) {
        await new Promise((r) => window.setTimeout(r, 350));
        continue;
      }
      return null;
    }
  }
  return null;
}

export async function fetchCandles(params: {
  market: MarketSymbol;
  interval: TimeframeId;
  limit?: number;
  endTime?: number;
  startTime?: number;
  signal?: AbortSignal;
}): Promise<{ candles: Candle[]; connectionStatus: ConnectionStatus; error?: string }> {
  const limit = params.limit ?? 350;
  const qs = new URLSearchParams({
    market: params.market,
    interval: params.interval,
    limit: String(limit),
  });
  if (params.endTime) qs.set('endTime', String(Math.floor(params.endTime)));
  if (params.startTime) qs.set('startTime', String(Math.floor(params.startTime)));

  const url = `/api/klines?${qs.toString()}`;
  const isHeadQuery = !params.endTime && !params.startTime;

  // 1. Consume parallel preload kicked off in index.html before React finished mounting
  if (isHeadQuery && typeof window !== 'undefined' && window.__LV_INITIAL_KLINES__) {
    const cached = window.__LV_INITIAL_KLINES__;
    if (cached.url === url) {
      window.__LV_INITIAL_KLINES__ = undefined;
      const preloaded = cached.resolved ?? (await cached.promise);
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (preloaded && Array.isArray(preloaded.candles) && preloaded.candles.length > 0) {
        const candles = deduplicateAndSortCandles(preloaded.candles);
        const connectionStatus = preloaded.connectionStatus ?? 'DELAYED';
        setCachedCandlesEntry(params.market, params.interval, candles, connectionStatus);
        return { candles, connectionStatus };
      }
    }
  }

  // 2. Deduplicate identical in-flight head queries (e.g., prefetch + user switch overlap)
  if (isHeadQuery) {
    const cacheKey = getCacheKey(params.market, params.interval);
    const inFlight = IN_FLIGHT_KLINES.get(cacheKey);
    if (inFlight) {
      const result = await inFlight;
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return result;
    }

    const requestPromise = (async () => {
      const backend = await fetchBackendKlinesWithRetry(url);
      if (backend && backend.candles.length > 0) {
        setCachedCandlesEntry(params.market, params.interval, backend.candles, backend.connectionStatus);
        return backend;
      }
      // If /api/klines returned HTML (<!DOCTYPE...), 404, 502 or timed out, seamlessly use CORS-safe direct market feeds
      const direct = await fetchDirectCandles({
        market: params.market,
        interval: params.interval,
        limit,
      });
      const candles = deduplicateAndSortCandles(direct.candles);
      setCachedCandlesEntry(params.market, params.interval, candles, direct.connectionStatus);
      return { candles, connectionStatus: direct.connectionStatus };
    })().finally(() => {
      IN_FLIGHT_KLINES.delete(cacheKey);
    });

    IN_FLIGHT_KLINES.set(cacheKey, requestPromise);
    const result = await requestPromise;
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return result;
  }

  const backend = await fetchBackendKlinesWithRetry(url, params.signal);
  if (backend && backend.candles.length > 0) {
    return backend;
  }
  const direct = await fetchDirectCandles({
    market: params.market,
    interval: params.interval,
    limit,
    endTime: params.endTime,
    signal: params.signal,
  });
  return {
    candles: deduplicateAndSortCandles(direct.candles),
    connectionStatus: direct.connectionStatus,
  };
}

/** Pre-warm only the alternate market's active interval cleanly without spiking Render API requests */
export function prefetchMarketsAndIntervals(params: {
  activeMarket: MarketSymbol;
  activeInterval: TimeframeId;
  alternateInterval: TimeframeId;
  signal?: AbortSignal;
}): void {
  const altMarket: MarketSymbol = params.activeMarket === 'XAUUSD' ? 'BTCUSD' : 'XAUUSD';
  const existing = getCachedCandlesEntry(altMarket, params.alternateInterval);
  if (existing && Date.now() - existing.fetchedAt < 30_000) return;

  const timer = window.setTimeout(() => {
    if (params.signal?.aborted) return;
    void fetchCandles({
      market: altMarket,
      interval: params.alternateInterval,
      limit: 400,
      signal: params.signal,
    }).catch(() => {
      // Background prefetch failures are silent
    });
  }, 250);

  params.signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

export function deduplicateAndSortCandles(candles: Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of candles) {
    if (
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    ) {
      byTime.set(c.time, c);
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/** Merge a verified real-time trade tick into the active candle list without duplicating or corrupting OHLC */
export function applyTickToCandles(
  candles: Candle[],
  price: number,
  volume: number,
  timestampMs: number,
  interval: TimeframeId
): { updated: boolean; newBarAdded: boolean } {
  if (candles.length === 0 || !Number.isFinite(price) || price <= 0) {
    return { updated: false, newBarAdded: false };
  }

  const bucketTime = getBucketStartTime(timestampMs, interval);
  const last = candles[candles.length - 1];

  if (bucketTime < last.time) {
    // Out-of-order historical tick; ignore for live candle head
    return { updated: false, newBarAdded: false };
  }

  if (bucketTime === last.time) {
    last.close = price;
    if (price > last.high) last.high = price;
    if (price < last.low) last.low = price;
    last.volume += volume;
    return { updated: true, newBarAdded: false };
  }

  // New candle bucket opened
  candles.push({
    time: bucketTime,
    open: last.close,
    high: Math.max(last.close, price),
    low: Math.min(last.close, price),
    close: price,
    volume,
  });
  if (candles.length > MAX_CHART_CANDLES) {
    candles.splice(0, candles.length - MAX_CHART_CANDLES);
  }
  return { updated: true, newBarAdded: true };
}
