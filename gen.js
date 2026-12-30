/* 인생이야기 영상 제작기 — 사진 자동 생성 (Google Gemini 이미지 API)
 * 코워크가 만든 "이미지 프롬프트" 텍스트를 읽어
 *   - 인물 참고 사진(얼굴 고정용)
 *   - 썸네일 A/B
 *   - 장면 사진 002~NNN
 * 을 만들고, 장면 사진은 바로 영상 제작기의 장면에 넣는다.
 */
"use strict";

const GEM = {
  host: PARAMS.get("ghost") || "https://generativelanguage.googleapis.com",
  models: {
    nb21: { id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1 (추천)", price: 0.0336 },
    nb2: { id: "gemini-3.1-flash-image", label: "Nano Banana 2", price: 0.067 },
    nb: { id: "gemini-2.5-flash-image", label: "Nano Banana (2027년 3월 종료)", price: 0.039 },
  },
  video: { id: "gemini-omni-1.2-flash", perSec: 0.07 },
  concurrency: 3,
  krw: 1400,
};
const STYLE_SUFFIX =
  " Photorealistic Korean drama still, natural skin texture, realistic lighting, shot on a full-frame camera — not an illustration, not a painting, not a cartoon, not anime." +
  " A single continuous photograph, one unbroken frame, no borders, no panels, no collage." +
  "%TEXT% No letterbox, no black bars at the top or bottom; the image fills the entire frame edge to edge.";
// 인물 소개 장면처럼 프롬프트가 이름 글자를 넣으라고 하면 그 글자만 허용
const styleFor = (p) => STYLE_SUFFIX.replace("%TEXT%", /on-screen text overlay/i.test(p)
  ? " No other text besides the requested name overlay, no watermark, no logo, no subtitle."
  : " No text, no letters, no watermark, no logo, no caption, no subtitle anywhere in the image.");
const PORTRAIT_SUFFIX =
  " A clear, front-facing head-and-shoulders portrait, face fully visible and sharply in focus, plain softly blurred neutral background, even soft lighting." +
  " Photorealistic photograph, natural skin texture — not an illustration, not a painting, not a cartoon. No text, no watermark.";

state.gen = {
  key: "", model: "nb21",
  chars: [], thumbs: [], scenes: [], clips: [], errors: [],
  vids: new Map(),     // 장면 번호(인트로는 0) → {file, text}
  refs: new Map(),     // 이름 → Blob (참고 사진)
  results: new Map(),  // "S002" / "TA" → {blob, url}
  failed: new Map(),   // "S037" → 이유
  running: false, stop: false,
};

// ───────── 프롬프트 파일 읽기 ─────────
// [인물] 이름 | 외형 고정 문구
// [인물사진] 이름 | 인물 사진용 프롬프트
// [썸네일 A] 프롬프트
// [장면 002] 프롬프트   ({이름} 을 쓰면 그 인물의 외형 고정 문구로 바뀌고 참고 사진이 함께 들어감)
function parsePromptFile(text) {
  const out = { chars: new Map(), thumbs: [], scenes: [], clips: [], errors: [] };
  const RE = /^\[\s*(인물사진|인물|썸네일|인트로\s*영상|영상|장면|사진|이미지)\s*([^\]]*)\]\s*(.*)$/;
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const body = cur.body.join(" ").replace(/\s+/g, " ").trim();
    const [k, p] = [cur.kind, cur.param.trim()];
    if (k === "인물" || k === "인물사진") {
      let name = p, rest = body;
      if (!name) { const m = body.match(/^([^|:]+)[|:]\s*(.*)$/); if (m) { name = m[1].trim(); rest = m[2].trim(); } }
      else if (/^[|:]/.test(rest)) rest = rest.replace(/^[|:]\s*/, "");
      if (!name || !rest) out.errors.push(`[${k}] 이름 또는 내용이 비어 있습니다`);
      else {
        const c = out.chars.get(name) || { name, desc: "", portrait: "" };
        if (k === "인물") c.desc = rest; else c.portrait = rest;
        out.chars.set(name, c);
      }
    } else if (k === "썸네일") {
      if (body) out.thumbs.push({ id: (p || String.fromCharCode(65 + out.thumbs.length)).toUpperCase(), prompt: body });
    } else if (/영상$/.test(k)) {
      // [인트로 영상] 프롬프트  /  [영상 003] 프롬프트  /  [영상 003 6초] 프롬프트
      const sec = p.match(/(\d+)\s*초/), intro = /^인트로/.test(k), n = intro ? 0 : parseInt(p, 10);
      if (!intro && !n) out.errors.push(`[${k} ${p}] 번호를 읽지 못했습니다`);
      else if (body) out.clips.push({ num: n, secs: Math.min(15, Math.max(3, sec ? +sec[1] : intro ? 10 : 6)), prompt: body });
    } else {
      const n = parseInt(p, 10);
      if (!n) out.errors.push(`[${k} ${p}] 번호를 읽지 못했습니다`);
      else if (body) out.scenes.push({ num: n, prompt: body });
    }
    cur = null;
  };
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("```")) continue;
    const m = line.match(RE);
    if (m) {
      flush();
      // [인물] 이름 | 문구 형태: 이름이 대괄호 밖에 있는 경우
      let param = m[2], rest = m[3];
      if ((m[1] === "인물" || m[1] === "인물사진") && !param.trim()) {
        const mm = rest.match(/^([^|:]+)[|:]\s*(.*)$/); if (mm) { param = mm[1]; rest = mm[2]; }
      }
      cur = { kind: m[1], param, body: rest ? [rest] : [] };
    } else if (cur && line) cur.body.push(line);
  }
  flush();
  const seen = new Set();
  for (const s of out.scenes) { if (seen.has(s.num)) out.errors.push(`장면 ${pad3(s.num)} 프롬프트가 두 번 나옵니다 (뒤의 것을 씀)`); seen.add(s.num); }
  out.scenes = [...new Map(out.scenes.map((s) => [s.num, s])).values()].sort((a, b) => a.num - b.num);
  out.clips = [...new Map(out.clips.map((s) => [s.num, s])).values()].sort((a, b) => a.num - b.num);
  out.chars = [...out.chars.values()];
  for (const c of out.chars) if (!c.desc) out.errors.push(`인물 '${c.name}' 의 외형 고정 문구([인물] 줄)가 없습니다`);
  return out;
}

// {이름} → 외형 고정 문구, 등장 인물 목록
function expandPrompt(prompt) {
  const used = [];
  let text = prompt.replace(/\{([^{}]+)\}/g, (m, name) => {
    const c = state.gen.chars.find((x) => x.name === name.trim());
    if (!c) return m;
    if (!used.includes(c)) used.push(c);
    return c.desc;
  });
  for (const c of state.gen.chars) if (c.desc && text.includes(c.desc) && !used.includes(c)) used.push(c);
  return { text, used };
}

// ───────── API ─────────
async function blobToB64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer()); let s = "";
  for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
  return btoa(s);
}
async function shrinkRef(blob) {
  // 참고 사진은 1024px 이하 JPEG 로 줄여서 보냄 (요청 크기·거부 줄이기)
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return await c.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  } catch { return blob; }
}

class GenError extends Error { constructor(msg, fatal) { super(msg); this.fatal = fatal; } }

async function gemGenerate(prompt, refChars, aspect) {
  const g = state.gen;
  if (!g.key) throw new GenError("설정에서 사진 키를 먼저 저장하세요.", true);
  const parts = [];
  const withRef = refChars.filter((c) => g.refs.has(c.name));
  if (withRef.length) {
    parts.push({ text: `Reference photos are attached, one per character, in this order: ${withRef.map((c) => c.desc.split("—")[0].trim().slice(0, 80)).join("; ")}. Use each reference photo only for that character's face, hairstyle and identity, and keep them identical in the new image. Do not copy the reference photo's background, pose or framing.` });
    for (const c of withRef) {
      const b = await shrinkRef(g.refs.get(c.name));
      parts.push({ inlineData: { mimeType: b.type || "image/jpeg", data: await blobToB64(b) } });
    }
  }
  parts.push({ text: prompt });
  const body = { contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["IMAGE", "TEXT"], imageConfig: { aspectRatio: aspect } } };
  const url = `${GEM.host}/v1beta/models/${GEM.models[g.model].id}:generateContent`;
  let last = "";
  for (let a = 0; a < 5; a++) {
    let r;
    try { r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": g.key }, body: JSON.stringify(body) }); }
    catch (e) { last = "인터넷 연결 문제"; await sleep(3000 * (a + 1)); continue; }
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch { /* 무시 */ }
    if (r.ok) {
      const cand = j?.candidates?.[0];
      const img = cand?.content?.parts?.find((p) => p.inlineData || p.inline_data);
      if (img) {
        const d = img.inlineData || img.inline_data;
        const bin = Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0));
        return new Blob([bin], { type: d.mimeType || d.mime_type || "image/png" });
      }
      const why = j?.promptFeedback?.blockReason || cand?.finishReason || "이미지 없음";
      const note = cand?.content?.parts?.find((p) => p.text)?.text;
      if (/SAFETY|PROHIBITED|BLOCK|OTHER|IMAGE_SAFETY/i.test(why)) throw new GenError(`안전 필터에 걸림 (${why}) — 프롬프트를 순화해 다시 만드세요`, false);
      last = why + (note ? `: ${note.slice(0, 80)}` : "");
      continue; // 가끔 글만 돌려줌 → 재시도
    }
    const msg = j?.error?.message || txt.slice(0, 200);
    if (r.status === 400 && /API key/i.test(msg)) throw new GenError("Gemini API 키가 잘못되었습니다.", true);
    if (r.status === 403) throw new GenError("권한 오류: " + msg + " (AI Studio 에서 이 키의 프로젝트에 결제가 설정됐는지 확인)", true);
    if (r.status === 400) throw new GenError("요청 오류: " + msg, false);
    if (r.status === 429 && /billing|free tier|limit: 0/i.test(msg)) throw new GenError("이미지 생성은 무료로 쓸 수 없습니다. AI Studio 에서 결제(Billing)를 설정하세요.", true);
    last = `HTTP ${r.status} ${msg.slice(0, 120)}`;
    await sleep((r.status === 429 ? 8000 : 3000) * (a + 1));
  }
  throw new GenError("생성 실패: " + last, false);
}

async function cachedGenerate(kind, prompt, refChars, aspect, fresh) {
  const refSig = refChars.filter((c) => state.gen.refs.has(c.name)).map((c) => c.name + ":" + state.gen.refs.get(c.name).size).join(",");
  const key = "img:" + await sha1([state.gen.model, aspect, prompt, refSig].join("|"));
  if (!fresh) { const rec = await idb.get(key); if (rec?.blob) return rec.blob; }
  const blob = await gemGenerate(prompt, refChars, aspect);
  await idb.put(key, { blob });
  return blob;
}

// ───────── 화면 ─────────
function setResult(id, blob, text) {
  const g = state.gen; const old = g.results.get(id);
  if (old) URL.revokeObjectURL(old.url);
  const res = { blob, text, url: URL.createObjectURL(blob) }; g.results.set(id, res);
  g.failed.delete(id);
  if (id.startsWith("S")) {
    const num = +id.slice(1);
    const ext = blob.type.includes("jpeg") ? "jpg" : "png";
    res.file = new File([blob], `${pad3(num)}.${ext}`, { type: blob.type }); state.images.set(num, res.file);
  }
}

function genSummary() {
  clipSummary();
  const g = state.gen, box = $("#gen-summary"); box.innerHTML = "";
  if (!g.scenes.length && !g.chars.length && !g.thumbs.length) return;
  const ids = [...g.thumbs.map((t) => "T" + t.id), ...g.scenes.map((s) => "S" + s.num)];
  const left = ids.filter((id) => !g.results.has(id)).length, won = Math.round(left * GEM.models[g.model].price * GEM.krw / 100) * 100;
  box.append(el("b", {}, left ? `남은 사진 ${left}장, 약 ${won.toLocaleString()}원` : `사진 ${ids.length}장을 모두 만들었습니다`),
    el("span", {}, `장면 ${g.scenes.length}장, 썸네일 ${g.thumbs.length}장${g.failed.size ? `, 실패 ${g.failed.size}장` : ""}. 한 번 만든 사진은 저장되어 다시 돈이 들지 않습니다.`));
  for (const e of g.errors.slice(0, 6)) box.append(el("span", { class: "msg-warn" }, e));
  if (state.scenes.length && g.scenes.length && state.scenes.length !== g.scenes.length + 1)
    box.append(el("span", { class: "msg-warn" }, `대본은 장면 ${state.scenes.length}개인데 프롬프트는 ${g.scenes.length + 1}개분입니다. 번호가 맞는지 확인하세요.`));
}

// 인물마다 얼굴 한 칸: 끌어다 놓거나, 고르거나, 후보 두 장을 만들어 하나를 누름
function renderChars() {
  const g = state.gen, box = $("#gen-chars"); box.innerHTML = "";
  for (const c of g.chars) {
    const ref = g.refs.get(c.name);
    const pick = el("input", { type: "file", accept: "image/*", hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) setRef(c.name, f); } });
    const img = el("button", { type: "button", class: "face-img" + (ref ? "" : " none"), title: `${c.name} 얼굴 고르기`, onclick: () => pick.click() }, ref ? "" : "얼굴 없음");
    if (ref) img.style.backgroundImage = `url("${thumbURL(ref)}")`;
    const cands = el("div", { class: "cands" });
    const make = el("button", { type: "button", class: "btn text", onclick: () => makePortraits(c, make) }, ref || c.cands ? "후보 다시 만들기" : "후보 2장 만들기");
    if (!c.portrait) make.hidden = true;
    for (const b of c.cands || []) cands.append(el("button", { type: "button", class: "cand", title: "이 얼굴로 정하기", onclick: () => { c.cands = null; setRef(c.name, b); } }, el("img", { src: thumbURL(b), alt: `${c.name} 후보` })));
    const card = el("div", { class: "face" }, img, pick, el("b", {}, c.name), c.cands ? el("small", {}, "마음에 드는 얼굴을 누르세요") : null, cands, make);
    card.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); card.classList.add("over"); });
    card.addEventListener("dragleave", (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove("over"); });
    card.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); card.classList.remove("over"); const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("image/")); if (f) setRef(c.name, f); else toast("사진 파일을 넣어 주세요"); });
    box.append(card);
  }
}

async function setRef(name, blob, quiet) {
  if (blob) { state.gen.refs.set(name, blob); await idb.put(refKey(name), { blob }); }
  else { state.gen.refs.delete(name); await idb.put(refKey(name), { blob: null }); }
  renderChars(); if (!quiet) toast(blob ? `${name} 참고 사진을 정했습니다` : `${name} 참고 사진을 뺐습니다`);
}

async function makePortraits(c, btn) {
  if (!state.gen.key) return toast("설정에서 사진 키를 먼저 저장하세요");
  btn.disabled = true; btn.textContent = "만드는 중…";
  try {
    const prompt = c.portrait + PORTRAIT_SUFFIX;
    c.take = (c.take ?? -2) + 2;
    c.cands = await Promise.all([0, 1].map((i) => cachedGenerate("portrait", prompt + ((c.take + i) ? ` (take ${c.take + i + 1})` : ""), [], "1:1", false)));
  } catch (e) { toast(e.message, 7000); }
  renderChars();
}

function renderThumbs() { if (typeof abRedraw === "function") abRedraw(); }

function jobFor(id) {
  const g = state.gen;
  if (id.startsWith("T")) { const t = g.thumbs.find((x) => "T" + x.id === id); if (!t) return null; const e = expandPrompt(t.prompt); return { id, text: e.text + styleFor(e.text), used: e.used, aspect: "16:9" }; }
  const s = g.scenes.find((x) => "S" + x.num === id); if (!s) return null;
  const e = expandPrompt(s.prompt); return { id, text: e.text + styleFor(e.text), used: e.used, aspect: "16:9" };
}

async function genOne(id, fresh) {
  const j = jobFor(id); if (!j) return;
  try {
    const blob = await cachedGenerate(id, j.text, j.used, j.aspect, fresh);
    if (jobFor(id)?.text !== j.text) return; // 만드는 사이에 다른 편으로 바뀜
    setResult(id, blob, j.text);
    if (id === "TA" && !state.thumbFixed && (!state.images.has(1) || state.gen.thumb001 === "A")) { const r = state.gen.results.get(id); r.file = new File([r.blob], "001.png", { type: "image/png" }); state.images.set(1, r.file); state.gen.thumb001 = "A"; }
  } catch (e) {
    if (e.fatal || jobFor(id)?.text === j.text) state.gen.failed.set(id, e.message);
    if (e.fatal) throw e;
  } finally {
    if (id.startsWith("T")) renderThumbs(); else renderGrid();
    genSummary(); renderFailed(); $("#gen-retry").hidden = !state.gen.failed.size;
  }
}

async function genAll(onlyFailed) {
  const g = state.gen;
  if (g.running) return;
  if (!g.key) return toast("설정에서 사진 키를 먼저 저장하세요");
  const ids = [...g.thumbs.map((t) => "T" + t.id), ...g.scenes.map((s) => "S" + s.num)]
    .filter((id) => onlyFailed ? g.failed.has(id) : !g.results.has(id));
  if (!ids.length) return toast(onlyFailed ? "실패한 사진이 없습니다" : "이미 다 만들었습니다");
  const noRef = g.chars.filter((c) => !g.refs.has(c.name)).map((c) => c.name);
  if (noRef.length && !confirm(`참고 사진이 없는 인물: ${noRef.join(", ")}\n참고 사진 없이 만들면 장면마다 얼굴이 달라질 수 있습니다. 그래도 진행할까요?`)) return;
  g.running = true; g.stop = false;
  $("#gen-all").disabled = true; $("#gen-stop").hidden = false;
  const st = $("#gen-state"); let done = 0; const t0 = performance.now();
  const upd = () => {
    const el2 = (performance.now() - t0) / 1000, left = done ? el2 / done * (ids.length - done) : 0;
    st.textContent = `만드는 중 ${done}/${ids.length}` + (done > 2 ? ` · 남은 시간 약 ${clock(left)}` : ""); st.className = "state warn";
  };
  upd();
  let idx = 0, fatal = null;
  const worker = async () => {
    while (idx < ids.length && !g.stop && !fatal) {
      const id = ids[idx++];
      try { await genOne(id, onlyFailed); } catch (e) { fatal = e; }
      done++; upd();
    }
  };
  await Promise.all(Array.from({ length: GEM.concurrency }, worker));
  g.running = false; $("#gen-all").disabled = false; $("#gen-stop").hidden = true;
  if (fatal) { st.textContent = "중단됨"; st.className = "state err"; toast(fatal.message, 8000); }
  else if (g.stop) { st.textContent = "중지함"; st.className = "state warn"; }
  else if (g.failed.size) { st.textContent = `완료 · 실패 ${g.failed.size}장`; st.className = "state warn"; }
  else { st.textContent = "사진 완성"; st.className = "state ok"; }
  $("#gen-retry").hidden = !g.failed.size;
  renderFailed();
  if (state.mode === "vrew") onScriptChange(); else renderGrid();
}

function renderFailed() {
  const box = $("#gen-failed"); box.innerHTML = "";
  for (const [id, why] of state.gen.failed) box.append(el("div", { class: "msg-warn" }, `· ${id.startsWith("T") ? "썸네일 " + id.slice(1) : "장면 " + pad3(+id.slice(1))}: ${why}`));
}

// 기준 얼굴은 편마다 따로 보관. 인물 이름이 절반 넘게 같으면 같은 편으로 봄
const refKey = (name) => "ref:" + (state.gen.ep ? state.gen.ep + ":" : "") + name;
async function pickEpisode(names) {
  const g = state.gen; if (!names.length) return;
  const eps = await store.get("genEps", []), prev = g.ep;
  const like = (e) => e.names.filter((n) => names.includes(n)).length / Math.max(e.names.length, names.length);
  let ep = eps.find((e) => e.id === prev && like(e) > 0.5) || eps.filter((e) => like(e) > 0.5).sort((a, b) => like(b) - like(a))[0];
  if (!ep) { ep = { id: eps.length ? "e" + Date.now() : "", names }; eps.push(ep); }
  ep.names = names; await store.set("genEps", eps); g.ep = ep.id;
  if (prev === undefined || prev === ep.id) return;
  g.refs.clear();
  const made = new Set([...g.results.values(), ...g.vids.values()].map((r) => r.file));
  const left = [...state.images.values()].some((f) => !made.has(f)) || [...state.videos.values()].some((l) => l.some((x) => !made.has(x.file))) || (typeof abItems !== "undefined" && abItems.some((it) => it.own || it.ta?.value.trim()));
  if (left && confirm("다른 편의 프롬프트입니다. 화면에 남은 지난 편 사진, 영상, 썸네일 문구를 비울까요?")) clearMedia();
}
function clearMedia() {
  state.images.clear(); state.imageOrder = []; state.thumbFixed = null; state.videos.clear(); state.gen.thumb001 = null;
  if (typeof abItems !== "undefined") for (const it of abItems) { it.own = null; it.spans = []; if (it.ta) it.ta.value = ""; }
}
// 프롬프트가 바뀌었거나 없어진 사진은 '만든 것'에서 뺌 (저장된 사진은 그대로라 되돌리면 다시 나옴)
function dropStale() {
  const g = state.gen;
  for (const [id, r] of [...g.results]) {
    if (jobFor(id)?.text === r.text) continue;
    const num = id.startsWith("S") ? +id.slice(1) : 1;
    if (r.file && state.images.get(num) === r.file) state.images.delete(num);
    URL.revokeObjectURL(r.url); g.results.delete(id);
  }
  for (const id of [...g.failed.keys()]) if (!jobFor(id)) g.failed.delete(id);
  for (const [num, r] of [...g.vids]) if (clipJob(num)?.text !== r.text) { takeOutVideo(r.file); g.vids.delete(num); }
}
async function newEpisode() {
  if (state.gen.running || state.gen.clipRunning || state.building) return toast("지금 만들고 있는 것이 끝난 뒤에 시작하세요");
  if (!confirm("새 편을 시작할까요? 대본, 사진, 영상, 썸네일 문구를 화면에서 비웁니다. 키와 목소리는 그대로 남고, 만든 사진은 지난 프롬프트 파일을 다시 넣으면 돌아옵니다.")) return;
  clearMedia(); $("#script").value = ""; $("#gen-prompts").value = ""; $("#drop-result").hidden = true;
  onScriptChange(); await onGenPromptsChange(); renderFailed(); $("#gen-state").textContent = ""; $("#gen-retry").hidden = true;
  toast("새 편을 시작합니다. 대본과 사진 프롬프트 파일을 넣어 주세요");
}

async function onGenPromptsChange() {
  const text = $("#gen-prompts").value;
  store.set("genPrompts", text);
  const p = parsePromptFile(text);
  const g = state.gen;
  g.chars = p.chars; g.thumbs = p.thumbs; g.scenes = p.scenes; g.clips = p.clips; g.errors = p.errors;
  await pickEpisode(p.chars.map((c) => c.name));
  dropStale();
  for (const c of g.chars) if (!g.refs.has(c.name)) { const r = await idb.get(refKey(c.name)); if (r?.blob) g.refs.set(c.name, r.blob); }
  // 이미 만든 사진(같은 프롬프트) 은 저장된 것 불러오기
  for (const id of [...g.thumbs.map((t) => "T" + t.id), ...g.scenes.map((s) => "S" + s.num)]) {
    if (g.results.has(id)) continue;
    const j = jobFor(id);
    const refSig = j.used.filter((c) => g.refs.has(c.name)).map((c) => c.name + ":" + g.refs.get(c.name).size).join(",");
    const rec = await idb.get("img:" + await sha1([g.model, j.aspect, j.text, refSig].join("|")));
    if (rec?.blob) { setResult(id, rec.blob, j.text); if (id === "TA" && !state.images.has(1)) { const r = g.results.get(id); r.file = new File([rec.blob], "001.png", { type: rec.blob.type }); state.images.set(1, r.file); g.thumb001 = "A"; } }
  }
  await restoreVideos();
  genSummary(); renderChars(); renderThumbs();
  if (state.mode === "vrew") onScriptChange(); else renderGrid();
}

// 장면 칸의 [다시] 버튼에서 호출
async function regenScene(num) {
  if (!state.gen.key) return toast("설정에서 사진 키를 먼저 저장하세요");
  if (!state.gen.scenes.some((s) => s.num === num)) return toast("이 장면의 프롬프트가 없습니다");
  try { await genOne("S" + num, true); toast(`장면 ${pad3(num)} 을 다시 만들었습니다`); } catch (e) { toast(e.message, 7000); }
}

async function initGen() {
  const g = state.gen;
  g.key = await store.get("gemKey", "");
  g.model = await store.get("gemModel", "nb21");
  if (!GEM.models[g.model]) g.model = "nb21";
  if (g.key) { $("#gem-key").value = g.key; $("#gem-key-state").textContent = "저장됨"; $("#gem-key-state").className = "state ok"; }
  const ms = $("#gem-model"); ms.innerHTML = "";
  for (const [k, v] of Object.entries(GEM.models)) ms.append(el("option", { value: k }, `${v.label} · 장당 약 ${Math.round(v.price * GEM.krw)}원`));
  ms.value = g.model; ms.onchange = () => { g.model = ms.value; store.set("gemModel", g.model); g.results.clear(); onGenPromptsChange(); };
  $("#gem-key-save").onclick = async () => {
    g.key = $("#gem-key").value.trim(); await store.set("gemKey", g.key);
    $("#gem-key-state").textContent = g.key ? "저장됨" : ""; $("#gem-key-state").className = "state ok";
    toast(g.key ? "Gemini API 키를 저장했습니다" : "키를 지웠습니다");
  };
  const ta = $("#gen-prompts");
  ta.value = await store.get("genPrompts", "");
  let deb; ta.addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(onGenPromptsChange, 400); });
  $("#gen-file").onchange = async (e) => { const f = e.target.files[0]; if (f) { ta.value = await f.text(); onGenPromptsChange(); } e.target.value = ""; };
  $("#clip-all").onclick = makeClips;
  $("#new-ep").onclick = newEpisode;
  $("#gen-all").onclick = () => genAll(false);
  $("#gen-retry").onclick = () => genAll(true);
  $("#gen-stop").onclick = () => { g.stop = true; $("#gen-state").textContent = "중지하는 중… (만들고 있는 사진까지만)"; };
  $("#gen-zip").onclick = saveAllImages;
  await onGenPromptsChange();
}

// ───────── 영상 만들기 (같은 키, Gemini Omni Flash) ─────────
const clipCost = (c) => c.secs * GEM.video.perSec * GEM.krw;
const clipName = (num) => (num ? `${pad3(num)}-1.mp4` : "001-intro.mp4");
function clipJob(num) {
  const c = state.gen.clips.find((x) => x.num === num); if (!c) return null;
  const e = expandPrompt(c.prompt);
  return { num, secs: c.secs, used: e.used, text: `${c.secs}s ${e.text} One single continuous shot, no scene cuts. No on-screen text, no subtitles, no watermark, no letterbox, no black bars; the footage fills the entire frame.` };
}
const clipSlot = (num) => num || clipScene();
function putVideo(num, file) {
  const k = clipSlot(num), l = (state.videos.get(k) || []).filter((x) => x.part !== 1);
  l.push({ part: 1, file }); l.sort((a, b) => a.part - b.part); state.videos.set(k, l);
}
function takeOutVideo(file) {
  for (const [k, l] of [...state.videos]) { const m = l.filter((x) => x.file !== file); if (m.length) state.videos.set(k, m); else state.videos.delete(k); }
}
const clipKey = async (j) => "vid:" + await sha1([GEM.video.id, j.text, j.used.filter((c) => state.gen.refs.has(c.name)).map((c) => c.name + ":" + state.gen.refs.get(c.name).size).join(",")].join("|"));
async function restoreVideos() {
  const g = state.gen;
  for (const c of g.clips) {
    if (g.vids.has(c.num)) continue;
    const j = clipJob(c.num), rec = await idb.get(await clipKey(j)); if (!rec?.blob) continue;
    const file = new File([rec.blob], clipName(c.num), { type: "video/mp4" });
    g.vids.set(c.num, { file, text: j.text });
    if (!state.videos.get(clipSlot(c.num))?.some((x) => x.part === 1)) putVideo(c.num, file);
  }
}
async function omniGenerate(j) {
  const g = state.gen, input = [], still = j.num ? state.images.get(j.num) : null; // 장면 영상은 그 장면 사진에서 움직이기 시작
  let lead = "";
  if (still) { input.push(await omniImage(still)); lead = "Use the attached image as the first frame and bring it to life. Keep every face, outfit and the place exactly as in the image. "; }
  else {
    const refs = j.used.filter((c) => g.refs.has(c.name)).slice(0, 6);
    for (const c of refs) input.push(await omniImage(g.refs.get(c.name)));
    if (refs.length) lead = `The attached images are face references only, one per character, in this order: ${refs.map((c) => c.desc.split("—")[0].trim().slice(0, 80)).join("; ")}. Keep each face and hairstyle identical, but never show the reference photos themselves, their clothes or their backgrounds. `;
  }
  input.push({ type: "text", text: lead + j.text.replace(/^\d+s /, "") });
  const body = { model: GEM.video.id, input, store: false, response_format: { type: "video", aspect_ratio: "16:9", resolution: "720p", duration: `${j.secs}s` } };
  const head = { "Content-Type": "application/json", "x-goog-api-key": g.key };
  for (let a = 0; ; a++) {
    let r;
    // 끊긴 요청은 이미 돈이 나갔을 수 있어 저절로 다시 보내지 않음
    try { r = await fetch(`${GEM.host}/v1beta/interactions`, { method: "POST", headers: head, body: JSON.stringify(body) }); }
    catch { throw new GenError("인터넷 연결이 끊겼습니다. 요금이 나갔을 수 있으니 구글 사용량을 확인한 뒤 다시 누르세요", true); }
    const txt = await r.text(); let d = null; try { d = JSON.parse(txt); } catch { /* 무시 */ }
    if (r.ok) {
      const v = (d?.steps || []).flatMap((s) => s.content || []).find((x) => x.type === "video") || d?.output_video;
      if (v?.data) return new Blob([Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0))], { type: "video/mp4" });
      if (v?.uri) return omniFile(v.uri);
      throw new GenError(`영상이 오지 않았습니다 (${d?.status || "이유 없음"}). 안전 기준에 걸렸을 수 있으니 프롬프트를 순하게 고쳐 보세요`, false);
    }
    const msg = d?.error?.message || txt.slice(0, 200);
    if ((r.status === 429 || r.status === 503) && a < 2 && !/billing|free tier|limit: 0|credit/i.test(msg)) { await sleep(15000 * (a + 1)); continue; }
    if (/API key/i.test(msg) || r.status === 401) throw new GenError("사진 키가 잘못되었거나 아직 켜지지 않았습니다. 새 키라면 1분 뒤에 다시 해 보세요.", true);
    if (r.status === 403 || /billing|free tier|limit: 0|credit/i.test(msg)) throw new GenError("결제나 충전 금액을 확인하세요: " + msg.slice(0, 160), true);
    throw new GenError(`영상 만들기 실패 (${r.status}): ${msg.slice(0, 160)}`, false);
  }
}
async function omniImage(blob) { const b = await shrinkRef(blob); return { type: "image", mime_type: b.type || "image/jpeg", data: await blobToB64(b) }; }
async function omniFile(uri) {
  const id = uri.replace(/[:?].*$/, "").split("/").pop() || uri.match(/files\/([\w-]+)/)?.[1], h = { "x-goog-api-key": state.gen.key };
  for (let i = 0; i < 60; i++) {
    const f = await (await fetch(`${GEM.host}/v1beta/files/${id}`, { headers: h })).json();
    if (f.state === "ACTIVE") return new Blob([await (await fetch(`${GEM.host}/v1beta/files/${id}:download?alt=media`, { headers: h })).arrayBuffer()], { type: "video/mp4" });
    if (f.state === "FAILED") break;
    await sleep(5000);
  }
  throw new GenError("구글에서 영상을 내려받지 못했습니다", false);
}
async function makeClip(num, again) {
  const g = state.gen, j = clipJob(num); if (!j) return;
  if (!g.key) return toast("설정에서 사진 키를 먼저 저장하세요");
  if (g.clipRunning) return toast("지금 만드는 영상이 끝난 뒤에 누르세요");
  const c = g.clips.find((x) => x.num === num);
  if (again && !confirm(`${num ? "장면 " + pad3(num) : "인트로"} 영상을 다시 만들까요? 약 ${(Math.round(clipCost(c) / 10) * 10).toLocaleString()}원이 듭니다.`)) return;
  return runClips([num]);
}
async function makeClips() {
  const g = state.gen; if (!g.key) return toast("설정에서 사진 키를 먼저 저장하세요");
  if (g.clipRunning) return;
  const left = g.clips.filter((c) => !g.vids.has(c.num)); if (!left.length) return toast("영상을 이미 다 만들었습니다");
  const noRef = [...new Set(left.filter((c) => !(c.num && state.images.has(c.num))).flatMap((c) => clipJob(c.num).used))].filter((c) => !g.refs.has(c.name)).map((c) => c.name);
  if (noRef.length && !confirm(`기준 얼굴이 없는 인물: ${noRef.join(", ")}\n이대로 만들면 사진과 얼굴이 다르게 나옵니다. 그래도 만들까요?`)) return;
  return runClips(left.map((c) => c.num));
}
async function runClips(nums) {
  const g = state.gen; g.clipRunning = true; g.clipErr = ""; const t0 = Date.now(); let done = 0;
  const tick = () => { g.clipNote = `영상 만드는 중 ${done}/${nums.length}, ${Math.round((Date.now() - t0) / 1000)}초 지남. 이 창을 닫지 마세요`; clipSummary(); };
  tick(); const iv = setInterval(tick, 1000);
  try {
    for (const num of nums) {
      const j = clipJob(num); if (!j) continue;
      try {
        const key = await clipKey(j), blob = await omniGenerate(j); await idb.put(key, { blob });
        if (clipJob(num)?.text === j.text) { const old = g.vids.get(num); if (old) takeOutVideo(old.file); const file = new File([blob], clipName(num), { type: "video/mp4" }); g.vids.set(num, { file, text: j.text }); putVideo(num, file); renderGrid(); }
        done++;
      } catch (e) { g.clipErr = `${num ? "장면 " + pad3(num) : "인트로"}: ${e.message}`; if (e.fatal || !(e instanceof GenError)) break; }
    }
  } finally { clearInterval(iv); g.clipRunning = false; g.clipNote = ""; clipSummary(); renderGrid(); }
  if (g.clipErr) toast(g.clipErr, 8000); else toast(`영상 ${done}개를 만들어 제자리에 넣었습니다`);
}
function clipSummary() {
  const g = state.gen, box = $("#clip-summary"); if (!box) return;
  $("#clip-bar").hidden = !g.clips.length; box.innerHTML = ""; if (!g.clips.length) return;
  const left = g.clips.filter((c) => !g.vids.has(c.num)), won = Math.round(left.reduce((a, c) => a + clipCost(c), 0) / 10) * 10;
  box.append(el("b", {}, g.clipRunning ? g.clipNote : left.length ? `남은 영상 ${left.length}개, 약 ${won.toLocaleString()}원` : `영상 ${g.clips.length}개를 모두 만들었습니다`),
    el("span", {}, g.clips.map((c) => `${c.num ? "장면 " + pad3(c.num) : "인트로"} ${c.secs}초`).join(", ") + ". 다 되면 제자리에 저절로 들어갑니다."));
  if (g.clipErr) box.append(el("span", { class: "msg-warn" }, g.clipErr));
  $("#clip-all").disabled = !!g.clipRunning; $("#clip-all").hidden = !left.length && !g.clipRunning;
}

// 만든 사진 전부 폴더에 저장 (번호 이름으로)
async function saveAllImages() {
  const g = state.gen;
  const items = [...g.results.entries()];
  if (!items.length && !g.vids.size) return toast("아직 만든 사진이 없습니다");
  if (window.showDirectoryPicker) {
    try {
      const dir = await showDirectoryPicker({ mode: "readwrite" });
      for (const [id, r] of items) {
        const name = id.startsWith("T") ? `썸네일_${id.slice(1)}.png` : `${pad3(+id.slice(1))}.png`;
        const fh = await dir.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(r.blob); await w.close();
      }
      for (const [num, r] of g.vids) { const fh = await dir.getFileHandle(r.file.name, { create: true }); const w = await fh.createWritable(); await w.write(r.file); await w.close(); }
      if (state.images.has(1) && !g.results.has("S1")) { const fh = await dir.getFileHandle("001.png", { create: true }); const w = await fh.createWritable(); await w.write(state.images.get(1)); await w.close(); }
      toast(`사진 ${items.length}장을 저장했습니다`);
      return;
    } catch (e) { if (e.name === "AbortError") return; }
  }
  for (const [id, r] of items) download(id.startsWith("T") ? `썸네일_${id.slice(1)}.png` : `${pad3(+id.slice(1))}.png`, r.blob);
}

initGen();
