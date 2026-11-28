// 인생이야기 제작기 ↔ Fish Audio 중계 (Cloudflare Worker)
// Cloudflare → Workers → 새 Worker 만들기 → 이 코드를 통째로 붙여넣고 배포(Deploy)
// API 키는 저장하지 않고 그대로 Fish Audio에 넘겨 줍니다.
const ALLOW = ["https://gud1955-sudo.github.io"];
export default {
  async fetch(req) {
    const origin = req.headers.get("Origin") || "";
    const ok = ALLOW.includes(origin) || origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1");
    const cors = {
      "Access-Control-Allow-Origin": ok ? origin : ALLOW[0],
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, model",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (!ok) return new Response("허용되지 않은 사이트", { status: 403, headers: cors });
    const u = new URL(req.url);
    if (u.pathname === "/" ) return new Response("ok", { headers: cors });
    const h = new Headers();
    for (const k of ["authorization", "content-type", "model"]) { const v = req.headers.get(k); if (v) h.set(k, v); }
    const r = await fetch("https://api.fish.audio" + u.pathname + u.search, {
      method: req.method, headers: h, body: req.method === "GET" ? undefined : req.body,
    });
    const out = new Headers(cors);
    const ct = r.headers.get("content-type"); if (ct) out.set("Content-Type", ct);
    return new Response(r.body, { status: r.status, headers: out });
  },
};
