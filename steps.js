"use strict";
// ───────── 단계 이동 · 한 칸에 모두 놓기 · 준비 상태 ─────────
const STEP_KEYS = ["script", "voice", "photo", "thumb", "build", "setup"];
function goStep(k) {
  if (!STEP_KEYS.includes(k)) k = "script";
  document.body.dataset.step = k;
  document.querySelectorAll("[data-go]").forEach((a) => { if (a.dataset.go === k) a.setAttribute("aria-current", "step"); else a.removeAttribute("aria-current"); });
  window.scrollTo(0, 0);
  refreshSteps();
}
$("#go-key").addEventListener("click", () => setTimeout(() => { $("#gem-key").scrollIntoView({ block: "center" }); $("#gem-key").focus(); }, 150));
window.addEventListener("hashchange", () => goStep(location.hash.slice(1)));

// ───────── 한 칸에 모두 놓기: 이름과 내용을 보고 제자리로 ─────────
const isPic = (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name);
const RE_PROMPT = /^\[\s*(인물사진|인물|썸네일|인트로\s*영상|영상)[^\]]*\]|^\[\s*(장면|사진|이미지)\s*\d+\s*\][ \t]*\S/m;
async function dropAll(fileList) {
  const notes = [], rest = [], scripts = [];
  let files;
  try { files = await unzipImages([...fileList]); } catch { return toast("압축 파일을 열 수 없습니다. 압축을 푼 뒤 넣어 주세요", 6000); }
  // 글 파일을 먼저 읽어야 인물 이름을 알 수 있음
  for (const f of files.filter((x) => /\.(txt|md)$/i.test(x.name))) {
    const t = (await f.text()).replace(/^\ufeff/, "").trim();
    if (RE_PROMPT.test(t)) { $("#gen-prompts").value = t; await onGenPromptsChange(); notes.push(`${f.name}: 사진 프롬프트 (장면 ${state.gen.scenes.length}장${state.gen.clips.length ? `, 영상 ${state.gen.clips.length}개` : ""})`); }
    else scripts.push({ f, t });
  }
  if (scripts.length) {
    scripts.sort((a, b) => a.f.name.localeCompare(b.f.name, "ko", { numeric: true }));
    const has = $("#script").value.trim();
    if (!has || confirm("이미 들어 있는 대본을 새 파일로 바꿀까요?")) {
      $("#script").value = scripts.map((x) => x.t).join("\n\n"); onScriptChange();
      notes.push(`${scripts.map((x) => x.f.name).join(", ")}: 대본 (장면 ${state.scenes.length}개)`);
    }
  }
  for (const f of files) {
    if (/\.(txt|md)$/i.test(f.name)) continue;
    const base = f.name.replace(/\.[^.]+$/, "").normalize("NFC").trim();
    if (isVideoFile(f) && /intro|인트로/i.test(base)) { setClip(1, f); notes.push(`${f.name}: 인트로 영상`); continue; }
    if (isPic(f)) {
      const who = state.gen.chars.find((c) => base.includes(c.name) && (base === c.name || /기준|얼굴|인물|face/i.test(base)));
      if (who) { await setRef(who.name, f, true); notes.push(`${f.name}: ${who.name} 기준 얼굴`); continue; }
      const t = base.match(/^(?:썸네일|thumb(?:nail)?)[\s_-]*([ABC])(?![A-Za-z])/i);
      if (t) {
        const i = "ABC".indexOf(t[1].toUpperCase()); abUse(i, f);
        if (!i) { state.images.set(clipScene(), f); state.thumbFixed = f; }
        notes.push(`${f.name}: 썸네일 ${"ABC"[i]}${i ? "" : ", 장면 1 사진"}`); continue;
      }
    }
    rest.push(f);
  }
  const media = rest.filter((f) => isPic(f) || isVideoFile(f)), odd = rest.length - media.length;
  if (media.length) { await addImages(media); notes.push(`사진·영상 ${media.length}개: 장면 판`); }
  else renderGrid();
  if (odd) notes.push(`쓸 수 없는 파일 ${odd}개는 뺐습니다`);
  const ul = $("#drop-result"); ul.innerHTML = ""; ul.hidden = !notes.length;
  notes.forEach((n) => ul.append(el("li", {}, n)));
  if (notes.length && !media.length) toast(notes.slice(0, 4).join("\n"), 5000);
  refreshSteps();
}

// ───────── 단계마다 한 줄 상태 ─────────
function stepStatus() {
  const n = state.scenes.length, gen = state.gen || {};
  const pics = n ? state.scenes.filter((sc, i) => imageFor(sc.num, i) || (i > 0 && state.videos.get(sc.num)?.length)).length : photoCount();
  const fish = state.g?.engine === "fish";
  const vKey = fish ? state.fish?.key : state.g?.key, vPick = fish ? state.fish?.voice?.id : state.g?.voice;
  const th = typeof abItems === "undefined" ? 0 : abItems.filter((x) => abPhoto(x) && x.ta?.value.trim()).length;
  return {
    script: { ok: n > 0, t: n ? `장면 ${n}개 · 약 ${Math.round(estimate(state.scenes).secs / 60)}분` : "아직 없음" },
    voice: { ok: !!(vKey && vPick), t: !vKey ? "키를 넣어 주세요" : vPick ? (fish ? state.fish.voice.title : String(vPick).split("-").pop()) : "골라 주세요", go: vKey ? "voice" : "setup" },
    photo: { ok: n > 0 && pics >= n, t: n ? `${pics}/${n}장` : pics ? `${pics}장` : "아직 없음" },
    thumb: { ok: th === 3, t: `${th}/3장` },
    setup: { t: !state.g?.key && !fish ? "목소리 키 없음" : !gen.key ? "사진 키 없음" : "키 저장됨", ok: true },
  };
}
function refreshSteps() {
  if (!$("#nav-script") || !state.gen) return;
  const s = stepStatus();
  for (const k of ["script", "voice", "photo", "thumb", "setup"]) { $("#nav-" + k).textContent = s[k].t; $(`[data-go="${k}"]`).classList.toggle("done", k !== "setup" && s[k].ok); }
  const need = !s.script.ok || !s.voice.ok;
  $("#nav-build").textContent = state.building ? "만드는 중" : need ? "준비 중" : "만들 수 있음";
  const box = $("#ready"); box.innerHTML = "";
  const rows = [["script", "대본", "꼭 필요"], ["voice", "목소리", "꼭 필요"], ["photo", "사진", "없는 장면은 앞 사진이 이어집니다"], ["thumb", "썸네일", "영상과 따로 저장합니다"]];
  for (const [k, name, why] of rows) box.append(el("a", { href: "#" + (s[k].go || k), class: s[k].ok ? "ok" : "" }, el("b", {}, name), el("span", {}, s[k].t), el("small", {}, s[k].ok ? "준비됨" : why)));
  // 사진 자동 생성 안내
  $("#ref-name").textContent = `기준_${state.gen.chars[0]?.name || "인물이름"}.png`;
  const g = state.gen, has = g.scenes.length || g.chars.length || g.thumbs.length || g.clips.length, tip = $("#gen-need");
  $("#gen-body").hidden = !has; tip.innerHTML = "";
  $("#gen-key-need").hidden = !!g.key;
  if (!has) tip.append("사진 프롬프트 파일을 위 칸에 놓으면 인물 얼굴과 장면 사진을 여기서 만들 수 있습니다.");
  else if (g.chars.some((c) => !g.refs.has(c.name))) tip.append("먼저 인물마다 기준 얼굴을 하나씩 정하세요. 그래야 장면마다 같은 사람으로 나옵니다.");
  tip.hidden = !tip.childNodes.length;
}
{
  let t = 0; const later = () => { clearTimeout(t); t = setTimeout(refreshSteps, 120); };
  const mo = new MutationObserver(later);
  for (const id of ["#script-state", "#script-summary", "#img-state", "#grid", "#ab-state", "#g-voice-state", "#g-key-state", "#g-picks", "#gem-key-state", "#gen-summary", "#gen-chars", "#stage"]) { const e = $(id); if (e) mo.observe(e, { childList: true, characterData: true, subtree: true }); }
  goStep(location.hash.slice(1) || "script");
  setTimeout(refreshSteps, 900);
}
