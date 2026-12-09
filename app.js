(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SEP = /[\s,，、·]+/;

  /* ---------- 상태 ---------- */
  let sb = null;             // Supabase client
  let session = null;
  let view = "boot";         // boot | auth | app | setup
  let authMode = "login";    // login | signup | reset | newpass | sent
  let authMsg = "", authErr = false, authBusy = false;

  let words = [];            // sort 오름차순
  let loaded = false;
  let pending = [];          // [{key, raw}]
  let arranging = false;
  let openId = null;         // 편집 칸이 열린 카드
  let pickOpen = null;       // 다른 뜻을 다시 연 카드
  let hj = null;             // 한자 풀이 {id, stack:[]}
  let accountOpen = false;
  let armedDelete = null;
  let findOpen = null;       // '다시 찾기' 고르는 줄이 열린 카드
  let browse = false;        // 모은 낱말 보기 (검색·분류·정렬)
  let bFilter = "all";       // all | done | pick | empty
  let bSort = "new";         // new | abc
  let lookupDraft = "";      // 모음 보기로 넘어갈 때 찾기 칸에 있던 글
  const PAGE = 60;
  let shown = PAGE;          // 한 번에 그리는 카드 수 (아래로 내리면 더 그린다)
  const drafts = {};

  /* ---------- 날짜·문자 ---------- */
  const z = (n) => String(n).padStart(2, "0");
  const fmtDate = (t) => { const d = new Date(t || Date.now()); return `${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())}`; };
  const isHan = (ch) => /\p{Script=Han}/u.test(ch);
  const newId = () => "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const topOrder = () => (words.length ? Math.min(...words.map((w) => w.sort ?? 0)) - 1 : 0);
  const sortWords = () => words.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const needsPick = (w) => Array.isArray(w.entries) && w.entries.length > 1 && (w.pick === null || w.pick === undefined);
  const hasSense = (w) => !!(w.senses && w.senses.length);
  const kindOf = (w) => needsPick(w) ? "pick" : hasSense(w) ? "done" : "empty";

  // iPhone에서 글자 칸을 누를 때 화면이 확대되지 않게 (손가락으로 벌려 확대하는 건 그대로 된다)
  if (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    const vp = document.querySelector('meta[name="viewport"]');
    if (vp && !/maximum-scale/.test(vp.content)) vp.content += ", maximum-scale=1";
  }

  /* ---------- 시작 ---------- */
  boot();
  // 데이터베이스가 멈췄거나 연결이 안 될 때 끝없이 기다리지 않도록
  const TIMEOUT = 12000;
  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), TIMEOUT))]);
  let downReason = "";
  function goDown(reason) { downReason = reason || ""; view = "down"; render(); }

  async function boot() {
    render();
    let cfg;
    try { cfg = await (await fetch("/api/config", { cache: "no-store" })).json(); } catch (e) { cfg = null; }
    if (!cfg || !cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) { view = "setup"; render(); return; }
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange((event, s) => {
      session = s;
      if (event === "PASSWORD_RECOVERY") { view = "auth"; authMode = "newpass"; authMsg = ""; render(); return; }
      if (s && view !== "app") startApp();
      if (!s) { view = "auth"; words = []; loaded = false; stopLive(); render(); }
    });
    let data;
    try { ({ data } = await withTimeout(sb.auth.getSession())); }
    catch (e) { goDown("timeout"); return; }
    session = data.session;
    if (session) startApp(); else { view = "auth"; render(); }
    loadHanjaData();
  }

  /* ---------- 저장소 ---------- */
  let live = null;
  async function startApp() {
    if (view === "app") return;
    view = "app"; loaded = false; render();
    await reload();
    startLive();
    loadHealth();
  }

  /* ---------- 자동 점검 결과 안내 ---------- */
  // 매일 새벽 api/cron.js가 app_health 표에 점검 결과를 적는다. 문제가 있을 때만 검색창 아래에 안내를 띄운다.
  let health = null, healthOpen = {}, healthHidden = false;
  try { healthHidden = sessionStorage.getItem("natmal-health-hidden") === "1"; } catch (e) {}
  async function loadHealth() {
    try {
      const { data, error } = await withTimeout(sb.from("app_health").select("*").eq("id", 1).maybeSingle());
      health = error ? { missingTable: true } : (data || { never: true });
    } catch (e) { health = null; }
    if (accountOpen) render(); else renderHealth();
  }
  const VERCEL_ENV = "Vercel → natmal → Settings → Environment Variables";
  const REDEPLOY = "Deployments → 맨 위 배포 ⋯ → Redeploy를 누릅니다. 눌리지 않으면 GitHub에서 README에 빈 줄 하나를 넣고 Commit을 누릅니다.";
  // 문제별 안내. 점검 띠와 계정 화면의 '도움말'이 같은 내용을 쓴다.
  const GUIDES = {
    stale: {
      title: "자동 점검이 멈췄을 때",
      why: "이대로 두면 일주일 뒤 데이터베이스가 멈춰 앱이 열리지 않을 수 있습니다. 모은 낱말은 안전합니다.",
      steps: [
        "Vercel → natmal → Settings → Cron Jobs에서 /api/cron이 켜져 있는지 확인합니다.",
        `${VERCEL_ENV}에 SUPABASE_SERVICE_ROLE_KEY가 있는지 확인합니다. 없거나 바꿨다면 넣고 다시 배포합니다.`,
        "natmal-jade.vercel.app/api/cron 을 열어 \"recorded\":true가 나오는지 봅니다. 나오면 앱을 새로 열었을 때 이 안내가 사라집니다.",
      ],
    },
    paused: {
      title: "앱이 열리지 않을 때",
      why: "'연결하지 못했습니다'가 뜨거나 계속 불러오기만 하면 데이터베이스가 일시정지된 경우가 많습니다. 모은 낱말은 안전합니다.",
      steps: [
        "supabase.com 대시보드에서 natmal 프로젝트가 Paused인지 봅니다.",
        "Paused라면 프로젝트를 누르고 Resume project(또는 Restore project)를 누릅니다.",
        "몇 분 뒤 낱말장을 열고 ( ) 로고를 눌러 새로고침합니다.",
      ],
    },
    mail: {
      title: "메일 백업이 멈췄을 때",
      why: "Google 비밀번호를 바꾸거나 2단계 인증을 끈 것 같네요. 모은 낱말은 안전합니다.",
      steps: [
        "myaccount.google.com/apppasswords 에서 앱 비밀번호를 새로 만듭니다.",
        `${VERCEL_ENV}에서 GMAIL_APP_PASSWORD 값을 새 비밀번호로 바꿉니다.`,
        REDEPLOY,
      ],
    },
    dict: {
      title: "뜻 찾기가 멈췄을 때",
      why: "표준국어대사전 키가 통하지 않습니다. 이미 모은 낱말과 뜻은 그대로입니다.",
      steps: [
        "stdict.korean.go.kr 에 로그인해 오픈 API 키 상태를 확인하고, 막혔으면 새로 받습니다.",
        `${VERCEL_ENV}에서 STDICT_KEY 값을 바꿉니다.`,
        REDEPLOY,
      ],
    },
  };
  function healthIssues() {
    if (!health || health.missingTable) return [];
    const age = health.checked_at ? (Date.now() - Date.parse(health.checked_at)) / 86400000 : Infinity;
    if (health.never || age > 3) {
      // 점검이 멈췄으면 다른 결과는 오래된 것이라 보여 주지 않는다
      return [Object.assign({}, GUIDES.stale, { title: health.never ? "자동 점검이 아직 한 번도 돌지 않았습니다" : `자동 점검이 ${Math.floor(age)}일째 멈춰 있습니다` })];
    }
    const out = [];
    if (health.mail_ok === false) out.push(Object.assign({}, GUIDES.mail, { title: "메일 백업이 멈췄습니다" }));
    if (health.dict_ok === false) out.push(Object.assign({}, GUIDES.dict, { title: "뜻 찾기가 멈췄습니다" }));
    return out;
  }
  // 계정 페이지 '점검' 칸에 보일 한 줄
  function healthSummary() {
    if (!health) return ["점검 기록을 불러오는 중입니다."];
    if (health.missingTable) return ["점검 기록을 읽지 못했습니다."];
    if (health.never) return ["아직 점검한 기록이 없습니다."];
    const age = (Date.now() - Date.parse(health.checked_at)) / 86400000;
    if (age > 3) return [`자동 점검이 ${Math.floor(age)}일째 멈춰 있습니다.`];
    const items = [
      ["데이터베이스", health.db_ok, "데이터베이스의 응답이 없습니다", "데이터베이스"],
      ["메일 백업", health.mail_ok, "메일 백업이 멈췄습니다", "메일 백업이 설정되지 않았습니다"],
      ["뜻 찾기", health.dict_ok, "뜻 찾기가 멈췄습니다", "뜻 찾기가 설정되지 않았습니다"],
    ];
    const ok = items.filter((x) => x[1] === true || (x[0] === "데이터베이스" && x[1] !== false)).map((x) => `${x[0]} 정상`);
    const bad = items.filter((x) => x[1] === false).map((x) => x[2])
      .concat(items.filter((x) => x[1] == null && x[0] !== "데이터베이스").map((x) => x[3]));
    if (!bad.length) return ["모두 문제없습니다."];
    return [ok.join(" · "), bad.join(" · ")].filter(Boolean);
  }
  // ---------- 백업 알림 ----------
  // 자동 메일 백업은 하지 않는다. 마지막 백업(메일 또는 JSON 내려받기) 뒤 한 달이 지났고 그사이 낱말이 바뀌었으면 백업하라고 알린다.
  // 마지막 백업 시각과 그때 낱말의 지문은 로그인 계정 정보(user_metadata)에 둔다. 여러 기기에서 같이 보인다.
  const BACKUP_DAYS = 30;
  function wordsSig() {
    const str = JSON.stringify(words.slice().sort((a, b) => (a.id < b.id ? -1 : 1)).map((w) => [w.id, wordToBody(w)]));
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return words.length + ":" + (h >>> 0).toString(36);
  }
  const backupMeta = () => (session && session.user && session.user.user_metadata) || {};
  async function markBackup() {
    try { const { data } = await sb.auth.updateUser({ data: { natmal_backup_at: Date.now(), natmal_backup_sig: wordsSig() } }); if (data && data.user && session) session.user = data.user; } catch (e) {}
    render();
  }
  function backupDue() {
    if (!loaded || !words.length) return null;
    const m = backupMeta(), DAY = 86400000;
    if (m.natmal_backup_at) {
      const days = Math.floor((Date.now() - m.natmal_backup_at) / DAY);
      return days >= BACKUP_DAYS && m.natmal_backup_sig !== wordsSig() ? { days } : null;
    }
    const first = Math.min(...words.map((w) => w.createdAt || Date.now()));
    return Date.now() - first >= BACKUP_DAYS * DAY ? { never: true } : null;
  }
  const fmtTime = (t) => { const d = new Date(t); return `${z(d.getHours())}:${z(d.getMinutes())}`; };
  const stepsHTML = (steps) => `<ol class="h-steps">${steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>`;
  function renderHealth() {
    const box = $("#health");
    if (view === "down") {
      // 연결 실패 화면도 알림 띠와 같은 모양으로
      const g = GUIDES.paused;
      box.hidden = false;
      box.innerHTML = `<div class="h-item">
        <div class="h-head"><span class="h-title">연결하지 못했습니다</span></div>
        <p class="h-why">데이터베이스(Supabase)의 응답이 없습니다. 모은 낱말은 그대로 남아 있습니다.</p>
        ${stepsHTML(["인터넷 연결을 확인하고 ‘다시 시도’를 누릅니다.", g.steps[0], g.steps[1], "몇 분 뒤 ‘다시 시도’를 누릅니다."])}
      </div>
      <footer class="card-foot h-down-foot"><button class="btn btn-ghost" data-hact="retry" type="button">다시 시도</button></footer>`;
      return;
    }
    const show = view === "app" && !healthHidden && !accountOpen;
    const issues = show ? healthIssues() : [];
    const due = show ? backupDue() : null;
    box.hidden = !issues.length && !due;
    if (box.hidden) { box.innerHTML = ""; return; }
    const backupItem = due ? `<div class="h-item">
        <div class="h-head"><span class="h-title">${due.never ? "아직 백업한 적이 없습니다" : "백업한 지 한 달이 지났습니다"}</span></div>
        <p class="h-why">${due.never ? "혹시 모를 일에 대비해 모은 낱말을 한 번 백업해 두세요." : "그사이 모은 낱말이 있어요. 혹시 모를 일에 대비해 백업해 두세요."}</p>
        <div class="acc-acts h-acts"><button class="act" data-hact="bk-mail" type="button"${mailBusy ? " disabled" : ""}>${mailBusy ? "보내는 중…" : "메일로 백업 보내기"}</button><button class="act" data-hact="bk-json" type="button">백업 파일 내려받기 (JSON)</button></div>
      </div>` : "";
    box.innerHTML = backupItem + issues.map((it, i) => `<div class="h-item">
        <div class="h-head"><span class="h-title">${esc(it.title)}</span>
          <button class="act" data-hact="toggle" data-i="${i}" type="button">${healthOpen[i] === false ? "방법 보기" : "접기"}</button></div>
        <p class="h-why">${esc(it.why)}</p>
        ${healthOpen[i] === false ? "" : stepsHTML(it.steps)}
      </div>`).join("") +
      `<div class="h-foot"><span>${issues.length && health && health.checked_at ? "마지막 점검 " + fmtDate(Date.parse(health.checked_at)) : ""}</span><button class="act" data-hact="close" type="button">오늘은 숨기기</button></div>`;
  }
  $("#health").addEventListener("click", (e) => {
    const b = e.target.closest("[data-hact]"); if (!b) return;
    if (b.dataset.hact === "retry") { location.reload(); return; }
    if (b.dataset.hact === "bk-mail") { accountAction("acc-mail", b); return; }
    if (b.dataset.hact === "bk-json") { accountAction("acc-json", b); return; }
    if (b.dataset.hact === "toggle") { healthOpen[b.dataset.i] = healthOpen[b.dataset.i] === false; renderHealth(); }
    if (b.dataset.hact === "close") { healthHidden = true; try { sessionStorage.setItem("natmal-health-hidden", "1"); } catch (err) {} renderHealth(); }
  });
  async function reload() {
    let data, error;
    try { ({ data, error } = await withTimeout(sb.from("words").select("id, body, sort, created_at").order("sort", { ascending: true }))); }
    catch (e) { goDown("timeout"); return; }
    if (error) { notice("낱말을 불러오지 못했습니다. 잠시 뒤 새로 열어 주세요."); loaded = true; render(); return; }
    words = data.map(rowToWord);
    sortWords(); loaded = true; render();
  }
  const rowToWord = (r) => Object.assign({}, r.body, { id: r.id, sort: r.sort, createdAt: r.body.createdAt || Date.parse(r.created_at) });
  const wordToBody = (w) => { const { id, sort, ...body } = w; return body; };

  function startLive() {
    stopLive();
    live = sb.channel("words-" + session.user.id)
      .on("postgres_changes", { event: "*", schema: "public", table: "words", filter: "user_id=eq." + session.user.id }, (p) => {
        if (p.eventType === "DELETE") words = words.filter((w) => w.id !== p.old.id);
        else { const w = rowToWord(p.new); words = words.filter((x) => x.id !== w.id).concat([w]); }
        sortWords(); render();
      })
      .subscribe();
  }
  function stopLive() { if (live) { sb.removeChannel(live); live = null; } }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && view === "app") reload(); });

  async function putWord(w) {
    words = words.filter((x) => x.id !== w.id).concat([w]); sortWords(); render();
    const { error } = await sb.from("words").upsert({ id: w.id, body: wordToBody(w), sort: w.sort ?? 0 });
    if (error) writeFailed();
  }
  async function patchWord(id, fields) {
    const w = words.find((x) => x.id === id); if (!w) return;
    Object.assign(w, fields); sortWords(); render();
    const { error } = await sb.from("words").update({ body: wordToBody(w), sort: w.sort ?? 0 }).eq("id", id);
    if (error) writeFailed();
  }
  async function removeWord(id) {
    words = words.filter((x) => x.id !== id); render();
    const { error } = await sb.from("words").delete().eq("id", id);
    if (error) writeFailed();
  }
  const writeFailed = () => toast("저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");

  /* ---------- 사전 ---------- */
  const dictCache = {};
  async function dict(q) {
    if (dictCache[q]) return dictCache[q];
    const r = await fetch("/api/dict?q=" + encodeURIComponent(q));
    if (!r.ok) throw new Error("dict " + r.status);
    const d = await r.json();
    const entries = (d.entries || []).map((e) => ({
      headword: e.headword || q, supNo: e.supNo || 0, hanja: e.hanja || "", pos: e.pos || "",
      kind: e.kind || "", region: e.region || "", standard: e.standard || "", senses: (e.senses || []).filter(Boolean),
    })).filter((e) => e.senses.length);
    return (dictCache[q] = entries);
  }
  const entryFields = (e) => ({ headword: e.headword, hanja: e.hanja, pos: e.pos, kind: e.kind, region: e.region, standard: e.standard, senses: e.senses });
  function fromEntries(raw, entries) {
    const base = { raw, headword: raw, hanja: "", pos: "", kind: "", region: "", standard: "", senses: [], entries, pick: null };
    if (entries.length) Object.assign(base, entryFields(entries[0]));
    if (entries.length === 1) base.pick = 0;
    return base;
  }

  async function lookup(raw) {
    raw = raw.trim(); if (!raw) return;
    const hit = words.find((w) => w.raw === raw || w.headword === raw);
    if (hit) { $("#q").value = ""; render(); flash(hit.id); toast(`‘${hit.headword}’은 이미 모아 둔 낱말입니다.`); return; }
    if (pending.some((p) => p.raw === raw)) return;
    $("#q").value = "";
    const key = newId();
    pending.unshift({ key, raw }); render();
    let entries = [], failed = false;
    try { entries = await dict(raw); } catch (e) { failed = true; }
    pending = pending.filter((p) => p.key !== key);
    const w = Object.assign(fromEntries(raw, entries), { id: key, example: "", createdAt: Date.now(), sort: topOrder() });
    await putWord(w);
    flash(key);
    if (failed) toast("사전에 연결하지 못했습니다. 잠시 뒤 ‘다시 찾기’를 눌러 주세요.");
    else if (!entries.length) toast("이 낱말의 뜻은 아직 찾지 못했습니다.");
  }

  async function lookupMany(list) {
    const seen = new Set();
    const todo = list.filter((r) => {
      if (!r || seen.has(r)) return false; seen.add(r);
      return !words.some((w) => w.raw === r || w.headword === r) && !pending.some((p) => p.raw === r);
    });
    const skipped = list.length - todo.length;
    $("#q").value = "";
    if (!todo.length) { render(); toast("모두 이미 모아 둔 낱말입니다."); return; }
    const base = topOrder();
    const items = todo.map((raw, i) => ({ raw, key: newId() + i, sort: base - (todo.length - 1) + i }));
    pending = items.map((it) => ({ key: it.key, raw: it.raw })).concat(pending);
    render();
    let empty = 0, choose = 0, at = 0;
    const worker = async () => {
      while (at < items.length) {
        const it = items[at++];
        let entries = [];
        try { entries = await dict(it.raw); } catch (e) { entries = []; }
        const w = Object.assign(fromEntries(it.raw, entries), { id: it.key, example: "", createdAt: Date.now(), sort: it.sort });
        if (!w.senses.length) empty++;
        if (needsPick(w)) choose++;
        pending = pending.filter((p) => p.key !== it.key);
        await putWord(w);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    toast(`${items.length}개의 낱말을 적어 두었습니다` + (choose ? ` · ${choose}개는 뜻을 골라 주세요` : "") + (empty ? ` · ${empty}개는 뜻을 찾지 못했습니다` : "") + (skipped ? ` · ${skipped}개는 이미 모아 둔 낱말입니다` : ""));
  }

  async function relookup(id) {
    const w = words.find((x) => x.id === id); if (!w) return;
    toast("뜻을 다시 찾아보는 중…");
    delete dictCache[w.raw];
    let entries;
    try { entries = await dict(w.raw); } catch (e) { toast("사전에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."); return; }
    if (!entries.length) { toast("이 낱말의 뜻은 아직 찾지 못했습니다."); return; }
    const f = fromEntries(w.raw, entries); delete f.raw;
    await patchWord(id, f);
    if (needsPick(f)) pickOpen = id;
    render();
  }

  /* ---------- 한자 데이터 (libhangul) ---------- */
  let hanjaData = null, hanjaLoading = null;
  function loadHanjaData() {
    if (hanjaData || hanjaLoading) return hanjaLoading;
    hanjaLoading = fetch("/hanja.json").then((r) => r.json()).then((d) => { hanjaData = d; render(); }).catch(() => { hanjaLoading = null; });
    return hanjaLoading;
  }
  // 한 글자에 음이 여럿일 수 있다: 金 → [["금","성 금, 쇠 금"], ["김","사람의 성 김, 쇠 김"]]
  const readingsOf = (c) => (hanjaData && hanjaData.chars[c]) || [];
  // 두음 법칙(락↔낙, 녀↔여)을 감안해 낱말 속 소리와 맞는 음을 고른다
  const initialFree = (syl) => {
    const code = (syl || "").charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) return syl;
    return String(Math.floor(code / 588)) === "5" || String(Math.floor(code / 588)) === "2" ? String.fromCharCode(0xac00 + 11 * 588 + (code % 588)) : syl;
  };
  function readingFor(c, syl) {
    const rs = readingsOf(c);
    if (!rs.length) return null;
    return rs.find((r) => r[0] === syl) || rs.find((r) => initialFree(r[0]) === initialFree(syl)) || rs[0];
  }
  // 성씨 뜻은 뒤로 미룬다: "성 금, 쇠 금" → ["쇠 금", "성 금"]
  const meaningList = (r) => {
    const ms = (r ? r[1] : "").split(/,\s*/).filter(Boolean);
    return ms.filter((m) => !/^(사람의 )?성 /.test(m)).concat(ms.filter((m) => /^(사람의 )?성 /.test(m)));
  };
  const sylAt = (word, hanja, i) => {
    const ws = Array.from((word || "").replace(/\s/g, "")), hs = Array.from(hanja || "");
    return ws.length === hs.length ? ws[i] : "";
  };
  const partsText = (hanja, word) => {
    if (!hanjaData || !hanja) return "";
    const ps = Array.from(hanja).map((c, i) => isHan(c) ? meaningList(readingFor(c, sylAt(word, hanja, i)))[0] : "").filter(Boolean);
    return ps.length ? `<span class="parts">${ps.map(esc).join('<span class="dot">·</span>')}</span>` : "";
  };

  /* ---------- 그리기 ---------- */
  const naver = (q) => "https://ko.dict.naver.com/#/search?query=" + encodeURIComponent(q);
  const urimal = (q) => "https://opendict.korean.go.kr/search/searchResult?query=" + encodeURIComponent(q);
  const stdictLink = (q) => "https://stdict.korean.go.kr/search/searchResult.do?searchKeyword=" + encodeURIComponent(q);
  const google = (q) => "https://www.google.com/search?q=" + encodeURIComponent(q + " 뜻");
  const naverHanja = (c) => "https://hanja.dict.naver.com/#/search?query=" + encodeURIComponent(c);
  const cnt = (n) => `<span class="cnt"><span class="pr">(</span>${n}<span class="pr">)</span></span>`;

  // 예문 속 낱말 강조. 끝 음절이 어미와 합쳐진 꼴(무량하+ㄴ→무량한, 양양하+였→양양했)도 찾는다
  const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sameInitial = (syl) => {
    const code = syl.charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) return reEsc(syl);
    const a = 0xac00 + Math.floor(code / 588) * 588;
    return `[${String.fromCharCode(a)}-${String.fromCharCode(a + 587)}]`;
  };
  function highlight(text, w) {
    const hw = w.headword || "", stem = /다$/.test(hw) ? hw.slice(0, -1) : "";
    const keys = [w.raw, hw, stem].filter((k) => k && k.length > 0).sort((a, b) => b.length - a.length);
    const pats = keys.map(reEsc);
    if (stem) {
      const syl = Array.from(stem), last = syl.pop(), pre = syl.join("");
      // 한 음절 줄기(쓰다→써)는 어절 첫머리에서만
      pats.push(pre ? reEsc(pre) + sameInitial(last) : "(?<![\\p{L}])" + sameInitial(last));
    }
    for (const p of pats) {
      const re = new RegExp(p, "gu");
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      let out = "", at = 0, m;
      while ((m = re.exec(text))) { out += esc(text.slice(at, m.index)) + "<mark>" + esc(m[0]) + "</mark>"; at = m.index + m[0].length; if (!m[0]) re.lastIndex++; }
      return out + esc(text.slice(at));
    }
    return esc(text);
  }
  const chipsHTML = (e) => {
    const c = [];
    if (e.pos) c.push(`<span class="chip">${esc(e.pos)}</span>`);
    if (e.kind) c.push(`<span class="chip">${esc(e.region ? e.region + " " : "")}${esc(e.kind)}</span>`);
    return c.join("");
  };
  const sensesHTML = (senses) => `<ol class="senses${senses.length === 1 ? " one" : ""}">${senses.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`;
  const hanjaButtons = (str, word) => Array.from(str).map((ch, i) => isHan(ch) ? `<button class="hj" type="button" data-act="hanja" data-c="${esc(ch)}" data-r="${esc(sylAt(word, str, i))}" aria-label="${esc(ch)} 한자 풀이">${esc(ch)}</button>` : esc(ch)).join("");
  const supOf = (w) => {
    if (!Array.isArray(w.entries) || w.entries.length < 2 || w.pick == null || w.pick < 0) return "";
    const n = (w.entries[w.pick] && w.entries[w.pick].supNo) || w.pick + 1;
    return `<sup class="sn">${n}</sup>`;
  };

  function pickerHTML(w) {
    return `<div class="choices">${w.entries.map((e, i) => `
        <button class="choice" type="button" data-act="pick" data-i="${i}">
          <span class="choice-head"><span class="hw-s">${esc(e.headword)}<sup class="sn">${e.supNo || i + 1}</sup></span>${e.hanja ? `<span class="hanja">${esc(e.hanja)}</span>` : ""}${partsText(e.hanja, e.headword)}<span class="chips">${chipsHTML(e)}</span></span>
          ${e.standard ? `<div class="std">표준어로는 <b>${esc(e.standard)}</b></div>` : ""}
          ${sensesHTML(e.senses)}
        </button>`).join("")}
      </div>`;
  }

  function editorHTML(w) {
    const d = drafts[w.id] || {};
    const sensesVal = d.senses ?? (w.senses || []).join("\n");
    const exVal = d.example ?? (w.example || "");
    const exBlock = `<div class="field">
        <div class="field-head"><label for="ex-${w.id}">읽은 문장</label></div>
        <textarea class="ex-in" id="ex-${w.id}" data-field="example" rows="1" placeholder="낱말을 발견한 문장">${esc(exVal)}</textarea>
      </div>`;
    const snBlock = `<div class="field">
        <div class="field-head"><label for="sn-${w.id}">뜻 (한 줄에 하나)</label></div>
        <textarea id="sn-${w.id}" data-field="senses" rows="1" placeholder="사전에서 찾은 뜻">${esc(sensesVal)}</textarea>
      </div>`;
    const noSense = !(w.senses && w.senses.length);
    return `<div class="editor">${noSense ? snBlock + exBlock : exBlock + snBlock}</div>`;
  }

  function hanjaPanelHTML() {
    const { c, r } = hj.stack[hj.stack.length - 1];
    const top = (extra) => `<div class="field hrow"><div class="hchar"><span class="big">${esc(c)}</span>${extra || ""}</div></div>`;
    if (!hanjaData) return `<div class="editor hpanel">${top(`<span class="hmeta">풀이를 불러오는 중…</span>`)}</div>`;
    const rd = readingFor(c, r);
    if (!rd) return `<div class="editor hpanel">${top(`<span class="hmeta">풀이가 없는 한자입니다.</span>`)}</div>`;
    // 고른 음의 뜻을 먼저, 다른 음의 뜻을 뒤에
    const hunList = meaningList(rd).concat(...readingsOf(c).filter((x) => x !== rd).map(meaningList));
    const rel = ((hanjaData.rel && hanjaData.rel[c]) || []).slice(0, 8).map((s) => { const [word, hanja] = s.split(":"); return { word, hanja }; });
    const rows = rel.map((x) => {
      const saved = words.some((w) => w.headword === x.word || w.raw === x.word);
      const m = relMeaning(x.word);
      return `<div class="field hrel">
        <div class="choice-head"><span class="hw-s">${esc(x.word)}</span><span class="hanja">${relHanja(x.hanja, c, x.word)}</span>
          <span class="hadd">${saved ? `<span class="hmeta">모아 둔 낱말</span>` : `<button class="act" data-act="hadd" data-w="${esc(x.word)}" type="button">+ 단어장에 넣기</button>`}</span></div>
        <div class="hrel-m">${m === null ? `<span class="hmeta">뜻을 불러오는 중…</span>` : m ? esc(m) : `<span class="hmeta">뜻을 찾지 못했습니다.</span>`}</div>
      </div>`;
    }).join("");
    const means = hunList.length > 1 ? `<div class="field hmeans">${sensesHTML(hunList)}</div>` : "";
    return `<div class="editor hpanel">
      ${top(`<span class="hun">${esc(hunList[0])}</span>`)}
      ${means}
      ${rows ? `<div class="field hrel-title"><div class="field-head"><span class="flabel">${esc(c)} 자가 쓰인 낱말 · 다른 한자를 누르면 그 한자로 넘어갑니다</span></div></div>${rows}` : ""}
    </div>`;
  }
  const relHanja = (str, cur, word) => Array.from(str || "").map((ch, i) =>
    ch === cur ? `<span class="hcur">${esc(ch)}</span>` : isHan(ch) ? `<button class="hj" type="button" data-act="hgo" data-c="${esc(ch)}" data-r="${esc(sylAt(word, str, i))}">${esc(ch)}</button>` : esc(ch)).join("");

  // 관련 낱말 뜻: 사전에서 첫 뜻만 가져와 기억해 둔다 (null = 불러오는 중)
  const relMeanings = {};
  function relMeaning(word) {
    if (word in relMeanings) return relMeanings[word];
    relMeanings[word] = null;
    relQueue.push(word); pumpRel();
    return null;
  }
  const relQueue = []; let relRunning = 0;
  function pumpRel() {
    while (relRunning < 3 && relQueue.length) {
      const w = relQueue.shift(); relRunning++;
      dict(w).then((es) => { relMeanings[w] = (es[0] && es[0].senses[0]) || ""; })
        .catch(() => { relMeanings[w] = ""; })
        .finally(() => { relRunning--; renderSoon(); pumpRel(); });
    }
  }
  let renderTimer = 0;
  const renderSoon = () => { clearTimeout(renderTimer); renderTimer = setTimeout(render, 60); };

  function cardHTML(w, i, total, isExample) {
    const picking = !isExample && (needsPick(w) || pickOpen === w.id) && Array.isArray(w.entries) && w.entries.length > 1;
    const order = arranging && !isExample ? `<div class="order">
        <button class="btn" data-act="top" ${i === 0 ? "disabled" : ""} aria-label="맨 위로">⤒</button>
        <button class="btn" data-act="up" ${i === 0 ? "disabled" : ""} aria-label="위로">↑</button>
        <button class="btn" data-act="down" ${i === total - 1 ? "disabled" : ""} aria-label="아래로">↓</button>
        <button class="btn btn-danger${armedDelete === w.id ? " armed" : ""}" data-act="del">${armedDelete === w.id ? "정말 지우기" : "지우기"}</button>
      </div>` : "";
    let body;
    if (picking) body = pickerHTML(w);
    else {
      const std = w.standard ? `<p class="std">표준어로는 <b>${esc(w.standard)}</b></p>` : "";
      const raw = w.raw && w.raw !== w.headword ? `<div class="raw">찾은 꼴: ${esc(w.raw)}</div>` : "";
      const senses = w.senses && w.senses.length ? sensesHTML(w.senses) : `<p class="empty-sense">이 낱말의 뜻은 아직 비어 있습니다.</p>`;
      const ex = w.example ? `<p class="ex">${highlight(w.example, w)}</p>` : "";
      body = raw + std + senses + ex;
    }
    const hjOpen = !isExample && hj && hj.id === w.id && !picking;
    const open = openId === w.id && !isExample && !picking && !hjOpen;
    const others = Array.isArray(w.entries) && w.entries.length > 1;
    const q = picking ? w.raw : w.headword;
    const finding = findOpen === w.id;
    const findActs = `<button class="btn btn-ghost" data-act="findclose" type="button">닫기</button>
        <button class="btn btn-ghost" data-act="relookup" type="button">표준국어대사전</button>
        <a href="${naver(q)}" target="_blank" rel="noopener">네이버</a>
        <a href="${urimal(q)}" target="_blank" rel="noopener">우리말샘</a>
        <a href="${google(q)}" target="_blank" rel="noopener">구글</a>`;
    const findBtn = `<button class="btn btn-ghost" data-act="findopen" type="button">다시 찾기</button>`;
    let acts;
    if (hjOpen) {
      const cur = hj.stack[hj.stack.length - 1].c, prev = hj.stack[hj.stack.length - 2];
      acts = `${prev ? `<button class="btn btn-ghost" data-act="hback" type="button">← ${esc(prev.c)}</button>` : ""}
        <button class="btn btn-ghost" data-act="hclose" type="button">닫기</button>
        <a href="${naverHanja(cur)}" target="_blank" rel="noopener">네이버 한자사전</a>`;
    } else if (open) acts = `<button class="btn btn-ghost" data-act="cancel" type="button">취소</button>
        <button class="btn btn-ghost btn-strong" data-act="save" type="button">저장</button>`;
    else if (finding) acts = findActs;
    else if (picking) acts = (needsPick(w) ? "" : `<button class="btn btn-ghost" data-act="pickclose" type="button">닫기</button>`)
        + `<button class="btn btn-ghost" data-act="own" type="button">직접 적기</button>` + findBtn;
    else acts = `<button class="btn btn-ghost" data-act="edit" type="button">고치기</button>
        ${others ? `<button class="btn btn-ghost" data-act="pickopen" type="button">다른 뜻${cnt(w.entries.length)}</button>` : ""}
        ${findBtn}`;
    const foot = isExample ? "" : `<footer class="card-foot">${acts}<span class="date">${fmtDate(w.createdAt)}</span></footer>`;
    const headHanja = !picking && w.hanja ? `<span class="hanja">${hanjaButtons(w.hanja, w.headword)}</span>${partsText(w.hanja, w.headword)}` : "";
    const headMeta = picking ? `<span class="choose-note">여러 뜻 가운데 찾고 있던 것을 골라 보세요.</span>`
      : (headHanja || chipsHTML(w)) ? `<div class="hmeta-g">${headHanja}<div class="chips">${chipsHTML(w)}</div></div>` : "";
    return `<article class="card${isExample ? " example" : ""}${open || picking || hjOpen ? " open" : ""}" data-id="${esc(w.id)}">
      ${isExample ? `<div class="label-ex">예시 카드</div>` : ""}
      <div class="card-head"><h2 class="hw">${esc(picking ? w.raw : w.headword)}${picking ? "" : supOf(w)}</h2>${headMeta}${order}</div>
      ${body}${open ? editorHTML(w) : ""}${hjOpen ? hanjaPanelHTML() : ""}${foot}
    </article>`;
  }

  /* ---------- 계정 ---------- */
  let pwBusy = false, mailBusy = false;
  let guideSel = null;
  function accountHTML() {
    const times = words.map((w) => w.createdAt).filter(Boolean);
    const first = times.length ? Math.min(...times) : null, last = times.length ? Math.max(...times) : null;
    const withEx = words.filter((w) => w.example).length;
    const email = (session && session.user && session.user.email) || "";
    const joined = session && session.user && session.user.created_at ? fmtDate(Date.parse(session.user.created_at)) : "";
    return `<section class="card open account">
      <div class="card-head"><h2 class="hw">계정</h2></div>
      <div class="editor">
        <div class="field"><div class="field-head"><span class="flabel">로그인</span></div>
          <div class="acc-v">${esc(email)}</div>
          ${joined ? `<div class="acc-s"><span>가입 ${joined}</span></div>` : ""}</div>
        <div class="field"><div class="field-head"><span class="flabel">기록</span></div>
          <div class="acc-v">모은 낱말 ${words.length}개 · 예문이 있는 낱말 ${withEx}개</div>
          ${first ? `<div class="acc-s"><span>처음 기록 ${fmtDate(first)}</span><span>마지막 기록 ${fmtDate(last)}</span></div>` : ""}</div>
        <div class="field"><div class="field-head"><span class="flabel">백업</span></div>
          <div class="acc-v">모은 낱말을 내 메일로 보내 두거나 파일로 내려받습니다. 되살릴 때는 백업 파일을 불러오세요. 이미 있는 낱말은 건너뜁니다.</div>
          <div class="acc-s"><span>${backupMeta().natmal_backup_at ? "마지막 백업 " + fmtDate(backupMeta().natmal_backup_at) : "아직 백업한 적이 없습니다"}</span><span>한 달이 지나고 바뀐 낱말이 있으면 알려 드립니다</span></div>
          <div class="acc-acts"><button class="act" data-act="acc-mail" type="button"${mailBusy ? " disabled" : ""}>${mailBusy ? "보내는 중…" : "메일로 백업 보내기"}</button><button class="act" data-act="acc-json" type="button">백업 파일 내려받기 (JSON)</button><button class="act" data-act="acc-csv" type="button">표로 내려받기 (CSV)</button><button class="act" data-act="acc-import" type="button">백업 불러오기</button></div></div>
        <div class="field"><div class="field-head"><span class="flabel">점검과 도움말</span></div>
          <div class="acc-v">${healthSummary().map(esc).join("<br>")}</div>
          ${health && health.checked_at ? `<div class="acc-s"><span>마지막 점검 ${fmtDate(Date.parse(health.checked_at))} ${fmtTime(Date.parse(health.checked_at))}</span><span>매일 아침 6시쯤 점검</span></div>` : ""}
          <div class="acc-acts">${Object.keys(GUIDES).map((k) => `<button class="act${guideSel === k ? " on" : ""}" data-act="acc-guide" data-k="${k}" type="button" aria-expanded="${guideSel === k}">${esc(GUIDES[k].title)}</button>`).join("")}</div>
          ${guideSel ? `<div class="acc-guide"><p class="h-why">${esc(GUIDES[guideSel].why)}</p>${stepsHTML(GUIDES[guideSel].steps)}</div>` : ""}</div>
        <div class="field"><div class="field-head"><label for="newpw">비밀번호 바꾸기</label><button class="act" data-act="acc-pw" type="button"${pwBusy ? " disabled" : ""}>${pwBusy ? "바꾸는 중…" : "바꾸기"}</button></div>
          <input id="newpw" type="password" autocomplete="new-password" placeholder="새 비밀번호 (6자 이상)"></div>
      </div>
      <footer class="card-foot"><button class="btn btn-ghost" data-act="acc-close" type="button">닫기</button><button class="btn btn-ghost" data-act="acc-logout" type="button">로그아웃</button></footer>
    </section>`;
  }

  function saveFile(name, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const stamp = () => { const d = new Date(); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`; };

  async function accountAction(act, b) {
    if (act === "acc-close") { accountOpen = false; render(); return; }
    if (act === "acc-guide") { guideSel = guideSel === b.dataset.k ? null : b.dataset.k; render(); return; }
    if (act === "acc-logout") { await sb.auth.signOut(); accountOpen = false; return; }
    if (act === "acc-json") {
      saveFile(`낱말장-백업-${stamp()}.json`, JSON.stringify({ app: "natmal", version: 2, exportedAt: new Date().toISOString(), words }, null, 2), "application/json");
      toast("백업 파일을 내려받았습니다.");
      markBackup();
    }
    if (act === "acc-csv") {
      const q = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
      const rows = [["낱말", "한자", "품사", "뜻", "예문", "기록한 날"]].concat(words.map((w) => [w.headword, w.hanja, w.pos, (w.senses || []).map((x, i) => `${i + 1}. ${x}`).join(" "), w.example, fmtDate(w.createdAt)]));
      saveFile(`낱말장-${stamp()}.csv`, "﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n"), "text/csv");
      toast("표 파일을 내려받았습니다.");
    }
    if (act === "acc-mail") {
      mailBusy = true; render();
      let ok = false, to = "";
      try {
        const { data } = await sb.auth.getSession();
        const r = await fetch("/api/backup-mail", { method: "POST", headers: { Authorization: "Bearer " + (data.session && data.session.access_token) } });
        const j = await r.json().catch(() => ({}));
        ok = r.ok && j.ok; to = j.to || "";
      } catch (e) { ok = false; }
      mailBusy = false; render();
      toast(ok ? `${to}로 백업을 보냈습니다.` : "메일을 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      if (ok) markBackup();
      return;
    }
    if (act === "acc-import") { $("#import-input").value = ""; $("#import-input").click(); }
    if (act === "acc-pw") {
      const pw = ($("#newpw") || {}).value || "";
      if (pw.length < 6) { toast("비밀번호는 6자 이상이어야 합니다."); return; }
      pwBusy = true; render();
      const { error } = await sb.auth.updateUser({ password: pw });
      pwBusy = false; render();
      toast(error ? "비밀번호를 바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요." : "비밀번호를 바꾸었습니다.");
    }
  }

  // 백업 불러오기: 지금 앱(Claude) 백업과 이 앱 백업 모두 받는다
  $("#import-input").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch (err) { toast("백업 파일을 읽을 수 없습니다."); return; }
    const list = Array.isArray(data) ? data : Array.isArray(data && data.words) ? data.words : null;
    if (!list) { toast("낱말장 백업 파일이 아닙니다."); return; }
    const have = new Set(words.map((w) => w.headword + "|" + (w.raw || "")));
    const rows = [];
    let skipped = 0;
    for (const x of list) {
      if (!x || !x.headword) continue;
      const k = x.headword + "|" + (x.raw || "");
      if (have.has(k)) { skipped++; continue; }
      have.add(k);
      const w = {
        id: String(x.id || newId()), raw: x.raw || x.headword, headword: x.headword, hanja: x.hanja || "", pos: x.pos || "",
        kind: x.kind || "", region: x.region || "", standard: x.standard || "", senses: Array.isArray(x.senses) ? x.senses : [],
        entries: Array.isArray(x.entries) ? x.entries.map((e) => ({ headword: e.headword || x.headword, supNo: e.supNo || 0, hanja: e.hanja || "", pos: e.pos || "", kind: e.kind || "", region: e.region || "", standard: e.standard || "", senses: e.senses || [] })) : [],
        pick: x.pick ?? (Array.isArray(x.entries) && x.entries.length === 1 ? 0 : null),
        example: x.example || "", createdAt: x.createdAt || Date.now(),
      };
      w.sort = typeof x.sort === "number" ? x.sort : typeof x.order === "number" ? x.order : rows.length;
      rows.push(w);
    }
    if (!rows.length) { toast(skipped ? "모두 이미 모아 둔 낱말입니다." : "불러올 낱말이 없습니다."); return; }
    toast(`${rows.length}개를 불러오는 중…`);
    const { error } = await sb.from("words").upsert(rows.map((w) => ({ id: w.id, body: wordToBody(w), sort: w.sort })));
    if (error) { toast("불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요."); return; }
    await reload();
    toast(`${rows.length}개의 낱말을 불러왔습니다` + (skipped ? ` · ${skipped}개는 이미 모아 둔 낱말입니다` : ""));
  });

  /* ---------- 로그인 화면 ---------- */
  function authHTML() {
    const T = { login: "로그인", signup: "가입하기", reset: "비밀번호 찾기", newpass: "새 비밀번호", sent: "메일을 확인해 주세요" }[authMode];
    const intro = {
      login: "이메일과 비밀번호로 로그인합니다. 어느 기기에서든 같은 낱말장이 보입니다.",
      signup: "이메일과 비밀번호를 정하면 가입 확인 메일이 갑니다. 메일의 링크를 누르면 가입이 끝납니다.",
      reset: "가입한 이메일을 적으면 비밀번호를 다시 정하는 링크를 보내 드립니다.",
      newpass: "새로 쓸 비밀번호를 적어 주세요.",
      sent: authMsg,
    }[authMode];
    const email = `<div class="field"><div class="field-head"><label for="au-email">이메일</label></div><input id="au-email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com"></div>`;
    const pw = (id, ph, ac) => `<div class="field"><div class="field-head"><label for="${id}">비밀번호</label></div><input id="${id}" type="password" autocomplete="${ac}" placeholder="${ph}"></div>`;
    let fields = "", acts = "";
    if (authMode === "login") {
      fields = email + pw("au-pw", "비밀번호", "current-password");
      acts = `<button class="btn btn-ghost btn-strong" data-act="au-login" type="submit">로그인</button><button class="btn btn-ghost" data-act="au-to-signup" type="button">가입하기</button><button class="btn btn-ghost" data-act="au-to-reset" type="button">비밀번호를 잊었습니다</button>`;
    } else if (authMode === "signup") {
      fields = email + pw("au-pw", "6자 이상", "new-password");
      acts = `<button class="btn btn-ghost btn-strong" data-act="au-signup" type="submit">가입하기</button><button class="btn btn-ghost" data-act="au-to-login" type="button">로그인으로 돌아가기</button>`;
    } else if (authMode === "reset") {
      fields = email;
      acts = `<button class="btn btn-ghost btn-strong" data-act="au-reset" type="submit">링크 보내기</button><button class="btn btn-ghost" data-act="au-to-login" type="button">로그인으로 돌아가기</button>`;
    } else if (authMode === "newpass") {
      fields = pw("au-newpw", "6자 이상", "new-password");
      acts = `<button class="btn btn-ghost btn-strong" data-act="au-newpass" type="submit">비밀번호 정하기</button>`;
    } else {
      acts = `<button class="btn btn-ghost" data-act="au-to-login" type="button">로그인으로 돌아가기</button>`;
    }
    return `<form class="card open auth account" id="auth-form" novalidate>
      <div class="card-head"><h2 class="hw">${T}</h2></div>
      <p class="auth-intro">${esc(intro)}</p>
      ${fields ? `<div class="editor">${fields}</div>` : ""}
      ${authMsg && authMode !== "sent" ? `<p class="auth-msg${authErr ? " err" : ""}">${esc(authMsg)}</p>` : ""}
      <footer class="card-foot">${authBusy ? `<span class="hmeta">잠시만요…</span>` : acts}</footer>
    </form>`;
  }

  const authError = (e) => {
    const m = String((e && e.message) || "");
    if (/Invalid login credentials/i.test(m)) return "이메일이나 비밀번호가 맞지 않습니다.";
    if (/Email not confirmed/i.test(m)) return "가입 확인 메일의 링크를 먼저 눌러 주세요.";
    if (/already registered/i.test(m)) return "이미 가입한 이메일입니다. 로그인해 주세요.";
    if (/at least 6|Password should be/i.test(m)) return "비밀번호는 6자 이상이어야 합니다.";
    if (/rate limit|too many/i.test(m)) return "요청이 많습니다. 잠시 뒤 다시 시도해 주세요.";
    if (/valid email|invalid.*email/i.test(m)) return "이메일 주소를 다시 확인해 주세요.";
    return "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
  };

  async function authAction(act) {
    const val = (id) => (($("#" + id) || {}).value || "").trim();
    const go = (mode) => { authMode = mode; authMsg = ""; authErr = false; render(); const f = $("#auth-form input"); if (f) f.focus(); };
    if (act === "au-to-signup") return go("signup");
    if (act === "au-to-login") return go("login");
    if (act === "au-to-reset") return go("reset");
    const email = val("au-email"), pw = ($("#au-pw") || {}).value || "", npw = ($("#au-newpw") || {}).value || "";
    const fail = (msg) => { authBusy = false; authMsg = msg; authErr = true; render(); };
    authBusy = true; authMsg = ""; render();
    if (act === "au-login") {
      if (!email || !pw) return fail("이메일과 비밀번호를 적어 주세요.");
      const { error } = await sb.auth.signInWithPassword({ email, password: pw });
      authBusy = false;
      if (error) return fail(authError(error));
      return;
    }
    if (act === "au-signup") {
      if (!email || pw.length < 6) return fail("이메일과 6자 이상의 비밀번호를 적어 주세요.");
      const { data, error } = await sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin } });
      authBusy = false;
      if (error) return fail(authError(error));
      if (data && data.session) return; // 메일 확인을 끈 경우 바로 로그인
      authMode = "sent"; authMsg = `${email}로 가입 확인 메일을 보냈습니다. 메일의 링크를 누르면 낱말장이 열립니다.`; authErr = false; render();
      return;
    }
    if (act === "au-reset") {
      if (!email) return fail("가입한 이메일을 적어 주세요.");
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
      authBusy = false;
      if (error) return fail(authError(error));
      authMode = "sent"; authMsg = `${email}로 비밀번호를 다시 정하는 링크를 보냈습니다.`; authErr = false; render();
      return;
    }
    if (act === "au-newpass") {
      if (npw.length < 6) return fail("비밀번호는 6자 이상이어야 합니다.");
      const { error } = await sb.auth.updateUser({ password: npw });
      authBusy = false;
      if (error) return fail(authError(error));
      toast("비밀번호를 정했습니다.");
      authMode = "login";
      if (session) { view = "boot"; startApp(); } else render();
    }
  }

  /* ---------- 화면 ---------- */
  function render() {
    const inApp = view === "app";
    if (!inApp && view !== "down") { const hb = $("#health"); if (hb) hb.hidden = true; }
    $("#headtools").hidden = !inApp;
    $("#searchband").hidden = !inApp;
    const list = $("#list");

    if (view === "boot") { list.innerHTML = `<div class="empty"><p>불러오는 중…</p></div>`; return; }
    if (view === "down") { list.innerHTML = ""; renderHealth(); return; }
    if (view === "setup") {
      list.innerHTML = `<div class="empty"><p>아직 연결이 끝나지 않았습니다. Vercel의 환경 변수 SUPABASE_URL, SUPABASE_ANON_KEY를 확인해 주세요.</p></div>`;
      return;
    }
    if (view === "auth") {
      // 입력 중이던 값은 다시 그려도 남긴다
      const keep = {}; list.querySelectorAll("input").forEach((i) => { keep[i.id] = i.value; });
      list.innerHTML = authHTML();
      Object.keys(keep).forEach((id) => { const i = document.getElementById(id); if (i) i.value = keep[id]; });
      return;
    }

    const qRaw = $("#q").value.trim();
    const multi = !browse && SEP.test(qRaw);
    const q = multi ? "" : qRaw;
    const hay = (w) => [w.raw, w.headword, w.hanja, w.standard, ...(w.senses || []), w.example].join(" ");
    let filtered;
    if (browse) {
      filtered = words.filter((w) => (bFilter === "all" || kindOf(w) === bFilter) && (!q || hay(w).includes(q)));
      if (bSort === "abc") filtered = filtered.slice().sort((a, b) => (a.headword || a.raw).localeCompare(b.headword || b.raw, "ko"));
      else filtered = filtered.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } else filtered = q ? words.filter((w) => hay(w).includes(q)) : words;
    let html = "";
    if (!q && !browse) html += pending.map((p) => `<article class="card pending"><h2 class="hw">${esc(p.raw)}</h2><span class="dots">뜻을 찾는 중…</span></article>`).join("");

    const count = $("#count");
    count.classList.toggle("on", browse);
    count.setAttribute("aria-expanded", String(browse));
    if (!loaded) count.textContent = "불러오는 중";
    else if (browse) count.textContent = `모은 낱말 ${words.length}개`;
    else if (multi) count.innerHTML = `${qRaw.split(SEP).filter(Boolean).length}개의 낱말을 한 번에 찾아봅니다.`;
    else if (!words.length && !pending.length) {
      count.textContent = "아직 모아 둔 낱말이 없습니다.";
      html += `<div class="empty"><p>낯선 낱말을 발견했다면 이곳에 모아 보세요. 낱말의 여러 뜻 중 기억하고 싶은 뜻을 골라 보세요. 전에 쓰던 낱말장이 있다면 ‘계정’에서 백업을 불러올 수 있습니다.</p></div>`;
    } else if (q) count.textContent = filtered.length ? "이미 모아 둔 낱말입니다. 필요하다면 뜻을 다시 살펴보세요." : "아직 모으지 않은 낱말입니다. 찾기를 눌러 뜻을 찾아보세요.";
    else count.textContent = `모은 낱말 ${words.length}개`;

    // 모음 보기: 분류와 정렬
    const bar = $("#browse");
    bar.hidden = !browse;
    if (browse) {
      const n = { all: words.length, done: 0, pick: 0, empty: 0 };
      words.forEach((w) => n[kindOf(w)]++);
      const f = (k, label) => `<button class="act${bFilter === k ? " on" : ""}" data-bf="${k}" type="button" aria-pressed="${bFilter === k}">${label} ${n[k]}</button>`;
      const o = (k, label) => `<button class="act${bSort === k ? " on" : ""}" data-bs="${k}" type="button" aria-pressed="${bSort === k}">${label}</button>`;
      bar.innerHTML = `<div class="b-f">${f("all", "전체")}${f("done", "뜻 찾은 낱말")}${f("pick", "뜻 고를 낱말")}${f("empty", "뜻 없는 낱말")}</div><div class="b-s">${o("new", "최신순")}${o("abc", "가나다순")}</div>`;
      if (loaded && !filtered.length) html += `<div class="empty"><p>${q ? "맞는 낱말이 없습니다." : "이 분류에는 아직 낱말이 없습니다."}</p></div>`;
    }
    // 낱말이 아주 많아도 느려지지 않게 앞에서부터 조금씩 그린다
    const page = filtered.slice(0, shown);
    if (loaded) html += page.map((w) => cardHTML(w, words.indexOf(w), words.length, false)).join("");
    if (loaded && filtered.length > page.length) html += `<div class="more" id="more">낱말을 더 불러오는 중…</div>`;
    if (accountOpen) html = accountHTML() + html;

    // 열려 있는 입력칸의 글과 커서는 다시 그려도 남긴다
    const act = document.activeElement;
    const focusId = act && list.contains(act) && act.id ? act.id : null;
    const sel = focusId && act.selectionStart != null ? [act.selectionStart, act.selectionEnd] : null;
    const pwVal = ($("#newpw") || {}).value;
    list.innerHTML = html;
    if (pwVal && $("#newpw")) $("#newpw").value = pwVal;
    if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); if (sel && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]); } }
    list.querySelectorAll(".editor textarea").forEach(grow);
    renderHealth();
    watchMore();

    $("#arrange").hidden = !words.length || !!q || browse;
    $("#arrange").textContent = arranging ? "정리 끝" : "정리하기";
    $("#go").textContent = browse ? "닫기" : q && words.some((w) => w.raw === q || w.headword === q) ? "보기" : "찾기";
    $("#q").placeholder = browse ? "모은 낱말에서 찾기" : "낱말을 적고 뜻을 찾아보세요.";
  }

  let moreObs = null;
  function watchMore() {
    const m = $("#more");
    if (!m) return;
    if (!("IntersectionObserver" in window)) { shown += PAGE; return; }
    if (!moreObs) moreObs = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { moreObs.disconnect(); shown += PAGE; render(); } }, { rootMargin: "600px 0px" });
    moreObs.disconnect(); moreObs.observe(m);
  }
  function setBrowse(on) {
    if (on === browse) return;
    const qi = $("#q");
    if (on) { lookupDraft = qi.value; qi.value = ""; accountOpen = false; arranging = false; }
    else { qi.value = lookupDraft; lookupDraft = ""; }
    browse = on; shown = PAGE; findOpen = null;
    render(); window.scrollTo({ top: 0 });
  }

  /* ---------- 알림 ---------- */
  function notice(msg) { const n = $("#notice"); n.textContent = msg; n.hidden = !msg; }
  let toastTimer;
  function toast(msg, action) {
    const t = $("#toast");
    t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
    t.hidden = false;
    if (action) t.querySelector("button").onclick = () => { t.hidden = true; action.run(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 3200);
  }
  let flashTimer;
  function flash(id) {
    let el = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (!el) { const k = words.findIndex((w) => w.id === id); if (k >= shown) { shown = k + PAGE; render(); el = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`); } }
    if (!el) return;
    el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
    el.classList.add("flash"); clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.remove("flash"), 1600);
  }
  const grow = (t) => { t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; };

  /* ---------- 새로고침 ---------- */
  // 화면 파일이 바뀌었을 수도 있어서 페이지를 통째로 다시 연다 (홈 화면 앱에는 새로고침 버튼이 없다)
  const hardRefresh = () => { $("#ptr-t").textContent = "새로 불러오는 중…"; location.reload(); };
  $("#logo").addEventListener("click", hardRefresh);
  $("#logo").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); hardRefresh(); } });

  // 맨 위에서 아래로 당겼다 놓으면 새로고침
  (() => {
    const ptr = $("#ptr"), label = $("#ptr-t"), NEED = 70;
    let startY = null, dist = 0;
    const editing = (el) => el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    document.addEventListener("touchstart", (e) => {
      if (window.scrollY > 0 || e.touches.length !== 1 || editing(e.target)) { startY = null; return; }
      startY = e.touches[0].clientY; dist = 0;
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (startY === null) return;
      dist = e.touches[0].clientY - startY;
      if (dist <= 0 || window.scrollY > 0) { ptr.style.height = "0px"; return; }
      ptr.classList.add("pulling");
      ptr.style.height = Math.min(dist * 0.5, 64) + "px";
      label.textContent = dist >= NEED ? "놓으면 새로고침" : "아래로 당기면 새로고침";
    }, { passive: true });
    document.addEventListener("touchend", () => {
      if (startY === null) return;
      ptr.classList.remove("pulling");
      if (dist >= NEED && window.scrollY <= 0) { ptr.style.height = "40px"; hardRefresh(); }
      else ptr.style.height = "0px";
      startY = null; dist = 0;
    });
  })();

  /* ---------- 입력 ---------- */
  $("#search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (browse) { if (e.submitter && e.submitter.id === "go") setBrowse(false); else $("#q").blur(); return; }
    const parts = $("#q").value.split(SEP).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) lookupMany(parts); else lookup(parts[0] || "");
  });
  $("#q").addEventListener("input", () => { shown = PAGE; render(); });
  $("#count").addEventListener("click", () => { if (loaded) setBrowse(!browse); });
  $("#browse").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.bf) bFilter = b.dataset.bf;
    if (b.dataset.bs) bSort = b.dataset.bs;
    shown = PAGE; render();
  });
  $("#arrange").addEventListener("click", () => { arranging = !arranging; armedDelete = null; render(); });
  $("#account").addEventListener("click", () => { accountOpen = !accountOpen; if (accountOpen && browse) setBrowse(false); render(); if (accountOpen) window.scrollTo({ top: 0 }); });

  $("#list").addEventListener("submit", (e) => {
    if (e.target.id !== "auth-form") return;
    e.preventDefault();
    const b = e.target.querySelector('[type="submit"]');
    if (b && !authBusy) authAction(b.dataset.act);
  });

  $("#list").addEventListener("input", (e) => {
    if (e.target.tagName === "TEXTAREA") grow(e.target);
    const f = e.target.dataset.field; if (!f) return;
    const id = e.target.closest(".card").dataset.id;
    drafts[id] = Object.assign(drafts[id] || {}, { [f]: e.target.value });
  });

  $("#list").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const act = b.dataset.act;
    if (act === "retry") { location.reload(); return; }
    if (act.startsWith("au-")) { if (b.type !== "submit") { e.preventDefault(); if (!authBusy) authAction(act); } return; }
    if (act.startsWith("acc-")) { accountAction(act, b); return; }
    const card = b.closest(".card"); const id = card && card.dataset.id;
    const i = words.findIndex((w) => w.id === id); const w = words[i];
    if (!w) return;
    if (act !== "del") armedDelete = null;

    if (act === "hanja") { hanjaGo(id, b.dataset.c, b.dataset.r, true); return; }
    if (act === "hgo") { hanjaGo(id, b.dataset.c, b.dataset.r, false); return; }
    if (act === "hback") { if (hj && hj.stack.length > 1) { hj.stack.pop(); render(); } return; }
    if (act === "hclose") { hj = null; render(); return; }
    if (act === "hadd") { b.disabled = true; b.textContent = "적는 중…"; lookup(b.dataset.w).then(render); return; }

    if (act === "pick") {
      const k = Number(b.dataset.i); const entry = w.entries[k];
      if (!entry) return;
      pickOpen = null;
      patchWord(id, Object.assign(entryFields(entry), { pick: k }));
      toast(`‘${entry.headword}’의 ${entry.supNo || k + 1}번 뜻으로 적어 두었습니다.`);
    }
    else if (act === "pickopen") { pickOpen = id; openId = null; hj = null; findOpen = null; render(); }
    else if (act === "own") {
      // 사전의 뜻 가운데 맞는 게 없을 때: 고르지 않고 뜻을 직접 적는다
      pickOpen = null; findOpen = null; hj = null; openId = id;
      patchWord(id, { headword: w.raw, hanja: "", pos: "", kind: "", region: "", standard: "", senses: [], pick: -1 });
      setTimeout(() => { const t = document.getElementById("sn-" + id); if (t) t.focus(); }, 0);
    }
    else if (act === "findopen") { findOpen = id; render(); }
    else if (act === "findclose") { findOpen = null; render(); }
    else if (act === "pickclose") { pickOpen = null; render(); }
    else if (act === "edit") { openId = openId === id ? null : id; hj = null; findOpen = null; render(); }
    else if (act === "cancel") { delete drafts[id]; openId = null; render(); }
    else if (act === "save") {
      const d = drafts[id] || {};
      const fields = {};
      if (d.example !== undefined) fields.example = d.example.trim();
      if (d.senses !== undefined) fields.senses = d.senses.split("\n").map((s) => s.trim()).filter(Boolean);
      delete drafts[id]; openId = null;
      if (Object.keys(fields).length) { patchWord(id, fields); toast("낱말을 적어 두었습니다."); } else render();
    }
    else if (act === "relookup") { findOpen = null; relookup(id); }
    else if (act === "up" && i > 0) swap(i, i - 1);
    else if (act === "down" && i < words.length - 1) swap(i, i + 1);
    else if (act === "top" && i > 0) patchWord(id, { sort: topOrder() });
    else if (act === "del") {
      if (armedDelete !== id) { armedDelete = id; render(); return; }
      armedDelete = null;
      const copy = Object.assign({}, w);
      removeWord(id);
      toast(`‘${w.headword}’을 지웠습니다.`, { label: "되돌리기", run: () => putWord(copy) });
    }
  });

  function hanjaGo(id, c, r, fresh) {
    if (!c) return;
    const item = { c, r: r || "" };
    if (fresh || !hj || hj.id !== id) hj = { id, stack: [item] };
    else if (hj.stack[hj.stack.length - 1].c !== c) hj.stack.push(item);
    openId = null; pickOpen = null;
    loadHanjaData();
    render();
  }

  async function swap(a, b) {
    const A = words[a], B = words[b];
    let sa = A.sort ?? a, sbb = B.sort ?? b;
    if (sa === sbb) sbb = sa + (b > a ? 1 : -1);
    await patchWord(A.id, { sort: sbb });
    await patchWord(B.id, { sort: sa });
  }
})();
