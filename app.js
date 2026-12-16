/* Legal Job Bot — control panel. Talks to the GitHub REST API from the browser.
   Nothing is sent anywhere except api.github.com. The token lives in localStorage on this device only.
   The email app password is encrypted here (sealed box) and written to GitHub Actions secrets; it is never stored. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const API = "https://api.github.com";
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lines = (s) => String(s || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const PLACEHOLDER = "PASTE YOUR RESUME TEXT HERE";
  const HIDE = ["applied", "interviewing", "interview", "offer", "rejected", "not interested", "skip", "withdrawn", "declined", "passed"];
  const PROVIDERS = {
    gmail: { host: "smtp.gmail.com", port: "465", help: 'Gmail: turn on 2-Step Verification, then create an app password at <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">myaccount.google.com/apppasswords</a>.' },
    outlook: { host: "smtp.office365.com", port: "587", help: "Outlook / Microsoft 365: SMTP sign-in must be allowed for your account. Use an app password if your account has two-step verification. Some work/school accounts block this." },
    yahoo: { host: "smtp.mail.yahoo.com", port: "465", help: 'Yahoo: create an app password under Account security → Generate app password.' },
    custom: { host: "", port: "465", help: "Enter your provider’s SMTP server. Port 465 (SSL) or 587 (STARTTLS) both work." },
  };
  const DEFAULT_TITLES = ["paralegal", "legal operations specialist", "contracts administrator", "compliance analyst", "legal technology specialist", "ediscovery specialist"];

  // ------------------------------------------------------------------ state
  const S = {
    repo: LS.get("ljb_repo", "Harvey5310/legal-job-bot"),
    token: LS.get("ljb_token", ""),
    jobs: {}, tracking: {}, state: {}, settings: {}, profile: {}, userCo: {}, starterCo: {}, secrets: null, runs: [],
    loaded: false,
  };

  // ------------------------------------------------------------------ GitHub helpers
  class GHError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

  async function gh(path, opts = {}) {
    if (!S.token) throw new GHError(0, "Not connected yet. Add your token on the Setup tab.");
    const headers = Object.assign({
      Authorization: "Bearer " + S.token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    }, opts.headers || {});
    let body = opts.body;
    if (body && typeof body !== "string") { body = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
    let res;
    try { res = await fetch(API + path, { method: opts.method || "GET", headers, body, cache: "no-store" }); }
    catch (e) { throw new GHError(0, "Can’t reach GitHub. Check your internet connection."); }
    if (opts.raw) { if (!res.ok) throw new GHError(res.status, await errText(res)); return res; }
    if (res.status === 204) return null;
    if (!res.ok) throw new GHError(res.status, await errText(res));
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  }
  async function errText(res) {
    let m = "";
    try { const j = await res.json(); m = j.message || ""; } catch (e) { /* ignore */ }
    if (res.status === 401) return "GitHub rejected the token (expired or mistyped). Make a new one and paste it again.";
    if (res.status === 403) return "GitHub says this token isn’t allowed to do that" + (m ? " (" + m + ")" : "") + ". Check that Contents, Secrets and Actions are set to Read and write.";
    if (res.status === 404) return "Not found. Check the repo name, and that the token was given access to that repo.";
    return "GitHub error " + res.status + (m ? ": " + m : "");
  }

  const enc = new TextEncoder(), dec = new TextDecoder();
  function b64ToText(b64) {
    const bin = atob(String(b64).replace(/\n/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return dec.decode(bytes);
  }
  function textToB64(t) {
    const bytes = enc.encode(t);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const cpath = (p) => p.split("/").map(encodeURIComponent).join("/");

  /** -> {text, sha} or null when the file doesn't exist */
  async function readFile(path) {
    try {
      const j = await gh(`/repos/${S.repo}/contents/${cpath(path)}?ref=main`);
      if (Array.isArray(j)) return null;
      if (j.encoding === "base64" && j.content) return { text: b64ToText(j.content), sha: j.sha };
      const res = await gh(`/repos/${S.repo}/contents/${cpath(path)}?ref=main`, { raw: true, headers: { Accept: "application/vnd.github.raw+json" } });
      return { text: await res.text(), sha: j.sha };
    } catch (e) { if (e.status === 404) return null; throw e; }
  }
  async function readJson(path, dflt) {
    const f = await readFile(path);
    if (!f) return dflt;
    try { return JSON.parse(f.text); } catch (e) { return dflt; }
  }
  async function writeFile(path, text, message, mutate) {
    // mutate(oldText|null) -> newText lets callers re-apply on top of the latest version after a conflict
    let lastErr;
    for (let i = 0; i < 4; i++) {
      const cur = await readFile(path);
      const next = mutate ? mutate(cur ? cur.text : null) : text;
      const body = { message: message + " [app]", content: textToB64(next), branch: "main" };
      if (cur) body.sha = cur.sha;
      try { await gh(`/repos/${S.repo}/contents/${cpath(path)}`, { method: "PUT", body }); return next; }
      catch (e) { lastErr = e; if (e.status !== 409 && e.status !== 422) throw e; await new Promise((r) => setTimeout(r, 600 * (i + 1))); }
    }
    throw lastErr;
  }
  const jsonOut = (o) => JSON.stringify(o, null, 2) + "\n";

  async function putSecret(name, value) {
    if (!window.sealToB64) throw new Error("Encryption module did not load. Reload the page.");
    const pk = await gh(`/repos/${S.repo}/actions/secrets/public-key`);
    const encrypted_value = window.sealToB64(pk.key, value);
    await gh(`/repos/${S.repo}/actions/secrets/${name}`, { method: "PUT", body: { encrypted_value, key_id: pk.key_id } });
  }
  async function dispatch(workflow, inputs) {
    await gh(`/repos/${S.repo}/actions/workflows/${workflow}/dispatches`, { method: "POST", body: Object.assign({ ref: "main" }, inputs ? { inputs } : {}) });
  }

  // ------------------------------------------------------------------ ui helpers
  function say(id, text, kind) { const el = $(id); el.className = "msg " + (kind || ""); el.textContent = text || ""; }
  function busy(btn, on, label) { if (on) { btn.dataset.l = btn.textContent; btn.textContent = label || "Working…"; btn.disabled = true; } else { btn.textContent = btn.dataset.l || btn.textContent; btn.disabled = false; } }
  async function guarded(btn, msgId, label, fn) {
    busy(btn, true, label); say(msgId, "");
    try { await fn(); } catch (e) { say(msgId, "✗ " + (e.message || e), "err"); } finally { busy(btn, false); }
  }
  function needConn() { if (!S.token || !S.repo) throw new Error("Connect to GitHub first (step 1)."); }
  const fmtDate = (iso) => { if (!iso) return "—"; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };

  // ------------------------------------------------------------------ tabs
  const isOwner = () => !!S.token || location.hash === "#owner";
  function applyOwner() { document.body.classList.toggle("is-owner", isOwner()); }
  function show(v) {
    if ((v === "setup" || v === "status") && !isOwner()) v = "jobs";
    document.querySelectorAll(".view").forEach((e) => e.classList.toggle("on", e.id === "view-" + v));
    document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    LS.set("ljb_tab", v); window.scrollTo(0, 0);
    if (v === "status" && S.token) loadStatus();
    if (v === "jobs" && !S.loaded) (S.token ? loadAll() : loadPublic());
  }
  document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => show(b.dataset.v)));
  $("ownerlink").addEventListener("click", (e) => { e.preventDefault(); location.hash = "#owner"; applyOwner(); show("setup"); });

  // ------------------------------------------------------------------ connect
  $("repo").value = S.repo; $("token").value = S.token ? "••••••••••••••••" : "";
  $("btn-connect").addEventListener("click", () => guarded($("btn-connect"), "msg-connect", "Checking…", async () => {
    const repo = $("repo").value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Repo should look like Harvey5310/legal-job-bot");
    const tv = $("token").value.trim();
    if (tv && !tv.startsWith("••")) S.token = tv;
    S.repo = repo;
    const r = await gh(`/repos/${repo}`);
    const bad = [];
    if (r.permissions && !r.permissions.push) bad.push("Contents (needs Read and write)");
    if (!r.private) say("msg-connect", "⚠ This repo is PUBLIC. Your resume and email address would be visible to anyone. Make it private (repo Settings → Danger zone) before saving anything.", "warnc");
    try { await gh(`/repos/${repo}/actions/secrets/public-key`); } catch (e) { bad.push("Secrets (needs Read and write)"); }
    try { await gh(`/repos/${repo}/actions/workflows`); } catch (e) { bad.push("Actions (needs Read and write)"); }
    LS.set("ljb_repo", repo); LS.set("ljb_token", S.token); applyOwner();
    $("token").value = "••••••••••••••••";
    if (bad.length) { say("msg-connect", "Connected to " + repo + ", but the token is missing: " + bad.join(", ") + ". Edit the token on GitHub and tick those.", "warnc"); }
    else if (r.private) say("msg-connect", "✓ Connected to " + repo + " (private). You’re set.", "ok");
    await loadAll();
  }));
  $("btn-disconnect").addEventListener("click", () => {
    LS.del("ljb_token"); S.token = ""; S.loaded = false; $("token").value = ""; history.replaceState(null, "", location.pathname); applyOwner(); loadPublic(); show("jobs");
    say("msg-connect", "Token removed from this device. Your repo and settings are untouched.", "");
  });

  // ------------------------------------------------------------------ viewer mode: public job list, no login
  async function loadPublic() {
    $("jobsmsg").textContent = "Loading…";
    try {
      const res = await fetch("data/jobs.json", { cache: "no-store" });
      if (!res.ok) throw new Error("none");
      const d = await res.json(); S.pub = d; S.jobs = {};
      (d.jobs || []).forEach((j) => { S.jobs[j.id] = Object.assign({ status: "open" }, j); });
      S.state = { last_run: d.updated };
      try { S.tracking = JSON.parse(LS.get("ljb_local_tracking", "{}")); } catch (e) { S.tracking = {}; }
      if (d.email_masked) {
        const to12 = (s) => { const [h, m] = s.split(":").map(Number); return ((h + 11) % 12 + 1) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM"); };
        $("mailinfo").textContent = "A summary of new jobs, best matches and deadlines is emailed to " + d.email_masked + " at " + (d.send_slots || []).map(to12).join(", ") + " (Chicago time), with the Excel list attached.";
        $("mailcard").style.display = "";
      }
      S.loaded = true; $("jobsmsg").textContent = ""; renderJobs();
    } catch (e) {
      $("jobsmsg").textContent = ""; S.jobs = {};
      $("joblist").innerHTML = `<div class="empty">The first job list isn’t ready yet.<br>It appears here after the first search runs.</div>`;
    }
  }

  // ------------------------------------------------------------------ load everything
  async function loadAll() {
    if (!S.token) return;
    $("jobsmsg").textContent = "Loading…";
    try {
      const [jobs, trk, state, settings, profile, userCo, resume, starter] = await Promise.all([
        readJson("data/jobs.json", {}), readFile("data/tracking.csv"), readJson("data/state.json", {}),
        readJson("config/user_settings.json", {}), readJson("profile/profile.json", {}), readJson("config/user_companies.json", {}),
        readFile("profile/resume.txt"), readFile("config/companies.yaml"),
      ]);
      S.jobs = jobs || {}; S.state = state || {}; S.settings = settings || {}; S.profile = profile || {}; S.userCo = userCo || {};
      S.trackText = trk ? trk.text : "id,status,notes\n";
      S.tracking = parseTracking(S.trackText);
      S.starterCo = starter ? parseCompaniesYaml(starter.text) : {};
      S.resumeText = resume && !resume.text.includes(PLACEHOLDER) ? resume.text : "";
      S.loaded = true;
      fillSetup(); renderJobs(); $("jobsmsg").textContent = "";
      loadSecrets();
    } catch (e) { $("jobsmsg").textContent = ""; $("joblist").innerHTML = `<div class="empty err">${esc(e.message)}</div>`; }
  }
  async function loadSecrets() {
    try { const j = await gh(`/repos/${S.repo}/actions/secrets?per_page=100`); S.secrets = (j.secret_names || (j.secrets || []).map((x) => x.name)); }
    catch (e) { S.secrets = null; }
    const have = S.secrets || [];
    if (have.includes("EMAIL_TO") && have.includes("SMTP_PASSWORD")) {
      $("smtp-pass").placeholder = "••••••• saved — leave blank to keep";
    }
  }

  // ------------------------------------------------------------------ tracking.csv (line based; never touches comment lines)
  function parseCsvLine(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
    }
    out.push(cur); return out;
  }
  const csvCell = (s) => (/[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  function parseTracking(text) {
    const m = {};
    String(text).split(/\r?\n/).slice(1).forEach((ln) => {
      if (!ln.trim() || ln.trim().startsWith("#")) return;
      const [id, status, notes] = parseCsvLine(ln);
      if (id && id.trim()) m[id.trim()] = { status: (status || "").trim(), notes: (notes || "").trim() };
    });
    return m;
  }
  function upsertTracking(text, id, status, notes) {
    const ls = String(text || "id,status,notes\n").split(/\r?\n/);
    if (ls.length && ls[ls.length - 1] === "") ls.pop();
    if (!ls.length || !/^id,/i.test(ls[0])) ls.unshift("id,status,notes");
    let found = false; const out = [];
    for (let i = 0; i < ls.length; i++) {
      const ln = ls[i];
      if (i > 0 && ln.trim() && !ln.trim().startsWith("#")) {
        const cells = parseCsvLine(ln);
        if ((cells[0] || "").trim() === id) {
          found = true;
          if (!status && !notes) continue;                        // cleared
          const keepNotes = notes !== null && notes !== undefined ? notes : (cells[2] || "");
          out.push([id, status, keepNotes.replace(/[\r\n]+/g, " ")].map(csvCell).join(",")); continue;
        }
      }
      out.push(ln);
    }
    if (!found && (status || notes)) out.push([id, status || "", (notes || "").replace(/[\r\n]+/g, " ")].map(csvCell).join(","));
    return out.join("\n") + "\n";
  }
  async function setTracking(id, status, notes) {
    if (!S.token) {                                   // viewer mode: remember marks on this device only
      const m = JSON.parse(LS.get("ljb_local_tracking", "{}"));
      if (!status && !notes) delete m[id]; else m[id] = { status: status || "", notes: notes || "" };
      LS.set("ljb_local_tracking", JSON.stringify(m)); S.tracking = m; return;
    }
    const next = await writeFile("data/tracking.csv", null, "Track job " + id, (old) => upsertTracking(old, id, status, notes));
    S.trackText = next; S.tracking = parseTracking(next);
  }

  // ------------------------------------------------------------------ JOBS view
  const jobList = () => Object.values(S.jobs).map((j) => {
    const t = S.tracking[j.id]; const us = (t ? t.status : j.user_status || "");
    return Object.assign({}, j, { user_status: us, user_notes: t ? t.notes : j.user_notes || "" });
  });
  const isHidden = (j) => HIDE.includes((j.user_status || "").toLowerCase());
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const daysFrom = (s) => (s ? Math.round((new Date(s + "T12:00:00") - new Date(todayStr() + "T12:00:00")) / 864e5) : null);
  const salaryOf = (j) => j.salary_text || (j.salary_min || j.salary_max ? "$" + Math.round((j.salary_min || j.salary_max) / 1000) + "k" + (j.salary_max && j.salary_max !== j.salary_min ? "–$" + Math.round(j.salary_max / 1000) + "k" : "") : "");

  function renderJobs() {
    const all = jobList(), q = $("q").value.trim().toLowerCase(), wt = $("fwt").value, view = $("fview").value, sort = $("fsort").value;
    const open = all.filter((j) => j.status === "open");
    const isNew = (j) => j.first_seen && daysFrom(j.first_seen) >= -2;
    const nNew = open.filter((j) => isNew(j) && !isHidden(j)).length;
    $("jobstats").innerHTML = `<span><b>${open.filter((j) => !isHidden(j)).length}</b> open</span><span><b>${nNew}</b> new (last 3 days)</span><span><b>${all.filter(isHidden).length}</b> tracked</span>` +
      (S.state.last_run ? `<span>last search: <b>${esc(fmtDate(S.state.last_run))}</b></span>` : "");
    let rows = all.filter((j) => {
      if (view === "open") return j.status === "open" && !isHidden(j);
      if (view === "new") return j.status === "open" && !isHidden(j) && isNew(j);
      if (view === "tracked") return !!j.user_status;
      return j.status !== "open";
    });
    if (wt) rows = rows.filter((j) => (j.work_type || "Not stated") === wt);
    if (q) rows = rows.filter((j) => (j.title + " " + j.company + " " + j.location + " " + (j.description || "")).toLowerCase().includes(q));
    const cmp = {
      score: (a, b) => (b.match_score || 0) - (a.match_score || 0),
      new: (a, b) => String(b.first_seen || "").localeCompare(String(a.first_seen || "")) || (b.match_score || 0) - (a.match_score || 0),
      deadline: (a, b) => String(a.deadline || "9999").localeCompare(String(b.deadline || "9999")),
      salary: (a, b) => (b.salary_max || b.salary_min || 0) - (a.salary_max || a.salary_min || 0),
    }[sort];
    rows.sort(cmp);
    const box = $("joblist");
    if (!all.length) { box.innerHTML = S.token ? `<div class="empty">No jobs yet.<br>Finish Setup, then tap <b>Search &amp; email me now</b>. The first run takes a few minutes.</div>` : `<div class="empty">No jobs yet. Check back after the next scheduled search.</div>`; return; }
    if (!rows.length) { box.innerHTML = `<div class="empty">Nothing matches these filters.</div>`; return; }
    box.innerHTML = "";
    rows.slice(0, 200).forEach((j) => box.appendChild(jobCard(j, isNew(j))));
    if (rows.length > 200) box.insertAdjacentHTML("beforeend", `<div class="empty">Showing the top 200 of ${rows.length}. Use search to narrow.</div>`);
  }

  function jobCard(j, fresh) {
    const el = document.createElement("div"); el.className = "card job";
    const sc = Math.round(j.match_score || 0), col = sc >= 75 ? "var(--good)" : sc >= 55 ? "var(--warn)" : "var(--mute)";
    const dl = daysFrom(j.deadline);
    const sal = salaryOf(j);
    const url = /^https?:\/\//i.test(j.apply_url || "") ? j.apply_url : "";
    const chips = [];
    if (fresh) chips.push('<span class="chip new">NEW</span>');
    if (j.user_status) chips.push(`<span class="chip">${esc(j.user_status)}</span>`);
    chips.push(`<span class="chip">${esc(j.work_type || "Not stated")}</span>`);
    chips.push(`<span class="chip ${j.link_type === "Job board" ? "board" : ""}">${esc(j.link_type || "")}${j.link_type === "Job board" ? " link" : ""}</span>`);
    if (j.link_status && !/^Active/i.test(j.link_status)) chips.push(`<span class="chip board">${esc(j.link_status)}</span>`);
    if (j.deadline) chips.push(`<span class="chip ${dl !== null && dl <= 14 ? "dl" : ""}">Deadline ${esc(j.deadline)}${dl !== null && dl >= 0 ? " (" + dl + "d)" : ""}</span>`);
    el.innerHTML = `<div class="score" style="color:${col}">${sc}</div>
      <h3>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(j.title)}</a>` : esc(j.title)}</h3>
      <div class="meta">${esc(j.company)} · ${esc(j.location || "Location not listed")} · <b>${esc(sal || "Salary not listed")}</b>${j.date_posted ? " · posted " + esc(j.date_posted) : ""}</div>
      <div>${chips.join("")}</div>
      ${j.match_reasons ? `<div class="why"><b>Why:</b> ${esc(j.match_reasons)}</div>` : ""}
      ${j.gaps ? `<div class="why"><b>Possible gaps:</b> ${esc(j.gaps)}</div>` : ""}
      ${j.llm_note ? `<div class="why"><b>AI note:</b> ${esc(j.llm_note)}</div>` : ""}
      <div class="actions"></div>
      <details><summary>Qualifications &amp; details</summary>
        ${j.qualifications || j.key_reqs ? `<pre>${esc(j.qualifications || j.key_reqs)}</pre>` : ""}
        ${j.preferred ? `<pre><b>Preferred:</b>\n${esc(j.preferred)}</pre>` : ""}
        ${j.description ? `<pre>${esc(String(j.description).slice(0, 1800))}${j.description.length > 1800 ? "…" : ""}</pre>` : ""}
        <label>My note</label><input class="note-in" value="${esc(j.user_notes || "")}" placeholder="e.g. applied 12/17 via Greenhouse">
      </details>`;
    const acts = el.querySelector(".actions");
    const mk = (label, cls, fn) => { const b = document.createElement("button"); b.className = "btn small " + (cls || ""); b.textContent = label; b.addEventListener("click", async () => { b.disabled = true; try { await fn(); renderJobs(); } catch (e) { $("jobsmsg").className = "note err"; $("jobsmsg").textContent = "✗ " + e.message; b.disabled = false; } }); acts.appendChild(b); };
    if (url) { const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; a.className = "btn small"; a.style.textDecoration = "none"; a.textContent = "Open application ↗"; acts.appendChild(a); }
    const st = (j.user_status || "").toLowerCase();
    const note = () => el.querySelector(".note-in").value.trim();
    if (!st) { mk("★ Interested", "ghost", () => setTracking(j.id, "Interested", note())); }
    if (st !== "applied") mk("✓ I applied", "ghost", () => setTracking(j.id, "Applied", note()));
    if (st === "applied") mk("Interviewing", "ghost", () => setTracking(j.id, "Interviewing", note()));
    if (!HIDE.includes(st) || st === "applied" || st === "interviewing") { if (st !== "not interested") mk("Not interested", "ghost", () => setTracking(j.id, "Not interested", note())); }
    if (st) mk("Undo", "ghost", () => setTracking(j.id, "", ""));
    el.querySelector(".note-in").addEventListener("change", async (e) => { try { await setTracking(j.id, (S.tracking[j.id] || {}).status || "", e.target.value.trim() || ""); } catch (er) { $("jobsmsg").textContent = "✗ " + er.message; } });
    return el;
  }
  ["q", "fwt", "fsort", "fview"].forEach((id) => $(id).addEventListener("input", renderJobs));
  $("btn-refresh").addEventListener("click", () => (S.token ? loadAll() : loadPublic()));
  $("btn-xlsx").addEventListener("click", async () => {
    try {
      needConn(); $("jobsmsg").textContent = "Downloading…";
      const res = await gh(`/repos/${S.repo}/contents/data/output/Legal_Job_Tracker.xlsx?ref=main`, { raw: true, headers: { Accept: "application/vnd.github.raw+json" } });
      const blob = await res.blob(); const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = "Legal_Job_Tracker.xlsx"; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); $("jobsmsg").textContent = "";
    } catch (e) { $("jobsmsg").className = "note err"; $("jobsmsg").textContent = e.status === 404 ? "No spreadsheet yet. Run a search first." : "✗ " + e.message; }
  });
  async function runNow(btn, msgId) {
    await guarded(btn, msgId, "Starting…", async () => {
      needConn(); await dispatch("job-search.yml", { force: "true" });
      say(msgId, "✓ Started. It takes a few minutes; you’ll get the email, and new jobs show up here after Reload.", "ok");
    });
  }
  $("btn-runnow").addEventListener("click", () => runNow($("btn-runnow"), "jobsmsg"));
  $("btn-run2").addEventListener("click", () => runNow($("btn-run2"), "msg-run"));

  // ------------------------------------------------------------------ SETUP: form fill
  function slotRow(v) {
    const d = document.createElement("div"); d.style.cssText = "display:flex;gap:4px;min-width:120px;max-width:170px";
    d.innerHTML = `<input type="time" class="slot" value="${esc(v)}"><button type="button" class="btn small ghost" title="Remove" aria-label="Remove time">✕</button>`;
    d.querySelector("button").addEventListener("click", () => d.remove()); $("slots").appendChild(d);
  }
  $("btn-addslot").addEventListener("click", () => slotRow("09:00"));
  function fillSetup() {
    const s = S.settings, c = s.criteria || {}, p = S.profile;
    $("s-min").value = c.min_salary != null ? c.min_salary : 75000;
    $("s-radius").value = s.radius_miles != null ? s.radius_miles : 30;
    $("s-age").value = c.max_age_days != null ? c.max_age_days : 45;
    $("s-unknown").checked = (c.unknown_salary || "include") === "include";
    $("s-remote").checked = c.allow_remote !== false;
    $("slots").innerHTML = ""; (s.send_slots || ["07:00", "12:00", "18:00"]).forEach(slotRow);
    $("s-terms").value = (s.search_terms || ["paralegal", "legal operations", "compliance analyst", "contracts administrator", "legal technology", "ediscovery"]).join("\n");
    $("resume").value = S.resumeText || "";
    $("p-years").value = p.years_experience != null ? p.years_experience : 5;
    $("p-level").value = p.seniority || "mid";
    $("p-titles").value = (p.target_titles || DEFAULT_TITLES).join("\n");
    $("p-skills").value = (p.skills || []).join("\n"); $("p-tools").value = (p.tools || []).join("\n"); $("p-certs").value = (p.certifications || []).join("\n");
    $("p-ind").value = (p.preferred_industries || []).join("\n"); $("p-avoid").value = (p.avoid_keywords || []).join("\n");
    $("k-llm").checked = !!(((s.ranking || {}).llm || {}).enabled);
    $("email-to").value = LS.get("ljb_email_to", ""); $("smtp-user").value = LS.get("ljb_smtp_user", "");
    const pv = LS.get("ljb_provider", "gmail"); $("mail-prov").value = pv; provChange();
    if (LS.get("ljb_smtp_host")) $("smtp-host").value = LS.get("ljb_smtp_host");
    if (LS.get("ljb_smtp_port")) $("smtp-port").value = LS.get("ljb_smtp_port");
    renderCompanies();
  }
  function provChange() {
    const v = $("mail-prov").value, p = PROVIDERS[v];
    $("mail-custom").style.display = v === "custom" ? "flex" : "none";
    $("mail-help").innerHTML = p.help;
  }
  $("mail-prov").addEventListener("change", provChange);

  // ------------------------------------------------------------------ SETUP: email
  const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
  async function saveEmail() {
    needConn();
    const to = $("email-to").value.trim(), user = $("smtp-user").value.trim(), pass = $("smtp-pass").value.replace(/\s+/g, "");
    const prov = $("mail-prov").value; let host = PROVIDERS[prov].host, port = PROVIDERS[prov].port;
    if (prov === "custom") { host = $("smtp-host").value.trim(); port = $("smtp-port").value.trim() || "465"; }
    if (to && !validEmail(to)) throw new Error("That recipient address doesn’t look right.");
    if (!validEmail(user)) throw new Error("Enter the email address the bot sends from (your login for that provider).");
    if (!host) throw new Error("Enter the SMTP server.");
    if (!/^\d{2,5}$/.test(port)) throw new Error("Port must be a number such as 465 or 587.");
    const already = (S.secrets || []).includes("SMTP_PASSWORD");
    if (!pass && !already) throw new Error("Enter the app password.");
    const steps = [["SMTP_HOST", host], ["SMTP_PORT", port], ["SMTP_USER", user], ["EMAIL_FROM", user]];
    if (to) steps.unshift(["EMAIL_TO", to]);
    if (pass) steps.push(["SMTP_PASSWORD", pass]);
    for (const [n, v] of steps) { say("msg-email", "Saving " + n + "…"); await putSecret(n, v); }
    LS.set("ljb_email_to", to); LS.set("ljb_smtp_user", user); LS.set("ljb_provider", prov);
    if (prov === "custom") { LS.set("ljb_smtp_host", host); LS.set("ljb_smtp_port", port); }
    $("smtp-pass").value = ""; await loadSecrets();
    say("msg-email", "✓ Saved to your repo’s private secrets. Tap “Send me a test email” to confirm it works.", "ok");
  }
  $("btn-saveemail").addEventListener("click", () => guarded($("btn-saveemail"), "msg-email", "Saving…", saveEmail));
  async function testEmail(btn, msgId) {
    await guarded(btn, msgId, "Starting…", async () => {
      needConn(); await dispatch("test-email.yml");
      say(msgId, "✓ Test started. A sample email should arrive within 1–2 minutes (check spam). If it doesn’t, open Status → Recent runs to see the error.", "ok");
    });
  }
  $("btn-testemail").addEventListener("click", () => testEmail($("btn-testemail"), "msg-email"));
  $("btn-test2").addEventListener("click", () => testEmail($("btn-test2"), "msg-run"));

  // ------------------------------------------------------------------ SETUP: resume / profile / prefs
  $("resume-file").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 400000) { say("msg-profile", "That file is large. Paste the text instead (PDF/Word: open it, select all, copy, paste).", "err"); return; }
    if (/\.(pdf|docx?)$/i.test(f.name)) { say("msg-profile", "PDF/Word files can’t be read here. Open it, select all, copy, and paste into the box.", "err"); e.target.value = ""; return; }
    $("resume").value = await f.text(); say("msg-profile", "Loaded " + f.name + ". Tap Save.", "ok");
  });
  async function saveProfile() {
    needConn();
    const resume = $("resume").value.trim();
    if (resume) await writeFile("profile/resume.txt", resume + "\n", "Update resume");
    const p = {
      years_experience: Math.max(0, parseInt($("p-years").value, 10) || 0), seniority: $("p-level").value,
      target_titles: lines($("p-titles").value), skills: lines($("p-skills").value), tools: lines($("p-tools").value),
      certifications: lines($("p-certs").value), preferred_industries: lines($("p-ind").value), avoid_keywords: lines($("p-avoid").value),
    };
    await writeFile("profile/profile.json", jsonOut(p), "Update profile");
    S.profile = p; if (resume) S.resumeText = resume;
    say("msg-profile", "✓ Saved. Rankings use this on the next search." + (resume ? "" : " (No resume text entered, so ranking uses your profile fields only.)"), "ok");
  }
  $("btn-saveprofile").addEventListener("click", () => guarded($("btn-saveprofile"), "msg-profile", "Saving…", saveProfile));

  function collectSettings() {
    const slots = [...document.querySelectorAll(".slot")].map((i) => i.value).filter((v) => /^\d\d:\d\d$/.test(v));
    const uniq = [...new Set(slots)].sort();
    if (!uniq.length) throw new Error("Add at least one email time.");
    const min = parseInt($("s-min").value, 10); if (!(min >= 0)) throw new Error("Enter a minimum salary.");
    const prev = S.settings || {};
    const s = Object.assign({}, prev, {
      send_slots: uniq, radius_miles: Math.max(1, parseInt($("s-radius").value, 10) || 30),
      criteria: Object.assign({}, prev.criteria || {}, { min_salary: min, unknown_salary: $("s-unknown").checked ? "include" : "exclude", max_age_days: Math.max(1, parseInt($("s-age").value, 10) || 45), allow_remote: $("s-remote").checked }),
      search_terms: lines($("s-terms").value),
    });
    if (!s.search_terms.length) delete s.search_terms;
    return s;
  }
  $("btn-saveprefs").addEventListener("click", () => guarded($("btn-saveprefs"), "msg-prefs", "Saving…", async () => {
    needConn(); const s = collectSettings();
    await writeFile("config/user_settings.json", jsonOut(s), "Update settings"); S.settings = s;
    say("msg-prefs", "✓ Saved. Applies to the next search.", "ok");
  }));

  // ------------------------------------------------------------------ SETUP: employers
  function splitTop(s) { const out = []; let cur = "", q = null; for (const c of s) { if (q) { cur += c; if (c === q) q = null; } else if (c === '"' || c === "'") { q = c; cur += c; } else if (c === ",") { out.push(cur); cur = ""; } else cur += c; } if (cur.trim()) out.push(cur); return out; }
  function parseCompaniesYaml(text) {
    const res = {}; let sec = null;
    String(text).split(/\r?\n/).forEach((ln) => {
      if (/^\s*#/.test(ln)) return;
      let m = ln.match(/^(\w+):\s*(\[\s*\])?\s*(#.*)?$/); if (m) { sec = m[1]; res[sec] = res[sec] || []; return; }
      m = ln.match(/^\s+-\s*\{(.*)\}\s*(#.*)?$/);
      if (m && sec) { const o = {}; splitTop(m[1]).forEach((kv) => { const i = kv.indexOf(":"); if (i > 0) o[kv.slice(0, i).trim()] = kv.slice(i + 1).trim().replace(/^["']|["']$/g, ""); }); res[sec].push(o); }
    });
    return res;
  }
  const KINDS = ["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "career_pages"];
  const coKey = (k, c) => `${k}:${c.board || c.tenant || c.url}`;
  const KIND_LABEL = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", smartrecruiters: "SmartRecruiters", workday: "Workday", career_pages: "Career page" };
  function renderCompanies() {
    const box = $("comp-list"); box.innerHTML = ""; const dis = new Set(((S.userCo.disabled) || []).map((x) => x.toLowerCase()));
    let n = 0;
    KINDS.forEach((k) => {
      const seen = new Set();
      [["starter", S.starterCo[k] || []], ["mine", S.userCo[k] || []]].forEach(([src, arr]) => arr.forEach((c) => {
        const key = coKey(k, c); if (seen.has(key.toLowerCase())) return; seen.add(key.toLowerCase());
        const off = dis.has(key.toLowerCase()); n++;
        const row = document.createElement("div"); row.className = "list-item";
        row.innerHTML = `<span><b>${esc(c.name || c.board || c.tenant)}</b> <span class="tag">${KIND_LABEL[k]}</span> <span class="note">${esc(c.board || c.tenant || c.url || "")}</span>${off ? ' <span class="tag">paused</span>' : ""}</span><span></span>`;
        const act = row.lastChild;
        const b = document.createElement("button"); b.className = "btn small ghost";
        if (src === "mine") { b.textContent = "Remove"; b.addEventListener("click", () => mutateCo((u) => { u[k] = (u[k] || []).filter((x) => coKey(k, x).toLowerCase() !== key.toLowerCase()); })); }
        else { b.textContent = off ? "Resume" : "Pause"; b.addEventListener("click", () => mutateCo((u) => { const d = new Set((u.disabled || []).map((x) => x.toLowerCase())); if (off) d.delete(key.toLowerCase()); else d.add(key.toLowerCase()); u.disabled = [...d]; })); }
        act.appendChild(b); box.appendChild(row);
      }));
    });
    if (!n) box.innerHTML = `<div class="note">No employers yet. Add one below.</div>`;
  }
  async function mutateCo(fn) {
    try {
      needConn(); const u = JSON.parse(JSON.stringify(S.userCo || {})); fn(u);
      await writeFile("config/user_companies.json", jsonOut(u), "Update employers"); S.userCo = u; renderCompanies(); say("msg-co", "✓ Saved.", "ok");
    } catch (e) { say("msg-co", "✗ " + e.message, "err"); }
  }
  function coType() {
    const t = $("co-type").value; $("co-wd").style.display = t === "workday" ? "flex" : "none";
    $("co-board").placeholder = t === "career_pages" ? "https://www.example.com/careers" : "e.g. everlaw";
  }
  $("co-type").addEventListener("change", coType);
  if (![...$("co-type").options].some((o) => o.value === "career_pages")) { const o = document.createElement("option"); o.value = "career_pages"; o.textContent = "Career page (any employer site that lists jobs)"; $("co-type").appendChild(o); }
  $("btn-addco").addEventListener("click", () => {
    const t = $("co-type").value, b = $("co-board").value.trim(), nm = $("co-name").value.trim() || b;
    let entry;
    if (t === "career_pages") { if (!/^https:\/\//i.test(b)) { say("msg-co", "Enter the full careers-page address starting with https://", "err"); return; } entry = { name: nm, url: b }; }
    else if (t === "workday") { const host = $("co-host").value.trim(), tenant = $("co-tenant").value.trim(), site = $("co-site").value.trim(); if (!host || !tenant || !site) { say("msg-co", "Workday needs host, tenant and site (from the careers-page address).", "err"); return; } entry = { name: nm || tenant, host, tenant, site }; }
    else { if (!/^[\w.-]+$/.test(b)) { say("msg-co", "Board name is the one word in the careers-page address, e.g. “everlaw”.", "err"); return; } entry = { board: b, name: nm }; }
    mutateCo((u) => { u[t] = (u[t] || []).filter((x) => coKey(t, x).toLowerCase() !== coKey(t, entry).toLowerCase()); u[t].push(entry); });
    ["co-board", "co-name", "co-host", "co-tenant", "co-site"].forEach((i) => ($(i).value = ""));
  });
  $("btn-checkco").addEventListener("click", () => guarded($("btn-checkco"), "msg-co", "Starting…", async () => {
    needConn(); await dispatch("check-companies.yml");
    say("msg-co", "✓ Started. In ~1 minute open Status → Recent runs → “Check company list” to see which names work.", "ok");
  }));

  // ------------------------------------------------------------------ SETUP: viewer app publishing
  $("btn-publish").addEventListener("click", () => guarded($("btn-publish"), "msg-publish", "Saving…", async () => {
    needConn();
    const app = S.repo.split("/")[0] + "/legal-job-bot-app";
    try { const r = await gh(`/repos/${app}`); if (!r.permissions || !r.permissions.push) throw new Error("x"); }
    catch (e) { throw new Error("This token can’t write to " + app + ". Edit the token on GitHub and add that repo with Contents: Read and write."); }
    await putSecret("PUBLISH_TOKEN", S.token);
    say("msg-publish", "✓ Done. After each search the bot now updates the viewer app’s job list.", "ok");
  }));

  // ------------------------------------------------------------------ SETUP: keys
  $("btn-savekeys").addEventListener("click", () => guarded($("btn-savekeys"), "msg-keys", "Saving…", async () => {
    needConn();
    const map = [["ADZUNA_APP_ID", "k-adzid"], ["ADZUNA_APP_KEY", "k-adzkey"], ["RAPIDAPI_KEY", "k-rapid"], ["USAJOBS_API_KEY", "k-usakey"], ["USAJOBS_EMAIL", "k-usaem"], ["ANTHROPIC_API_KEY", "k-anth"]];
    let n = 0;
    for (const [name, id] of map) { const v = $(id).value.trim(); if (v) { say("msg-keys", "Saving " + name + "…"); await putSecret(name, v); $(id).value = ""; n++; } }
    const want = $("k-llm").checked, cur = !!(((S.settings.ranking || {}).llm || {}).enabled);
    if (want !== cur) {
      const s = Object.assign({}, S.settings); s.ranking = Object.assign({}, s.ranking || {}); s.ranking.llm = Object.assign({}, s.ranking.llm || {}, { enabled: want });
      await writeFile("config/user_settings.json", jsonOut(s), "Update settings"); S.settings = s;
    }
    await loadSecrets();
    say("msg-keys", n || want !== cur ? "✓ Saved." : "Nothing to save. Fill in a key first.", n || want !== cur ? "ok" : "");
  }));

  // ------------------------------------------------------------------ STATUS
  function nextSlotText() {
    const slots = ((S.settings || {}).send_slots || ["07:00", "12:00", "18:00"]).slice().sort();
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
    const hh = +parts.find((p) => p.type === "hour").value % 24, mm = +parts.find((p) => p.type === "minute").value, now = hh * 60 + mm;
    const to12 = (s) => { const [h, m] = s.split(":").map(Number); return ((h + 11) % 12 + 1) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM"); };
    const nxt = slots.find((s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m > now; });
    return nxt ? "Next automatic email: today at " + to12(nxt) + " Chicago time." : "Next automatic email: tomorrow at " + to12(slots[0]) + " Chicago time.";
  }
  async function loadStatus() {
    $("nextslot").textContent = nextSlotText() + " Emails are sent at: " + ((S.settings.send_slots || ["07:00", "12:00", "18:00"]).join(", ")) + ".";
    try {
      const [runs, state] = await Promise.all([gh(`/repos/${S.repo}/actions/runs?per_page=12`), readJson("data/state.json", {})]);
      S.state = state; S.runs = runs.workflow_runs || [];
      renderStatus();
    } catch (e) { $("runs").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  }
  function renderStatus() {
    const st = S.state || {}, have = S.secrets || [];
    const run = (S.runs || []);
    const okTest = run.some((r) => /test email/i.test(r.name) && r.conclusion === "success");
    const chk = (ok, text) => `<div>${ok ? "✅" : "⬜"} ${text}</div>`;
    const emailSet = ["EMAIL_TO", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"].every((n) => have.includes(n));
    $("checklist").innerHTML = chk(!!S.token, "Connected to GitHub") +
      chk(S.secrets ? emailSet : null, "Email saved" + (S.secrets ? "" : " (can’t verify with this token)")) +
      chk(!!(S.resumeText || (S.profile && S.profile.skills)), "Resume &amp; profile saved") +
      chk(okTest, "Test email sent successfully") + chk(!!st.last_run, "First job search completed");
    $("lastrun").innerHTML = st.last_run ? `Finished <b>${esc(fmtDate(st.last_run))}</b>${st.last_email_at ? " · last email " + esc(fmtDate(st.last_email_at)) : ""}<br>` +
      Object.entries(st.source_health || {}).map(([n, h]) => `${h.ok ? "✅" : "⚠️"} <b>${esc(n)}</b>: ${h.count} found${h.error ? ` <span class="err">${esc(h.error)}</span>` : ""}${(h.notes || []).length ? `<div class="note" style="margin-left:22px">${esc(h.notes.slice(0, 4).join(" · "))}</div>` : ""}`).join("<br>") : "No search has run yet. Tap “Search &amp; email me now”.";
    $("runs").innerHTML = run.length ? run.map((r) => {
      const s = r.status !== "completed" ? "⏳ " + r.status : r.conclusion === "success" ? "✅ ok" : r.conclusion === "skipped" ? "— skipped" : "❌ " + (r.conclusion || "failed");
      return `<div class="run"><span><a href="${esc(r.html_url)}" target="_blank" rel="noopener noreferrer">${esc(r.name)}</a> <span class="tag">${esc(r.event === "schedule" ? "auto" : "manual")}</span></span><span>${s} · ${esc(fmtDate(r.created_at))}</span></div>`;
    }).join("") : "No runs yet.";
  }
  $("btn-reload2").addEventListener("click", () => { loadAll().then(loadStatus); });

  // ------------------------------------------------------------------ boot
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  provChange(); coType();
  fillSetup(); applyOwner();
  show(S.token ? LS.get("ljb_tab", "jobs") : location.hash === "#owner" ? "setup" : "jobs");
  if (S.token) loadAll(); else loadPublic();
  window.__ljb = { parseCsvLine, upsertTracking, parseTracking, parseCompaniesYaml, S };
})();
