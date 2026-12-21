import { STORAGE_KEYS, DEFAULT_BRANCH, MAX_RECENT_SUBMISSIONS } from './constants'
import type { Settings, SolvedProblem, SubmissionRecord } from './types'

// Settings live in chrome.storage.sync (small, syncs across the user's browsers).
export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.sync.get({
    [STORAGE_KEYS.GITHUB_TOKEN]: '',
    [STORAGE_KEYS.REPO]: '',
    [STORAGE_KEYS.BRANCH]: DEFAULT_BRANCH,
  })
  return {
    token: result[STORAGE_KEYS.GITHUB_TOKEN],
    repo: result[STORAGE_KEYS.REPO],
    branch: result[STORAGE_KEYS.BRANCH] || DEFAULT_BRANCH,
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.sync.set({
    [STORAGE_KEYS.GITHUB_TOKEN]: settings.token || '',
    [STORAGE_KEYS.REPO]: settings.repo || '',
    [STORAGE_KEYS.BRANCH]: settings.branch || DEFAULT_BRANCH,
  })
}

export async function saveToken(token: string): Promise<void> {
  await chrome.storage.sync.set({ [STORAGE_KEYS.GITHUB_TOKEN]: token })
}

// Submission history can include source code, so it goes in chrome.storage.local
// to avoid chrome.storage.sync's small per-item/total quota.
export async function getRecentSubmissions(): Promise<SubmissionRecord[]> {
  const result = await chrome.storage.local.get({ [STORAGE_KEYS.SUBMISSIONS]: [] })
  return result[STORAGE_KEYS.SUBMISSIONS] as SubmissionRecord[]
}

export async function addSubmissionRecord(record: SubmissionRecord): Promise<SubmissionRecord[]> {
  const existing = await getRecentSubmissions()
  const next = [record, ...existing].slice(0, MAX_RECENT_SUBMISSIONS)
  await chrome.storage.local.set({ [STORAGE_KEYS.SUBMISSIONS]: next })
  if (record.status === 'pushed') await recordSolved(record)
  return next
}

// ---------- stats (unique problems + activity days) ----------

// Local calendar day, e.g. "2026-12-21" — used for streaks and the week view.
export function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Same problem => same key, even if it's re-solved, re-synced, or its
// difficulty bucket (part of the path) changed between pushes.
export function problemKey(record: Pick<SubmissionRecord, 'platform' | 'path' | 'title'>): string {
  const folder = record.path ? record.path.split('/').slice(-2, -1)[0] : ''
  const id = (folder || record.title || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return `${record.platform}:${id}`
}

function mergeSolved(map: Record<string, SolvedProblem>, record: SubmissionRecord): void {
  const key = problemKey(record)
  const prev = map[key]
  const languages = new Set(prev?.languages ?? [])
  if (record.language) languages.add(record.language)
  map[key] = {
    key,
    title: record.title,
    platform: record.platform,
    difficulty: record.difficulty || prev?.difficulty || 'unknown',
    languages: [...languages],
    firstSolvedAt: Math.min(prev?.firstSolvedAt ?? record.timestamp, record.timestamp),
    lastSolvedAt: Math.max(prev?.lastSolvedAt ?? record.timestamp, record.timestamp),
  }
}

async function recordSolved(record: SubmissionRecord): Promise<void> {
  const solved = await getSolvedProblems()
  const map: Record<string, SolvedProblem> = Object.fromEntries(solved.map((p) => [p.key, p]))
  mergeSolved(map, record)
  const days = new Set(await getActivityDays())
  days.add(dayKey(record.timestamp))
  await chrome.storage.local.set({
    [STORAGE_KEYS.SOLVED]: Object.values(map),
    [STORAGE_KEYS.ACTIVITY_DAYS]: [...days].sort(),
  })
}

// First run after the update: rebuild stats from whatever history exists.
async function backfillStats(): Promise<{ solved: SolvedProblem[]; days: string[] }> {
  const history = await getRecentSubmissions()
  const map: Record<string, SolvedProblem> = {}
  const days = new Set<string>()
  for (const r of [...history].reverse()) {
    if (r.status !== 'pushed') continue
    mergeSolved(map, r)
    days.add(dayKey(r.timestamp))
  }
  const solved = Object.values(map)
  const dayList = [...days].sort()
  await chrome.storage.local.set({ [STORAGE_KEYS.SOLVED]: solved, [STORAGE_KEYS.ACTIVITY_DAYS]: dayList })
  return { solved, days: dayList }
}

export async function getSolvedProblems(): Promise<SolvedProblem[]> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.SOLVED)
  if (!Array.isArray(result[STORAGE_KEYS.SOLVED])) return (await backfillStats()).solved
  return result[STORAGE_KEYS.SOLVED] as SolvedProblem[]
}

export async function getActivityDays(): Promise<string[]> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.ACTIVITY_DAYS)
  if (!Array.isArray(result[STORAGE_KEYS.ACTIVITY_DAYS])) return (await backfillStats()).days
  return result[STORAGE_KEYS.ACTIVITY_DAYS] as string[]
}

export function onStorageChanged(
  callback: (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => void,
): () => void {
  chrome.storage.onChanged.addListener(callback)
  return () => chrome.storage.onChanged.removeListener(callback)
}

export async function enqueueSubmission(item: import('./types').QueuedSubmission): Promise<void> {
  const result = await chrome.storage.local.get({ [STORAGE_KEYS.OFFLINE_QUEUE]: [] })
  const queue = result[STORAGE_KEYS.OFFLINE_QUEUE] as import('./types').QueuedSubmission[]
  const next = [item, ...queue].slice(0, 20)
  await chrome.storage.local.set({ [STORAGE_KEYS.OFFLINE_QUEUE]: next })
}

export async function getQueuedSubmissions(): Promise<import('./types').QueuedSubmission[]> {
  const result = await chrome.storage.local.get({ [STORAGE_KEYS.OFFLINE_QUEUE]: [] })
  return result[STORAGE_KEYS.OFFLINE_QUEUE]
}

export async function dequeueSubmission(id: string): Promise<void> {
  const result = await chrome.storage.local.get({ [STORAGE_KEYS.OFFLINE_QUEUE]: [] })
  const queue = result[STORAGE_KEYS.OFFLINE_QUEUE] as import('./types').QueuedSubmission[]
  await chrome.storage.local.set({ [STORAGE_KEYS.OFFLINE_QUEUE]: queue.filter(q => q.id !== id) })
}
