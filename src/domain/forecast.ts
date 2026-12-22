// Demand forecast and reorder suggestion. This is a statistical model (simple exponential smoothing),
// not machine learning: every number it produces can be explained from the sales history.

export interface ForecastInput {
  /** Units sold per day, oldest first. */
  daily: number[];
  /**
   * Per day, whether there was stock to sell. Days with no stock are skipped: zero sales on those days
   * say nothing about demand (a stock-out would otherwise drag the forecast towards zero).
   */
  available?: boolean[];
  stock: number;
  onOrder: number;
  leadTimeDays: number;
  /** Days between two orders to the same supplier. */
  reviewDays?: number;
  /** Smoothing factor: higher reacts faster to recent days. */
  alpha?: number;
  /** z for the service level: 1.65 ≈ 95 % of cycles without a stock-out, if demand is roughly normal. */
  z?: number;
}

export interface Forecast {
  /** Expected units per day. */
  perDay: number;
  /** Mean absolute error of one-day-ahead forecasts over the last 14 days (backtest). */
  mae: number;
  /** Standard deviation of those one-day-ahead errors. */
  sd: number;
  /** Days the current stock lasts at the forecast rate; null when nothing is selling. */
  daysOfCover: number | null;
  safetyStock: number;
  /** Stock wanted at the moment of ordering: demand over lead time + review period, plus safety stock. */
  target: number;
  suggestedQty: number;
  /** Not enough history to trust the numbers (fewer than 14 days with stock on hand). */
  lowData: boolean;
  /** Days left out because there was no stock. */
  skippedDays: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function smooth(daily: number[], alpha = 0.3): { level: number; errors: number[] } {
  if (daily.length === 0) return { level: 0, errors: [] };
  const warm = daily.slice(0, Math.min(7, daily.length));
  let level = warm.reduce((s, v) => s + v, 0) / warm.length;
  const errors: number[] = [];
  for (const v of daily) {
    errors.push(v - level);
    level = alpha * v + (1 - alpha) * level;
  }
  return { level, errors };
}

export function forecast(input: ForecastInput): Forecast {
  const { daily, stock, onOrder, leadTimeDays } = input;
  const reviewDays = input.reviewDays ?? 7;
  const z = input.z ?? 1.65;
  const usable = input.available ? daily.filter((_, i) => input.available![i] !== false) : daily;
  const { level, errors } = smooth(usable, input.alpha ?? 0.3);
  const recent = errors.slice(-14);
  const mae = recent.length ? recent.reduce((s, e) => s + Math.abs(e), 0) / recent.length : 0;
  const mean = recent.length ? recent.reduce((s, e) => s + e, 0) / recent.length : 0;
  const sd = recent.length > 1 ? Math.sqrt(recent.reduce((s, e) => s + (e - mean) ** 2, 0) / (recent.length - 1)) : 0;
  const cover = Math.max(1, leadTimeDays + reviewDays);
  const safetyStock = Math.ceil(z * sd * Math.sqrt(cover));
  const target = Math.ceil(level * cover) + safetyStock;
  return {
    perDay: round1(level),
    mae: round1(mae),
    sd: round1(sd),
    daysOfCover: level > 0.05 ? Math.floor(Math.max(0, stock) / level) : null,
    safetyStock,
    target,
    suggestedQty: Math.max(0, target - Math.max(0, stock) - onOrder),
    lowData: usable.length < 14,
    skippedDays: daily.length - usable.length,
  };
}
