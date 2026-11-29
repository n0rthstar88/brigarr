/** Phase 7c: what Brigarr's status page tells Checkmk. */
export type PartState = 'ok' | 'warn' | 'crit';
export interface StatusPart { state: PartState; text: string }
export interface TrafficMinute { minute: string; requests: number; topIp: string | null; topIpCount: number; nonUs: number; failedSignIns: number }
export interface TrafficSnapshot { at: string; minutes: TrafficMinute[] }
export interface TrafficWorst { requests: number; topIp: string | null; topIpCount: number; nonUs: number; failedSignIns15: number }
export interface StatusAnswer {
  version: string;
  parts: Record<string, StatusPart>;
  traffic: { state: PartState; text: string; worst: TrafficWorst } | null;
}
