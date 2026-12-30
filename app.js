/* 인생이야기 영상 제작기 — 웹 버전 (GitHub Pages)
 * 타입캐스트 연결은 크롬 확장 프로그램(사이드바)이 도와줌
 * 대본(화자 태그 + 장면 번호) + 사진 → 타입캐스트 음성 → 브라우저 안에서 영상(MP4) 렌더링
 */
"use strict";

// ───────────────────────── 설정 ─────────────────────────
const PARAMS = new URLSearchParams(location.search);
const CFG = {
  host: PARAMS.get("host") || "https://api.typecast.ai",
  model: "ssfm-v30",
  lang: "kor",
  lufs: -16,
  W: 1920, H: 1080, fps: 30,
  videoBitrate: 5_000_000,
  audioBitrate: 128_000,
  sampleRate: 48000,
  zoom: 1.08,
  startPad: 0.4, endPad: 2.0,
  gapSame: 0.35, gapSpeaker: 0.55, gapScene: 0.9,
  lineMax: 24,
  subMargin: 70,
  narColor: "#FFFFFF", diaColor: "#FFE45C",
  narrator: "내레이션",
  ttsConcurrency: 4,
  previewSample: "안녕하세요. 오늘도 귀한 이야기 한 편 들려드리겠습니다.",
};
const FORCE_MEMORY_SAVE = PARAMS.get("nosave") === "1"; // 테스트용

const EMOTIONS = {
  "보통": "normal", "기본": "normal", "normal": "normal",
  "기쁨": "happy", "행복": "happy", "happy": "happy",
  "슬픔": "sad", "sad": "sad",
  "분노": "angry", "화남": "angry", "angry": "angry",
  "속삭임": "whisper", "whisper": "whisper",
  "톤업": "toneup", "toneup": "toneup", "높게": "toneup",
  "톤다운": "tonedown", "tonedown": "tonedown", "낮게": "tonedown",
  "자동": "smart", "smart": "smart",
};
const GENDER_KO = { female: "여성", male: "남성" };
const AGE_KO = { child: "어린이", teenager: "청소년", young_adult: "청년", middle_age: "중년", elder: "노년" };

// ───────────────────────── 공통 ─────────────────────────
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 라이브러리가 페이지 열 때 못 불러와졌으면(서버 일시 오류 등) 다시 불러오기 → 안 되면 예비 서버
const LIBS = {
  Mp4Muxer: ["lib/mp4-muxer.js", "https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.js", "https://unpkg.com/mp4-muxer@5.2.2/build/mp4-muxer.js"],
  JSZip: ["lib/jszip.min.js", "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js", "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"],
};
async function ensureLib(name) {
  if (typeof globalThis[name] !== "undefined") return true;
  for (const [i, url] of LIBS[name].entries()) {
    for (let k = 0; k < (i === 0 ? 2 : 1); k++) {
      await new Promise((res) => { const sc = document.createElement("script"); sc.src = i === 0 ? `${url}?r=${Date.now()}` : url; sc.onload = res; sc.onerror = res; document.head.append(sc); });
      if (typeof globalThis[name] !== "undefined") return true;
      await sleep(800);
    }
  }
  return false;
}
const clock = (t) => {
  t = Math.max(0, Math.floor(t));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};
const srtTime = (t) => {
  let ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000); ms -= h * 3600000;
  const m = Math.floor(ms / 60000); ms -= m * 60000;
  const s = Math.floor(ms / 1000); ms -= s * 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
};
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
async function sha1(str) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}
function download(name, blob) {
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// 저장소: 확장 프로그램이면 chrome.storage, 아니면 localStorage
const store = {
  async get(k, d) {
    try {
      if (globalThis.chrome?.storage?.local) { const r = await chrome.storage.local.get(k); return r[k] ?? d; }
      const v = localStorage.getItem("insaeng:" + k); return v == null ? d : JSON.parse(v);
    } catch { return d; }
  },
  async set(k, v) {
    try {
      if (globalThis.chrome?.storage?.local) return chrome.storage.local.set({ [k]: v });
      localStorage.setItem("insaeng:" + k, JSON.stringify(v));
    } catch { /* 무시 */ }
  },
};

// 확장 프로그램 연결 (타입캐스트 서버는 웹페이지에서 직접 부르면 막힐 수 있어 확장 프로그램이 대신 요청)
const bridge = {
  ready: false, version: "", seq: 0, waits: new Map(),
  init() {
    window.addEventListener("message", (e) => {
      if (e.source !== window || e.data?.src !== "insaeng-ext") return;
      const d = e.data;
      if (d.type === "hello") { this.ready = true; this.version = d.version || ""; updateExtState(); return; }
      const w = this.waits.get(d.id); if (!w) return;
      this.waits.delete(d.id); d.error ? w.rej(new Error(d.error)) : w.res(d);
    });
    if (document.documentElement.dataset.insaengExt) { this.ready = true; this.version = document.documentElement.dataset.insaengExt; }
    window.postMessage({ src: "insaeng-page", type: "ping" }, location.origin);
  },
  async waitReady(ms = 1500) {
    const t = performance.now();
    while (!this.ready && performance.now() - t < ms) await sleep(100);
    return this.ready;
  },
  fetch(url, opts) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.waits.set(id, { res, rej });
      window.postMessage({ src: "insaeng-page", type: "fetch", id, url, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body || null }, location.origin);
      setTimeout(() => { if (this.waits.has(id)) { this.waits.delete(id); rej(new Error("확장 프로그램 응답 없음")); } }, 180000);
    }).then((d) => {
      const bin = d.b64 ? Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0)) : new Uint8Array();
      return new Response(d.status === 204 ? null : bin, { status: d.status, headers: { "Content-Type": d.ctype || "application/octet-stream" } });
    });
  },
};
async function apiFetch(url, opts) {
  if (await bridge.waitReady()) return bridge.fetch(url, opts);
  try { return await fetch(url, opts); }
  catch (e) { throw new ApiError("타입캐스트에 연결하려면 크롬 확장 프로그램 ‘인생이야기 사이드바’가 필요합니다. 설치 후 이 페이지를 새로고침하세요.", true); }
}
function updateExtState() {
  const s = $("#ext-state"); if (!s) return;
  if (state.mode !== "typecast") { s.textContent = ""; return; }
  s.textContent = bridge.ready ? "✓ 확장 프로그램 연결됨" : "확장 프로그램 없음 (타입캐스트 사용 불가)";
  s.className = "ext " + (bridge.ready ? "ok" : "warn");
}

// IndexedDB: 만든 음성 저장 (다시 만들 때 크레딧 절약)
const idb = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => {
      const r = indexedDB.open("insaeng-video", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("tts");
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return this.db;
  },
  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction("tts", mode); const s = t.objectStore("tts");
      const req = fn(s); t.oncomplete = () => res(req?.result); t.onerror = () => rej(t.error);
    });
  },
  get(k) { return this.tx("readonly", (s) => s.get(k)); },
  put(k, v) { return this.tx("readwrite", (s) => s.put(v, k)); },
  clear() { return this.tx("readwrite", (s) => s.clear()); },
  count() { return this.tx("readonly", (s) => s.count()); },
};

// ───────────────────────── 상태 ─────────────────────────
const state = {
  apiKey: "",
  scenes: [], problems: [], speakers: [],
  voices: [],            // [{id, name, gender, age, uses, preview}]
  cast: {},              // 이름 → {voice_id, speed, pitch, emotion}
  images: new Map(),     // 장면번호 → File
  videos: new Map(),     // 장면번호 → [{part, file}] (영상 클립, 장면 앞부분에 순서대로 재생)
  sub: null,             // 구독·좋아요 영상 {file, mode: "full"|"key", sound: bool} — 브라우저에 계속 저장
  imageOrder: [],        // 번호 없는 파일들 (순서 배치용)
  building: false, cancel: false,
};

// ───────────────────────── 대본 읽기 ─────────────────────────
const RE_SCENE = /^\[\s*장면\s*(\d+)\s*\]\s*$/;
const RE_CHAPTER = /^\[\s*챕터\s*\]\s*(.*)$/;
const RE_TAG = /^\[([^\]]+)\]\s*(.*)$/;

function parseScript(text) {
  const scenes = []; const problems = []; const loose = []; let pendingChapter = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const s = raw.trim(); const ln = i + 1;
    if (!s || s.startsWith("#")) return;
    let m = s.match(RE_SCENE);
    if (m) { scenes.push({ num: +m[1], chapter: pendingChapter, lines: [], ln }); pendingChapter = null; return; }
    m = s.match(RE_CHAPTER);
    if (m) { pendingChapter = m[1].trim() || "챕터"; return; }
    let speaker = CFG.narrator, emotion = null, intensity = null, body = s;
    m = s.match(RE_TAG);
    if (m) {
      const parts = m[1].split("|").map((p) => p.trim());
      speaker = parts[0] || CFG.narrator;
      if (parts[1]) {
        emotion = EMOTIONS[parts[1].toLowerCase()];
        if (!emotion) { problems.push({ t: "warn", m: `${ln}번째 줄: 모르는 감정 '${parts[1]}' → 자동으로 처리` }); emotion = "smart"; }
      }
      if (parts[2]) {
        const v = parseFloat(parts[2]);
        if (isNaN(v)) problems.push({ t: "warn", m: `${ln}번째 줄: 감정 세기 '${parts[2]}' 는 숫자(0~2)여야 합니다` });
        else intensity = Math.max(0, Math.min(2, v));
      }
      body = m[2].trim();
    }
    if (!body) return;
    const line = { speaker, emotion, intensity, text: body };
    if (!scenes.length) { line.chapter = pendingChapter; pendingChapter = null; loose.push({ line, ln }); return; }
    scenes[scenes.length - 1].lines.push(line);
  });
  const seen = new Map();
  for (const sc of scenes) {
    if (seen.has(sc.num)) problems.push({ t: "warn", m: `장면 ${pad3(sc.num)} 번호가 두 번 나옵니다` });
    seen.set(sc.num, true);
    if (!sc.lines.length) problems.push({ t: "warn", m: `장면 ${pad3(sc.num)} 에 문장이 없습니다` });
  }
  if (scenes.length && loose.length) problems.push({ t: "warn", m: `${loose[0].ln}번째 줄: [장면 001] 보다 먼저 나온 문장 ${loose.length}개는 건너뜁니다` });
  return { scenes: scenes.filter((s) => s.lines.length), problems, loose: scenes.length ? [] : loose.map((x) => x.line) };
}

// 장면 표시가 없는 대본 → 사진 장수(없으면 약 35초 간격)에 맞춰 자동으로 나누기
function autoScenes(lines, n) {
  const total = lines.reduce((a, l) => a + l.text.length, 0);
  n = Math.max(1, n);
  const target = total / n;
  // 너무 긴 문단은 문장 단위로 쪼개서 고르게 나눌 수 있게
  const units = [];
  for (const l of lines) {
    if (l.text.length <= target * 1.5) { units.push(l); continue; }
    const sents = (l.text.match(/[^.?!…]+[.?!…]*["'”’」)]*\s*/g) || [l.text]).map((x) => x.trim()).filter(Boolean);
    let cur = "", first = true;
    for (const x of sents) {
      if (cur && cur.length + x.length > target) { units.push({ ...l, text: cur.trim(), chapter: first ? l.chapter : null }); first = false; cur = ""; }
      cur += x + " ";
    }
    if (cur.trim()) units.push({ ...l, text: cur.trim(), chapter: first ? l.chapter : null });
  }
  n = Math.min(n, units.length);
  const scenes = []; let acc = 0;
  for (const u of units) {
    const k = Math.min(n - 1, Math.floor(acc / (total / n) + 1e-9));
    while (scenes.length <= k) scenes.push({ num: scenes.length + 1, chapter: null, lines: [] });
    const sc = scenes[scenes.length - 1];
    if (u.chapter && !sc.chapter) sc.chapter = u.chapter;
    sc.lines.push(u); acc += u.text.length;
  }
  return scenes.filter((x) => x.lines.length).map((x, i) => ({ ...x, num: i + 1 }));
}
const photoCount = () => state.images.size + state.imageOrder.length;
const pad3 = (n) => String(n).padStart(3, "0");
const charCount = (s) => s.replace(/\s/g, "").length;

function splitLong(text, limit = 900) {
  if (text.length <= limit) return [text];
  const sents = text.match(/[^.?!…]+[.?!…]*\s*/g) || [text];
  const out = []; let cur = "";
  for (const s of sents) {
    if (cur.length + s.length > limit && cur) { out.push(cur.trim()); cur = ""; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ───────────────────────── 화면: 대본 ─────────────────────────
// ───────────────────────── 브루 음성 모드 ─────────────────────────
const VREW_RATE = 24000; // 메모리 절약용 (영상에 넣을 때 48kHz 로 늘림)
state.mode = "vrew";
state.vrew = { pcm: null, dur: 0, audioName: "", srt: null, srtName: "" };

function parseSrt(text) {
  const t = (h, m, s, ms) => +h * 3600 + +m * 60 + +s + +ms / 1000;
  const out = [];
  for (const block of text.replace(/^﻿/, "").replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").map((x) => x.trim()).filter(Boolean);
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const m = lines[ti].match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!m) continue;
    const txt = lines.slice(ti + 1).join(" ").replace(/<[^>]+>/g, "").trim();
    if (!txt) continue;
    const ms = (x) => x.padEnd(3, "0").slice(0, 3);
    out.push({ start: t(m[1], m[2], m[3], ms(m[4])), end: t(m[5], m[6], m[7], ms(m[8])), text: txt });
  }
  return out.sort((a, b) => a.start - b.start);
}

async function decodeAt(arrayBuffer, rate) {
  const ctx = new OfflineAudioContext(1, 1, rate);
  const buf = await ctx.decodeAudioData(arrayBuffer);
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / buf.numberOfChannels; }
  return out;
}

async function addVrewFiles(files) {
  for (const f of files) {
    if (/\.srt$/i.test(f.name)) {
      const cues = parseSrt(await f.text());
      if (!cues.length) { toast("자막 파일에서 자막을 찾지 못했습니다 (.srt 파일인지 확인)", 6000); continue; }
      state.vrew.srt = cues; state.vrew.srtName = f.name;
    } else if (f.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg)$/i.test(f.name)) {
      $("#vrew-audio-name").textContent = "읽는 중…";
      try {
        const pcm = await decodeAt(await f.arrayBuffer(), VREW_RATE);
        state.vrew.pcm = pcm; state.vrew.dur = pcm.length / VREW_RATE; state.vrew.audioName = f.name;
      } catch (e) { toast("음성 파일을 읽지 못했습니다: " + (e.message || e), 6000); }
    } else toast(`${f.name}: 음성 파일이나 .srt 자막 파일이 아닙니다`, 5000);
  }
  updateVrewState(); onScriptChange();
}

function updateVrewState() {
  const v = state.vrew, st = $("#vrew-state");
  $("#vrew-audio-name").textContent = v.pcm ? `${v.audioName} (${clock(v.dur)})` : "없음";
  $("#vrew-srt-name").textContent = v.srt ? `${v.srtName} (자막 ${v.srt.length}줄)` : "없음";
  if (v.pcm && v.srt) {
    const last = v.srt[v.srt.length - 1].end;
    if (Math.abs(last - v.dur) > 20) { st.textContent = "음성과 자막 길이가 다름 — 같은 프로젝트에서 내보냈는지 확인"; st.className = "state warn"; }
    else { st.textContent = "✓ 준비됨"; st.className = "state ok"; }
  } else { st.textContent = v.pcm ? "자막 파일 필요" : v.srt ? "음성 파일 필요" : ""; st.className = "state warn"; }
}

// 자막 시간에 맞춰 장면 나누기
function vrewScenes() {
  const cues = state.vrew.srt; if (!cues?.length) return [];
  const total = state.vrew.dur || cues[cues.length - 1].end + 1;
  const norm = (x) => x.replace(/[\s\p{P}\p{S}]/gu, "");
  const cl = cues.map((c) => Math.max(1, norm(c.text).length));
  const cum = []; let acc = 0; for (const l of cl) { cum.push(acc); acc += l; }
  const totC = acc;
  const cueAt = (target) => { for (let i = 0; i < cues.length; i++) if (cum[i] + cl[i] / 2 > target) return i; return cues.length - 1; };
  const { scenes: marked, loose } = parseScript($("#script").value);
  const starts = [];
  state.vrewMarked = marked.length > 0;
  if (marked.length) {
    const lens = marked.map((sc) => sc.lines.reduce((x, l) => x + norm(l.text).length, 0));
    const totS = lens.reduce((x, y) => x + y, 0) || 1; let off = 0;
    marked.forEach((sc, i) => { starts.push({ ci: cueAt(off / totS * totC), num: sc.num, chapter: sc.chapter }); off += lens[i]; });
  } else {
    const n = Math.max(1, Math.min(cues.length, photoCount() || Math.round(total / 65)));
    for (let k = 0; k < n; k++) starts.push({ ci: cueAt(k * totC / n), num: k + 1, chapter: null });
  }
  starts[0].ci = 0;
  const fixed = [];
  for (const st of starts) { if (fixed.length && st.ci <= fixed[fixed.length - 1].ci) st.ci = fixed[fixed.length - 1].ci + 1; if (st.ci < cues.length) fixed.push(st); }
  const scenes = fixed.map((st, i) => {
    const endCi = i + 1 < fixed.length ? fixed[i + 1].ci : cues.length;
    return { num: st.num, chapter: st.chapter, lines: cues.slice(st.ci, endCi).map((c) => ({ speaker: CFG.narrator, text: c.text })), start: i === 0 ? 0 : cues[st.ci].start, ci: st.ci };
  });
  scenes.forEach((sc, i) => (sc.end = i + 1 < scenes.length ? scenes[i + 1].start : total));
  // 장면 표시 없이 [챕터] 만 있는 대본 → 글자 위치로 챕터 시간 맞추기
  if (!marked.length && loose.some((l) => l.chapter)) {
    const totS = loose.reduce((x, l) => x + norm(l.text).length, 0) || 1; let off = 0;
    for (const l of loose) {
      if (l.chapter) {
        const ci = cueAt(off / totS * totC);
        let si = scenes.length - 1; while (si > 0 && scenes[si].ci > ci) si--;
        if (!scenes[si].chapter) scenes[si].chapter = l.chapter;
      }
      off += norm(l.text).length;
    }
  }
  return scenes;
}

function vrewReader(pcm) {
  // 24kHz → 48kHz (2배) 로 늘려서 꺼내기
  let pos = 0;
  return {
    async read(n) {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (pos + i) / 2, i0 = Math.floor(x), fr = x - i0;
        if (i0 >= pcm.length) break;
        const a = pcm[i0], b = i0 + 1 < pcm.length ? pcm[i0 + 1] : a;
        out[i] = a + (b - a) * fr;
      }
      pos += n; return out;
    },
  };
}

function setMode(m) {
  state.mode = ["typecast", "google"].includes(m) ? m : "vrew";
  store.set("mode", state.mode);
  document.body.classList.toggle("mode-vrew", state.mode === "vrew");
  document.body.classList.toggle("mode-typecast", state.mode === "typecast");
  document.body.classList.toggle("mode-google", state.mode === "google");
  document.querySelectorAll("[data-mode]").forEach((e) => (e.hidden = e.dataset.mode !== state.mode));
  document.querySelectorAll("input[name=mode]").forEach((r) => (r.checked = r.value === state.mode));
  let n = 0; document.querySelectorAll("main > .card").forEach((c) => { const num = c.querySelector(".num"); if (num && !c.hidden) num.textContent = ++n; });
  if (state.mode === "vrew") $("#opt-mock").checked = false;
  updateExtState();
  onScriptChange();
}

function onScriptChange() {
  const text = $("#script").value; // 대본은 저장하지 않음 (새로고침하면 비워짐)
  if (state.mode === "vrew") {
    state.problems = [];
    state.auto = false; state.speakers = [];
    state.scenes = vrewScenes();
    renderSummary(); renderGrid(); return;
  }
  let { scenes, problems, loose } = parseScript(text);
  state.auto = false;
  if (!scenes.length && loose.length) {
    const est = estimate([{ lines: loose }]).secs;
    const n = photoCount() || Math.max(1, Math.round(est / 65));
    scenes = autoScenes(loose, n); state.auto = true;
  }
  state.scenes = scenes; state.problems = problems;
  const counts = new Map();
  for (const sc of scenes) for (const l of sc.lines) {
    const who = state.single ? CFG.narrator : l.speaker;
    counts.set(who, (counts.get(who) || 0) + l.text.length);
  }
  state.speakers = [...counts.entries()].sort((a, b) => (a[0] === CFG.narrator ? -1 : b[0] === CFG.narrator ? 1 : b[1] - a[1]));
  renderSummary(); renderCast(); renderGrid();
}

function estimate(scenes) {
  let chars = 0, lines = 0, spoken = 0;
  for (const sc of scenes) for (const l of sc.lines) { chars += l.text.length; spoken += charCount(l.text); lines++; }
  return { chars, lines, secs: spoken * 0.16 + lines * 0.5 };
}

function renderSummary() {
  const box = $("#script-summary"); box.innerHTML = "";
  const st = $("#script-state");
  if (state.mode === "vrew") {
    st.textContent = ""; st.className = "state";
    if (!state.scenes.length) { box.append(el("div", { class: "msgs" }, "1번 칸에 브루 자막 파일(.srt)을 넣으면 장면이 나타납니다.")); return; }
    const k = (big, small) => el("div", { class: "k" }, el("b", {}, big), el("span", {}, small));
    const dur = state.vrew.dur || state.scenes[state.scenes.length - 1].end;
    box.append(
      k(`${state.scenes.length}개`, "장면 (= 필요한 사진 수)"),
      k(clock(dur), "영상 길이"),
      k(`약 ${Math.round(dur / state.scenes.length)}초`, "사진 한 장당"),
      k(`${state.scenes.filter((s) => s.chapter).length}개`, "챕터"),
    );
    box.append(el("div", { class: "msgs" }, state.vrewMarked
      ? "대본의 [장면] 표시 위치에 맞춰 자막 시간으로 장면을 나눴습니다."
      : photoCount() ? `사진 ${photoCount()}장에 맞춰 자막을 ${state.scenes.length}개 장면으로 고르게 나눴습니다.`
        : `약 1분마다 사진이 바뀌도록 ${state.scenes.length}개 장면으로 나눴습니다. 사진을 넣으면 사진 장수에 맞춰 다시 나눕니다.`));
    return;
  }
  if (!state.scenes.length) {
    st.textContent = $("#script").value.trim() ? "장면 번호를 찾지 못함" : ""; st.className = "state err";
    if ($("#script").value.trim()) box.append(el("div", { class: "msgs msg-err" }, "[장면 001] 같은 장면 번호 줄이 있어야 합니다. 대본 형식 보기를 눌러 확인하세요."));
    return;
  }
  const e = estimate(state.scenes);
  const chapters = state.scenes.filter((s) => s.chapter).length;
  const k = (big, small) => el("div", { class: "k" }, el("b", {}, big), el("span", {}, small));
  box.append(...[
    k(`약 ${clock(e.secs)}`, "예상 영상 길이 (±15%)"),
    k(`${e.chars.toLocaleString()}자`, state.mode === "google" ? "글자 수 (무료 매달 100만 자)" : "글자 수 ≈ 크레딧"),
    chapters ? k(`${chapters}개`, "챕터") : null,
  ].filter(Boolean));
  if (state.auto) {
    box.append(el("div", { class: "msgs" }, "사진을 넣으면 넣은 장수에 맞춰 대본을 고르게 나눠 사진이 바뀝니다."));
  }
  if (state.problems.length) {
    box.append(el("div", { class: "msgs" }, ...state.problems.slice(0, 8).map((p) => el("div", { class: p.t === "err" ? "msg-err" : "msg-warn" }, "· " + p.m))));
  }
  st.textContent = "✓ 읽기 완료"; st.className = "state ok";
}

// ───────────────────────── 타입캐스트 ─────────────────────────
class ApiError extends Error { constructor(msg, fatal) { super(msg); this.fatal = fatal; } }

async function tcFetch(path, opts = {}, tries = 6) {
  if (!state.apiKey) throw new ApiError("1번 칸에 타입캐스트 API 키를 먼저 저장하세요.", true);
  let last = "";
  for (let a = 0; a < tries; a++) {
    let r;
    try {
      r = await apiFetch(CFG.host + path, { ...opts, headers: { "X-API-KEY": state.apiKey, ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
    } catch (e) { if (e.fatal) throw e; last = "인터넷 연결 문제"; await sleep(2000 * (a + 1)); continue; }
    if (r.ok) return r;
    const body = (await r.text().catch(() => "")).slice(0, 300);
    if (r.status === 401) throw new ApiError("API 키가 잘못되었습니다. 1번 칸의 키를 확인하세요.", true);
    if (r.status === 402) throw new ApiError("타입캐스트 크레딧이 부족합니다. 요금제·사용량을 확인하세요.", true);
    if ([400, 404, 422].includes(r.status)) throw new ApiError(`타입캐스트 요청 오류 (${r.status}) ${body}`, false);
    last = `HTTP ${r.status}`;
    await sleep(2000 * (a + 1));
  }
  throw new ApiError(`타입캐스트 연결 실패 (${last}). 잠시 후 다시 시도하세요.`, false);
}

// 음성 만들기 요청 (최신 모델이 안 되는 목소리는 구형 모델로 한 번 더)
async function ttsRequest(body) {
  try {
    return await (await tcFetch("/v1/text-to-speech", { method: "POST", body: JSON.stringify(body) })).blob();
  } catch (e) {
    if (e.fatal || body.model !== "ssfm-v30") throw e;
    const b2 = { ...body, model: "ssfm-v21", prompt: { emotion_preset: ["normal", "happy", "sad", "angry"].includes(body.prompt?.emotion_preset) ? body.prompt.emotion_preset : "normal", emotion_intensity: body.prompt?.emotion_intensity ?? 1 } };
    return await (await tcFetch("/v1/text-to-speech", { method: "POST", body: JSON.stringify(b2) })).blob();
  }
}

async function loadVoices(force = false) {
  const info = $("#voices-info");
  const cached = await store.get("voices2", null);
  if (!force && cached && Date.now() - cached.at < 3 * 86400_000 && cached.list?.length) {
    state.voices = cached.list; info.textContent = `목소리 ${state.voices.length}개`; renderCast(); return;
  }
  if (!state.apiKey) { info.textContent = "API 키를 먼저 저장하세요"; return; }
  info.textContent = "불러오는 중…";
  try {
    let list;
    try {
      list = await (await tcFetch(`/v3/voices`, {}, 2)).json();
    } catch (e) {
      if (e.fatal) throw e;
      list = await (await tcFetch(`/v2/voices`, {}, 3)).json();
    }
    if (!Array.isArray(list)) list = list.voices || list.data || list.items || [];
    state.voices = list.map((v) => ({
      id: v.voice_id,
      name: typeof v.voice_name === "object" ? (v.voice_name.kor || v.voice_name.eng) : v.voice_name,
      alt: typeof v.voice_name === "object" ? (v.voice_name.eng || "") : "",
      gender: v.gender || "", age: v.age || "",
      uses: (v.use_cases || []).join(", "),
      preview: v.preview_url || "",
      models: (v.models || []).map((m) => m.version || m).filter(Boolean),
    })).filter((v) => v.id).sort((a, b) => String(a.name).localeCompare(String(b.name), "ko"));
    await store.set("voices2", { at: Date.now(), list: state.voices });
    info.textContent = `목소리 ${state.voices.length}개`;
    renderCast();
  } catch (e) {
    info.textContent = ""; toast(e.message, 6000);
  }
}

function modelFor(voiceId) {
  const v = state.voices.find((x) => x.id === voiceId);
  if (!v || !v.models?.length || v.models.includes("ssfm-v30")) return "ssfm-v30";
  return v.models.includes("ssfm-v21") ? "ssfm-v21" : v.models[0];
}
function ttsBody(text, v, emotion, intensity, prev, next, forceModel) {
  const model = forceModel || modelFor(v.voice_id);
  const body = {
    voice_id: v.voice_id, text, model, language: CFG.lang,
    output: { target_lufs: CFG.lufs, audio_pitch: +v.pitch || 0, audio_tempo: +v.speed || 1, audio_format: "wav" },
  };
  if (model !== "ssfm-v30") {
    // 구형 모델: 자동 감정·속삭임 등은 없음 → 보통/기쁨/슬픔/분노만
    const ok = ["normal", "happy", "sad", "angry"].includes(emotion) ? emotion : "normal";
    body.prompt = { emotion_preset: ok, emotion_intensity: intensity };
  } else if (emotion === "smart") {
    body.prompt = { emotion_type: "smart" };
    if (prev) body.prompt.previous_text = prev.slice(-1500);
    if (next) body.prompt.next_text = next.slice(0, 1500);
  } else {
    body.prompt = { emotion_type: "preset", emotion_preset: emotion, emotion_intensity: intensity };
  }
  return body;
}

// 오디오 → 48kHz 모노 Float32
async function decodeAudio(arrayBuffer) {
  const ctx = new OfflineAudioContext(1, 1, CFG.sampleRate);
  const buf = await ctx.decodeAudioData(arrayBuffer);
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / buf.numberOfChannels; }
  return out;
}

// ───────────────────────── 화면: 목소리 ─────────────────────────
function castDefault(name) {
  return { voice_id: "", speed: name === CFG.narrator ? 0.95 : 1.0, pitch: 0, emotion: name === CFG.narrator ? "normal" : "smart", fg: "", fa: "" };
}

function renderCast() {
  const box = $("#cast"); box.innerHTML = "";
  if (!state.speakers.length) { box.append(el("p", { class: "empty" }, "대본을 붙여넣으면 등장인물이 여기에 나타납니다.")); updateCastState(); return; }
  for (const [name, chars] of state.speakers) {
    const c = state.cast[name] || (state.cast[name] = castDefault(name));
    const row = el("div", { class: "cast-row" + (c.voice_id ? "" : " missing") });
    const fg = el("select", { class: "f", title: "성별" }, el("option", { value: "" }, "성별 전체"), ...Object.entries(GENDER_KO).map(([k, v]) => el("option", { value: k }, v)));
    const fa = el("select", { class: "f", title: "나이대" }, el("option", { value: "" }, "나이 전체"), ...Object.entries(AGE_KO).map(([k, v]) => el("option", { value: k }, v)));
    fg.value = c.fg || ""; fa.value = c.fa || "";
    const sel = el("select", { class: "voice" });
    const q = el("input", { type: "text", class: "q", placeholder: "이름 검색 (예: 소영)", title: "타입캐스트 목소리 ID(tc_…)를 붙여넣고 엔터를 눌러도 됩니다" });
    q.value = c.q || "";
    const fill = () => {
      sel.innerHTML = "";
      sel.append(el("option", { value: "" }, state.voices.length ? "— 목소리 선택 —" : "— 위의 ‘목소리 목록 불러오기’를 누르세요 —"));
      const kw = q.value.trim().toLowerCase();
      const list = state.voices.filter((v) => (!fg.value || v.gender === fg.value) && (!fa.value || v.age === fa.value)
        && (!kw || String(v.name).toLowerCase().includes(kw) || String(v.alt).toLowerCase().includes(kw) || v.id.toLowerCase() === kw));
      let found = false;
      for (const v of list) {
        const label = [v.name, GENDER_KO[v.gender], AGE_KO[v.age], v.models?.length && !v.models.includes("ssfm-v30") ? "구형 모델" : ""].filter(Boolean).join(" · ");
        sel.append(el("option", { value: v.id }, label)); if (v.id === c.voice_id) found = true;
      }
      if (c.voice_id && !found) {
        const v = state.voices.find((x) => x.id === c.voice_id);
        sel.append(el("option", { value: c.voice_id }, v ? `${v.name} (필터 밖)` : c.voice_id));
      }
      if (kw && list.length === 0 && !c.voice_id) sel.options[0].textContent = "— 검색 결과 없음 —";
      sel.value = c.voice_id || "";
      if (kw && list.length === 1 && !c.voice_id) { sel.value = list[0].id; sel.onchange?.(); }
    };
    fill();
    let qd; q.oninput = () => { clearTimeout(qd); qd = setTimeout(() => { c.q = q.value; fill(); }, 200); };
    q.onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const id = q.value.trim();
      if (/^tc_[0-9a-z]+$/i.test(id)) { c.voice_id = id; q.value = ""; c.q = ""; fill(); row.classList.remove("missing"); saveCast(); updateCastState(); toast("목소리 ID 를 직접 넣었습니다"); }
    };
    fg.onchange = () => { c.fg = fg.value; fill(); saveCast(); };
    fa.onchange = () => { c.fa = fa.value; fill(); saveCast(); };
    sel.onchange = () => { c.voice_id = sel.value; row.classList.toggle("missing", !c.voice_id); saveCast(); updateCastState(); };
    const play = el("button", { class: "btn play", title: "미리 듣기", onclick: () => previewVoice(c, play) }, "▶ 듣기");
    const SPEEDS = [[0.8, "아주 느리게"], [0.85, "느리게"], [0.9, "조금 느리게"], [0.95, "살짝 느리게"], [1.0, "보통"], [1.1, "조금 빠르게"], [1.2, "빠르게"], [1.3, "아주 빠르게"]];
    if (!SPEEDS.some(([v]) => v === +c.speed)) c.speed = 1.0;
    const speed = el("select", { title: "읽는 속도" }, ...SPEEDS.map(([v, t]) => el("option", { value: v }, `속도: ${t}`)));
    speed.value = String(c.speed); speed.onchange = () => { c.speed = +speed.value; saveCast(); };
    const emo = el("select", { title: "감정 표시가 없는 줄에 쓰는 기본 감정" });
    const fillEmo = () => {
      const isNew = modelFor(c.voice_id) === "ssfm-v30";
      const opts = isNew
        ? [["smart", "감정: 자동 (문맥 따라)"], ["normal", "감정: 보통"], ["tonedown", "감정: 차분하게"], ["toneup", "감정: 밝게"], ["sad", "감정: 슬프게"], ["happy", "감정: 기쁘게"]]
        : [["normal", "감정: 보통"], ["happy", "감정: 기쁘게"], ["sad", "감정: 슬프게"], ["angry", "감정: 화나게"]];
      emo.innerHTML = ""; for (const [v, t] of opts) emo.append(el("option", { value: v }, t));
      if (!opts.some(([v]) => v === c.emotion)) c.emotion = opts.some(([v]) => v === "normal") && name === CFG.narrator ? "normal" : opts[0][0];
      emo.value = c.emotion;
      emo.title = isNew ? "감정 표시가 없는 줄에 쓰는 기본 감정" : "구형 모델 목소리라 감정은 보통·기쁘게·슬프게·화나게만 됩니다";
    };
    fillEmo();
    emo.onchange = () => { c.emotion = emo.value; saveCast(); };
    const prevOnChange = sel.onchange;
    sel.onchange = () => { prevOnChange?.(); fillEmo(); saveCast(); };
    row.append(
      el("div", { class: "cast-name" }, el("b", {}, name), el("span", {}, `${chars.toLocaleString()}자`)),
      el("div", { class: "cast-pick" }, q, fg, fa, sel, play),
      el("div", { class: "cast-extra" }, speed, emo),
    );
    box.append(row);
  }
  updateCastState();
}
function saveCast() { store.set("cast", state.cast); }
function updateCastState() {
  const st = $("#cast-state");
  if (!state.speakers.length) { st.textContent = ""; return; }
  const miss = state.speakers.filter(([n]) => !state.cast[n]?.voice_id).length;
  st.textContent = miss ? `${miss}명 선택 필요` : "✓ 모두 선택됨"; st.className = "state " + (miss ? "warn" : "ok");
}

const speedLabel = (v) => ({ 0.8: "아주 느리게", 0.85: "느리게", 0.9: "조금 느리게", 0.95: "살짝 느리게", 1: "보통 속도", 1.1: "조금 빠르게", 1.2: "빠르게", 1.3: "아주 빠르게" }[+v] || `속도 ${v}`);
const emoLabel = (e) => ({ smart: "감정 자동", normal: "감정 보통", tonedown: "차분하게", toneup: "밝게", sad: "슬프게", happy: "기쁘게", angry: "화나게" }[e] || e);
async function previewVoice(c, btn) {
  if (!c.voice_id) return toast("먼저 목소리를 고르세요");
  const player = $("#player");
  const v = state.voices.find((x) => x.id === c.voice_id);
  btn.disabled = true; const old = btn.textContent; btn.textContent = "…";
  try {
    // 지금 고른 속도·감정 그대로 짧은 샘플을 만들어 들려줌 (같은 설정은 저장해 두고 재사용)
    let blob;
    try {
      const body = ttsBody(CFG.previewSample, c, c.emotion || "normal", 1, "", "");
      const key = "pv:" + await sha1(JSON.stringify(body));
      let rec = await idb.get(key);
      if (!rec) { rec = { blob: await ttsRequest(body) }; await idb.put(key, rec); }
      blob = rec.blob;
    } catch (e) {
      if (e.fatal || !v?.preview) throw e;
      player.src = v.preview; await player.play();
      toast("샘플을 만들지 못해 기본 미리듣기를 재생합니다 (속도·감정 미반영)", 5000); return;
    }
    player.src = URL.createObjectURL(blob); await player.play();
    toast(`지금 설정(${speedLabel(c.speed)}, ${emoLabel(c.emotion)})으로 재생 중`, 3000);
  } catch (e) { toast("미리 듣기 실패: " + (e.message || e), 8000); }
  finally { btn.disabled = false; btn.textContent = old; }
}

// ───────────────────────── 화면: 사진 ─────────────────────────
// 압축 파일(zip)로 받은 사진도 풀어서 넣기 (Flow 컬렉션 일괄 다운로드 대비)
async function unzipImages(files) {
  const out = [];
  for (const f of files) {
    if (!/\.zip$/i.test(f.name) && f.type !== "application/zip" && f.type !== "application/x-zip-compressed") { out.push(f); continue; }
    if (!(await ensureLib("JSZip"))) { toast("압축 파일을 열 수 없습니다. 압축을 푼 뒤 사진을 넣어주세요", 6000); continue; }
    toast(`${f.name} 압축 푸는 중…`, 8000);
    const zip = await JSZip.loadAsync(f);
    const entries = Object.values(zip.files).filter((z) => !z.dir && /\.(png|jpe?g|webp|mp4|webm|mov|m4v)$/i.test(z.name) && !/__MACOSX/.test(z.name));
    entries.sort((a, b) => (a.date - b.date) || a.name.localeCompare(b.name, "ko", { numeric: true }));
    for (const z of entries) {
      const blob = await z.async("blob");
      const base = z.name.split("/").pop();
      const type = /\.png$/i.test(base) ? "image/png" : /\.webp$/i.test(base) ? "image/webp" : /\.(mp4|m4v)$/i.test(base) ? "video/mp4" : /\.webm$/i.test(base) ? "video/webm" : /\.mov$/i.test(base) ? "video/quicktime" : "image/jpeg";
      out.push(new File([blob], base, { type, lastModified: z.date ? z.date.getTime() : Date.now() }));
    }
  }
  return out;
}

async function addImages(fileList) {
  const files = await unzipImages([...fileList]);
  // 영상 클립: 001-1.mp4, 001-2.mp4 처럼 장면 번호(+순서)로 이름 붙인 것
  const vids = files.filter((f) => f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name));
  let vAdded = 0, vSkipped = 0;
  for (const f of vids) {
    const m = f.name.match(/^\s*(\d{1,4})(?:\s*[-_]\s*(\d{1,2}))?(?!\d)/);
    if (!m) { vSkipped++; continue; }
    const num = +m[1], part = m[2] ? +m[2] : 0;
    const list = (state.videos.get(num) || []).filter((x) => x.part !== part);
    list.push({ part, file: f }); list.sort((a, b) => a.part - b.part);
    state.videos.set(num, list); vAdded++;
  }
  if (vSkipped) toast(`영상 ${vSkipped}개는 이름에 장면 번호가 없어 뺐습니다. 001-1.mp4 처럼 이름을 바꿔 넣어주세요`, 7000);
  const imgs = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name));
  if (!imgs.length) {
    if (vAdded) { toast(`영상 클립 ${vAdded}개 추가`); if (state.auto || state.mode === "vrew") onScriptChange(); else renderGrid(); return; }
    return toast("사진·영상 파일이 아닙니다");
  }
  // 파일 이름에서 장면 번호 읽기: 001.png / 001 (1).png / 장면_005.png / scene005.jpg / 에피소드31_장면007.png
  //  - 맨 앞 숫자 → '장면·scene·씬·컷' 뒤 숫자 → 세 자리 숫자 순서로 찾음 (날짜·긴 번호는 무시)
  const validNum = (n) => n > 0 && (state.scenes.length ? state.scenes.some((sc) => sc.num === n) : n <= 999);
  const sceneNo = (name) => {
    const base = name.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
    const tries = [/^\s*(\d{1,4})(?!\d)/, /(?:장면|scene|씬|컷)\s*[_\-#.]?\s*(\d{1,4})(?!\d)/i, /(?<!\d)(\d{3})(?!\d)/];
    for (const re of tries) { const m = base.match(re); if (m && validNum(+m[1])) return +m[1]; }
    return null;
  };
  const withNo = imgs.map((f) => ({ f, n: sceneNo(f.name) }));
  const numbered = withNo.filter((x) => x.n != null), unknown = withNo.filter((x) => x.n == null).map((x) => x.f);
  const notes = [];
  if (numbered.length >= imgs.length * 0.5) {
    // 같은 번호가 여러 장이면 가장 최근에 받은(새로 만든) 사진을 씀
    const best = new Map(); let dup = 0;
    for (const { f, n } of numbered) { const cur = best.get(n); if (cur) { dup++; if (f.lastModified >= cur.lastModified) best.set(n, f); } else best.set(n, f); }
    for (const [n, f] of best) state.images.set(n, f);
    if (dup) notes.push(`같은 번호 사진 ${dup}장은 가장 최근 것만 썼습니다`);
    // 번호를 못 읽은 사진은 비어 있는 장면에 순서대로
    if (unknown.length) {
      unknown.sort((a, b) => (a.lastModified - b.lastModified) || a.name.localeCompare(b.name, "ko", { numeric: true }));
      const empty = state.scenes.filter((sc) => !state.images.get(sc.num)).map((sc) => sc.num);
      unknown.forEach((f, i) => { if (empty[i] != null) state.images.set(empty[i], f); });
      notes.push(`번호를 못 읽은 사진 ${unknown.length}장(${unknown.slice(0, 3).map((f) => f.name).join(", ")}${unknown.length > 3 ? " …" : ""})은 빈 장면에 순서대로 넣었습니다 — 맞는지 확인하세요`);
    }
    toast(`사진 ${imgs.length}장${vAdded ? ` · 영상 ${vAdded}개` : ""} 추가 (파일 이름 번호대로)${notes.length ? "\n" + notes.join("\n") : ""}`, notes.length ? 9000 : 3500);
  } else {
    imgs.sort((a, b) => (a.lastModified - b.lastModified) || a.name.localeCompare(b.name, "ko", { numeric: true }));
    state.imageOrder.push(...imgs);
    toast(`사진 ${imgs.length}장${vAdded ? ` · 영상 ${vAdded}개` : ""} 추가 — 파일 이름에 장면 번호가 없어 다운로드한 순서대로 넣었습니다. 순서가 틀린 장면은 사진을 눌러 바꾸세요`, 8000);
  }
  if (state.auto || state.mode === "vrew") onScriptChange(); else renderGrid();
}
function imageFor(num, idx) {
  if (state.images.has(num)) return state.images.get(num);
  // 번호 없는 사진은 장면 순서대로
  return state.imageOrder[idx] || null;
}
const thumbCache = new Map();
function thumbURL(f) { if (!thumbCache.has(f)) thumbCache.set(f, URL.createObjectURL(f)); return thumbCache.get(f); }

// 장면 하나의 사진만 바꾸기 (file=null 이면 빼기 → 앞 사진이 이어짐)
const isVideoFile = (f) => f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name);
function setSceneVideo(num, file) {
  if (file) state.videos.set(num, [{ part: 1, file }]); else state.videos.delete(num);
  renderGrid();
  toast(file ? `장면 ${pad3(num)}에 영상을 넣었습니다` : `장면 ${pad3(num)} 영상을 뺐습니다`);
}
function setSceneImage(num, file) {
  if (file && isVideoFile(file)) return setSceneVideo(num, file);
  if (file && !(file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name))) return toast("사진 파일을 넣어 주세요");
  state.images.set(num, file || null);
  if (num === clipScene()) state.thumbFixed = file || null;
  state.matchUnsure?.delete(num);
  renderGrid();
  toast(file ? `장면 ${pad3(num)} 사진을 바꿨습니다` : `장면 ${pad3(num)} 사진을 뺐습니다 (앞 사진이 이어서 나옴)`);
}
function renderGrid() {
  if (state.scenes.length) {
    const first = clipScene();
    for (const [k, list] of [...state.videos]) if (k !== first && list.some((x) => x.part <= 2) && !state.scenes.some((sc) => sc.num === k)) { state.videos.delete(k); state.videos.set(first, [...(state.videos.get(first) || []), ...list].sort((a, b) => a.part - b.part)); }
  }
  drawClips?.();
  // 썸네일 칸에 넣은 사진은 항상 첫 장면에 (대본을 나중에 넣어 번호가 바뀌어도)
  if (state.thumbFixed && state.images.get(clipScene()) !== state.thumbFixed) state.images.set(clipScene(), state.thumbFixed);
  drawThumbSlot?.();
  if (state.images.get(clipScene()) !== tm.src) drawThumbMaker();
  if (typeof abRedraw === "function") abRedraw();
  const g = $("#grid"); g.innerHTML = "";
  const st = $("#img-state");
  if (!state.scenes.length) {
    g.append(el("p", { class: "empty" }, state.images.size + state.imageOrder.length ? `사진 ${state.images.size + state.imageOrder.length}장 들어옴 — 대본을 넣으면 장면별로 보여줍니다.` : "대본을 넣으면 장면별 사진 칸이 생깁니다."));
    st.textContent = ""; return;
  }
  const info = state.scenes.map((sc, i) => ({ sc, i, f: imageFor(sc.num, i), nv: state.videos.get(sc.num)?.length || 0 }));
  const missList = info.filter((x) => !x.f && (!x.nv || x.i === 0));
  const total = info.length, have = total - missList.length;
  const nVid = info.reduce((a, x) => a + x.nv, 0);

  // 사진도 프롬프트도 없으면 빈 칸을 늘어놓지 않고 인트로와 장면 1만
  const bare = !have && !state.gen?.scenes?.length;

  // 요약 막대
  const sum = el("div", { class: "img-sum" + (missList.length ? "" : " full") },
    el("b", {}, have ? `장면 ${total}개 가운데 ${have}개 채움` : `장면 ${total}개, 사진은 아직 없음`),
    nVid ? el("span", {}, `영상 ${nVid}개`) : null);
  if (have && missList.length) {
    const nums = missList.slice(0, 20).map((x) => pad3(x.sc.num)).join(", ") + (missList.length > 20 ? " …" : "");
    sum.append(el("div", { class: "miss-nums" }, `빈 장면: ${nums}`, el("small", {}, " (바로 앞 사진이 이어서 나옵니다)")));
    const only = el("label", { class: "only-miss" }, el("input", { type: "checkbox", checked: !!state.onlyMiss, onchange: (e) => { state.onlyMiss = e.target.checked; renderGrid(); } }), " 빈 장면만 보기");
    sum.append(only);
  }
  g.append(sum);

  const firstNum = clipScene();
  const list = have && missList.length && state.onlyMiss ? missList : bare ? info.slice(0, 1) : info;
  if (!(have && missList.length && state.onlyMiss)) g.append(introTile());
  for (const { sc, f, nv: allVid } of list) {
    const isFirst = sc.num === firstNum, nv = isFirst ? 0 : allVid; // 첫 장면의 영상은 인트로 칸에 보임
    const why = state.gen?.failed?.get("S" + sc.num);
    const ph = el("div", { class: "ph" }, f ? "" : nv ? "영상" : why ? "생성 실패" : "비어 있음");
    if (f) ph.style.backgroundImage = `url("${thumbURL(f)}")`;
    if (why) ph.title = why;
    const canRegen = state.gen?.scenes?.some((x) => x.num === sc.num);
    const regen = canRegen ? el("button", { class: "regen", title: "이 장면 사진 다시 만들기", onclick: (e) => { e.stopPropagation(); e.target.disabled = true; e.target.textContent = "…"; regenScene(sc.num); } }, f ? "다시" : "만들기") : null;
    const vbadge = nv ? el("span", { class: "vbadge", title: "이 장면 앞부분에 영상 클립이 먼저 나오고, 남는 시간에 사진이 나옵니다" }, `영상 ${nv}개`) : null;
    const ok = null;
    const unsure = f && state.matchUnsure?.has(sc.num) ? el("span", { class: "unsure", title: "AI가 헷갈린 장면입니다. 맞는지 확인하고, 틀리면 '바꾸기'로 고치세요" }, "확인") : null;
    // 장면마다 사진 바꾸기·빼기 (사진을 끌어다 놓아도 바뀜)
    const pick = el("input", { type: "file", accept: "image/*,video/*", hidden: true, onchange: (e) => { setSceneImage(sc.num, e.target.files[0]); } });
    const acts = el("div", { class: "tacts" },
      el("button", { class: "tbtn", type: "button", title: "이 장면 사진만 다른 사진으로", onclick: (e) => { e.stopPropagation(); pick.click(); } }, f ? "바꾸기" : "넣기"),
      f ? el("button", { class: "tbtn", type: "button", title: "이 장면 사진 빼기 (앞 사진이 이어서 나옴)", onclick: (e) => { e.stopPropagation(); setSceneImage(sc.num, null); } }, "빼기") : null,
      nv ? el("button", { class: "tbtn", type: "button", onclick: (e) => { e.stopPropagation(); setSceneVideo(sc.num, null); } }, "영상 빼기") : null);
    const tile = el("div", { class: "tile" + (f || nv ? "" : " miss") }, ph, regen, vbadge, ok, unsure, acts, pick,
      el("div", { class: "cap" }, el("b", {}, pad3(sc.num)), isFirst ? "썸네일 사진" : sc.chapter || "", el("span", { title: sc.lines[0].text }, sc.lines[0].text)));
    ph.style.cursor = "pointer"; ph.title = "누르면 이 장면 사진만 바꿉니다 (사진을 끌어다 놓아도 됨)";
    ph.onclick = () => pick.click();
    tile.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); tile.classList.add("over"); });
    tile.addEventListener("dragleave", () => tile.classList.remove("over"));
    tile.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); tile.classList.remove("over"); const file = [...e.dataTransfer.files].find((x) => isVideoFile(x) || x.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(x.name)); if (file) setSceneImage(sc.num, file); else toast("사진이나 영상 파일을 놓아 주세요"); });
    g.append(tile);
  }
  st.textContent = have ? `${have}/${total}장` : ""; st.className = "state" + (missList.length ? "" : " ok");
}
// 맨 앞 인트로 영상 칸 (장면 판의 첫 칸)
function introTile() {
  const num = clipScene(), vids = state.videos.get(num) || [], f = vids[0]?.file || null;
  const ph = el("div", { class: "ph" }, f ? "" : "비어 있음");
  if (f) { const v = el("video", { src: thumbURL(f), muted: true, playsinline: true, preload: "metadata" }); v.muted = true; v.onmouseenter = () => v.play().catch(() => {}); v.onmouseleave = () => { v.pause(); v.currentTime = 0; }; ph.append(v); }
  const take = (x) => { if (!x) return; if (!isVideoFile(x)) return toast("인트로 칸에는 영상 파일(mp4)을 넣어 주세요"); state.videos.delete(num); setClip(1, x); };
  const pick = el("input", { type: "file", accept: "video/*", hidden: true, onchange: (e) => take(e.target.files[0]) });
  const tile = el("div", { class: "tile intro" + (f ? "" : " miss") }, ph, pick,
    el("div", { class: "tacts" }, el("button", { class: "tbtn", type: "button", onclick: () => pick.click() }, f ? "바꾸기" : "넣기"),
      state.gen?.clips?.some((c) => !c.num) ? el("button", { class: "tbtn", type: "button", onclick: () => makeClip(0, state.gen.vids.has(0)) }, state.gen.vids.has(0) ? "다시" : "만들기") : null,
      f ? el("button", { class: "tbtn", type: "button", onclick: () => setSceneVideo(num, null) }, "빼기") : null),
    el("div", { class: "cap" }, el("b", {}, "인트로"), vids.length > 1 ? `영상 ${vids.length}개` : "영상", el("span", {}, f ? f.name : "맨 처음에 나옵니다")));
  tile.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); tile.classList.add("over"); });
  tile.addEventListener("dragleave", () => tile.classList.remove("over"));
  tile.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); tile.classList.remove("over"); take([...e.dataTransfer.files].find(isVideoFile) || e.dataTransfer.files[0]); });
  return tile;
}

// ───────────────────────── 맨 앞 하이라이트 영상 1·2 (첫 장면 앞부분에 순서대로) ─────────────────────────
const clipScene = () => state.scenes[0]?.num ?? 1;
function setClip(part, file) {
  const num = clipScene();
  // 첫 장면 칸만 바꿈 (다른 장면에 넣은 영상은 그대로 둠)
  const l = (state.videos.get(num) || []).filter((x) => x.part !== part);
  if (file) { l.push({ part, file }); l.sort((a, b) => a.part - b.part); }
  if (l.length) state.videos.set(num, l); else state.videos.delete(num);
  renderGrid();
}
const clipURLs = {};
function drawClips() {
  document.querySelectorAll(".clip-slot[data-part]").forEach((slot) => {
    const part = +slot.dataset.part;
    const f = (state.videos.get(clipScene()) || []).find((y) => y.part === part)?.file || null;
    slot.querySelector(".clip-name").textContent = f ? "✓ " + f.name : "끌어다 놓거나 클릭";
    slot.classList.toggle("has", !!f);
    const v = slot.querySelector("video");
    if (clipURLs[part] && (!f || clipURLs[part].f !== f)) { URL.revokeObjectURL(clipURLs[part].u); delete clipURLs[part]; v.removeAttribute("src"); }
    if (f && !clipURLs[part]) { clipURLs[part] = { f, u: URL.createObjectURL(f) }; v.src = clipURLs[part].u; }
    v.hidden = !f; slot.querySelector(".clip-del").hidden = !f;
  });
}
// ───────── 썸네일 만들기 (사진 + 위 대사 + 제목 2줄 → 1280×720 PNG) ─────────
// 글자 상자 3개(위 대사·제목 윗줄·제목 아랫줄): 자동 배치 위에 사용자가 옮기기·크기·회전·색을 덧붙임
// q = 위 대사, t = 제목(윗줄·아랫줄이 한 덩어리로 같이 움직임). 줄 색은 t1·t2 에 따로
const TM_DEF = { q: { dx: 0, dy: 0, k: 1, rot: 0, color: "#ffffff" }, t: { dx: 0, dy: 0, k: 1, rot: 0 }, t1: { color: "#39ff14" }, t2: { color: "#ffe600" } };
const tm = { bmp: null, src: null, sel: "t", boxes: {}, editing: true, L: JSON.parse(JSON.stringify(TM_DEF)),
  spans: { q: [], 1: [], 2: [], 3: [] }, // 글자 일부만 색 바꾸기: 칸별로 [{t:"회장", c:"#ff2b2b"}] (그 글자가 나오는 곳마다 그 색)
  pickSel: null };                        // 마지막으로 칸에서 드래그해 고른 글자 {src, t}
function setThumbPhoto(f) {
  if (!f) return;
  if (!(f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name))) return toast("사진 파일을 넣어 주세요");
  state.images.set(clipScene(), f); state.thumbFixed = f;
  if (state.auto) onScriptChange(); else renderGrid();
  drawThumbMaker();
}
// 글자 그리기: 검은 테두리 + 채움, 폭에 맞춰 크기 자동 축소
function tmText(ctx, text, x, y, size, color, align, maxW, font, stretch = 1) {
  if (!text) return size;
  let fs = size; ctx.font = `${font[1]} ${fs}px "${font[0]}", "Malgun Gothic", sans-serif`;
  const w = ctx.measureText(text).width;
  if (w > maxW) { fs = Math.floor(fs * maxW / w); ctx.font = `${font[1]} ${fs}px "${font[0]}", "Malgun Gothic", sans-serif`; }
  ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round"; ctx.miterLimit = 2;
  ctx.save(); ctx.translate(x, y); ctx.scale(1, stretch);
  ctx.lineWidth = Math.max(6, fs * 0.2); ctx.strokeStyle = "#000"; ctx.strokeText(text, 0, 0);
  ctx.fillStyle = color; ctx.fillText(text, 0, 0);
  ctx.restore();
  return fs;
}
// 제목 한 줄을 절반쯤에서 자연스럽게 두 줄로 (쉼표·띄어쓰기 기준, 줄바꿈이 있으면 그대로)
function splitTitle(text) {
  text = text.replace(/\s+\n/g, "\n").trim();
  if (!text) return ["", ""];
  if (text.includes("\n")) { const [a, ...b] = text.split("\n"); return [a.trim(), b.join(" ").trim()]; }
  const mid = text.length / 2;
  let best = -1, bestScore = Infinity;
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] !== " ") continue;
    const prev = text[i - 1];
    let score = Math.abs(i - mid);
    if (/[,，.!?…]/.test(prev)) score -= text.length * 0.12;          // 쉼표·마침표 뒤에서 나누면 가산점
    if (/(그런데|그러나|하지만|결국|그리고)$/.test(text.slice(0, i))) score -= text.length * 0.08; // 접속사 뒤
    if (score < bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) { const h = Math.ceil(text.length / 2); return [text.slice(0, h), text.slice(h)]; }
  return [text.slice(0, best).trim(), text.slice(best + 1).trim()];
}
// 제목을 n줄로 고르게 (쉼표·접속사 뒤 우선). n=0 이면 줄바꿈 그대로
function splitTitleN(text, n) {
  text = text.replace(/[ \t]+\n/g, "\n").trim();
  if (!text) return [];
  if (n === 0 || text.includes("\n")) return text.split("\n").map((x) => x.trim()).filter(Boolean);
  if (n <= 1) return [text];
  const sp = []; for (let i = 1; i < text.length - 1; i++) if (text[i] === " ") sp.push(i);
  if (sp.length < n - 1) return n === 2 ? splitTitle(text) : [text];
  const cuts = []; let from = 0;
  for (let k = 1; k < n; k++) {
    const target = from + (text.length - from) / (n - k + 1);
    let best = -1, bs = Infinity;
    for (const i of sp) {
      if (i <= from + 2 || cuts.includes(i)) continue;
      let sc = Math.abs(i - target);
      if (/[,，.!?…]/.test(text[i - 1])) sc -= text.length * 0.08;
      if (/(그런데|그러나|하지만|결국|그리고)$/.test(text.slice(0, i))) sc -= text.length * 0.05;
      if (sc < bs) { bs = sc; best = i; }
    }
    if (best < 0) break; cuts.push(best); from = best + 1;
  }
  const out = []; let p = 0; for (const c of cuts) { out.push(text.slice(p, c).trim()); p = c + 1; } out.push(text.slice(p).trim());
  return out.filter(Boolean);
}
const fitSize = (ctx, text, size, maxW, font) => { if (!text) return size; ctx.font = `${font[1]} ${size}px "${font[0]}", sans-serif`; const w = ctx.measureText(text).width; return w > maxW ? Math.floor(size * maxW / w) : size; };
async function drawThumbMaker(pickIdx, forSave = false) {
  const cv = $("#tm-canvas"); if (!cv) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  const f = state.images.get(clipScene()) || null;
  if (f !== tm.src) { tm.src = f; const nb = f ? await createImageBitmap(f).catch(() => null) : null; if (tm.src === f) tm.bmp = nb; }
  const drop = $("#tm-drop"); drop.classList.toggle("has", !!f); $("#tm-name").textContent = f ? "✓ " + f.name + " (영상 001 사진으로도 등록됨)" : "끌어다 놓거나 클릭 · 넣으면 영상의 001 사진으로도 등록됩니다";
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#2a2f36"; ctx.fillRect(0, 0, W, H);
  if (tm.bmp) {
    const z = +$("#tm-zoom").value / 100;
    const b = tm.bmp, s = Math.max(W / b.width, H / b.height) * z, dw = b.width * s, dh = b.height * s;
    const px = +$("#tm-posx").value / 100, py = +$("#tm-posy").value / 100;
    ctx.drawImage(b, (W - dw) * px, (H - dh) * py, dw, dh);
  } else {
    ctx.fillStyle = "rgba(255,255,255,.5)"; ctx.font = "32px sans-serif"; ctx.textAlign = "center"; ctx.fillText("썸네일 사진을 넣어 주세요", W / 2, H / 2 - 40);
  }
  if ($("#tm-shade").checked) { const g = ctx.createLinearGradient(0, H * 0.5, 0, H); g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,.55)"); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
  const font = $("#tm-font").value.split("|"); try { await document.fonts.load(`${font[1]} 60px "${font[0]}"`, "가나다"); } catch { /* 기본 */ }
  const fontCss = (px) => `${font[1]} ${px}px "${font[0]}", "Malgun Gothic", sans-serif`;
  const pi = 1; // 제목은 한 칸
  const raw = $(`#tm-title${pi}`).value;
  const q = $("#tm-quote").value.trim();
  const maxW = W - 40;
  // 실제로 칠해지는 폭 (글자 테두리·따옴표처럼 튀어나오는 부분까지)
  const ink = (text, fs) => { ctx.font = fontCss(fs); const m = ctx.measureText(text); const sw = Math.max(6, fs * 0.2);
    return { w: m.actualBoundingBoxLeft + m.actualBoundingBoxRight + sw, l: m.actualBoundingBoxLeft + sw / 2, r: m.actualBoundingBoxRight + sw / 2, a: m.actualBoundingBoxAscent + sw / 2, d: m.actualBoundingBoxDescent + sw / 2, adv: m.width }; };
  const fitInk = (text, fs, lim) => { for (let i = 0; i < 4; i++) { const w = ink(text, fs).w; if (w <= lim) break; fs = Math.floor(fs * lim / w); } return fs; };
  tm.fontCss = fontCss;
  // ① 자동 배치 (기준 위치·크기) ─ 제목 2줄은 폭에 맞춰 최대한 크게 + 세로로 늘림
  const base = {};
  const lines2 = (raw.includes("\n") ? splitTitleN(raw, 0) : splitTitle(raw)).filter(Boolean);
  if (lines2.length > 2) lines2.splice(1, lines2.length, lines2.slice(1).join(" "));
  if (lines2.length) {
    let fs = 150;
    for (const l of lines2) fs = Math.min(fs, fitInk(l, fs, maxW));
    const maxH = H * (+$("#tm-area").value), n = lines2.length, gap = 1.06;
    const sv = $("#tm-stretch").value;
    let st = sv === "fill" ? maxH / (n * fs * gap) : +sv;
    st = Math.max(1, Math.min(st, 4, maxH / (n * fs * gap)));
    if (n * fs * gap * st > maxH) fs = Math.floor(maxH / (n * gap * st));
    const lh = fs * gap * st;
    lines2.forEach((l, i) => { base[i === 0 ? "t1" : "t2"] = { text: l, fs, st, cx: W / 2, cy: H - 24 - (n - 1 - i) * lh - fs * st * 0.36 }; });
  }
  if (q) {
    const qs = fitInk(q, 62, W - 60);
    const qi = ink(q, qs);
    base.q = { text: q, fs: qs, st: 1, cx: W - 30 - qi.r, cy: 30 + qi.a };
  }
  // ② 사용자 조정(이동·크기·회전·색)을 얹어서 그리기
  tm.boxes = {}; tm.lines = [];
  // 한 줄 그리기 (지금 좌표계의 0,0 이 줄 가운데) — 글자마다 색
  const drawLine = (B, baseColor, src, tw) => {
    ctx.save(); ctx.scale(1, B.st);
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round"; ctx.miterLimit = 2;
    ctx.font = fontCss(B.fs);
    ctx.lineWidth = Math.max(6, B.fs * 0.2); ctx.strokeStyle = "#000"; ctx.strokeText(B.text, 0, 0);
    const chars = [...B.text], cols = chars.map(() => baseColor);
    for (const sp of tm.spans[src] || []) {
      const tc = [...sp.t]; if (!tc.length) continue;
      for (let i = 0; i + tc.length <= chars.length; i++) if (tc.every((ch, j) => chars[i + j] === ch)) for (let j = 0; j < tc.length; j++) cols[i + j] = sp.c;
    }
    if (cols.every((c) => c === baseColor)) { ctx.fillStyle = baseColor; ctx.fillText(B.text, 0, 0); }
    else {
      ctx.textAlign = "left"; let x = -tw / 2, run = "", rc = cols[0];
      const flush = () => { if (!run) return; ctx.fillStyle = rc; ctx.fillText(run, x, 0); x += ctx.measureText(run).width; run = ""; };
      chars.forEach((ch, i) => { if (cols[i] !== rc) { flush(); rc = cols[i]; } run += ch; }); flush();
    }
    ctx.restore();
  };
  // 제목: 두 줄을 한 덩어리로 (덩어리 가운데를 기준으로 이동·크기·회전)
  const tl = ["t1", "t2"].filter((k) => base[k]);
  if (tl.length) {
    const U = tm.L.t;
    const inks = tl.map((k) => { ctx.textBaseline = "middle"; return ink(base[k].text, base[k].fs); });
    const widths = inks.map((x) => x.adv);
    // 기본 위치에서 아래 테두리가 화면 밖으로 나가지 않게 살짝 올림
    { const lowest = Math.max(...tl.map((k, i) => base[k].cy + inks[i].d * base[k].st)); const over = lowest - (H - 16); if (over > 0) tl.forEach((k) => (base[k].cy -= over)); }
    const tops = tl.map((k, i) => base[k].cy - inks[i].a * base[k].st), bots = tl.map((k, i) => base[k].cy + inks[i].d * base[k].st);
    const gcx = W / 2, gcy = (Math.min(...tops) + Math.max(...bots)) / 2;
    const cx = gcx + U.dx, cy = gcy + U.dy, rot = U.rot * Math.PI / 180;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot); ctx.scale(U.k, U.k);
    tl.forEach((k, i) => { ctx.save(); ctx.translate(base[k].cx - gcx, base[k].cy - gcy); drawLine(base[k], tm.L[k].color, pi, widths[i]); ctx.restore(); });
    ctx.restore();
    tm.boxes.t = { cx, cy, rot, w: Math.max(...inks.map((x) => x.w)) * U.k + 8, h: (Math.max(...bots) - Math.min(...tops)) * U.k + 8 };
    tm.lines = tl.map((k, i) => ({ g: "t", key: k, src: pi, B: base[k], tw: widths[i], ox: base[k].cx - gcx, oy: base[k].cy - gcy }));
  }
  if (base.q) {
    const B = base.q, U = tm.L.q;
    ctx.textBaseline = "middle"; const qi = ink(B.text, B.fs); const tw = qi.adv;
    const cx = B.cx + U.dx, cy = B.cy + U.dy, rot = U.rot * Math.PI / 180;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot); ctx.scale(U.k, U.k); drawLine(B, U.color, "q", tw); ctx.restore();
    tm.boxes.q = { cx, cy, rot, w: qi.w * U.k + 8, h: (qi.a + qi.d) * U.k + 8 };
    tm.lines = [...(tm.lines || []).filter((x) => x.g !== "q"), { g: "q", key: "q", src: "q", B, tw, ox: 0, oy: 0 }];
  }
  // 미리보기에서 고른 글자 범위 표시 (저장할 때는 안 그림)
  if (!forSave && tm.tsel) {
    const li = tm.lines.find((x) => x.g === tm.tsel.g && x.key === tm.tsel.key);
    if (li) {
      const a = Math.min(tm.tsel.a, tm.tsel.b), b = Math.max(tm.tsel.a, tm.tsel.b), chars = [...li.B.text];
      ctx.font = fontCss(li.B.fs);
      const x0 = -li.tw / 2 + ctx.measureText(chars.slice(0, a).join("")).width, x1 = -li.tw / 2 + ctx.measureText(chars.slice(0, b).join("")).width;
      const bx = tm.boxes[li.g], k = tm.L[li.g].k;
      ctx.save(); ctx.translate(bx.cx, bx.cy); ctx.rotate(bx.rot); ctx.scale(k, k); ctx.translate(li.ox, li.oy); ctx.scale(1, li.B.st);
      ctx.fillStyle = "rgba(0,150,255,.38)"; ctx.fillRect(x0, -li.B.fs * 0.55, Math.max(4, x1 - x0), li.B.fs * 1.1);
      ctx.strokeStyle = "#00a2ff"; ctx.lineWidth = 3; ctx.strokeRect(x0, -li.B.fs * 0.55, Math.max(4, x1 - x0), li.B.fs * 1.1);
      ctx.restore();
    }
  }
  // ③ 고른 글자 상자 표시 (저장할 때는 안 그림)
  const bx = tm.boxes[tm.sel];
  if (!forSave && tm.editing && bx && !tm.tsel) {
    ctx.save(); ctx.translate(bx.cx, bx.cy); ctx.rotate(bx.rot);
    ctx.setLineDash([12, 7]); ctx.lineWidth = 3; ctx.strokeStyle = "#fff"; ctx.strokeRect(-bx.w / 2, -bx.h / 2, bx.w, bx.h);
    ctx.setLineDash([12, 7]); ctx.lineDashOffset = 9.5; ctx.strokeStyle = "#000"; ctx.lineWidth = 1.5; ctx.strokeRect(-bx.w / 2, -bx.h / 2, bx.w, bx.h);
    ctx.setLineDash([]);
    // 크기 손잡이 □ (오른쪽 아래)
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 2.5;
    ctx.fillRect(bx.w / 2 - 14, bx.h / 2 - 14, 28, 28); ctx.strokeRect(bx.w / 2 - 14, bx.h / 2 - 14, 28, 28);
    // 회전 손잡이 ○ (위쪽 가운데)
    ctx.beginPath(); ctx.moveTo(0, -bx.h / 2); ctx.lineTo(0, -bx.h / 2 - 34); ctx.strokeStyle = "#fff"; ctx.lineWidth = 3; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, -bx.h / 2 - 48, 15, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill(); ctx.strokeStyle = "#000"; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.restore();
  }
  $("#tm-state").textContent = f && raw.trim() ? "✓ 준비됨" : ""; $("#tm-state").className = "state ok";
}
function initThumbMaker() {
  const cv = $("#tm-canvas"); if (!cv) return;
  const inp = $("#tm-input"), drop = $("#tm-drop");
  inp.onchange = (e) => { setThumbPhoto(e.target.files[0]); e.target.value = ""; };
  drop.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); setThumbPhoto(e.dataTransfer.files[0]); };
  let raf = 0; const redraw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => drawThumbMaker()); };
  ["#tm-quote", "#tm-title1", "#tm-stretch", "#tm-area", "#tm-font", "#tm-shade", "#tm-posy", "#tm-posx", "#tm-zoom"].forEach((id) => { $(id).addEventListener("input", redraw); $(id).addEventListener("change", redraw); });
  for (const [id, key] of [["#tm-font", "tmFont"], ["#tm-stretch", "tmStretch3"], ["#tm-area", "tmArea2"], ["#tm-shade", "tmShade"]]) {
    const e = $(id); store.get(key, null).then((v) => { if (v != null) { if (e.type === "checkbox") e.checked = v; else e.value = v; redraw(); } });
    e.addEventListener("change", () => store.set(key, e.type === "checkbox" ? e.checked : e.value));
  }
  // ── 글자 상자 고르기 / 조절 패널 ──
  const saveL = () => store.set("tmLayers", tm.L);
  store.get("tmLayers", null).then((v) => {
    if (v) { tm.L.q = { ...TM_DEF.q, ...(v.q || {}) }; tm.L.t = { ...TM_DEF.t, ...(v.t || {}) }; for (const k of ["t1", "t2"]) tm.L[k] = { color: v[k]?.color || TM_DEF[k].color }; }
    syncPanel(); redraw();
  });
  const syncPanel = () => {
    const U = tm.L[tm.sel];
    document.querySelectorAll("#tm-seg button").forEach((b) => b.classList.toggle("on", b.dataset.l === tm.sel));
    document.querySelectorAll("#tm-colors i").forEach((i) => i.classList.toggle("on", i.dataset.c === U.color));
  };
  const select = (key) => { tm.sel = key; tm.editing = true; syncPanel(); redraw(); };
  document.querySelectorAll("#tm-seg button").forEach((b) => (b.onclick = () => select(b.dataset.l)));
  // 색: 누르거나, 누른 채 좌우로 끌면 흰색·노랑·빨강·초록으로 바뀜
  const bar = $("#tm-colors");
  const colorAt = (e) => { const r = bar.getBoundingClientRect(); const i = Math.max(0, Math.min(3, Math.floor((e.clientX - r.left) / r.width * 4))); return bar.children[i].dataset.c; };
  let cdrag = false;
  // 칸에서 글자를 드래그로 고른 상태면 → 그 글자만 색, 아니면 → 고른 줄 전체 색
  const applyColor = (c) => {
    const ps = tm.pickSel;
    if (ps && ps.t.trim()) {
      const list = (tm.spans[ps.src] = (tm.spans[ps.src] || []).filter((x) => x.t !== ps.t));
      list.push({ t: ps.t, c }); store.set("tmSpans", tm.spans);
      $("#tm-pickinfo").textContent = `"${ps.t}" 글자를 바꿨습니다`;
    } else if (tm.sel === "q") tm.L.q.color = c;
    else { tm.L.t1.color = c; tm.L.t2.color = c; } // 제목은 두 줄 같이 (일부만 바꾸려면 칸에서 글자를 골라서)
    syncPanel(); redraw();
  };
  bar.addEventListener("pointerdown", (e) => { e.preventDefault(); cdrag = true; bar.setPointerCapture(e.pointerId); applyColor(colorAt(e)); });
  bar.addEventListener("pointermove", (e) => { if (!cdrag) return; applyColor(colorAt(e)); });
  const cup = () => { if (cdrag) { cdrag = false; saveL(); } };
  bar.addEventListener("pointerup", cup); bar.addEventListener("pointercancel", cup);
  const srcOf = (el) => el.id === "tm-quote" ? "q" : +el.id.replace("tm-title", "");
  const trackSel = (el) => {
    const t = el.value.slice(el.selectionStart, el.selectionEnd);
    if (t.trim()) { tm.pickSel = { src: srcOf(el), t: t.trim() }; $("#tm-pickinfo").textContent = `고른 글자: "${t.trim()}" → 아래 색을 누르면 이 글자만 바뀝니다`; $("#tm-pickinfo").classList.add("on"); }
    else if (document.activeElement === el) { tm.pickSel = null; $("#tm-pickinfo").textContent = "제목·대사 칸에서 글자를 드래그로 고르면 그 부분만 색을 바꿀 수 있습니다"; $("#tm-pickinfo").classList.remove("on"); }
  };
  for (const id of ["#tm-quote", "#tm-title1"]) { const el = $(id); for (const ev of ["select", "mouseup", "keyup"]) el.addEventListener(ev, () => trackSel(el)); }
  store.get("tmSpans", null).then((v) => { if (v) { tm.spans = { q: [], 1: [], 2: [], 3: [], ...v }; redraw(); } });
  $("#tm-spanclear").onclick = () => { const src = tm.pickSel?.src ?? (tm.sel === "q" ? "q" : 1); tm.spans[src] = []; if (src !== "q") tm.spans[1] = []; store.set("tmSpans", tm.spans); tm.pickSel = null; $("#tm-pickinfo").classList.remove("on"); $("#tm-pickinfo").textContent = "글자별 색을 지웠습니다"; redraw(); };
  $("#tm-kreset").onclick = () => { if (tm.sel === "q") tm.L.q = { ...TM_DEF.q }; else { tm.L.t = { ...TM_DEF.t }; tm.L.t1 = { ...TM_DEF.t1 }; tm.L.t2 = { ...TM_DEF.t2 }; } syncPanel(); redraw(); saveL(); };
  $("#tm-kreset-all").onclick = () => { tm.L = JSON.parse(JSON.stringify(TM_DEF)); tm.spans = { q: [], 1: [], 2: [], 3: [] }; store.set("tmSpans", tm.spans); syncPanel(); redraw(); saveL(); };
  // ── 미리보기에서 직접: 누르면 고르기, 끌면 이동, □ 크기, ○ 회전 ──
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * cv.width, y: (e.clientY - r.top) / r.height * cv.height }; };
  const local = (bx, p) => { const dx = p.x - bx.cx, dy = p.y - bx.cy, c = Math.cos(-bx.rot), s = Math.sin(-bx.rot); return { x: dx * c - dy * s, y: dx * s + dy * c }; };
  const hit = (p) => {
    const sb = tm.boxes[tm.sel];
    if (sb) {
      const l = local(sb, p);
      if (Math.abs(l.x - sb.w / 2) <= 24 && Math.abs(l.y - sb.h / 2) <= 24) return { key: tm.sel, part: "size" };
      if (Math.hypot(l.x, l.y + sb.h / 2 + 48) <= 26) return { key: tm.sel, part: "rot" };
    }
    for (const key of ["q", "t"]) { const bx = tm.boxes[key]; if (!bx) continue; const l = local(bx, p); if (Math.abs(l.x) <= bx.w / 2 + 6 && Math.abs(l.y) <= bx.h / 2 + 6) return { key, part: "move" }; }
    return null;
  };
  // ── 글자 고르기 모드: 글자를 두 번 클릭 → 끌어서 범위 → 색 누르기 ──
  const lineAt = (p) => {
    for (const li of tm.lines || []) {
      const bx = tm.boxes[li.g]; if (!bx) continue;
      const k = tm.L[li.g].k, l = local(bx, p);
      const x = l.x / k - li.ox, y = (l.y / k - li.oy) / li.B.st;
      if (Math.abs(y) <= li.B.fs * 0.6 && Math.abs(x) <= li.tw / 2 + 10) return { li, x };
    }
    return null;
  };
  const charAt = (li, x) => {
    ctx2.font = tm.fontCss(li.B.fs); const chars = [...li.B.text]; let acc = -li.tw / 2;
    for (let i = 0; i < chars.length; i++) { const w = ctx2.measureText(chars[i]).width; if (x < acc + w / 2) return i; acc += w; }
    return chars.length;
  };
  const ctx2 = cv.getContext("2d");
  const setPick = () => {
    const ts = tm.tsel; if (!ts) return;
    const li = tm.lines.find((x) => x.g === ts.g && x.key === ts.key); if (!li) return;
    const a = Math.min(ts.a, ts.b), b = Math.max(ts.a, ts.b), t = [...li.B.text].slice(a, b).join("").trim();
    if (t) { tm.pickSel = { src: li.src, t }; $("#tm-pickinfo").textContent = `고른 글자: "${t}" → 색을 누르면 이 글자만 바뀝니다 (빈 곳 클릭하면 끝)`; $("#tm-pickinfo").classList.add("on"); }
  };
  cv.addEventListener("dblclick", (e) => {
    const r = lineAt(pos(e)); if (!r) return;
    const chars = [...r.li.B.text], i = Math.min(chars.length - 1, charAt(r.li, r.x));
    let a = i, b = i + 1; while (a > 0 && chars[a - 1] !== " ") a--; while (b < chars.length && chars[b] !== " ") b++; // 낱말 단위
    tm.tsel = { g: r.li.g, key: r.li.key, a, b }; setPick(); redraw();
  });
  let tdrag = false;
  let grab = null;
  cv.addEventListener("pointerdown", (e) => {
    const p = pos(e);
    if (tm.tsel) { // 글자 고르기 모드
      const r = lineAt(p);
      if (r) { const i = charAt(r.li, r.x); tm.tsel = { g: r.li.g, key: r.li.key, a: i, b: i }; tdrag = true; cv.setPointerCapture(e.pointerId); e.preventDefault(); redraw(); return; }
      tm.tsel = null; tm.pickSel = null; $("#tm-pickinfo").classList.remove("on"); $("#tm-pickinfo").textContent = "미리보기에서 글자를 두 번 클릭하면 글자를 골라 그 부분만 색을 바꿀 수 있습니다"; redraw(); return;
    }
    const h = hit(p);
    if (!h) { // 글자가 아닌 곳: 사진 끌어서 옮기기
      if (tm.editing) { tm.editing = false; }
      if (tm.bmp) {
        const z = +$("#tm-zoom").value / 100, b = tm.bmp, sc = Math.max(cv.width / b.width, cv.height / b.height) * z;
        grab = { photo: true, p0: p, px0: +$("#tm-posx").value, py0: +$("#tm-posy").value, roomX: b.width * sc - cv.width, roomY: b.height * sc - cv.height };
        if (grab.roomX < 2 && grab.roomY < 2) toast("사진을 옮기려면 먼저 확대하세요 (미리보기 위에서 마우스 휠, 또는 '사진 확대')", 3500);
        cv.setPointerCapture(e.pointerId); e.preventDefault();
      }
      redraw(); return;
    }
    if (h.key !== tm.sel || !tm.editing) select(h.key);
    const bx = tm.boxes[h.key], U = tm.L[h.key];
    grab = { ...h, p0: p, dx0: U.dx, dy0: U.dy, k0: U.k, rot0: U.rot, d0: Math.hypot(p.x - bx.cx, p.y - bx.cy), a0: Math.atan2(p.y - bx.cy, p.x - bx.cx), cx: bx.cx, cy: bx.cy };
    cv.setPointerCapture(e.pointerId); e.preventDefault();
  });
  cv.addEventListener("pointermove", (e) => {
    const p = pos(e);
    if (tdrag) { const r = lineAt(p); if (r && r.li.key === tm.tsel.key) { tm.tsel.b = charAt(r.li, r.x); redraw(); } return; }
    if (tm.tsel) { cv.style.cursor = lineAt(p) ? "text" : "default"; return; }
    if (!grab) { const h = hit(p); cv.style.cursor = !h ? (tm.bmp ? "grab" : "default") : h.part === "size" ? "nwse-resize" : h.part === "rot" ? "grab" : "move"; return; }
    if (grab.photo) {
      if (grab.roomX >= 2) $("#tm-posx").value = Math.max(0, Math.min(100, grab.px0 - (p.x - grab.p0.x) / grab.roomX * 100));
      if (grab.roomY >= 2) $("#tm-posy").value = Math.max(0, Math.min(100, grab.py0 - (p.y - grab.p0.y) / grab.roomY * 100));
      redraw(); return;
    }
    const U = tm.L[grab.key];
    if (grab.part === "move") { U.dx = grab.dx0 + (p.x - grab.p0.x); U.dy = grab.dy0 + (p.y - grab.p0.y); }
    else if (grab.part === "size") { U.k = Math.max(0.3, Math.min(3, grab.k0 * Math.hypot(p.x - grab.cx, p.y - grab.cy) / Math.max(1, grab.d0))); }
    else if (grab.part === "rot") { let r = grab.rot0 + (Math.atan2(p.y - grab.cy, p.x - grab.cx) - grab.a0) * 180 / Math.PI; r = ((r + 180) % 360 + 360) % 360 - 180; if (Math.abs(r) < 3) r = 0; U.rot = Math.max(-45, Math.min(45, r)); }
    syncPanel(); redraw();
  });
  const up = () => { if (tdrag) { tdrag = false; setPick(); redraw(); } if (grab) { const wasPhoto = grab.photo; grab = null; if (!wasPhoto) saveL(); } };
  // 미리보기 위에서 마우스 휠 = 사진 확대·축소
  cv.addEventListener("wheel", (e) => {
    if (!tm.bmp) return; e.preventDefault();
    const zEl = $("#tm-zoom"); zEl.value = Math.max(100, Math.min(250, +zEl.value - Math.sign(e.deltaY) * 5)); redraw();
  }, { passive: false });
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  // 저장 (점선·손잡이 없이)
  $("#tm-save").onclick = async () => {
    if (!state.images.get(clipScene())) return toast("썸네일 사진을 먼저 넣어 주세요");
    if (!$("#tm-title1").value.trim()) return toast("제목을 먼저 입력해 주세요");
    await drawThumbMaker(1, true);
    const b = await new Promise((res) => cv.toBlob(res, "image/png"));
    const d = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    download(`썸네일_${d}.png`, b);
    toast("썸네일을 저장했습니다");
    drawThumbMaker();
  };
  syncPanel();
  document.fonts?.addEventListener?.("loadingdone", () => drawThumbMaker()); // 글꼴이 늦게 도착해도 다시 그림
  document.fonts?.ready?.then(() => drawThumbMaker());
  drawThumbMaker();
}

// 썸네일(001) 사진 칸 — 이름이 001이 아니어도 첫 장면 사진으로
let thumbURLx = null;
function drawThumbSlot() {
  const slot = $("#thumb-slot"); if (!slot) return;
  const f = state.images.get(clipScene());
  slot.classList.toggle("has", !!f);
  slot.querySelector(".clip-name").textContent = f ? "✓ " + f.name : "끌어다 놓거나 클릭 · 파일 이름 상관없음";
  const img = slot.querySelector("img");
  if (thumbURLx) { URL.revokeObjectURL(thumbURLx); thumbURLx = null; }
  if (f) { thumbURLx = URL.createObjectURL(f); img.src = thumbURLx; }
  img.hidden = !f; slot.querySelector(".clip-del").hidden = !f;
}
function initThumbSlot() {
  const slot = $("#thumb-slot"); if (!slot) return;
  const inp = slot.querySelector("input"), drop = slot.querySelector(".drop");
  const take = (f) => {
    if (!f) return;
    if (!(f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name))) return toast("사진 파일을 넣어 주세요");
    state.images.set(clipScene(), f); state.thumbFixed = f;
    if (state.auto) onScriptChange(); else renderGrid();
    toast("썸네일 사진을 001로 넣었습니다");
  };
  inp.onchange = (e) => { take(e.target.files[0]); e.target.value = ""; };
  drop.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); take(e.dataTransfer.files[0]); };
  slot.querySelector(".clip-del").onclick = () => { state.images.delete(clipScene()); state.thumbFixed = null; if (state.auto) onScriptChange(); else renderGrid(); };
  drawThumbSlot();
}
function initClips() {
  initThumbSlot();
  document.querySelectorAll(".clip-slot[data-part]").forEach((slot) => {
    const part = +slot.dataset.part, inp = slot.querySelector("input"), drop = slot.querySelector(".drop");
    const take = (f) => { if (!f) return; if (!(f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name))) return toast("영상 파일(mp4)을 넣어 주세요"); setClip(part, f); };
    inp.onchange = (e) => { take(e.target.files[0]); e.target.value = ""; };
    drop.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); take(e.dataTransfer.files[0]); };
    slot.querySelector(".clip-del").onclick = () => setClip(part, null);
    const v = slot.querySelector("video");
    v.onmouseenter = () => v.play().catch(() => {}); v.onmouseleave = () => { v.pause(); v.currentTime = 0; };
  });
  const to = $("#opt-talkover"); if (to) { store.get("talkOver", false).then((v) => (to.checked = !!v)); to.onchange = () => store.set("talkOver", to.checked); }
  drawClips();
}

const SUB_VIDEO_ON = false; // 2026-11-01 구독·좋아요 영상 사용 중지 (멘트는 영상 맨 끝에만)
// ───────────────────────── 구독·좋아요 영상 (한 번 넣으면 브라우저에 계속 저장) ─────────────────────────
async function initSub() {
  const box = $("#sub-box"); if (!box) return;
  try { const r = await idb.get("subVideo"); if (r?.blob) state.sub = { file: new File([r.blob], r.name || "구독좋아요.mp4", { type: r.blob.type }), mode: r.mode || "full", sound: !!r.sound, hideSubs: r.hideSubs !== false }; } catch { /* 없음 */ }
  const save = () => state.sub && idb.put("subVideo", { blob: state.sub.file, name: state.sub.file.name, mode: state.sub.mode, sound: state.sub.sound, hideSubs: state.sub.hideSubs }).catch(() => toast("저장 공간이 부족해 다음에는 다시 넣어야 할 수 있습니다"));
  const set = (f) => {
    if (!f || !(f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name))) return toast("영상 파일(mp4)을 넣어 주세요");
    state.sub = { file: f, mode: state.sub?.mode || "full", sound: state.sub?.sound ?? false, hideSubs: state.sub?.hideSubs ?? true }; save(); draw(); toast("구독·좋아요 영상 저장됨 — 다음부터 자동으로 들어갑니다");
  };
  let url = null;
  const draw = () => {
    const has = !!state.sub;
    $("#sub-name").textContent = has ? state.sub.file.name : "없음";
    $("#sub-state").textContent = has ? "✓ 저장됨" : ""; $("#sub-state").className = "state" + (has ? " ok" : "");
    $("#sub-opts").hidden = !has; $("#sub-del").hidden = !has;
    const pv = $("#sub-preview");
    if (url) URL.revokeObjectURL(url); url = null;
    if (has) { url = URL.createObjectURL(state.sub.file); pv.src = url; pv.hidden = false; $("#sub-mode").value = state.sub.mode; $("#sub-sound").checked = state.sub.sound; $("#sub-hide").checked = state.sub.hideSubs; }
    else { pv.removeAttribute("src"); pv.hidden = true; }
  };
  $("#sub-input").onchange = (e) => { set(e.target.files[0]); e.target.value = ""; };
  const drop = $("#sub-drop");
  drop.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); set(e.dataTransfer.files[0]); };
  $("#sub-mode").onchange = (e) => { state.sub.mode = e.target.value; save(); };
  $("#sub-sound").onchange = (e) => { state.sub.sound = e.target.checked; save(); };
  $("#sub-hide").onchange = (e) => { state.sub.hideSubs = e.target.checked; save(); };
  $("#sub-del").onclick = async () => { state.sub = null; try { await idb.tx("readwrite", (s) => s.delete("subVideo")); } catch { /* 무시 */ } draw(); };
  draw();
}

// ───────────────────────── 자막 나누기 ─────────────────────────
function wrapLines(text, lineMax) {
  if (text.length <= lineMax) return [text];
  const w = text.split(" "); let best = null, bd = Infinity;
  for (let i = 1; i < w.length; i++) {
    const a = w.slice(0, i).join(" "), b = w.slice(i).join(" ");
    if (a.length <= lineMax + 2 && b.length <= lineMax + 2 && Math.abs(a.length - b.length) < bd) { best = [a, b]; bd = Math.abs(a.length - b.length); }
  }
  if (best) return best;
  const h = Math.ceil(text.length / 2); return [text.slice(0, h), text.slice(h)];
}
function splitSubtitle(text, lineMax) {
  const chunkMax = lineMax * 2;
  let sents = (text.match(/[^.?!…]+[.?!…]*["'”’」)]*\s*/g) || [text]).map((s) => s.trim()).filter(Boolean);
  if (!sents.length) sents = [text];
  const chunks = [];
  for (let s of sents) {
    while (s.length > chunkMax) {
      let cut = -1;
      for (const mark of [", ", ",", " "]) { const p = s.lastIndexOf(mark, chunkMax); if (p > chunkMax * 0.4) { cut = p + mark.length; break; } }
      if (cut < 0) cut = chunkMax;
      chunks.push(s.slice(0, cut).trim()); s = s.slice(cut).trim();
    }
    if (s) chunks.push(s);
  }
  const merged = [];
  for (const c of chunks) {
    if (merged.length && merged[merged.length - 1].length + 1 + c.length <= chunkMax && c.length <= 6) merged[merged.length - 1] += " " + c;
    else merged.push(c);
  }
  return merged.map((c) => ({ lines: wrapLines(c, lineMax), n: Math.max(1, charCount(c)) }));
}

// ───────────────────────── 제작 ─────────────────────────
function setStage(text, frac, eta) {
  $("#stage").textContent = text;
  if (frac != null) { $("#bar-fill").style.width = (frac * 100).toFixed(1) + "%"; $("#pct").textContent = Math.floor(frac * 100) + "%"; }
  $("#eta").textContent = eta || "";
}
function checkCancel() { if (state.cancel) throw new ApiError("중지했습니다.", true); }

async function build() {
  if (state.building) return;
  const mock = $("#opt-mock").checked;
  const previewOnly = $("#opt-preview").checked;
  const previewMin = Math.max(0.5, +$("#opt-preview-n").value || 1);
  const useSub = $("#opt-sub").checked, useZoom = curMotion(), subSize = +$("#opt-subsize").value;
  CFG.lineMax = lineMaxFor(subSize);
  try { await loadSubFont(); } catch { /* 기본 글꼴 */ }

  // 확인
  const vrew = state.mode === "vrew";
  if (vrew) {
    if (!state.vrew.pcm) return toast("브루 음성 파일을 먼저 넣으세요");
    if (!state.vrew.srt) return toast("브루 자막 파일(.srt)을 먼저 넣으세요");
  }
  if (!state.scenes.length) return toast("대본을 먼저 넣으세요");
  if (!mock && state.mode === "google" && state.g?.engine === "fish") {
    if (!state.fish?.key) return toast("설정에서 Fish Audio 키를 먼저 저장하세요");
    if (!state.fish.voice?.id) return toast("Fish Audio 목소리를 먼저 고르세요");
    gSyncCast();
  } else if (!mock && state.mode === "google") {
    if (!state.g?.key) return toast("설정에서 목소리 키를 먼저 저장하세요");
    if (!state.g.voice) return toast("목소리를 먼저 고르세요");
    gSyncCast();
  } else if (!mock && !vrew) {
    if (!state.apiKey) return toast("1번 칸에 API 키를 먼저 저장하세요");
    const miss = state.speakers.filter(([n]) => !state.cast[n]?.voice_id).map(([n]) => n);
    if (miss.length) return toast(`목소리를 고르지 않은 인물: ${miss.join(", ")}`, 5000);
  }
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") return toast("이 브라우저는 영상 만들기를 지원하지 않습니다. 최신 크롬을 사용하세요.", 6000);

  // 미리보기: 처음 N분 — 예상 길이로 필요한 장면만 음성을 만들고, 나중에 정확히 N분에서 자름
  let scenes = state.scenes;
  if (previewOnly) {
    let acc = 0; const pick = [];
    for (const sc of state.scenes) { pick.push(sc); acc += estimate([sc]).secs; if (acc >= previewMin * 60 * 1.25 + 5) break; }
    scenes = pick;
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const baseName = `인생이야기_${stamp}${previewOnly ? `_미리보기${previewMin}분` : ""}${mock ? "_무음테스트" : ""}`;

  // 저장 위치 (버튼을 누른 직후에 물어봐야 함)
  let writable = null, fileHandle = null;
  if (PARAMS.get("opfs") === "1") { // 테스트용: 브라우저 내부 저장소에 바로 쓰기
    fileHandle = await (await navigator.storage.getDirectory()).getFileHandle("test.mp4", { create: true });
    writable = await fileHandle.createWritable();
  } else if (!FORCE_MEMORY_SAVE && window.showSaveFilePicker) {
    try {
      fileHandle = await showSaveFilePicker({ suggestedName: baseName + ".mp4", types: [{ description: "MP4 영상", accept: { "video/mp4": [".mp4"] } }] });
      writable = await fileHandle.createWritable();
    } catch (e) {
      if (e.name === "AbortError") return toast("저장 위치를 고르지 않아 취소했습니다");
      writable = null;
    }
  }

  state.building = true; state.cancel = false;
  $("#build").disabled = true; $("#cancel").hidden = false; $("#progress").hidden = false; $("#result").hidden = true;
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* 무시 */ }
  const t0 = performance.now();
  try {
    let tl, cues, srt;
    if (vrew) {
      const end = previewOnly ? scenes[scenes.length - 1].end : state.vrew.dur;
      const pcm = state.vrew.pcm.subarray(0, Math.min(state.vrew.pcm.length, Math.round(end * VREW_RATE)));
      tl = { total: pcm.length / VREW_RATE, totalSamples: pcm.length * 2, reader: vrewReader(pcm) };
      const all = state.vrew.srt.filter((c) => c.start < tl.total).map((c) => ({ start: c.start, end: Math.min(c.end, tl.total), lines: wrapLines(c.text, CFG.lineMax), dialog: false }));
      cues = useSub ? all : []; srt = buildSrt(all);
    } else {
      // 1) 음성
      const jobs = await prepareJobs(scenes, mock);
      await makeVoices(jobs, mock);
      checkCancel();
      // 2) 시간 계산
      tl = buildTimeline(scenes, await preRollDur(scenes));
      cues = useSub ? buildCues(scenes) : [];
      if (previewOnly) {
        // 하이라이트 영상 + 낭독 N분에서 자르기
        const cap = (tl.segs[0]?.silence || 0) / CFG.sampleRate + previewMin * 60;
        if (tl.total > cap) {
          tl.total = cap; tl.totalSamples = Math.round(cap * CFG.sampleRate);
          scenes = scenes.filter((sc) => sc.start < cap); scenes.forEach((sc) => (sc.end = Math.min(sc.end, cap)));
          cues = cues.filter((c) => c.start < cap).map((c) => ({ ...c, end: Math.min(c.end, cap) }));
        }
      }
      srt = buildSrt(previewOnly ? cues : buildCues(scenes));
    }
    // 3) 렌더링
    const out = await render({ scenes, tl, cues, useZoom, subSize, writable, mock, t0 });
    // 4) 결과물
    const chapters = buildChapters(scenes);
    showResult({ baseName, out, srt, chapters, dur: tl.total, secs: (performance.now() - t0) / 1000, mock, fileHandle });
  } catch (e) {
    console.error(e);
    try { await writable?.abort(); } catch { /* 무시 */ }
    const r = $("#result"); r.hidden = false; r.className = "result err"; r.innerHTML = "";
    r.append(el("h3", {}, state.cancel ? "중지됨" : "만들지 못했습니다"), el("div", {}, e.message || String(e)),
      el("p", { class: "hint" }, "다시 누르면 이미 만든 음성은 다시 쓰고, 나머지만 이어서 만듭니다."));
  } finally {
    state.building = false; $("#build").disabled = false; $("#cancel").hidden = true;
    try { await wakeLock?.release(); } catch { /* 무시 */ }
    refreshCacheInfo();
  }
}

// 구글·Fish 음성: 문장 하나씩 따로 읽히고, 문장 사이 쉼은 제작기가 직접 넣음
// (쉼 표시를 글 속에 넣으면 구글 Chirp 목소리가 그 앞 글자를 가끔 삼킴 — '~습니다'가 '~습'으로 끊기는 문제)
const SENT_GAP = { 0: 0.12, 1: 0.35, 2: 0.6, 3: 1.0 };
function splitSentences(text) {
  const sents = (text.match(/[^.?!…]+[.?!…]*["'”’」』)]*\s*/g) || [text]).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const x of sents) {
    // 아주 짧은 문장(예: "네.")은 다음 문장과 붙여 읽음
    if (out.length && charCount(out[out.length - 1]) < 6) out[out.length - 1] += " " + x;
    else out.push(x);
  }
  if (out.length > 1 && charCount(out[out.length - 1]) < 6) out[out.length - 2] += " " + out.pop();
  return out.flatMap((x) => splitLong(x));
}

async function prepareJobs(scenes, mock) {
  const flat = []; for (const sc of scenes) for (const l of sc.lines) flat.push(l);
  const jobs = [];
  for (let i = 0; i < flat.length; i++) {
    const l = flat[i];
    const who = state.single ? CFG.narrator : l.speaker;
    const v = state.cast[who] || castDefault(who);
    const emo = l.emotion || v.emotion || "smart";
    const inten = l.intensity ?? 1;
    const pieces = state.mode === "google" ? splitSentences(l.text) : splitLong(l.text);
    l.pieces = [];
    for (let k = 0; k < pieces.length; k++) {
      let prev = k === 0 ? (flat[i - 1]?.text || "") : pieces[k - 1];
      let next = k === pieces.length - 1 ? (flat[i + 1]?.text || "") : pieces[k + 1];
      if (emo !== "smart") prev = next = "";
      const body = ttsBody(pieces[k], { ...v, voice_id: v.voice_id || "mock" }, emo, inten, prev, next);
      const job = { text: pieces[k], body, key: (mock ? "mock:" : "tts:") + await sha1(JSON.stringify(body)) };
      if (state.mode === "google" && k < pieces.length - 1) job.gapAfter = SENT_GAP[+(state.g?.pause ?? 2)] ?? 0.6;
      l.pieces.push(job); jobs.push(job);
    }
  }
  return jobs;
}

async function makeVoices(jobs, mock) {
  setStage("음성 확인 중…", 0);
  const todo = [];
  for (const j of jobs) {
    if (mock) { j.samples = Math.round(Math.max(0.8, charCount(j.text) * 0.16) * CFG.sampleRate); continue; }
    const rec = await idb.get(j.key);
    if (rec?.samples) j.samples = rec.samples; else todo.push(j);
  }
  if (!todo.length) return;
  const chars = todo.reduce((a, j) => a + j.text.length, 0);
  let done = 0, stop = false; const errors = [];
  const label = () => `음성 만드는 중 ${done}/${todo.length}줄 (약 ${chars.toLocaleString()}자${jobs.length > todo.length ? `, ${jobs.length - todo.length}줄은 저장된 음성 사용` : ""})`;
  setStage(label(), 0);
  let idx = 0;
  const worker = async () => {
    while (idx < todo.length && !state.cancel && !stop) {
      const j = todo[idx++];
      try {
        const blob = await ttsRequest(j.body);
        const pcm = await decodeAudio(await blob.arrayBuffer());
        j.samples = pcm.length;
        await idb.put(j.key, { blob, samples: pcm.length });
      } catch (e) {
        if (e.fatal) { stop = true; errors.unshift(e); return; }
        errors.push(new Error(`‘${j.text.slice(0, 20)}…’ ${e.message}`));
      }
      done++; setStage(label(), done / todo.length * 0.25);
    }
  };
  await Promise.all(Array.from({ length: CFG.ttsConcurrency }, worker));
  if (errors.length) {
    const e = errors[0];
    throw new ApiError(e.fatal ? e.message : `${errors.length}줄의 음성을 만들지 못했습니다. 다시 누르면 실패한 줄만 다시 만듭니다.\n${e.message}`, true);
  }
  checkCancel();
}

// 맨 앞 하이라이트 영상(첫 장면의 영상 1·2) 길이 합 — 이 동안은 내레이션 없이 영상만 나옴
const talkOverIntro = () => !!$("#opt-talkover")?.checked; // 첫 영상이 나오는 동안 바로 낭독 시작
async function preRollDur(scenes) {
  if (talkOverIntro()) return 0;
  const list = state.videos.get(scenes[0]?.num) || [];
  let sum = 0;
  for (const { file } of list) {
    sum += await new Promise((res) => {
      const v = document.createElement("video"); v.preload = "metadata"; v.muted = true;
      const url = URL.createObjectURL(file);
      const fin = (d) => { URL.revokeObjectURL(url); res(isFinite(d) ? d : 0); };
      v.onloadedmetadata = () => fin(v.duration); v.onerror = () => fin(0); setTimeout(() => fin(0), 15000);
      v.src = url;
    });
  }
  return sum;
}

function buildTimeline(scenes, preRoll = 0) {
  const sr = CFG.sampleRate;
  const segs = []; // {silence: n} | {job}
  let s = Math.round((CFG.startPad + preRoll) * sr); segs.push({ silence: s });
  const flat = []; scenes.forEach((sc, si) => sc.lines.forEach((l) => flat.push([si, l])));
  flat.forEach(([si, l], i) => {
    const sc = scenes[si];
    if (l === sc.lines[0]) sc.start = si === 0 ? 0 : s / sr;
    for (const p of l.pieces) {
      p.start = s / sr; p.dur = p.samples / sr; segs.push({ job: p }); s += p.samples;
      if (p.gapAfter) { const g = Math.round(p.gapAfter * sr); segs.push({ silence: g }); s += g; }
    }
    let gap;
    if (i + 1 < flat.length) {
      const [nsi, nl] = flat[i + 1];
      gap = nsi !== si ? CFG.gapScene : nl.speaker !== l.speaker ? CFG.gapSpeaker : CFG.gapSame;
      gap *= [0.8, 1, 1.4, 1.9][+(state.g?.pause ?? 2)] || 1; // 문단 사이 쉼도 '문장 사이 쉼' 설정에 맞춤
    } else gap = CFG.endPad;
    const g = Math.round(gap * sr); segs.push({ silence: g }); s += g;
  });
  const total = s / sr;
  scenes.forEach((sc, i) => (sc.end = i + 1 < scenes.length ? scenes[i + 1].start : total));
  return { segs, total, totalSamples: s };
}

function buildCues(scenes) {
  const cues = [];
  for (const sc of scenes) for (const l of sc.lines) {
    const dialog = l.speaker !== CFG.narrator;
    for (const p of l.pieces) {
      const parts = splitSubtitle(p.text, CFG.lineMax);
      const tot = parts.reduce((a, x) => a + x.n, 0);
      let t = p.start;
      for (const x of parts) { const d = p.dur * x.n / tot; cues.push({ start: t, end: t + d, lines: x.lines, dialog }); t += d; }
    }
  }
  for (let i = 0; i + 1 < cues.length; i++) { const gap = cues[i + 1].start - cues[i].end; if (gap > 0 && gap < 0.25) cues[i].end = cues[i + 1].start; }
  return cues;
}
function buildSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.lines.join("\n")}\n`).join("\n");
}
function buildChapters(scenes) {
  const ch = scenes.filter((s) => s.chapter);
  if (!ch.length) return "";
  const out = [];
  if (ch[0] !== scenes[0]) out.push("0:00 오프닝");
  for (const s of ch) out.push(`${clock(s === scenes[0] ? 0 : s.start)} ${s.chapter}`);
  return out.join("\n") + "\n";
}

// 음성 이어 붙이기 (필요한 만큼씩 꺼내 씀)
class AudioReader {
  constructor(segs, mock) { this.segs = segs; this.mock = mock; this.i = 0; this.off = 0; this.cur = null; }
  async ensure() {
    const seg = this.segs[this.i];
    if (!seg || seg.silence != null || this.mock) return;
    if (this.cur?.job !== seg.job) {
      const rec = await idb.get(seg.job.key);
      const pcm = await decodeAudio(await rec.blob.arrayBuffer());
      this.cur = { job: seg.job, pcm };
    }
  }
  async read(n) {
    const out = new Float32Array(n); let w = 0;
    while (w < n && this.i < this.segs.length) {
      const seg = this.segs[this.i];
      const len = seg.silence != null ? seg.silence : seg.job.samples;
      const take = Math.min(n - w, len - this.off);
      if (seg.silence == null && !this.mock) {
        await this.ensure();
        const src = this.cur.pcm;
        const end = Math.min(this.off + take, src.length);
        if (end > this.off) out.set(src.subarray(this.off, end), w);
      }
      w += take; this.off += take;
      if (this.off >= len) { this.i++; this.off = 0; if (seg.silence == null) this.cur = null; }
    }
    return out;
  }
}

async function pickCodecs() {
  const { W, H, fps } = CFG;
  const vCands = [
    { mux: "avc", cfg: { codec: "avc1.640028", width: W, height: H, bitrate: CFG.videoBitrate, framerate: fps, avc: { format: "avc" } } },
    { mux: "avc", cfg: { codec: "avc1.4d0028", width: W, height: H, bitrate: CFG.videoBitrate, framerate: fps, avc: { format: "avc" } } },
    { mux: "vp9", cfg: { codec: "vp09.00.40.08", width: W, height: H, bitrate: CFG.videoBitrate, framerate: fps } },
  ];
  let video = null;
  for (const c of vCands) {
    for (const hw of ["prefer-hardware", "no-preference"]) {
      const cfg = { ...c.cfg, hardwareAcceleration: hw, latencyMode: "quality" };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { video = { mux: c.mux, cfg }; break; } } catch { /* 다음 */ }
    }
    if (video) break;
  }
  const aCands = [
    { mux: "aac", cfg: { codec: "mp4a.40.2", sampleRate: CFG.sampleRate, numberOfChannels: 1, bitrate: CFG.audioBitrate } },
    { mux: "opus", cfg: { codec: "opus", sampleRate: CFG.sampleRate, numberOfChannels: 1, bitrate: CFG.audioBitrate } },
  ];
  let audio = null;
  for (const c of aCands) { try { if ((await AudioEncoder.isConfigSupported(c.cfg)).supported) { audio = c; break; } } catch { /* 다음 */ } }
  if (!video || !audio) throw new Error("이 컴퓨터의 크롬에서 영상 인코딩을 지원하지 않습니다. 크롬을 최신 버전으로 업데이트하세요.");
  return { video, audio };
}

// ───────── 사진 움직임 (확대·축소·이동) ─────────
const MOTIONS = {
  none: "움직임 없음",
  alt: "천천히 확대·축소 (번갈아)",
  in: "천천히 확대만",
  out: "천천히 축소만",
  pan: "천천히 좌우 이동",
  kb: "확대하며 옆으로 이동",
};
const curMotion = () => ({ kind: $("#opt-motion")?.value || "alt", str: +($("#opt-motion-str")?.value || CFG.zoom) });
// 사진이 바뀔 때만 움직임이 처음부터 시작. 속도는 사진이 보이는 길이와 상관없이 항상 같은 '천천히'
//  - 1분 동안 움직여야 정한 세기(예: 1.08배)에 닿는 속도. 짧게 보이는 사진은 그만큼 조금만 움직이고,
//    1분보다 길게 보이는 사진은 정한 세기를 넘지 않게 더 천천히.
const MOTION_FULL_SEC = 40; // 40초 보이는 사진이면 정한 세기까지 (더 길면 그 시간에 걸쳐 더 천천히)
function motionAt(m, p, si, dur = MOTION_FULL_SEC) {
  const amt = Math.min(1, dur / MOTION_FULL_SEC);           // 이 사진이 움직일 수 있는 양 (0~1)
  const S = 1 + (m.str - 1) * amt;                           // 이 사진의 최대 확대
  const ease = p;                                            // 일정한 속도 (끝까지 같은 빠르기)
  const dir = si % 2 === 0 ? 1 : -1;
  switch (m.kind) {
    case "none": return { z: 1, fx: 0 };
    case "in": return { z: 1 + (S - 1) * ease, fx: 0 };
    case "out": return { z: S - (S - 1) * ease, fx: 0 };
    case "pan": return { z: m.str, fx: dir * amt * (-1 + 2 * ease) };
    case "kb": return { z: 1 + (S - 1) * ease, fx: dir * ease };
    default: return si % 2 === 0 ? { z: 1 + (S - 1) * ease, fx: 0 } : { z: S - (S - 1) * ease, fx: 0 };
  }
}
function drawMoving(ctx, bmp, m, p, si, dur) {
  const { W, H } = CFG;
  const { z, fx } = motionAt(m, p, si, dur);
  const s = Math.max(W / bmp.width, H / bmp.height) * z;
  const dw = bmp.width * s, dh = bmp.height * s;
  ctx.drawImage(bmp, (W - dw) / 2 + fx * (dw - W) / 2, (H - dh) / 2, dw, dh);
}

// ───────── 화면 효과 (반딧불·꽃잎·눈·빛가루·빛 번짐) — 시간만으로 계산해서 미리보기와 실제 영상이 똑같음 ─────────
const FX = { none: "효과 없음", firefly: "반딧불 (떠다니는 빛)", dust: "빛가루 (반짝이는 먼지)", petal: "꽃잎 흩날림", leaf: "낙엽 흩날림", snow: "눈 내림", leak: "따뜻한 빛 번짐" };
const curFx = () => ({ kind: $("#opt-fx")?.value || "none", amt: +($("#opt-fx-amt")?.value || 1), vig: !!$("#opt-vig")?.checked });
const rnd = (i, k) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
let fxSprites = null;
function fxSprite() {
  if (fxSprites) return fxSprites;
  const mk = (w, h, f) => { const c = document.createElement("canvas"); c.width = w; c.height = h; f(c.getContext("2d")); return c; };
  fxSprites = {
    glow: mk(96, 96, (g) => { const r = g.createRadialGradient(48, 48, 0, 48, 48, 48); r.addColorStop(0, "rgba(255,250,200,1)"); r.addColorStop(0.18, "rgba(255,230,120,.9)"); r.addColorStop(0.5, "rgba(255,200,60,.25)"); r.addColorStop(1, "rgba(255,190,40,0)"); g.fillStyle = r; g.fillRect(0, 0, 96, 96); }),
    mote: mk(32, 32, (g) => { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.3, "rgba(255,245,220,.6)"); r.addColorStop(1, "rgba(255,240,200,0)"); g.fillStyle = r; g.fillRect(0, 0, 32, 32); }),
    petal: mk(40, 28, (g) => { const r = g.createLinearGradient(0, 0, 40, 28); r.addColorStop(0, "#ffe3ea"); r.addColorStop(1, "#f7a8bd"); g.fillStyle = r; g.beginPath(); g.moveTo(2, 14); g.bezierCurveTo(10, 0, 30, 0, 38, 12); g.bezierCurveTo(30, 26, 10, 28, 2, 14); g.fill(); }),
    leaf: mk(44, 30, (g) => { const r = g.createLinearGradient(0, 0, 44, 30); r.addColorStop(0, "#e8a03a"); r.addColorStop(1, "#b5541c"); g.fillStyle = r; g.beginPath(); g.moveTo(2, 15); g.quadraticCurveTo(22, -6, 42, 15); g.quadraticCurveTo(22, 36, 2, 15); g.fill(); g.strokeStyle = "rgba(90,40,10,.6)"; g.lineWidth = 1.5; g.beginPath(); g.moveTo(4, 15); g.lineTo(40, 15); g.stroke(); }),
    snow: mk(24, 24, (g) => { const r = g.createRadialGradient(12, 12, 0, 12, 12, 12); r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.5, "rgba(255,255,255,.7)"); r.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = r; g.fillRect(0, 0, 24, 24); }),
  };
  return fxSprites;
}
function drawFx(ctx, fx, t) {
  const { W, H } = CFG;
  if (fx.vig) {
    const r = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.72);
    r.addColorStop(0, "rgba(0,0,0,0)"); r.addColorStop(1, "rgba(0,0,0,.45)"); ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
  }
  if (fx.kind === "none") return;
  const sp = fxSprite(); const a = fx.amt;
  ctx.save();
  const wrap = (v, m) => ((v % m) + m) % m;
  if (fx.kind === "firefly") {
    ctx.globalCompositeOperation = "lighter";
    const n = Math.round(22 * a);
    for (let i = 0; i < n; i++) {
      const x = wrap(rnd(i, 1) * W + Math.sin(t * (0.15 + rnd(i, 2) * 0.25) + i) * 140 + t * (rnd(i, 3) - 0.5) * 30, W);
      const y = wrap(H * (0.25 + rnd(i, 4) * 0.7) + Math.cos(t * (0.12 + rnd(i, 5) * 0.2) + i * 2) * 90 - t * 6 * rnd(i, 6), H);
      const fl = 0.35 + 0.65 * Math.max(0, Math.sin(t * (0.8 + rnd(i, 7) * 1.6) + i * 3));
      const sz = 26 + rnd(i, 8) * 40;
      ctx.globalAlpha = fl * 0.9; ctx.drawImage(sp.glow, x - sz / 2, y - sz / 2, sz, sz);
    }
  } else if (fx.kind === "dust") {
    ctx.globalCompositeOperation = "lighter";
    const n = Math.round(70 * a);
    for (let i = 0; i < n; i++) {
      const x = wrap(rnd(i, 1) * W + t * (8 + rnd(i, 2) * 18) + Math.sin(t * 0.3 + i) * 30, W);
      const y = wrap(rnd(i, 3) * H - t * (6 + rnd(i, 4) * 14), H);
      const tw = 0.25 + 0.75 * Math.max(0, Math.sin(t * (1 + rnd(i, 5) * 2.5) + i));
      const sz = 6 + rnd(i, 6) * 16;
      ctx.globalAlpha = tw * 0.7; ctx.drawImage(sp.mote, x - sz / 2, y - sz / 2, sz, sz);
    }
  } else if (fx.kind === "petal" || fx.kind === "leaf") {
    const img = fx.kind === "petal" ? sp.petal : sp.leaf;
    const n = Math.round((fx.kind === "petal" ? 26 : 16) * a);
    for (let i = 0; i < n; i++) {
      const fall = 50 + rnd(i, 1) * 70, drift = 30 + rnd(i, 2) * 50;
      const y = wrap(rnd(i, 3) * (H + 200) + t * fall, H + 200) - 100;
      const x = wrap(rnd(i, 4) * (W + 200) + t * drift + Math.sin(t * (0.6 + rnd(i, 5)) + i) * 60, W + 200) - 100;
      const sc = 0.6 + rnd(i, 6) * 0.9, rot = t * (0.6 + rnd(i, 7) * 1.4) * (rnd(i, 8) > 0.5 ? 1 : -1) + i;
      const flip = Math.abs(Math.cos(t * (1 + rnd(i, 9)) + i)) * 0.7 + 0.3;
      ctx.globalAlpha = 0.85;
      ctx.setTransform(Math.cos(rot) * sc, Math.sin(rot) * sc * flip, -Math.sin(rot) * sc, Math.cos(rot) * sc * flip, x, y);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  } else if (fx.kind === "snow") {
    const n = Math.round(90 * a);
    for (let i = 0; i < n; i++) {
      const depth = 0.4 + rnd(i, 1) * 0.6;
      const y = wrap(rnd(i, 2) * H + t * (40 + 70 * depth), H + 40) - 20;
      const x = wrap(rnd(i, 3) * W + Math.sin(t * (0.5 + rnd(i, 4)) + i) * 25 + t * 10, W);
      const sz = 6 + 14 * depth;
      ctx.globalAlpha = 0.5 + 0.5 * depth; ctx.drawImage(sp.snow, x - sz / 2, y - sz / 2, sz, sz);
    }
  } else if (fx.kind === "leak") {
    ctx.globalCompositeOperation = "screen";
    for (let i = 0; i < 2; i++) {
      const cx = W * (0.15 + 0.7 * (0.5 + 0.5 * Math.sin(t * 0.07 + i * 2.5)));
      const cy = H * (0.2 + 0.3 * (0.5 + 0.5 * Math.cos(t * 0.05 + i * 1.7)));
      const r = ctx.createRadialGradient(cx, cy, 0, cx, cy, W * 0.45);
      const al = (0.16 + 0.1 * Math.sin(t * 0.3 + i)) * a;
      r.addColorStop(0, `rgba(255,190,110,${al})`); r.addColorStop(0.5, `rgba(255,140,80,${al * 0.45})`); r.addColorStop(1, "rgba(255,120,60,0)");
      ctx.globalAlpha = 1; ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
    }
  }
  ctx.restore();
}

// ───────── 화면 미리보기 (자막 크기·움직임 확인용 애니메이션) ─────────
let pvImg = null, pvImgSrc = null;
async function pvSample() {
  const f = state.images.get(state.scenes[0]?.num) || [...state.images.values()][0] || state.imageOrder[0] || null;
  if (f === pvImgSrc && pvImg) return pvImg;
  pvImgSrc = f;
  if (f) { try { pvImg = await createImageBitmap(f); return pvImg; } catch { /* 아래 */ } }
  // 사진이 없으면 그림 예시
  const c = new OffscreenCanvas(1920, 1080), g = c.getContext("2d");
  const sky = g.createLinearGradient(0, 0, 0, 1080); sky.addColorStop(0, "#f2c58a"); sky.addColorStop(0.55, "#d98b5f"); sky.addColorStop(1, "#5a3b2e");
  g.fillStyle = sky; g.fillRect(0, 0, 1920, 1080);
  g.fillStyle = "#fbe7b5"; g.beginPath(); g.arc(1380, 420, 110, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#6b4a3a"; g.beginPath(); g.moveTo(0, 760); g.quadraticCurveTo(480, 560, 980, 720); g.quadraticCurveTo(1450, 860, 1920, 640); g.lineTo(1920, 1080); g.lineTo(0, 1080); g.fill();
  // 기와집
  g.fillStyle = "#2f2a2a"; g.beginPath(); g.moveTo(520, 640); g.quadraticCurveTo(760, 560, 1000, 640); g.lineTo(940, 600); g.quadraticCurveTo(760, 530, 580, 600); g.fill();
  g.fillStyle = "#e9dcc4"; g.fillRect(600, 640, 340, 160); g.fillStyle = "#7a5236"; g.fillRect(730, 690, 80, 110);
  g.fillStyle = "rgba(255,255,255,.85)"; g.font = "bold 44px sans-serif"; g.textAlign = "left"; g.fillText("사진 예시 (사진을 넣으면 첫 사진으로 바뀝니다)", 60, 90);
  pvImg = c.transferToImageBitmap(); return pvImg;
}
function pvText() {
  const l = state.scenes[0]?.lines?.find((x) => x.text && x.text.length > 12)?.text;
  const t = l || "올해 예순여덟 살의 최순자, 읍내에서 제일 큰 기와집의 안주인이었습니다. 마을 사람 누구도 그녀 앞에서는 고개를 들지 못했습니다.";
  return t;
}
function initPreview() {
  const cv = $("#look"); if (!cv) return;
  const ctx = cv.getContext("2d"); ctx.imageSmoothingQuality = "high";
  loadSubFont();
  const CYCLE = 5; let on = false, t0 = performance.now(), raf = 0;
  // 하이라이트 영상(영상 1·2)이 있으면 미리보기도 영상 1 → 영상 2 → 사진 순서로
  const pvVids = new Map(); // File → {el, url}
  const clipList = () => {
    const first = state.scenes[0]?.num ?? 1;
    const list = state.videos.get(first) || [...state.videos.values()][0] || [];
    return list.map((x) => x.file);
  };
  const vidFor = (f) => {
    if (!pvVids.has(f)) {
      const el = document.createElement("video"); el.muted = !pvSound; el.playsInline = true; el.preload = "auto";
      el.volume = Math.min(1, (+$("#opt-clipvol").value) / 100);
      const url = URL.createObjectURL(f); el.src = url; pvVids.set(f, { el, url });
    }
    return pvVids.get(f).el;
  };
  let seg = -1, segStart = 0, lastKey = "";
  // 소리 켜기 (브라우저는 버튼을 눌러야 소리 재생을 허락함)
  var pvSound = false;
  const sbtn = $("#look-sound");
  const applyVol = () => { for (const v of pvVids.values()) { v.el.muted = !pvSound; v.el.volume = Math.min(1, (+$("#opt-clipvol").value) / 100); } $("#opt-clipvol-val").textContent = $("#opt-clipvol").value + "%"; };
  sbtn.onclick = () => { pvSound = !pvSound; sbtn.textContent = pvSound ? "🔊 소리 끄기" : "🔈 소리 켜고 보기"; applyVol(); seg = -1; t0 = performance.now(); };
  $("#opt-clipvol").addEventListener("input", () => { applyVol(); store.set("clipVol", $("#opt-clipvol").value); });
  store.get("clipVol", "100").then((v) => { $("#opt-clipvol").value = v; applyVol(); });
  const frame = async (now) => {
    if (!on) return;
    const clips = clipList();
    const key = clips.map((f) => f.name + f.size).join("|");
    if (key !== lastKey) { lastKey = key; seg = -1; for (const [f, v] of pvVids) if (!clips.includes(f)) { v.el.pause(); URL.revokeObjectURL(v.url); pvVids.delete(f); } }
    const nSeg = clips.length + 2; // 영상들 + 사진 2장
    const segDur = (k) => (k < clips.length ? (vidFor(clips[k]).duration || 8) : CYCLE);
    if (seg < 0) { seg = 0; segStart = now; if (clips.length) { const v = vidFor(clips[0]); v.currentTime = 0; v.play().catch(() => {}); } }
    while ((now - segStart) / 1000 >= segDur(seg)) {
      segStart += segDur(seg) * 1000; seg = (seg + 1) % nSeg;
      if (seg < clips.length) { const v = vidFor(clips[seg]); v.currentTime = 0; v.play().catch(() => {}); }
    }
    const t = Math.max(0, (now - t0) / 1000), ts = Math.max(0, (now - segStart) / 1000);
    ctx.fillStyle = "#101418"; ctx.fillRect(0, 0, CFG.W, CFG.H);
    let capNote = "";
    if (seg < clips.length) {
      const v = vidFor(clips[seg]);
      if (v.readyState >= 2) { const s = Math.max(CFG.W / v.videoWidth, CFG.H / v.videoHeight), dw = v.videoWidth * s, dh = v.videoHeight * s; ctx.drawImage(v, (CFG.W - dw) / 2, (CFG.H - dh) / 2, dw, dh); }
      capNote = `인트로 영상 재생 중 · `;
    } else {
      const img = await pvSample();
      const si = seg - clips.length, p = Math.min(1, ts / CYCLE);
      drawMoving(ctx, img, curMotion(), p, si);
      drawFx(ctx, curFx(), t);
      if (clips.length) capNote = "영상이 끝나고 사진 · ";
    }
    if ($("#opt-sub").checked && seg >= clips.length) {
      const size = +$("#opt-subsize").value;
      const parts = splitSubtitle(pvText(), lineMaxFor(size));
      const part = parts[Math.floor(t / 2.5) % parts.length] || parts[0];
      if (part) drawSubtitle(ctx, { lines: part.lines, dialog: false }, size);
    }
    $("#look-cap").textContent = `${capNote}${MOTIONS[curMotion().kind]} · ${FX[curFx().kind]} · 자막 ${$("#opt-font").selectedOptions[0].text} ${$("#opt-subsize").value}pt`;
    raf = requestAnimationFrame(frame);
  };
  const start = () => { if (!on) { on = true; t0 = performance.now(); seg = -1; raf = requestAnimationFrame(frame); } };
  const stop = () => { on = false; cancelAnimationFrame(raf); for (const v of pvVids.values()) v.el.pause(); };
  new IntersectionObserver((es) => (es[0].isIntersecting ? start() : stop())).observe(cv);
  // 설정 저장
  const keep = (id, key) => { const e = $(id); e.addEventListener("input", () => { store.set(key, e.value); if (id === "#opt-motion") { t0 = performance.now(); seg = -1; } }); };
  keep("#opt-subsize", "subSize"); keep("#opt-motion", "motion"); keep("#opt-motion-str", "motionStr2"); keep("#opt-font", "subFont");
  keep("#opt-fx", "fx"); keep("#opt-fx-amt", "fxAmt");
  $("#opt-vig").addEventListener("change", () => store.set("vig", $("#opt-vig").checked));
  (async () => { $("#opt-fx").value = await store.get("fx", "none"); $("#opt-fx-amt").value = await store.get("fxAmt", "1"); $("#opt-vig").checked = await store.get("vig", false); })();
  $("#opt-font").addEventListener("input", loadSubFont);
  const out = $("#opt-subsize-val"); const sync = () => (out.textContent = $("#opt-subsize").value + "pt");
  $("#opt-subsize").addEventListener("input", sync);
  $("#subsize-minus").onclick = () => { const e = $("#opt-subsize"); e.value = +e.value - 2; e.dispatchEvent(new Event("input")); };
  $("#subsize-plus").onclick = () => { const e = $("#opt-subsize"); e.value = +e.value + 2; e.dispatchEvent(new Event("input")); };
  (async () => {
    $("#opt-subsize").value = await store.get("subSize", 86); $("#opt-motion").value = await store.get("motion", "alt");
    { let v = String(await store.get("motionStr2", "1.2")); if (v === "1.18") v = "1.2"; const e = $("#opt-motion-str"); e.value = [...e.options].some((o) => o.value === v) ? v : "1.2"; }
    const sf = await store.get("subFont", "Jua|400"); if ([...$("#opt-font").options].some((o) => o.value === sf)) $("#opt-font").value = sf;
    loadSubFont(); sync();
  })();
}

// 사진 불러오기 (화면을 덮는 크기로 미리 줄여서 메모리 절약)
async function loadBitmap(file, zoom) {
  if (!file) return null;
  let bmp = await createImageBitmap(file);
  const s = Math.max(CFG.W / bmp.width, CFG.H / bmp.height) * zoom;
  const tw = Math.ceil(bmp.width * s), th = Math.ceil(bmp.height * s);
  if (tw < bmp.width * 0.9) {
    const small = await createImageBitmap(bmp, { resizeWidth: tw, resizeHeight: th, resizeQuality: "high" });
    bmp.close(); bmp = small;
  }
  return bmp;
}

// 자막·썸네일 글꼴 목록 (값 = "글꼴이름|굵기")
const FONTS = [["인기·굵은 글꼴", [["Jalnan|400", "여기어때 잘난체 (썸네일 인기)"], ["BMHannaPro|400", "배민 한나체 Pro (썸네일 인기)"], ["Cafe24Ssurround|400", "카페24 써라운드 (굵고 둥글게)"], ["GangwonPower|400", "강원교육 튼튼 (아주 굵게)"], ["ONEMobilePOP|400", "원스토어 모바일POP (통통하게)"], ["NanumSquareEB|400", "나눔스퀘어 ExtraBold (깔끔하게)"], ["NanumSquareRoundEB|400", "나눔스퀘어라운드 ExtraBold"], ["LINESeedKR|400", "LINE Seed Bold (세련되게)"], ["PayboocBold|400", "페이북 Bold"], ["Jua|400", "주아 (둥글고 굵게)"], ["Do Hyeon|400", "도현 (각지고 또렷하게)"], ["Black Han Sans|400", "검은고딕 (아주 굵게)"], ["Bagel Fat One|400", "베이글 (아주 통통하게)"], ["Gasoek One|400", "가석 (꽉 찬 굵기)"]]], ["고딕 (깔끔)", [["Noto Sans KR|900", "본고딕 Black"], ["Noto Sans KR|700", "본고딕 Bold"], ["Gothic A1|800", "고딕 A1 ExtraBold"], ["Nanum Gothic|800", "나눔고딕 ExtraBold"], ["Sunflower|700", "해바라기 Bold"], ["Gowun Dodum|400", "고운돋움 (부드럽게)"]]], ["귀엽고 개성 있게", [["BinggraeBold|400", "빙그레 Bold (귀엽게)"], ["MaplestoryBold|400", "메이플스토리 Bold"], ["BMHanna11|400", "배민 한나는 열한살"], ["BMEuljiro|400", "배민 을지로체 (옛날 간판 느낌)"], ["TmonMonsori|400", "티몬 몬소리 (개성 있게)"], ["Dongle|700", "동글 (동글동글)"], ["Gugi|400", "구기 (독특하게)"], ["Yeon Sung|400", "연성"]]], ["명조·옛날 느낌", [["Noto Serif KR|900", "본명조 Black (신문 제목 느낌)"], ["Nanum Myeongjo|800", "나눔명조 ExtraBold"], ["Hahmlet|800", "함렛 ExtraBold"], ["Song Myung|400", "송명 (옛 책 느낌)"], ["ChosunGs|400", "조선궁서체 (붓글씨·사극 느낌)"]]], ["손글씨·붓", [["NanumBrush|400", "나눔손글씨 붓"], ["Dokdo|400", "독도 (거친 붓)"], ["East Sea Dokdo|400", "동해독도"], ["Gaegu|700", "개구 (손글씨)"], ["Nanum Pen Script|400", "나눔손글씨 펜"]]]];
function fillFontSelect(sel, def) {
  if (!sel) return;
  sel.innerHTML = "";
  for (const [g, list] of FONTS) { const og = document.createElement("optgroup"); og.label = g; for (const [v, t] of list) og.append(new Option(t, v, v === def, v === def)); sel.append(og); }
}
// 자막 글꼴 (값 = "글꼴이름|굵기")
const subFontPick = () => ($("#opt-font")?.value || "Jua|400").split("|");
const subFontCss = (px) => { const [fam, w] = subFontPick(); return `${w} ${px}px "${fam}", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`; };
const loadSubFont = () => { const [fam, w] = subFontPick(); return document.fonts?.load(`${w} 80px "${fam}"`, "가나다라 한글").catch(() => {}); };
// 자막 한 줄 글자 수 (글자 크기에 맞춰 화면 폭 안에 들어가게)
const lineMaxFor = (size) => Math.max(14, Math.min(26, Math.floor((CFG.W - 240) / (size * 0.95))));
function drawSubtitle(ctx, cue, size) {
  const { W, H } = CFG;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const maxW = W - 200;
  ctx.font = subFontCss(size);
  let fs = size;
  const wMax = Math.max(...cue.lines.map((l) => ctx.measureText(l).width));
  if (wMax > maxW) { fs = Math.floor(size * maxW / wMax); ctx.font = subFontCss(fs); }
  const lh = Math.round(fs * 1.2);
  // 화면 폭 가득한 반투명 회색 띠 (구독·좋아요 영상과 같은 모양)
  const bh = lh * cue.lines.length + fs * 0.55;
  const bx = 40, bw = W - 80, by = H - 32 - bh;
  ctx.fillStyle = "rgba(150,150,150,0.55)";
  ctx.fillRect(bx, by, bw, bh);
  ctx.lineJoin = "round"; ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(6, fs * 0.16); ctx.strokeStyle = "#000";
  ctx.fillStyle = cue.dialog ? CFG.diaColor : CFG.narColor;
  cue.lines.forEach((l, i) => {
    const y = by + fs * 0.3 + lh * (i + 0.5);
    ctx.strokeText(l, W / 2, y); ctx.fillText(l, W / 2, y);
  });
}

async function render({ scenes, tl, cues, useZoom, subSize, writable, mock, t0 }) {
  const { W, H, fps, sampleRate } = CFG;
  const codecs = await pickCodecs();
  if (!(await ensureLib("Mp4Muxer"))) throw new Error("영상 저장 도구를 불러오지 못했습니다. 인터넷 연결을 확인하고 잠시 뒤 새로고침(Ctrl+Shift+R) 후 다시 눌러 주세요.");
  const target = writable ? new Mp4Muxer.FileSystemWritableFileStreamTarget(writable) : new Mp4Muxer.ArrayBufferTarget();
  const muxer = new Mp4Muxer.Muxer({
    target,
    video: { codec: codecs.video.mux, width: W, height: H, frameRate: fps },
    audio: { codec: codecs.audio.mux, numberOfChannels: 1, sampleRate },
    fastStart: writable ? false : "in-memory",
    firstTimestampBehavior: "offset",
  });
  let encErr = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => (encErr = e) });
  venc.configure(codecs.video.cfg);
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => (encErr = e) });
  aenc.configure(codecs.audio.cfg);

  const canvas = $("#preview");
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingQuality = "high";
  const zoom = useZoom.kind === "none" ? 1 : useZoom.str;

  // 장면별 사진 (번호 → 없으면 앞 장면 사진)
  const files = []; let lastF = null;
  scenes.forEach((sc) => { const idx = state.scenes.indexOf(sc); const f = imageFor(sc.num, idx) || lastF; files.push(f); lastF = f; });
  // 사진이 빈 장면은 앞 사진을 이어서 씀 → 같은 사진이 이어지는 구간은 하나로 보고 확대·이동도 끊김 없이
  const runFirst = [], runLast = [], runNo = []; let rn = -1;
  scenes.forEach((sc, i) => { if (i === 0 || files[i] !== files[i - 1] || (state.videos.get(sc.num)?.length)) rn++; runNo.push(rn); runFirst.push(i > 0 && runNo[i - 1] === rn ? runFirst[i - 1] : i); });
  for (let i = scenes.length - 1; i >= 0; i--) runLast[i] = i + 1 < scenes.length && runNo[i + 1] === runNo[i] ? runLast[i + 1] : i;
  const bmpCache = new Map(); // 장면 index → Promise<bitmap>
  const getBmp = (i) => { if (i >= scenes.length) return null; if (!bmpCache.has(i)) bmpCache.set(i, loadBitmap(files[i], zoom)); return bmpCache.get(i); };

  // 장면별 영상 클립 (있으면 장면 앞부분에 순서대로, 남는 시간엔 그 장면 사진 또는 마지막 화면 유지)
  const ownImage = scenes.map((sc) => !!imageFor(sc.num, state.scenes.indexOf(sc)));
  const vidCache = new Map(); // 장면 index → Promise<[{el, dur, url}]>
  const loadVids = (i) => {
    if (i >= scenes.length) return null;
    if (!vidCache.has(i)) {
      const list = state.videos.get(scenes[i].num) || [];
      vidCache.set(i, Promise.all(list.map(({ file }) => new Promise((res) => {
        const v = document.createElement("video");
        v.muted = true; v.playsInline = true; v.preload = "auto";
        const url = URL.createObjectURL(file);
        let done = false;
        const ok = () => { if (!done && v.readyState >= 2) { done = true; res({ el: v, dur: v.duration || 0, url }); } };
        v.onloadeddata = ok; v.oncanplay = ok;
        v.onerror = () => { if (!done) { done = true; toast(`영상 ${file.name} 을 열 수 없습니다 (mp4 권장)`, 6000); res(null); } };
        setTimeout(() => { if (!done) { done = true; toast(`영상 ${file.name} 을 불러오는 데 너무 오래 걸려 뺐습니다`, 6000); res(null); } }, 20000);
        v.src = url; v.load();
      }))).then((a) => a.filter(Boolean)));
    }
    return vidCache.get(i);
  };
  const seekTo = (v, time) => new Promise((res) => {
    if (Math.abs(v.currentTime - time) < 0.002 && v.readyState >= 2) return res();
    let done = false; const fin = () => { if (!done) { done = true; v.removeEventListener("seeked", fin); res(); } };
    v.addEventListener("seeked", fin); v.currentTime = time; setTimeout(fin, 3000);
  });
  let vids = await loadVids(0); loadVids(1);
  const runFirstVids = vids.reduce((x, v) => x + v.dur, 0); // 첫 장면 앞 하이라이트 영상 길이

  const reader = tl.reader || new AudioReader(tl.segs, mock);
  const fxNow = curFx();

  // 구독·좋아요 영상: 대본에서 '구독'이 처음 나오는 자막 시점에 재생
  let sub = null;
  if (SUB_VIDEO_ON && state.sub?.file) {
    const cue = cues.find((c) => /구독/.test(c.lines.join(" ")));
    if (!cue) toast("대본에 '구독' 문장이 없어 구독·좋아요 영상은 넣지 않았습니다", 6000);
    else {
      const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto";
      const url = URL.createObjectURL(state.sub.file);
      const ok = await new Promise((res) => { v.onloadeddata = () => res(true); v.onerror = () => res(false); v.src = url; });
      if (!ok) toast("구독·좋아요 영상을 열 수 없습니다 (mp4 권장)", 6000);
      else {
        sub = { el: v, url, start: cue.start, dur: v.duration || 0, key: state.sub.mode === "key", pcm: null, hideSubs: state.sub.hideSubs !== false };
        if (state.sub.sound && !mock) { try { sub.pcm = await decodeAt(await state.sub.file.arrayBuffer(), sampleRate); } catch { /* 소리 없는 영상 */ } }
        if (sub.key) { sub.cv = document.createElement("canvas"); sub.cv.width = W; sub.cv.height = H; sub.cx = sub.cv.getContext("2d", { willReadFrequently: true }); }
      }
    }
  }
  // 섞을 소리: 맨 앞 하이라이트 영상들의 자체 소리 (음량 조절) + (예전) 구독 영상
  const mixes = [];
  const clipVol = Math.max(0, Math.min(2, (+($("#opt-clipvol")?.value ?? 100)) / 100));
  if (clipVol > 0 && vids.length) {
    setStage("인트로 영상 소리 준비 중…", 0.25);
    let off = 0;
    const list = state.videos.get(scenes[0].num) || [];
    for (let k = 0; k < vids.length; k++) {
      const file = list[k]?.file;
      if (file) { try { const pcm = await decodeAt(await file.arrayBuffer(), sampleRate); 
        const over = talkOverIntro(), len = over ? Math.min(vids[k].dur, Math.max(0, scenes[0].end - off)) : vids[k].dur; // 낭독과 겹치면 작게, 장면이 끝나면 멈춤
        mixes.push({ pcm: pcm.subarray(0, Math.round(len * sampleRate)), s0: Math.round(off * sampleRate), gain: over ? clipVol * 0.15 : clipVol }); } catch { /* 소리 없는 영상 */ } }
      off += vids[k].dur;
    }
  }
  if (sub?.pcm) mixes.push({ pcm: sub.pcm, s0: Math.round(sub.start * sampleRate), gain: 0.8 });
  const mixSub = (pcm, at) => {
    for (const m of mixes) {
      const a = Math.max(0, m.s0 - at), b = Math.min(pcm.length, m.s0 + m.pcm.length - at);
      for (let i = a; i < b; i++) pcm[i] = Math.max(-1, Math.min(1, pcm[i] + m.pcm[at + i - m.s0] * m.gain));
    }
    return pcm;
  };
  const totalFrames = Math.max(1, Math.round(tl.total * fps));
  let si = 0, ci = 0, bmp = await getBmp(0); getBmp(1);
  let audioWritten = 0;
  const waitQueue = async (enc, max) => { while (enc.encodeQueueSize > max) { await new Promise((r) => enc.addEventListener("dequeue", r, { once: true })); } };
  const tStart = performance.now();

  for (let f = 0; f < totalFrames; f++) {
    if (state.cancel) throw new ApiError("중지했습니다.", true);
    if (encErr) throw encErr;
    const t = f / fps;
    // 1초마다 해당 구간 음성 넣기
    if (f % fps === 0) {
      const upto = Math.min(tl.totalSamples, Math.round((f / fps + 1) * sampleRate));
      const n = upto - audioWritten;
      if (n > 0) {
        const pcm = mixSub(await reader.read(n), audioWritten);
        const ad = new AudioData({ format: "f32-planar", sampleRate, numberOfFrames: n, numberOfChannels: 1, timestamp: Math.round(audioWritten / sampleRate * 1e6), data: pcm });
        aenc.encode(ad); ad.close(); audioWritten = upto;
        await waitQueue(aenc, 4);
      }
    }
    // 장면 바뀜
    while (si + 1 < scenes.length && t >= scenes[si + 1].start) {
      const old = bmpCache.get(si); bmpCache.delete(si);
      si++; bmp = await getBmp(si); getBmp(si + 1);
      old?.then((b) => { if (b && b !== bmp) b.close?.(); });
      const oldV = vidCache.get(si - 1); vidCache.delete(si - 1);
      oldV?.then((a) => a.forEach((x) => { x.el.removeAttribute("src"); x.el.load(); URL.revokeObjectURL(x.url); }));
      vids = await loadVids(si); loadVids(si + 1);
    }
    // 그림
    ctx.fillStyle = "#101418"; ctx.fillRect(0, 0, W, H);
    const scNow = scenes[si], ts = t - scNow.start;
    const vTotal = vids.reduce((a, x) => a + x.dur, 0);
    let drewVideo = false;
    if (vids.length && (ts < vTotal || !ownImage[si])) {
      // 영상 구간: 해당 클립의 해당 시점 화면 (영상이 끝났고 사진이 없으면 마지막 화면 유지)
      let k = 0, acc = 0;
      while (k < vids.length - 1 && ts >= acc + vids[k].dur) { acc += vids[k].dur; k++; }
      const v = vids[k].el, at = Math.min(Math.max(0, ts - acc), Math.max(0, vids[k].dur - 0.05));
      await seekTo(v, at);
      const s = Math.max(W / v.videoWidth, H / v.videoHeight);
      const dw = v.videoWidth * s, dh = v.videoHeight * s;
      ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
      drewVideo = true;
    }
    if (bmp && !drewVideo) {
      const a = runFirst[si], b = runLast[si];
      const st = scenes[a].start + (a === si && vids.length ? vTotal : (a === 0 && runFirstVids ? runFirstVids : 0));
      const spanDur = Math.max(0.001, scenes[b].end - st);   // 이 사진이 화면에 보이는 전체 길이
      const p = Math.min(1, Math.max(0, (t - st) / spanDur));
      drawMoving(ctx, bmp, useZoom, p, runNo[si], spanDur);
    }
    if (!drewVideo) drawFx(ctx, fxNow, t);
    const subOn = sub && t >= sub.start && t < sub.start + sub.dur;
    if (subOn) {
      const v = sub.el; await seekTo(v, Math.min(t - sub.start, Math.max(0, sub.dur - 0.05)));
      const s = Math.max(W / v.videoWidth, H / v.videoHeight), dw = v.videoWidth * s, dh = v.videoHeight * s;
      if (!sub.key) ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
      else {
        // 초록 배경 지우고 사진 위에 겹치기
        sub.cx.clearRect(0, 0, W, H); sub.cx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
        const im = sub.cx.getImageData(0, 0, W, H), d = im.data;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2], m = g - Math.max(r, b);
          if (m > 60) d[i + 3] = 0;
          else if (m > 25) { d[i + 3] = Math.round(255 * (60 - m) / 35); d[i + 1] = Math.max(r, b); }
        }
        sub.cx.putImageData(im, 0, 0); ctx.drawImage(sub.cv, 0, 0);
      }
    }
    while (ci < cues.length && cues[ci].end <= t) ci++;
    if (ci < cues.length && cues[ci].start <= t && !(subOn && sub.hideSubs)) drawSubtitle(ctx, cues[ci], subSize);

    const frame = new VideoFrame(canvas, { timestamp: Math.round(f * 1e6 / fps), duration: Math.round(1e6 / fps) });
    venc.encode(frame, { keyFrame: f % (fps * 2) === 0 }); frame.close();
    await waitQueue(venc, 6);

    if (f % 15 === 0) {
      const el2 = (performance.now() - tStart) / 1000;
      const rate = (f + 1) / Math.max(0.001, el2);
      const left = (totalFrames - f) / rate;
      setStage(`영상 만드는 중 — 장면 ${si + 1}/${scenes.length} · ${clock(t)} / ${clock(tl.total)}`, 0.25 + 0.75 * f / totalFrames, f > fps * 3 ? `남은 시간 약 ${clock(left)}` : "");
    }
  }
  // 남은 음성
  if (audioWritten < tl.totalSamples) {
    const n = tl.totalSamples - audioWritten; const pcm = mixSub(await reader.read(n), audioWritten);
    const ad = new AudioData({ format: "f32-planar", sampleRate, numberOfFrames: n, numberOfChannels: 1, timestamp: Math.round(audioWritten / sampleRate * 1e6), data: pcm });
    aenc.encode(ad); ad.close();
  }
  setStage("마무리 중…", 0.99);
  await venc.flush(); await aenc.flush();
  if (encErr) throw encErr;
  venc.close(); aenc.close();
  muxer.finalize();
  for (const p of bmpCache.values()) p?.then((b) => b?.close?.());
  if (writable) { await writable.close(); return { saved: true, codec: codecs }; }
  return { saved: false, blob: new Blob([target.buffer], { type: "video/mp4" }), codec: codecs };
}

function showResult({ baseName, out, srt, chapters, dur, secs, mock, fileHandle }) {
  setStage("완료", 1, "");
  const r = $("#result"); r.hidden = false; r.className = "result"; r.innerHTML = "";
  const row = el("div", { class: "row" });
  if (!out.saved) row.append(el("button", { class: "btn", onclick: () => download(baseName + ".mp4", out.blob) }, "영상 저장"));
  row.append(
    el("button", { class: "btn ghost", onclick: () => download(baseName + "_자막.srt", new Blob(["﻿" + srt], { type: "text/plain" })) }, "자막 파일(.srt) 받기"),
  );
  if (chapters) row.append(el("button", { class: "btn ghost", onclick: () => { navigator.clipboard.writeText(chapters).then(() => toast("챕터 목록을 복사했습니다. 유튜브 설명란에 붙여넣으세요")); } }, "유튜브 챕터 복사"));
  r.append(...[
    el("h3", {}, "영상이 완성되었습니다"),
    el("div", {}, `길이 ${clock(dur)} · 만드는 데 ${clock(secs)} 걸림` + (out.saved ? ` · 저장: ${fileHandle?.name || baseName + ".mp4"}` : "")),
    mock ? el("div", { class: "hint" }, "무음 테스트라 소리는 없습니다. 사진 전환·자막만 확인하세요.") : null,
    out.codec?.video.mux !== "avc" ? el("div", { class: "hint" }, "이 컴퓨터는 VP9 방식으로 저장했습니다. 유튜브 업로드는 문제없습니다.") : null,
    row,
  ].filter(Boolean));
  if (chapters) r.append(el("pre", { class: "hint" }, chapters));
  if (!out.saved) download(baseName + ".mp4", out.blob);
}

async function refreshCacheInfo() {
  try { const n = await idb.count(); $("#cache-info").textContent = `저장된 음성 ${n}개`; } catch { /* 무시 */ }
}

// ───────────────────────── 시작 ─────────────────────────
async function loadChangelog() {
  try {
    const r = await fetch("changelog.json", { cache: "no-store" }); const log = await r.json();
    $("#version").textContent = "v" + log[0].version + " · " + log[0].date;
  } catch { /* 무시 */ }
}

async function init() {
  bridge.init(); setTimeout(updateExtState, 1600); loadChangelog();
  state.apiKey = await store.get("apiKey", "");
  state.cast = await store.get("cast", {});
  state.single = await store.get("single", true);
  state.mode = await store.get("mode", "google");
  if (state.mode !== "google") state.mode = "google"; // 브루·타입캐스트 방식은 화면에서 뺌 (구글 음성만)
  state.single = true;
  document.querySelectorAll("input[name=mode]").forEach((r) => (r.onchange = () => r.checked && setMode(r.value)));
  const vd = $("#vrew-drop");
  $("#vrew-input").onchange = (e) => { addVrewFiles([...e.target.files]); e.target.value = ""; };
  ["dragenter", "dragover"].forEach((ev) => vd.addEventListener(ev, (e) => { e.preventDefault(); vd.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => vd.addEventListener(ev, (e) => { e.preventDefault(); vd.classList.remove("over"); }));
  vd.addEventListener("drop", (e) => addVrewFiles([...e.dataTransfer.files]));
  $("#opt-single").checked = state.single;
  $("#opt-single").onchange = () => { state.single = $("#opt-single").checked; store.set("single", state.single); onScriptChange(); };
  if (state.apiKey) { $("#api-key").value = state.apiKey; $("#key-state").textContent = "✓ 저장됨"; $("#key-state").className = "state ok"; }
  $("#key-save").onclick = async () => {
    state.apiKey = $("#api-key").value.trim(); await store.set("apiKey", state.apiKey);
    $("#key-state").textContent = state.apiKey ? "✓ 저장됨" : ""; $("#key-state").className = "state ok";
    toast(state.apiKey ? "API 키를 저장했습니다" : "API 키를 지웠습니다");
    if (state.apiKey && !state.voices.length) loadVoices(true);
  };
  const ta = $("#script");
  ta.value = ""; store.set("script", ""); // 새로고침하면 대본은 비움 (다른 설정은 유지)
  let deb; ta.addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(onScriptChange, 350); });
  // 파일 여러 개(챕터 1·2·3)를 한꺼번에 고르면 이름 순서대로 이어 붙임
  $("#script-file").onchange = async (e) => {
    const fs = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
    if (fs.length) {
      const texts = await Promise.all(fs.map(async (f) => (await f.text()).replace(/^\ufeff/, "").trim()));
      ta.value = texts.join("\n\n"); onScriptChange();
      if (fs.length > 1) toast("이 순서로 이어 붙였습니다: " + fs.map((f) => f.name).join(" → "), 6000);
    }
    e.target.value = "";
  };
  $("#script-clear").onclick = () => { ta.value = ""; onScriptChange(); };
  $("#format-help-btn").onclick = () => ($("#format-help").hidden = !$("#format-help").hidden);
  $("#voices-load").onclick = () => loadVoices(true);

  const drop = $("#drop");
  $("#img-input").onchange = (e) => { const fs = [...e.target.files]; e.target.value = ""; dropAll(fs); };
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => dropAll(e.dataTransfer.files));
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => { e.preventDefault(); if (e.target.closest?.("#drop, #vrew-drop")) return; if (e.dataTransfer?.files?.length) dropAll(e.dataTransfer.files); });
  fillFontSelect($("#opt-font"), "Jua|400"); fillFontSelect($("#tm-font"), "Jalnan|400");
  initSub(); initClips(); initPreview(); initThumbMaker();
  $("#img-clear").onclick = () => { state.images.clear(); state.imageOrder = []; state.thumbFixed = null; state.videos.clear(); for (const u of thumbCache.values()) URL.revokeObjectURL(u); thumbCache.clear(); if (state.auto || state.mode === "vrew") onScriptChange(); else renderGrid(); };

  $("#build").onclick = build;
  $("#cancel").onclick = () => { state.cancel = true; setStage("중지하는 중…"); };
  $("#cache-clear").onclick = async () => { if (confirm("저장된 음성을 모두 지울까요? 다시 만들면 크레딧이 듭니다.")) { await idb.clear(); refreshCacheInfo(); toast("지웠습니다"); } };
  window.addEventListener("beforeunload", (e) => { if (state.building) { e.preventDefault(); e.returnValue = ""; } });

  setMode(state.mode);
  refreshCacheInfo();
  loadVoices(false);
}
init();
