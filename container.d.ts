// Type declarations for container.js (TypeScript compatibility).

export const CONTAINER_IMAGES: Record<string, string>;
export const CONTAINER_VARIANTS: string[];

export function isDockerAvailable(): Promise<boolean>;
export function isUdockerAvailable(): Promise<boolean>;
export function detectRuntime(): Promise<'docker' | 'udocker' | ''>;

export async function pullImage(
  variant: string,
  runtime?: string
): Promise<{ variant: string; image: string; ok: boolean }>;

export async function createContainer(
  variant: string,
  options?: { name?: string; workspace?: string; runtime?: string }
): Promise<{ id: string; variant: string; image: string; runtime: string }>;

export async function execInContainer(
  containerId: string,
  command: string,
  options?: { runtime?: string; timeoutMs?: number }
): Promise<{ ok: boolean; code: number; output: string }>;

export async function stopContainer(
  containerId: string,
  options?: { runtime?: string }
): Promise<{ ok: boolean; output: string }>;

export async function removeContainer(
  containerId: string,
  options?: { runtime?: string }
): Promise<{ ok: boolean; output: string }>;

export async function listContainers(
  options?: { runtime?: string }
): Promise<{ id: string; image: string; name: string; status: string }[]>;

export async function inspectContainer(
  containerId: string,
  options?: { runtime?: string }
): Promise<{ id: string; status: string; image: string } | null>;

export async function runInSandbox(
  variant: string,
  command: string,
  options?: { workspace?: string; runtime?: string; timeoutMs?: number }
): Promise<{ ok: boolean; code: number; output: string }>;

export async function ensureImage(
  variant: string,
  options?: { runtime?: string }
): Promise<{ variant: string; image: string; pulled: boolean }>;
