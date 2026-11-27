export type Phase = 'lobby' | 'auction' | 'reveal' | 'vote' | 'results' | 'final';

export interface Pick {
  t: string;
  p: number;
}

export interface PubPlayer {
  name: string;
  money: number;
  slots: Pick[];
  pts: number;
  on: boolean;
  reconnecting: boolean;
  voted: boolean;
  passed: boolean;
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
  lot: { n: number; of: number; name: string } | null;
  bid: number;
  lead: number;
  turn: number;
  cap: number;
  sold: { w: number; price: number } | null;
  rv: number;
  players: PubPlayer[];
  myVote: number;
  votes: number[] | null;
  gain: number[] | null;
}
