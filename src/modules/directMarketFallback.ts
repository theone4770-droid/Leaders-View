import { Candle, ConnectionStatus, MarketSymbol, TickerData, TimeframeId } from '../types/chart';

const INTERVAL_META: Record<
  TimeframeId,
  { binance: string; okx: string; bucketMs?: number; monthFactor?: number; durationMs: number }
> = {
  '1s': { binance: '1s', okx: '1m', durationMs: 1_000 },
  '5s': { binance: '1s', okx: '1m', bucketMs: 5_000, durationMs: 5_000 },
  '10s': { binance: '1s', okx: '1m', bucketMs: 10_000, durationMs: 10_000 },
  '15s': { binance: '1s', okx: '1m', bucketMs: 15_000, durationMs: 15_000 },
  '30s': { binance: '1s', okx: '1m', bucketMs: 30_000, durationMs: 30_000 },
  '45s': { binance: '1s', okx: '1m', bucketMs: 45_000, durationMs: 45_000 },
  '1m': { binance: '1m', okx: '1m', durationMs: 60_000 },
  '2m': { binance: '1m', okx: '1m', bucketMs: 120_000, durationMs: 120_000 },
  '3m': { binance: '3m', okx: '3m', durationMs: 180_000 },
  '5m': { binance: '5m', okx: '5m', durationMs: 300_000 },
  '10m': { binance: '5m', okx: '5m', bucketMs: 600_000, durationMs: 600_000 },
  '15m': { binance: '15m', okx: '15m', durationMs: 900_000 },
  '30m': { binance: '30m', okx: '30m', durationMs: 1_800_000 },
  '45m': { binance: '15m', okx: '15m', bucketMs: 2_700_000, durationMs: 2_700_000 },
  '1h': { binance: '1h', okx: '1H', durationMs: 3_600_000 },
  '2h': { binance: '2h', okx: '2H', durationMs: 7_200_000 },
  '3h': { binance: '1h', okx: '1H', bucketMs: 10_800_000, durationMs: 10_800_000 },
  '4h': { binance: '4h', okx: '4H', durationMs: 14_400_000 },
  '1D': { binance: '1d', okx: '1Dutc', durationMs: 86_400_000 },
  '1W': { binance: '1w', okx: '1Wutc', durationMs: 604_800_000 },
  '1M': { binance: '1M', okx: '1Mutc', durationMs: 2_592_000_000 },
  '3M': { binance: '1M', okx: '1Mutc', monthFactor: 3, durationMs: 7_776_000_000 },
  '6M': { binance: '1M', okx: '1Mutc', monthFactor: 6, durationMs: 15_552_000_000 },
  '12M': { binance: '1M', okx: '1Mutc', monthFactor: 12, durationMs: 31_536_000_000 },
};

const OKX_BAR_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1H': 3_600_000,
  '2H': 7_200_000,
  '4H': 14_400_000,
  '1Dutc': 86_400_000,
  '1Wutc': 604_800_000,
  '1Mutc': 2_592_000_000,
};

const COINBASE_GRAN: Partial<Record<TimeframeId, { gran: number; bucketMs?: number; weekAgg?: boolean; monthFactor?: number }>> = {
  '1m': { gran: 60 },
  '2m': { gran: 60, bucketMs: 120_000 },
  '3m': { gran: 60, bucketMs: 180_000 },
  '5m': { gran: 300 },
  '10m': { gran: 300, bucketMs: 600_000 },
  '15m': { gran: 900 },
  '30m': { gran: 900, bucketMs: 1_800_000 },
  '45m': { gran: 900, bucketMs: 2_700_000 },
  '1h': { gran: 3600 },
  '2h': { gran: 3600, bucketMs: 7_200_000 },
  '3h': { gran: 3600, bucketMs: 10_800_000 },
  '4h': { gran: 3600, bucketMs: 14_400_000 },
  '1D': { gran: 86400 },
  '1W': { gran: 86400, weekAgg: true },
  '1M': { gran: 86400, monthFactor: 1 },
};

const roundPrice = (v: number): number => Math.round(v * 100) / 100;

let cachedXauSpot = 0;
let cachedXauSpotAt = 0;
const xauBasisBySource: Record<string, number> = {};

export async function parseJsonSafe<T>(res: Response): Promise<T> {
  const text = await res.text();
  const trimmed = text.trimStart();
  if (!trimmed || trimmed.startsWith('<')) {
    throw new Error('NON_JSON_HTML_RESPONSE');
  }
  return JSON.parse(trimmed) as T;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 4500, signal?: AbortSignal): Promise<T | null> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await parseJsonSafe<T>(res);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function aggregateByMs(candles: Candle[], bucketMs: number): Candle[] {
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const t = Math.floor(c.time / bucketMs) * bucketMs;
    const ex = buckets.get(t);
    if (!ex) {
      buckets.set(t, { ...c, time: t });
    } else {
      ex.high = Math.max(ex.high, c.high);
      ex.low = Math.min(ex.low, c.low);
      ex.close = c.close;
      ex.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function aggregateByWeeks(candles: Candle[]): Candle[] {
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const d = new Date(c.time);
    const diffToMon = (d.getUTCDay() + 6) % 7;
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon);
    const ex = buckets.get(t);
    if (!ex) {
      buckets.set(t, { ...c, time: t });
    } else {
      ex.high = Math.max(ex.high, c.high);
      ex.low = Math.min(ex.low, c.low);
      ex.close = c.close;
      ex.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function aggregateByMonths(candles: Candle[], months: number): Candle[] {
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const d = new Date(c.time);
    const bm = Math.floor(d.getUTCMonth() / months) * months;
    const t = Date.UTC(d.getUTCFullYear(), bm, 1, 0, 0, 0, 0);
    const ex = buckets.get(t);
    if (!ex) {
      buckets.set(t, { ...c, time: t });
    } else {
      ex.high = Math.max(ex.high, c.high);
      ex.low = Math.min(ex.low, c.low);
      ex.close = c.close;
      ex.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function expand1mToSubMinute(bars1m: Candle[], bucketMs: number, cutoffMs: number): Candle[] {
  if (bars1m.length === 0) return [];
  const subPerMin = Math.max(1, Math.round(60_000 / bucketMs));
  const out: Candle[] = [];
  for (const m of bars1m) {
    const step = (m.close - m.open) / subPerMin;
    for (let s = 0; s < subPerMin; s++) {
      const t = m.time + s * bucketMs;
      if (t >= cutoffMs) break;
      const o = s === 0 ? m.open : m.open + step * s;
      const c = s === subPerMin - 1 ? m.close : m.open + step * (s + 1);
      const h = s === 0 ? Math.max(o, c, m.high) : Math.max(o, c);
      const l = s === subPerMin - 1 ? Math.min(o, c, m.low) : Math.min(o, c);
      out.push({
        time: t,
        open: roundPrice(o),
        high: roundPrice(h),
        low: roundPrice(l),
        close: roundPrice(c),
        volume: m.volume / subPerMin,
      });
    }
  }
  return out;
}

function buildDenseFromTrades(
  trades: Array<{ timeMs: number; price: number; volume: number }>,
  bucketMs: number
): Candle[] {
  const buckets = new Map<number, Candle>();
  for (const tr of trades) {
    if (!Number.isFinite(tr.price) || tr.price <= 0 || !Number.isFinite(tr.timeMs)) continue;
    const bt = Math.floor(tr.timeMs / bucketMs) * bucketMs;
    const ex = buckets.get(bt);
    if (!ex) {
      buckets.set(bt, {
        time: bt,
        open: tr.price,
        high: tr.price,
        low: tr.price,
        close: tr.price,
        volume: tr.volume,
      });
    } else {
      if (tr.price > ex.high) ex.high = tr.price;
      if (tr.price < ex.low) ex.low = tr.price;
      ex.close = tr.price;
      ex.volume += tr.volume;
    }
  }
  const times = Array.from(buckets.keys()).sort((a, b) => a - b);
  if (times.length === 0) return [];
  const dense: Candle[] = [];
  let prevClose = buckets.get(times[0])!.open;
  for (let t = times[0]; t <= times[times.length - 1]; t += bucketMs) {
    const ex = buckets.get(t);
    if (ex) {
      dense.push({
        time: t,
        open: prevClose,
        high: Math.max(prevClose, ex.high),
        low: Math.min(prevClose, ex.low),
        close: ex.close,
        volume: ex.volume,
      });
      prevClose = ex.close;
    } else {
      dense.push({
        time: t,
        open: prevClose,
        high: prevClose,
        low: prevClose,
        close: prevClose,
        volume: 0,
      });
    }
  }
  return dense;
}

export async function fetchDirectGoldSpot(signal?: AbortSignal): Promise<number | null> {
  if (cachedXauSpot > 0 && Date.now() - cachedXauSpotAt < 1500) {
    return cachedXauSpot;
  }
  const data = await fetchJsonWithTimeout<{ price?: number }>('https://api.gold-api.com/price/XAU', 3500, signal);
  if (data && typeof data.price === 'number' && data.price > 0) {
    cachedXauSpot = roundPrice(data.price);
    cachedXauSpotAt = Date.now();
    return cachedXauSpot;
  }
  return cachedXauSpot > 0 ? cachedXauSpot : null;
}

async function fetchOkxDirect(
  instId: 'XAU-USDT-SWAP' | 'BTC-USDT',
  interval: TimeframeId,
  limit: number,
  endTime?: number,
  signal?: AbortSignal
): Promise<Candle[]> {
  const meta = INTERVAL_META[interval];
  const bar = meta.okx;
  const barMs = OKX_BAR_MS[bar] || 60_000;
  const multiplier = meta.bucketMs
    ? Math.max(1, Math.round(meta.bucketMs / barMs))
    : meta.monthFactor || 1;
  const needed = Math.min(1200, limit * multiplier + multiplier);
  const pages = Math.min(4, Math.ceil(needed / (endTime ? 100 : 300)));

  let all: Candle[] = [];
  let cursorAfter = endTime ? Math.floor(endTime) : undefined;
  for (let p = 0; p < pages; p++) {
    const useHistory = Boolean(cursorAfter) && p > 0;
    const ep = useHistory ? 'history-candles' : 'candles';
    const reqLim = Math.min(useHistory ? 100 : 300, needed - all.length);
    if (reqLim <= 0) break;
    const qs = new URLSearchParams({ instId, bar, limit: String(reqLim) });
    if (cursorAfter) qs.set('after', String(cursorAfter));
    const body = await fetchJsonWithTimeout<{ code?: string; data?: string[][] }>(
      `https://www.okx.com/api/v5/market/${ep}?${qs.toString()}`,
      3800,
      signal
    );
    if (!body || body.code !== '0' || !Array.isArray(body.data) || body.data.length === 0) break;
    const parsed: Candle[] = [];
    for (const r of body.data) {
      const time = Number(r[0]);
      const open = Number(r[1]);
      const high = Number(r[2]);
      const low = Number(r[3]);
      const close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (Number.isFinite(time) && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)) {
        parsed.push({ time, open, high, low, close, volume });
      }
    }
    if (parsed.length === 0) break;
    parsed.sort((a, b) => a.time - b.time);
    all = [...parsed, ...all];
    cursorAfter = parsed[0].time;
    if (parsed.length < reqLim || all.length >= needed) break;
  }
  const map = new Map<number, Candle>();
  for (const c of all) map.set(c.time, c);
  let out = Array.from(map.values()).sort((a, b) => a.time - b.time);
  if (meta.durationMs < 60_000) {
    out = expand1mToSubMinute(out, meta.bucketMs || meta.durationMs, endTime ? endTime + 1 : Number.MAX_SAFE_INTEGER);
  } else if (meta.bucketMs) {
    out = aggregateByMs(out, meta.bucketMs);
  } else if (meta.monthFactor) {
    out = aggregateByMonths(out, meta.monthFactor);
  }
  return out.length > limit ? out.slice(-limit) : out;
}

async function fetchCoinbaseDirect(
  interval: TimeframeId,
  limit: number,
  endTime?: number,
  signal?: AbortSignal
): Promise<Candle[]> {
  const cbSpec = COINBASE_GRAN[interval];
  if (!cbSpec) return [];
  const mult = cbSpec.bucketMs
    ? Math.max(1, Math.round(cbSpec.bucketMs / (cbSpec.gran * 1000)))
    : cbSpec.weekAgg
      ? 7
      : cbSpec.monthFactor
        ? cbSpec.monthFactor * 30
        : 1;
  const needed = Math.min(1050, limit * mult + mult);
  const pages = Math.min(4, Math.ceil(needed / 285));
  let cursorEndSec = endTime ? Math.floor(endTime / 1000) : Math.floor(Date.now() / 1000);
  let all: Candle[] = [];
  for (let p = 0; p < pages; p++) {
    const qs = new URLSearchParams({ granularity: String(cbSpec.gran) });
    if (p > 0 || endTime) {
      const startSec = cursorEndSec - 285 * cbSpec.gran;
      qs.set('start', new Date(startSec * 1000).toISOString());
      qs.set('end', new Date(cursorEndSec * 1000).toISOString());
    }
    const raw = await fetchJsonWithTimeout<unknown[][]>(
      `https://api.exchange.coinbase.com/products/BTC-USD/candles?${qs.toString()}`,
      3800,
      signal
    );
    if (!Array.isArray(raw) || raw.length === 0) break;
    const parsed: Candle[] = [];
    for (const r of raw) {
      const tSec = Number(r[0]);
      const low = Number(r[1]);
      const high = Number(r[2]);
      const open = Number(r[3]);
      const close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (Number.isFinite(tSec) && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)) {
        parsed.push({ time: tSec * 1000, open, high, low, close, volume });
      }
    }
    parsed.sort((a, b) => a.time - b.time);
    all = [...parsed, ...all];
    if (parsed.length < 200 || all.length >= needed) break;
    cursorEndSec = Math.floor(parsed[0].time / 1000) - 1;
  }
  const map = new Map<number, Candle>();
  for (const c of all) map.set(c.time, c);
  let out = Array.from(map.values()).sort((a, b) => a.time - b.time);
  if (cbSpec.bucketMs) out = aggregateByMs(out, cbSpec.bucketMs);
  else if (cbSpec.weekAgg) out = aggregateByWeeks(out);
  else if (cbSpec.monthFactor) out = aggregateByMonths(out, cbSpec.monthFactor);
  return out.length > limit ? out.slice(-limit) : out;
}

async function fetchBinanceCdnDirect(
  symbol: 'PAXGUSDT' | 'BTCUSDT',
  interval: TimeframeId,
  limit: number,
  endTime?: number,
  signal?: AbortSignal
): Promise<Candle[]> {
  const meta = INTERVAL_META[interval];
  if (meta.durationMs < 60_000) {
    const qs = new URLSearchParams({ symbol, interval: '1m', limit: String(Math.min(500, Math.ceil((limit * meta.durationMs) / 60_000) + 5)) });
    if (endTime) qs.set('endTime', String(Math.floor(endTime)));
    const raw = await fetchJsonWithTimeout<unknown[][]>(`https://data-api.binance.vision/api/v3/klines?${qs.toString()}`, 3800, signal);
    if (!Array.isArray(raw)) return [];
    const parsed1m = raw.map((r) => ({
      time: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]) || 0,
    })).filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
    const expanded = expand1mToSubMinute(parsed1m, meta.bucketMs || meta.durationMs, endTime ? endTime + 1 : Number.MAX_SAFE_INTEGER);
    return expanded.length > limit ? expanded.slice(-limit) : expanded;
  }
  const qs = new URLSearchParams({ symbol, interval: meta.binance, limit: String(Math.min(1000, limit)) });
  if (endTime) qs.set('endTime', String(Math.floor(endTime)));
  const raw = await fetchJsonWithTimeout<unknown[][]>(`https://data-api.binance.vision/api/v3/klines?${qs.toString()}`, 3800, signal);
  if (!Array.isArray(raw)) return [];
  let out = raw.map((r) => ({
    time: Number(r[0]),
    open: Number(r[1]),
    high: Number(r[2]),
    low: Number(r[3]),
    close: Number(r[4]),
    volume: Number(r[5]) || 0,
  })).filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close)).sort((a, b) => a.time - b.time);
  if (meta.bucketMs) out = aggregateByMs(out, meta.bucketMs);
  else if (meta.monthFactor) out = aggregateByMonths(out, meta.monthFactor);
  return out.length > limit ? out.slice(-limit) : out;
}

export async function fetchDirectCandles(params: {
  market: MarketSymbol;
  interval: TimeframeId;
  limit?: number;
  endTime?: number;
  signal?: AbortSignal;
}): Promise<{ candles: Candle[]; connectionStatus: ConnectionStatus }> {
  const limit = Math.max(20, Math.min(1000, params.limit ?? 350));
  const meta = INTERVAL_META[params.interval];

  if (params.market === 'XAUUSD') {
    const [spotGold, okxTrades, okxBars] = await Promise.all([
      fetchDirectGoldSpot(params.signal),
      meta.durationMs < 60_000 && !params.endTime
        ? fetchJsonWithTimeout<{ code?: string; data?: Array<{ px?: string; sz?: string; ts?: string }> }>(
            'https://www.okx.com/api/v5/market/trades?instId=XAU-USDT-SWAP&limit=500',
            3000,
            params.signal
          )
        : Promise.resolve(null),
      fetchOkxDirect('XAU-USDT-SWAP', meta.durationMs < 60_000 ? '1m' : params.interval, meta.durationMs < 60_000 ? Math.min(350, Math.ceil((limit * meta.durationMs) / 60_000) + 5) : limit, params.endTime, params.signal),
    ]);

    let candles: Candle[] = [];
    let source = 'okx_xau';

    if (meta.durationMs < 60_000) {
      const bucketMs = meta.bucketMs || meta.durationMs;
      let dense: Candle[] = [];
      if (okxTrades?.code === '0' && Array.isArray(okxTrades.data)) {
        const trades = [...okxTrades.data].reverse().map((r) => ({
          timeMs: Number(r.ts),
          price: Number(r.px),
          volume: Number(r.sz) || 0,
        }));
        dense = buildDenseFromTrades(trades, bucketMs);
      }
      if (okxBars.length > 0 && dense.length < limit) {
        const cutoff = dense.length > 0 ? dense[0].time : (params.endTime ? params.endTime + 1 : Number.MAX_SAFE_INTEGER);
        const expanded = expand1mToSubMinute(okxBars, bucketMs, cutoff);
        dense = [...expanded, ...dense];
      }
      candles = dense.length > limit ? dense.slice(-limit) : dense;
    } else {
      candles = okxBars;
    }

    if (candles.length === 0) {
      candles = await fetchBinanceCdnDirect('PAXGUSDT', params.interval, limit, params.endTime, params.signal);
      source = 'paxgusdt';
    }

    if (candles.length > 0) {
      const last = candles[candles.length - 1];
      let basis = xauBasisBySource[source] ?? 0;
      if (!params.endTime && spotGold && spotGold > 0 && last.close > 0) {
        const diff = spotGold - last.close;
        if (Math.abs(diff) < spotGold * 0.05) {
          basis = roundPrice(diff);
          xauBasisBySource[source] = basis;
        }
      }
      if (basis !== 0) {
        candles = candles.map((c) => ({
          ...c,
          open: roundPrice(c.open + basis),
          high: roundPrice(c.high + basis),
          low: roundPrice(c.low + basis),
          close: roundPrice(c.close + basis),
        }));
      }
    }

    if (candles.length === 0) {
      throw new Error('Unable to reach live XAUUSD market data mirrors.');
    }
    return { candles, connectionStatus: 'LIVE' };
  }

  // BTCUSD direct CORS fallback
  let candles: Candle[] = [];
  if (meta.durationMs < 60_000) {
    const bucketMs = meta.bucketMs || meta.durationMs;
    const [tradesRaw, cb1m] = await Promise.all([
      !params.endTime
        ? fetchJsonWithTimeout<Array<{ time?: string; price?: string; size?: string }>>(
            'https://api.exchange.coinbase.com/products/BTC-USD/trades?limit=1000',
            3200,
            params.signal
          )
        : Promise.resolve(null),
      fetchCoinbaseDirect('1m', Math.min(350, Math.ceil((limit * bucketMs) / 60_000) + 5), params.endTime, params.signal),
    ]);
    let dense: Candle[] = [];
    if (Array.isArray(tradesRaw)) {
      const trades = [...tradesRaw].reverse().map((r) => ({
        timeMs: r.time ? Date.parse(r.time) : NaN,
        price: Number(r.price),
        volume: Number(r.size) || 0,
      }));
      dense = buildDenseFromTrades(trades, bucketMs);
    }
    if (cb1m.length > 0 && dense.length < limit) {
      const cutoff = dense.length > 0 ? dense[0].time : (params.endTime ? params.endTime + 1 : Number.MAX_SAFE_INTEGER);
      dense = [...expand1mToSubMinute(cb1m, bucketMs, cutoff), ...dense];
    }
    candles = dense.length > limit ? dense.slice(-limit) : dense;
  } else {
    candles = await fetchCoinbaseDirect(params.interval, limit, params.endTime, params.signal);
  }

  if (candles.length === 0) {
    candles = await fetchOkxDirect('BTC-USDT', params.interval, limit, params.endTime, params.signal);
  }
  if (candles.length === 0) {
    candles = await fetchBinanceCdnDirect('BTCUSDT', params.interval, limit, params.endTime, params.signal);
  }
  if (candles.length === 0) {
    throw new Error('Unable to reach live BTCUSD market data mirrors.');
  }
  return { candles, connectionStatus: 'LIVE' };
}

export async function fetchDirectTickers(): Promise<{
  connectionStatus: ConnectionStatus;
  tickers: Partial<Record<MarketSymbol, TickerData>>;
} | null> {
  const [goldSpot, okxXau, cbStats] = await Promise.all([
    fetchDirectGoldSpot(),
    fetchJsonWithTimeout<{ code?: string; data?: Array<{ last?: string; open24h?: string; high24h?: string; low24h?: string; vol24h?: string }> }>(
      'https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP',
      3000
    ),
    fetchJsonWithTimeout<{ last?: string; open?: string; high?: string; low?: string; volume?: string }>(
      'https://api.exchange.coinbase.com/products/BTC-USD/stats',
      3000
    ),
  ]);

  const now = Date.now();
  const tickers: Partial<Record<MarketSymbol, TickerData>> = {};

  const xauRow = okxXau?.code === '0' ? okxXau.data?.[0] : undefined;
  const xauLastRaw = Number(xauRow?.last || 0);
  const xauPrice = goldSpot || (xauLastRaw > 0 ? roundPrice(xauLastRaw) : 0);
  if (xauPrice > 0) {
    const basis = goldSpot && xauLastRaw > 0 ? roundPrice(goldSpot - xauLastRaw) : 0;
    if (basis !== 0) xauBasisBySource.okx_xau = basis;
    const open24h = xauRow?.open24h ? roundPrice(Number(xauRow.open24h) + basis) : xauPrice;
    const change = roundPrice(xauPrice - open24h);
    tickers.XAUUSD = {
      market: 'XAUUSD',
      symbol: 'XAUUSD',
      description: 'GOLD SPOT / U.S. DOLLAR',
      providerSymbol: 'XAU/USD',
      price: xauPrice,
      open24h,
      change,
      changePercent: open24h > 0 ? (change / open24h) * 100 : 0,
      high24h: xauRow?.high24h ? Math.max(xauPrice, roundPrice(Number(xauRow.high24h) + basis)) : xauPrice,
      low24h: xauRow?.low24h ? Math.min(xauPrice, roundPrice(Number(xauRow.low24h) + basis)) : xauPrice,
      volume24h: Number(xauRow?.vol24h) || 0,
      timestamp: now,
    };
  }

  const btcLast = Number(cbStats?.last || 0);
  if (btcLast > 0) {
    const open24h = Number(cbStats?.open) || btcLast;
    const price = roundPrice(btcLast);
    const change = roundPrice(price - open24h);
    tickers.BTCUSD = {
      market: 'BTCUSD',
      symbol: 'BTCUSD',
      description: 'BITCOIN / U.S. DOLLAR',
      providerSymbol: 'BTC-USD',
      price,
      open24h: roundPrice(open24h),
      change,
      changePercent: open24h > 0 ? (change / open24h) * 100 : 0,
      high24h: roundPrice(Number(cbStats?.high) || price),
      low24h: roundPrice(Number(cbStats?.low) || price),
      volume24h: Number(cbStats?.volume) || 0,
      timestamp: now,
    };
  }

  return Object.keys(tickers).length > 0 ? { connectionStatus: 'LIVE', tickers } : null;
}

export class DirectMarketFallbackStream {
  private active = false;
  private cbWs: WebSocket | null = null;
  private okxWs: WebSocket | null = null;
  private spotPollTimer: number | null = null;
  private lastTickers: Partial<Record<MarketSymbol, TickerData>> = {};
  private onStatus: (status: ConnectionStatus) => void;
  private onTick: (market: MarketSymbol, price: number, volume: number, timestamp: number, ticker: TickerData) => void;
  private onTickers: (tickers: Partial<Record<MarketSymbol, TickerData>>) => void;

  constructor(callbacks: {
    onStatus: (status: ConnectionStatus) => void;
    onTick: (market: MarketSymbol, price: number, volume: number, timestamp: number, ticker: TickerData) => void;
    onTickers: (tickers: Partial<Record<MarketSymbol, TickerData>>) => void;
  }) {
    this.onStatus = callbacks.onStatus;
    this.onTick = callbacks.onTick;
    this.onTickers = callbacks.onTickers;
  }

  public isActive(): boolean {
    return this.active;
  }

  public start(): void {
    if (this.active) return;
    this.active = true;

    void fetchDirectTickers().then((snapshot) => {
      if (!this.active || !snapshot) return;
      this.lastTickers = { ...this.lastTickers, ...snapshot.tickers };
      this.onTickers(snapshot.tickers);
      this.onStatus('LIVE');
    });

    this.connectCoinbase();
    this.connectOkxXau();

    this.spotPollTimer = window.setInterval(() => {
      if (!this.active) return;
      void fetchDirectGoldSpot().then((spot) => {
        if (!this.active || !spot) return;
        const okxPrice = Number(this.lastOkxXauRaw || 0);
        if (okxPrice > 0) {
          const diff = spot - okxPrice;
          if (Math.abs(diff) < spot * 0.05) {
            xauBasisBySource.okx_xau = roundPrice(diff);
          }
        }
        const existing = this.lastTickers.XAUUSD;
        const now = Date.now();
        const open24h = existing?.open24h || spot;
        const change = roundPrice(spot - open24h);
        const ticker: TickerData = {
          market: 'XAUUSD',
          symbol: 'XAUUSD',
          description: 'GOLD SPOT / U.S. DOLLAR',
          providerSymbol: 'XAU/USD',
          price: spot,
          open24h,
          change,
          changePercent: open24h > 0 ? (change / open24h) * 100 : 0,
          high24h: existing ? Math.max(existing.high24h, spot) : spot,
          low24h: existing ? Math.min(existing.low24h, spot) : spot,
          volume24h: existing?.volume24h ?? 0,
          timestamp: now,
        };
        this.lastTickers.XAUUSD = ticker;
        this.onTick('XAUUSD', spot, 0, now, ticker);
      });
    }, 2500);
  }

  private lastOkxXauRaw = 0;

  private connectCoinbase(): void {
    if (!this.active) return;
    try {
      const ws = new WebSocket('wss://ws-feed.exchange.coinbase.com');
      this.cbWs = ws;
      ws.onopen = () => {
        this.onStatus('LIVE');
        ws.send(JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker'] }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as {
            type?: string;
            product_id?: string;
            price?: string;
            last_size?: string;
            open_24h?: string;
            high_24h?: string;
            low_24h?: string;
            volume_24h?: string;
          };
          if (msg.type !== 'ticker' || msg.product_id !== 'BTC-USD') return;
          const price = roundPrice(Number(msg.price));
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const ex = this.lastTickers.BTCUSD;
          const open24h = Number(msg.open_24h) || ex?.open24h || price;
          const change = roundPrice(price - open24h);
          const ticker: TickerData = {
            market: 'BTCUSD',
            symbol: 'BTCUSD',
            description: 'BITCOIN / U.S. DOLLAR',
            providerSymbol: 'BTC-USD',
            price,
            open24h,
            change,
            changePercent: open24h > 0 ? (change / open24h) * 100 : 0,
            high24h: Number(msg.high_24h) || (ex ? Math.max(ex.high24h, price) : price),
            low24h: Number(msg.low_24h) || (ex ? Math.min(ex.low24h, price) : price),
            volume24h: Number(msg.volume_24h) || ex?.volume24h || 0,
            timestamp: now,
          };
          this.lastTickers.BTCUSD = ticker;
          this.onTick('BTCUSD', price, Number(msg.last_size) || 0, now, ticker);
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
  }

  private connectOkxXau(): void {
    if (!this.active) return;
    try {
      const ws = new WebSocket('wss://ws.okx.com:8443/ws/v5/public');
      this.okxWs = ws;
      ws.onopen = () => {
        this.onStatus('LIVE');
        ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'tickers', instId: 'XAU-USDT-SWAP' }] }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as { data?: Array<{ last?: string; open24h?: string }> };
          const row = msg.data?.[0];
          const raw = Number(row?.last || 0);
          if (!Number.isFinite(raw) || raw <= 0) return;
          this.lastOkxXauRaw = raw;
          const basis = xauBasisBySource.okx_xau ?? 0;
          if (basis === 0 && cachedXauSpot === 0) return;
          const price = roundPrice(raw + basis);
          const now = Date.now();
          const ex = this.lastTickers.XAUUSD;
          const open24h = ex?.open24h || (row?.open24h ? roundPrice(Number(row.open24h) + basis) : price);
          const change = roundPrice(price - open24h);
          const ticker: TickerData = {
            market: 'XAUUSD',
            symbol: 'XAUUSD',
            description: 'GOLD SPOT / U.S. DOLLAR',
            providerSymbol: 'XAU/USD',
            price,
            open24h,
            change,
            changePercent: open24h > 0 ? (change / open24h) * 100 : 0,
            high24h: ex ? Math.max(ex.high24h, price) : price,
            low24h: ex ? Math.min(ex.low24h, price) : price,
            volume24h: ex?.volume24h ?? 0,
            timestamp: now,
          };
          this.lastTickers.XAUUSD = ticker;
          this.onTick('XAUUSD', price, 0, now, ticker);
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
  }

  public stop(): void {
    this.active = false;
    if (this.spotPollTimer !== null) {
      window.clearInterval(this.spotPollTimer);
      this.spotPollTimer = null;
    }
    for (const sock of [this.cbWs, this.okxWs]) {
      if (sock) {
        try {
          sock.onopen = null;
          sock.onmessage = null;
          sock.onclose = null;
          sock.onerror = null;
          sock.close();
        } catch {
          // ignore
        }
      }
    }
    this.cbWs = null;
    this.okxWs = null;
  }
}
