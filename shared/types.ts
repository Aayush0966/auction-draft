export type Phase = 'lobby' | 'auction' | 'reveal' | 'vote' | 'results' | 'final';

export interface Pick {
  t: string;
  p: number;
}

export interface PubPlayer {
  name: string;
  money: number;
  slots: Pick[];
  pitch?: number[];
  formation?: string;
  pts: number;
  on: boolean;
  reconnecting: boolean;
  voted: boolean;
  passed: boolean;
}

export interface AuctionPoolItem {
  name: string;
  status: 'sold' | 'unsold' | 'live' | 'upcoming';
  price: number;
  mine: boolean;
}

export interface AuctionRound {
  key: string;
  name: string;
  blurb: string;
  pool: AuctionPoolItem[];
}

export interface View {
  pid: string;
  code: string;
  ver?: number;
  phase: Phase;
  you: number;
  host: number;
  theme: string;
  themes: string[];
  round: number;
  rounds: number;
  slots: number;
  budget: number;
  lot: { n: number; of: number; name: string } | null;
  /** Football: the auction's rounds (legends, superstars, squad players) with each round's pool. */
  auctionRounds?: AuctionRound[] | null;
  /** Index into auctionRounds of the round being auctioned now, or -1. */
  auctionRound?: number;
  /** Set while a new round's pool is on show before bidding opens. */
  roundIntro?: { round: number; remainingMs: number; durationMs: number } | null;
  bid: number;
  lead: number;
  turn: number;
  cap: number;
  sold: { w: number; price: number } | null;
  soldElapsedMs?: number;
  soldDurationMs?: number;
  rv: number;
  players: PubPlayer[];
  myVote: number;
  votes: number[] | null;
  gain: number[] | null;
  aiVote?: number;
  aiReason?: string;
  aiModel?: string;
}
