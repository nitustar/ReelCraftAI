// Persistent, retry-capable job queue with exponential backoff and file-locked updates.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { channelDataDir, getActiveChannel, readJSON, writeJSON, withFileLock } from "./store.mjs";
import { redactSecrets } from "./logger.mjs";

function queuePath(channelId = getActiveChannel()) {
  return join(channelDataDir(channelId), "job-queue.json");
}

export async function listJobs(channelId = getActiveChannel()) {
  return readJSON(queuePath(channelId), []);
}

export async function enqueueJob({
  type,
  channelId = getActiveChannel(),
  runId,
  step,
  payload = {},
  maxAttempts = 3,
  delayMs = 0,
}) {
  return withFileLock(`queue-${channelId}`, () => {
    const p = queuePath(channelId);
    const jobs = readJSON(p, []);
    const job = {
      id: `job_${Date.now()}_${randomBytes(3).toString("hex")}`,
      type,
      channelId,
      runId: runId || null,
      step: step || null,
      payload,
      status: "pending",
      attempts: 0,
      maxAttempts,
      nextRunAt: Date.now() + delayMs,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastError: null,
    };
    jobs.push(job);
    writeJSON(p, jobs);
    return job;
  });
}

export async function claimNextJob(channelId = getActiveChannel()) {
  return withFileLock(`queue-${channelId}`, () => {
    const p = queuePath(channelId);
    const jobs = readJSON(p, []);
    const now = Date.now();
    const job = jobs.find((j) => j.status === "pending" && j.nextRunAt <= now);
    if (!job) return null;
    job.status = "running";
    job.attempts += 1;
    job.updatedAt = new Date().toISOString();
    writeJSON(p, jobs);
    return job;
  });
}

export async function completeJob(jobId, channelId = getActiveChannel()) {
  return withFileLock(`queue-${channelId}`, () => {
    const p = queuePath(channelId);
    const jobs = readJSON(p, []);
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return null;
    job.status = "done";
    job.updatedAt = new Date().toISOString();
    writeJSON(p, jobs);
    return job;
  });
}

export async function failJob(jobId, error, { channelId = getActiveChannel(), baseBackoffMs = 5000 } = {}) {
  return withFileLock(`queue-${channelId}`, () => {
    const p = queuePath(channelId);
    const jobs = readJSON(p, []);
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return null;
    job.lastError = redactSecrets(error?.message || String(error));
    job.updatedAt = new Date().toISOString();
    if (job.attempts >= job.maxAttempts) {
      job.status = "failed";
    } else {
      job.status = "pending";
      job.nextRunAt = Date.now() + baseBackoffMs * Math.pow(2, job.attempts - 1);
    }
    writeJSON(p, jobs);
    return job;
  });
}
