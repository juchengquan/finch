// shared/types/exchangeRates.ts — a stored exchange rate.

export interface ExchangeRate {
  date: string;
  currency: string;
  rate: number;
  source: string | null;
}
