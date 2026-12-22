export type IntegrationCapability =
  | "markets"
  | "ticker"
  | "ohlcv"
  | "orderBook"
  | "trades"
  | "accountRead"
  | "websocket";

export type IntegrationErrorCode =
  | "authentication"
  | "permission"
  | "rate_limit"
  | "network"
  | "invalid_request"
  | "unsupported"
  | "provider"
  | "runtime";

export interface ExchangeDescriptor {
  id: string;
  name: string;
  vendor: string;
  license: string;
  marketTypes: string[];
  capabilities: IntegrationCapability[];
  restAvailable: boolean;
  websocketAvailable: boolean;
}

export interface ConnectionMetadata {
  id: string;
  exchangeId: string;
  label: string;
  hasCredentials: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionStatus extends ConnectionMetadata {
  connected: boolean;
  marketCount: number;
  accountReadAvailable: boolean;
  accountReadStatus: "not_configured" | "verified" | "unverified";
  accountReadMessage?: string | null;
  liveOrderExecution: false;
}

export interface IntegrationCredentials {
  apiKey: string;
  secret: string;
  passphrase?: string;
}

export interface IntegrationMarket {
  id?: string;
  symbol: string;
  base: string;
  quote: string;
  type: string;
  spot: boolean;
  swap: boolean;
  future: boolean;
  option: boolean;
  contract: boolean;
  active?: boolean | null;
  linear?: boolean | null;
  inverse?: boolean | null;
  taker?: number | null;
  maker?: number | null;
  limits: {
    amount: { min?: number | null; max?: number | null };
    price: { min?: number | null; max?: number | null };
    cost: { min?: number | null; max?: number | null };
  };
  precision: {
    amount?: number | null;
    price?: number | null;
  };
}

export interface IntegrationTicker {
  symbol: string;
  timestamp?: number | null;
  datetime?: string | null;
  high?: number | null;
  low?: number | null;
  bid?: number | null;
  ask?: number | null;
  open?: number | null;
  close?: number | null;
  last?: number | null;
  change?: number | null;
  percentage?: number | null;
  baseVolume?: number | null;
  quoteVolume?: number | null;
}

export interface IntegrationTrade {
  id?: string | null;
  order?: string | null;
  symbol: string;
  timestamp?: number | null;
  datetime?: string | null;
  type?: string | null;
  side?: string | null;
  takerOrMaker?: string | null;
  price?: number | null;
  amount?: number | null;
  cost?: number | null;
}

export interface IntegrationOrderBook {
  symbol?: string | null;
  timestamp?: number | null;
  datetime?: string | null;
  nonce?: number | null;
  bids: [number, number][];
  asks: [number, number][];
}

export interface IntegrationBalance {
  free: Record<string, number>;
  used: Record<string, number>;
  total: Record<string, number>;
}

export type IntegrationCandle = { time: number; open: number; high: number; low: number; close: number; volume: number };

export interface IntegrationStreamEvent {
  streamId: string;
  connectionId: string;
  exchangeId: string;
  streamType: "ticker" | "orderBook" | "trades" | "ohlcv";
  symbol: string;
  status: "connecting" | "data" | "error" | "stopped";
  payload?: IntegrationTicker | IntegrationOrderBook | IntegrationTrade[] | IntegrationCandle[] | null;
  error?: string | null;
  receivedAt: number;
}

export interface ProviderError {
  code: IntegrationErrorCode;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
}
