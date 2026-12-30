"use strict";
// ───────── 썸네일 세 장 (유튜브 A/B 테스트용) — 장면형 · 글자형 · 대사형 ─────────
const AB_COLORS = { w: "#ffffff", y: "#ffe100", r: "#ff4b3e" };
const AB_KINDS = [
  { key: "scene", name: "장면형", tip: "사건이 벌어진 자리. 두 줄", rows: 2, ph: "상견례 밥값 38만 원 내고\n먼저 일어난 아버지", pan: [0, 0] },
  { key: "text", name: "글자형", tip: "큰 얼굴 하나와 네 줄. 얼굴이 오른쪽에 오게 사진을 끄세요", rows: 4, ph: "딸 상견례\n사돈이 찾아본\n아버지 집값\n말없이 일어났다", pan: [330, 0] },
  { key: "quote", name: "대사형", tip: "첫 줄은 상처 준 한마디, 둘째 줄은 언제 나온 말인지", rows: 2, ph: "집은 몇 평이세요?\n상견례 20분 만에 나온 말", pan: [0, 95] },
];
const AB_NUM = /\d[\d,.]*\s?(?:[만억천백]+\s?)?(?:원|년|살|세|평|개월|달|일|시간|분|번|통|명|채)?/g;
const abItems = AB_KINDS.map((k) => ({ ...k, own: null, src: null, bmp: null, dx: k.pan[0], dy: k.pan[1], zoom: 1, spans: [], run: 0 }));
const abFont = (px) => `900 ${px}px "Noto Sans KR", "Malgun Gothic", sans-serif`;
const abGen = (it) => state.gen?.results?.get("T" + "ABC"[abItems.indexOf(it)])?.blob || null; // 제작기가 만든 썸네일 사진
const abPhoto = (it) => it.own || abGen(it) || state.images.get(clipScene()) || null;
function abUse(i, f) { const it = abItems[i]; it.own = f; it.dx = it.pan[0]; it.dy = it.pan[1]; abDraw(it); }

function abLines(it, raw) {
  const t = raw.replace(/[ \t]+\n/g, "\n").trim();
  if (!t) return [];
  const list = t.includes("\n") ? t.split("\n").map((x) => x.trim()).filter(Boolean) : it.key === "quote" ? [t] : splitTitleN(t, it.rows);
  if (list.length > it.rows) list.splice(it.rows - 1, list.length, list.slice(it.rows - 1).join(" "));
  if (it.key === "quote" && list[0] && !/^["“]/.test(list[0])) list[0] = `“${list[0]}”`;
  return list;
}
// 글자마다 색: 숫자는 노랑, 마지막 줄은 빨강이 기본이고 직접 고른 색이 그 위에 덮임
function abCharColors(it, text, i, n) {
  const last = i === n - 1 && n > 1 && it.key !== "quote";
  const cols = Array(text.length).fill(last ? AB_COLORS.r : AB_COLORS.w);
  if (!last) for (const m of text.matchAll(AB_NUM)) cols.fill(it.key === "quote" && i ? AB_COLORS.r : AB_COLORS.y, m.index, m.index + m[0].trimEnd().length);
  for (const s of it.spans) for (let p = text.indexOf(s.t); p >= 0; p = text.indexOf(s.t, p + s.t.length)) cols.fill(AB_COLORS[s.c], p, p + s.t.length);
  return cols;
}
function abLine(ctx, it, text, i, n, { cy, maxW, maxPx, left }) {
  let fs = maxPx; ctx.font = abFont(fs);
  const w0 = ctx.measureText(text).width; if (w0 > maxW) { fs = Math.floor(fs * maxW / w0); ctx.font = abFont(fs); }
  const x0 = left ?? (1280 - ctx.measureText(text).width) / 2, cols = abCharColors(it, text, i, n);
  ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(10, fs * 0.15); ctx.strokeStyle = "#000"; ctx.strokeText(text, x0, cy);
  for (let a = 0; a < text.length;) {
    let b = a + 1; while (b < text.length && cols[b] === cols[a]) b++;
    ctx.fillStyle = cols[a]; ctx.fillText(text.slice(a, b), x0 + ctx.measureText(text.slice(0, a)).width, cy); a = b;
  }
}
function abShade(ctx, x0, y0, x1, y1, a = 0.93) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, `rgba(0,0,0,${a})`);
  ctx.fillStyle = g; ctx.fillRect(0, 0, 1280, 720);
}
async function abDraw(it) {
  if (!it.cv) return;
  const run = ++it.run, f = abPhoto(it);
  if (f !== it.src) { const b = f ? await createImageBitmap(f).catch(() => null) : null; if (run !== it.run) return; it.src = f; it.bmp = b; }
  const lines = abLines(it, it.ta.value);
  try { await document.fonts.load(abFont(60), lines.join("") || "가"); } catch { /* 기본 글꼴 */ }
  if (run !== it.run) return;
  const ctx = it.cv.getContext("2d");
  ctx.fillStyle = "#120e0c"; ctx.fillRect(0, 0, 1280, 720);
  if (it.bmp) {
    const s = Math.max(1280 / it.bmp.width, 720 / it.bmp.height) * it.zoom, w = it.bmp.width * s, h = it.bmp.height * s;
    ctx.drawImage(it.bmp, (1280 - w) / 2 + it.dx, (720 - h) / 2 + it.dy, w, h);
  }
  const n = lines.length;
  if (it.key === "scene" && n) {
    abShade(ctx, 0, 330, 0, 500);
    lines.forEach((t, i) => abLine(ctx, it, t, i, n, { cy: 645 - (n - 1 - i) * 132, maxW: 1200, maxPx: 136 }));
  } else if (it.key === "text" && n) {
    abShade(ctx, 780, 0, 430, 0, 0.97);
    lines.forEach((t, i) => abLine(ctx, it, t, i, n, { cy: 720 * (i + 0.5) / n, maxW: 700, maxPx: 142, left: 36 }));
  } else if (it.key === "quote" && n) {
    abShade(ctx, 0, 215, 0, 125);
    abLine(ctx, it, lines[0], 0, n, { cy: 88, maxW: 1210, maxPx: 156 });
    if (lines[1]) { abShade(ctx, 0, 520, 0, 610); abLine(ctx, it, lines[1], 1, n, { cy: 640, maxW: 1210, maxPx: 130 }); }
  }
  it.st.textContent = !f ? "사진이 없습니다" : !n ? "문구를 넣어 주세요" : "";
  it.label.textContent = it.own ? it.own.name : abGen(it) ? "제작기가 만든 사진" : f ? "장면 1 사진을 쓰는 중" : "사진을 끌어다 놓으세요";
  it.del.hidden = !it.own;
  const can = state.gen?.thumbs?.some((t) => t.id === "ABC"[abItems.indexOf(it)]); it.make.hidden = !can; it.make.textContent = abGen(it) ? "사진 다시 만들기" : "사진 만들기";
  const ready = abItems.filter((x) => abPhoto(x) && x.ta?.value.trim()).length;
  $("#ab-state").textContent = ready ? `${ready}/3 준비됨` : ""; $("#ab-state").className = "state" + (ready === 3 ? " ok" : "");
}
const abRedraw = () => abItems.forEach(abDraw);

async function abSave(it, i) {
  await abDraw(it);
  const b = await new Promise((res) => it.cv.toBlob(res, "image/jpeg", 0.92)); // 유튜브 썸네일 한도(2MB)를 넘지 않게 JPG
  download(`썸네일_${i + 1}_${it.name}_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.jpg`, b);
}
// 놓은 칸부터 차례로 채움 (세 장을 한꺼번에 놓으면 1·2·3번에 하나씩)
function abTake(i, files) {
  const imgs = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name));
  if (!imgs.length) return toast("사진 파일을 넣어 주세요");
  if (imgs.length > 1) imgs.sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
  const from = imgs.length >= 3 ? 0 : i;
  imgs.slice(0, 3).forEach((f, k) => { const it = abItems[(from + k) % 3]; it.own = f; it.dx = it.pan[0]; it.dy = it.pan[1]; abDraw(it); });
  if (imgs.length > 1) toast(`사진 ${Math.min(3, imgs.length)}장을 이름 순서대로 나눠 넣었습니다${imgs.length > 3 ? " (앞의 세 장만)" : ""}`, 4500);
}
function initAB() {
  const box = $("#ab-list"); if (!box) return;
  abItems.forEach((it, i) => {
    it.cv = el("canvas", { width: 1280, height: 720 });
    it.ta = el("textarea", { rows: String(it.rows), placeholder: it.ph, "aria-label": it.name + " 문구" });
    it.ta.addEventListener("input", () => abDraw(it));
    it.label = el("span", {}, ""); it.st = el("small", { class: "ab-miss" }, "");
    const inp = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
    inp.addEventListener("change", () => { abTake(i, [...inp.files]); inp.value = ""; });
    it.del = el("button", { type: "button", class: "ab-reset", hidden: true }, "빼기");
    it.del.addEventListener("click", () => { it.own = null; abDraw(it); });
    it.make = el("button", { type: "button", class: "btn text", hidden: true }, "사진 만들기");
    it.make.addEventListener("click", async () => {
      if (!state.gen.key) return toast("설정에서 사진 키를 먼저 저장하세요");
      it.make.disabled = true; it.make.textContent = "만드는 중…"; const id = "T" + "ABC"[i], had = !!abGen(it);
      try { await genOne(id, had); if (state.gen.failed.has(id)) toast(state.gen.failed.get(id), 7000); else it.own = null; } catch (e) { toast(e.message, 7000); }
      it.make.disabled = false; abDraw(it);
    });
    const color = (c, label) => {
      const b = el("button", { type: "button", class: "ab-c", title: label, "aria-label": label }); b.style.background = AB_COLORS[c];
      b.addEventListener("pointerdown", (e) => e.preventDefault()); // 글자 고른 상태가 풀리지 않게
      b.addEventListener("click", () => {
        const t = it.ta.value.slice(it.ta.selectionStart, it.ta.selectionEnd).trim();
        if (!t || t.includes("\n")) return toast("문구 칸에서 한 줄 안의 글자를 끌어서 고른 뒤 색을 누르세요");
        it.spans = it.spans.filter((s) => s.t !== t).concat({ t, c }); abDraw(it);
      });
      return b;
    };
    const reset = el("button", { type: "button", class: "ab-reset" }, "색 처음대로"); reset.addEventListener("click", () => { it.spans = []; abDraw(it); });
    const zoom = el("input", { type: "range", min: "60", max: "250", value: "100" }); zoom.addEventListener("input", () => { it.zoom = +zoom.value / 100; abDraw(it); });
    const one = el("button", { type: "button", class: "btn ghost" }, "이 한 장만 저장");
    one.addEventListener("click", () => { if (!abPhoto(it) || !it.ta.value.trim()) return toast("사진과 문구를 먼저 넣어 주세요"); abSave(it, i); });
    const card = el("div", { class: "ab-card" },
      el("div", { class: "ab-h" }, el("b", {}, `${i + 1}. ${it.name}`), it.st), it.cv,
      el("div", { class: "row ab-photo" }, it.label, el("label", { class: "btn text" }, "바꾸기", inp), it.make, it.del),
      it.ta, el("small", {}, it.tip),
      el("div", { class: "row ab-tools" }, el("span", {}, "고른 글자 색"), color("w", "흰색"), color("y", "노랑"), color("r", "빨강"), reset),
      el("label", { class: "ab-zoom" }, "사진 크기", zoom),
      one);
    let grab = null;
    it.cv.addEventListener("pointerdown", (e) => { grab = { x: e.clientX, y: e.clientY, dx: it.dx, dy: it.dy }; it.cv.setPointerCapture(e.pointerId); });
    it.cv.addEventListener("pointermove", (e) => { if (!grab) return; const k = 1280 / it.cv.getBoundingClientRect().width; it.dx = grab.dx + (e.clientX - grab.x) * k; it.dy = grab.dy + (e.clientY - grab.y) * k; abDraw(it); });
    for (const ev of ["pointerup", "pointercancel"]) it.cv.addEventListener(ev, () => (grab = null));
    card.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); card.classList.add("over"); });
    card.addEventListener("dragleave", (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove("over"); });
    card.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); card.classList.remove("over"); abTake(i, [...e.dataTransfer.files]); });
    box.append(card);
  });
  $("#ab-save").onclick = async () => {
    const miss = abItems.filter((it) => !abPhoto(it) || !it.ta.value.trim()).map((it) => it.name);
    if (miss.length) return toast(`사진이나 문구가 빠졌습니다: ${miss.join(", ")}`, 5000);
    for (let i = 0; i < 3; i++) { await abSave(abItems[i], i); await sleep(400); }
    toast("썸네일 세 장을 저장했습니다. 크롬이 '여러 파일 다운로드'를 물으면 허용을 누르세요", 7000);
  };
  abRedraw();
}
initAB();
