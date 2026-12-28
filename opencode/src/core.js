// GENERATED from hooks/register.tsx by scripts/build-core.ts. Do not edit: run "bun run core".
export function createCore(h) {
const NAME = "gh-desk";
const SESSION_MS = 15000;
const CLOSE_W = 6;
let sessionTimer = null;
const PANE = "github";
const TITLE = "GitHub";
const RUNS = { plugin: "gh-desk", key: "runs" };
const CLOCK = { plugin: "gh-desk", key: "clock" };
const WATCHING = { plugin: "gh-desk", key: "watching" };
const LOCAL = { plugin: "gh-desk", key: "local" };
const OPEN = { plugin: "gh-desk", key: "open" };
const OPEN_COMMITS = { plugin: "gh-desk", key: "openCommits" };
const SECTIONS = { plugin: "gh-desk", key: "sections" };
const SINCE = { plugin: "gh-desk", key: "since" };
const MAX_CHECK_ROWS = 6;
const SHOW_COMMITS = 2;
const HUES = ["#9333ea", "#0d9488", "#2563eb", "#ea580c", "#db2777", "#eab308"];
function huesFor(repos) {
  const out = new Map;
  const used = new Set;
  for (const repo of [...repos].sort()) {
    let h = 0;
    for (const ch of repo)
      h = h * 31 + ch.charCodeAt(0) >>> 0;
    let i = h % HUES.length;
    for (let k = 0;k < HUES.length && used.has(i); k += 1)
      i = (i + 1) % HUES.length;
    used.add(i);
    out.set(repo, HUES[i]);
  }
  return out;
}
const PROBLEM = { plugin: "gh-desk", key: "problem" };
const REPOS = { plugin: "gh-desk", key: "repos" };
const KNOWN = { plugin: "gh-desk", key: "known" };
const API = "https://api.github.com";
const POLL_MS = 5000;
const TICK_MS = 1000;
const GRACE_MS = 150000;
const SLACK_MS = 20000;
const LATE_MS = 10 * 60000;
const BAND_HOLD_MS = 60000;
const KEEP_RUNS_PER_REPO = 6;
const INFO_MS = 60000;
const SKIP_LOOK_MS = 20000;
const KEEP_COMMITS = 5;
const KEEP_PULLS = 5;
const ASK_PULLS = 20;
const BAD = "red";
const LIVE = "blue";
let home = "";
let token = null;
let runs = [];
let watches = new Map;
let poller = null;
let ticker = null;
let polling = false;
let sessionKey = "";
let sessionSince = 0;
const STORE_TTL_MS = 3 * 24 * 3600 * 1000;
function branchesFrom(raw) {
  const all = raw?.branches;
  if (!all || typeof all !== "object")
    return;
  for (const [repo, list] of Object.entries(all)) {
    if (pushedBranch.has(repo) || !Array.isArray(list))
      continue;
    const names = list.filter((b) => typeof b === "string" && b !== "");
    if (names[0])
      pushedBranch.set(repo, names[0]);
    if (names.length > 1)
      moreBranches.set(repo, names.slice(1, 1 + KEEP_BRANCHES));
  }
}
function branchesToSave() {
  const out = {};
  for (const repo of known) {
    const list = [pushedBranch.get(repo), ...moreBranches.get(repo) ?? []].filter((b) => !!b);
    if (list.length)
      out[repo] = list;
  }
  return Object.keys(out).length ? { branches: out } : {};
}
const validSince = (v, now) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= now ? v : now;
const storedKnownOf = (raw) => Array.isArray(raw?.known) ? raw.known.filter((x) => typeof x === "string") : [];
let switching = null;
function sessionChanged($) {
  switching ??= switchSession($).finally(() => {
    switching = null;
  });
  return switching;
}
async function checkSession($) {
  if (await sessionChanged($))
    refreshRepos($).catch((err) => log($, `refresh: ${String(err)}`));
}
const TOUCH_MS = 3600000;
let storedAt = 0;
let unsaved = false;
let saveSeq = 0;
async function touchChat($) {
  if (sessionKey && (unsaved || await $.clock.now() - storedAt > TOUCH_MS))
    await saveKnown($);
}
async function switchSession($) {
  const id = await $.session.id().catch(() => "");
  if (id && !sessionKey && sessionSince) {
    let unread = false;
    const mine = await $.store.get(`s:${id}`).catch(() => {
      unread = true;
      return;
    });
    if (unread || sessionKey)
      return false;
    sessionKey = `s:${id}`;
    const saved = storedKnownOf(mine);
    known = [...new Set([...known, ...saved])];
    branchesFrom(mine);
    sessionSince = Math.min(sessionSince, validSince(mine?.since, sessionSince));
    await $.state.set(SINCE, sessionSince);
    await saveKnown($);
    syncInfoTimer($);
    if (saved.length)
      refreshRepos($).catch((err) => log($, `refresh: ${String(err)}`));
    return false;
  }
  if (!id || !sessionKey || `s:${id}` === sessionKey)
    return false;
  if (unsaved)
    await saveKnown($);
  unsaved = false;
  sessionKey = `s:${id}`;
  let unread = false;
  const raw = await $.store.get(sessionKey).catch(async (err) => {
    unread = true;
    await log($, `store: ${String(err)}`);
    return;
  });
  if (unread)
    sessionKey = "";
  sessionSince = validSince(raw?.since, await $.clock.now());
  known = storedKnownOf(raw);
  runs = [];
  spans = spans.filter((s) => s.end === 1 / 0);
  watches.clear();
  pushedBranch.clear();
  moreBranches.clear();
  pushedFrom.clear();
  ownPulls.clear();
  toldMerges.clear();
  branchesFrom(raw);
  branchHead.clear();
  staleJobs.clear();
  seen.clear();
  pendingRefresh.clear();
  pollFails.clear();
  pollPause.clear();
  localDirs.clear();
  askedPulls.clear();
  await $.state.set(SINCE, sessionSince);
  await $.state.set(REPOS, []);
  await $.state.set(LOCAL, {});
  await saveKnown($);
  await publish($);
  syncInfoTimer($);
  return true;
}
async function saveKnown($) {
  await $.state.set(KNOWN, known);
  if (!sessionKey)
    return;
  const at = await $.clock.now();
  const key = sessionKey;
  const seq = ++saveSeq;
  try {
    await $.store.set(key, { since: sessionSince, known, at, ...branchesToSave() });
    if (seq === saveSeq) {
      storedAt = at;
      unsaved = false;
    }
  } catch (err) {
    const first = !unsaved;
    if (key === sessionKey)
      unsaved = true;
    if (first)
      await log($, `store: ${String(err)}`);
  }
}
async function pruneStore($, now) {
  try {
    for (const key of await $.store.keys()) {
      if (key === "known")
        await $.store.delete(key);
      if (key.startsWith("p:")) {
        const c = await $.store.get(key);
        if (typeof c?.at !== "number" || now - c.at > CLAIM_TTL_MS)
          await $.store.delete(key);
        continue;
      }
      if (!key.startsWith("s:") || key === sessionKey)
        continue;
      const v = await $.store.get(key);
      if (!v || typeof v.at !== "number" || now - v.at > STORE_TTL_MS)
        await $.store.delete(key);
    }
  } catch (err) {
    await log($, `prune: ${String(err)}`);
  }
}
function openPane($) {
  $.ui.open({ id: PANE, title: TITLE }).catch((err) => log($, `open: ${String(err)}`));
}
let known = [];
let infoTimer = null;
let refreshing = false;
const homeOf = (root) => {
  const p = root.replace(/\\/g, "/");
  const m = /^([A-Za-z]:\/Users\/[^/]+|\/Users\/[^/]+|\/home\/[^/]+)/.exec(p);
  return m ? m[1] : p.split("/.claude/")[0] ?? "";
};
async function homeFolder($) {
  const named = [await $.env.get("USERPROFILE").catch(() => {
    return;
  }), await $.env.get("HOME").catch(() => {
    return;
  })];
  for (const raw of named) {
    const v = String(raw ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const p = v.replace(/^\/(?:cygdrive\/)?([a-zA-Z])(?=\/)/, (_, d) => `${d.toUpperCase()}:`);
    if (/^(?:[A-Za-z]:)?\/[^/]/.test(p))
      return p;
  }
  return homeOf($.plugin.root);
}
let logQueue = Promise.resolve();
async function log($, line) {
  const stamp = new Date().toISOString();
  const job = logQueue.then(() => writeLog($, `${stamp} ${redact(line)}`));
  logQueue = job;
  await job;
}
async function writeLog($, entry) {
  try {
    const path = `${home}/.claude/mods-logs/${NAME}.log`;
    let old = "";
    if (await $.fs.exists(path).catch(() => false))
      old = String(await $.fs.read(path));
    const kept = old.split(`
`).slice(-200).join(`
`);
    await $.fs.write(path, `${kept}${kept && !kept.endsWith(`
`) ? `
` : ""}${entry}
`);
  } catch {}
}
const TOKEN_REJECTED_MS = 2 * 60000;
const TOKEN_MISSING_MS = 20000;
let tokenLookAt = 0;
let tokenRejected = false;
async function readToken($) {
  if (token)
    return token;
  if (await $.clock.now() < tokenLookAt)
    return null;
  const fromEnv = (await $.env.get("GITHUB_TOKEN").catch(() => {
    return;
  }))?.trim() || (await $.env.get("GH_TOKEN").catch(() => {
    return;
  }))?.trim();
  if (fromEnv) {
    token = fromEnv;
    tokenRejected = false;
    return token;
  }
  try {
    const conf = JSON.parse(String(await $.fs.read(`${home}/.claude.json`)));
    const tidy = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const root = tidy(String(await $.session.root().catch(() => "")));
    const project = root ? Object.entries(conf?.projects ?? {}).find(([dir]) => tidy(dir) === root)?.[1] : undefined;
    token = null;
    for (const at of [project, conf]) {
      token ??= /(?:github_pat_|gh[pousr]_)[A-Za-z0-9_.-]{20,}/.exec(String(at?.mcpServers?.github?.headers?.Authorization ?? ""))?.[0] ?? null;
    }
  } catch {
    token = null;
  }
  if (token)
    tokenRejected = false;
  else
    tokenLookAt = await $.clock.now() + TOKEN_MISSING_MS;
  return token;
}
const redact = (s) => s.replace(/github_pat_[\w.-]+|gh[pousr]_[\w.-]+|\b(bearer|basic|token)\s+\S+/gi, "[hidden]").replace(/\/\/[^\s/@]+@/g, "//[hidden]@");
let rateUntil = 0;
const FETCH_TIMEOUT_MS = 20000;
const NO_TOKEN = "No GitHub token: run gh auth login, or set GITHUB_TOKEN";
const TOKEN_REJECTED = "GitHub rejected the token (401)";
async function ghr($, path, quiet = false) {
  const t = await readToken($);
  if (!t) {
    await setProblem($, tokenRejected ? TOKEN_REJECTED : NO_TOKEN);
    return { status: 0, data: null };
  }
  const now = await $.clock.now();
  if (now < rateUntil)
    return { status: 429, data: null };
  let res;
  try {
    res = await Promise.race([
      $.http.fetch(`${API}${path}`, {
        headers: {
          Authorization: `Bearer ${t}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "gh-desk-mod"
        }
      }),
      $.clock.sleep(FETCH_TIMEOUT_MS).then(() => null)
    ]);
  } catch (err) {
    await log($, `GET ${path}: ${redact(String(err))}`);
    return { status: 0, data: null };
  }
  if (!res) {
    await log($, `GET ${path}: timeout`);
    return { status: 0, data: null };
  }
  const status = res.status;
  if (status === 401) {
    token = null;
    tokenRejected = true;
    tokenLookAt = now + TOKEN_REJECTED_MS;
    pullsForbidden.clear();
    await setProblem($, TOKEN_REJECTED);
    return { status, data: null };
  }
  if (status === 429 || status === 403 && (res.headers["x-ratelimit-remaining"] === "0" || res.headers["retry-after"] || /rate limit/i.test(String(res.text ?? "").slice(0, 2000)))) {
    const spent = res.headers["x-ratelimit-remaining"] === "0";
    const num = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
    const reset = spent ? num(res.headers["x-ratelimit-reset"]) * 1000 : 0;
    const retry = num(res.headers["retry-after"]) * 1000;
    rateUntil = Math.max(reset, now + (retry || 60000));
    const at = new Date(rateUntil);
    await setProblem($, `GitHub rate limit reached, resuming at ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`);
    return { status: 429, data: null };
  }
  if (!res.ok) {
    await log($, `GET ${path}: ${status}`);
    if (status === 404 && !quiet)
      await setProblem($, `No access to ${path.split("/").slice(2, 4).join("/")} (404)`);
    return { status, data: null };
  }
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    await log($, `GET ${path}: not JSON`);
    return { status: 0, data: null };
  }
  if (!quiet)
    await setProblem($, null);
  return { status, data };
}
async function gh($, path, quiet = false) {
  return (await ghr($, path, quiet)).data;
}
const commitDetails = new Map;
const SHOW_FILES = 3;
const KEEP_FILES = 50;
const pullFiles = new Map;
const pullsForbidden = new Map;
const PULLS_RETRY_MS = 10 * 60000;
const pullChecks = new Map;
const PULL_CHECKS_TTL_MS = 90000;
const defaultBranch = new Map;
const pushedBranch = new Map;
const moreBranches = new Map;
const KEEP_BRANCHES = 2;
function showBranch(repo, branch) {
  const old = pushedBranch.get(repo);
  if (old && old !== branch)
    alsoBranch(repo, old);
  pushedBranch.set(repo, branch);
}
function alsoBranch(repo, branch) {
  moreBranches.set(repo, [branch, ...(moreBranches.get(repo) ?? []).filter((b) => b !== branch)].slice(0, KEEP_BRANCHES));
}
function dropBranch(repo, branch) {
  if (pushedBranch.get(repo) === branch)
    pushedBranch.delete(repo);
  moreBranches.set(repo, (moreBranches.get(repo) ?? []).filter((b) => b !== branch));
}
const pushedFrom = new Map;
const ownPulls = new Set;
const askedPulls = new Set;
const toldMerges = new Set;
const branchHead = new Map;
const quietUntil = new Map;
function dropHeads(repo) {
  moreBranches.delete(repo);
  for (const key of [...branchHead.keys()])
    if (key.startsWith(`${repo}@`))
      branchHead.delete(key);
}
const byBot = (c) => c.committer?.type === "Bot" || /(?:\[bot\]|(?:^|[-_. ])bot)$/i.test(String(c.commit?.committer?.name ?? "").trim());
async function loadRepo($, repo) {
  if (commitDetails.size > 300)
    commitDetails.clear();
  if (pullFiles.size > 500)
    pullFiles.clear();
  if (pullChecks.size > 500)
    pullChecks.clear();
  let main = defaultBranch.get(repo);
  if (!main) {
    const { status, data: info } = await ghr($, `/repos/${repo}`, true);
    if (!info) {
      if (status === 404) {
        await forget($, repo);
        try {
          $.ui.toast(`Repository ${repo} not found on GitHub (or the token cannot read it)`);
        } catch {}
      }
      return null;
    }
    main = String(info.default_branch ?? "main");
    defaultBranch.set(repo, main);
  }
  let branch = pushedBranch.get(repo) ?? main;
  const url = (b) => `/repos/${repo}/commits?sha=${encodeURIComponent(b)}&per_page=${KEEP_COMMITS}`;
  let lr = await ghr($, url(branch), true);
  if ((lr.status === 404 || lr.status === 422) && branch !== main) {
    dropBranch(repo, branch);
    branch = main;
    lr = await ghr($, url(main), true);
  }
  if (lr.status === 404 || lr.status === 422)
    defaultBranch.delete(repo);
  const commitsDenied = !lr.data && lr.status === 403;
  if (!lr.data && !commitsDenied && ![404, 409, 422].includes(lr.status))
    return null;
  if (lr.data)
    await setProblem($, null);
  const list = lr.data;
  const { value: shownInfos = [] } = await $.state.get(REPOS);
  const shownInfo = shownInfos.find((r) => r.repo === repo);
  const lists = [{ branch, list: Array.isArray(list) ? list : [] }];
  const kept = [];
  if (Array.isArray(list)) {
    for (const b of new Set([main, ...moreBranches.get(repo) ?? []])) {
      if (b === branch)
        continue;
      const r = await ghr($, url(b), true);
      if (Array.isArray(r.data))
        lists.push({ branch: b, list: r.data });
      else if (r.status === 404 || r.status === 422) {
        if (b !== main)
          dropBranch(repo, b);
      } else
        kept.push(...(shownInfo?.commits ?? []).filter((c) => c.branch === b));
    }
  }
  const mainList = lists.find((l) => l.branch === main && main !== branch)?.list;
  if (mainList?.length) {
    const key = `${repo}@${main}`;
    const was = branchHead.get(key);
    branchHead.set(key, String(mainList[0].sha ?? ""));
    const cut = was ? mainList.findIndex((c) => String(c.sha ?? "") === was) : 0;
    const landed = mainList.slice(0, cut < 0 ? undefined : cut);
    const heads = new Set(lists.filter((l) => l.branch !== main && l.list[0]).map((l) => String(l.list[0].sha ?? "")));
    const mine = landed.some((c) => heads.has(String(c.sha ?? "")) || Array.isArray(c.parents) && c.parents.slice(1).some((p) => heads.has(String(p?.sha ?? ""))));
    const w = watches.get(repo);
    const now = await $.clock.now();
    if (mine && (!w || w.branches) && !SKIP_CI_RE.test(String(landed[0]?.commit?.message ?? "")) && (quietUntil.get(repo) ?? 0) < now) {
      $.clock.after(0, () => {
        watch($, repo, "merged", null, now - INFO_MS - SLACK_MS, false, { show: main }).catch((err) => log($, `watch: ${String(err)}`));
      });
    }
  }
  const head = Array.isArray(list) && list[0] ? String(list[0].sha ?? "") : "";
  const headKey = `${repo}@${branch}`;
  const before = branchHead.get(headKey);
  if (head)
    branchHead.set(headKey, head);
  const seenAt = before ? (Array.isArray(list) ? list : []).findIndex((c) => String(c.sha ?? "") === before) : -1;
  const added = Array.isArray(list) ? list.slice(0, seenAt < 0 ? undefined : seenAt) : [];
  const awaited = added.some((c) => !byBot(c) && !SKIP_CI_RE.test(String(c.commit?.message ?? "")));
  if (head && before && before !== head && awaited && !watches.has(repo) && (quietUntil.get(repo) ?? 0) < await $.clock.now()) {
    const at = await $.clock.now() - INFO_MS - SLACK_MS;
    $.clock.after(0, () => {
      watch($, repo, "new commit", null, at).catch((err) => log($, `watch: ${String(err)}`));
    });
  }
  const commits = [];
  const madeAt = (c) => ms(c.commit?.committer?.date) || ms(c.commit?.author?.date);
  const mainShas = new Set((lists.find((l) => l.branch === main)?.list ?? []).map((c) => String(c.sha ?? "")));
  const picked = new Map;
  for (const l of lists) {
    const old = pushedFrom.get(`${repo}@${l.branch}`);
    let pushed = 0;
    if (old) {
      const at = l.list.findIndex((c) => String(c.sha ?? "").startsWith(old));
      pushed = at >= 0 ? at : l.list.length >= KEEP_COMMITS ? l.list.length : 0;
    } else if (old === "")
      pushed = l.branch === main ? l.list.length : Math.max(0, l.list.findIndex((c) => mainShas.has(String(c.sha ?? ""))));
    l.list.forEach((c, i) => {
      const sha = String(c.sha ?? "");
      if ((i < pushed || madeAt(c) >= sessionSince - SLACK_MS) && !picked.has(sha))
        picked.set(sha, { c, from: l.branch });
    });
  }
  const fresh = [...picked.values()];
  if (lists.length > 1)
    fresh.sort((a, b) => madeAt(b.c) - madeAt(a.c));
  for (const { c, from } of fresh.slice(0, KEEP_COMMITS * 2)) {
    const sha = String(c.sha ?? "");
    let d = commitDetails.get(sha);
    if (!d) {
      const full = await gh($, `/repos/${repo}/commits/${sha}`, true);
      if (full) {
        const files = Array.isArray(full.files) ? full.files : [];
        d = {
          files: files.length,
          additions: Number(full.stats?.additions ?? 0),
          deletions: Number(full.stats?.deletions ?? 0),
          names: files.slice(0, 4).map((f) => String(f.filename ?? "")),
          fileList: files.slice(0, KEEP_FILES).map((f) => ({
            name: String(f.filename ?? ""),
            status: String(f.status ?? "modified"),
            additions: Number(f.additions ?? 0),
            deletions: Number(f.deletions ?? 0)
          }))
        };
        commitDetails.set(sha, d);
      }
    }
    commits.push({
      sha: sha.slice(0, 7),
      title: String(c.commit?.message ?? "").split(`
`)[0],
      author: String(c.commit?.author?.name ?? c.author?.login ?? ""),
      at: ms(c.commit?.committer?.date) || ms(c.commit?.author?.date),
      url: String(c.html_url ?? ""),
      files: d?.files ?? -1,
      additions: d?.additions ?? 0,
      deletions: d?.deletions ?? 0,
      names: d?.names ?? [],
      fileList: d?.fileList ?? [],
      ...from === branch ? {} : { branch: from }
    });
  }
  for (const c of kept)
    if (!commits.some((x) => x.sha === c.sha))
      commits.push(c);
  const deniedAt = pullsForbidden.get(repo);
  const askPulls = deniedAt === undefined || await $.clock.now() - deniedAt > PULLS_RETRY_MS;
  const pr = askPulls ? await ghr($, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${ASK_PULLS}`, true) : { status: 403, data: null };
  if (askPulls && pr.status === 403)
    pullsForbidden.set(repo, await $.clock.now());
  else if (pr.data)
    pullsForbidden.delete(repo);
  if (!pr.data && pr.status !== 403) {
    const { value: cur = [] } = await $.state.get(REPOS);
    const prev = cur.find((r) => r.repo === repo);
    return { repo, branch, commits, pulls: prev?.pulls ?? [], pullsDenied: prev?.pullsDenied ?? false, ...commitsDenied ? { commitsDenied } : {}, fetchedAt: await $.clock.now() };
  }
  const pullsRaw = Array.isArray(pr.data) ? [...pr.data] : [];
  const pulls = [];
  const pullKey = (p) => `${repo}#${Number(p.number)}`;
  const isAsked = (p) => askedPulls.has(pullKey(p)) || p.state !== "closed" && askedPulls.has(`${repo}@${String(p.head?.ref ?? "")}`);
  for (const key of pr.data ? askedPulls : []) {
    const num = key.startsWith(`${repo}#`) ? Number(key.slice(repo.length + 1)) : 0;
    if (!num || pullsRaw.some((p) => Number(p.number) === num))
      continue;
    const one = await gh($, `/repos/${repo}/pulls/${num}`, true);
    if (one?.number)
      pullsRaw.push(one);
  }
  const followed = new Set([branch, pushedBranch.get(repo), ...moreBranches.get(repo) ?? []]);
  const isOwn = (p) => ownPulls.has(pullKey(p)) || followed.has(String(p.head?.ref ?? "")) && p.head?.ref !== main && String(p.head?.repo?.full_name ?? repo).toLowerCase() === repo.toLowerCase();
  const wasShown = (p) => shownInfo?.pulls.find((x) => x.number === Number(p.number));
  const isOpen = (p) => p.state !== "closed" && !p.merged_at;
  const freshPulls = pullsRaw.filter((p) => isAsked(p) || (isOpen(p) ? ms(p.updated_at) : isOwn(p) || wasShown(p) ? ms(p.merged_at) || ms(p.closed_at) : 0) >= sessionSince - SLACK_MS).sort((a, b) => Number(isAsked(b)) - Number(isAsked(a)) || Number(isOpen(b)) - Number(isOpen(a)) || Number(isOwn(b)) - Number(isOwn(a))).slice(0, KEEP_PULLS);
  for (const p of freshPulls) {
    const mergedAt = ms(p.merged_at);
    const now = await $.clock.now();
    if (!mergedAt || !isOwn(p) || toldMerges.has(pullKey(p)))
      continue;
    toldMerges.add(pullKey(p));
    if (now - mergedAt > LATE_MS || (wasShown(p)?.state ?? "open") !== "open" && wasShown(p)?.state !== "draft")
      continue;
    const base = String(p.base?.ref ?? "");
    const skip = SKIP_CI_RE.test(String(p.title ?? ""));
    $.clock.after(0, () => {
      watch($, repo, "merged", null, mergedAt - 5000, skip, base ? { show: base } : {}).catch((err) => log($, `watch: ${String(err)}`));
    });
  }
  for (const p of freshPulls) {
    const number = Number(p.number);
    const headSha = String(p.head?.sha ?? "");
    const key = `${repo}#${number}@${headSha}`;
    let files = pullFiles.get(key);
    if (files === undefined) {
      const full = await gh($, `/repos/${repo}/pulls/${number}`, true);
      if (full) {
        files = Number(full.changed_files ?? 0);
        pullFiles.set(key, files);
      }
    }
    const cached = pullChecks.get(key);
    let checks = cached?.checks ?? "none";
    let checkList = cached?.list ?? [];
    if ((!cached || await $.clock.now() - cached.at >= PULL_CHECKS_TTL_MS) && headSha && isOpen(p)) {
      const ar = await gh($, `/repos/${repo}/actions/runs?head_sha=${headSha}&per_page=20`, true);
      const items = Array.isArray(ar?.workflow_runs) ? ar.workflow_runs : [];
      if (items.length) {
        const names = new Set;
        checkList = [];
        for (const x of items) {
          const name = String(x.name ?? "");
          if (!name || names.has(name))
            continue;
          names.add(name);
          checkList.push({ name, status: String(x.status ?? ""), conclusion: x.conclusion ?? null, url: String(x.html_url ?? "") });
        }
        if (items.some((x) => x.status !== "completed"))
          checks = "running";
        else if (items.some((x) => ["failure", "timed_out", "cancelled", "startup_failure"].includes(String(x.conclusion))))
          checks = "fail";
        else if (items.some((x) => x.conclusion === "action_required"))
          checks = "approval";
        else
          checks = "ok";
      }
      if (ar && checks !== "running" && (items.length || await $.clock.now() - ms(p.updated_at) > 120000))
        pullChecks.set(key, { checks, list: checkList, at: await $.clock.now() });
    }
    pulls.push({
      number,
      title: String(p.title ?? ""),
      head: String(p.head?.ref ?? ""),
      base: String(p.base?.ref ?? ""),
      at: ms(p.merged_at) || ms(p.closed_at) || ms(p.created_at),
      url: String(p.html_url ?? ""),
      files: files ?? -1,
      checks: isOpen(p) ? checks : "none",
      ...isOpen(p) && checkList.length ? { checkList } : {},
      state: p.merged_at ? "merged" : !isOpen(p) ? "closed" : p.draft === true ? "draft" : "open"
    });
  }
  return { repo, branch, commits, pulls, pullsDenied: pr.status === 403, ...commitsDenied ? { commitsDenied } : {}, fetchedAt: await $.clock.now() };
}
const pendingRefresh = new Set;
async function refreshRepos($, only) {
  for (const repo of only ? [only] : known)
    pendingRefresh.add(repo);
  if (refreshing)
    return;
  refreshing = true;
  try {
    if (await sessionChanged($))
      for (const r of known)
        pendingRefresh.add(r);
    while (pendingRefresh.size) {
      const repo = [...pendingRefresh][0];
      pendingRefresh.delete(repo);
      if (!known.includes(repo))
        continue;
      const info = await loadRepo($, repo).catch((err) => {
        log($, `repo ${repo}: ${String(err)}`);
        return null;
      });
      if (!known.includes(repo))
        dropHeads(repo);
      if (!info || !known.includes(repo))
        continue;
      const { value: cur = [] } = await $.state.get(REPOS);
      const next = [info, ...cur.filter((r) => r.repo !== repo && known.includes(r.repo))];
      next.sort((a, b) => known.indexOf(a.repo) - known.indexOf(b.repo));
      await $.state.set(REPOS, next);
      await $.state.set(CLOCK, { now: await $.clock.now() });
    }
  } finally {
    refreshing = false;
  }
}
function trimRuns() {
  const count = new Map;
  const failed = failedNow(runs);
  runs = runs.sort((a, b) => b.startedAt - a.startedAt).filter((r) => {
    const n = (count.get(r.repo) ?? 0) + 1;
    count.set(r.repo, n);
    return n <= KEEP_RUNS_PER_REPO || isLive(r.status) || failed.has(r.id);
  });
}
function syncInfoTimer($) {
  if (known.length) {
    infoTimer ??= $.clock.every(INFO_MS, () => {
      refreshRepos($).catch((err) => log($, `refresh: ${String(err)}`));
    });
  } else {
    infoTimer?.cancel();
    infoTimer = null;
  }
}
async function follow($, repo) {
  if (!known.includes(repo)) {
    known = [repo, ...known];
    await saveKnown($);
  }
  syncInfoTimer($);
  refreshRepos($, repo).catch((err) => log($, `refresh: ${String(err)}`));
}
function ago(now, at) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60)
    return "just now";
  const m = Math.floor(s / 60);
  if (m < 60)
    return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24)
    return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
const filesWord = (n) => plural(n, "file", "files");
async function setProblem($, text) {
  const { value } = await $.state.get(PROBLEM);
  if ((value ?? null) !== text)
    await $.state.set(PROBLEM, text);
}
async function clearStaleProblem($, repo) {
  const { value } = await $.state.get(PROBLEM);
  if (typeof value !== "string")
    return;
  if (value === TOKEN_REJECTED || value === NO_TOKEN || value.startsWith("GitHub rate limit") || value.startsWith(`No access to Actions of ${repo} `))
    await $.state.set(PROBLEM, null);
}
const ms = (s) => typeof s === "string" ? Date.parse(s) || 0 : 0;
const isLive = (status) => status !== "completed";
const FAILED = ["failure", "timed_out", "startup_failure"];
function failedNow(runs) {
  const latest = new Set;
  const failed = new Set;
  for (const r of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    const key = `${r.repo} ${r.name}@${r.branch}`;
    if (latest.has(key))
      continue;
    latest.add(key);
    if (FAILED.includes(String(r.conclusion)))
      failed.add(r.id);
  }
  return failed;
}
const stepOf = (s) => ({
  name: String(s.name ?? ""),
  status: String(s.status ?? ""),
  conclusion: s.conclusion ?? null,
  startedAt: ms(s.started_at),
  endedAt: ms(s.completed_at)
});
const jobOf = (j) => ({
  id: Number(j.id),
  name: String(j.name ?? ""),
  status: String(j.status ?? ""),
  conclusion: j.conclusion ?? null,
  startedAt: ms(j.started_at),
  endedAt: ms(j.completed_at),
  steps: Array.isArray(j.steps) ? j.steps.map(stepOf) : []
});
const runOf = (r, repo, old) => ({
  id: Number(r.id),
  repo,
  name: String(r.name ?? r.display_title ?? "workflow"),
  event: String(r.event ?? ""),
  branch: String(r.head_branch ?? ""),
  sha: String(r.head_sha ?? "").slice(0, 7),
  title: String(r.display_title ?? r.head_commit?.message ?? "").split(`
`)[0],
  status: String(r.status ?? ""),
  conclusion: r.conclusion ?? null,
  url: String(r.html_url ?? ""),
  startedAt: ms(r.run_started_at) || ms(r.created_at),
  endedAt: r.status === "completed" ? ms(r.updated_at) : 0,
  jobs: old?.jobs ?? []
});
async function publish($) {
  await $.state.set(RUNS, runs);
  await $.state.set(WATCHING, [...watches].filter(([, w]) => !w.found).map(([repo]) => repo));
  await $.state.set(CLOCK, { now: await $.clock.now() });
  syncTimers($);
}
function anyLive() {
  return runs.some((r) => isLive(r.status));
}
function syncTimers($) {
  if (watches.size || anyLive()) {
    poller ??= $.clock.every(POLL_MS, () => {
      poll($).catch((err) => log($, `poll: ${String(err)}`));
    });
    ticker ??= $.clock.every(TICK_MS, async () => {
      const now = await $.clock.now();
      if (allStuck(now) && now - lastTick < SLOW_POLL_MS)
        return;
      lastTick = now;
      await $.state.set(CLOCK, { now }).catch(() => {
        return;
      });
    });
  } else {
    poller?.cancel();
    ticker?.cancel();
    poller = null;
    ticker = null;
  }
}
function finishText(r) {
  const time = clockTime(r.endedAt - r.startedAt);
  const who = `${short(r.repo)} · ${r.name}`;
  if (r.conclusion === "success")
    return `✓ ${who}: done in ${time}`;
  if (r.conclusion === "cancelled")
    return `■ ${who}: cancelled`;
  const word = NEUTRAL_WORDS[String(r.conclusion)];
  if (word)
    return `${markOf(r.status, r.conclusion)} ${who}: ${word}`;
  const failed = r.jobs.flatMap((j) => j.steps).find((s) => s.conclusion === "failure");
  return `✗ ${who}: failed${failed ? ` at step "${failed.name}"` : ""}`;
}
const NEUTRAL_WORDS = { action_required: "waiting for approval", neutral: "neutral", stale: "stale", skipped: "skipped" };
const STUCK_MS = 5 * 60000;
const SLOW_POLL_MS = 60000;
let lastSlowPoll = 0;
let lastTick = 0;
function allStuck(now) {
  const live = runs.filter((r) => isLive(r.status));
  return live.length > 0 && live.every((r) => r.status !== "in_progress" && now - r.startedAt > STUCK_MS) && [...watches.values()].every((w) => w.found);
}
async function poll($) {
  if (polling)
    return;
  polling = true;
  try {
    const at = await $.clock.now();
    if (allStuck(at)) {
      if (at - lastSlowPoll < SLOW_POLL_MS)
        return;
      lastSlowPoll = at;
    }
    if (await sessionChanged($))
      return;
    const repos = new Set([...watches.keys(), ...runs.filter((r) => isLive(r.status)).map((r) => r.repo)]);
    for (const repo of repos) {
      try {
        await pollRepo($, repo);
      } catch (err) {
        await log($, `poll ${repo}: ${String(err)}`);
      }
    }
    trimRuns();
    await publish($);
  } finally {
    polling = false;
  }
}
const pollFails = new Map;
const pollPause = new Map;
const FAIL_LIMIT = 6;
async function pollRepo($, repo) {
  const now = await $.clock.now();
  if ((pollPause.get(repo) ?? 0) > now) {
    const w = watches.get(repo);
    if (w && now > w.until && !runs.some((x) => x.repo === repo && isLive(x.status)))
      watches.delete(repo);
    return;
  }
  const { status, data } = await ghr($, `/repos/${repo}/actions/runs?per_page=30`, true);
  if (data) {
    pollFails.delete(repo);
    pollPause.delete(repo);
    await clearStaleProblem($, repo);
  } else if (status !== 429 && status !== 404) {
    const n = (pollFails.get(repo) ?? 0) + 1;
    pollFails.set(repo, n);
    if (n >= FAIL_LIMIT)
      pollPause.set(repo, now + SLOW_POLL_MS);
  }
  if (!data) {
    if (status === 404) {
      await forget($, repo);
      try {
        $.ui.toast(`Repository ${repo} not found on GitHub (or the token cannot read it)`);
      } catch {}
      return;
    }
    if (status === 403)
      await setProblem($, `No access to Actions of ${repo} (403): the token needs Actions (read)`);
    const w0 = watches.get(repo);
    if (w0) {
      if (status === 429)
        w0.until = Math.max(w0.until, rateUntil + POLL_MS * 3);
      else if (now > w0.until && !runs.some((x) => x.repo === repo && isLive(x.status)))
        watches.delete(repo);
    }
    return;
  }
  const list = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  const listed = new Set;
  for (const r of list) {
    const id = Number(r.id);
    listed.add(id);
    const w = watches.get(repo);
    if (!w && !runs.some((x) => x.repo === repo && isLive(x.status)))
      return;
    const old = runs.find((x) => x.id === id);
    const started = Math.max(ms(r.created_at), ms(r.run_started_at));
    const isRerun = old !== undefined && !isLive(old.status) && (r.status !== "completed" || Number(r.run_attempt) > 1) && started > old.startedAt;
    const isNew = !old && (!seen.has(id) || r.status !== "completed" || w !== undefined && started >= w.since - SLACK_MS && Number(r.run_attempt) > 1) && w !== undefined && (started >= w.since - SLACK_MS || w.live === true && r.status !== "completed") && String(r.event ?? "") !== "schedule" && (!w.branches || w.branches.has(String(r.head_branch ?? "")));
    if (!old && !isNew)
      continue;
    if (old && !isLive(old.status) && !isRerun) {
      if (staleJobs.has(id))
        await updateJobs($, old);
      continue;
    }
    const wasLive = old && !isRerun ? isLive(old.status) : true;
    const run = runOf(r, repo, isRerun ? undefined : old);
    await updateJobs($, run);
    if (gone(repo))
      return;
    seen.add(id);
    if (old)
      runs = runs.map((x) => x.id === id ? run : x);
    else
      runs = [run, ...runs];
    if (!old || isRerun) {
      await log($, `run ${repo} ${run.name} #${id}${isRerun ? " (re-run)" : ""}`);
      if (w)
        w.found = true;
      if (!w?.quiet)
        openPane($);
    }
    if (wasLive && !isLive(run.status))
      finished($, run, now);
    if (w && isLive(run.status))
      w.until = Math.max(w.until, now + POLL_MS * 3);
  }
  for (const old of runs.filter((x) => x.repo === repo && isLive(x.status) && !listed.has(x.id))) {
    const one = await ghr($, `/repos/${repo}/actions/runs/${old.id}`, true);
    if (one.status === 404) {
      runs = runs.filter((x) => x.id !== old.id);
      continue;
    }
    if (!one.data)
      continue;
    const run = runOf(one.data, repo, old);
    await updateJobs($, run);
    if (!runs.some((x) => x.id === old.id))
      continue;
    runs = runs.map((x) => x.id === old.id ? run : x);
    if (!isLive(run.status))
      finished($, run, now);
  }
  const w = watches.get(repo);
  if (w && now > w.until && !runs.some((x) => x.repo === repo && isLive(x.status)))
    watches.delete(repo);
}
const gone = (repo) => !watches.has(repo) && !runs.some((x) => x.repo === repo && isLive(x.status));
const JOBS_PAGE = 100;
const MAX_JOB_PAGES = 5;
const staleJobs = new Set;
async function updateJobs($, run) {
  const all = [];
  for (let page = 1;page <= MAX_JOB_PAGES; page++) {
    const res = await gh($, `/repos/${run.repo}/actions/runs/${run.id}/jobs?per_page=${JOBS_PAGE}${page > 1 ? `&page=${page}` : ""}`, true);
    if (!res || !Array.isArray(res.jobs)) {
      if (!isLive(run.status))
        staleJobs.add(run.id);
      return;
    }
    all.push(...res.jobs);
    if (!res.jobs.length || all.length >= Number(res.total_count ?? 0))
      break;
  }
  staleJobs.delete(run.id);
  run.jobs = all.map(jobOf);
}
function finished($, run, now) {
  if (!run.endedAt)
    run.endedAt = now;
  try {
    $.ui.toast(finishText(run));
  } catch {}
  refreshRepos($, run.repo).catch((err) => log($, `refresh: ${String(err)}`));
}
const seen = new Set;
const normRuns = (list) => list.map((r) => ({ ...r, jobs: (r.jobs ?? []).map((j) => ({ ...j, steps: j.steps ?? [] })) }));
const normInfos = (list) => list.map((i) => ({
  ...i,
  branch: i.branch || "main",
  commits: (i.commits ?? []).map((c) => ({ ...c, names: c.names ?? [], fileList: c.fileList ?? [] })),
  pulls: i.pulls ?? [],
  pullsDenied: i.pullsDenied ?? false
}));
async function restore($) {
  const { value: saved = [] } = await $.state.get(RUNS);
  runs = saved.map((r) => ({ ...r, jobs: (r.jobs ?? []).map((j) => ({ ...j, steps: j.steps ?? [] })) }));
  const early = sessionKey ? [] : known;
  const sid = await $.session.id().catch(() => "");
  sessionKey = sid ? `s:${sid}` : "";
  const now = await $.clock.now();
  let unread = false;
  const raw = sessionKey ? await $.store.get(sessionKey).catch(() => {
    unread = true;
    return;
  }) : undefined;
  if (unread)
    sessionKey = "";
  sessionSince = validSince(raw?.since, now);
  await $.state.set(SINCE, sessionSince);
  known = [...new Set([...early, ...storedKnownOf(raw)])];
  runs = runs.filter((r) => known.includes(r.repo) && (r.startedAt >= sessionSince - SLACK_MS || isLive(r.status)));
  runs.forEach((r) => seen.add(r.id));
  const { value: infos = [] } = await $.state.get(REPOS);
  const savedInfos = normInfos(infos.filter((i) => known.includes(i.repo)));
  await $.state.set(REPOS, savedInfos);
  for (const i of savedInfos)
    if (i.branch)
      pushedBranch.set(i.repo, i.branch);
  branchesFrom(raw);
  await saveKnown($);
  await pruneStore($, now);
  await setProblem($, null);
  syncInfoTimer($);
  if (known.length)
    refreshRepos($).catch((err) => log($, `refresh: ${String(err)}`));
}
let login = null;
async function troubleOf($, status) {
  if (status === 429)
    return "GitHub rate limit reached, try again in a minute";
  if (status === 401)
    return TOKEN_REJECTED;
  if (status === 0 && !await readToken($))
    return tokenRejected ? TOKEN_REJECTED : NO_TOKEN;
  if (status === 0 || status >= 500)
    return "GitHub could not be reached";
  return null;
}
function tidyRepoInput(input) {
  const t = input.trim().replace(/^["'`<(\[]+|["'`>)\],;!?]+$/g, "").replace(/([^.])\.$/, "$1");
  const api = /^(?:https?:\/\/)?api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)(?:\/\S*)?$/i.exec(t);
  if (api)
    return api[1];
  const m = /^([\w.-]+\/[\w.-]+?)(?:[#:]\S*|\/(?:tree|blob|pull|pulls|issues|actions|commit|commits|releases|tags|branches|compare|wiki)(?:\/\S*)?)$/i.exec(t);
  return m ? m[1] : t;
}
async function resolveRepo($, input, exact = false) {
  const text = tidyRepoInput(input).replace(/\/+$/, "").replace(/\.git$/, "");
  const named = REPO_RE.test(text) ? text : repoInText(text);
  const name = named ? named.split("/")[1] : /^[\w.-]+$/.test(text) ? text : null;
  if (!name)
    return { repo: null };
  let trouble = null;
  if (named) {
    const { status, data: hit } = await ghr($, `/repos/${named}`, true);
    if (hit?.full_name)
      return { repo: String(hit.full_name) };
    trouble = await troubleOf($, status);
    if (exact)
      return { repo: null, trouble: trouble ?? undefined };
  }
  if (!login) {
    const { status, data: me } = await ghr($, "/user", true);
    login = me?.login ? String(me.login) : null;
    trouble ??= await troubleOf($, status);
  }
  if (!login)
    return { repo: null, trouble: trouble ?? undefined };
  const { status, data: mine } = await ghr($, `/repos/${login}/${name}`, true);
  if (mine?.full_name)
    return { repo: String(mine.full_name) };
  trouble ??= await troubleOf($, status);
  return { repo: null, trouble: trouble ?? undefined };
}
async function forget($, repo) {
  known = known.filter((r) => r !== repo);
  watches.delete(repo);
  await dropLocal($, repo);
  dropHeads(repo);
  runs = runs.filter((r) => r.repo !== repo);
  await saveKnown($);
  const { value: cur = [] } = await $.state.get(REPOS);
  await $.state.set(REPOS, cur.filter((r) => r.repo !== repo));
  await publish($);
  syncInfoTimer($);
}
async function watch($, given, why, branch, since, skipCi = false, opts = {}) {
  await sessionChanged($);
  const repo = known.find((k) => k.toLowerCase() === given.toLowerCase()) ?? given;
  const isNewRepo = !known.includes(repo);
  if (isNewRepo)
    known = [repo, ...known];
  pollFails.delete(repo);
  pollPause.delete(repo);
  const shownBefore = pushedBranch.get(repo);
  for (const b of opts.also ?? [])
    if (b !== branch)
      alsoBranch(repo, b);
  if (branch)
    showBranch(repo, branch);
  else if (branch === "" && shownBefore) {
    alsoBranch(repo, shownBefore);
    pushedBranch.delete(repo);
  }
  if (opts.show)
    showBranch(repo, opts.show);
  const now = await $.clock.now();
  const start = since && since < now ? Math.max(since, now - LATE_MS) : now;
  const w = watches.get(repo);
  if (skipCi) {
    quietUntil.set(repo, now + INFO_MS * 2);
    if (why === "push_files" && !w)
      watches.set(repo, { since: start, until: now + SKIP_LOOK_MS, branches: branch ? new Set([branch]) : undefined });
  } else {
    const branches = branch && !opts.wide && (!w || w.branches) ? new Set([...w?.branches ?? [], branch]) : undefined;
    const until = now + (opts.quick ? SKIP_LOOK_MS : GRACE_MS);
    const byTool = why === "tool" || why === "gh run watch";
    watches.set(repo, {
      since: w ? Math.min(w.since, start) : start,
      until: opts.quick && w ? Math.max(w.until, until) : until,
      branches,
      found: byTool && w?.found ? true : undefined,
      live: byTool || w?.live ? true : undefined,
      quiet: why === "new commit" && (!w || w.quiet) ? true : undefined
    });
  }
  await log($, `watch ${repo} (${why}${skipCi ? ", skip ci" : ""})`);
  if (isNewRepo || pushedBranch.get(repo) !== shownBefore)
    await saveKnown($);
  await follow($, repo);
  if (why !== "new commit")
    openPane($);
  await publish($);
  $.clock.after(3000, () => {
    poll($).catch((err) => log($, `poll: ${String(err)}`));
  });
}
const LOCAL_GIT = new Set(["status", "log", "diff", "show", "add", "rm", "mv", "commit", "checkout", "switch", "restore", "reset", "stash", "merge", "rebase", "cherry-pick", "revert", "pull", "fetch", "push"]);
const MAX_LOCAL = 5;
const LOCAL_WAIT_MS = 1000;
const LOCAL_TIMEOUT_MS = 15000;
const KEEP_LOCAL_FILES = 50;
const KEEP_UNPUSHED = 20;
const localDirs = new Map;
let localTimer = null;
let localQueue = Promise.resolve();
function readLocal(status, numstat) {
  const sizes = new Map;
  const n = numstat.split("\x00");
  for (let i = 0;i < n.length; i += 1) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(n[i]);
    if (!m)
      continue;
    const name = m[3] || n[i += 2] || "";
    sizes.set(name, [Number(m[1]) || 0, Number(m[2]) || 0]);
  }
  const res = { branch: "", upstream: "", ahead: 0, behind: 0, files: [] };
  const add = (name, st) => {
    const [additions, deletions] = sizes.get(name) ?? [0, 0];
    res.files.push({ name, status: st, additions, deletions });
  };
  const s = status.split("\x00");
  for (let i = 0;i < s.length; i += 1) {
    const l = s[i];
    if (l.startsWith("# branch.head "))
      res.branch = l.slice(14);
    else if (l.startsWith("# branch.upstream "))
      res.upstream = l.slice(18);
    else if (l.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(l);
      if (m)
        [res.ahead, res.behind] = [Number(m[1]), Number(m[2])];
    } else if (l.startsWith("? "))
      add(l.slice(2), "untracked");
    else if (l.startsWith("u "))
      add(l.split(" ").slice(10).join(" "), "conflict");
    else if (l.startsWith("1 ")) {
      const xy = l.slice(2, 4);
      add(l.split(" ").slice(8).join(" "), xy.includes("D") ? "removed" : xy.includes("A") ? "added" : "modified");
    } else if (l.startsWith("2 ")) {
      add(l.split(" ").slice(9).join(" "), "renamed");
      i += 1;
    }
  }
  return res;
}
async function loadLocal($, repo, top) {
  const run = (args) => $.process.run(["git", "--no-optional-locks", "-C", top, ...args], { timeoutMs: LOCAL_TIMEOUT_MS }).catch(() => null);
  const st = await run(["status", "--porcelain=v2", "--branch", "-z"]);
  if (!st || st.exitCode !== 0)
    return;
  const diff = await run(["diff", "HEAD", "--numstat", "-z", "--no-ext-diff", "--no-textconv"]);
  const log = await run(["log", "-n", String(KEEP_UNPUSHED), "--format=%h%x09%s", "HEAD", "--not", "--remotes"]);
  const got = readLocal(String(st.stdout), diff?.exitCode === 0 ? String(diff.stdout) : "");
  const unpushed = log?.exitCode === 0 ? String(log.stdout).split(`
`).filter((l) => l.includes("\t")).map((l) => ({ sha: l.slice(0, l.indexOf("\t")), title: l.slice(l.indexOf("\t") + 1).trim() })) : [];
  if (localDirs.get(repo) !== top)
    return;
  const { value: cur = {} } = await $.state.get(LOCAL);
  await $.state.set(LOCAL, { ...cur, [repo]: { ...got, dir: top, files: got.files.slice(0, KEEP_LOCAL_FILES), total: got.files.length, unpushed, at: await $.clock.now() } });
}
async function lookLocal($, dir) {
  const root = isAbs(dir) ? "" : await $.session.root().catch(() => "");
  const cwd = isAbs(dir) ? dir : dir ? normPath(`${root}/${dir}`) : root;
  const git = (args) => $.process.run(["git", "-C", cwd, ...args]).catch(() => null);
  const remotes = await git(["remote", "-v"]);
  if (!remotes || remotes.exitCode !== 0)
    return;
  const lines = String(remotes.stdout).split(`
`).map((l) => /^(\S+)\t(\S+) \(fetch\)/.exec(l)).filter((m) => m !== null);
  lines.sort((x, y) => Number(y[1] === "origin") - Number(x[1] === "origin"));
  let given = null;
  for (const m of lines)
    given ??= repoInText(await githubUrl($, m[2]));
  if (!given)
    return;
  const out = await git(["rev-parse", "--show-toplevel"]);
  const top = out?.exitCode === 0 ? String(out.stdout).trim() : "";
  if (!top)
    return;
  const repo = known.find((k) => k.toLowerCase() === given.toLowerCase()) ?? [...localDirs.keys()].find((k) => k.toLowerCase() === given.toLowerCase()) ?? given;
  localDirs.delete(repo);
  localDirs.set(repo, top);
  while (localDirs.size > MAX_LOCAL)
    await dropLocal($, localDirs.keys().next().value);
}
async function dropLocal($, repo) {
  localDirs.delete(repo);
  const { value: cur = {} } = await $.state.get(LOCAL);
  if (!(repo in cur))
    return;
  const { [repo]: _gone, ...rest } = cur;
  await $.state.set(LOCAL, rest);
}
function localSoon($) {
  if (!localDirs.size || localTimer)
    return;
  localTimer = $.clock.after(LOCAL_WAIT_MS, () => {
    localTimer = null;
    localQueue = localQueue.then(async () => {
      for (const [repo, top] of [...localDirs])
        await loadLocal($, repo, top);
    }).catch((err) => log($, `local: ${String(err)}`));
  });
}
async function checksCalled($, repo, c) {
  let head = c.head;
  if (!c.num && !head) {
    const root = isAbs(c.dir) ? "" : await $.session.root().catch(() => "");
    const cwd = isAbs(c.dir) ? c.dir : c.dir ? normPath(`${root}/${c.dir}`) : root;
    const out = await $.process.run(["git", "-C", cwd, "symbolic-ref", "--short", "-q", "HEAD"]).catch(() => null);
    head = out?.exitCode === 0 ? String(out.stdout).trim() : "";
  }
  if (!c.num && !head)
    return;
  askedPulls.add(c.num ? `${repo}#${c.num}` : `${repo}@${head}`);
  for (const k of [...pullChecks.keys()])
    if (k.startsWith(`${repo}#`))
      pullChecks.delete(k);
  await follow($, repo);
}
function refreshSoon($, given) {
  const repo = known.find((k) => k.toLowerCase() === given.toLowerCase());
  if (!repo)
    return;
  $.clock.after(1000, () => {
    refreshRepos($, repo).catch((err) => log($, `refresh: ${String(err)}`));
  });
}
async function mergeCalled($, given, pr, calledAt, sure, skipCi, again = true) {
  const repo = known.find((k) => k.toLowerCase() === given.toLowerCase()) ?? given;
  const r = await ghr($, pr.num ? `/repos/${repo}/pulls/${pr.num}` : `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=10`, true);
  const found = Array.isArray(r.data) ? r.data : r.data ? [r.data] : [];
  const hit = found.find((p) => ms(p.merged_at) >= calledAt - SLACK_MS && (!pr.head || p.head?.ref === pr.head));
  if (hit) {
    ownPulls.add(`${repo}#${Number(hit.number)}`);
    toldMerges.add(`${repo}#${Number(hit.number)}`);
    const base = String(hit.base?.ref ?? "");
    await watch($, repo, "merge", null, calledAt, skipCi || SKIP_CI_RE.test(String(hit.title ?? "")), base ? { show: base } : {});
    return;
  }
  if (!r.data) {
    if (sure && r.status !== 404)
      await watch($, repo, "merge", "", calledAt, skipCi);
    return;
  }
  if (again) {
    $.clock.after(3000, () => {
      mergeCalled($, given, pr, calledAt, sure, skipCi, false).catch((err) => log($, `merge: ${String(err)}`));
    });
    return;
  }
  if (!sure || !found.some((p) => p.state === "open"))
    return;
  if (pr.num)
    ownPulls.add(`${repo}#${pr.num}`);
  await follow($, repo);
  await saveKnown($);
  await publish($);
}
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const unquote = (s) => s.replace(/^["']|["']$/g, "");
const winPath = (p) => unquote(p).replace(/^~(?=[\\/]|$)/, home).replace(/^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:`);
function repoInText(text, bare = true) {
  const m = /(?:^|[\s"'/])repos\/([\w.-]+\/[\w.-]+?)\/(?:actions|dispatches)/.exec(text) ?? /(?:^|\s)(?:-R|--repo)[\s=]+["']?(?:https?:\/\/)?(?:[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?=["'`\s]|$)/.exec(text) ?? (bare ? /(?<!api\.)(?<![\w-])github\.com(?:-[\w-]+|:\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?=[/\s"'`]|$)/i.exec(text) : null);
  return m && !/\.wiki$/i.test(m[1]) ? m[1] : null;
}
function repoOfPushOutput(result) {
  return reposOfPushOutput(result)[0] ?? null;
}
function reposOfPushOutput(result) {
  if (result === undefined || result === null)
    return [];
  const text = typeof result === "string" ? result : JSON.stringify(result);
  const out = [];
  for (const b of pushedRemotes(text))
    if (!out.includes(b.repo))
      out.push(b.repo);
  return out;
}
function pushedRemotes(text) {
  const host = /(?:[Ww]{3}\.|[Ss]{2}[Hh]\.)?[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm](?:-[\w-]+|:\d+)?/.source;
  const re = new RegExp(`${TO_START}To\\s+(?:(?:https?|ssh|git):\\/\\/)?(?:[^@\\s/]+@)?${host}[/:]([\\w.-]+\\/[\\w.-]+?)(?:\\.git)?\\/?(?=\\s|\\\\[nr]|["'\`]|$)`, "g");
  const hits = [...text.matchAll(re)].filter((m) => !/\.wiki$/i.test(m[1]));
  return hits.map((m, k) => {
    const block = text.slice(m.index ?? 0, hits[k + 1]?.index ?? text.length);
    const from = block.search(/(?:\n|\\n)From\s+\S/);
    return { repo: m[1], text: from < 0 ? block : block.slice(0, from) };
  });
}
const TO_START = `(?:^|\\n|["']|\\\\[nr]| : )`;
function outputText(result) {
  if (result === undefined || result === null)
    return "";
  const r = result;
  if (typeof result === "object" && (typeof r.stdout === "string" || typeof r.stderr === "string")) {
    return `${String(r.stdout ?? "")}
${String(r.stderr ?? "")}`.replace(/\r/g, "");
  }
  return (typeof result === "string" ? result : JSON.stringify(result)).replace(/\\r/g, "").replace(/\\n/g, `
`).replace(/\r/g, "");
}
function branchOfLine(line) {
  const p = /^[ +*]\t[^:\t]*:([^\t]+)\t/.exec(line);
  if (p)
    return /^refs\/heads\/(.+)$/.exec(p[1])?.[1] ?? null;
  if (/\[(?:new tag|tag update|new reference|deleted|rejected|remote rejected|remote failure|up to date)\]/.test(line))
    return null;
  const m = /^[ \t]*(?:[+*!=t-][ \t]*)?(?:\[[^\]]+\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+([^\s"]+)/.exec(line);
  const name = m ? m[1].replace(/[',}\\]+$/, "").replace(/^refs\/heads\//, "") : null;
  return name && !name.startsWith("refs/") ? name : null;
}
function pushBlocks(result) {
  const blocks = [];
  for (const line of outputText(result).split(`
`)) {
    if (/^["']?To\s+\S/.test(line) || repoOfPushOutput(line)) {
      blocks.push({ repo: repoOfPushOutput(line), branch: null, more: false });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (!last)
      continue;
    const b = branchOfLine(line);
    if (b === null) {
      if (PUSHED_REF_RE.test(line))
        last.more = true;
    } else if (last.branch === null)
      last.branch = b;
    else if (b !== last.branch)
      last.more = true;
  }
  return blocks;
}
function pushedMoreThanOne(result) {
  return pushBlocks(result).some((b) => b.repo && b.more);
}
function branchOfPushOutput(result) {
  const blocks = pushBlocks(result);
  if (blocks.length)
    return blocks.find((b) => b.repo && b.branch)?.branch ?? null;
  for (const line of outputText(result).split(`
`)) {
    const b = branchOfLine(line);
    if (b)
      return b;
  }
  return null;
}
const NO_DIR = "\x00";
const MAX_CMDS = 50;
let cmdSeq = 0;
function apiMethod(args) {
  for (let i = 0;i < args.length; i += 1) {
    const v = args[i].v;
    if (/^(?:-X|--method|--request)$/.test(v) || /^-method$/i.test(v))
      return String(args[i + 1]?.v ?? "").toUpperCase();
    const m = /^(?:-X|--method=|--request=)([A-Za-z]+)$/.exec(v);
    if (m)
      return m[1].toUpperCase();
  }
  return "";
}
const API_PROGRAMS = new Set(["gh", "curl", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"]);
function apiWrite(prog, args) {
  const data = prog === "gh" ? /^(?:-[fF]|--field|--raw-field|--input)(?:$|=)/ : prog === "curl" ? /^(?:-d|--data(?:-\w+)?|--json)(?:$|=)/ : null;
  const method = apiMethod(args) || (data && args.some((w) => data.test(w.v)) ? "POST" : "GET");
  if (!/^(?:POST|PUT|PATCH|DELETE)$/.test(method))
    return null;
  for (const w of args) {
    const m = /^(?:https?:\/\/api\.github\.com)?\/?repos\/([^/\s]+\/[^/\s]+)\/([^?\s]+)/.exec(w.v);
    if (!m)
      continue;
    const repo = REPO_RE.test(m[1]) ? m[1] : /^(?:\{owner\}\/\{repo\}|:owner\/:repo)$/.test(m[1]) ? null : NO_DIR;
    const path = m[2];
    const merge = /^pulls\/([^/]+)\/merge$/.exec(path);
    if (merge)
      return method === "PUT" ? { kind: "merge", num: Number(merge[1]) || 0, repo } : null;
    if (/^pulls\/[^/]+$/.test(path) || method === "DELETE" && path.startsWith("git/refs/"))
      return { kind: "refresh", num: 0, repo };
    if (path === "pulls")
      return { kind: "create", num: 0, repo };
    if (/^(?:contents\/|merges$|git\/refs|releases$|merge-upstream$|pulls\/[^/]+\/update-branch$)/.test(path))
      return { kind: "runs", num: 0, repo };
    return null;
  }
  return null;
}
const PR_VALUED = new Set(["-b", "--body", "-F", "--body-file", "-t", "--subject", "--match-head-commit", "-A", "--author-email", "-c", "--comment"]);
function ghWrite(args) {
  const a0 = args[0]?.v;
  const a1 = args[1]?.v;
  const has = (...names) => args.some((w) => !w.q && names.includes(w.v));
  const out = (kind, more = {}) => ({ kind, target: null, auto: false, head: "", repo: null, ...more });
  let target = null;
  for (let i = 2;i < args.length && !target; i += 1) {
    if (!args[i].q && args[i].v.startsWith("-")) {
      if (PR_VALUED.has(args[i].v))
        i += 1;
    } else
      target = args[i];
  }
  if (a0 === "run" && a1 === "watch")
    return out("watch");
  if (a0 === "pr") {
    if (a1 === "checks") {
      let pr = null;
      for (let i = 2;i < args.length && !pr; i += 1) {
        if (args[i].q || !args[i].v.startsWith("-"))
          pr = args[i];
        else if (/^(?:-i|--interval|--json|-q|--jq|-t|--template)$/.test(args[i].v))
          i += 1;
      }
      return out("checks", { target: pr, auto: has("--watch") });
    }
    if (a1 === "merge")
      return has("--disable-auto") ? out("refresh") : out("merge", { target, auto: has("--auto") });
    if (a1 === "create" || a1 === "new") {
      if (has("--dry-run", "--web", "-w"))
        return null;
      const i = args.findIndex((w) => w.v === "--head" || w.v === "-H");
      const head = i >= 0 ? args[i + 1] : undefined;
      return out("create", { head: head && !head.x ? head.v.replace(/^[^:]+:/, "") : "" });
    }
    if (a1 === "ready")
      return out(has("--undo") ? "refresh" : "runs", { target });
    if (a1 === "reopen" || a1 === "update-branch" || a1 === "revert")
      return out("runs", { target });
    if (a1 === "close" || a1 === "edit")
      return out("refresh", { target: a1 === "close" ? target : null });
  }
  if (a0 === "release") {
    if (a1 === "create")
      return has("--draft", "-d") ? null : out("runs");
    if (a1 === "edit")
      return has("--draft=false") ? out("runs") : null;
  }
  if (a0 === "repo" && a1 === "sync" && target && !target.x && REPO_RE.test(target.v))
    return out("runs", { repo: target.v });
  return null;
}
const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i;
function hashEnd(cmd, from) {
  let depth = 1;
  let j = from;
  while (j < cmd.length && depth) {
    const ch = cmd[j];
    if (ch === "'" || ch === '"') {
      j += 1;
      while (j < cmd.length && cmd[j] !== ch)
        j += ch === '"' && cmd[j] === "`" ? 2 : 1;
    } else if (ch === "{")
      depth += 1;
    else if (ch === "}")
      depth -= 1;
    j += 1;
  }
  return j;
}
const SCRIPT_RUNNERS = new Set(["python", "python3", "py", "node", "ruby", "perl", "php", "deno", "bun"]);
function runsScript(out) {
  let k = out.length;
  while (k > 0 && !("op" in out[k - 1]))
    k -= 1;
  return out.slice(k).some((t) => !("op" in t) && !t.q && SCRIPT_RUNNERS.has(t.v.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, "")));
}
function arithEnd(cmd, open) {
  let depth = 0;
  const stop = Math.min(cmd.length, open + 1000);
  for (let j = open;j < stop; j += 1) {
    const c = cmd[j];
    if (c === "(") {
      depth += 1;
      if (depth > 16)
        return -1;
    } else if (c === ")") {
      depth -= 1;
      if (depth === 1) {
        if (cmd[j + 1] !== ")")
          return -1;
        return /[;\n`]|\$\(|(?<![\w.-])[A-Za-z_][\w.-]*[ \t]+[A-Za-z.\/~_-]/.test(cmd.slice(open + 2, j)) ? -1 : j + 2;
      }
    }
  }
  return -1;
}
function heredocEnd(cmd, i, h) {
  while (i < cmd.length) {
    const e = cmd.indexOf(`
`, i);
    const line = cmd.slice(i, e < 0 ? cmd.length : e).replace(/\r$/, "");
    i = e < 0 ? cmd.length : e + 1;
    if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.end)
      break;
  }
  return i;
}
function substEnd(cmd, from, ps) {
  const n = cmd.length;
  if (!ps && cmd[from] === "(") {
    const a = arithEnd(cmd, from - 1);
    if (a >= 0)
      return a;
  }
  const heredocs = [];
  let depth = 1;
  let i = from;
  while (i < n) {
    const c = cmd[i];
    if (c === `
`) {
      i += 1;
      for (const h of heredocs.splice(0))
        i = heredocEnd(cmd, i, h);
    } else if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      i = j < 0 ? n : j + 1;
    } else if (c === '"') {
      i += 1;
      while (i < n && cmd[i] !== '"') {
        if (cmd[i] === (ps ? "`" : "\\"))
          i += 2;
        else if (cmd[i] === "$" && cmd[i + 1] === "(") {
          i = substEnd(cmd, i + 2, ps);
          if (i < 0)
            return -1;
        } else
          i += 1;
      }
      i += 1;
    } else if (c === (ps ? "`" : "\\"))
      i += 2;
    else if (c === "#" && (i === from || /[\s;&|()]/.test(cmd[i - 1]))) {
      while (i < n && cmd[i] !== `
`)
        i += 1;
    } else if (!ps && c === "<" && cmd[i + 1] === "<") {
      const m = cmd[i + 2] === "<" ? null : /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&()<>'"]+))/.exec(cmd.slice(i, i + 200));
      if (m)
        heredocs.push({ end: m[2] ?? m[3] ?? m[4], tabs: m[1] === "-" });
      i += m ? m[0].length : cmd[i + 2] === "<" ? 3 : 2;
    } else if (c === "(") {
      depth += 1;
      i += 1;
    } else if (c === ")") {
      depth -= 1;
      i += 1;
      if (!depth)
        return i;
    } else
      i += 1;
  }
  return -1;
}
function shellTokens(cmd, ps, depth = 0) {
  if (ps && /[ ‘-„]/.test(cmd)) {
    cmd = cmd.replace(/[“-„]/g, '"').replace(/[‘-‛]/g, "'").replace(/ /g, " ");
  }
  const out = [];
  const n = cmd.length;
  const heredocs = [];
  let i = 0;
  let closes = true;
  const word = () => {
    let v = "";
    let q = false;
    let x = false;
    const subs = [];
    while (i < n) {
      const c = cmd[i];
      if (` 	\r
;|&()<>`.includes(c))
        break;
      if (ps && (c === "{" || c === "}"))
        break;
      if (c === "$" && cmd[i + 1] === "(")
        break;
      if (c === "`" && !ps)
        break;
      if (c === "\\" && !ps) {
        const e = cmd[i + 1];
        if (e === `
`)
          i += 2;
        else if (e !== undefined && " \"'$`\\;&|()<>#".includes(e)) {
          v += e;
          q = true;
          i += 2;
        } else {
          v += c;
          i += 1;
        }
      } else if (c === "`") {
        v += cmd[i + 1] ?? "";
        q = true;
        i += 2;
      } else if (c === "'") {
        const j = cmd.indexOf("'", i + 1);
        const end = j < 0 ? n : j;
        v += cmd.slice(i + 1, end);
        q = true;
        i = end + 1;
      } else if (c === '"') {
        let j = i + 1;
        let s = "";
        while (j < n && cmd[j] !== '"') {
          const d = cmd[j];
          const e = cmd[j + 1];
          if (!ps && d === "\\" && e !== undefined && '"\\$`\n'.includes(e)) {
            if (e !== `
`)
              s += e;
            j += 2;
            continue;
          }
          if (ps && d === "`" && e !== undefined) {
            s += e;
            j += 2;
            continue;
          }
          if (d === "$" && e === "(" && closes) {
            const k = substEnd(cmd, j + 2, ps);
            if (k >= 0) {
              s += cmd.slice(j, k);
              subs.push(cmd.slice(j + 2, k - 1));
              j = k;
              x = true;
              continue;
            }
            closes = false;
          }
          if (!ps && d === "`") {
            let k = j + 1;
            while (k < n && cmd[k] !== "`")
              k += cmd[k] === "\\" ? 2 : 1;
            if (k < n) {
              s += cmd.slice(j, k + 1);
              subs.push(cmd.slice(j + 1, k).replace(/\\([`$\\])/g, "$1"));
              j = k + 1;
              x = true;
              continue;
            }
          }
          if (d === "$" && e !== undefined && /[\w({?@*#!$-]/.test(e) || !ps && d === "`")
            x = true;
          s += d;
          j += 1;
        }
        v += s;
        q = true;
        i = j + 1;
      } else if (!ps && c === "$" && cmd[i + 1] === "'") {
        let j = i + 2;
        while (j < n && cmd[j] !== "'") {
          const e = cmd[j + 1];
          if (cmd[j] === "\\" && e !== undefined) {
            v += `'"\\`.includes(e) ? e : cmd[j] + e;
            j += 2;
          } else {
            v += cmd[j];
            j += 1;
          }
        }
        q = true;
        i = j + 1;
      } else if (c === "$") {
        const e = cmd[i + 1];
        if (e === "{") {
          const k = cmd.indexOf("}", i);
          const braced = k < 0 || k - i > 80 ? "" : cmd.slice(i, k + 1);
          v += /^\$\{(?:env:)?\w+\}$/.test(braced) ? braced : "$";
          i = k < 0 ? n : k + 1;
          x = true;
        } else {
          if (e !== undefined && /[\w?@*#!$-]/.test(e))
            x = true;
          i += 1;
          v += "$";
        }
      } else {
        v += c;
        i += 1;
      }
    }
    return subs.length ? { v, q, x, subs } : { v, q, x };
  };
  while (i < n) {
    const c = cmd[i];
    if (c === `
`) {
      const at = out.length;
      out.push({ op: `
` });
      i += 1;
      const scripts = [];
      for (const h of heredocs.splice(0)) {
        const from = i;
        let stop = n;
        while (i < n) {
          const e = cmd.indexOf(`
`, i);
          const line = cmd.slice(i, e < 0 ? n : e).replace(/\r$/, "");
          const here = i;
          i = e < 0 ? n : e + 1;
          if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.end) {
            stop = here;
            break;
          }
        }
        if (h.script)
          scripts.push(cmd.slice(from, stop));
      }
      if (scripts.length)
        out.splice(at, 0, { v: scripts.join(`
`), q: true, x: false });
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i += 1;
      continue;
    }
    if (!ps && c === "\\" && cmd[i + 1] === `
`) {
      i += 2;
      continue;
    }
    if (ps && c === "`" && (cmd[i + 1] === `
` || cmd[i + 1] === "\r" && cmd[i + 2] === `
`)) {
      i += cmd[i + 1] === `
` ? 2 : 3;
      continue;
    }
    if (ps && c === "<" && cmd[i + 1] === "#") {
      const e = cmd.indexOf("#>", i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (c === "#") {
      while (i < n && cmd[i] !== `
`)
        i += 1;
      continue;
    }
    if (ps && c === "@" && cmd[i + 1] === "{") {
      i = hashEnd(cmd, i + 2);
      out.push({ v: "@{}", q: true, x: false });
      continue;
    }
    if (ps && c === "@" && (cmd[i + 1] === "'" || cmd[i + 1] === '"') && /^[ \t]*\r?\n/.test(cmd.slice(i + 2, i + 40))) {
      const close = cmd.indexOf(`
${cmd[i + 1]}@`, i + 2);
      i = close < 0 ? n : close + 3;
      out.push({ v: "", q: true, x: false });
      continue;
    }
    if (ps && c === "*" && cmd[i + 1] === ">") {
      i += 1;
      continue;
    }
    const r = /^(?:\d+|&)?(?:<<<|<<-|<<|>>|>&|>\||<&|>|<)/.exec(cmd.slice(i, i + 8));
    if (r) {
      i += r[0].length;
      const op = r[0].replace(/^(?:\d+|&)/, "");
      if (op === ">&" || op === "<&") {
        while (i < n && !` 	\r
;|&()`.includes(cmd[i]))
          i += 1;
        continue;
      }
      while (i < n && (cmd[i] === " " || cmd[i] === "\t"))
        i += 1;
      const target = word();
      if ((op === "<<" || op === "<<-") && target.v)
        heredocs.push({ end: target.v, tabs: op === "<<-", script: runsScript(out) });
      continue;
    }
    if (c === "&" || c === "|") {
      const two = cmd[i + 1] === c;
      out.push({ op: two ? c + c : c });
      i += two ? 2 : 1;
      continue;
    }
    if (c === ";") {
      out.push({ op: ";" });
      i += 1;
      continue;
    }
    if (!ps && c === "(" && cmd[i + 1] === "(" && (!out.length || ("op" in out[out.length - 1]))) {
      const a = arithEnd(cmd, i);
      if (a >= 0) {
        i = a;
        continue;
      }
    }
    if (c === "(") {
      const m = /^\(\s*\)/.exec(cmd.slice(i, i + 40));
      out.push({ op: m ? "fn" : "(" });
      i += m ? m[0].length : 1;
      continue;
    }
    if (c === ")") {
      out.push({ op: ")" });
      i += 1;
      continue;
    }
    if (c === "$" && cmd[i + 1] === "(") {
      out.push({ op: "$(" });
      const a = !ps && cmd[i + 2] === "(" ? arithEnd(cmd, i + 1) : -1;
      if (a >= 0)
        out.push({ op: ")" });
      i = a >= 0 ? a : i + 2;
      continue;
    }
    if (c === "`" && !ps) {
      out.push({ op: "`" });
      i += 1;
      continue;
    }
    if (ps && (c === "{" || c === "}")) {
      out.push({ op: c });
      i += 1;
      continue;
    }
    const before = i;
    const w = word();
    if (!w.q && (w.v === "{" || w.v === "}"))
      out.push({ op: w.v });
    else if (i > before) {
      out.push(w);
      if (depth < 4) {
        for (const s of w.subs ?? [])
          out.push({ op: "$(" }, ...shellTokens(s, ps, depth + 1), { op: ")" });
      }
    } else
      i += 1;
  }
  return out;
}
function foldDots(p, abs) {
  const out = [];
  const s = slashed(p);
  const unc = /^\/\/[^/]/.test(s);
  for (const part of (unc ? s.slice(1) : s).split("/")) {
    if (part === "." || part === "" && out.length)
      continue;
    if (part === ".." && out.length > (abs ? 1 : 0) && out[out.length - 1] !== "..")
      out.pop();
    else
      out.push(part);
  }
  return (unc ? "/" : "") + (out.join("/") || (abs ? "/" : ""));
}
function joinDir(base, to) {
  if (base === NO_DIR || base.length + to.length > 2048)
    return NO_DIR;
  const p = winPath(to);
  if (!p)
    return base;
  if (isAbs(p))
    return foldDots(p, true);
  return foldDots(base ? `${base}/${p}` : p, isAbs(base));
}
const WRAPPERS = {
  env: { args: ["-u", "-C", "-S"], pos: 0 },
  time: { args: [], pos: 0 },
  command: { args: [], pos: 0 },
  builtin: { args: [], pos: 0 },
  exec: { args: ["-a"], pos: 0 },
  nohup: { args: [], pos: 0 },
  setsid: { args: [], pos: 0 },
  stdbuf: { args: [], pos: 0 },
  nice: { args: ["-n"], pos: 0 },
  sudo: { args: ["-u", "-g", "-C", "-p", "-h", "-r", "-t"], pos: 0 },
  doas: { args: ["-u", "-C"], pos: 0 },
  timeout: { args: ["-s", "-k"], pos: 1 },
  xargs: { args: ["-I", "-n", "-L", "-P", "-d", "-E", "-s", "-a"], pos: 0 }
};
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]);
const DECLARE_WORDS = new Set(["export", "declare", "typeset", "local", "readonly"]);
const PS_VALUED = /^-(?:erroraction|ea|warningaction|wa|informationaction|ia|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv|stackname)$/i;
function otherHost(text, ghHost, ghRepo) {
  const github = (h) => /^(?:www\.)?github\.com$/i.test(h);
  if (ghHost && !github(ghHost))
    return true;
  const flag = /(?:^|\s)(?:-R|--repo)[\s=]+["']?(\S+)/.exec(text)?.[1];
  for (const r of [flag, ghRepo]) {
    const host = r ? /^(?:https?:\/\/)?(?:([^/]+)\/)?[^/]+\/[^/]+/i.exec(r)?.[1] : undefined;
    if (host && !github(host))
      return true;
  }
  return false;
}
const CD_WORDS = new Set(["cd", "chdir", "set-location", "sl", "pushd", "push-location", "popd", "pop-location"]);
const URL_PROGRAMS = new Set(["gh", "curl", "wget", "http", "https", "xh", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "python", "python3", "py", "node", "ruby", "perl", "php", "deno", "bun"]);
const ANY_ID = String.raw`(?:[^/\s$]|\$(?!\()|\$\([^)]*\))+`;
const DISPATCH_URL = new RegExp(String.raw`(?:^|[\s"'/])(?:actions/workflows/[^/\s]+/dispatches|actions/runs/${ANY_ID}/(?:rerun|rerun-failed-jobs)|actions/jobs/${ANY_ID}/rerun|repos/[\w.-]+/[\w.-]+/dispatches)`);
const rejoin = (ws) => ws.length === 1 ? ws[0].v : ws.map((w) => w.q ? `"${w.v.replace(w.x ? /[`"]/g : /[`"$]/g, "`$&")}"` : w.v).join(" ");
const START_VALUED = ["filepath", "argumentlist", "workingdirectory", "verb", "windowstyle", "redirectstandardinput", "redirectstandardoutput", "redirectstandarderror", "credential", "environment"];
const START_PARAMS = [...START_VALUED, "wait", "nonewwindow", "passthru", "usenewenvironment", "loaduserprofile"];
function startParam(w, names) {
  const n = !w.q && w.v.startsWith("-") ? w.v.slice(1).toLowerCase() : "";
  if (n === "args")
    return "argumentlist";
  const hits = n.length >= 3 ? names.filter((f) => f.startsWith(n)) : [];
  return hits.length === 1 ? hits[0] : undefined;
}
function launched(args) {
  let dir = null;
  if (args.some((w) => startParam(w, START_PARAMS))) {
    let file = "";
    let list = "";
    for (let k = 0;k < args.length; k += 1) {
      const w = args[k];
      const p = startParam(w, START_VALUED);
      const next = args[k + 1];
      if (p && next) {
        k += 1;
        if (p === "filepath")
          file = next.q && /\s/.test(next.v) ? `"${next.v}"` : next.v;
        else if (p === "argumentlist")
          list = next.x ? "$" : /\s/.test(next.v) ? next.v : next.v.split(",").join(" ");
        else if (p === "workingdirectory")
          dir = next.x ? NO_DIR : next.v;
      } else if (!file && !w.v.startsWith("-"))
        file = w.q && /\s/.test(w.v) ? `"${w.v}"` : w.v;
    }
    return { text: `${file} ${list}`, dir };
  }
  let k = args[0]?.q ? 1 : 0;
  for (;k < args.length; k += 1) {
    const w = args[k];
    if (w.q || !/^\/{1,2}[A-Za-z]/.test(w.v))
      break;
    const v = w.v.replace(/^\/{1,2}/, "");
    if (/^d$/i.test(v)) {
      const next = args[++k];
      dir = !next || next.x ? NO_DIR : next.v;
    } else if (/^d./i.test(v))
      dir = v.slice(1);
    else if (/^(?:node|affinity)$/i.test(v))
      k += 1;
  }
  return { text: rejoin(args.slice(k)), dir };
}
function storesBlock(words) {
  const [a, b] = words;
  if (!a)
    return false;
  if (words.length === 1)
    return /^\$\w+=$/.test(a.v);
  return words.length === 2 && !!b && !b.q && b.v === "=" && /^\$\w+$/.test(a.v);
}
function dryRunText(cmd, ps) {
  let pushed = false;
  let git = false;
  const toks = shellTokens(cmd, ps);
  for (const t of toks)
    if (!("op" in t) && t.v.split(/[\s,]+/).some((p) => /^git(?:\.exe)?$/i.test(p.replace(/^.*[\\/]/, ""))))
      git = true;
  let soft = false;
  let gitHere = false;
  for (const t of toks) {
    if ("op" in t) {
      if (soft && !gitHere)
        return true;
      pushed = soft = gitHere = false;
      continue;
    }
    for (const p of t.v.split(/[\s,]+/)) {
      if (/^git(?:\.exe)?$/i.test(p.replace(/^.*[\\/]/, "")))
        gitHere = true;
      if (p === "push")
        pushed = true;
      else if (/^(?:--dry-run|-dry-?run)$/i.test(p) || ps && /^-whatif$/i.test(p))
        return true;
      else if (/^DRY_?RUN=(?:1|true|yes)$/i.test(p))
        soft = true;
      else if (pushed && git && /^-[a-z]*n[a-z]*$/.test(p))
        return true;
    }
  }
  return soft && !gitHere;
}
const VIEWERS = new Set([
  "cat",
  "bat",
  "type",
  "head",
  "tail",
  "less",
  "more",
  "nl",
  "tac",
  "wc",
  "sort",
  "uniq",
  "cut",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "findstr",
  "sed",
  "echo",
  "printf",
  "ls",
  "dir",
  "cd",
  "pushd",
  "popd",
  "pwd",
  "true",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "select-object",
  "select",
  "where-object",
  "write-output",
  "write-host",
  "out-string",
  "get-childitem",
  "gci",
  "set-location",
  "sl",
  "awk",
  "gawk",
  "mawk",
  "jq",
  "yq",
  "tee",
  "tr",
  "rev",
  "fold",
  "fmt",
  "column",
  "paste",
  "diff",
  "cmp",
  "od",
  "xxd",
  "hexdump",
  "strings",
  "base64",
  "zcat",
  "bzcat",
  "xzcat",
  "unzip",
  "curl",
  "wget",
  "http",
  "xh",
  "foreach-object",
  "foreach",
  "%",
  "?",
  "format-list",
  "fl",
  "format-table",
  "ft",
  "out-host",
  "tee-object",
  "measure-object",
  "sort-object",
  "convertfrom-json",
  "convertto-json",
  "invoke-webrequest",
  "iwr",
  "invoke-restmethod",
  "irm",
  "get-clipboard"
]);
const GIT_VIEWS = new Set(["show", "log", "diff", "blame", "grep", "reflog", "cat-file", "status", "ls-files", "shortlog", "stash", "notes", "format-patch", "rev-parse", "rev-list", "describe", "ls-tree", "show-ref", "branch", "tag", "config"]);
function readsOnly(cmd, ps) {
  let mode = "";
  let skip = false;
  let seen = false;
  for (const t of shellTokens(cmd, ps)) {
    if ("op" in t) {
      if (mode === "git")
        return false;
      mode = "";
      skip = false;
      continue;
    }
    if (mode === "ok")
      continue;
    if (mode === "git") {
      if (skip)
        skip = false;
      else if (/^-[Cc]$|^--(?:git-dir|work-tree|namespace)$/.test(t.v))
        skip = true;
      else if (!t.v.startsWith("-")) {
        if (!GIT_VIEWS.has(t.v))
          return false;
        mode = "ok";
      }
      continue;
    }
    if (!ps && /^[A-Za-z_]\w*=/.test(t.v))
      continue;
    const w = t.v.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
    if (ps && /^\$(?:_|psitem)(?:\.\w+)*$/.test(w)) {
      seen = true;
      continue;
    }
    if (w === "git")
      mode = "git";
    else if (VIEWERS.has(w))
      mode = "ok";
    else
      return false;
    seen = true;
  }
  return seen && mode !== "git";
}
function readShell(cmd, ps, depth = 0, start = "") {
  const res = { pushes: [], dispatches: [], writes: [], dirs: [], looks: [], end: start };
  const loops = new Map;
  let cwd = start;
  let words = [];
  const stack = [];
  const dirStack = [];
  let func = false;
  let skip = 0;
  const note = (d) => {
    if (d && d !== NO_DIR && res.dirs.length < 8 && !res.dirs.includes(d))
      res.dirs.push(d);
  };
  const look = (d) => {
    if (d !== NO_DIR && res.looks.length < MAX_LOCAL && !res.looks.includes(d))
      res.looks.push(d);
  };
  const merge = (r) => {
    res.pushes.push(...r.pushes.slice(0, Math.max(0, MAX_CMDS - res.pushes.length)));
    res.dispatches.push(...r.dispatches.slice(0, Math.max(0, MAX_CMDS - res.dispatches.length)));
    res.writes.push(...r.writes.slice(0, Math.max(0, MAX_CMDS - res.writes.length)));
    for (const d of r.dirs)
      note(d);
    for (const d of r.looks)
      look(d);
  };
  const gitCmd = (args, env) => {
    let dir = cwd;
    let gd = env.get("GIT_DIR");
    let wt = env.get("GIT_WORK_TREE");
    const val = (w) => !w || w.x ? NO_DIR : w.v;
    let j = 0;
    for (;j < args.length; j += 1) {
      const v = args[j].v;
      if (v === "-C") {
        const t = args[++j];
        dir = !t || t.x ? NO_DIR : joinDir(dir, t.v);
      } else if (v === "-c" || v === "--namespace" || v === "--exec-path")
        j += 1;
      else if (v === "--git-dir")
        gd = val(args[++j]);
      else if (v === "--work-tree")
        wt = val(args[++j]);
      else if (v.startsWith("--git-dir="))
        gd = args[j].x ? NO_DIR : v.slice(10);
      else if (v.startsWith("--work-tree="))
        wt = args[j].x ? NO_DIR : v.slice(12);
      else if (!v.startsWith("-") || v === "-")
        break;
    }
    if (wt !== undefined)
      dir = wt === NO_DIR ? NO_DIR : joinDir(dir, wt);
    else if (gd !== undefined)
      dir = gd === NO_DIR ? NO_DIR : joinDir(dir, gd.replace(/(?:^|[\\/])\.git[\\/]*$/, ""));
    const sub = args[j];
    if (sub && !sub.x && LOCAL_GIT.has(sub.v))
      look(dir);
    if (sub?.v !== "push" || sub.x)
      return;
    let stop = false;
    let remote = null;
    let rest = false;
    let del = false;
    const refs = [];
    let computed = false;
    for (let m = j + 1;m < args.length; m += 1) {
      const w = args[m];
      const v = w.v;
      if (!rest && v === "--")
        rest = true;
      else if (!rest && v.startsWith("--")) {
        const eq = v.indexOf("=");
        const name = eq < 0 ? v : v.slice(0, eq);
        if (name === "--dry-run" || name === "--help")
          stop = true;
        else if (name === "--delete")
          del = true;
        else if (name === "--repo")
          remote = eq < 0 ? val(args[++m]) : w.x ? NO_DIR : v.slice(eq + 1);
        else if (eq < 0 && (name === "--push-option" || name === "--receive-pack" || name === "--exec" || name === "--recurse-submodules"))
          m += 1;
      } else if (!rest && v.length > 1 && v.startsWith("-")) {
        for (let q = 1;q < v.length && /[A-Za-z]/.test(v[q]); q += 1) {
          if (v[q] === "n" || v[q] === "h")
            stop = true;
          else if (v[q] === "d")
            del = true;
          else if (v[q] === "o") {
            if (q === v.length - 1)
              m += 1;
            break;
          }
        }
      } else if (remote === null)
        remote = w.x ? NO_DIR : v;
      else {
        refs.push(v);
        if (w.x)
          computed = true;
      }
    }
    if (del || refs.length && refs.every((r) => r.startsWith(":")))
      stop = true;
    const to = refs.length === 1 && !computed && remote && /:\/\/|@/.test(remote) ? refs[0].replace(/^\+/, "").replace(/^.*:/, "").replace(/^refs\/heads\//, "") : "";
    const branch = to && to !== "HEAD" && !/^refs\/|^v?\d+\.|[*~^]/.test(to) ? to : null;
    if (res.pushes.length < MAX_CMDS)
      res.pushes.push({ dir, remote, stop, branch });
    note(dir);
  };
  const moveDir = (prog, args) => {
    if (prog === "popd" || prog === "pop-location") {
      cwd = dirStack.pop() ?? NO_DIR;
      note(cwd);
      return;
    }
    if (prog === "pushd" || prog === "push-location")
      dirStack.push(cwd);
    let t;
    for (let m = 0;m < args.length && !t; m += 1) {
      const a = args[m];
      const glued = ps ? /^-(?:path|literalpath|lp):([\s\S]*)$/i.exec(a.v) : null;
      if (glued)
        t = { v: glued[1], q: true, x: a.x };
      else if (ps && !a.q && PS_VALUED.test(a.v))
        m += 1;
      else if (a.q || !(/^(?:-p|-l|-e|-@|--|\/d|-path|-literalpath)$/i.test(a.v) || ps && /^-[a-z]\w*$/i.test(a.v)))
        t = a;
    }
    if (!t)
      cwd = ps ? cwd : joinDir(cwd, "~");
    else
      cwd = t.x || t.v === "-" ? NO_DIR : joinDir(cwd, t.v);
    note(cwd);
  };
  const vars = new Map;
  const varKey = (name) => ps ? name.toLowerCase() : name;
  for (const name of ps ? ["home", "env:home", "env:userprofile"] : ["HOME", "USERPROFILE"])
    vars.set(name, "~");
  const exported = new Map;
  const setEnv = (name, val) => {
    const m = ps ? /^env:(\w+)$/i.exec(name) : null;
    if (!m)
      return;
    if (val === null)
      exported.delete(m[1].toUpperCase());
    else
      exported.set(m[1].toUpperCase(), val);
  };
  const varOne = ps ? /^\$(?:\{((?:env:)?\w+)\}|((?:env:)?\w+))$/i : /^\$(?:\{(\w+)\}|(\w+))$/;
  const varAll = ps ? /\$(?:\{((?:env:)?\w+)\}|((?:env:)?\w+))/gi : /\$(?:\{(\w+)\}|(\w+))/g;
  const subst = (w) => {
    const m = w.x ? varOne.exec(w.v) : null;
    const val = m ? vars.get(varKey(m[1] ?? m[2])) : undefined;
    if (w.x && !m) {
      let known = true;
      const v = w.v.replace(varAll, (s, braced, bare) => {
        const k = vars.get(varKey(braced ?? bare));
        if (k === undefined)
          known = false;
        return k ?? s;
      });
      return known && v !== w.v && !/\$[\w({?@*#!$-]/.test(v) ? { v, q: w.q, x: false } : w;
    }
    return val === undefined ? w : { v: val, q: w.q, x: false };
  };
  const declare = (kind, args) => {
    let out = kind === "export";
    for (const w of args) {
      if (!w.q && /^[-+]\w+$/.test(w.v)) {
        if (w.v.startsWith("-") && w.v.includes("x"))
          out = true;
        continue;
      }
      const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v);
      if (!a)
        continue;
      if (w.x)
        vars.delete(a[1]);
      else
        vars.set(a[1], a[2]);
      if (out)
        exported.set(a[1], w.x ? NO_DIR : a[2]);
    }
  };
  const simple = (all) => {
    const head = ps ? /^\$((?:env:)?\w+)(?:([+\-*/%]?=)([\s\S]*))?$/i.exec(all[0].v) : null;
    const spaced = head && !head[2] && all[1] && !all[1].q ? /^[+\-*/%]?=$/.exec(all[1].v) : null;
    if (head && (head[2] || spaced)) {
      const op = head[2] ?? spaced[0];
      const rest = head[2] ? head[3] ? [{ v: head[3], q: all[0].q, x: head[3].includes("$") }, ...all.slice(1)] : all.slice(1) : all.slice(2);
      const one = rest.length === 1 ? subst(rest[0]) : null;
      if (op === "=" && one && !one.x && (one.q || !/^[A-Za-z][\w-]*$/.test(one.v))) {
        vars.set(varKey(head[1]), one.v);
        setEnv(head[1], one.v);
      } else {
        vars.delete(varKey(head[1]));
        setEnv(head[1], null);
        if (op === "=" && rest.length)
          simple(rest);
      }
      return;
    }
    const ws = all.map(subst);
    if (!ps && ws[0].v === "for" && ws[2]?.v === "in") {
      const vals = ws.slice(3);
      vars.delete(ws[1].v);
      loops.delete(ws[1].v);
      if (vals.length && vals.every((w) => !w.x))
        loops.set(ws[1].v, vals.map((w) => w.v));
      return;
    }
    if (!/^(?:done|fi|esac|\}|\))$/.test(ws[0].v))
      cmdSeq += 1;
    const env = new Map(exported);
    const assigned = [];
    let wd = null;
    let k = 0;
    for (;k < ws.length; k += 1) {
      const w = ws[k];
      const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v);
      if (a) {
        env.set(a[1], w.x ? NO_DIR : a[2]);
        assigned.push([a[1], w.x ? null : a[2]]);
        continue;
      }
      if (w.q || w.x)
        break;
      if (!ps && DECLARE_WORDS.has(w.v)) {
        declare(w.v, ws.slice(k + 1));
        return;
      }
      const f = w.v.toLowerCase();
      if (SHELL_KEYWORDS.has(f))
        continue;
      const spec = WRAPPERS[f];
      if (!spec)
        break;
      let j = k + 1;
      while (j < ws.length && !ws[j].q && ws[j].v.startsWith("-")) {
        const o = ws[j];
        const dir = f === "env" ? /^(?:-C|--chdir)$/.test(o.v) ? ws[j + 1] : o.v.startsWith("--chdir=") ? { ...o, v: o.v.slice(8) } : undefined : undefined;
        if (dir)
          wd = dir.x ? NO_DIR : joinDir(wd ?? cwd, dir.v);
        j += spec.args.includes(o.v) || f === "env" && o.v === "--chdir" ? 2 : 1;
      }
      k = j + spec.pos - 1;
    }
    const p = ws[k];
    if (!p && !ps)
      for (const [name, val] of assigned)
        val === null ? vars.delete(name) : vars.set(name, val);
    if (!p || p.x)
      return;
    const prog = p.v.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, "");
    const args = ws.slice(k + 1);
    const outer = cwd;
    if (wd !== null)
      cwd = wd;
    if (CD_WORDS.has(prog))
      moveDir(prog, args);
    else if (prog === "git")
      gitCmd(args, env);
    else if (prog === "export" && !ps) {
      for (const w of args) {
        const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v);
        if (a)
          w.x ? exported.delete(a[1]) : exported.set(a[1], a[2]);
      }
    } else {
      const text = args.map((w) => w.v).join(" ");
      const repoFlag = (w) => !!w && !w.q && /^(?:-R|--repo)$/.test(w.v);
      const glued = (w) => w.q ? null : /^(?:--repo=|-R=?)(.+)$/.exec(w.v)?.[1] ?? null;
      const sub = prog === "gh" ? args.filter((w, m) => !(repoFlag(w) || repoFlag(args[m - 1]) || glued(w))) : args;
      const spell = (w) => {
        if (!w.x)
          return [w.v];
        for (const [name, vals] of loops) {
          const re = new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)`, "g");
          if (re.test(w.v))
            return vals.map((v) => w.v.replace(re, () => v)).filter((v) => !v.includes("$"));
        }
        return [];
      };
      const flagged = () => {
        if (prog !== "gh")
          return null;
        const i = args.findIndex((w) => repoFlag(w) || glued(w));
        if (i < 0)
          return null;
        const at = args[i];
        const word = repoFlag(at) ? args[i + 1] : { ...at, v: glued(at) };
        const names = (word ? spell(word) : []).map((v) => v.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "").replace(/(?:\.git)?\/?$/, "")).filter((v) => REPO_RE.test(v));
        return names.length ? names : [NO_DIR];
      };
      const a0 = sub[0]?.v;
      const a1 = sub[1]?.v;
      const help = args.some((w) => !w.q && (w.v === "--help" || w.v === "-h"));
      const reads = API_PROGRAMS.has(prog) && apiMethod(args) === "GET";
      if (prog === "gh" && !help && (a0 === "workflow" && a1 === "run" || a0 === "run" && a1 === "rerun") || URL_PROGRAMS.has(prog) && !reads && !(prog === "gh" && help) && DISPATCH_URL.test(text)) {
        const gh = env.get("GH_REPO") ?? (ps ? vars.get("env:gh_repo") : exported.get("GH_REPO"));
        const dir = args.some((w) => w.x && /repos\/\S*\$/.test(w.v)) ? NO_DIR : cwd;
        if (res.dispatches.length < MAX_CMDS && !(prog === "gh" && otherHost(text, env.get("GH_HOST"), gh))) {
          const names = flagged();
          if (!names)
            res.dispatches.push({ dir, text, repo: gh && REPO_RE.test(gh) ? gh : null, seq: cmdSeq });
          else
            for (const r of names)
              res.dispatches.push({ dir: r === NO_DIR ? NO_DIR : dir, text, repo: r === NO_DIR ? null : r, seq: cmdSeq });
        }
        note(cwd);
      } else if (API_PROGRAMS.has(prog) && !(prog === "gh" && help) && res.writes.length < MAX_CMDS) {
        const gh = env.get("GH_REPO") ?? (ps ? vars.get("env:gh_repo") : exported.get("GH_REPO"));
        const own = gh && REPO_RE.test(gh) ? gh : gh ? NO_DIR : null;
        const add = (kind, repo, more = {}) => res.writes.push({ dir: repo === NO_DIR ? NO_DIR : cwd, text, repo: repo === NO_DIR ? null : repo, seq: cmdSeq, kind, num: more.num ?? 0, head: more.head ?? "", auto: more.auto ?? false });
        const api = prog !== "gh" || a0 === "api" ? apiWrite(prog, args) : null;
        const cmd = prog === "gh" && a0 !== "api" ? ghWrite(sub) : null;
        if (api)
          add(api.kind, api.repo ?? own, { num: api.num });
        else if (cmd && !otherHost(text, env.get("GH_HOST"), gh)) {
          for (const repo of cmd.repo ? [cmd.repo] : flagged() ?? [own]) {
            for (const t of cmd.target ? cmd.target.x && !spell(cmd.target).length ? [""] : spell(cmd.target) : [""]) {
              const at = PR_URL.exec(t);
              if (/^https?:/i.test(t) && !at)
                continue;
              const num = at ? Number(at[2]) : /^#?\d+$/.test(t) ? Number(t.replace("#", "")) : 0;
              if (res.writes.length < MAX_CMDS)
                add(cmd.kind, at ? at[1] : repo, { num, head: cmd.head || (num ? "" : t.replace(/^[^:]+:/, "")), auto: cmd.auto });
            }
          }
        }
        if (api || cmd)
          note(cwd);
      }
      if (depth < 3) {
        if (["bash", "sh", "zsh", "dash", "ksh"].includes(prog)) {
          const c = args.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w.v));
          if (c >= 0 && args[c + 1])
            merge(readShell(args[c + 1].v, false, depth + 1, cwd));
        } else if (prog === "powershell" || prog === "pwsh") {
          const c = args.findIndex((w) => /^-c(?:ommand)?$/i.test(w.v));
          const wd = c >= 0 ? args.findIndex((w, j) => j < c && /^-(?:wd|work\w*)$/i.test(w.v)) : -1;
          const at = wd >= 0 && args[wd + 1] ? args[wd + 1].x ? NO_DIR : joinDir(cwd, args[wd + 1].v) : cwd;
          if (c >= 0)
            merge(readShell(args.slice(c + 1).map((w) => w.v).join(" "), true, depth + 1, at));
        } else if (prog === "eval")
          merge(readShell(text, false, depth + 1, cwd));
        else if (ps && (prog === "invoke-expression" || prog === "iex"))
          merge(readShell(rejoin(args), true, depth + 1, cwd));
        else if (prog === "cmd") {
          const c = args.findIndex((w) => !w.q && /^\/{1,2}[ck]$/i.test(w.v));
          if (c >= 0)
            merge(readShell(rejoin(args.slice(c + 1)), true, depth + 1, cwd));
        } else if (prog === "wsl") {
          let j = 0;
          let at = cwd;
          while (j < args.length && !args[j].q && args[j].v.startsWith("-")) {
            const f = args[j].v;
            if (f === "--cd" && args[j + 1])
              at = args[j + 1].x ? NO_DIR : joinDir(cwd, args[j + 1].v);
            j += /^(?:-d|--distribution|-u|--user|--cd)$/.test(f) ? 2 : 1;
            if (f === "-e" || f === "--exec" || f === "--")
              break;
          }
          const line = args.length - j === 1 ? args[j].v : args.slice(j).map((w) => !w.q ? w.v : w.x ? `"${w.v.replace(/["\\`]/g, "\\$&")}"` : `'${w.v.replace(/'/g, `'\\''`)}'`).join(" ");
          if (j < args.length)
            merge(readShell(line, false, depth + 1, at));
        } else if (prog === "start" || prog === "start-process" || prog === "saps") {
          const l = launched(args);
          merge(readShell(l.text, true, depth + 1, l.dir === null ? cwd : l.dir === NO_DIR ? NO_DIR : joinDir(cwd, l.dir)));
        }
      }
    }
    if (wd !== null)
      cwd = outer;
  };
  const run = () => {
    if (words.length)
      simple(words);
    words = [];
  };
  for (const t of shellTokens(cmd, ps)) {
    if (skip) {
      if ("op" in t) {
        if (t.op === "{" || t.op === "(" || t.op === "$(")
          skip += 1;
        else if (t.op === "}" || t.op === ")")
          skip -= 1;
      }
      continue;
    }
    if (!("op" in t)) {
      func = false;
      words.push(t);
      continue;
    }
    const op = t.op;
    const open = op === "$(" || op === "(" || op === "`" && stack[stack.length - 1]?.op !== "`";
    if (op === "fn") {
      if (words.length === 1 || words.length === 2 && words[0].v === "function") {
        func = true;
        words = [];
      }
    } else if ((op === "{" || op === "(") && (func || words[0]?.v === "function" || op === "{" && storesBlock(words))) {
      func = false;
      words = [];
      skip = 1;
    } else if (open) {
      stack.push({ op, saved: cwd, words });
      words = [];
    } else if (op === ")" || op === "`") {
      const top = stack[stack.length - 1];
      if (!top)
        words = [];
      else if (!(op === ")" && top.op === "`")) {
        const lone = ps && top.op === "(" && top.words.length && words.length === 1 && words[0].q && !words[0].x ? words[0] : undefined;
        run();
        stack.pop();
        cwd = top.saved;
        words = top.words;
        const last = words[words.length - 1];
        if (lone)
          words.push(lone);
        else if ((top.op !== "(" || words.length) && !(last && /^[A-Za-z_]\w*=/.test(last.v)))
          words.push({ v: "$", q: false, x: true });
      }
    } else
      run();
  }
  run();
  note(cwd);
  res.end = cwd;
  return res;
}
async function repoOfDir($, dir, remote = "origin", push = false) {
  if (dir === NO_DIR || remote === NO_DIR)
    return null;
  let cwd = dir ?? "";
  if (!cwd || !isAbs(cwd)) {
    const root = await $.session.root().catch(() => "");
    cwd = cwd ? normPath(`${root}/${cwd}`) : root;
  }
  if (!cwd)
    return null;
  const name = remote ?? await pushRemoteOf($, cwd) ?? "origin";
  const out = await $.process.run(["git", "-C", cwd, "remote", "get-url", ...push ? ["--push"] : [], name]).catch(() => null);
  if (!out || out.exitCode !== 0)
    return null;
  for (const line of String(out.stdout).split(`
`)) {
    const repo = repoInText(await githubUrl($, line.trim()));
    if (repo)
      return repo;
  }
  return null;
}
async function repoOfGh($, dir) {
  if (dir === NO_DIR)
    return null;
  const root = isAbs(dir) ? "" : await $.session.root().catch(() => "");
  const cwd = isAbs(dir) ? dir : dir ? normPath(`${root}/${dir}`) : root;
  const cfg = cwd ? await $.process.run(["git", "-C", cwd, "config", "--get-regexp", "^remote\\..*\\.gh-resolved$"]).catch(() => null) : null;
  const m = cfg && cfg.exitCode === 0 ? /^remote\.(\S+)\.gh-resolved (\S+)/m.exec(String(cfg.stdout)) : null;
  if (m && m[2] !== "base" && REPO_RE.test(m[2]))
    return m[2];
  return repoOfDir($, dir, m && m[2] === "base" ? m[1] : "origin");
}
async function pushRemoteOf($, cwd) {
  const run = (args) => $.process.run(["git", "-C", cwd, ...args]).catch(() => null);
  const cfg = await run(["config", "--get-regexp", "^(remote\\.pushdefault|branch\\..*\\.(pushremote|remote))$"]);
  if (!cfg || cfg.exitCode !== 0)
    return null;
  const conf = new Map;
  for (const line of String(cfg.stdout).split(`
`)) {
    const m = /^(\S+)\s+(\S+)\s*$/.exec(line);
    if (m && !conf.has(m[1]))
      conf.set(m[1], m[2]);
  }
  let branch = "";
  if ([...conf.keys()].some((k) => k.startsWith("branch."))) {
    const head = await run(["symbolic-ref", "--short", "-q", "HEAD"]);
    branch = head && head.exitCode === 0 ? String(head.stdout).trim() : "";
  }
  const ok = (v) => v && /^\w[\w./-]*$/.test(v) ? v : null;
  return ok(branch ? conf.get(`branch.${branch}.pushremote`) : undefined) ?? ok(conf.get("remote.pushdefault")) ?? ok(branch ? conf.get(`branch.${branch}.remote`) : undefined);
}
const sshGithub = new Set;
async function isGithubHost($, host) {
  if (!/^\w[\w.-]*$/.test(host))
    return false;
  if (sshGithub.has(host.toLowerCase()))
    return true;
  const out = await $.process.run(["ssh", "-G", host]).catch(() => null);
  const name = out && out.exitCode === 0 ? /^hostname[ \t]+(\S+)/im.exec(String(out.stdout))?.[1] : undefined;
  if (!name || !/^(?:ssh\.)?github\.com$/i.test(name))
    return false;
  if (sshGithub.size > 100)
    sshGithub.clear();
  sshGithub.add(host.toLowerCase());
  return true;
}
const SSH_HOST = /^(?:ssh:\/\/)?(?:[^@\s/]+@)?(\w[\w.-]*)(?::(?!\/\/)|\/)/;
async function githubUrl($, u) {
  if (!u || repoInText(u))
    return u;
  const host = SSH_HOST.exec(u)?.[1];
  return host && await isGithubHost($, host) ? u.replace(host, "github.com") : u;
}
async function unaliasOutput($, result) {
  const text = outputText(result);
  if (!new RegExp(`${TO_START}To\\s`).test(text))
    return result;
  const hosts = new Set;
  for (const m of text.matchAll(new RegExp(`${TO_START}To\\s+(?:ssh:\\/\\/)?(?:[^@\\s/]+@)?(\\w[\\w.-]*)(?::(?!\\/\\/)|\\/)`, "g"))) {
    if (!/github\.com/i.test(m[1]) && hosts.size < 3)
      hosts.add(m[1]);
  }
  const yes = new Set;
  for (const h of hosts)
    if (await isGithubHost($, h))
      yes.add(h);
  if (!yes.size)
    return result;
  const stdout = text.replace(new RegExp(`(${TO_START}To\\s+(?:ssh:\\/\\/)?(?:[^@\\s/]+@)?)(\\w[\\w.-]*)(?=:(?!\\/\\/)|\\/)`, "g"), (all, pre, h) => yes.has(h) ? `${pre}github.com` : all);
  return { stdout, stderr: "" };
}
async function repoOfPush($, p) {
  const r = p.remote;
  if (r && /^[a-z+]+:\/\/|^[\w.-]+@[\w.-]+:|github\.com/i.test(r))
    return repoInText(await githubUrl($, r));
  return repoOfDir($, p.dir, r ?? null, true);
}
const PUSHED_REF_RE = /(?:^|\n)[ \t]*(?:[+*!=t-][ \t]*)?(?:\[(?:new (?:branch|tag|reference)|tag update)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+\S+|(?:^|\n)[ +*t]\t[^\t\n]*\t(?:\[(?:new (?:branch|tag|reference)|tag update)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})/;
const looksPushed = (result) => repoOfPushOutput(result) !== null && PUSHED_REF_RE.test(outputText(result));
const PUSH_FAILED = /error: failed to push|!\s*\[(?:remote )?rejected\]|\[(?:remote failure|remote rejected|rejected|deleted|up to date)\]|^=\t|Everything up-to-date|^[ \t]*(?:fatal|error): |remote: (?:Permission|error|fatal)|Permission denied|Authentication failed|^usage: git push/m;
const DISPATCH_FAILED = /"status"\s*:\s*"[45]\d\d"|^HTTP\/[\d.]+ [45]\d\d|^StatusCode[ \t]*:[ \t]*[45]\d\d|could not create workflow dispatch event|could not find any workflows named|failed to rerun|\(HTTP [45]\d\d\)|HTTP [45]\d\d:|^[ \t]*[45]\d\d[ \t]*\r?$/m;
const GH_REFUSED = /^\s*(?:GraphQL: |failed to |gh: |could not |unknown (?:flag|command|shorthand)|no (?:open )?pull requests? found|none of the git remotes|error connecting to|accepts )|is not mergeable|gh auth login|command not found|is not recognized|a pull request for branch .* already exists|"message"\s*:\s*"(?:Not Found|Bad credentials|Validation Failed)/im;
const refusals = (text) => text.split(`
`).filter((line) => DISPATCH_FAILED.test(line)).length;
const gitDirs = new Map;
const dirRepo = new Map;
const dirVia = new Set;
const MAX_GIT_DIRS = 40;
const READ_MAX = 1 << 20;
const REFS_MS = 15000;
const dirNone = new Map;
const NONE_MS = REFS_MS - 1000;
const bareDirs = new Map;
const MAX_BARE_DIRS = 20;
let refsTimer = null;
let checkingRefs = false;
let spans = [];
const MAX_SPANS = 500;
const TASK_MAX_MS = 60 * 60000;
const DETACHED_MS = 10 * 60000;
const detaches = (cmd, ps) => ps ? /(?:^|[\s;{(|])(?:Start-Process|saps|start|Start-Job)\s(?![^\n;|]*\s-Wait\b)/i.test(cmd) : /\b(?:nohup|setsid|disown)\b|(?:^|[\s)])&(?=\s|$)/.test(cmd);
function openSpan(start, text = "") {
  const s = { start, end: 1 / 0, text: text.slice(0, 20000).toLowerCase() };
  if (spans.length >= MAX_SPANS) {
    const i = spans.findIndex((x) => x.end !== 1 / 0);
    spans.splice(i < 0 ? 0 : i, 1);
  }
  spans.push(s);
  return s;
}
const spansAt = (at) => spans.filter((s) => at >= s.start - 1000 && at <= (s.task ? Math.min(s.end, s.start + TASK_MAX_MS) : s.end));
const SURE = 3;
const PUSH_WORD_RE = /\bpush\b|\bsend-pack\b|\bpr\s+merge\b/;
const CLAIM_MS = REFS_MS + 5000;
const CLAIM_TTL_MS = 10 * 60000;
let myClaims = [];
function scoreOf(at, gitDir) {
  const dir = normPath(gitDir).toLowerCase().replace(/\/\.git$/, "");
  const name = dir.split("/").pop() ?? "";
  return spansAt(at).reduce((best, s) => {
    if (s.sure)
      return SURE;
    const text = slashed(s.text ?? "");
    return Math.max(best, (PUSH_WORD_RE.test(text) ? 2 : 0) + (name && text.includes(name) ? 1 : 0));
  }, 0);
}
async function otherChats($, now) {
  for (const key of await $.store.keys()) {
    if (!key.startsWith("s:") || key === sessionKey)
      continue;
    const v = await $.store.get(key);
    if (typeof v?.at === "number" && now - v.at < TOUCH_MS * 2)
      return true;
  }
  return false;
}
async function claim($, p, now) {
  const key = `p:${p.id}:${sessionKey.slice(2)}`;
  myClaims = [...myClaims.filter((c) => c.key !== key && now - c.at < CLAIM_TTL_MS), { key, at: p.at, score: p.score }];
  await $.store.set(key, { score: p.score, at: now });
  $.clock.after(CLAIM_TTL_MS, () => {
    $.store.delete(key).catch(() => {
      return;
    });
  });
}
async function claimSure($, span) {
  span.sure = true;
  for (const c of myClaims) {
    if (c.score >= SURE || c.at < span.start - 1000 || c.at > span.end)
      continue;
    c.score = SURE;
    await $.store.set(c.key, { score: SURE, at: await $.clock.now() });
  }
}
async function wins($, p) {
  const own = `p:${p.id}:${sessionKey.slice(2)}`;
  const score = Math.max(p.score, myClaims.find((c) => c.key === own)?.score ?? 0);
  if (score >= SURE)
    return true;
  for (const key of await $.store.keys()) {
    if (!key.startsWith(`p:${p.id}:`) || key === own)
      continue;
    const v = await $.store.get(key);
    if (typeof v?.score === "number" && v.score >= score)
      return false;
  }
  return true;
}
async function showPushes($, found) {
  const pushed = new Map;
  for (const { repo, branch, at } of found) {
    const was = pushed.get(repo);
    const wide = !!was && (was.wide || was.branch !== branch);
    if (was) {
      was.wide = wide;
      was.first = Math.min(was.first, at);
    }
    const all = (was?.all ?? new Set).add(branch);
    if (!was || at >= was.at)
      pushed.set(repo, { branch, at, first: was ? was.first : at, wide, all });
  }
  for (const [repo, p] of pushed)
    await watch($, repo, "git ref", p.branch, p.wide ? p.first : p.at, false, { wide: p.wide, also: [...p.all] });
}
async function sortPushes($, found) {
  if (!found.length)
    return;
  try {
    const now = await $.clock.now();
    if (sessionKey && await otherChats($, now)) {
      for (const p of found)
        await claim($, p, now);
      const unsure = found.filter((p) => p.score < SURE);
      if (unsure.length) {
        const chat = sessionKey;
        $.clock.after(CLAIM_MS, () => {
          (async () => {
            if (sessionKey !== chat)
              return;
            const own = [];
            for (const p of unsure)
              if (await wins($, p).catch(() => true))
                own.push(p);
            await showPushes($, own);
          })().catch((err) => log($, `claims: ${String(err)}`));
        });
      }
      found = found.filter((p) => p.score >= SURE);
    }
  } catch (err) {
    await log($, `claims: ${String(err)}`);
  }
  await showPushes($, found);
}
function taskIdOf(result) {
  const r = result;
  return r && typeof r === "object" && typeof r.backgroundTaskId === "string" && r.backgroundTaskId ? r.backgroundTaskId : undefined;
}
const slashed = (p) => p.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/[?.]\/(?=[A-Za-z]:)/, "").replace(/(?<=.)\/+$/, "");
const isAbs = (p) => /^(?:[A-Za-z]:|[\\/])/.test(p);
function normPath(p) {
  const out = [];
  for (const part of slashed(p).split("/")) {
    if (part === ".." && out.length > 1)
      out.pop();
    else if (part !== ".")
      out.push(part);
  }
  return out.join("/");
}
function forgetNone(dir) {
  for (let d = normPath(dir);d; ) {
    dirNone.delete(d.toLowerCase());
    const up = d.replace(/\/[^/]*$/, "");
    if (!up || up === d)
      break;
    d = up;
  }
}
async function commonDirOf($, dir) {
  const walked = [];
  let found = "";
  let own = "";
  const now = await $.clock.now().catch(() => 0);
  for (let d = normPath(dir);d; ) {
    const hit = dirRepo.get(d.toLowerCase());
    if (hit !== undefined && !dirVia.has(d.toLowerCase())) {
      found = hit;
      break;
    }
    const miss = dirNone.get(d.toLowerCase());
    if (miss !== undefined && now - miss < NONE_MS)
      break;
    walked.push(d.toLowerCase());
    const dotgit = `${d}/.git`;
    const st = await $.fs.stat(dotgit).catch(() => null);
    if (st?.kind === "dir") {
      found = dotgit;
      own = d.toLowerCase();
      break;
    }
    if (st?.kind === "file") {
      own = d.toLowerCase();
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(String(await $.fs.read(dotgit).catch(() => "")));
      if (m) {
        const gd = isAbs(m[1]) ? normPath(m[1]) : normPath(`${d}/${m[1]}`);
        const cd = String(await $.fs.read(`${gd}/commondir`).catch(() => "")).trim();
        found = cd ? isAbs(cd) ? normPath(cd) : normPath(`${gd}/${cd}`) : gd;
      }
      break;
    }
    const up = d.replace(/\/[^/]*$/, "");
    if (!up || up === d)
      break;
    d = up;
  }
  if (dirNone.size > 500)
    dirNone.clear();
  if (dirRepo.size > 2000) {
    dirRepo.clear();
    dirVia.clear();
  }
  for (const w of walked) {
    if (!found)
      dirNone.set(w, now);
    else {
      dirRepo.set(w, found);
      if (w === own)
        dirVia.delete(w);
      else
        dirVia.add(w);
    }
  }
  return found;
}
async function refLogs($, common) {
  const out = new Map;
  const walk = async (dir, depth) => {
    for (const f of await $.fs.list(dir).catch(() => [])) {
      const p = `${dir}/${f.name}`;
      if (f.kind === "dir" && depth < 8)
        await walk(p, depth + 1);
      else if (f.kind === "file")
        out.set(p, { size: f.size, mtimeMs: f.mtimeMs });
    }
  };
  await walk(`${common}/logs/refs/remotes`, 0);
  return out;
}
const PATH_HEAD = String.raw`(?:[A-Za-z]:[\\/]|\/(?:cygdrive\/)?[A-Za-z]\/|~[\\/]|\$\{?HOME\}?[\\/]|\$env:(?:USERPROFILE|HOME)[\\/]|%USERPROFILE%[\\/]|\.\.[\\/])`;
function pathsIn(cmd) {
  const out = [];
  const found = (raw) => {
    let p = raw.replace(/[\\/]+/g, "/");
    const h = /^(?:~|\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)(?=\/)/i.exec(p);
    if (h) {
      if (!home)
        return true;
      p = home + p.slice(h[0].length);
    }
    p = p.replace(/[.,:]+$/, "").replace(/\/[^/]*\.[^/.]+$/, "");
    return !(p.includes("/") && !out.includes(p) && out.push(p) >= 8);
  };
  const head = new RegExp(`^${PATH_HEAD}`, "i");
  let rest = cmd;
  for (const m of cmd.matchAll(/"([^"\n]{3,300})"|'([^'\n]{3,300})'/g)) {
    const q = m[1] ?? m[2];
    if (!head.test(q))
      continue;
    rest = rest.replace(m[0], " ");
    if (!found(q))
      return out;
  }
  for (const m of rest.matchAll(new RegExp(`(?<![\\w.:/\\\\-])${PATH_HEAD}[^\\s"'\`|&;<>()$*?]+`, "gi"))) {
    if (!found(m[0]))
      break;
  }
  return out;
}
async function addRepoDir($, dir, since, how, mentioned = false, fresh = false) {
  if (!dir)
    return;
  let path = winPath(dir.trim());
  if (!path)
    return;
  if (!isAbs(path)) {
    const root = await $.session.root().catch(() => "");
    if (!root)
      return;
    path = `${root}/${path}`;
  }
  if (fresh)
    forgetNone(path);
  const common = await commonDirOf($, path).catch(() => "");
  const key = common.toLowerCase();
  const now = await $.clock.now();
  if (!common) {
    if (mentioned)
      return;
    const bare = path.toLowerCase();
    const prev = bareDirs.get(bare);
    bareDirs.delete(bare);
    if (!prev && bareDirs.size >= MAX_BARE_DIRS)
      bareDirs.delete(bareDirs.keys().next().value);
    bareDirs.set(bare, { path, since: prev?.since ?? since ?? now });
    syncRefsTimer($);
    return;
  }
  bareDirs.delete(path.toLowerCase());
  const old = gitDirs.get(key);
  if (old) {
    gitDirs.delete(key);
    gitDirs.set(key, old);
    if (how === "pin")
      old.pinned = true;
    return;
  }
  if (gitDirs.size >= MAX_GIT_DIRS) {
    const gone = how === "seed" ? undefined : [...gitDirs].find(([, g]) => !g.pinned)?.[0];
    if (gone === undefined)
      return;
    gitDirs.delete(gone);
  }
  const entry = { path: common, since: since ?? now, logs: new Map, pinned: how === "pin" };
  gitDirs.set(key, entry);
  for (const [p, s] of await refLogs($, common)) {
    entry.logs.set(p, since !== undefined && s.mtimeMs >= since - 2000 ? { size: 0, mtimeMs: 0 } : s);
  }
  syncRefsTimer($);
}
function syncRefsTimer($) {
  if (gitDirs.size || bareDirs.size) {
    refsTimer ??= $.clock.every(REFS_MS, () => {
      checkRefs($).catch((err) => log($, `refs: ${String(err)}`));
    });
  } else {
    refsTimer?.cancel();
    refsTimer = null;
  }
}
function urlAliases(text) {
  const out = [];
  let base = null;
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);
    if (sec) {
      base = sec[1].toLowerCase() === "url" ? sec[2] ?? null : null;
      continue;
    }
    const kv = base === null ? null : /^\s*(insteadof|pushinsteadof)\s*=\s*(.+?)\s*$/i.exec(line);
    if (kv)
      out.push({ base, prefix: unquote(kv[2]), push: kv[1].toLowerCase() === "pushinsteadof" });
  }
  return out;
}
async function configText($, file, depth = 0) {
  const text = String(await $.fs.read(file).catch(() => ""));
  if (depth >= 4 || !/\[\s*include/i.test(text))
    return text;
  const folder = file.replace(/\/[^/]*$/, "");
  let out = text;
  let inc = false;
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)/.exec(line);
    if (sec) {
      inc = /^include(?:if)?$/i.test(sec[1]);
      continue;
    }
    const kv = inc ? /^\s*path\s*=\s*(.+?)\s*$/i.exec(line) : null;
    if (!kv || out.length > 1 << 20)
      continue;
    const p = winPath(kv[1]);
    out += `
[x]
${await configText($, isAbs(p) ? slashed(p) : `${folder}/${p}`, depth + 1)}`;
  }
  return out;
}
async function remoteRepos($, common, remote) {
  const text = await configText($, `${common}/config`);
  let inside = false;
  const urls = [];
  const pushUrls = [];
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);
    if (sec) {
      inside = sec[1].toLowerCase() === "remote" && sec[2] === remote;
      continue;
    }
    if (!inside)
      continue;
    const kv = /^\s*(url|pushurl)\s*=\s*(.+?)\s*$/i.exec(line);
    if (kv)
      (kv[1].toLowerCase() === "pushurl" ? pushUrls : urls).push(kv[2]);
  }
  const list = pushUrls.length ? pushUrls : urls;
  if (!list.length)
    return [];
  let global = "";
  if (home)
    for (const f of [`${home}/.gitconfig`, `${home}/.config/git/config`])
      global += `
[x]
${await configText($, f)}`;
  for (const f of ["C:/ProgramData/Git/config", "C:/Program Files/Git/etc/gitconfig"])
    global += `
[x]
${await configText($, f)}`;
  const all = [...urlAliases(text), ...urlAliases(global)];
  const out = [];
  for (const raw of list) {
    const u = unquote(raw);
    const aliases = all.filter((a) => a.prefix && u.startsWith(a.prefix));
    const best = (push) => aliases.filter((a) => a.push === push).sort((a, b) => b.prefix.length - a.prefix.length)[0];
    const a = best(true) ?? best(false);
    const repo = u ? repoInText(await githubUrl($, a ? a.base + u.slice(a.prefix.length) : u)) : null;
    if (repo && !out.includes(repo))
      out.push(repo);
  }
  return out;
}
async function remoteOfRef($, common, rel) {
  for (let cut = rel.indexOf("/");cut > 0; cut = rel.indexOf("/", cut + 1)) {
    const repos = await remoteRepos($, common, rel.slice(0, cut));
    if (repos.length)
      return { repos, branch: rel.slice(cut + 1) };
  }
  return null;
}
const REFLOG_RE = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) .*? (\d{9,}) [+-]\d{4}\t(.*)$/;
async function checkRefs($) {
  if (checkingRefs || !gitDirs.size && !bareDirs.size)
    return;
  checkingRefs = true;
  try {
    for (const b of [...bareDirs.values()])
      await addRepoDir($, b.path, b.since);
    for (const g of [...gitDirs.values()]) {
      const now = await refLogs($, g.path);
      for (const p of g.logs.keys())
        if (!now.has(p))
          g.logs.delete(p);
      const found = [];
      for (const [p, s] of now) {
        const old = g.logs.get(p);
        if (old && old.size === s.size && old.mtimeMs === s.mtimeMs)
          continue;
        let offset = old && old.size < s.size ? old.size : 0;
        if (s.size <= offset) {
          g.logs.set(p, s);
          continue;
        }
        const tail = s.size - offset > READ_MAX;
        if (tail)
          offset = s.size - READ_MAX;
        const got = await $.fs.read(p, { offset, length: s.size - offset }).then(String, () => null);
        if (got === null)
          continue;
        g.logs.set(p, s);
        const added = tail ? got.slice(got.indexOf(`
`) + 1) : got;
        const rel = p.slice(`${g.path}/logs/refs/remotes/`.length);
        let target;
        const lines = added.split(`
`);
        const moved = lines.reduce((n, line, i) => /\tremote: renamed /.test(line) ? i : n, -1);
        for (const line of lines.slice(moved + 1)) {
          const m = REFLOG_RE.exec(line.replace(/\r$/, ""));
          if (!m || !/^update by push/.test(m[3]) || /^0+$/.test(m[1]))
            continue;
          const at = Number(m[2]) * 1000;
          if (at < g.since - 2000 || !spansAt(at).length)
            continue;
          target ??= await remoteOfRef($, g.path, rel);
          if (!target)
            continue;
          const { repos, branch } = target;
          for (const repo of repos)
            found.push({ repo, branch, at, id: `${m[1]}:${m[2]}`, score: scoreOf(at, g.path) });
        }
      }
      await sortPushes($, found);
    }
  } finally {
    checkingRefs = false;
  }
}
async function seedRepos($) {
  const root = await $.session.root().catch(() => "");
  const cwd = await $.session.cwd().catch(() => "");
  for (const d of [root, cwd])
    if (d)
      await addRepoDir($, d, undefined, "pin");
  if (!root)
    return;
  const kids = await $.fs.list(root).catch(() => []);
  for (const k of kids.slice(0, 200)) {
    if (k.kind === "dir" && !k.name.startsWith("."))
      await addRepoDir($, `${root}/${k.name}`, undefined, "seed");
  }
}
const short = (repo) => repo.split("/")[1] ?? repo;
function clockTime(msLeft) {
  const s = Math.max(0, Math.round(msLeft / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const graphemes = (s) => {
  const Seg = Intl.Segmenter;
  return Seg ? Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment) : Array.from(s);
};
const cut = (s, n) => {
  if (s.length <= n)
    return s;
  const chars = graphemes(s);
  return chars.length > n ? `${chars.slice(0, Math.max(1, n - 1)).join("")}…` : s;
};
const MAX_RUN_ROWS = 100;
const MAX_ALL_ROWS = 400;
const MIN_RUN_ROWS = 6;
const stepIsKey = (s) => s.status === "in_progress" || s.status === "completed" && !["success", "skipped", "neutral"].includes(String(s.conclusion));
function capRows(jobs, cap) {
  const total = jobs.reduce((n, j) => n + 1 + j.steps.length, 0);
  if (total <= cap)
    return { jobs, hidden: 0 };
  const keep = new Set;
  const heads = new Set;
  let used = 0;
  for (const key of [true, false]) {
    for (const j of jobs) {
      for (const s of j.steps) {
        if (stepIsKey(s) !== key)
          continue;
        const cost = heads.has(j) ? 1 : 2;
        if (used + cost > cap)
          continue;
        heads.add(j);
        keep.add(s);
        used += cost;
      }
    }
  }
  for (const j of jobs)
    if (!j.steps.length && used < cap)
      heads.add(j), used++;
  const all = jobs.reduce((n, j) => n + j.steps.length, 0);
  return { jobs: jobs.filter((j) => heads.has(j)).map((j) => ({ ...j, steps: j.steps.filter((s) => keep.has(s)) })), hidden: all - keep.size };
}
function markOf(status, conclusion) {
  if (isLive(status))
    return status === "in_progress" ? "●" : "○";
  if (conclusion === "success")
    return "✓";
  if (conclusion === "skipped" || conclusion === "neutral" || conclusion === "stale")
    return "–";
  if (conclusion === "cancelled")
    return "■";
  if (conclusion === "action_required")
    return "!";
  return "✗";
}
function tintOf(status, conclusion, hue) {
  if (isLive(status))
    return hue;
  if (conclusion === "skipped" || conclusion === "cancelled" || conclusion === "success")
    return;
  if (NEUTRAL_WORDS[String(conclusion)])
    return;
  return BAD;
}
function stepCount(r) {
  const steps = r.jobs.flatMap((j) => j.steps);
  return { done: steps.filter((s) => !isLive(s.status)).length, total: steps.length };
}
function githubTool(tool, args) {
  const m = /^mcp__([\w-]+?)__(push_files|create_or_update_file|delete_file|create_branch|merge_pull_request|create_pull_request|update_pull_request_branch|update_pull_request|run_workflow|rerun_workflow_run|rerun_failed_jobs|actions_run_trigger)$/i.exec(tool);
  if (!m)
    return null;
  const byId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m[1]) && [args.owner, args.repo].every((v) => typeof v === "string" && v !== "");
  return /github/i.test(m[1]) || byId ? m : null;
}
const githubChange = (tool, args) => githubTool(tool, args)?.[2] === "update_pull_request" && !githubWrite(tool, args);
const toolRefused = (result) => /^(?:\[?\{.*?"text"\s*:\s*)?"?\s*failed to /i.test(typeof result === "string" ? result : JSON.stringify(result ?? "") ?? "");
function githubWrite(tool, args) {
  const m = githubTool(tool, args);
  if (!m)
    return false;
  if (m[2] === "actions_run_trigger")
    return /^(?:re)?run_/.test(String(args.method ?? ""));
  return m[2] !== "update_pull_request" || args.state === "open" || args.draft === false;
}
const SKIP_CI_RE = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:\s*true\s*$/im;
const shellDirs = new Map;
function resetDir(result) {
  const err = result?.stderr;
  const text = typeof err === "string" ? err.replace(/\r/g, "") : typeof result === "string" ? result.replace(/\r/g, "") : "";
  const m = /(?:^|\n)Shell cwd was reset to ([^\n]+)\s*$/.exec(text);
  return m ? winPath(m[1].trim()).replace(/\\/g, "/") : null;
}
const register = (on) => {
  on("session.start", async ($, e, next) => {
    home = await homeFolder($);
    shellDirs.clear();
    await $.command.register({
      name: "github",
      description: "GitHub Desk: live GitHub Actions runs. /github owner/repo starts watching a repository",
      immediate: true
    }).catch((err) => log($, `register /github: ${String(err)}`));
    await $.tool.register({
      name: "watch",
      description: "Show GitHub Actions runs of a repository live in the GitHub pane. Pushes are noticed by themselves " + "(git push, a script that pushes, GitHub MCP writes). Call it right after you start a workflow some other way: " + "a workflow_dispatch or re-run from a script, curl or the web.",
      inputSchema: {
        type: "object",
        properties: { repo: { type: "string", description: "owner/name, e.g. octocat/hello-world" } },
        required: ["repo"]
      },
      isDeferred: false
    }).catch((err) => log($, `register watch tool: ${String(err)}`));
    try {
      await restore($);
    } catch (err) {
      await log($, `session.start: ${String(err)}`);
    }
    await publish($).catch(() => {
      return;
    });
    sessionTimer ??= $.clock.every(SESSION_MS, () => {
      checkSession($).then(() => touchChat($)).catch((err) => log($, `session: ${String(err)}`));
    });
    $.state.get(LOCAL).then(({ value = {} }) => {
      for (const [repo, l] of Object.entries(value))
        if (!localDirs.has(repo))
          localDirs.set(repo, l.dir);
      localSoon($);
    }).catch((err) => log($, `local: ${String(err)}`));
    seedRepos($).catch((err) => log($, `seed: ${String(err)}`));
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
    checkSession($).catch((err) => log($, `session: ${String(err)}`));
    checkRefs($).catch((err) => log($, `refs: ${String(err)}`));
    localSoon($);
    return next(e);
  });
  on("session.append", async ($, e, next) => {
    try {
      if (e.door === "queue" || e.door === "delivery") {
        const text = e.message.content.map((b) => typeof b.text === "string" ? b.text : "").join(`
`);
        const id = /<status>/.test(text) ? /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1] : undefined;
        const span = id ? spans.find((s) => s.task === id && s.end === 1 / 0) : undefined;
        if (span) {
          span.end = await $.clock.now();
          checkRefs($).catch((err) => log($, `refs: ${String(err)}`));
        }
      }
    } catch (err) {
      await log($, `task end: ${String(err)}`);
    }
    return next(e);
  });
  on("command.run", { command: "github" }, async ($, e) => {
    const arg = String(e.args ?? "").trim();
    const { repo, trouble } = arg ? await resolveRepo($, arg) : { repo: null, trouble: undefined };
    if (repo) {
      await setProblem($, null);
      await sessionChanged($);
      await log($, `show ${repo} (/github)`);
      await follow($, known.find((k) => k.toLowerCase() === repo.toLowerCase()) ?? repo);
      await publish($);
    } else
      refreshRepos($).catch((err) => log($, `refresh: ${String(err)}`));
    await $.ui.open({ id: PANE, title: TITLE });
    if (arg && !repo && trouble)
      return { text: `Could not look up "${arg}": ${trouble}. The name may be fine; try again later.` };
    if (arg && !repo)
      return { text: `No repository "${arg}" found on GitHub. Use owner/name, e.g. octocat/hello-world.` };
    return { text: repo ? `Showing ${repo}.` : "GitHub pane opened." };
  });
  on("tool.call", async ($, e, next) => {
    const tool = e.tool;
    const args = e;
    if (tool === `mcp__${NAME}__watch`) {
      const raw = String(args.repo ?? "").trim();
      if (!raw)
        return { result: "Give the repository as owner/name." };
      const { repo, trouble } = await resolveRepo($, raw, true);
      if (!repo && trouble) {
        const later = REPO_RE.test(raw) && /^GitHub (rate limit|could not)/.test(trouble);
        if (later)
          await watch($, raw, "tool").catch((err) => log($, `watch: ${String(err)}`));
        return { result: `Could not look up "${raw}": ${trouble}. The name may be fine${later ? `; ${raw} is watched and shows once GitHub answers` : "; try again later, or give it as owner/name"}.` };
      }
      if (!repo)
        return { result: `GitHub has no repository "${raw}" this token can read. Give it as owner/name.` };
      await watch($, repo, "tool").catch((err) => log($, `watch: ${String(err)}`));
      return { result: `Watching ${repo}: its runs show in the GitHub pane.` };
    }
    const calledAt = await $.clock.now().catch(() => 0);
    const shell = tool === "Bash" || tool === "PowerShell";
    const span = shell ? openSpan(calledAt, `${String(args.command ?? "")}
${args.startDir || String(await $.session.cwd().catch(() => ""))}`) : tool.startsWith("mcp__") ? openSpan(calledAt, `${tool.replace(/_/g, " ")} ${JSON.stringify(args) ?? ""}`) : null;
    if (shell && /\bgh\b[\s\S]*\bwatch\b/.test(String(args.command ?? ""))) {
      const asked = readShell(String(args.command), tool === "PowerShell", 0, args.startDir ?? "").writes.filter((c) => c.kind === "watch" || c.kind === "checks" && c.auto);
      (async () => {
        for (const c of asked) {
          const repo = c.repo ?? await repoOfGh($, c.dir);
          if (!repo)
            continue;
          const same = known.find((k) => k.toLowerCase() === repo.toLowerCase()) ?? repo;
          if (c.kind === "checks")
            await checksCalled($, same, c);
          await watch($, same, "gh run watch", undefined, undefined, false, { quick: true });
        }
      })().catch((err) => log($, `gh watch: ${String(err)}`));
    }
    let ran;
    try {
      ran = await next(e);
    } finally {
      if (span) {
        const task = shell && ran ? taskIdOf(ran.result) : undefined;
        const done = await $.clock.now().catch(() => calledAt);
        if (task)
          span.task = task;
        else
          span.end = shell && detaches(String(args.command ?? ""), tool === "PowerShell") ? done + DETACHED_MS : done;
      }
    }
    try {
      if (ran.deny !== undefined)
        return ran;
      for (const k of ["file_path", "path", "notebook_path", "cwd"]) {
        const v = args[k];
        if (typeof v === "string" && v)
          addRepoDir($, v.replace(/[\\/][^\\/]*\.[^\\/.]+$/, "")).catch(() => {
            return;
          });
      }
      if (tool === "Bash" || tool === "PowerShell") {
        const cmd = String(args.command ?? "");
        const read = readShell(cmd, tool === "PowerShell", 0, args.startDir ?? "");
        const lastSeq = cmdSeq;
        const reset = resetDir(ran.result);
        if (reset)
          shellDirs.set(tool, reset);
        else if (ran.isError !== true && args.run_in_background !== true) {
          if (read.end === NO_DIR)
            shellDirs.delete(tool);
          else
            shellDirs.set(tool, read.end);
        }
        const typed = read.pushes.length > 0;
        const real = read.pushes.filter((p) => !p.stop);
        const failed = ran.isError === true;
        const result = await unaliasOutput($, ran.result).catch(() => ran.result);
        const shows = looksPushed(result) && (typed || !dryRunText(cmd, tool === "PowerShell") && !readsOnly(cmd, tool === "PowerShell"));
        const push = failed ? shows : typed || shows;
        if (shows && span)
          await claimSure($, span).catch((err) => log($, `claims: ${String(err)}`));
        const out = push ? outputText(result) : "";
        const todo = new Map;
        const wide = new Set;
        const also = new Map;
        let resolve = false;
        if (push) {
          for (const b of pushedRemotes(out)) {
            const repo = known.find((k) => k.toLowerCase() === b.repo.toLowerCase()) ?? b.repo;
            for (const line of b.text.split(`
`)) {
              const m = /^\s*(?:([0-9a-f]{7,40})\.\.[0-9a-f]{7,40}|\*\s+\[new branch\])\s+\S+\s+->\s+(\S+)\s*$/.exec(line);
              if (m && !m[2].startsWith("refs/")) {
                const key = `${repo}@${m[2]}`;
                if (!pushedFrom.has(key))
                  pushedFrom.set(key, m[1] ?? "");
                also.set(b.repo, [...also.get(b.repo) ?? [], m[2]]);
              }
              const gone = /^\s*-\s+\[deleted\]\s+(\S+)/.exec(line)?.[1];
              if (gone && known.includes(repo)) {
                dropBranch(repo, gone);
                refreshSoon($, repo);
              }
            }
          }
        }
        if (push && !(typed && !real.length)) {
          const blocks = pushedRemotes(out);
          for (const b of blocks) {
            const branch = branchOfPushOutput(b.text);
            const more = pushedMoreThanOne(b.text);
            if (branch !== null || more || !PUSH_FAILED.test(b.text)) {
              if (todo.has(b.repo) && todo.get(b.repo) !== branch)
                wide.add(b.repo);
              todo.set(b.repo, branch);
            }
            if (more)
              wide.add(b.repo);
          }
          resolve = !failed && (blocks.length ? real.length > blocks.length : !/(?:^|\n)To\s+\S+/.test(out) && (branchOfPushOutput(out) !== null || !PUSH_FAILED.test(out)));
          if (resolve) {
            let missed = 0;
            for (const p of real) {
              const repo = await repoOfPush($, p);
              if (!repo)
                missed += 1;
              else if (![...todo.keys()].some((k) => k.toLowerCase() === repo.toLowerCase()))
                todo.set(repo, p.branch);
            }
            if (missed && !todo.size)
              await log($, `no repo for a push (${cmd.length} chars)`);
          }
        }
        const quick = typed && SKIP_CI_RE.test(cmd);
        for (const [repo, branch] of todo)
          await watch($, repo, typed ? "git push" : "push output", branch, calledAt || undefined, false, { wide: wide.has(repo), quick, also: also.get(repo) });
        const said = outputText(result);
        const starts = failed ? refusals(said) || GH_REFUSED.test(said) ? [] : read.dispatches.filter((d) => d.seq < lastSeq) : read.dispatches;
        if (starts.length && refusals(said) < read.dispatches.length) {
          for (const d of starts) {
            const repo = d.repo ?? repoInText(d.text, false) ?? await repoOfGh($, d.dir);
            if (!repo)
              await log($, `no repo for a dispatch (${cmd.length} chars)`);
            else {
              const key = [...todo.keys()].find((k) => k.toLowerCase() === repo.toLowerCase());
              if (key === undefined || todo.get(key) !== null) {
                todo.set(key ?? repo, null);
                await watch($, repo, "dispatch", undefined, calledAt || undefined);
              }
            }
          }
        }
        const refused = refusals(said) > 0 || GH_REFUSED.test(said);
        for (const c of read.writes) {
          if (c.kind === "watch")
            continue;
          if (c.kind === "checks") {
            const repo = c.repo ?? await repoOfGh($, c.dir);
            if (repo)
              await checksCalled($, known.find((k) => k.toLowerCase() === repo.toLowerCase()) ?? repo, c);
            continue;
          }
          if (failed && c.seq >= lastSeq)
            continue;
          const made = c.kind === "create" ? /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(said) : null;
          if (c.kind !== "merge" && (refused || failed && c.kind === "create" && !made))
            continue;
          const repo = made?.[1] ?? c.repo ?? await repoOfGh($, c.dir);
          if (!repo) {
            await log($, `no repo for a gh command (${cmd.length} chars)`);
            continue;
          }
          const same = known.find((k) => k.toLowerCase() === repo.toLowerCase()) ?? repo;
          const skip = SKIP_CI_RE.test(c.text);
          if (made)
            ownPulls.add(`${same}#${made[2]}`);
          if (c.kind === "merge")
            await mergeCalled($, same, c, calledAt, !failed && !refused, skip);
          else if (c.kind === "refresh" || c.kind === "create" && watches.has(same))
            refreshSoon($, same);
          else
            await watch($, same, c.kind === "create" ? "pull request" : "gh", c.head || undefined, calledAt || undefined, skip);
        }
        for (const d of read.dirs)
          await addRepoDir($, d, calledAt || undefined, undefined, false, true);
        for (const d of pathsIn(cmd))
          await addRepoDir($, d, calledAt || undefined, undefined, true, true);
        await checkRefs($);
        if (read.looks.length) {
          (async () => {
            for (const d of read.looks)
              await lookLocal($, d);
            localSoon($);
          })().catch((err) => log($, `local: ${String(err)}`));
        } else if (!readsOnly(cmd, tool === "PowerShell"))
          localSoon($);
      } else if (/^(?:Edit|Write|NotebookEdit)$/.test(tool)) {
        localSoon($);
      } else if (githubChange(tool, args) && ran.isError !== true) {
        refreshSoon($, `${String(args.owner)}/${String(args.repo)}`);
      } else if (githubWrite(tool, args) && ran.isError !== true && !toolRefused(ran.result)) {
        const owner = String(args.owner ?? "");
        const name = String(args.repo ?? "");
        const what = tool.slice(tool.lastIndexOf("__") + 2);
        const raw = what === "create_pull_request" ? args.head : args.branch;
        let branch = String(raw ?? "").trim().replace(/^refs\/heads\//, "").replace(/^[^:]+:/, "") || null;
        if (what === "merge_pull_request")
          branch = "";
        const skipCi = /^(?:push_files|create_or_update_file|delete_file)$/.test(what) && SKIP_CI_RE.test(String(args.message ?? "")) || what === "merge_pull_request" && SKIP_CI_RE.test(`${String(args.commit_title ?? "")}
${String(args.commit_message ?? "")}`);
        const num = Number(args.pullNumber ?? args.pull_number);
        const pull = what === "merge_pull_request" && owner && name && num > 0 ? await gh($, `/repos/${owner}/${name}/pulls/${num}`, true) : null;
        const base = String(pull?.base?.ref ?? "");
        if (what === "merge_pull_request" && owner && name && num > 0) {
          const same = known.find((k) => k.toLowerCase() === `${owner}/${name}`.toLowerCase()) ?? `${owner}/${name}`;
          if (pull?.merged === false) {
            await mergeCalled($, same, { num, head: "" }, calledAt, false, skipCi);
            return ran;
          }
          ownPulls.add(`${same}#${num}`);
          toldMerges.add(`${same}#${num}`);
        }
        if (owner && name)
          await watch($, `${owner}/${name}`, what, branch, undefined, skipCi, base ? { show: base } : {});
      }
    } catch (err) {
      await log($, `tool.call: ${String(err)}`);
    }
    return ran;
  }).catch(($, e, next) => next(e));
  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Progress } = $.ui.resolve(e);
    const nowId = await $.session.id().catch(() => "");
    const other = Boolean(nowId && sessionKey && `s:${nowId}` !== sessionKey);
    if (other && !switching) {
      try {
        $.clock.after(0, () => {
          checkSession($).catch((err) => log($, `session: ${String(err)}`));
        });
      } catch {}
    }
    const { value: rawRuns = [] } = other ? { value: [] } : await $.state.get(RUNS);
    const list = normRuns(rawRuns);
    const { value: tick = { now: 0 } } = await $.state.get(CLOCK);
    const clk = { now: Math.max(tick.now, Date.now()) };
    const { value: watching = [] } = other ? { value: [] } : await $.state.get(WATCHING);
    const { value: open = [] } = await $.state.get(OPEN);
    const { value: problem = null } = await $.state.get(PROBLEM);
    const { value: rawInfos = [] } = other ? { value: [] } : await $.state.get(REPOS);
    const infos = normInfos(rawInfos);
    const { value: openCommits = [] } = await $.state.get(OPEN_COMMITS);
    const { value: sections = {} } = await $.state.get(SECTIONS);
    const { value: knownList = [] } = other ? { value: [] } : await $.state.get(KNOWN);
    const { value: locals = {} } = other ? { value: {} } : await $.state.get(LOCAL);
    const { value: since = 0 } = await $.state.get(SINCE);
    const width = Math.max(30, e.props.bodyColumns);
    const bw = width - 4;
    const cw = bw - 4;
    const repos = [];
    for (const r of [...list.filter((x) => isLive(x.status)).map((x) => x.repo), ...watching, ...knownList, ...list.map((x) => x.repo), ...infos.map((x) => x.repo), ...Object.keys(locals)]) {
      if (!repos.includes(r))
        repos.push(r);
    }
    const lastAt = (repo) => Math.max(0, ...list.filter((x) => x.repo === repo).map((x) => x.startedAt), ...infos.find((x) => x.repo === repo)?.commits.map((c) => c.at) ?? []);
    repos.sort((a, b) => {
      const la = list.some((x) => x.repo === a && isLive(x.status)) || watching.includes(a) ? 1 : 0;
      const lb = list.some((x) => x.repo === b && isLive(x.status)) || watching.includes(b) ? 1 : 0;
      return lb - la || lastAt(b) - lastAt(a);
    });
    const hues = huesFor(repos);
    const liveCount = list.filter((x) => isLive(x.status)).length;
    const toggle = (repo, key, now) => async () => {
      const { value: cur = {} } = await $.state.get(SECTIONS);
      const shownNow = cur[repo]?.[key] ?? now;
      await $.state.set(SECTIONS, { ...cur, [repo]: { ...cur[repo] ?? {}, [key]: !shownNow } });
    };
    const stepRow = (s, key, hue) => {
      const t = s.startedAt ? clockTime((s.endedAt || clk.now) - s.startedAt) : "";
      const color = tintOf(s.status, s.conclusion, hue);
      return h(Box, {
        key,
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: cw - t.length - 1
      }, h(Text, {
        color,
        dimColor: s.status === "queued" || s.conclusion === "skipped",
        bold: s.status === "in_progress",
        wrap: "truncate-end"
      }, cut(`${markOf(s.status, s.conclusion)} ${s.name}`, cw - t.length - 1))), h(Text, {
        dimColor: true
      }, t));
    };
    let rowsLeft = MAX_ALL_ROWS;
    const runCard = (r, hue) => {
      const isRunLive = isLive(r.status);
      const isOpen = isRunLive || open.includes(r.id);
      const shown = isOpen ? capRows(r.jobs, Math.max(MIN_RUN_ROWS, Math.min(MAX_RUN_ROWS, rowsLeft))) : { jobs: [], hidden: 0 };
      rowsLeft -= shown.jobs.reduce((n, j) => n + 1 + j.steps.length, 0);
      const time = clockTime((isRunLive ? Math.max(clk.now, r.startedAt) : r.endedAt) - r.startedAt);
      const { done: d, total } = stepCount(r);
      const color = tintOf(r.status, r.conclusion, hue);
      const meta = [r.event, r.branch, r.sha].filter(Boolean).join(" · ");
      const failed = r.jobs.flatMap((j) => j.steps).find((s) => s.conclusion === "failure");
      const lead = isRunLive ? r.status === "in_progress" ? `Step ${Math.min(d + 1, total || 1)} of ${total || "?"}` : "Queued" : r.conclusion === "success" ? `Done · ${plural(total, "step", "steps")}` : r.conclusion === "cancelled" ? "Cancelled" : NEUTRAL_WORDS[String(r.conclusion)] ? cap(NEUTRAL_WORDS[String(r.conclusion)]) : `Failed${failed ? ` · ${failed.name}` : ""}`;
      return h(Box, {
        key: `run-${r.id}`,
        flexDirection: "column",
        width: bw,
        marginBottom: 1,
        borderStyle: "round",
        borderColor: hue,
        paddingX: 1
      }, h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: cw - 2
      }, h(Text, {
        bold: true,
        wrap: "truncate-end"
      }, cut(r.name, cw - 2))), h(Text, {
        bold: true,
        color: isRunLive ? hue : color
      }, markOf(r.status, r.conclusion))), h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(meta, Math.max(4, cw - time.length - 1))), h(Text, {
        dimColor: true
      }, time)), h(Text, {
        bold: isRunLive,
        color: isRunLive ? hue : color,
        wrap: "truncate-end"
      }, cut(lead, cw)), total > 0 ? h(Progress, {
        key: `p-${r.id}`,
        label: `${r.name}: ${d} of ${total} steps`,
        value: d,
        max: total,
        valueText: `${d}/${total}`,
        color: isRunLive || r.conclusion === "success" ? hue : color
      }) : null, isOpen ? shown.jobs.map((j) => h(Box, {
        key: `job-${j.id}`,
        flexDirection: "column",
        width: cw,
        marginTop: 1
      }, r.jobs.length > 1 || !j.steps.length ? h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(`${markOf(j.status, j.conclusion)} job: ${j.name}`, cw)) : null, j.steps.map((s, i) => stepRow(s, `s-${j.id}-${i}`, hue)))) : null, shown.hidden ? h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(`${plural(shown.hidden, "step", "steps")} more on GitHub`, cw)) : null, h(Box, {
        flexDirection: "row",
        gap: 2
      }, !isRunLive ? h(Button, {
        key: `toggle-${r.id}`,
        label: isOpen ? "Hide steps" : "Steps",
        onPress: async () => {
          const { value: cur = [] } = await $.state.get(OPEN);
          await $.state.set(OPEN, cur.includes(r.id) ? cur.filter((x) => x !== r.id) : [...cur, r.id]);
        }
      }) : null, r.url ? h(Link, {
        key: `link-${r.id}`,
        href: r.url,
        label: "Open on GitHub"
      }) : null));
    };
    const FILE_MARK = { added: "A", removed: "D", renamed: "R", copied: "C", untracked: "?", conflict: "U" };
    const fileRow = (sha, f, i, hue) => {
      const letter = FILE_MARK[f.status] ?? "M";
      const color = f.status === "removed" || f.status === "conflict" ? BAD : hue;
      const plus = f.additions > 0 ? `+${f.additions}` : "";
      const minus = f.deletions > 0 ? `−${f.deletions}` : "";
      const sizeW = (plus ? plus.length + 1 : 0) + minus.length;
      const nameW = Math.max(6, cw - 2 - sizeW - 1);
      const parts = f.name.length > nameW ? graphemes(f.name) : [];
      const name = parts.length > nameW ? `…${parts.slice(-(nameW - 1)).join("")}` : f.name;
      return h(Box, {
        key: `f-${sha}-${i}`,
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        flexDirection: "row",
        width: cw - sizeW - 1
      }, h(Text, {
        color
      }, `${letter} `), h(Text, {
        dimColor: true,
        wrap: "truncate-start"
      }, name)), h(Box, {
        flexDirection: "row"
      }, plus ? h(Text, {
        color: hue
      }, `${plus}${minus ? " " : ""}`) : null, minus ? h(Text, {
        color: BAD
      }, minus) : null));
    };
    const commitCard = (repo, c, hue) => {
      const plusC = c.additions > 0 ? `+${c.additions}` : "";
      const minusC = c.deletions > 0 ? `−${c.deletions}` : "";
      const sizes = c.files >= 0 ? [plusC, minusC].filter(Boolean).join(" ") : "";
      const meta = [c.author, c.branch ?? "", ago(clk.now, c.at), c.files >= 0 ? filesWord(c.files) : ""].filter(Boolean).join(" · ");
      const files = c.fileList?.length ? c.fileList : c.names.map((name) => ({ name, status: "modified", additions: -1, deletions: -1 }));
      const openKey = `${repo}@${c.sha}`;
      const isOpen = openCommits.includes(openKey);
      const shownFiles = isOpen ? files : files.slice(0, SHOW_FILES);
      return h(Box, {
        key: `c-${repo}-${c.sha}`,
        flexDirection: "column",
        width: bw,
        marginBottom: 1,
        borderStyle: "round",
        borderColor: hue,
        paddingX: 1
      }, h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: cw - 8
      }, h(Text, {
        bold: true,
        wrap: "truncate-end"
      }, cut(c.title, cw - 8))), h(Text, {
        dimColor: true
      }, c.sha)), h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: Math.max(4, cw - sizes.length - 1)
      }, h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(meta, Math.max(4, cw - sizes.length - 1)))), c.files >= 0 ? h(Box, {
        flexDirection: "row"
      }, plusC ? h(Text, {
        color: hue
      }, `${plusC}${minusC ? " " : ""}`) : null, minusC ? h(Text, {
        color: BAD
      }, minusC) : null) : null), shownFiles.map((f, i) => fileRow(c.sha, f, i, hue)), h(Box, {
        flexDirection: "row",
        gap: 2
      }, files.length > SHOW_FILES ? h(Button, {
        key: `more-${repo}-${c.sha}`,
        label: isOpen ? "Collapse" : `${filesWord(files.length - SHOW_FILES)} more`,
        onPress: async () => {
          const { value: cur = [] } = await $.state.get(OPEN_COMMITS);
          await $.state.set(OPEN_COMMITS, cur.includes(openKey) ? cur.filter((x) => x !== openKey) : [...cur, openKey]);
        }
      }) : null, c.url ? h(Link, {
        key: `cl-${c.sha}`,
        href: c.url,
        label: "Open commit"
      }) : null), isOpen && c.files > files.length ? h(Text, {
        dimColor: true
      }, `${filesWord(c.files - files.length)} more on GitHub`) : null);
    };
    const pullCard = (repo, p, hue) => {
      const checks = p.checks === "ok" ? "✓ checks" : p.checks === "fail" ? "✗ checks" : p.checks === "running" ? "● checks" : p.checks === "approval" ? "needs approval" : "";
      const mark = p.state === "merged" || p.state === "closed" ? p.state : [p.state === "draft" ? "draft" : "", checks].filter(Boolean).join(" ");
      const color = p.checks === "fail" ? BAD : p.state === "closed" || p.checks === "none" && p.state !== "merged" ? undefined : hue;
      const meta = [`${p.head} → ${p.base}`, p.files >= 0 ? filesWord(p.files) : "", ago(clk.now, p.at)].filter(Boolean).join(" · ");
      return h(Box, {
        key: `p-${repo}-${p.number}`,
        flexDirection: "column",
        width: bw,
        marginBottom: 1,
        borderStyle: "round",
        borderColor: hue,
        paddingX: 1
      }, h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: Math.max(4, cw - mark.length - 1)
      }, h(Text, {
        bold: true,
        wrap: "truncate-end"
      }, cut(`#${p.number} ${p.title}`, Math.max(4, cw - mark.length - 1)))), mark ? h(Text, {
        color
      }, mark) : null), h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(meta, cw)), (p.checkList ?? []).slice(0, MAX_CHECK_ROWS).map((c, i) => h(Text, {
        key: `pc-${p.number}-${i}`,
        color: tintOf(c.status, c.conclusion, hue),
        wrap: "truncate-end"
      }, cut(`${markOf(c.status, c.conclusion)} ${c.name}`, cw))), (p.checkList?.length ?? 0) > MAX_CHECK_ROWS ? h(Text, {
        dimColor: true
      }, `${plural(p.checkList.length - MAX_CHECK_ROWS, "more check", "more checks")}`) : null, p.url ? h(Link, {
        key: `pl-${p.number}`,
        href: p.url,
        label: "Open PR"
      }) : null);
    };
    const localCard = (repo, l, hue) => {
      const openKey = `${repo}@local`;
      const isOpen = openCommits.includes(openKey);
      const files = isOpen ? l.files : l.files.slice(0, SHOW_FILES);
      const ups = isOpen ? l.unpushed : l.unpushed.slice(0, SHOW_FILES);
      const hidden = l.files.length > SHOW_FILES || l.unpushed.length > SHOW_FILES;
      const away = [l.ahead ? `${l.ahead} ahead` : "", l.behind ? `${l.behind} behind` : ""].filter(Boolean).join(", ");
      const meta = [l.branch === "(detached)" ? "detached HEAD" : l.branch, !l.upstream ? "no upstream" : away ? `${l.upstream}: ${away}` : "", ago(clk.now, l.at)].filter(Boolean).join(" · ");
      return h(Box, {
        key: `l-${repo}`,
        flexDirection: "column",
        width: bw,
        marginTop: 1,
        marginBottom: 1,
        borderStyle: "round",
        borderColor: hue,
        paddingX: 1
      }, h(Text, {
        bold: true,
        wrap: "truncate-end"
      }, l.total ? `${filesWord(l.total)} changed` : "No local changes"), h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(meta, cw)), files.map((f, i) => fileRow(`local-${repo}`, f, i, hue)), isOpen && l.total > l.files.length ? h(Text, {
        dimColor: true
      }, `${filesWord(l.total - l.files.length)} more`) : null, ups.length ? h(Text, {
        dimColor: true
      }, `Not pushed: ${plural(l.unpushed.length, "commit", "commits")}`) : null, ups.map((c) => h(Box, {
        key: `u-${repo}-${c.sha}`,
        flexDirection: "row",
        justifyContent: "space-between",
        width: cw
      }, h(Box, {
        width: Math.max(4, cw - c.sha.length - 1)
      }, h(Text, {
        wrap: "truncate-end"
      }, cut(c.title, Math.max(4, cw - c.sha.length - 1)))), h(Text, {
        dimColor: true
      }, c.sha))), hidden ? h(Button, {
        key: `morel-${repo}`,
        label: isOpen ? "Collapse" : "Show all",
        onPress: async () => {
          const { value: cur = [] } = await $.state.get(OPEN_COMMITS);
          await $.state.set(OPEN_COMMITS, cur.includes(openKey) ? cur.filter((x) => x !== openKey) : [...cur, openKey]);
        }
      }) : null);
    };
    const block = (repo, index) => {
      const hue = hues.get(repo) ?? LIVE;
      const view = sections[repo] ?? {};
      const repoRuns = list.filter((x) => x.repo === repo && (isLive(x.status) || x.startedAt >= since - SLACK_MS));
      const liveRuns = repoRuns.filter((x) => isLive(x.status));
      const failed = failedNow(repoRuns);
      const info = infos.find((x) => x.repo === repo);
      const isWaiting = watching.includes(repo) && !liveRuns.length;
      const hasActions = repoRuns.length > 0 || isWaiting;
      const hasCommits = Boolean(info && (info.commits.length || info.commitsDenied));
      const hasPulls = Boolean(info?.pulls.length);
      const showActions = hasActions && (view.actions ?? (liveRuns.length > 0 || isWaiting || failed.size > 0));
      const showPulls = hasPulls && (view.pulls ?? true);
      const showCommits = hasCommits && (view.commits ?? (index === 0 && !hasPulls));
      const local = locals[repo];
      const showLocal = Boolean(local) && (view.local ?? (index === 0 && !hasActions && !hasPulls && !hasCommits));
      const showAll = view.more ?? false;
      const head = liveRuns[0] ?? repoRuns.find((x) => failed.has(x.id)) ?? repoRuns[0];
      const status = head ? isLive(head.status) ? `● ${head.name} · ${clockTime(Math.max(clk.now, head.startedAt) - head.startedAt)}` : `${markOf(head.status, head.conclusion)} ${head.name} · ${ago(clk.now, head.endedAt || head.startedAt)}` : isWaiting ? "○ waiting for a run…" : "";
      const statusColor = head ? tintOf(head.status, head.conclusion, hue) : hue;
      const last = info?.commits[0];
      const commits = info ? showAll ? info.commits : info.commits.slice(0, SHOW_COMMITS) : [];
      const tab = (label, isOn, key) => h(Button, {
        key: `tab-${repo}-${key}`,
        label: isOn ? `▾ ${label}` : `▸ ${label}`,
        onPress: toggle(repo, key, isOn)
      });
      return h(Box, {
        key: `blk-${repo}`,
        flexDirection: "column",
        width,
        marginBottom: 1,
        borderStyle: "round",
        borderColor: hue,
        paddingX: 1
      }, h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        width: bw
      }, h(Box, {
        flexDirection: "row"
      }, h(Text, {
        color: hue
      }, "● "), h(Text, {
        bold: true
      }, cut(short(repo), Math.max(6, Math.floor(bw / 2))))), h(Box, {
        flexDirection: "row",
        gap: 1,
        alignItems: "center"
      }, h(Text, {
        color: statusColor,
        wrap: "truncate-end"
      }, cut(status, Math.max(4, bw - short(repo).length - 4 - CLOSE_W))), h(Button, {
        key: `forget-${repo}`,
        label: "✕",
        plain: true,
        dimColor: true,
        onPress: async () => {
          await forget($, repo);
        }
      }))), hasPulls || hasActions || hasCommits || local ? h(Box, {
        flexDirection: "row",
        gap: 1,
        marginTop: 1
      }, hasPulls ? tab(`PR ${info?.pulls.length ?? 0}`, showPulls, "pulls") : null, hasActions ? tab(`Actions ${repoRuns.length}`, showActions, "actions") : null, hasCommits ? tab(`Commits ${info?.commits.length ?? 0}`, showCommits, "commits") : null, local ? tab(`Local ${local.total + local.unpushed.length}`, showLocal, "local") : null) : null, !hasActions && !hasCommits && !hasPulls && !local ? h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: bw
      }, h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, info ? "Nothing in this chat yet." : "Loading…"), info ? h(Link, {
        key: `all-${repo}`,
        href: `https://github.com/${repo}/commits/${info.branch.split("/").map(encodeURIComponent).join("/")}`,
        label: "All commits"
      }) : null) : null, !showActions && !showCommits && !showPulls && !showLocal && last ? h(Text, {
        dimColor: true,
        wrap: "truncate-end"
      }, cut(`Last commit: ${last.title} · ${last.sha} · ${ago(clk.now, last.at)}`, bw)) : null, local && showLocal ? localCard(repo, local, hue) : null, showPulls ? h(Box, {
        key: `pr-${repo}`,
        flexDirection: "column",
        width: bw,
        marginTop: 1
      }, (info?.pulls ?? []).map((p) => pullCard(repo, p, hue))) : null, showActions ? h(Box, {
        key: `a-${repo}`,
        flexDirection: "column",
        width: bw,
        marginTop: 1
      }, repoRuns.length === 0 ? h(Text, {
        dimColor: true
      }, "Waiting for a run…") : null, repoRuns.map((r) => runCard(r, hue))) : null, showCommits ? h(Box, {
        key: `cm-${repo}`,
        flexDirection: "column",
        width: bw,
        marginTop: 1
      }, h(Box, {
        flexDirection: "row",
        justifyContent: "space-between",
        width: bw
      }, h(Text, {
        dimColor: true
      }, `Commits · ${info?.branch ?? ""}`), info ? h(Link, {
        key: `all-${repo}`,
        href: `https://github.com/${repo}/commits/${info.branch.split("/").map(encodeURIComponent).join("/")}`,
        label: "All commits"
      }) : null), info?.commitsDenied ? h(Text, {
        dimColor: true,
        wrap: "wrap"
      }, "No access: the GitHub token needs the Contents (read) permission.") : null, commits.map((c) => commitCard(repo, c, hue)), info && info.commits.length > SHOW_COMMITS ? h(Button, {
        key: `morec-${repo}`,
        label: showAll ? "Collapse" : `${plural(info.commits.length - SHOW_COMMITS, "more commit", "more commits")}`,
        onPress: toggle(repo, "more", showAll)
      }) : null) : null);
    };
    return h(Box, {
      flexDirection: "column",
      width
    }, h(Box, {
      flexDirection: "row",
      justifyContent: "space-between",
      width,
      marginBottom: 1
    }, h(Text, {
      bold: true
    }, "GitHub"), h(Text, {
      dimColor: true
    }, `${plural(repos.length, "repository", "repositories")}${liveCount ? ` · ${liveCount} running` : ""}`)), problem ? h(Text, {
      color: BAD,
      wrap: "wrap"
    }, problem) : null, !problem && infos.some((i) => i.pullsDenied) ? h(Text, {
      dimColor: true,
      wrap: "wrap"
    }, "PRs hidden: the token lacks the Pull requests (read) permission. The plugin checks again every 10 minutes.") : null, repos.length === 0 ? h(Text, {
      dimColor: true,
      wrap: "wrap"
    }, "Nothing yet. After a git push or a workflow run, a block for the repository shows up here. To open one by hand: /github owner/repo") : null, repos.map((repo, i) => block(repo, i)));
  });
  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (e.props.hasSurvey)
      return next(e);
    const { value: rawRuns = [] } = await $.state.get(RUNS);
    const list = normRuns(rawRuns);
    const { value: tick = { now: 0 } } = await $.state.get(CLOCK);
    const clk = { now: Math.max(tick.now, Date.now()) };
    const { value: watching = [] } = await $.state.get(WATCHING);
    const failed = failedNow(list);
    const rank = (r) => isLive(r.status) ? 2 : failed.has(r.id) ? 1 : 0;
    const shown = list.filter((r) => isLive(r.status) || clk.now - r.endedAt < BAND_HOLD_MS).sort((x, y) => rank(y) - rank(x));
    const waiting = watching.filter((repo) => !list.some((r) => r.repo === repo && isLive(r.status)));
    if (!shown.length && !waiting.length)
      return next(e);
    const { Box, Text, Button } = $.ui.resolve(e);
    const width = Math.max(20, e.props.bodyColumns);
    const r = shown[0];
    let text = "";
    let color;
    if (r) {
      const { done: d, total } = stepCount(r);
      const time = clockTime((isLive(r.status) ? Math.max(clk.now, r.startedAt) : r.endedAt) - r.startedAt);
      const what = isLive(r.status) ? total ? `${d}/${total} steps` : "queued" : r.conclusion === "success" ? "done" : r.conclusion === "cancelled" ? "cancelled" : NEUTRAL_WORDS[String(r.conclusion)] ?? "failed";
      text = `${markOf(r.status, r.conclusion)} ${short(r.repo)} · ${r.name} · ${what} · ${time}`;
      if (shown.length > 1)
        text += ` · ${shown.length - 1} more`;
      const { value: knownList = [] } = await $.state.get(KNOWN);
      const { value: infos = [] } = await $.state.get(REPOS);
      const all = [...new Set([...list.map((x) => x.repo), ...watching, ...knownList, ...infos.map((x) => x.repo)])];
      color = tintOf(r.status, r.conclusion, huesFor(all).get(r.repo) ?? LIVE);
    } else {
      const { value: problem = null } = await $.state.get(PROBLEM);
      text = problem ? `✗ ${short(waiting[0])} · ${problem}` : `○ ${short(waiting[0])} · waiting for a GitHub Actions run…`;
      if (problem)
        color = BAD;
    }
    return h(Box, {
      flexDirection: "row",
      justifyContent: "space-between",
      width
    }, h(Box, {
      width: width - 10
    }, h(Text, {
      color,
      wrap: "truncate-end"
    }, cut(text, width - 10))), h(Button, {
      key: "open",
      label: "Pane",
      onPress: () => $.ui.open({ id: PANE, title: TITLE })
    }));
  });
};
return register;
}
