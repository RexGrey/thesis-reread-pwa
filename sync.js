import { hasPractice } from "./practice.js";

// Synchronization only uses the GitHub API for the configured private repository.
const INBOX = "flagship-deep-research/research-observatory/workstation-v1/reread-inbox/";
const RAW = "application/vnd.github.raw+json";
function request(cfg, path, options = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(cfg.repo) || cfg.repo.split("/").some((s) => /^\.+$/u.test(s))) {
    throw new Error("仓库名请使用 用户名/仓库名 格式。");
  }
  return fetch("https://api.github.com/repos/" + cfg.repo + path, {
    cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(25_000),
    ...options,
    headers: {
      "Authorization": "Bearer " + cfg.token,
      "Accept": "application/vnd.github+json",
      ...options.headers,
    },
  });
}

export async function verifyPrivate(cfg) {
  const result = await request(cfg, "");
  if (!result.ok) throw new Error("无法核对私有仓库（HTTP " + result.status + "），请检查仓库名称与令牌权限。");
  const repo = await result.json();
  if (repo.private !== true || repo.full_name?.toLowerCase() !== cfg.repo.toLowerCase()) {
    throw new Error("仅允许连接指定的私有仓库，请检查仓库名称与可见性。");
  }
}

function readFile(cfg, name) {
  return request(cfg, "/contents/" + INBOX + name + "?ref=" + encodeURIComponent(cfg.branch || "main"), {
    headers: { "Accept": RAW },
  });
}

export async function pullSnapshot(cfg, requirePractice = false) {
  await verifyPrivate(cfg);
  const res = await readFile(cfg, "deck-snapshot.json");
  if (!res.ok) throw new Error("拉取失败（HTTP " + res.status + "），请核对分支与私有仓库中的卡包。");
  const data = await res.json();
  const r = data?.reread;
  if (!r || ![r.cards, r.decks, r.reading_modes, r.scales].every(Array.isArray) || !r.cards.length ||
    ((requirePractice || r.practice || r.cards.some((c) => c?.practice)) && !hasPractice(r))) {
    throw new Error("卡包内容不完整，仍保留此前的练习。");
  }
  return data;
}

function encode(payload) {
  // Dictation can contain CJK text and emoji.
  const bytes = new TextEncoder().encode(payload);
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw);
}

export async function pushCapture(item, cfg) {
  if (!/^cap_[\w-]+$/u.test(item.capture_id) || !Number.isFinite(Date.parse(item.created_at))) return false;
  const stamp = new Date(item.created_at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const name = "captures/" + stamp + "-" + item.capture_id + ".json";
  const payload = { ...item };
  delete payload.synced;
  delete payload.destination;
  const content = JSON.stringify(payload, null, 2) + "\n";
  const res = await request(cfg, "/contents/" + INBOX + name, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "reread(mobile): capture " + item.capture_id,
      content: encode(content),
      branch: cfg.branch || "main",
    }),
  });
  if (res.ok) return true;
  // A lost receipt is possible. Only an identical object counts as a successful retry.
  if (res.status !== 409 && res.status !== 422) return false;
  const previous = await readFile(cfg, name);
  if (!previous.ok) return false;
  const existing = await previous.json();
  return existing.capture_id === payload.capture_id &&
    Object.keys(payload).length === Object.keys(existing).length &&
    Object.entries(payload).every(([key, value]) => existing[key] === value);
}

// Serialize writes to the branch. Merge acknowledgements into the current queue so a second
// capture saved during the request can never be overwritten by an old in-memory copy.
export function makeQueueFlusher({ read, write, upload }) {
  let tail = Promise.resolve();
  return function flush() {
    const run = async () => {
      const pending = read().filter((item) => !item.synced);
      let count = 0;
      for (const item of pending) {
        try {
          if (!await upload(item)) continue;
        } catch { continue; }
        const latest = read();
        const same = latest.find((other) => other.capture_id === item.capture_id && other.created_at === item.created_at);
        if (!same || same.synced || same.raw_transcript !== item.raw_transcript) continue;
        same.synced = true;
        write(latest);
        count++;
      }
      return count;
    };
    tail = tail.then(run, run);
    return tail;
  };
}

// One explicit, batched review transfer. Only card IDs, levels and timestamps cross devices.
// The normal capture queue never receives an empty note or a synthetic transcript.
const REVIEW_FILE = "review-state.mobile.json";
const REVIEW_SCHEMA = "thesis-reread-mobile-review.v1";
function validAssessment(id, entry) {
  return /^defense:[\w-]{1,90}$/u.test(id) &&
    [null, "again", "recall", "transfer", "defend"].includes(entry?.practice_level) &&
    typeof entry.practice_at === "string" && Number.isFinite(Date.parse(entry.practice_at));
}

export async function syncAssessments(cfg, local) {
  await verifyPrivate(cfg);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await request(cfg, "/contents/" + INBOX + REVIEW_FILE + "?ref=" + encodeURIComponent(cfg.branch || "main"));
    let sha;
    const cards = {};
    if (response.ok) {
      const file = await response.json();
      const bytes = Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0));
      const doc = JSON.parse(new TextDecoder().decode(bytes));
      if (!file.sha || doc.schema_version !== REVIEW_SCHEMA || !doc.cards || typeof doc.cards !== "object" || Array.isArray(doc.cards)) {
        throw new Error("远端自评格式有变化，已停止写入。");
      }
      sha = file.sha;
      for (const [id, item] of Object.entries(doc.cards)) {
        if (!validAssessment(id, item)) throw new Error("远端自评记录不完整，已停止写入。");
        cards[id] = { practice_level: item.practice_level, practice_at: item.practice_at };
      }
    } else if (response.status !== 404) {
      throw new Error("无法读取远端自评，请检查网络和权限。");
    }
    let changed = 0;
    for (const [id, item] of Object.entries(local)) {
      if (!validAssessment(id, item)) continue;
      if (cards[id] && Date.parse(cards[id].practice_at) >= Date.parse(item.practice_at)) continue;
      cards[id] = { practice_level: item.practice_level, practice_at: item.practice_at };
      changed++;
    }
    if (!changed) return { cards, changed };
    const result = await request(cfg, "/contents/" + INBOX + REVIEW_FILE, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "reread(mobile): sync practice self-assessments",
        content: encode(JSON.stringify({ schema_version: REVIEW_SCHEMA, cards }, null, 2) + "\n"),
        sha, branch: cfg.branch || "main",
      }),
    });
    if (result.ok) return { cards, changed };
    if (![409, 422].includes(result.status)) break;
    // The branch advanced during the write. Re-read its revision and merge once.
  }
  throw new Error("未能写入私有仓库。自评仍在本机，请稍后重试。");
}
