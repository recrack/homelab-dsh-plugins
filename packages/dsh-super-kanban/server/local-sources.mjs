import { homedir } from "node:os";
import fs from "node:fs";
import { sqliteAdapters, localWorkspaceUri } from "./sqlite-adapters.mjs";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";

import { claudeRows } from "./claude-index.mjs";
import { LOCAL_TOOLS, SOURCE_LIMIT, normalizeRefs, validDirectory, validSourceId, indexDirectory } from "./source-records.mjs";
export { LOCAL_TOOLS, SOURCE_LIMIT, REF_LIMIT, FILE_LIMIT, normalizeRefs, normalizeConnections, validDirectory, sourceKey, localFileRecord } from "./source-records.mjs";

const DAY = 86400000;
const CLOCK_SKEW_MS = 5 * 60000;
export async function readLocalIndex({ tool, directory, discover = false, ids, matchOnly = false, matchDirectories, page, importSince, partialLinked = false }, { home = homedir(), env = process.env, now = Date.now() } = {}) {
  if (matchDirectories !== undefined && (!Array.isArray(matchDirectories) || !matchDirectories.length ||
      matchDirectories.length > SOURCE_LIMIT || !matchDirectories.every(validDirectory))) throw new Error("invalid");
  if (!LOCAL_TOOLS.includes(tool) || (!discover && !matchDirectories && !validDirectory(directory))) throw new Error("invalid");
  const linkedIds = Array.isArray(ids) && !discover ? new Set(ids.filter(validSourceId)) : null;
  if (partialLinked && (tool !== "claude" || !linkedIds || discover || matchOnly || matchDirectories || page)) throw new Error("invalid");
  if (linkedIds && !linkedIds.size) return { rows: [], more: false };
  const intake = importSince !== undefined;
  if (intake && (!Number.isSafeInteger(importSince) || importSince <= 0 || !directory || discover ||
      linkedIds || matchOnly || matchDirectories || page?.filter !== "new" || page.allTime)) throw new Error("invalid");
  const since = intake ? Math.max(importSince, now - 7 * DAY) : linkedIds || page?.allTime ? 1 : Math.max(1, now - 7 * DAY);
  const until = intake ? now : now + CLOCK_SKEW_MS;
  directory = indexDirectory(directory);
  const normalizedMatchDirs = matchDirectories ? [...new Set(matchDirectories.map(indexDirectory).filter(Boolean))] : null;
  const query = String(page?.query || "").toLowerCase();
  const owned = new Set(page?.owned || []), ignored = new Set(page?.ignored || []);
  const includeId = id => {
    if (!page) return true;
    const status = ignored.has(id) ? "ignored" : owned.has(id) ? "linked" : "new";
    return page.filter === "all" ? status !== "ignored" : status === page.filter;
  };
  const matchesText = (id, title) => !query || `${title || ""} ${id}`.toLowerCase().includes(query);
  let rows, partial;
  if (tool === "claude") {
    try {
      if (normalizedMatchDirs) {
        let denied = false;
        const directories = normalizedMatchDirs.filter(dir => {
          const check = { folders:true };
          const found = claudeRows(home, env, dir, since, until, null, true, null, includeId, matchesText, check).length > 0;
          if (!found && check.denied) denied = true; // one confirmed match is enough for this directory
          return found;
        });
        return { directories, ...(denied ? { warning:"permission" } : {}) };
      }
      partial = discover || partialLinked ? { folders:discover } : undefined;
      rows = claudeRows(home, env, discover ? null : directory, since, until, linkedIds, matchOnly, page, includeId, matchesText, partial);
    }
    catch (error) { if (error.code === "ENOENT") throw new Error("missing"); throw error; }
    if (matchOnly) return { matched: rows.length > 0 };
  } else {
    const adapter = sqliteAdapters[tool];
    let file;
    try {
      file = adapter.file(home, env);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("incompatible"), { code: "ELOOP" });
      fs.accessSync(file, fs.constants.R_OK);
    }
    catch (error) { if (error.code === "ENOENT") throw new Error("missing"); throw error; }
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=1500; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
      if (tool === "workbuddy" && db.prepare("SELECT DISTINCT user_id FROM sessions WHERE user_id IS NOT NULL AND trim(user_id) <> '' LIMIT 2").all().length > 1) throw new Error("accounts");
      const spec = { ...adapter, ...adapter.schema?.(db) };
      db.function("index_directory", { deterministic: true }, indexDirectory);
      if (tool === "antigravity") db.function("local_directory", { deterministic: true }, localWorkspaceUri);
      const raw = spec.time;
      // These two adapters have no unit-qualified timestamp column. Ten-digit
      // whole numbers are modern Unix seconds; never reinterpret tiny historical
      // sentinels, fractional values, text, or fields whose schema declares ms.
      const at = spec.mixedEpoch ? `(CASE WHEN ${raw} BETWEEN 1000000000 AND 9999999999 THEN ${raw} * 1000 ELSE ${raw} END)` : raw;
      // Keep raw range predicates available to an index before sorting the
      // merged units. Recheck the normalized value against the *exact* window:
      // a second-precision event must not jump a subsecond intake-consent floor.
      const rawRange = spec.mixedEpoch ? ` AND (${raw} BETWEEN ? AND ? OR ${raw} BETWEEN ? AND ?)` : "";
      const times = spec.mixedEpoch ? [since, until, Math.ceil(since / 1000), Math.floor(until / 1000), since, until] : [since, until];
      const dir = tool === "antigravity" ? spec.directory : `index_directory(${spec.directory})`;
      const previewLimit = SOURCE_LIMIT + 1;
      // Apply identical eligibility rules before pagination in all three views.
      // One Antigravity conversation can deliberately span several workspaces.
      // Keep it browsable everywhere but never guess a destination for automatic intake.
      const singleHome = intake && tool === "antigravity"
        ? " AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(workspace_uris) THEN CASE WHEN json_type(workspace_uris) = 'array' THEN workspace_uris END END) AS peer WHERE peer.type <> 'text' OR local_directory(peer.value) IS NOT local_directory(dirs.value))" : "";
      const from = `FROM ${spec.table} WHERE ${spec.visible}${singleHome}${rawRange} AND ${at} BETWEEN ? AND ?
        AND typeof(${raw}) IN ('integer','real') AND cast(${raw} AS INTEGER) = ${raw}
        AND typeof(${spec.id}) = 'text' AND length(${spec.id}) BETWEEN 1 AND 160
        AND instr(${spec.id},char(0)) = 0 AND ${spec.id} NOT GLOB '*[^a-zA-Z0-9_.-]*'`;
      const title = spec.title || "title";
      if (matchOnly || discover || matchDirectories) {
        // Validate title compatibility without retrieving titles during discovery.
        db.prepare(`SELECT ${title} FROM ${spec.table} LIMIT 0`);
      }
      if (normalizedMatchDirs) {
        const placeholders = normalizedMatchDirs.map(() => "?").join(",");
        const matches = db.prepare(`SELECT DISTINCT ${dir} AS directory ${from} AND ${dir} IN (${placeholders})`)
          .all(...times, ...normalizedMatchDirs);
        return { directories: matches.map((row) => row.directory) };
      }
      if (matchOnly) {
        const found = db.prepare(`SELECT 1 ${from} AND ${dir} = ? LIMIT 1`).get(...times, directory);
        return { matched: Boolean(found) };
      }
      if (discover) {
        rows = db.prepare(`SELECT ${dir} AS directory, max(${at}) AS at ${from}
          AND ${dir} IS NOT NULL GROUP BY ${dir} ORDER BY at DESC, directory LIMIT ?`).all(...times, previewLimit);
      } else {
        const displayTitle = `CASE WHEN typeof(${title}) = 'text' THEN substr(${title},1,160) END`;
        if (page) db.function("source_include", { deterministic: true }, (id, label) => Number(includeId(id) && matchesText(id, label)));
        const select = `SELECT DISTINCT ${spec.id} AS id, ${displayTitle} AS title, ${at} AS at ${from} AND ${dir} = ?` +
          (page ? ` AND source_include(${spec.id}, ${displayTitle}) = 1` : "");
        if (linkedIds) {
          rows = [];
          const keys = [...linkedIds];
          for (let offset = 0; offset < keys.length; offset += 200) {
            const chunk = keys.slice(offset, offset + 200);
            const params = chunk.map(() => "?").join(",");
            rows.push(...db.prepare(`${select} AND ${spec.id} IN (${params})`).all(...times, directory, ...chunk));
          }
        } else rows = db.prepare(`${select} ORDER BY at DESC, ${spec.id} LIMIT ? OFFSET ?`)
          .all(...times, directory, previewLimit, page?.offset || 0);
      }
    } finally { db.close(); }
  }
  const more = !linkedIds && rows.length > SOURCE_LIMIT;
  const warning = partial?.denied ? { warning:"permission" } : {};
  if (discover) return { more, ...warning, directories: rows.slice(0, SOURCE_LIMIT).map(({ directory, at }) => ({ directory, at })) };
  return { more, ...warning, rows: normalizeRefs((linkedIds ? rows : rows.slice(0, SOURCE_LIMIT)).map((row) => ({
    tool, directory, nativeId: row.id, title: row.title || row.id, at: row.at,
    titleFallback: row.titleFallback === true || !row.title?.trim(),
  }))) };
}

// Keep file parsing, SQLite locks and large indexes off the host event loop.
export function previewLocalIndex(input, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const cancelled = () => signal?.reason ?? new DOMException("Aborted", "AbortError");
    if (signal?.aborted) return reject(cancelled());
    let settled = false;
    const worker = new Worker(new URL(import.meta.url), { workerData: { ...input, localSource: true } });
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      fn(value);
    };
    const terminate = () => { void worker.terminate().catch(() => {}); };
    const abort = () => { done(reject, cancelled()); terminate(); };
    const timer = setTimeout(() => { done(reject, new Error("timeout")); terminate(); }, 8000);
    timer.unref?.();
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (result) => {
      if (result.error) done(reject, new Error(result.error));
      else done(resolve, result);
    });
    worker.once("error", (error) => { done(reject, error); terminate(); });
    worker.once("exit", () => done(reject, new Error("incompatible")));
  });
}
if (!isMainThread && parentPort && workerData?.localSource === true) {
  try { parentPort.postMessage(await readLocalIndex(workerData)); }
  catch (error) {
    let reason = ["missing", "accounts"].includes(error.message) ? error.message : "incompatible";
    const sqliteCode = error.errcode & 255;
    if (["EACCES", "EPERM"].includes(error.code) || [3, 8, 14, 23].includes(sqliteCode)) reason = "permission";
    if ([5, 6].includes(sqliteCode)) reason = "locked";
    parentPort.postMessage({ error: reason });
  }
}
