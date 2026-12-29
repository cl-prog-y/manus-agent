// Type declarations for warp.js (TypeScript compatibility).
export function hasPasswordlessSudo(): Promise<boolean>;

export function findWarpCli(): string;

export async function getWarpStatus(): Promise<{
  available: boolean;
  connected: boolean;
  cli: string;
  message: string;
}>;

export async function installWarp(): Promise<
  | { already: true }
  | { installed: true; method?: string; local?: boolean; note?: string }
>;

export async function connectWarp(): Promise<{ ip: string; log: string[] }>;

export async function disconnectWarp(): Promise<{ ok: boolean }>;

export const WARP_PROXY: string;

export async function fetchViaProxy(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | null;
    timeoutMs?: number;
  }
): Promise<{ status: number; headers: Record<string, string>; text: string }>;