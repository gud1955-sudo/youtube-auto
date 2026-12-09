/* 인생이야기 영상 제작기 — 구글 음성 (Google Cloud Text-to-Speech)
 * 대본만 넣으면 제작기 안에서 내레이션 음성을 만들고, 문장 단위 자막·장면 시간까지 자동으로 맞춘다.
 * 기존 음성 파이프라인(prepareJobs → makeVoices → buildTimeline → buildCues)을 그대로 쓰고,
 * 음성 요청 부분(ttsBody / ttsRequest / 목소리 목록)만 구글로 바꾼다.
 */
"use strict";

const GTTS = {
  host: PARAMS.get("tthost") || "https://texttospeech.googleapis.com",
  lang: "ko-KR",
  sampleRate: 24000,
  sample: "안녕하세요. 오늘도 귀한 이야기 한 편 들려드리겠습니다. 그날 밤, 방앗간의 불은 늦게까지 꺼지지 않았습니다.",
};
state.g = { key: "", voices: [], voice: "", speed: 1.0 };

const GENDER_G = { FEMALE: "여성", MALE: "남성", NEUTRAL: "중성" };
const tierOf = (name) => /Chirp3-HD|Chirp-HD/i.test(name) ? 0 : /Neural2/i.test(name) ? 1 : /Wavenet/i.test(name) ? 2 : /Standard/i.test(name) ? 4 : 3;
const TIER_LABEL = ["Chirp 3 HD (추천)", "Neural2", "WaveNet", "기타", "Standard"];

function gVoiceLabel(v) {
  const short = v.name.replace(/^ko-KR-/, "").replace(/-/g, " ");
  return `${short} · ${GENDER_G[v.ssmlGender] || ""}`;
}

async function gFetch(path, opts = {}, tries = 5) {
  const g = state.g;
  if (!g.key) throw new ApiError("1번 칸에 구글 API 키를 먼저 저장하세요.", true);
  const url = `${GTTS.host}${path}${path.includes("?") ? "&" : "?"}key=${encodeURIComponent(g.key)}`;
  let last = "";
  for (let a = 0; a < tries; a++) {
    let r;
    try { r = await fetch(url, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } }); }
    catch (e) { last = "인터넷 연결 문제"; await sleep(2000 * (a + 1)); continue; }
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch { /* 무시 */ }
    if (r.ok) return j;
    const msg = j?.error?.message || txt.slice(0, 200);
    if (r.status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg)) throw new ApiError("구글 API 키가 잘못되었습니다. 1번 칸의 키를 확인하세요.", true);
    if (r.status === 403) {
      if (/billing/i.test(msg)) throw new ApiError("구글 클라우드 결제 계정이 연결되지 않았습니다. 사용 안내의 '결제 계정 연결'을 확인하세요.", true);
      if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) throw new ApiError("구글 클라우드에서 'Cloud Text-to-Speech API'가 켜져 있지 않습니다. 사용 안내의 'API 사용 설정'을 확인하세요.", true);
      if (/referer|referrer/i.test(msg)) throw new ApiError("API 키의 '웹사이트 제한'에 이 사이트가 빠져 있습니다. 구글 클라우드 → 사용자 인증 정보 → 키 → 웹사이트 제한에 gud1955-sudo.github.io/* 를 넣고 저장한 뒤 5분 뒤 다시 시도하세요.", true);
      if (/Requests to this API .* are blocked|API_KEY_SERVICE_BLOCKED/i.test(msg)) throw new ApiError("API 키의 'API 제한'에 Cloud Text-to-Speech API 가 빠져 있습니다. 구글 클라우드 → 사용자 인증 정보 → 키 → API 제한 → 'Cloud Text-to-Speech API' 를 체크하고 저장한 뒤 5분 뒤 다시 시도하세요.", true);
      throw new ApiError("구글 권한 오류: " + msg, true);
    }
    if (r.status === 400) { const e = new ApiError("구글 음성 요청 오류: " + msg, false); e.status = 400; e.detail = msg; throw e; }
    last = `HTTP ${r.status} ${msg.slice(0, 120)}`;
    await sleep((r.status === 429 ? 6000 : 2000) * (a + 1));
  }
  throw new ApiError("구글 음성 연결 실패 (" + last + "). 잠시 후 다시 시도하세요.", false);
}

// ── 기존 함수들을 모드에 따라 구글로 돌려쓰기 ──
// 쉼표에서 확실히 쉬게 하기 ("일흔네 살, 해중리" → "살해중리"로 붙어 읽히는 문제)
//  - Chirp 3 HD 목소리: markup 의 [pause short]
//  - 그 밖의 목소리: SSML <break>
const escXml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// 문장 끝(. ? ! …)마다 쉬기 — 설정: 0 없음 / 1 짧게 / 2 보통 / 3 길게
const G_PAUSE = { 1: ["[pause short]", "350ms"], 2: ["[pause]", "600ms"], 3: ["[pause long]", "1000ms"] };
const SENT_END = /([.?!…]+["'”’」』)]*)\s+(?=\S)/g;
function gInput(text, voice) {
  const lv = +(state.g?.pause ?? 2);
  const hasComma = /[,，]/.test(text), hasSent = lv > 0 && SENT_END.test(text); SENT_END.lastIndex = 0;
  if (!hasComma && !hasSent) return { text };
  // Chirp 목소리는 쉼 표시([pause])를 넣으면 그 앞 글자를 가끔 빼먹음 → 글자 그대로 보내고, 문장 사이 쉼은 제작기가 무음으로 넣음
  if (/Chirp3-HD|Chirp-HD/i.test(voice || "")) return { text };
  let t = escXml(text).replace(/([,，])\s*/g, '$1<break time="280ms"/> ');
  if (lv > 0) t = t.replace(SENT_END, `$1<break time="${G_PAUSE[lv][1]}"/> `);
  return { ssml: `<speak>${t}</speak>` };
}
const _ttsBody = ttsBody, _ttsRequest = ttsRequest;
ttsBody = function (text, v, emotion, intensity, prev, next) {
  if (state.mode !== "google") return _ttsBody(text, v, emotion, intensity, prev, next);
  if (state.g.engine === "fish") return fishBody(text, v);
  return {
    engine: "google",
    input: gInput(text, v.voice_id),
    voice: { languageCode: GTTS.lang, name: v.voice_id },
    audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: GTTS.sampleRate, speakingRate: +v.speed || 1 },
  };
};
ttsRequest = async function (body) {
  if (body.engine === "fish") return fishRequest(body);
  if (state.mode !== "google" && body.engine !== "google") return _ttsRequest(body);
  const { engine, ...req } = body;
  let j;
  try {
    j = await gFetch("/v1/text:synthesize", { method: "POST", body: JSON.stringify(req) });
  } catch (e) {
    // 일부 목소리는 속도 조절을 지원하지 않음 → 속도 없이 한 번 더
    if (e.status === 400 && /speaking|rate/i.test(e.detail || "") && req.audioConfig.speakingRate !== 1) {
      const r2 = { ...req, audioConfig: { ...req.audioConfig } }; delete r2.audioConfig.speakingRate;
      j = await gFetch("/v1/text:synthesize", { method: "POST", body: JSON.stringify(r2) });
    } else if (e.status === 400 && (req.input.markup || req.input.ssml)) {
      // 쉼 표시를 이 목소리가 지원하지 않으면 → 쉼표 뒤를 줄바꿈으로 바꿔 일반 글자로 한 번 더
      const plain = (req.input.markup || "").replace(/\s*\[pause[^\]]*\]\s*/g, "\n") || (req.input.ssml || "").replace(/<break[^>]*>/g, "\n").replace(/<\/?speak>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      j = await gFetch("/v1/text:synthesize", { method: "POST", body: JSON.stringify({ ...req, input: { text: plain } }) });
    } else throw e;
  }
  if (!j?.audioContent) throw new ApiError("구글이 음성을 돌려주지 않았습니다.", false);
  gCountUsage(req.input);
  const bin = Uint8Array.from(atob(j.audioContent), (c) => c.charCodeAt(0));
  return new Blob([bin], { type: "audio/wav" });
};

async function gLoadVoices(force) {
  const g = state.g, info = $("#g-voices-info");
  const cached = await store.get("gVoices", null);
  if (!force && cached?.list?.length && Date.now() - cached.at < 7 * 86400_000) { g.voices = cached.list; gRenderVoices(); return; }
  if (!g.key) { info.textContent = "API 키를 저장하면 목소리 목록을 불러옵니다"; return; }
  info.textContent = "목소리 목록 불러오는 중…";
  try {
    const j = await gFetch(`/v1/voices?languageCode=${GTTS.lang}`, {}, 3);
    g.voices = (j.voices || []).filter((v) => (v.languageCodes || []).includes(GTTS.lang))
      .map((v) => ({ name: v.name, ssmlGender: v.ssmlGender }))
      .sort((a, b) => tierOf(a.name) - tierOf(b.name) || a.name.localeCompare(b.name));
    await store.set("gVoices", { at: Date.now(), list: g.voices });
    gRenderVoices();
  } catch (e) { info.textContent = ""; toast(e.message, 8000); }
}

// Chirp 3 HD 목소리 특징: [스타일 묶음, 스타일 설명, 느낌상 나이대]
// 스타일은 구글 공식 목소리 설명을 한국어로 옮긴 것, 나이대는 그 설명을 바탕으로 한 추정치
const VOICE_INFO = {
  Sulafat: ["warm", "따뜻함", "중년"], Vindemiatrix: ["warm", "부드럽고 다정함", "중년"], Achernar: ["warm", "부드러움", "청년"],
  Despina: ["warm", "매끄러움", "청년"], Algieba: ["warm", "매끄러움", "중년"], Achird: ["warm", "친근함", "청년"],
  Callirrhoe: ["warm", "편안함", "청년"], Umbriel: ["warm", "편안함", "중년"], Enceladus: ["warm", "나지막함", "중년"],
  Charon: ["calm", "차분한 설명조", "중년"], Rasalgethi: ["calm", "차분한 설명조", "중년"], Sadaltager: ["calm", "지적임", "중년"],
  Schedar: ["calm", "고르고 안정적", "장년"], Gacrux: ["calm", "성숙함", "장년"], Iapetus: ["calm", "또렷함", "청년"],
  Erinome: ["calm", "또렷함", "청년"], Kore: ["calm", "단단함", "중년"], Orus: ["calm", "단단함", "중년"], Alnilam: ["calm", "단단함", "중년"],
  Algenib: ["calm", "거친 저음", "장년"], Pulcherrima: ["calm", "힘 있음", "중년"],
  Zephyr: ["bright", "밝음", "청년"], Autonoe: ["bright", "밝음", "청년"], Puck: ["bright", "경쾌함", "청년"], Laomedeia: ["bright", "경쾌함", "청년"],
  Aoede: ["bright", "산뜻함", "청년"], Leda: ["bright", "젊음", "청년"], Sadachbia: ["bright", "활기참", "청년"], Fenrir: ["bright", "들뜬 느낌", "청년"],
  Zubenelgenubi: ["bright", "가벼운 말투", "청년"],
};
const AGE_ORDER = ["청년", "중년", "장년"];
const AGE_HINT = { "청년": "20~30대 느낌", "중년": "40~50대 느낌", "장년": "60대 이상 느낌" };
// 시니어 이야기 낭독 추천 (앞쪽일수록 우선)
const RECOMMEND = ["Sulafat", "Gacrux", "Vindemiatrix", "Achernar", "Charon", "Schedar", "Sadaltager", "Algieba"];
const CAT_LABEL = { rec: "★ 이야기 낭독 추천", warm: "따뜻하고 부드러운 목소리", calm: "차분하고 또렷한 목소리", bright: "밝고 활기찬 목소리", other: "기타 Chirp 3 HD", old: "구형 목소리 (Neural2·WaveNet·Standard)" };
const shortName = (name) => (name.match(/Chirp3-HD-(\w+)/) || [])[1] || "";
function catOf(v) {
  if (tierOf(v.name) !== 0) return "old";
  const n = shortName(v.name);
  if (RECOMMEND.includes(n)) return "rec";
  return VOICE_INFO[n]?.[0] || "other";
}
function niceLabel(v) {
  const n = shortName(v.name), info = VOICE_INFO[n];
  const g = GENDER_G[v.ssmlGender] || "";
  if (!n) return gVoiceLabel(v);
  return [n, g, info ? info[2] : "", info ? info[1] : ""].filter(Boolean).join(" · ") + (RECOMMEND.includes(n) ? " ★" : "");
}
function passFilter(v) {
  const fg = $("#g-f-gender")?.value || "", fa = $("#g-f-age")?.value || "", fs = $("#g-f-style")?.value || "";
  const info = VOICE_INFO[shortName(v.name)];
  if (fg && v.ssmlGender !== fg) return false;
  if (fa && info?.[2] !== fa) return false;
  if (fs && info?.[0] !== fs) return false;
  return true;
}

function gRenderVoices() {
  const g = state.g, sel = $("#g-voice"), info = $("#g-voices-info");
  sel.innerHTML = "";
  sel.append(el("option", { value: "" }, g.voices.length ? "— 목소리 선택 —" : "— API 키를 저장하면 목록이 나옵니다 —"));
  const groups = { rec: [], warm: [], calm: [], bright: [], other: [], old: [] };
  const filtering = ["#g-f-gender", "#g-f-age", "#g-f-style"].some((q) => $(q)?.value);
  for (const v of g.voices) { if (passFilter(v) && !(filtering && catOf(v) === "old" && ($("#g-f-age").value || $("#g-f-style").value))) groups[catOf(v)].push(v); }
  groups.rec.sort((a, b) => RECOMMEND.indexOf(shortName(a.name)) - RECOMMEND.indexOf(shortName(b.name)));
  const ageIdx = (v) => { const i = AGE_ORDER.indexOf(VOICE_INFO[shortName(v.name)]?.[2]); return i < 0 ? 9 : i; };
  for (const k of ["warm", "calm", "bright", "other"]) groups[k].sort((a, b) => (a.ssmlGender || "").localeCompare(b.ssmlGender || "") || ageIdx(a) - ageIdx(b) || a.name.localeCompare(b.name));
  for (const [k, list] of Object.entries(groups)) {
    if (!list.length) continue;
    const grp = el("optgroup", { label: CAT_LABEL[k] });
    for (const v of list) grp.append(el("option", { value: v.name }, niceLabel(v)));
    sel.append(grp);
  }
  if (g.voice && !g.voices.some((v) => v.name === g.voice)) sel.append(el("option", { value: g.voice }, g.voice));
  sel.value = g.voice || "";
  const shown = Object.values(groups).reduce((n, l) => n + l.length, 0);
  info.textContent = g.voices.length ? `한국어 목소리 ${shown}/${g.voices.length}개 표시 · 나이대는 목소리 설명을 바탕으로 한 추정 · 무료 한도는 Chirp 3 HD 기준 매달 100만 자` : "";
  gRenderPicks();
  gSyncCast();
}

// 추천 목소리 바로 듣기 버튼 (여성 2 · 남성 2)
function gRenderPicks() {
  const g = state.g, box = $("#g-picks"); if (!box) return;
  box.innerHTML = "";
  const rec = RECOMMEND.map((n) => g.voices.find((v) => shortName(v.name) === n)).filter(Boolean);
  const pick = [...rec.filter((v) => v.ssmlGender === "FEMALE").slice(0, 2), ...rec.filter((v) => v.ssmlGender === "MALE").slice(0, 2)];
  if (!pick.length) return;
  box.append(el("span", { class: "hint" }, "추천 목소리 바로 듣기:"));
  for (const v of pick) {
    const n = shortName(v.name), info = VOICE_INFO[n];
    const b = el("button", { class: "btn pick" + (g.voice === v.name ? " on" : ""), title: "누르면 이 목소리로 정하고 들려줍니다",
      onclick: async (e) => {
        g.voice = v.name; store.set("gVoice", g.voice); $("#g-voice").value = g.voice; gSyncCast(); gRenderPicks();
        await gPreview(e.currentTarget);
      } }, `▶ ${n} (${GENDER_G[v.ssmlGender] || ""} · ${info ? info[2] + " · " + info[1] : ""})`);
    box.append(b);
  }
}

// 기존 파이프라인이 쓰는 "내레이션" 목소리 설정에 반영
function gSyncCast() {
  const g = state.g, fish = g.engine === "fish";
  const vid = fish ? state.fish.voice?.id : g.voice;
  state.cast[CFG.narrator] = { ...(state.cast[CFG.narrator] || {}), voice_id: vid, speed: g.speed, pitch: 0, emotion: "normal" };
  const st = $("#g-voice-state");
  st.textContent = vid ? "✓ 선택됨" : "목소리 선택 필요"; st.className = "state " + (vid ? "ok" : "warn");
  const fst = $("#f-voice-state"); if (fst) { fst.textContent = state.fish.voice?.id ? `✓ ${state.fish.voice.title}` : "목소리 선택 필요"; fst.className = "state " + (state.fish.voice?.id ? "ok" : "warn"); }
  const top = $("#g-key-state"); if (top && fish) { top.textContent = state.fish.key ? "✓ Fish Audio" : ""; top.className = "state ok"; }
}

async function gPreview(btn) {
  const g = state.g;
  if (g.engine === "fish") { if (!state.fish.key) return toast("Fish Audio API 키를 먼저 저장하세요"); if (!state.fish.voice?.id) return toast("먼저 Fish Audio 목소리를 고르세요"); }
  else if (!g.voice) return toast("먼저 목소리를 고르세요");
  btn.disabled = true; const old = btn.textContent; btn.textContent = "…";
  try {
    // 대본이 있으면 대본 앞부분(약 200자)을 읽어 줌
    let text = GTTS.sample;
    const lines = (state.scenes || []).flatMap((sc) => sc.lines.map((l) => l.text)).filter(Boolean);
    if (lines.length) { text = ""; for (const l of lines) { if (text && (text + " " + l).length > 220) break; text += (text ? " " : "") + l; } text = text.slice(0, 400); }
    // 실제 영상과 똑같이: 문장마다 따로 읽고 사이에 쉼을 넣어 이어 붙임
    const vv = { voice_id: g.engine === "fish" ? state.fish.voice.id : g.voice, speed: g.speed };
    const sents = splitSentences(text), gap = SENT_GAP[+(g.pause ?? 2)] ?? 0.6;
    const key = "gpv2:" + await sha1(JSON.stringify([sents, ttsBody("", vv, "normal", 1, "", ""), gap]));
    let rec = await idb.get(key);
    if (!rec) {
      const parts = await Promise.all(sents.map(async (t) => decodeAudio(await (await ttsRequest(ttsBody(t, vv, "normal", 1, "", ""))).arrayBuffer())));
      const gs = Math.round(gap * CFG.sampleRate), all = new Float32Array(parts.reduce((a, x) => a + x.length, 0) + gs * (parts.length - 1));
      let o = 0; parts.forEach((x, i) => { all.set(x, o); o += x.length + (i < parts.length - 1 ? gs : 0); });
      rec = { blob: wavEncode(all, CFG.sampleRate) }; await idb.put(key, rec);
    }
    const p = $("#player"); p.src = URL.createObjectURL(rec.blob); await p.play();
  } catch (e) { toast("미리 듣기 실패: " + (e.message || e), 8000); }
  finally { btn.disabled = false; btn.textContent = old; }
}

// ───────── 이번 달 사용 글자 수 (구글 무료 매달 100만 자) ─────────
// 구글은 API 키만으로 사용량을 알려주지 않으므로, 이 제작기가 구글에 보낸 글자 수를 직접 셈.
// 구글 결제 월은 미국 태평양 시간 기준 → 그 기준으로 달을 나눔.
const G_FREE = 1_000_000;
const gMonth = () => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).formatToParts(new Date()); return p.find((x) => x.type === "year").value + "-" + p.find((x) => x.type === "month").value; };
function gUsageGet() { try { const u = JSON.parse(localStorage.getItem("insaeng:gUsage") || "{}"); return u.month === gMonth() ? u : { month: gMonth(), chars: 0, reqs: 0 }; } catch { return { month: gMonth(), chars: 0, reqs: 0 }; } }
function gCountUsage(input) {
  const n = [...(input?.text || input?.markup || input?.ssml || "")].length;
  const u = gUsageGet(); u.chars += n; u.reqs += 1;
  try { localStorage.setItem("insaeng:gUsage", JSON.stringify(u)); } catch { /* 무시 */ }
  clearTimeout(gCountUsage.t); gCountUsage.t = setTimeout(gRenderUsage, 300);
}
function gRenderUsage() {
  const box = $("#g-usage"); if (!box) return;
  const u = gUsageGet(), pct = Math.min(100, u.chars / G_FREE * 100), left = Math.max(0, G_FREE - u.chars);
  const [y, m] = u.month.split("-");
  box.className = "g-usage" + (pct >= 90 ? " err" : pct >= 70 ? " warn" : "");
  box.innerHTML = "";
  box.append(
    el("div", { class: "gu-top" }, el("b", {}, `${+m}월 사용: ${u.chars.toLocaleString()}자`), el("span", {}, ` / 무료 1,000,000자 · 남은 글자 ${left.toLocaleString()}자 (영상 약 ${Math.floor(left / 25000)}편)`)),
    el("div", { class: "gu-bar" }, el("i", { style: `width:${pct.toFixed(1)}%` })),
    el("small", {}, "이 컴퓨터에서 이 제작기로 새로 만든 음성만 셉니다 (다시 재생한 음성은 무료라 안 셈). 다른 곳에서 쓴 양은 구글 클라우드 콘솔 → 결제에서 확인하세요."),
  );
}

async function initGoogle() {
  gRenderUsage();
  const g = state.g;
  g.key = await store.get("gKey", "");
  g.voice = await store.get("gVoice", "");
  g.speed = +(await store.get("gSpeed", 1.0));
  g.pause = +(await store.get("gPause", 2));
  const pz = $("#g-pause"); if (pz) { pz.value = String(g.pause); pz.onchange = () => { g.pause = +pz.value; store.set("gPause", g.pause); }; }
  if (g.key) { $("#g-key").value = g.key; $("#g-key-state").textContent = "✓ 저장됨"; $("#g-key-state").className = "state ok"; }
  $("#g-key-save").onclick = async () => {
    g.key = $("#g-key").value.trim(); await store.set("gKey", g.key);
    $("#g-key-state").textContent = g.key ? "✓ 저장됨" : ""; $("#g-key-state").className = "state ok";
    toast(g.key ? "구글 API 키를 저장했습니다" : "키를 지웠습니다");
    if (g.key) gLoadVoices(true);
  };
  $("#g-voice").onchange = (e) => { g.voice = e.target.value; store.set("gVoice", g.voice); gSyncCast(); gRenderPicks(); };
  const sp = $("#g-speed");
  sp.value = String(g.speed); if (!sp.value) { sp.value = "1"; g.speed = 1; }
  sp.onchange = () => { g.speed = +sp.value; store.set("gSpeed", g.speed); gSyncCast(); };
  $("#g-play").onclick = (e) => gPreview(e.currentTarget);
  $("#g-voices-load").onclick = () => gLoadVoices(true);
  for (const q of ["#g-f-gender", "#g-f-age", "#g-f-style"]) { const e = $(q); e.value = await store.get("gF" + q, ""); e.onchange = () => { store.set("gF" + q, e.value); gRenderVoices(); }; }
  gRenderVoices();
  gLoadVoices(false);
}
initGoogle();


// ───────── Fish Audio 음성 (선택) ─────────
// POST https://api.fish.audio/v1/tts  (Authorization: Bearer 키, 헤더 model: s2.1-pro-free 등)
state.fish = { key: "", model: "s2.1-pro-free", voice: null, proxy: "" };
const fishBase = () => (state.fish.proxy || "https://api.fish.audio").replace(/\/+$/, "");
function fishBody(text, v) {
  return { engine: "fish", model: state.fish.model, text, reference_id: v.voice_id, format: "wav", sample_rate: 24000,
    prosody: { speed: 1, volume: 0 }, latency: "normal", normalize: true,
    _speed: Math.max(0.5, Math.min(2, +v.speed || 1)) }; // 속도는 받은 뒤 제작기에서 직접 맞춤 (Fish 쪽 속도 설정이 일부 모델에서 안 먹음)
}
async function fishFetch(path, opts = {}) {
  let r;
  try {
    if (!state.fish.proxy) throw new ApiError("Fish Audio 중계 주소를 먼저 넣어 주세요 (1번 칸 → Fish Audio → 중계 주소).", false);
    r = await fetch(fishBase() + path, { ...opts, headers: { Authorization: "Bearer " + state.fish.key, ...(opts.headers || {}) } });
  } catch (e) {
    throw new ApiError("중계 주소에 연결하지 못했습니다. 주소가 맞는지, Cloudflare에서 배포(Deploy)했는지 확인하세요.", true);
  }
  if (!r.ok) {
    let msg = ""; try { const j = await r.json(); msg = j.message || j.detail || JSON.stringify(j); } catch { /* 무시 */ }
    if (r.status === 401) throw new ApiError("Fish Audio API 키가 맞지 않습니다. 키를 다시 확인해 주세요.", false);
    if (r.status === 402) throw new ApiError("Fish Audio 잔액이 부족합니다. 무료 모델(s2.1-pro-free)로 바꾸거나 충전해 주세요.", false);
    if (r.status === 429) throw new ApiError("Fish Audio 요청이 너무 많습니다. 잠시 뒤 다시 시도합니다.", true);
    throw new ApiError(`Fish Audio 오류 (${r.status}) ${msg}`, r.status >= 500);
  }
  return r;
}
async function fishRequest(body) {
  const { engine, model, _speed, ...req } = body;
  for (let i = 0; ; i++) {
    try {
      const r = await fishFetch("/v1/tts", { method: "POST", headers: { "Content-Type": "application/json", model }, body: JSON.stringify(req) });
      const blob = await r.blob();
      if (!blob.size) throw new ApiError("Fish Audio가 음성을 돌려주지 않았습니다.", true);
      if (_speed && Math.abs(_speed - 1) > 0.005) {
        try { return wavStretch(await blob.arrayBuffer(), _speed); } catch (e) { console.warn("속도 조절 실패, 원래 속도로", e); }
      }
      return new Blob([blob], { type: "audio/wav" });
    } catch (e) {
      if (!e.retry || i >= 4) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}
async function fishSearch() {
  const box = $("#f-list"), info = $("#f-info");
  if (!state.fish.key) return toast("Fish Audio API 키를 먼저 저장하세요");
  const q = $("#f-q").value.trim();
  info.textContent = "찾는 중…"; box.innerHTML = "";
  try {
    const p = new URLSearchParams({ page_size: "24", page_number: "1", sort_by: "score", language: "ko" });
    if (q) p.set("title", q);
    const j = await (await fishFetch("/model?" + p.toString())).json();
    const items = (j.items || []).filter((m) => m.type !== "svc");
    info.textContent = items.length ? `한국어 목소리 ${j.total ?? items.length}개 중 인기순 ${items.length}개` : "찾은 목소리가 없습니다. 다른 낱말로 찾아보세요.";
    for (const m of items) {
      const sample = (Array.isArray(m.samples) ? m.samples[0] : m.samples)?.audio;
      const play = el("button", { class: "btn ghost sm", type: "button", title: "견본 듣기", onclick: () => { if (!sample) return toast("견본 소리가 없는 목소리입니다"); const pl = $("#player"); pl.src = sample; pl.play().catch(() => {}); } }, "▶");
      const pick = el("button", { class: "btn sm", type: "button", onclick: () => fishPick({ id: m._id, title: m.title }) }, "선택");
      box.append(el("div", { class: "f-item" + (state.fish.voice?.id === m._id ? " on" : "") },
        m.cover_image ? el("img", { src: m.cover_image.startsWith("http") ? m.cover_image : "https://public-platform.r2.fish.audio/" + m.cover_image, alt: "" }) : el("span", { class: "f-noimg" }, "🎙"),
        el("div", { class: "f-meta" }, el("b", {}, m.title || "(이름 없음)"), el("small", {}, `${m.author?.nickname || ""} · 사용 ${(m.task_count || 0).toLocaleString()}회`)),
        play, pick));
    }
  } catch (e) { info.textContent = e.message || String(e); }
}
function fishPick(v) {
  state.fish.voice = v; store.set("fishVoice", v);
  document.querySelectorAll(".f-item").forEach((x) => x.classList.remove("on"));
  gSyncCast(); toast(`Fish Audio 목소리: ${v.title}`);
}
function setEngine(e) {
  state.g.engine = e; store.set("ttsEngine", e);
  document.querySelectorAll("[data-engine]").forEach((x) => (x.hidden = x.dataset.engine !== e));
  document.querySelectorAll('input[name="engine"]').forEach((r) => (r.checked = r.value === e));
  const usage = $("#g-usage"); if (usage) usage.hidden = e !== "google";
  gSyncCast();
}
async function initFish() {
  if (!$("#f-key")) return;
  state.fish.key = await store.get("fishKey", "");
  state.fish.model = await store.get("fishModel", "s2.1-pro-free");
  state.fish.voice = await store.get("fishVoice", null);
  if (state.fish.key) { $("#f-key").value = state.fish.key; $("#f-key-state").textContent = "✓ 저장됨"; $("#f-key-state").className = "state ok"; }
  state.fish.proxy = await store.get("fishProxy", "");
  const pState = (t, ok) => { $("#f-proxy-state").textContent = t; $("#f-proxy-state").className = "state" + (ok ? " ok" : ""); };
  if (state.fish.proxy) { $("#f-proxy").value = state.fish.proxy; pState("✓ 저장됨", true); }
  $("#f-proxy-save").onclick = async () => {
    let v = $("#f-proxy").value.trim().replace(/\/+$/, "");
    if (v && !/^https?:\/\//.test(v)) v = "https://" + v;
    state.fish.proxy = v; $("#f-proxy").value = v; await store.set("fishProxy", v);
    if (!v) return pState("", false);
    pState("확인 중…", false);
    try { const r = await fetch(v + "/"); pState(r.ok ? "✓ 연결됨" : `연결 오류 (${r.status})`, r.ok); }
    catch { pState("연결 안 됨 — 주소·배포 확인", false); }
  };
  $("#f-model").value = state.fish.model;
  $("#f-model").onchange = (e) => { state.fish.model = e.target.value; store.set("fishModel", state.fish.model); };
  $("#f-key-save").onclick = async () => {
    state.fish.key = $("#f-key").value.trim(); await store.set("fishKey", state.fish.key);
    $("#f-key-state").textContent = state.fish.key ? "✓ 저장됨" : ""; $("#f-key-state").className = "state ok";
    toast(state.fish.key ? "Fish Audio API 키를 저장했습니다" : "키를 지웠습니다"); gSyncCast();
  };
  $("#f-search").onclick = fishSearch;
  $("#f-q").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); fishSearch(); } };
  $("#f-id-use").onclick = () => {
    const raw = $("#f-id").value.trim(); const id = (raw.match(/[0-9a-f]{32}/i) || [])[0];
    if (!id) return toast("목소리 주소나 ID를 찾지 못했습니다 (fish.audio/m/… 주소를 붙여넣으세요)");
    fishPick({ id, title: "직접 넣은 목소리 " + id.slice(0, 6) });
  };
  document.querySelectorAll('input[name="engine"]').forEach((r) => (r.onchange = () => setEngine(r.value)));
  setEngine(await store.get("ttsEngine", "google"));
}
initFish();

// ───────── 목소리 높이는 그대로 두고 빠르기만 바꾸기 (WSOLA) ─────────
function wavParse(buf) {
  const dv = new DataView(buf); let p = 12, fmt = null, data = null;
  while (p + 8 <= dv.byteLength) {
    const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3)); let size = dv.getUint32(p + 4, true);
    if (id === "fmt ") fmt = { ch: dv.getUint16(p + 10, true), rate: dv.getUint32(p + 12, true), bits: dv.getUint16(p + 22, true) };
    if (id === "data") { if (size === 0 || size === 0xffffffff || p + 8 + size > dv.byteLength) size = dv.byteLength - p - 8; data = { off: p + 8, size }; break; }
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error("지원하지 않는 wav");
  const n = Math.floor(data.size / 2 / fmt.ch), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.ch; c++) s += dv.getInt16(data.off + (i * fmt.ch + c) * 2, true); out[i] = s / fmt.ch / 32768; }
  return { rate: fmt.rate, pcm: out };
}
function wavEncode(pcm, rate) {
  const b = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(b), w = (o, s) => [...s].forEach((ch, i) => dv.setUint8(o + i, ch.charCodeAt(0)));
  w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  return new Blob([b], { type: "audio/wav" });
}
function timeStretch(x, rate, speed) {
  const N = Math.round(rate * 0.04), Hs = N >> 1, tol = Math.round(rate * 0.012), Ha = Hs * speed;
  const win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const outLen = Math.ceil(x.length / speed) + N, y = new Float32Array(outLen), norm = new Float32Array(outLen);
  let prev = 0; // 직전에 쓴 구간의 시작 (입력 위치)
  for (let k = 0, o = 0; ; k++, o += Hs) {
    const center = Math.round(k * Ha); if (center + N + tol >= x.length) break;
    let best = center;
    if (k > 0) { // 직전 조각의 자연스러운 이어짐(prev+Hs)과 가장 닮은 곳을 ±tol 안에서 찾음
      const ref = prev + Hs; let bs = -Infinity;
      for (let d = -tol; d <= tol; d += 2) { const s0 = center + d; if (s0 < 0) continue; let c = 0; for (let i = 0; i < Hs; i += 2) c += x[ref + i] * x[s0 + i]; if (c > bs) { bs = c; best = s0; } }
    }
    for (let i = 0; i < N; i++) { y[o + i] += x[best + i] * win[i]; norm[o + i] += win[i]; }
    prev = best;
  }
  let end = outLen; while (end > 0 && norm[end - 1] < 1e-3) end--;
  for (let i = 0; i < end; i++) if (norm[i] > 1e-3) y[i] /= norm[i];
  return y.subarray(0, end);
}
function wavStretch(buf, speed) { const { rate, pcm } = wavParse(buf); return wavEncode(timeStretch(pcm, rate, speed), rate); }
