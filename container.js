// Container sandbox support for the Manus agent.
// Runs code in isolated Docker (or udocker) containers for Alpine, Debian, Kali.
// Zero npm dependencies: uses child_process to call the container runtime.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Supported container images. Alpine is smallest; Debian for general Linux;
// Kali for security/pentest tools.
export const CONTAINER_IMAGES = {
  alpine: 'alpine:latest',
  debian: 'debian:bookworm-slim',
  kali: 'kalilinux/kali-rolling:latest',
};

export const CONTAINER_VARIANTS = Object.keys(CONTAINER_IMAGES);

// ---------- Runtime detection ----------

/** Check if Docker daemon is reachable. */
export function isDockerAvailable() {
  return new Promise((resolve) => {
    execFile('docker', ['info'], { timeout: 10_000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

/** Check if udocker is installed (for non-root environments). */
export function isUdockerAvailable() {
  return new Promise((resolve) => {
    execFile('udocker', ['--version'], { timeout: 5_000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

/** Detect which container runtime is available. Returns 'docker', 'udocker', or ''. */
export async function detectRuntime() {
  if (await isDockerAvailable()) return 'docker';
  if (await isUdockerAvailable()) return 'udocker';
  return '';
}

// ---------- Image management ----------

function runRuntime(runtime, args, timeoutMs = 120_000) {
  const bin = runtime === 'udocker' ? 'udocker' : 'docker';
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      resolve({ ok: code === 0, code, output: `${stdout || ''}${stderr || ''}` });
    });
  });
}

/** Pull a container image for a variant. */
export async function pullImage(variant, runtime = 'docker') {
  const image = CONTAINER_IMAGES[variant];
  if (!image) throw new Error(`Unknown variant: ${variant}. Use: ${CONTAINER_VARIANTS.join(', ')}`);
  const args = runtime === 'udocker'
    ? ['pull', image]
    : ['pull', image];
  const res = await runRuntime(runtime, args, 600_000);
  if (!res.ok) throw new Error(`Failed to pull ${image}: ${res.output.trim().slice(0, 300)}`);
  return { variant, image, ok: true };
}

// ---------- Container lifecycle ----------

/** Create and start a container. Returns container ID. */
export async function createContainer(variant, { name = '', workspace = '', runtime = 'docker' } = {}) {
  const image = CONTAINER_IMAGES[variant];
  if (!image) throw new Error(`Unknown variant: ${variant}. Use: ${CONTAINER_VARIANTS.join(', ')}`);

  const args = ['run', '-d', '--rm'];
  if (name) args.push('--name', name);
  // Mount workspace if provided.
  if (workspace) args.push('-v', `${workspace}:/workspace`, '-w', '/workspace');
  // Alpine needs a shell to stay alive; others have default entrypoints.
  if (variant === 'alpine') args.push(image, 'tail', '-f', '/dev/null');
  else args.push(image, 'sleep', 'infinity');

  const res = await runRuntime(runtime, args, 60_000);
  if (!res.ok) throw new Error(`Failed to create container: ${res.output.trim().slice(0, 300)}`);
  const id = res.output.trim().split('\n').pop().trim();
  if (!id) throw new Error('Container created but no ID returned.');
  return { id, variant, image, runtime };
}

/** Execute a command in a running container. Returns { ok, output, code }. */
export async function execInContainer(containerId, command, { runtime = 'docker', timeoutMs = 60_000 } = {}) {
  const args = ['exec', containerId, 'sh', '-c', command];
  const res = await runRuntime(runtime, args, timeoutMs);
  return { ok: res.ok, code: res.code, output: res.output };
}

/** Stop a running container. */
export async function stopContainer(containerId, { runtime = 'docker' } = {}) {
  const args = ['stop', containerId];
  const res = await runRuntime(runtime, args, 30_000);
  return { ok: res.ok, output: res.output };
}

/** Remove a container (force). */
export async function removeContainer(containerId, { runtime = 'docker' } = {}) {
  const args = ['rm', '-f', containerId];
  const res = await runRuntime(runtime, args, 30_000);
  return { ok: res.ok, output: res.output };
}

/** List running containers. */
export async function listContainers({ runtime = 'docker' } = {}) {
  const args = ['ps', '--format', '{{.ID}}\t{{.Image}}\t{{.Names}}\t{{.Status}}'];
  const res = await runRuntime(runtime, args, 15_000);
  if (!res.ok) return [];
  return res.output.trim().split('\n').filter(Boolean).map((line) => {
    const [id, image, name, status] = line.split('\t');
    return { id, image, name, status };
  });
}

/** Get container info (inspect). */
export async function inspectContainer(containerId, { runtime = 'docker' } = {}) {
  const args = ['inspect', containerId, '--format', '{{.State.Status}}\t{{.Config.Image}}'];
  const res = await runRuntime(runtime, args, 15_000);
  if (!res.ok) return null;
  const [status, image] = res.output.trim().split('\t');
  return { id: containerId, status, image };
}

// ---------- High-level sandbox API ----------

/**
 * Run a command in a fresh container sandbox and clean up.
 * Returns { ok, output, code }.
 */
export async function runInSandbox(variant, command, { workspace = '', runtime = 'docker', timeoutMs = 120_000 } = {}) {
  const container = await createContainer(variant, { workspace, runtime });
  try {
    return await execInContainer(container.id, command, { runtime, timeoutMs });
  } finally {
    await removeContainer(container.id, { runtime }).catch(() => {});
  }
}

/**
 * Ensure an image is available, pulling if needed.
 */
export async function ensureImage(variant, { runtime = 'docker' } = {}) {
  const image = CONTAINER_IMAGES[variant];
  if (!image) throw new Error(`Unknown variant: ${variant}`);
  // Check if image exists locally.
  const res = await runRuntime(runtime, ['images', '-q', image], 15_000);
  if (res.ok && res.output.trim()) return { variant, image, pulled: false };
  await pullImage(variant, runtime);
  return { variant, image, pulled: true };
}
