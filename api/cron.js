// 매일 한 번 Vercel이 부르는 함수 (vercel.json의 crons).
//  1) 데이터베이스를 한 번 읽어서 Supabase 무료 프로젝트가 '활동 없음'으로 멈추지(Paused) 않게 한다.
//  2) 메일 비밀번호와 사전 키가 아직 통하는지 점검해 app_health에 적는다. 앱은 이걸 읽어 문제가 있으면 안내를 띄운다.
//  자동 메일 백업은 하지 않는다. 대신 앱이 '백업한 지 한 달이 지났고 그사이 바뀐 낱말이 있으면' 백업하라고 알려 준다.
//
// 필요한 Vercel 환경 변수
//   SUPABASE_URL, SUPABASE_ANON_KEY — 이미 있음. 깨우기는 앱이 평소 쓰는 공개용 키로 한다 (위시템과 같은 방식)
//   SUPABASE_SERVICE_ROLE_KEY    — 관리자 키. 점검 결과를 app_health에 적을 때만 쓴다. Sensitive로 저장
//   GMAIL_USER, GMAIL_APP_PASSWORD, STDICT_KEY — 이미 있음 (점검 대상)
//   CRON_SECRET (선택)           — 넣으면 Vercel 예약 실행만 이 주소를 부를 수 있다. 안 넣으면 브라우저로 열어 직접 점검할 수 있다
import nodemailer from "nodemailer";

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: "unauthorized" });

  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) return res.status(500).json({ error: "not_configured" });
  // supabase-js와 같게 apikey와 Authorization에 같은 키를 넣는다 (관리자 키가 새 형식 sb_secret_이면 apikey만)
  const keyHeaders = (k) => Object.assign({ apikey: k }, k.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${k}` });

  // 1) 깨우기: 공개용 키로 표를 한 번 읽는다
  // 공개용 키를 Authorization에 넣었을 때 거절되면 apikey만으로 한 번 더 해 본다. 실패하면 이유를 결과에 남긴다
  let awake = false, ping = null;
  for (const h of [keyHeaders(anon), { apikey: anon }]) {
    try {
      const r = await fetch(`${url}/rest/v1/app_health?select=id&limit=1`, { headers: h });
      if (r.ok) { awake = true; ping = null; break; }
      ping = { status: r.status, detail: (await r.text()).slice(0, 200) };
    } catch (e) { ping = { status: 0, detail: String((e && e.message) || e).slice(0, 200) }; }
  }
  const admin = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // 2) 점검 기록: 메일 비밀번호와 사전 키가 아직 통하는지 보고 app_health에 적는다 (앱 위쪽 알림 띠가 이걸 읽는다)
  let mail_ok = null, dict_ok = null, recorded = false;
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    try {
      const t = nodemailer.createTransport({ service: "gmail", auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD } });
      await t.verify(); mail_ok = true;
    } catch (e) { mail_ok = false; }
  }
  if (process.env.STDICT_KEY) {
    try {
      const r = await fetch(`https://stdict.korean.go.kr/api/search.do?key=${encodeURIComponent(process.env.STDICT_KEY)}&q=${encodeURIComponent("나무")}&req_type=json&num=10&advanced=n`);
      const txt = await r.text();
      dict_ok = r.ok && /"channel"/.test(txt);
    } catch (e) { dict_ok = false; }
  }
  let write = null;
  if (admin) {
    try {
      const w = await fetch(`${url}/rest/v1/app_health`, {
        method: "POST",
        headers: Object.assign(keyHeaders(admin), { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ id: 1, checked_at: new Date().toISOString(), db_ok: awake, mail_ok, dict_ok }),
      });
      recorded = w.ok;
      if (!w.ok) write = { status: w.status, detail: (await w.text()).slice(0, 200) };
    } catch (e) { recorded = false; write = { status: 0, detail: String((e && e.message) || e).slice(0, 200) }; }
  }

  return res.status(awake ? 200 : 502).json(Object.assign({ awake, recorded, mail_ok, dict_ok }, ping ? { ping } : {}, write ? { write } : {}, admin ? {} : { write: "SUPABASE_SERVICE_ROLE_KEY 없음" }));
}
