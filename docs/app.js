/* Terminal: lee docs/data/*.json (generados por GitHub Actions) y arma las pestañas. Sin dependencias. */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const NF = (d) => new Intl.NumberFormat("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? "—" : NF(d).format(v));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const cls = (v) => (v === null || v === undefined ? "na" : v > 0.0001 ? "up" : v < -0.0001 ? "down" : "flat");
  const chg = (v, d = 2, suf = "%") => (v === null || v === undefined ? `<span class="na">—</span>` : `<span class="${cls(v)}">${v > 0 ? "+" : ""}${fmt(v, d)}${suf}</span>`);
  // para indicadores donde subir es malo (riesgo país): mismo número, colores invertidos
  const chgInv = (v, d = 2, suf = "%") => chg(v, d, suf).replace(/class="(up|down)"/, (m, c) => `class="${c === "up" ? "down" : "up"}"`);
  const dec = (v) => (v === null || v === undefined ? 2 : Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 10 ? 2 : 3);
  const hhmm = (iso) => { if (!iso) return "—"; const d = new Date(iso); return isNaN(d) ? "—" : d.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }); };
  const dmy = (iso) => { if (!iso) return "—"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${y.slice(2)}`; };

  let P = {}, D = {};
  const blk = (src, name) => (src[name] && src[name].data) ?? null;
  const meta = (src, name) => src[name] || {};

  function panel(title, inner, opts = {}) {
    const m = opts.meta || {};
    const stale = m.stale ? `<span class="stale-dot" title="Dato viejo: ${esc(m.error || "la fuente no respondió")}"></span>` : "";
    const src = opts.src ?? (m.source ? `${esc(m.source)} · ${hhmm(m.updated)}` : "");
    const tip = String(src).replace(/<[^>]*>/g, "");
    return `<section class="panel ${opts.lead ? "lead" : ""}"><h2><span>${esc(title)}${stale}</span><span class="src" title="${tip}">${src}</span></h2><div class="body">${inner}</div></section>`;
  }
  // papeles que no operaron en la rueda: ticker con etiqueta "s/op" y fila atenuada
  const tk = (r) => `${esc(r.ticker)}${r.opero === false ? `<span class="sinop-tag" title="No operó en la rueda de hoy: el precio es el último conocido">s/op</span>` : ""}`;
  const fila = (r, celdas) => { if (r.opero === false) celdas.cls = "sinop"; if (r.flujos || r.cond || r.tipo === "TAMAR" || r.tipo === "Dólar linked") { celdas.tk = r.ticker; celdas.cls = `${celdas.cls || ""} clic`.trim(); } return celdas; };
  const table = (head, rows, left = []) => rows.length
    ? `<div class="scroll${rows.length > 15 ? " larga" : ""}"><table><thead><tr>${head.map((h, i) => `<th${left.includes(i) ? ' class="txt"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr${r.cls ? ` class="${r.cls}"` : ""}${r.tk ? ` data-tk="${esc(r.tk)}" title="Ver ficha"` : ""}${r.emp ? ` data-emp="${esc(r.emp)}" title="Ver ficha"` : ""}${r.acc ? ` data-acc="${esc(r.acc)}" title="Ver ficha"` : ""}${r.ind ? ` data-ind="${esc(r.ind)}" title="Ver interpretación"` : ""}>${r.map((c, i) => `<td${left.includes(i) ? ' class="txt"' : ""}>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<div class="empty">Sin datos todavía.</div>`;
  const byId = (arr, id) => (arr || []).find((x) => x.id === id) || {};

  // errores aislados: si un bloque falla, en su lugar aparece un aviso y el resto de la pestaña se dibuja igual
  const ERR_UI = []; window.__errUI = ERR_UI;
  const errCaja = (nombre, e) => { ERR_UI.push(`${nombre}: ${(e && e.message) || e}`); console.error(nombre, e);
    return `<div class="empty err-ui">No se pudo dibujar ${esc(nombre)} (${esc((e && e.message) || e)}). El resto sigue funcionando.</div>`; };
  const seguro = (nombre, fn, alt) => { try { return fn(); } catch (e) { const h = errCaja(nombre, e); return alt ? alt(h) : h; } };
  const envolver = (nombre, f, alt) => (...a) => seguro(nombre, () => f(...a), alt);

  // filas de precio: nombre, último, variaciones elegidas
  // inv: subir es mala señal (volatilidad), la suba va en rojo
  const priceRows = (items, cols, inv) => (items || []).map((i) => [
    `${esc(i.nombre)}${i.unidad ? `<span class="sub">${esc(i.unidad)}</span>` : ""}`,
    fmt(i.last, dec(i.last)), ...cols.map((c) => (inv ? chgInv : chg)(i[c])),
  ]);
  const VARS = { d: "Día", w: "Sem", m: "Mes", y: "Año" };

  /* ---------- Gráfico de dispersión/curva (SVG propio) ---------- */
  // Ubica etiquetas sin que se pisen: prueba arriba, abajo y más lejos; si no entra a la derecha, la pone a la izquierda.
  function etiquetador(xmax) {
    const cajas = [];
    const choca = (b) => cajas.some((c) => b.x < c.x + c.w && b.x + b.w > c.x && b.y < c.y + c.h && b.y + b.h > c.y);
    return (x, y, txt) => {
      const w = txt.length * 6.4 + 2, h = 11;
      for (const dy of [-7, 14, -19, 26, -31, 38]) for (const izq of [false, true]) {
        const bx = izq ? x - 5 - w : x + 5;
        if (!izq && bx + w > xmax) continue;
        const b = { x: bx, y: y + dy - 9, w, h };
        if (!choca(b)) { cajas.push(b); return `<text class="lbl" x="${izq ? x - 5 : x + 5}" y="${y + dy}" ${izq ? 'text-anchor="end"' : ""}>${esc(txt)}</text>`; }
      }
      return "";  // si no hay lugar, se omite la etiqueta (el valor sigue en el tooltip del punto)
    };
  }
  // ajuste logarítmico y = a + b·ln(x) con los papeles que operaron (los "s/op" no deforman la curva)
  function ajusteLog(ps) {
    const v = ps.filter((p) => !p.sinop);
    if (v.length < 3) return null;
    const xs = v.map((p) => Math.log(Math.max(p.x, 0.05))), ys = v.map((p) => p.y), n = xs.length;
    const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
    const b = xs.reduce((acc, x, i) => acc + (x - mx) * (ys[i] - my), 0) / (xs.reduce((acc, x) => acc + (x - mx) ** 2, 0) || 1);
    return { f: (x) => my - b * mx + b * Math.log(Math.max(x, 0.05)), xa: ps[0].x, xb: ps[ps.length - 1].x };
  }
  const punto = (cls, cx, cy, r, sinop, tip) => `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${r}" ${sinop ? 'fill-opacity="0" stroke-width="1.5"' : ""}><title>${esc(tip)}${sinop ? " · no operó hoy" : ""}</title></circle>`;

  function curve(series, o) {
    const W = 640, H = 260, L = 46, R = 40, T = 14, B = 34;
    const pts = series.flatMap((s) => s.points).filter((p) => p.x != null && p.y != null);
    if (!pts.length) return `<div class="empty">Sin datos para la curva.</div>`;
    let x0 = o.xmin ?? Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
    const py = (y1 - y0) * 0.15 || 0.5; y0 -= py; y1 += py; if (x1 === x0) x1 = x0 + 1;
    const fx = o.xfn || ((v) => v);
    const X = (v) => L + ((fx(v) - fx(x0)) / (fx(x1) - fx(x0))) * (W - L - R);
    const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    const yt = niceTicks(y0, y1, 5);
    const xt = o.xticks || niceTicks(x0, x1, 6);
    let g = yt.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t, o.ydec ?? 1)}</text>`).join("");
    const xdec = !o.xticks && xt.length > 1 && xt[1] - xt[0] < 1 ? 1 : 0;
    g += xt.map((t) => `<text x="${X(t.v ?? t)}" y="${H - B + 16}" text-anchor="middle">${esc(t.l ?? fmt(t, xdec))}</text>`).join("");
    g += `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">${esc(o.xlabel || "")}</text>`;
    g += `<text x="12" y="${T + 4}" transform="rotate(-90 12 ${T + 4})" text-anchor="end">${esc(o.ylabel || "")}</text>`;
    const etiquetas = [];
    series.forEach((s) => {
      const ps = s.points.filter((p) => p.x != null && p.y != null).sort((a, b) => a.x - b.x);
      if (s.fit) {
        const aj = ajusteLog(ps);
        if (aj) g += `<polyline class="${s.cls}" fill="none" stroke-width="${s.ghost ? 1.4 : 2}" stroke-opacity="${s.ghost ? 0.8 : 0.55}" ${s.ghost ? 'stroke-dasharray="5 4"' : ""} points="${Array.from({ length: 40 }, (_, k) => { const x = aj.xa + (aj.xb - aj.xa) * k / 39; return `${X(x)},${Y(aj.f(x))}`; }).join(" ")}"/>`;
      }
      if (s.line && ps.length > 1) g += `<polyline class="${s.cls}" fill="none" stroke-width="${s.ghost ? 1 : 2}" ${s.ghost ? 'stroke-dasharray="4 4"' : ""} points="${ps.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}"/>`;
      if (!s.nodots) g += ps.map((p) => punto(s.cls, X(p.x), Y(p.y), s.ghost ? 2.5 : 3.5, p.sinop, `${p.label || ""} ${fmt(p.y, o.tdec ?? 2)}${o.ysuf ?? "%"}`)).join("");
      if (!s.ghost && !s.nolabel) ps.forEach((p) => { if (p.label) etiquetas.push([X(p.x), Y(p.y), p.label]); });
    });
    const pon = etiquetador(W - 2);
    g += etiquetas.sort((a, b) => a[0] - b[0]).map(([x, y, t]) => pon(x, y, t)).join("");
    const leg = series.filter((s) => s.name).length > 1 ? `<div class="legend">${series.filter((s) => s.name).map((s) => `<span class="${s.cls}"><i></i>${esc(s.name)}</span>`).join("")}</div>` : "";
    return `${leg}<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "curva")}">${g}</svg></div>`;
  }
  // barras horizontales (valores con signo), ordenadas como vienen
  function barrasH(items, suf = "") {
    const W = 640, fila = 22, T = 6, L = 70, R = 84, H = T * 2 + fila * items.length;
    const lo = Math.min(0, ...items.map((x) => x.v)), hi = Math.max(0, ...items.map((x) => x.v)), span = hi - lo || 1;
    const X = (v) => L + ((v - lo) / span) * (W - L - R);
    const g = items.map((x, i) => { const y = T + i * fila, a = X(Math.min(0, x.v)), b = X(Math.max(0, x.v));
      return `<text x="${L - 8}" y="${y + 15}" text-anchor="end">${esc(x.label)}</text><rect class="${x.v < 0 ? "bneg" : "bpos"}" x="${a}" y="${y + 4}" width="${Math.max(1, b - a)}" height="${fila - 8}" rx="3"><title>${esc(`${x.label}${x.nombre ? " · " + x.nombre : ""}: ${fmt(x.v, 0)}${suf}`)}</title></rect>
        <text x="${W - 4}" y="${y + 15}" text-anchor="end" class="bval">${x.v > 0 ? "+" : ""}${fmt(x.v, 0)}${suf}</text>`; }).join("");
    return `<div class="chart barras"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="barras"><line class="grid" x1="${X(0)}" x2="${X(0)}" y1="0" y2="${H}"/>${g}</svg></div>`;
  }
  function niceTicks(a, b, n) {
    const span = b - a, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || mag * 10;
    const out = []; for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }

  /* ---------- Gráfico con dos ejes: tasa (izquierda) y pesos por dólar (derecha) ---------- */
  function curvaDoble(izq, der, o) {
    const W = 640, H = 280, L = 46, R = 56, T = 14, B = 34;
    const pi = izq.flatMap((s) => s.points), pd = der.flatMap((s) => s.points);
    if (!pi.length) return `<div class="empty">Sin datos para la curva.</div>`;
    const x0 = 0, x1 = Math.max(...pi.map((p) => p.x), ...pd.map((p) => p.x)) * 1.03;
    const rango = (ps) => { let a = Math.min(...ps.map((p) => p.y)), b = Math.max(...ps.map((p) => p.y)); const m = (b - a) * 0.12 || 1; return [a - m, b + m]; };
    const [a0, a1] = rango(pi), [b0, b1] = pd.length ? rango(pd) : [0, 1];
    const X = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
    const YA = (v) => T + (1 - (v - a0) / (a1 - a0)) * (H - T - B), YB = (v) => T + (1 - (v - b0) / (b1 - b0)) * (H - T - B);
    let g = niceTicks(a0, a1, 5).map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${YA(t)}" y2="${YA(t)}"/><text x="${L - 6}" y="${YA(t) + 4}" text-anchor="end">${fmt(t, 2)}</text>`).join("");
    if (pd.length) g += niceTicks(b0, b1, 5).map((t) => `<text x="${W - R + 6}" y="${YB(t) + 4}" text-anchor="start">${fmt(t, 0)}</text>`).join("");
    g += niceTicks(x0, x1, 6).map((t) => `<text x="${X(t)}" y="${H - B + 16}" text-anchor="middle">${fmt(t, 0)}</text>`).join("");
    g += `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">${esc(o.xlabel || "")}</text>`;
    g += `<text x="12" y="${T + 4}" transform="rotate(-90 12 ${T + 4})" text-anchor="end">${esc(o.ylabel || "")}</text>`;
    g += `<text x="${W - 6}" y="${T + 4}" transform="rotate(-90 ${W - 6} ${T + 4})" text-anchor="end">${esc(o.ylabel2 || "")}</text>`;
    const etiquetas = [];
    const dibujar = (s, Y, suf, dec) => {
      const ps = s.points.filter((p) => p.x != null && p.y != null).sort((a, b) => a.x - b.x);
      let h = "";
      if (s.fit) {
        const aj = ajusteLog(ps);
        if (aj) h += `<polyline class="${s.cls}" fill="none" stroke-width="${s.ghost ? 1.4 : 2}" stroke-opacity="${s.ghost ? 0.8 : 0.55}" ${s.ghost ? 'stroke-dasharray="5 4"' : ""} points="${Array.from({ length: 40 }, (_, k) => { const x = aj.xa + (aj.xb - aj.xa) * k / 39; return `${X(x)},${Y(aj.f(x))}`; }).join(" ")}"/>`;
      }
      if (s.line && ps.length > 1) h += `<polyline class="${s.cls}" fill="none" stroke-width="${s.ghost ? 1 : 2}" ${s.ghost ? 'stroke-dasharray="4 4"' : ""} points="${ps.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}"/>`;
      if (!s.nodots) h += ps.map((p) => punto(s.cls, X(p.x), Y(p.y), s.small ? 2.5 : 3.5, p.sinop, `${p.label || ""} ${fmt(p.y, dec)}${suf}`)).join("");
      if (s.labels) ps.forEach((p) => { if (p.label) etiquetas.push([X(p.x), Y(p.y), p.label]); });
      return h;
    };
    izq.forEach((s) => { g += dibujar(s, YA, "%", 2); });
    der.forEach((s) => { g += dibujar(s, YB, "", 0); });
    const pon = etiquetador(W - R);
    g += etiquetas.sort((a, b) => a[0] - b[0]).map(([x, y, t]) => pon(x, y, t)).join("");
    const leg = `<div class="legend">${[...izq.map((s) => [s, "eje izq."]), ...der.map((s) => [s, "eje der."])].map(([s, e]) => `<span class="${s.cls}"><i class="${s.cls}"></i>${esc(s.name)} <span class="na">(${e})</span></span>`).join("")}</div>`;
    return `${leg}<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "curva")}">${g}</svg></div>`;
  }

  /* ---------- Fed: probabilidades de la próxima reunión ---------- */
  function fedOutlook(i = 0) {
    const ev = (blk(P, "fed_probs") || [])[i];
    const fed = blk(D, "fed");
    if (!ev || !fed || !fed.rango) return null;
    const hi = fed.rango[1];
    // Los umbrales de Kalshi KXFED se refieren al techo del rango. Tramo "desde s" = techo s+0,25.
    let cut = ev.prob_debajo || 0, hold = 0, hike = 0, esperado = (ev.prob_debajo || 0) * ev.debajo_de;
    for (const t of ev.tramos) {
      const techo = +(t.desde + 0.25).toFixed(2);
      esperado += t.prob * techo;
      if (techo < hi - 0.001) cut += t.prob; else if (Math.abs(techo - hi) < 0.001) hold += t.prob; else hike += t.prob;
    }
    const tot = cut + hold + hike || 100;
    return { ev, cut, hold, hike, esperado: esperado / tot };
  }

  /* ---------- Vistas ---------- */

  /* ---------- Qué se movió hoy: mayores subas y bajas del día entre todos los activos ---------- */
  const GRUPO = { indices_eeuu: "Índice", futuros: "Futuro", volatilidad: "Volatilidad", indices_mundo: "Índice", monedas: "Moneda", commodities: "Commodity",
    cripto: "Cripto", argentina: "Índice AR", sectores: "Sector EE.UU.", bonos_etf: "ETF bonos", adrs: "ADR", megacaps_eeuu: "Acción EE.UU.", megacaps_global: "Acción global", empresas_seleccion: "Tu selección" };
  // volatilidad diaria típica cuando no hay historia propia (letras y bonos en pesos)
  const SD_TIPO = { LECAP: 0.15, BONCAP: 0.25, CER: 0.4, TAMAR: 0.3, "Bono $": 0.3 };
  function movers() {
    const mk = blk(P, "markets") || {}, arm = blk(P, "ar_market") || {};
    const seen = new Set(), all = [];
    const add = (nombre, tipo, d, key, abre, sd) => {
      if (d == null || !isFinite(d) || Math.abs(d) > 40 || seen.has(key)) return;
      seen.add(key);
      const s = sd && sd > 0.05 ? sd : SD_TIPO[tipo] ?? null;
      all.push({ nombre, tipo, d, abre, z: s ? d / s : null });
    };
    const empresa = new Set(["megacaps_eeuu", "megacaps_global", "empresas_seleccion"]), al = arm.adr_local || {};
    for (const [g, arr] of Object.entries(mk)) for (const r of arr || []) add(r.nombre, GRUPO[g] || g, r.d, "Y:" + r.id,
      empresa.has(g) ? `data-emp="${esc(r.id)}"` : g === "adrs" && al[r.id] ? `data-acc="${esc(al[r.id])}"` : "", r.sd);
    for (const r of [...(arm.panel_lider || []), ...(arm.acciones || []), ...(arm.panel_general || [])]) add(r.ticker, "Acción AR", r.d, "A:" + r.ticker, `data-acc="${esc(r.ticker)}"`, r.sd);
    for (const r of [...(arm.soberanos || []), ...(arm.bopreal || [])]) add(r.ticker, "Bono USD", r.d, "B:" + r.ticker, `data-tk="${esc(r.ticker)}"`, r.sd);
    for (const r of [...(arm.pesos_fija || []), ...(arm.cer_tamar || [])]) add(r.ticker, r.tipo || "Bono $", r.d, "P:" + r.ticker, `data-tk="${esc(r.ticker)}"`, r.sd);
    if (!all.length) return "";
    // orden: cuántas veces su movimiento diario habitual se movió hoy (así un bono que se mueve 3 veces lo normal
    // aparece antes que una cripto que se mueve 4% en un día común)
    const conZ = all.filter((r) => r.z != null), ord = [...conZ].sort((a, b) => b.z - a.z);
    const li = (r) => `<li ${r.abre ? `${r.abre} class="clic" title="Ver ficha"` : ""}><span>${esc(r.nombre)}<span class="sub">${esc(r.tipo)}</span></span><span>${chg(r.d)}<span class="sub" title="Veces su movimiento diario habitual (desvío de las últimas 60 ruedas)">${fmt(Math.abs(r.z), 1)}×</span></span></li>`;
    const nUp = all.filter((r) => r.d > 0).length;
    return `<section class="panel lead movers"><h2>Qué se movió hoy <span class="src">${all.length} activos · ${nUp} suben, ${all.length - nUp} bajan o sin cambio</span></h2>
      <div class="mv-grid"><div><h3>Mayores subas</h3><ul class="mv">${ord.filter((r) => r.z > 0).slice(0, 6).map(li).join("")}</ul></div>
      <div><h3>Mayores bajas</h3><ul class="mv">${ord.filter((r) => r.z < 0).slice(-6).reverse().map(li).join("")}</ul></div></div>
      <div class="note">Ordenados por movimiento inusual: "3,0×" = se movió 3 veces lo que se mueve en un día normal (desvío de sus últimas 60 ruedas).</div></section>`;
  }

  /* ---------- Carry en pesos: cuánto paga quedarse en pesos y contra qué dólar se pierde ---------- */
  function carryPesos() {
    const arm = blk(P, "ar_market") || {}, rem = blk(D, "rem") || {}, remM = rem.ipc_mensual || [];
    const cot = (blk(P, "dolares") || {}).cotizaciones || [], ban = blk(D, "bandas"), ipm = (blk(D, "ipc") || {}).mensual;
    const a35 = byId(cot, "mayorista").venta;
    const remHasta = (vto) => { const v = remM.filter((r) => r.mes <= vto.slice(0, 7)); return v.length ? v.reduce((a, r) => a + r.mediana, 0) / v.length : null; };
    const techoAl = (dias) => (ban && ban.techo && ipm != null ? ban.techo * Math.pow(1 + ipm / 100, dias / 30.4) : null);
    const futPts = ((blk(D, "futuros_dolar") || {}).contratos || []).filter((c) => c.precio && c.vto)
      .map((c) => ({ x: Math.round((new Date(c.vto + "T12:00:00-03:00") - Date.now()) / 864e5), y: c.precio })).filter((p) => p.x > 0).sort((a, b) => a.x - b.x);
    const futAl = (d) => { for (let i = 0; i < futPts.length - 1; i++) { const a = futPts[i], b = futPts[i + 1]; if (d >= a.x && d <= b.x) return a.y + (b.y - a.y) * (d - a.x) / (b.x - a.x); } return null; };
    const mens = (ratio, dias) => (ratio && dias > 0 ? (Math.pow(ratio, 30 / dias) - 1) * 100 : null);
    const rows = (arm.pesos_fija || []).filter((r) => r.precio && r.pago_final && r.tem != null && r.dias >= 20).sort((a, b) => a.dias - b.dias).map((r) => {
      const inf = remHasta(r.vto), real = inf != null ? ((1 + r.tem / 100) / (1 + inf / 100) - 1) * 100 : null;
      const eq = a35 ? a35 * r.pago_final / r.precio : null, fu = futAl(r.dias), te = techoAl(r.dias);
      const devFut = fu && a35 ? mens(fu / a35, r.dias) : null, devTecho = te && a35 ? mens(te / a35, r.dias) : null;
      return { r, inf, real, eq, fu, te, devFut, devTecho, vsFut: eq && fu ? (eq / fu - 1) * 100 : null, vsTecho: eq && te ? (eq / te - 1) * 100 : null };
    });
    const ref = [...rows].sort((a, b) => Math.abs(a.r.dias - 90) - Math.abs(b.r.dias - 90))[0] || null;   // letra de referencia: ~3 meses
    return { rows, ref, a35, techoHoy: ban?.techo, distTecho: ban?.techo && a35 ? (ban.techo / a35 - 1) * 100 : null, ipm };
  }

  /* ---------- Interpretación de indicadores (clic en el tablero de riesgo y en condiciones financieras) ---------- */
  // Cada indicador: qué es, cómo se lee, qué dice hoy (reglas fijas con los datos del momento) y qué implica.
  function datosIndicador(id, arg) {
    const mk = blk(P, "markets") || {}, all = Object.values(mk).flat(), by = (x) => all.find((r) => r.id === x) || {};
    const ta = blk(D, "tablero_ar") || {}, rp = blk(D, "riesgo_pais") || {}, ts = blk(D, "treasuries") || {};
    const cf = Object.fromEntries((blk(D, "condiciones_fin") || []).map((r) => [r.id, r]));
    const br = (blk(P, "dolares") || {}).brechas || {}, c = carryPesos();
    const ctx = (x, live) => (x ? { valor: live ?? x.valor, d_mes: x.d_mes, pctl: x.pctl12, min: x.min12, max: x.max12, serie: x.serie, fecha: x.fecha } : live != null ? { valor: live } : null);
    const mkt = (r) => (r.last != null ? { valor: r.last, d_mes_pct: r.m, pctl: r.p12, serie: r.spark, fecha: r.date } : null);
    const cfr = (x) => (x ? { valor: x.valor, d_mes: x.d_mes, d_sem: x.d_sem, pctl: x.pctl12, min: x.min12, max: x.max12, serie: x.serie, fecha: x.fecha } : null);
    return {
      rp: ctx(rp.ctx, rp.last), brecha: ctx(ta.brecha, br.ccl_a3500), dist_techo: ctx(ta.dist_techo, c.distTecho), reservas: ctx(ta.reservas),
      compras: ctx(ta.compras20), tasa_real: c.ref && c.ref.real != null ? { valor: c.ref.real, carry: c } : null, ust10: ctx(ts.ctx_10y),
      hy: cfr(cf.BAMLH0A0HYM2), ig: cfr(cf.BAMLC0A0CM), real10: cfr(cf.DFII10), be10: cfr(cf.T10YIE), pend: cfr(cf.T10Y2Y), nfci: cfr(cf.NFCI),
      dxy: mkt(by("DXY")), vix: mkt(by("VIX")), brent: mkt(by("BRENT")), soja: mkt(by("SOJA")), liq: cfr(cf.LIQ_FED),
      ley: id === "ley" ? datosLey(arg) : null, sorp_ipc: id === "sorp_ipc" ? datosSorpIpc() : null,
    }[id];
  }
  // diferencial de TIR ley local − ley NY de un par: historia de la ficha diaria y valor de hoy con los precios en vivo
  function datosLey(loc) {
    const h = (((blk(D, "fichas_bonos") || {}).ley) || []).find((x) => x.local === loc); if (!h) return null;
    const sob = (blk(P, "ar_market") || {}).soberanos || [], a = sob.find((r) => r.ticker === h.local), b = sob.find((r) => r.ticker === h.ny);
    const vivo = a && b && a.tir != null && b.tir != null ? (a.tir - b.tir) * 100 : null;
    return { valor: vivo ?? h.valor, d_mes: h.d_mes, pctl: h.pctl12, min: h.min12, max: h.max12, serie: h.serie, fecha: h.fecha, par: h };
  }
  function datosSorpIpc() {
    const s = (blk(D, "sorpresas") || {}).ar || {}, f = s.ipc || []; if (!f.length) return null;
    const u = f[f.length - 1], ult6 = f.slice(-6);
    return { valor: u.sorpresa, ult: u, prom6: ult6.reduce((a, x) => a + x.sorpresa, 0) / ult6.length, n6: ult6.length,
      arriba: ult6.filter((x) => x.sorpresa > 0).length, serie: f.map((x) => x.sorpresa), proximo: s.proximo, fecha: u.mes + "-01" };
  }
  const pb = (v) => `${fmt(v, 0)} pb`, pc = (v, d = 1) => `${fmt(v, d)}%`;
  const tramo = (v, cortes) => { for (const [lim, txt] of cortes) if (v < lim) return txt; return cortes[cortes.length - 1][1]; };
  const INDIC = {
    rp: { nombre: "Riesgo país", u: pb, dir: "malo",
      que: "Diferencia de tasa (en puntos básicos; 100 pb = 1 punto porcentual) que pagan los bonos argentinos en dólares sobre los del Tesoro de EE.UU. Lo calcula JP Morgan (EMBI) y es la medida más usada del riesgo de crédito del país.",
      leer: "Más alto = el mercado ve más riesgo de que Argentina no pague y le exige más rendimiento. Por debajo de ~500 pb un país suele poder refinanciar deuda en el mercado internacional; por encima de ~800 pb el acceso queda cerrado en la práctica.",
      hoy: (x) => [tramo(x.valor, [[500, "Está en zona de acceso al mercado: Argentina podría colocar deuda nueva a tasas razonables."], [800, "Está en zona intermedia: el mercado todavía cobra una prima alta y emitir deuda nueva sería caro."], [1e9, "Está en zona de estrés: con este nivel el acceso al financiamiento internacional queda cerrado."]]),
        x.d_mes != null ? (x.d_mes > 50 ? `Empeoró fuerte en el mes (+${fmt(x.d_mes, 0)} pb).` : x.d_mes < -50 ? `Mejoró fuerte en el mes (${fmt(x.d_mes, 0)} pb).` : `Se movió poco en el mes (${x.d_mes > 0 ? "+" : ""}${fmt(x.d_mes, 0)} pb).`) : ""],
      implica: () => { const g = ((blk(P, "ar_market") || {}).soberanos || []).find((r) => r.ticker === "GD35");
        return `Es el principal motor de precio de los bonos en dólares (AL/GD): cuando sube, caen. Como referencia, ${g && g.dur_mod ? `el GD35 tiene una duration de ${fmt(g.dur_mod, 1)}: 100 pb de suba del riesgo país le restan ~${fmt(g.dur_mod, 1)}% de precio` : "un bono largo pierde cerca de 5-7% de precio por cada 100 pb de suba"}. También mueve a las acciones argentinas, en especial bancos.`; } },
    brecha: { nombre: "Brecha CCL / oficial", u: (v) => pc(v, 1), dir: "malo",
      que: "Diferencia porcentual entre el dólar contado con liquidación (el que se usa para sacar dólares del país vía bonos o acciones) y el mayorista oficial (A3500).",
      leer: "Una brecha baja indica un mercado cambiario normalizado y poca demanda de cobertura. Si sube, el mercado anticipa presión sobre el oficial (devaluación) o hay restricciones que encarecen el dólar libre.",
      hoy: (x) => [tramo(x.valor, [[10, "Brecha baja: el mercado cambiario funciona casi unificado y no hay señales de presión fuerte."], [25, "Brecha moderada: hay algo de demanda de cobertura por encima del oficial."], [1e9, "Brecha alta: señal de desconfianza en el tipo de cambio oficial o de restricciones fuertes."]]),
        x.d_mes != null ? `En el mes ${x.d_mes > 0.5 ? "se amplió" : x.d_mes < -0.5 ? "se achicó" : "casi no cambió"} (${x.d_mes > 0 ? "+" : ""}${fmt(x.d_mes, 1)} puntos).` : ""],
      implica: () => "Afecta a todo lo que se valúa en CCL: CEDEARs, ADRs y bonos en dólares cable. Con brecha baja, comprar dólar MEP o CCL cuesta casi lo mismo que el oficial; si se amplía, los CEDEARs y acciones en pesos suben aunque su precio en dólares no cambie." },
    dist_techo: { nombre: "Distancia al techo de la banda", u: (v) => pc(v, 1), dir: "bueno",
      que: "Cuánto podría subir el dólar mayorista antes de llegar al techo de la banda cambiaria, el nivel a partir del cual el BCRA vende dólares para contenerlo. El techo se ajusta cada mes por la inflación pasada.",
      leer: "Más distancia = más colchón: el dólar puede subir bastante sin forzar al BCRA a intervenir. Cerca del techo, cualquier presión obliga al BCRA a vender reservas y crece el riesgo de un cambio de régimen.",
      hoy: (x) => [tramo(x.valor, [[5, "El mayorista está muy cerca del techo: zona de riesgo, el BCRA podría tener que vender reservas."], [15, "Distancia intermedia: hay margen, pero un shock podría acercarlo al techo."], [1e9, "Distancia holgada: el dólar tiene mucho espacio para subir dentro de la banda."]])],
      implica: () => "Es clave para el carry en pesos: con mucho colchón, una LECAP puede ganarle al dólar incluso si este sube bastante. Mirá en AR Pesos el \"dólar de equilibrio\" de cada letra contra el techo estimado." },
    reservas: { nombre: "Reservas brutas del BCRA", u: (v) => `US$ ${fmt(v / 1000, 1)} mil M`, dir: "bueno",
      que: "Todos los activos en moneda extranjera del BCRA (dólares, oro, DEG, etc.). Son brutas: incluyen dólares que no son de libre disponibilidad, como el swap con China o los encajes de los depósitos en dólares.",
      leer: "Suben con compras del BCRA, desembolsos de organismos y colocaciones de deuda; bajan con pagos de deuda e intervención en el mercado. Importa más la tendencia que el nivel, y las reservas netas (sin pasivos de corto plazo) son bastante menores.",
      hoy: (x) => [x.d_mes != null ? `En el último mes ${x.d_mes > 0 ? "subieron" : "bajaron"} US$ ${fmt(Math.abs(x.d_mes), 0)} M.` : "", x.pctl != null ? (x.pctl >= 80 ? "Están cerca del máximo del último año." : x.pctl <= 20 ? "Están cerca del mínimo del último año: conviene seguir de cerca los próximos pagos de deuda." : "Están en la zona media de su rango del año.") : ""],
      implica: () => "Son el respaldo para pagar la deuda en dólares: una caída sostenida suele presionar el riesgo país y los bonos AL/GD. Las bajas puntuales por pago de deuda (enero y julio) son esperables y no son señal de alarma por sí solas." },
    compras: { nombre: "Compras del BCRA (20 ruedas)", u: (v) => `US$ ${fmt(v, 0)} M`, dir: "bueno",
      que: "Suma de los dólares que el BCRA compró (o vendió, si es negativo) en el mercado de cambios en las últimas 20 ruedas, aproximadamente un mes.",
      leer: "Positivo: el BCRA acumula reservas comprando el excedente de dólares del mercado. Negativo: está vendiendo para sostener el tipo de cambio.",
      hoy: (x) => [x.valor > 0 ? `El BCRA viene comprando: US$ ${fmt(x.valor, 0)} M en el último mes.` : `El BCRA viene vendiendo: US$ ${fmt(-x.valor, 0)} M en el último mes.`, x.d_mes != null ? `El ritmo ${x.d_mes > 0 ? "aumentó" : "bajó"} respecto del mes anterior (${x.d_mes > 0 ? "+" : ""}${fmt(x.d_mes, 0)} M).` : ""],
      implica: () => "Compras sostenidas fortalecen las reservas y bajan el riesgo país; si el BCRA pasa a vender, es señal de presión cambiaria. La estacionalidad importa: entre abril y julio entran los dólares de la cosecha gruesa." },
    tasa_real: { nombre: "Tasa real en pesos", u: (v) => `${fmt(v, 2)}% mensual`, dir: "bueno",
      que: "Lo que paga por mes la LECAP de referencia (unos 3 meses) por encima de la inflación que esperan los analistas del REM del BCRA para ese período.",
      leer: "Positiva: los pesos en tasa fija le ganan a la inflación esperada. Negativa: los pesos pierden poder de compra y aumenta el incentivo a dolarizarse.",
      hoy: (x) => { const r = x.carry.ref; return [`La ${r.r.ticker} (${r.r.dias} días) paga ${pct(r.r.tem, 2)} mensual contra una inflación esperada de ${pct(r.inf, 2)}: tasa real de ${pct(x.valor, 2)} mensual.`,
        tramo(x.valor, [[0, "Es negativa: estar en pesos a tasa fija no compensa la inflación esperada."], [1, "Es positiva y moderada: compensa la inflación con un margen razonable."], [1e9, "Es alta: atractiva para el carry, aunque tasas reales muy altas suelen reflejar desconfianza o una política monetaria muy dura."]]),
        r.devFut != null ? `El dólar futuro descuenta ${pct(r.devFut, 2)} de devaluación mensual: la letra ${r.r.tem > r.devFut ? "le gana" : "le pierde"} a cubrirse con futuro.` : ""]; },
      implica: () => "Es el centro de la decisión pesos vs. dólares. Con tasa real positiva y mucho colchón contra el techo de la banda, el carry en pesos suele convenir; con tasa real negativa, conviene cubrirse (dólar, dólar linked o CER)." },
    ust10: { nombre: "Treasury 10 años", u: (v) => pc(v, 2), dir: "malo",
      que: "Rendimiento del bono del Tesoro de EE.UU. a 10 años: la tasa de referencia del mundo para valuar activos de largo plazo.",
      leer: "Si sube, se encarece el financiamiento global y bajan los precios de bonos y acciones (sobre todo las de crecimiento y las de emergentes). Combina expectativa de inflación y tasa real.",
      hoy: (x) => [tramo(x.valor, [[4, "Nivel bajo para la última década reciente: entorno favorable para activos de riesgo."], [5, "Nivel intermedio-alto: el costo del dinero en el mundo es alto."], [1e9, "Nivel alto: presiona a emergentes y a las acciones de mayor valuación."]]), x.d_mes != null ? `En el mes ${x.d_mes > 0 ? "subió" : "bajó"} ${fmt(Math.abs(x.d_mes * 100), 0)} pb.` : ""],
      implica: () => "Los bonos argentinos rinden riesgo país + Treasury: una suba del 10 años encarece la refinanciación de Argentina y presiona los AL/GD aun si el riesgo país no cambia." },
    hy: { nombre: "Spread high yield EE.UU.", u: pb, dir: "malo",
      que: "Rendimiento extra que pagan los bonos corporativos de peor calificación de EE.UU. sobre los Treasuries (índice de ICE BofA).",
      leer: "Es el mejor termómetro del apetito por riesgo de crédito: si sube, los inversores piden más por prestar a deudores riesgosos, algo que suele preceder caídas en acciones y en deuda emergente.",
      hoy: (x) => [tramo(x.valor, [[300, "Por debajo de 300 pb: calma, el crédito está muy disponible (incluso caro)."], [450, "Entre 300 y 450 pb: rango normal."], [600, "Entre 450 y 600 pb: tensión; el mercado empieza a cubrirse."], [1e9, "Más de 600 pb: estrés de crédito, típico de recesión o crisis."]]), x.d_mes != null && x.d_mes > 75 ? `Subió ${fmt(x.d_mes, 0)} pb en el mes: un deterioro rápido como este suele adelantarse a los movimientos en emergentes.` : x.d_mes != null ? `En el mes se movió ${x.d_mes > 0 ? "+" : ""}${fmt(x.d_mes, 0)} pb.` : ""],
      implica: () => "Argentina es un crédito high yield: cuando este spread se amplía, el riesgo país suele subir también, aunque las noticias locales sean buenas." },
    ig: { nombre: "Spread grado de inversión EE.UU.", u: pb, dir: "malo",
      que: "Rendimiento extra de los bonos corporativos de buena calificación de EE.UU. sobre los Treasuries.",
      leer: "Se mueve menos que el high yield; si sube, la tensión es amplia y ya alcanza a las empresas sólidas.",
      hoy: (x) => [tramo(x.valor, [[100, "Menos de 100 pb: muy ajustado, el mercado no ve riesgo de crédito."], [150, "Entre 100 y 150 pb: normal."], [1e9, "Más de 150 pb: tensión generalizada en el crédito."]])],
      implica: () => "Confirma o descarta lo que dice el high yield: si ambos suben juntos, la aversión al riesgo es general y suele golpear a emergentes." },
    real10: { nombre: "Tasa real 10 años (TIPS)", u: (v) => pc(v, 2), dir: "malo",
      que: "Rendimiento de los bonos del Tesoro de EE.UU. ajustados por inflación (TIPS) a 10 años: la tasa de interés descontada la inflación.",
      leer: "Es el costo real del dinero. Si sube, pierden atractivo el oro, las acciones de crecimiento y los emergentes.",
      hoy: (x) => [tramo(x.valor, [[1, "Menor a 1%: condiciones laxas."], [2, "Entre 1% y 2%: zona neutral."], [1e9, "Más de 2%: condiciones restrictivas, el dinero es caro en términos reales."]])],
      implica: () => "Tasas reales altas fortalecen al dólar y quitan flujo a emergentes; también suelen presionar al oro." },
    be10: { nombre: "Inflación esperada 10 años", u: (v) => pc(v, 2), dir: null,
      que: "Inflación promedio que el mercado espera en EE.UU. para los próximos 10 años (diferencia entre el Treasury nominal y el TIPS).",
      leer: "Entre 2% y 2,5% se considera anclada cerca del objetivo de la Fed. Por encima, preocupación por inflación; por debajo de 2%, expectativas de desaceleración.",
      hoy: (x) => [tramo(x.valor, [[2, "Por debajo de 2%: el mercado espera desaceleración."], [2.5, "Entre 2% y 2,5%: expectativas ancladas cerca del objetivo de la Fed."], [1e9, "Por encima de 2,5%: el mercado duda de que la Fed baje la inflación al 2%."]])],
      implica: () => "Si sube, la Fed tiene menos margen para bajar tasas, lo que es negativo para bonos largos y emergentes." },
    pend: { nombre: "Pendiente 10 años – 2 años", u: pb, dir: null,
      que: "Diferencia entre el rendimiento del Treasury a 10 años y el de 2 años.",
      leer: "Negativa (curva invertida): el mercado espera bajas de tasa por una economía más débil; históricamente anticipó recesiones. Cuando vuelve a positiva después de una inversión, la recesión suele estar cerca.",
      hoy: (x) => [tramo(x.valor, [[0, "Curva invertida: señal clásica de recesión adelante."], [50, "Curva casi plana: el mercado no espera ni mucho crecimiento ni recesión."], [1e9, "Curva con pendiente positiva normal."]]), x.d_mes != null ? `En el mes ${x.d_mes > 0 ? "se empinó" : "se aplanó"} ${fmt(Math.abs(x.d_mes), 0)} pb.` : ""],
      implica: () => "Una curva que se empina porque suben las tasas largas presiona a los activos de largo plazo; si se empina porque bajan las cortas (la Fed recorta), suele ser favorable para el riesgo." },
    nfci: { nombre: "Condiciones financieras (Chicago Fed)", u: (v) => fmt(v, 2), dir: "malo",
      que: "Índice semanal de la Fed de Chicago que resume más de 100 indicadores de crédito, liquidez y riesgo de EE.UU. Cero = promedio histórico.",
      leer: "Negativo: condiciones más holgadas que el promedio (crédito fácil). Positivo: más ajustadas. Lo que más importa es el cambio: un salto hacia arriba indica estrés.",
      hoy: (x) => [tramo(x.valor, [[-0.3, "Holgadas: el crédito y la liquidez fluyen con facilidad."], [0, "Neutras, cerca del promedio histórico."], [1e9, "Ajustadas: el sistema financiero está bajo tensión."]])],
      implica: () => "Condiciones holgadas suelen acompañar subas de acciones y de deuda emergente; un endurecimiento rápido es una de las primeras señales para reducir riesgo." },
    dxy: { nombre: "Dólar global (DXY)", u: (v) => fmt(v, 2), dir: "malo",
      que: "Valor del dólar contra una canasta de monedas de países desarrollados (euro, yen, libra, etc.).",
      leer: "Un dólar fuerte encarece la deuda en dólares de los emergentes, baja el precio de las materias primas y saca flujo de los mercados emergentes.",
      hoy: (x) => [tramo(x.valor, [[95, "Dólar débil: viento a favor para emergentes y commodities."], [105, "Dólar en rango normal."], [1e9, "Dólar fuerte: viento en contra para emergentes."]]), x.d_mes_pct != null ? `En el mes ${x.d_mes_pct > 0 ? "se fortaleció" : "se debilitó"} ${fmt(Math.abs(x.d_mes_pct), 1)}%.` : ""],
      implica: () => "Para Argentina, un DXY en alza suele significar menos precio para la soja y presión sobre el real brasileño, dos factores que afectan el ingreso de dólares." },
    vix: { nombre: "VIX", u: (v) => fmt(v, 1), dir: "malo",
      que: "Volatilidad esperada del S&P 500 para los próximos 30 días, calculada con precios de opciones. Se lo llama \"índice del miedo\".",
      leer: "Menos de 15: calma (a veces complacencia). 15 a 25: normal. 25 a 35: estrés. Más de 35: pánico.",
      hoy: (x) => [tramo(x.valor, [[15, "Calma: el mercado no paga por protegerse; ojo con la complacencia."], [25, "Volatilidad normal."], [35, "Estrés: el mercado paga caro la protección."], [1e9, "Pánico: históricamente, zona de oportunidades para el largo plazo, con mucho riesgo de corto."]])],
      implica: () => "Las subas del VIX suelen coincidir con caídas en acciones y en activos argentinos, que tienen más volatilidad que el promedio." },
    brent: { nombre: "Petróleo Brent", u: (v) => `US$ ${fmt(v, 2)}`, dir: "bueno",
      que: "Precio internacional de referencia del petróleo (barril, US$).",
      leer: "Para Argentina, hoy exportadora neta de energía (Vaca Muerta), un precio alto mejora el ingreso de dólares; para el mundo, empuja la inflación.",
      hoy: (x) => [tramo(x.valor, [[60, "Precio bajo: reduce los márgenes y la inversión en Vaca Muerta."], [90, "Precio en rango medio."], [1e9, "Precio alto: más dólares por exportaciones de energía, pero más presión inflacionaria global."]]), x.d_mes_pct != null ? `En el mes ${x.d_mes_pct > 0 ? "subió" : "bajó"} ${fmt(Math.abs(x.d_mes_pct), 1)}%.` : ""],
      implica: () => "Impacta directo en YPF, Vista, Pampa y TGS, y en la balanza comercial argentina." },
    soja: { nombre: "Soja", u: (v) => `${fmt(v / 100, 2)} US$/bushel`, k: 0.01, dir: "bueno",
      que: "Precio de la soja en Chicago (contrato futuro más cercano).",
      leer: "Es el principal producto de exportación argentino: el precio determina buena parte de los dólares que entran por la cosecha.",
      hoy: (x) => [tramo(x.valor, [[950, "Precio bajo: menos dólares de la cosecha."], [1200, "Precio medio."], [1e9, "Precio alto: más ingreso de dólares por exportaciones del agro."]]), x.d_mes_pct != null ? `En el mes ${x.d_mes_pct > 0 ? "subió" : "bajó"} ${fmt(Math.abs(x.d_mes_pct), 1)}%.` : ""],
      implica: () => "Pesa sobre la oferta de dólares (sobre todo entre abril y julio), las reservas del BCRA y las acciones del agro como Cresud." },
    liq: { nombre: "Liquidez neta de la Fed", u: (v) => `US$ ${fmt(v / 1000, 2)} billones`, dir: "bueno",
      que: "Activos de la Fed menos el dinero que queda inmovilizado en ella: la cuenta del Tesoro (TGA) y los repos reversos (RRP). Aproxima cuántos dólares de la Fed circulan efectivamente en el sistema financiero. Dato semanal (miércoles).",
      leer: "Si sube, hay más dinero disponible para comprar activos; si baja (la Fed reduce su balance, el Tesoro junta caja o los fondos estacionan dinero en la Fed), se drena liquidez. Es una relación de mediano plazo: no explica los movimientos de un día.",
      hoy: (x) => [x.d_mes != null ? (Math.abs(x.d_mes) < 50 ? `Estable en el mes (${x.d_mes > 0 ? "+" : ""}US$ ${fmt(x.d_mes, 0)} mil M).` : x.d_mes > 0 ? `Subió US$ ${fmt(x.d_mes, 0)} mil M en el mes: se está inyectando liquidez.` : `Bajó US$ ${fmt(-x.d_mes, 0)} mil M en el mes: se está drenando liquidez.`) : "",
        x.d_sem != null ? `En la última semana: ${x.d_sem > 0 ? "+" : ""}US$ ${fmt(x.d_sem, 0)} mil M.` : ""],
      implica: () => "Las subas de liquidez suelen acompañar subas de acciones, cripto y emergentes; las caídas fuertes (por ejemplo, cuando el Tesoro reconstruye su caja después de subir el techo de deuda) suelen coincidir con correcciones. Para Argentina, más liquidez global es viento a favor para los bonos." },
    ley: { nombre: "Diferencia ley local – ley NY", titulo: (a) => { const p = datosLey(a)?.par; return p ? `${p.local} – ${p.ny}: diferencia de TIR por ley` : "Diferencia de TIR por ley"; }, u: pb, dir: null,
      que: "Cuánto más rinde el bono de ley argentina (AL, AE) que su gemelo de ley Nueva York (GD) con los mismos pagos. Es el premio que pide el mercado por la menor protección legal de la ley local ante una reestructuración.",
      leer: "Más alto: el bono de ley local está relativamente barato contra el de ley NY. Más bajo: está caro (o el mercado ve menos riesgo de reestructuración). Tiende a ampliarse en momentos de estrés y a cerrarse cuando mejora la confianza.",
      hoy: (x) => [x.pctl != null ? (x.pctl >= 80 ? "Diferencia en la parte alta del año: el bono de ley local está barato contra su par de ley NY." : x.pctl <= 20 ? "Diferencia en la parte baja del año: el bono de ley local está caro contra su par de ley NY." : "Diferencia dentro de su rango habitual del año.") : "",
        x.d_mes != null ? `En el mes ${x.d_mes > 0 ? "se amplió" : "se achicó"} ${fmt(Math.abs(x.d_mes), 0)} pb.` : ""],
      implica: () => "Sirve para elegir entre AL y GD del mismo plazo: con la diferencia alta, el AL paga más por un riesgo extra que solo se materializa en una reestructuración; con la diferencia baja, el GD da más protección legal casi gratis. No dice nada sobre si conviene estar en bonos en dólares o no." },
    sorp_ipc: { nombre: "Sorpresa de inflación (IPC vs REM)", u: (v) => `${v > 0 ? "+" : ""}${fmt(v, 1)} pp`, dir: "malo",
      que: "Diferencia entre la inflación mensual que publicó el INDEC y la que esperaban los analistas del REM del BCRA en su última encuesta antes del dato.",
      leer: "Positiva: la inflación vino más alta de lo esperado; negativa: más baja. El mercado reacciona a la sorpresa, no al dato en sí: una inflación alta pero esperada ya está en los precios.",
      hoy: (x) => [`${mesTxt(x.ult.mes)}: INDEC ${pct(x.ult.real, 1)} contra ${pct(x.ult.rem, 1)} esperado por el REM (${x.ult.sorpresa > 0 ? "+" : ""}${fmt(x.ult.sorpresa, 1)} pp).`,
        x.n6 >= 3 ? `En los últimos ${x.n6} meses vino por encima de lo esperado ${x.arriba} ${x.arriba === 1 ? "vez" : "veces"}; sorpresa promedio ${x.prom6 > 0 ? "+" : ""}${fmt(x.prom6, 2)} pp.` : "",
        x.proximo ? `Para ${mesTxt(x.proximo.mes)} el REM espera ${pct(x.proximo.rem, 1)}.` : ""],
      implica: () => "Sorpresas al alza favorecen a los bonos CER frente a la tasa fija (y suelen hacer subir las tasas de las LECAP); sorpresas a la baja favorecen la tasa fija y suelen anticipar bajas de tasa. Si se repiten en el mismo sentido, el mercado ajusta las expectativas de todo el año." },
  };
  const mesTxt = (m) => { const n = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]; return m ? `${n[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}` : ""; };
  // "Qué favorece y qué presiona": hacia dónde empuja el contexto actual de cada indicador (no es una recomendación)
  const SESGO = {
    rp: (x) => (x.valor >= 500 || (x.d_mes ?? 0) > 50
      ? { p: ["Bonos largos en dólares (GD35, GD41, GD46): más duration, más caída si sigue subiendo", "Acciones argentinas, sobre todo bancos"], f: ["Bonos cortos en dólares (menos sensibles a la tasa)", "Coberturas: dólar linked o dólar futuro", "Los papeles que la columna \"vs curva\" marca como baratos"], c: "Una vuelta sostenida por debajo de 500 pb o una baja de más de 50 pb en el mes cambiaría la lectura." }
      : { f: ["Bonos largos en dólares: si el riesgo país sigue bajando, son los que más suben", "Bancos y acciones argentinas en general"], p: ["Coberturas y posiciones defensivas: pierden atractivo relativo"], c: "Una suba de más de 100 pb en el mes o volver por encima de 600 pb cambiaría la lectura." }),
    brecha: (x) => (x.valor >= 15 || (x.d_mes ?? 0) > 3
      ? { f: ["CEDEARs y activos valuados en CCL (suben en pesos con la brecha)"], p: ["Carry en pesos: una brecha que se amplía suele anticipar presión sobre el oficial"], c: "Que la brecha vuelva a menos de 10% cambiaría la lectura." }
      : { f: ["Carry en pesos (LECAP, caución): el mercado no anticipa saltos del oficial"], p: ["Coberturas cambiarias: hoy se pagan caras en relación al riesgo"], c: "Una brecha que pase de 15% o suba más de 3 puntos en el mes cambiaría la lectura." }),
    dist_techo: (x) => (x.valor < 10
      ? { p: ["LECAP y BONCAP: poco colchón si el dólar sube"], f: ["Coberturas: dólar futuro, dólar linked, dólar MEP"], c: "Que el mayorista se aleje a más de 15% del techo cambiaría la lectura." }
      : { f: ["Carry en pesos: el dólar puede subir bastante sin que la letra pierda (mirá el dólar de equilibrio vs. techo)"], p: ["Coberturas cambiarias de corto plazo: rinden menos mientras el dólar esté lejos del techo"], c: "Que la distancia baje de 10% cambiaría la lectura." }),
    reservas: (x) => ((x.d_mes ?? 0) < 0
      ? { p: ["Bonos en dólares (AL/GD) si la caída no se explica por un pago de deuda"], f: ["Coberturas cambiarias"], c: "Que las reservas vuelvan a subir de forma sostenida cambiaría la lectura." }
      : { f: ["Bonos en dólares (AL/GD): más respaldo para los pagos"], p: ["Coberturas cambiarias (menos necesarias)"], c: "Una caída sostenida de reservas sin pagos de deuda que la expliquen cambiaría la lectura." }),
    compras: (x) => (x.valor > 0
      ? { f: ["Bonos en dólares y riesgo país: la acumulación de reservas los sostiene"], p: ["Coberturas cambiarias de corto plazo"], c: "Que el BCRA pase a vender dólares cambiaría la lectura." }
      : { p: ["Bonos en dólares y carry en pesos: el BCRA está usando reservas para contener el dólar"], f: ["Coberturas cambiarias"], c: "Que el BCRA vuelva a comprar cambiaría la lectura." }),
    tasa_real: (x) => (x.valor >= 0.3
      ? { f: ["LECAP y BONCAP de tasa fija", "Caución en pesos para el corto plazo"], p: ["Comprar dólares como inversión de corto plazo (rinde menos que la tasa en pesos si el dólar no salta)"], c: "Una tasa real negativa, o el dólar acercándose al techo de la banda, cambiaría la lectura." }
      : x.valor >= 0 ? { f: ["Tasa fija, pero con poco margen sobre la inflación esperada"], p: ["Tasa fija larga: queda expuesta si la inflación sorprende al alza"], c: "Que la tasa real supere 0,5% mensual, o pase a negativa, cambiaría la lectura." }
      : { f: ["Bonos CER (ajustan por inflación)", "Dólar linked o dólar"], p: ["LECAP y BONCAP: pierden contra la inflación esperada"], c: "Que la tasa real vuelva a positiva cambiaría la lectura." }),
    ust10: (x) => (x.valor >= 4.5 || (x.d_mes ?? 0) > 0.25
      ? { p: ["Bonos largos (de EE.UU. y argentinos)", "Acciones de crecimiento y de mayor valuación (tecnológicas)"], f: ["Liquidez y bonos cortos en dólares: pagan bien sin riesgo de duration"], c: "Que el 10 años baje de 4,5% o caiga más de 25 pb en el mes cambiaría la lectura." }
      : { f: ["Bonos largos y acciones de crecimiento", "Emergentes: menor costo de financiamiento"], p: ["Liquidez en dólares (rinde menos)"], c: "Que el 10 años vuelva a subir por encima de 4,5% cambiaría la lectura." }),
    hy: (x) => (x.valor >= 450 || (x.pctl ?? 0) >= 80 || (x.d_mes ?? 0) > 75
      ? { p: ["Deuda emergente y bonos argentinos", "Acciones, sobre todo las más volátiles"], f: ["Calidad: Treasuries cortos, empresas con balance sólido"], c: "Que el spread vuelva a bajar de forma sostenida cambiaría la lectura." }
      : { f: ["Activos de riesgo: deuda emergente, bonos argentinos, acciones"], p: ["Posiciones muy defensivas (pierden rendimiento relativo)"], c: "Una suba de más de 75 pb en el mes cambiaría la lectura." }),
    ig: (x) => (x.valor >= 130 || (x.pctl ?? 0) >= 80
      ? { p: ["Crédito corporativo en general"], f: ["Treasuries y liquidez"], c: "Que el spread baje de 100 pb cambiaría la lectura." }
      : { f: ["Crédito corporativo"], p: [], c: "Que el spread pase de 150 pb cambiaría la lectura." }),
    real10: (x) => (x.valor >= 2
      ? { p: ["Oro", "Acciones de crecimiento", "Emergentes"], f: ["Bonos indexados (TIPS) y liquidez en dólares"], c: "Que la tasa real baje de 1,5% cambiaría la lectura." }
      : { f: ["Oro, acciones de crecimiento y emergentes"], p: ["Liquidez en dólares (rinde poco en términos reales)"], c: "Que la tasa real suba por encima de 2% cambiaría la lectura." }),
    be10: (x) => (x.valor >= 2.5
      ? { p: ["Bonos nominales largos"], f: ["Bonos indexados (TIPS)", "Commodities"], c: "Que la inflación esperada vuelva a 2-2,5% cambiaría la lectura." }
      : x.valor < 2 ? { f: ["Bonos nominales largos (el mercado espera desinflación o desaceleración)"], p: ["Commodities y cíclicas"], c: "Que vuelva por encima de 2% cambiaría la lectura." }
      : { f: [], p: [], c: "Una salida del rango 2-2,5% cambiaría la lectura." }),
    pend: (x) => (x.valor < 0
      ? { p: ["Acciones cíclicas y bancos (margen financiero comprimido)"], f: ["Sectores defensivos y empresas de calidad"], c: "Que la curva vuelva a pendiente positiva cambiaría la lectura (aunque históricamente la recesión llega después de desinvertirse)." }
      : { f: ["Bancos (mejor margen financiero)"], p: [], c: "Una inversión de la curva cambiaría la lectura." }),
    nfci: (x) => (x.valor > -0.3 && (x.d_mes ?? 0) > 0.1
      ? { p: ["Activos de riesgo: las condiciones financieras se endurecen"], f: ["Liquidez y calidad"], c: "Que el índice vuelva a bajar cambiaría la lectura." }
      : x.valor <= -0.3 ? { f: ["Activos de riesgo: el crédito fluye con facilidad"], p: [], c: "Un salto del índice hacia arriba cambiaría la lectura." }
      : { f: [], p: [], c: "Un salto del índice hacia arriba sería una señal temprana de estrés." }),
    dxy: (x) => (x.valor >= 103 || (x.d_mes_pct ?? 0) > 2
      ? { p: ["Emergentes, Brasil (real) y commodities", "Ingreso de dólares a Argentina por exportaciones"], f: ["Liquidez en dólares"], c: "Que el DXY baje de 100 cambiaría la lectura." }
      : { f: ["Emergentes y commodities"], p: [], c: "Que el DXY suba por encima de 105 cambiaría la lectura." }),
    vix: (x) => (x.valor >= 25
      ? { p: ["Acciones en el corto plazo, sobre todo argentinas (más volátiles)"], f: ["Calidad y liquidez; para el largo plazo, los picos de VIX suelen ser zona de oportunidad"], c: "Que el VIX vuelva por debajo de 20 cambiaría la lectura." }
      : x.valor < 15 ? { f: ["Activos de riesgo; además, protegerse (opciones) es barato"], p: ["Ojo con la complacencia: los períodos de VIX muy bajo suelen terminar con saltos"], c: "Un salto por encima de 20 cambiaría la lectura." }
      : { f: [], p: [], c: "Un salto por encima de 25 sería señal de estrés." }),
    brent: (x) => (x.valor >= 80
      ? { f: ["YPF, Vista, Pampa y TGS", "Balanza comercial argentina (más dólares por exportaciones de energía)"], p: ["Inflación global (dificulta las bajas de tasa de la Fed)"], c: "Que el Brent baje de 70 cambiaría la lectura." }
      : { p: ["Petroleras argentinas (YPF, Vista)", "Inversión en Vaca Muerta"], f: ["Inflación global más baja"], c: "Que el Brent suba por encima de 80 cambiaría la lectura." }),
    soja: (x) => (x.valor >= 1150
      ? { f: ["Oferta de dólares de la cosecha y reservas del BCRA", "Acciones del agro (Cresud)"], p: [], c: "Que la soja baje de 1.000 cambiaría la lectura." }
      : { p: ["Ingreso de dólares del agro y reservas"], f: [], c: "Que la soja suba por encima de 1.150 cambiaría la lectura." }),
    liq: (x) => ((x.d_mes ?? 0) < -100
      ? { p: ["Activos de riesgo: acciones, cripto y emergentes (se drena liquidez)"], f: ["Liquidez en dólares y Treasuries cortos"], c: "Que la liquidez vuelva a crecer cambiaría la lectura." }
      : (x.d_mes ?? 0) > 100 ? { f: ["Activos de riesgo: acciones, emergentes y bonos argentinos"], p: ["Posiciones muy defensivas (pierden rendimiento relativo)"], c: "Una caída de más de US$ 100 mil M en el mes cambiaría la lectura." }
      : { f: [], p: [], c: "Un cambio de más de US$ 100 mil M en el mes, en cualquier sentido, sería una señal a tener en cuenta." }),
    ley: (x) => (x.pctl != null && x.pctl >= 80
      ? { f: [`${x.par.local} (ley local) frente a ${x.par.ny}: paga más que de costumbre por la diferencia de ley`], p: [`${x.par.ny} frente a ${x.par.local}: la protección legal se paga más cara que de costumbre`], c: "Que la diferencia vuelva a su zona media del año cambiaría la lectura." }
      : x.pctl != null && x.pctl <= 20 ? { f: [`${x.par.ny} (ley NY) frente a ${x.par.local}: la protección legal sale barata`], p: [`${x.par.local} frente a ${x.par.ny}: paga poco por el riesgo extra de la ley local`], c: "Que la diferencia vuelva a su zona media del año cambiaría la lectura." }
      : { f: [], p: [], c: "Con la diferencia en su zona media, la elección entre ley local y NY no tiene un sesgo claro por precio." }),
    sorp_ipc: (x) => (x.valor >= 0.2 || (x.n6 >= 3 && x.prom6 >= 0.15)
      ? { f: ["Bonos CER (ajustan por la inflación que efectivamente ocurre)"], p: ["LECAP y BONCAP de tasa fija, sobre todo las largas"], c: "Que los próximos datos vengan en línea o por debajo del REM cambiaría la lectura." }
      : x.valor <= -0.2 || (x.n6 >= 3 && x.prom6 <= -0.15) ? { f: ["LECAP y BONCAP de tasa fija: la desinflación más rápida de lo esperado las favorece"], p: ["Bonos CER frente a la tasa fija"], c: "Que la inflación vuelva a sorprender al alza cambiaría la lectura." }
      : { f: [], p: [], c: "La inflación viene en línea con lo esperado: sin sesgo claro entre CER y tasa fija por este lado." }),
  };

  function abrirIndicador(clave) {
    const [id, arg] = clave.split(":"), def = INDIC[id], x = datosIndicador(id, arg); if (!def) return;
    const nombre = def.titulo ? def.titulo(arg) : def.nombre;
    const box = $("#ficha");
    fichaAbierta = { t: "ind:" + clave };
    if (!x) { box.innerHTML = `<div class="ficha-caja"><button class="cerrar" aria-label="Cerrar">×</button><h2>${esc(nombre)}</h2><div class="empty">Sin datos todavía.</div></div>`; box.hidden = false; return; }
    const pos = x.pctl != null ? (x.pctl >= 80 ? "parte alta" : x.pctl <= 20 ? "parte baja" : "zona media") : null;
    const rango = x.min != null && x.max != null ? `${def.u(x.min)} – ${def.u(x.max)}` : null;
    const sg = (v) => (v > 0 ? "+" : "");
    const cu = { brecha: (d) => `${sg(d)}${fmt(d, 1)} pp`, dist_techo: (d) => `${sg(d)}${fmt(d, 1)} pp`, reservas: (d) => `${sg(d)}US$ ${fmt(d, 0)} M`, compras: (d) => `${sg(d)}US$ ${fmt(d, 0)} M`,
      ust10: (d) => `${sg(d)}${fmt(d * 100, 0)} pb`, real10: (d) => `${sg(d)}${fmt(d * 100, 0)} pb`, be10: (d) => `${sg(d)}${fmt(d * 100, 0)} pb`, nfci: (d) => `${sg(d)}${fmt(d, 2)}`,
      liq: (d) => `${sg(d)}US$ ${fmt(d, 0)} mil M` }[id] || ((d) => `${sg(d)}${fmt(d, 0)} pb`);
    const cambio = x.d_mes != null ? cu(x.d_mes) : x.d_mes_pct != null ? `${sg(x.d_mes_pct)}${fmt(x.d_mes_pct, 1)}%` : null;
    const strip = [[id === "sorp_ipc" ? "Última sorpresa" : "Valor", def.u(x.valor)], id !== "sorp_ipc" && cambio && ["Cambio 1 mes", cambio], x.pctl != null && ["Percentil 12 m", fmt(x.pctl, 0)], rango && ["Rango 12 m", rango]].filter(Boolean);
    const hoy = [...(x.pctl != null ? [`Está en la ${pos} de su rango de los últimos 12 meses (percentil ${fmt(x.pctl, 0)}${rango ? `; rango ${rango}` : ""}).`] : []), ...def.hoy(x)].filter(Boolean);
    const v = (x.serie || []).filter((y) => y != null).map((y) => y * (def.k || 1));
    let graf = "";
    if (v.length > 2) {
      const W = 700, H = 150, L = 50, R = 12, T = 10, B = 14, lo = Math.min(...v), hi = Math.max(...v), m = (hi - lo) * 0.1 || Math.abs(hi) * 0.02 || 1;
      const Y = (y) => T + (1 - (y - lo + m) / (hi - lo + 2 * m)) * (H - T - B), X = (i) => L + i / (v.length - 1) * (W - L - R);
      graf = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Últimos 6 meses">${niceTicks(lo - m, hi + m, 4).map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t, Math.abs(hi) < 10 ? 2 : 0)}</text>`).join("")}
        ${id === "sorp_ipc" ? `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}" stroke-dasharray="4 3"/>` : ""}<polyline class="s1" stroke-width="1.8" fill="none" points="${v.map((y, i) => `${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")}"/></svg></div><div class="note">${id === "sorp_ipc" ? `Sorpresa de cada mes (pp), desde ${mesTxt((blk(D, "sorpresas")?.ar?.ipc || [])[0]?.mes)}` : `Últimos 6 meses${x.fecha ? `, dato del ${dmy(x.fecha)}` : ""}`}.</div>`;
    }
    box.innerHTML = `<div class="ficha-caja" role="dialog" aria-label="${esc(nombre)}"><button class="cerrar" aria-label="Cerrar">×</button>
      <h2>${esc(nombre)}</h2><div class="strip">${strip.map(([k, val]) => `<span><b>${k}</b> ${val}</span>`).join("")}</div>${graf}
      <h3>Qué dice hoy</h3><ul class="lectura">${hoy.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      <h3>Qué implica para tus inversiones</h3><p class="ind-txt">${esc(def.implica())}</p>
      ${(() => { const sg = SESGO[id] ? SESGO[id](x) : null; if (!sg || (!sg.f.length && !sg.p.length)) return sg && sg.c ? `<p class="ind-txt na">${esc(sg.c)}</p>` : "";
        const lst = (a) => (a.length ? `<ul>${a.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : `<div class="na">—</div>`);
        return `<h3>Qué favorece y qué presiona hoy</h3><div class="sesgo"><div class="fav"><b>Favorece</b>${lst(sg.f)}</div><div class="pre"><b>Presiona</b>${lst(sg.p)}</div></div>
          <p class="ind-txt na">${esc(sg.c)}</p>`; })()}
      <h3>Qué es</h3><p class="ind-txt">${esc(def.que)}</p>
      <h3>Cómo se lee</h3><p class="ind-txt">${esc(def.leer)}</p>
      <div class="note">Interpretación armada con reglas fijas y los datos del momento; es orientativa, no una recomendación.</div></div>`;
    box.hidden = false;
  }

  /* ---------- Tablero de riesgo (Resumen): indicadores clave con su contexto de 12 meses ---------- */
  function tableroRiesgo() {
    const mk = blk(P, "markets") || {}, all = Object.values(mk).flat(), by = (id) => all.find((x) => x.id === id) || {};
    const ta = blk(D, "tablero_ar") || {}, rp = blk(D, "riesgo_pais") || {}, ts = blk(D, "treasuries") || {};
    const cf = Object.fromEntries((blk(D, "condiciones_fin") || []).map((r) => [r.id, r]));
    const br = (blk(P, "dolares") || {}).brechas || {}, c = carryPesos();
    // dir: "malo" si subir es una mala señal, "bueno" si es buena, null si depende
    const estado = (p, dir) => {
      if (p == null) return `<span class="na">—</span>`;
      const nivel = p >= 80 ? "Alto" : p <= 20 ? "Bajo" : "Medio";
      if (!dir || nivel === "Medio") return chip(dir ? "amarillo" : "neutro", nivel);
      return chip((nivel === "Alto") === (dir === "malo") ? "rojo" : "verde", nivel);
    };
    const F = [];
    let idActual = null;   // indicador que se está agregando (para abrir su interpretación al hacer clic)
    const add = (nombre, valor, cambio, p, serie, dir, nota) => F.push({ id: idActual, nombre, nota, valor, cambio, p, serie, dir });
    const con = (id, f) => { idActual = id; f(); idActual = null; };
    const rc = rp.ctx || {};
    con("rp", () => add("Riesgo país", `${fmt(rp.last ?? rc.valor, 0)} pb`, chgInv(rc.d_mes, 0, " pb"), rc.pctl12, rc.serie, "malo"));
    const b = ta.brecha || {};
    con("brecha", () => add("Brecha CCL / oficial", pct(br.ccl_a3500 ?? b.valor, 1), chgInv(b.d_mes, 1, " pp"), b.pctl12, b.serie, "malo"));
    const dt = ta.dist_techo || {};
    con("dist_techo", () => add("Distancia al techo de la banda", pct(c.distTecho ?? dt.valor, 1), chg(dt.d_mes, 1, " pp"), dt.pctl12, dt.serie, "bueno", "colchón del mayorista"));
    const rs = ta.reservas || {};
    con("reservas", () => add("Reservas brutas BCRA", rs.valor != null ? `US$ ${fmt(rs.valor / 1000, 1)} mil M` : "—", chg(rs.d_mes, 0, " M"), rs.pctl12, rs.serie, "bueno"));
    const cp = ta.compras20 || {};
    con("compras", () => add("Compras del BCRA", cp.valor != null ? `US$ ${fmt(cp.valor, 0)} M` : "—", chg(cp.d_mes, 0, " M"), cp.pctl12, cp.serie, "bueno", "últimas 20 ruedas"));
    const rf = c.ref;
    F.push({ id: "tasa_real", nombre: "Tasa real en pesos", nota: rf ? `${esc(rf.r.ticker)} vs. REM, mensual` : "", valor: rf && rf.real != null ? pct(rf.real, 2) : "—",
      cambio: rf && rf.real != null ? `<span class="${rf.real >= 0 ? "up" : "down"}">${rf.real >= 0 ? "le gana" : "le pierde"} a la inflación esperada</span>` : "", p: null, serie: null, dir: null });
    const t10 = ts.ctx_10y || {};
    con("ust10", () => add("Treasury 10 años", pct(t10.valor, 2), chgInv(t10.d_mes != null ? t10.d_mes * 100 : null, 0, " pb"), t10.pctl12, t10.serie, "malo"));
    const hy = cf.BAMLH0A0HYM2;
    if (hy) con("hy", () => add("Spread high yield EE.UU.", `${fmt(hy.valor, 0)} pb`, chgInv(hy.d_mes, 0, " pb"), hy.pctl12, hy.serie, "malo"));
    for (const [id, nombre, dir, inv, nota] of [["DXY", "Dólar global (DXY)", "malo", true, ""], ["VIX", "VIX", "malo", true, ""], ["BRENT", "Petróleo Brent", "bueno", false, "bueno para AR"], ["SOJA", "Soja", "bueno", false, "bueno para AR"]]) {
      const r = by(id); if (r.last == null) continue;
      con({ DXY: "dxy", VIX: "vix", BRENT: "brent", SOJA: "soja" }[id], () => add(nombre, fmt(r.last, dec(r.last)), (inv ? chgInv : chg)(r.m), r.p12, r.spark, dir, nota));
    }
    // balance del contexto: cada indicador suma +1 (favorable), 0 (neutral) o −1 (desfavorable) según su nivel,
    // ponderado por su importancia para los activos argentinos (el riesgo país pesa 6 veces más que la soja)
    const PESO = { "riesgo país": 3, "reservas": 2, "brecha": 2, "compras del BCRA": 2, "distancia al techo": 2, "tasa real en pesos": 1.5, "spread high yield": 1.5,
      "Treasury 10 años": 1, "DXY": 1, "VIX": 1, "Brent": 0.5, "soja": 0.5 };
    const senal = [];
    const sen = (nombre, p, dir) => { if (p == null || !dir) return senal.push([nombre, 0]); const n = p >= 80 ? 1 : p <= 20 ? -1 : 0; senal.push([nombre, n === 0 ? 0 : (n === 1) === (dir === "bueno") ? 1 : -1]); };
    sen("riesgo país", rc.pctl12, "malo"); sen("brecha", b.pctl12, "malo"); sen("distancia al techo", dt.pctl12, "bueno"); sen("reservas", rs.pctl12, "bueno"); sen("compras del BCRA", cp.pctl12, "bueno");
    senal.push(["tasa real en pesos", rf && rf.real != null ? (rf.real > 1 ? 1 : rf.real < 0 ? -1 : 0) : 0]);
    sen("Treasury 10 años", t10.pctl12, "malo"); if (hy) sen("spread high yield", hy.pctl12, "malo");
    for (const [id, nombre, dir] of [["DXY", "DXY", "malo"], ["VIX", "VIX", "malo"], ["BRENT", "Brent", "bueno"], ["SOJA", "soja", "bueno"]]) { const r = by(id); if (r.last != null) sen(nombre, r.p12, dir); }
    const fav = senal.filter((x) => x[1] > 0).map((x) => x[0]), des = senal.filter((x) => x[1] < 0).map((x) => x[0]), neu = senal.length - fav.length - des.length;
    const w = (x) => PESO[x[0]] ?? 1, wTot = senal.reduce((a, x) => a + w(x), 0) || 1;
    const wFav = senal.filter((x) => x[1] > 0).reduce((a, x) => a + w(x), 0), wDes = senal.filter((x) => x[1] < 0).reduce((a, x) => a + w(x), 0);
    const puntaje = (wFav - wDes) / wTot;   // de −1 (todo en contra) a +1 (todo a favor)
    const tono = puntaje >= 0.25 ? ["verde", "Contexto favorable"] : puntaje <= -0.25 ? ["rojo", "Contexto desfavorable"] : ["amarillo", "Contexto mixto"];
    const balance = `<div class="balance">${chip(tono[0], tono[1])} <span><b class="up">${fav.length} favorables</b> · ${neu} neutrales · <b class="down">${des.length} desfavorables</b></span>
      ${fav.length ? `<span class="na">A favor: ${esc(fav.join(", "))}.</span>` : ""}${des.length ? `<span class="na">En contra: ${esc(des.join(", "))}.</span>` : ""}</div>`;
    // lectura: lo que está en zona de alerta
    const alertas = [];
    if (rc.pctl12 >= 80) alertas.push(`riesgo país en la parte alta de su rango del año (${fmt(rp.last ?? rc.valor, 0)} pb)`);
    if (c.distTecho != null && c.distTecho < 5) alertas.push(`el mayorista a ${fmt(c.distTecho, 1)}% del techo de la banda`);
    if (rf && rf.real != null && rf.real < 0) alertas.push(`tasa real en pesos negativa (${pct(rf.real, 2)} mensual)`);
    if (hy && hy.pctl12 >= 80) alertas.push(`crédito global tenso (spread high yield en percentil ${fmt(hy.pctl12, 0)})`);
    if (t10.pctl12 >= 90) alertas.push(`Treasury a 10 años en máximos del año (${pct(t10.valor, 2)})`);
    if (by("VIX").last > 25) alertas.push(`VIX en zona de estrés (${fmt(by("VIX").last, 1)})`);
    // contexto: veredicto, barra de a favor / neutrales / en contra y lo que hay que vigilar
    const colT = { verde: "var(--up)", rojo: "var(--down)", amarillo: "var(--warn)" }[tono[0]];
    const pesoTxt = senal.map((x) => `${x[0]} ×${String(w(x)).replace(".", ",")}`).join(", ");
    const ctx = `<section class="panel ctx-card"><div class="ctx-tit">Contexto para activos argentinos</div>
      <div class="ctx-big" style="color:${colT}">${tono[1].replace("Contexto ", "").replace(/^./, (x) => x.toUpperCase())}</div>
      <div class="ctx-bar" title="${esc(`A favor: ${fav.join(", ") || "ninguno"}. En contra: ${des.join(", ") || "ninguno"}. La barra y el veredicto pesan cada indicador según su importancia: ${pesoTxt}.`)}"><i style="width:${wFav / wTot * 100}%;background:var(--up)"></i><i style="width:${(wTot - wFav - wDes) / wTot * 100}%;background:var(--neu-bar)"></i><i style="width:${wDes / wTot * 100}%;background:var(--down)"></i></div>
      <div class="ctx-leg"><span><b>${fav.length}</b> a favor</span><span><b>${neu}</b> neutrales</span><span><b>${des.length}</b> en contra</span></div>
      <p>${alertas.length ? `<b>A vigilar:</b> ${esc(alertas.join("; "))}.` : "Ningún indicador en zona de alerta."}</p></section>`;
    // tarjetas: valor, cambio del mes, dónde está en su año y los últimos 6 meses
    const PRIM = ["brecha", "dist_techo", "reservas", "compras", "tasa_real"];
    const tarjeta = (x) => `<div class="ind-card${x.id ? " clic" : ""}"${x.id ? ` data-ind="${x.id}" title="Ver interpretación"` : ""}>
        <div class="ind-n">${esc(x.nombre)}${x.nota ? `<span class="sub">${x.nota}</span>` : ""}</div>
        <div class="ind-v">${x.valor}</div>
        <div class="ind-pie"><span>${x.cambio || ""}${x.p != null || x.serie ? ` <span class="na">${x.serie ? "en el mes" : ""}</span>` : ""}${x.p != null ? `<span class="na ind-p" title="Dónde está hoy dentro de los últimos 12 meses (0 = mínimo, 100 = máximo)">percentil ${fmt(x.p, 0)}</span>` : ""}</span>${spark(x.serie, x.dir === "malo")}</div></div>`;
    // dos niveles: lo local (pesa más en el balance) arriba y más grande; el contexto global abajo y más chico. El riesgo país está en el encabezado.
    const tarjetas = `<h3 class="niv">Argentina <span class="na">· pesan más en el balance</span></h3><div class="ind-grid prim">${F.filter((x) => PRIM.includes(x.id)).map(tarjeta).join("")}</div>
      <h3 class="niv">Contexto global</h3><div class="ind-grid sec">${F.filter((x) => !PRIM.includes(x.id) && x.id !== "rp").map(tarjeta).join("")}</div>
      <div class="note">Rojo: movimiento desfavorable para activos argentinos. Tocá una tarjeta para ver qué es, cómo leerlo hoy y qué favorece o presiona.</div>`;
    return { ctx, tarjetas, balance };
  }

  function viewResumen() {
    const mk = blk(P, "markets") || {};
    const all = Object.values(mk).flat();
    const pick = (ids) => ids.map((id) => all.find((x) => x.id === id)).filter(Boolean);
    const cols = ["d", "m"];
    const head = ["", "Último", "Día", "Mes"];
    const tsy = (blk(D, "treasuries") || {}).curva || [];
    const fed = blk(D, "fed") || {};
    const fo = fedOutlook(0);
    const macro = blk(D, "us_macro") || [];
    const cpi = macro.find((r) => r.id === "CPIAUCSL") || {}, un = macro.find((r) => r.id === "UNRATE") || {};

    // franja de precios clave: valor y variación del día (el contexto de 12 meses está en el tablero de arriba)
    const dol = blk(P, "dolares") || {}, cot = dol.cotizaciones || [];
    const arm = blk(P, "ar_market") || {}, sob = arm.soberanos || [], rp = blk(D, "riesgo_pais") || {}, bc = blk(D, "ar_bcra") || {}, ip = blk(D, "ipc") || {};
    const t = Object.fromEntries(tsy.map((r) => [r.plazo, r]));
    // inv: "pb" = variación en pb donde subir es malo; true = en % donde subir es malo; si no, subir es verde
    const card = (n, v, d, inv, extra) => `<div class="kpi"><span class="n">${esc(n)}</span><b>${v}</b><span>${d == null ? "" : inv === "pb" ? chgInv(d, 0, " pb") : inv ? chgInv(d) : chg(d)}${extra || ""}</span></div>`;
    const mkc = (id, n, inv) => { const r = all.find((x) => x.id === id); return r && r.last != null ? card(n, fmt(r.last, dec(r.last)), r.d, inv) : ""; };
    const dolc = (id, n) => { const r = byId(cot, id); return r.venta != null ? card(n, fmt(r.venta, 2), r.d) : ""; };
    const bon = (tk_) => { const r = sob.find((x) => x.ticker === tk_); return r ? card(tk_, `US$ ${fmt(r.usd, 2)}`, r.d, false, r.tir != null ? `<span class="na"> · TIR ${fmt(r.tir, 1)}%</span>` : "") : ""; };
    const tasa = (pl, n) => (t[pl] ? card(n, pct(t[pl].tasa, 2), t[pl].d_pb, "pb") : "");
    const grupo = (titulo, html) => `<div class="kgrupo"><h3>${titulo}</h3><div class="kpis">${html}</div></div>`;
    const franja = `<section class="panel"><h2><span>Más precios · variación del día</span><span class="src">${esc(meta(P, "markets").source || "")}</span></h2><div class="body franja">
      ${grupo("Argentina", dolc("mayorista", "Mayorista") + dolc("bolsa", "MEP") + bon("AL30") + bon("GD30"))}
      ${grupo("EE.UU.", mkc("NDX", "Nasdaq 100") + tasa("2y", "Treasury 2 años"))}
      ${grupo("Global", mkc("DXY", "DXY") + mkc("BRENT", "Brent") + mkc("ORO", "Oro") + mkc("SOJA", "Soja") + mkc("BTC", "Bitcoin"))}
      <div class="note">Fed: ${fed.rango ? `${fmt(fed.rango[0], 2)}–${fmt(fed.rango[1], 2)}%` : "—"} · próximo FOMC ${dmy((fed.proximo_fomc || [])[0])}${fo ? ` (recorte ${fmt(fo.cut, 0)}% · mantener ${fmt(fo.hold, 0)}% · suba ${fmt(fo.hike, 0)}%)` : ""} · CPI ${fmt(cpi.valor, 1)}% i.a. · desempleo ${fmt(un.valor, 1)}%.
      Argentina: IPC ${esc(ip.periodo || "")} ${fmt(ip.mensual, 1)}% m/m (${fmt(ip.interanual, 1)}% i.a.) · REM 12 meses ${fmt(bc.rem_12m?.valor, 1)}% · TAMAR ${fmt(bc.tamar?.valor, 2)}%. Tasas: en rojo cuando suben (el precio de los bonos cae).</div></div></section>`;

    // seis números clave arriba, al lado del contexto
    const big = (n, v, d, suf, inv, extra, ind) => `<div class="kpi-big${ind ? " clic" : ""}"${ind ? ` data-ind="${ind}" title="Ver interpretación"` : ""}><span class="n">${esc(n)}</span><b>${v}</b><span>${d == null ? "" : (inv ? chgInv : chg)(d, suf === " pb" ? 0 : 2, suf || "%")} <span class="na">hoy</span>${extra || ""}</span></div>`;
    const rc = rp.ctx || {};
    const rpExtra = `${rc.d_mes != null ? ` · ${chgInv(rc.d_mes, 0, " pb")} <span class="na">mes</span>` : ""}${rc.pctl12 != null ? ` · <span class="na">percentil ${fmt(rc.pctl12, 0)}</span>` : ""}`;
    const mvR = all.find((x) => x.id === "MERVAL") || {}, spR = all.find((x) => x.id === "SPX") || {}, vxR = all.find((x) => x.id === "VIX") || {};
    const tb = tableroRiesgo();
    const hero = `<div class="hero">${tb.ctx}<div class="kpi-grid">
      ${big("Riesgo país", `${fmt(rp.last, 0)} pb`, rp.d_pb, " pb", true, rpExtra, "rp")}${big("CCL", fmt(byId(cot, "contadoconliqui").venta, 2), byId(cot, "contadoconliqui").d)}
      ${big("MSCI Merval", fmt(mvR.last, 0), mvR.d)}${big("S&P 500", fmt(spR.last, 0), spR.d)}
      ${big("Treasury 10 años", pct(t["10y"]?.tasa, 2), t["10y"]?.d_pb, " pb", true)}${big("VIX", fmt(vxR.last, 2), vxR.d, "%", true)}</div></div>`;
    return `${hero}${franjaHoy()}<section class="panel lead"><h2><span>Tablero de riesgo</span></h2><div class="body">${tb.tarjetas}</div></section>
      ${movers()}<div class="cols-2">${panel("Próximos eventos", eventsList(upcoming().slice(0, 5)), { src: "" })}${panel("Titulares", newsList(mergedNews().slice(0, 5)), { meta: meta(P, "news") })}</div>${franja}`;
  }

  const chip = (estado, txt) => `<span class="chip ${estado}">${txt}</span>`;
  function lecturaEEUU() {
    const fed = blk(D, "fed") || {}, ts = blk(D, "treasuries") || {}, macro = blk(D, "us_macro") || [], sen = blk(D, "us_senales") || {};
    const mk = blk(P, "markets") || {}, vix = (mk.volatilidad || [])[0] || {};
    const t = Object.fromEntries((ts.curva || []).map((r) => [r.plazo, r.tasa]));
    const cpi = macro.find((r) => r.id === "CPIAUCSL") || {}, pce = macro.find((r) => r.id === "PCEPILFE") || {}, un = macro.find((r) => r.id === "UNRATE") || {};
    const mid = fed.rango ? (fed.rango[0] + fed.rango[1]) / 2 : null;
    const c10_3 = t["10y"] != null && t["3m"] != null ? (t["10y"] - t["3m"]) * 100 : null;
    const o0 = fedOutlook(0), oDic = [0, 1, 2].map(fedOutlook).find((o) => o && String(o.ev.fecha).slice(5, 7) === "12");
    const dot26 = ((fed.dot_plot || {}).mediana || []).find((m) => m.periodo === String(new Date().getFullYear()));
    const kalDic = oDic ? oDic.esperado - 0.125 : null;   // techo esperado → punto medio del rango
    const realPce = mid != null && pce.valor != null ? mid - pce.valor : null, realCpi = mid != null && cpi.valor != null ? mid - cpi.valor : null;

    // semáforo
    const sem = [];
    if (c10_3 != null) sem.push(["Curva 10 años – 3 meses", `${fmt(c10_3, 0)} pb`, c10_3 < 0 ? chip("rojo", "Invertida") : c10_3 < 50 ? chip("amarillo", "Plana") : chip("verde", "Con pendiente"), "Invertida: señal histórica de recesión"]);
    if (vix.last != null) sem.push(["VIX", fmt(vix.last, 1), vix.last > 25 ? chip("rojo", "Estrés") : vix.last > 15 ? chip("amarillo", "Normal") : chip("verde", "Calma"), "Menos de 15 calma · más de 25 estrés"]);
    if (cpi.valor != null && cpi.anterior != null) { const dlt = cpi.valor - cpi.anterior; sem.push(["Tendencia del CPI", `${fmt(cpi.anterior, 1)}% → ${fmt(cpi.valor, 1)}%`, dlt > 0.05 ? chip("rojo", "Acelera") : dlt < -0.05 ? chip("verde", "Desacelera") : chip("amarillo", "Estable"), "Interanual vs. mes anterior"]); }
    const cfx = Object.fromEntries((blk(D, "condiciones_fin") || []).map((r) => [r.id, r]));
    const hy = cfx.BAMLH0A0HYM2, nf = cfx.NFCI;
    if (hy) sem.push(["Spread high yield", `${fmt(hy.valor, 0)} pb`, hy.pctl12 >= 80 || hy.d_mes > 75 ? chip("rojo", "Tensión") : hy.pctl12 >= 50 ? chip("amarillo", "Normal") : chip("verde", "Calma"), `Percentil ${fmt(hy.pctl12, 0)} de 12 meses · mes ${hy.d_mes > 0 ? "+" : ""}${fmt(hy.d_mes, 0)} pb`]);
    if (nf) sem.push(["Condiciones financieras (NFCI)", fmt(nf.valor, 2), nf.valor > 0 ? chip("rojo", "Ajustadas") : nf.valor > -0.3 ? chip("amarillo", "Neutras") : chip("verde", "Holgadas"), "Negativo: más holgadas que el promedio histórico"]);
    if (sen.sahm != null) sem.push(["Regla de Sahm", fmt(sen.sahm, 2), sen.sahm >= 0.5 ? chip("rojo", "Señal de recesión") : sen.sahm >= 0.3 ? chip("amarillo", "Atención") : chip("verde", "Sin señal"), "Desempleo (prom. 3 meses) vs. mínimo de 12 meses · 0,5 = señal"]);

    // mercado vs Fed
    const mvf = [];
    if (kalDic != null && dot26) mvf.push(["Tasa a fin de año", `${fmt(kalDic, 2)}%`, `${fmt(dot26.tasa, 2)}%`, kalDic - dot26.tasa]);
    if (t["2y"] != null && mid != null) mvf.push(["Treasury 2 años vs. fed funds", `${fmt(t["2y"], 2)}%`, `${fmt(mid, 2)}%`, t["2y"] - mid]);

    // lectura automática
    const L = [];
    if (cpi.valor != null) L.push(`La inflación ${cpi.valor > cpi.anterior + 0.05 ? "acelera" : cpi.valor < cpi.anterior - 0.05 ? "desacelera" : "se mantiene"}: el CPI interanual pasó de ${fmt(cpi.anterior, 1)}% a ${fmt(cpi.valor, 1)}%, y el Core PCE (la medida que sigue la Fed) está en ${fmt(pce.valor, 1)}%, ${pce.valor > 2.2 ? "por encima" : "cerca"} del objetivo de 2%.`);
    if (realPce != null) L.push(`La tasa real de la Fed (fed funds menos Core PCE) es ${fmt(realPce, 1)}%: la política monetaria es ${realPce > 1 ? "restrictiva" : realPce >= 0 ? "neutral o apenas restrictiva" : "expansiva"}.`);
    if (o0) L.push(`Para la próxima reunión (${dmy(o0.ev.fecha)}) Kalshi asigna ${fmt(o0.hold, 0)}% a mantener, ${fmt(o0.hike, 0)}% a una suba y ${fmt(o0.cut, 0)}% a un recorte.`);
    if (kalDic != null && dot26) { const dd = kalDic - dot26.tasa; L.push(`El mercado espera la tasa en ${fmt(kalDic, 2)}% a fin de año, ${Math.abs(dd) < 0.1 ? "en línea con" : dd > 0 ? "por encima de" : "por debajo de"} la mediana del dot plot (${fmt(dot26.tasa, 2)}%).`); }
    if (c10_3 != null) L.push(`La curva 10 años – 3 meses está ${c10_3 < 0 ? "invertida" : c10_3 < 50 ? "casi plana" : "con pendiente positiva"} (${fmt(c10_3, 0)} pb)${t["10y"] != null ? `, con el 10 años en ${fmt(t["10y"], 2)}%` : ""}.`);
    if (hy) L.push(`El spread high yield está en ${fmt(hy.valor, 0)} pb (${hy.d_mes > 0 ? "+" : ""}${fmt(hy.d_mes, 0)} pb en el mes), en el percentil ${fmt(hy.pctl12, 0)} de los últimos 12 meses: el crédito ${hy.pctl12 >= 80 || hy.d_mes > 75 ? "muestra tensión, algo que suele anticipar presión sobre emergentes y bonos argentinos" : hy.pctl12 <= 30 ? "está tranquilo, un entorno favorable para activos de riesgo" : "está en niveles normales"}.`);
    if (un.valor != null && sen.sahm != null) L.push(`El desempleo está en ${fmt(un.valor, 1)}% y la regla de Sahm en ${fmt(sen.sahm, 2)}: ${sen.sahm >= 0.5 ? "activó la señal de recesión" : sen.sahm >= 0.3 ? "se acerca a la señal de recesión (0,5)" : "lejos de la señal de recesión (0,5)"}.`);

    const lect = `<ul class="lectura">${L.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="note">Texto generado con reglas fijas a partir de los datos de esta pestaña; no es una recomendación.</div>`;
    const semT = table(["Señal", "Valor", "Estado", "Cómo leerla"], sem, [3]);
    const mvfT = table(["", "Mercado", "Fed", "Diferencia"], mvf.map((r) => [r[0], r[1], r[2], chg(r[3] * 100, 0, " pb")]))
      + `<div class="note">Mercado: Kalshi (diciembre) y Treasury 2 años. Fed: mediana del dot plot y punto medio del rango.</div>`;
    const realT = table(["", "Tasa real"], [["Fed funds − CPI", realCpi != null ? chg(realCpi, 2) : "—"], ["Fed funds − Core PCE", realPce != null ? chg(realPce, 2) : "—"]])
      + `<div class="note">Positiva: la política frena la economía. Negativa: la estimula.</div>`;
    return { lect: panel("Lectura del momento", lect, { lead: true, src: "" }), sem: panel("Semáforo de señales", semT, { src: "" }),
      mvf: panel("Mercado vs. Fed", mvfT, { src: "" }), real: panel("Tasa real", realT, { src: "" }) };
  }

  // mini gráfico de tendencia (sin ejes) para tablas
  function spark(vals, inv) {
    const v = (vals || []).filter((x) => x != null); if (v.length < 3) return "";
    const lo = Math.min(...v), hi = Math.max(...v), W = 80, H = 18, X = (i) => (i / (v.length - 1)) * W, Y = (x) => H - 1 - ((x - lo) / ((hi - lo) || 1)) * (H - 2);
    const sube = v[v.length - 1] > v[0], malo = inv ? sube : !sube;
    return `<svg class="spark ${malo ? "down" : "up"}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><polyline fill="none" stroke-width="1.4" points="${v.map((x, i) => `${X(i).toFixed(1)},${Y(x).toFixed(1)}`).join(" ")}"/></svg>`;
  }
  // caro o barato contra la curva: rendimiento del papel menos el que marcan sus vecinos de plazo (pb).
  // Para cada papel se ajusta una recta (en logaritmo del plazo) con los 4 papeles más cercanos que operaron,
  // sin contarlo a él: así un papel raro no deforma su propia referencia y la forma de la curva no importa.
  // Positivo: rinde más que sus vecinos (relativamente barato). Negativo: rinde menos (relativamente caro).
  // Papeles a menos de un mes del vencimiento quedan afuera: su TIR salta mucho con cualquier cambio de precio.
  // Tasa forward: la que el mercado descuenta para el tramo entre un papel anterior de la curva (al menos minGap antes)
  // y este. Sale de comparar el rendimiento acumulado de los dos (g = cuánto rinde $1 hasta ese plazo). El primer tramo
  // arranca hoy. Si la forward está por debajo de la tasa de hoy, el mercado espera tasas más bajas para ese tramo.
  // x: plazo (días o duration en años); k: lo lleva a tasa mensual (30 días) o anual (1 año).
  function forwards(rows, xf, gf, minGap, k) {
    const ps = rows.filter((r) => r.opero !== false).map((r) => ({ t: r.ticker, x: xf(r), g: gf(r) }))
      .filter((p) => p.x > 0 && p.g > 0 && Number.isFinite(p.x) && Number.isFinite(p.g)).sort((a, b) => a.x - b.x);
    const out = {};
    for (const p of ps) {
      const q = [{ t: "hoy", x: 0, g: 1 }, ...ps].filter((o) => o.x <= p.x - minGap).pop();
      if (q) out[p.t] = { v: (Math.pow(p.g / q.g, k / (p.x - q.x)) - 1) * 100, desde: q.t };
    }
    return out;
  }
  const fwCell = (f, d = 2) => (f ? `<span title="${f.desde === "hoy" ? "Desde hoy" : "Desde el vencimiento de " + esc(f.desde)}">${pct(f.v, d)}<span class="sub">${f.desde === "hoy" ? "hoy" : esc(f.desde)}</span></span>` : `<span class="na">—</span>`);
  // Bonos (TIR anual): bono contra bono las forwards saltan mucho (un papel caro o barato las distorsiona), así que
  // se calculan sobre la curva ajustada (la línea del gráfico) entre plazos fijos de duration.
  function tramosFw(rows, plazos) {
    const ps = rows.filter((r) => r.tir != null && r.dur_mod > 0).map((r) => ({ x: r.dur_mod, y: r.tir, sinop: r.opero === false })).sort((a, b) => a.x - b.x);
    const fit = ajusteLog(ps); if (!fit) return [];
    const lo = ps[0].x * 0.8, hi = ps[ps.length - 1].x * 1.05, out = [];
    for (let i = 0; i < plazos.length - 1; i++) {
      const [a, b] = [plazos[i], plazos[i + 1]]; if (a < lo || b > hi) continue;
      const ra = fit.f(a) / 100, rb = fit.f(b) / 100;
      out.push({ tramo: [a, b], ra: ra * 100, rb: rb * 100, fw: (Math.pow(Math.pow(1 + rb, b) / Math.pow(1 + ra, a), 1 / (b - a)) - 1) * 100 });
    }
    return out;
  }
  const anios = (v) => (v < 1 ? `${fmt(v * 12, 0)} m` : `${fmt(v, v % 1 ? 1 : 0)} a`);
  const FW_TIT = (u) => `<span title="Tasa forward: la que descuenta el mercado entre el papel indicado debajo y este (${u}). Por debajo de la tasa de hoy: el mercado espera tasas más bajas en ese tramo">Forward</span>`;

  function vsCurva(rows, xk, yk, minX) {
    const ps = rows.filter((r) => r[xk] != null && r[yk] != null && r[xk] > 0).map((r) => ({ x: Math.log(r[xk]), raw: r[xk], y: r[yk], ok: r.opero !== false, t: r.ticker }));
    const out = {};
    for (const p of ps) {
      if (p.raw < minX) continue;
      const vec = ps.filter((q) => q !== p && q.ok && q.raw >= minX).sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x)).slice(0, 4);
      if (vec.length < 3) continue;
      const mx = vec.reduce((s, q) => s + q.x, 0) / vec.length, my = vec.reduce((s, q) => s + q.y, 0) / vec.length;
      const sxx = vec.reduce((s, q) => s + (q.x - mx) ** 2, 0), b = sxx ? vec.reduce((s, q) => s + (q.x - mx) * (q.y - my), 0) / sxx : 0;
      out[p.t] = (p.y - (my + b * (p.x - mx))) * 100;
    }
    return out;
  }
  // TIR/TEM de cada papel hace 1 semana y 1 mes (de la historia de las fichas, corrida diaria)
  const atras = () => ((blk(D, "fichas_bonos") || {}).atras) || {};
  // cambio en pb de una tasa: subir es malo para quien tiene el bono (cae el precio), así que la suba va en rojo
  const dTasa = (hoy, antes) => (hoy == null || antes == null ? `<span class="na">—</span>` : chgInv((hoy - antes) * 100, 0, ""));
  // la misma curva hace 1 mes, con los plazos corridos (cada papel tenía un mes más de vida)
  const curvaAtras = (rows, xk, yk, dx, k = "m") => { const a = atras(); return rows.filter((r) => r[xk] != null && a[r.ticker] && a[r.ticker][k] != null).map((r) => ({ x: r[xk] + dx, y: a[r.ticker][k] })); };
  const vcCell = (v) => (v == null ? `<span class="na">—</span>` : `<span class="${Math.abs(v) < 5 ? "flat" : v > 0 ? "up" : "down"}">${v > 0 ? "+" : ""}${fmt(v, 0)}</span>`);

  function viewEEUU() {
    const fed = blk(D, "fed") || {}, ts = blk(D, "treasuries") || {}, curva = ts.curva || [];
    const yrs = { "3m": 0.25, "2y": 2, "5y": 5, "10y": 10, "30y": 30 };
    const fedHtml = `<dl class="kv"><dt>Rango objetivo</dt><dd>${fed.rango ? `${fmt(fed.rango[0], 2)}–${fmt(fed.rango[1], 2)}%` : "—"}</dd>
      <dt>EFFR ${fed.effr ? `(${dmy(fed.effr.fecha)})` : ""}</dt><dd>${fmt(fed.effr?.valor, 2)}%</dd>
      <dt>Próximas reuniones</dt><dd>${(fed.fomc || []).map(dmy).join(" · ") || "—"}</dd></dl>`
      + `<h3>Trayectoria esperada · Kalshi</h3>` + table(["Reunión", "Recorte", "Mantener", "Suba", "Techo esperado"],
          [0, 1, 2].map(fedOutlook).filter(Boolean).map((o) => [dmy(o.ev.fecha), fmt(o.cut, 0) + "%", fmt(o.hold, 0) + "%", fmt(o.hike, 0) + "%", fmt(o.esperado, 2) + "%"]))
      + `<div class="note">Probabilidades respecto del techo actual (${fmt(fed.rango?.[1], 2)}%). Mercado de predicción: no equivale a CME FedWatch.</div>`
      + (fed.dot_plot ? `<h3>Dot plot · mediana del FOMC (${dmy(fed.dot_plot.fecha)})</h3>` + table(["Fin de", ...fed.dot_plot.mediana.map((m) => esc(m.periodo))], [["Fed funds", ...fed.dot_plot.mediana.map((m) => fmt(m.tasa, 2) + "%")]]) : "");
    const tsyHtml = table(["Plazo", "Tasa", "Día", "Mes", "Año"], curva.map((r) => [r.plazo, fmt(r.tasa, 2) + "%", chgInv(r.d_pb, 0, " pb"), chgInv(r.m_pb, 0, " pb"), chgInv(r.y_pb, 0, " pb")]))
      + `<dl class="kv"><dt>Spread 10y – 2y</dt><dd>${fmt(ts.spread_10_2_pb, 0)} pb</dd></dl><div class="note">Cambios de tasa en rojo cuando suben (el precio de los bonos cae).</div>`
      + curve([{ name: "Hoy", cls: "s1", line: true, points: curva.map((r) => ({ x: yrs[r.plazo], y: r.tasa, label: r.plazo })) },
               { name: "Hace 1 mes", cls: "ghost", line: true, ghost: true, points: curva.map((r) => ({ x: yrs[r.plazo], y: r.hace_1m })) }],
        { xfn: Math.sqrt, xmin: 0, xticks: [0.25, 2, 5, 10, 30].map((v) => ({ v, l: v < 1 ? "3m" : v + "a" })), xlabel: "Plazo", ylabel: "Rendimiento %", ydec: 2, title: "Curva de Treasuries" });
    const macro = blk(D, "us_macro") || [];
    const macroHtml = table(["Indicador", "Período", "Último", "Anterior", "Próximo"], macro.map((r) => [
      `${esc(r.nombre)}<span class="sub">${esc(r.tema)}</span>`, esc(r.periodo || "—"),
      `${fmt(r.valor, r.unidad === "miles" ? 0 : 1)}<span class="sub">${esc(r.unidad)}</span>`, fmt(r.anterior, r.unidad === "miles" ? 0 : 1), dmy(r.proximo)]));
    const L = lecturaEEUU();
    const cf = blk(D, "condiciones_fin") || [];
    const u = (r, v, sig) => { const c = r.tension ? chgInv : chg;  // si subir es tensión, la suba va en rojo
      return v == null ? "—" : r.unidad === "US$ mil M" ? (sig ? c(v, 0, "") : `${fmt(v, 0)}`) : r.unidad === "pb" ? (sig ? c(v, 0, " pb") : `${fmt(v, 0)} pb`) : r.unidad === "%" ? (sig ? c(v * 100, 0, " pb") : pct(v, 2)) : (sig ? c(v, 2, "") : fmt(v, 2)); };
    const idCf = { BAMLH0A0HYM2: "hy", BAMLC0A0CM: "ig", DFII10: "real10", T10YIE: "be10", T10Y2Y: "pend", NFCI: "nfci", LIQ_FED: "liq" };
    const cfHtml = table(["Indicador", "Último", "Semana", "Mes", "Rango 12 meses", "Percentil", "6 meses"], cf.map((r) => Object.assign([
      `${esc(r.nombre)}<span class="sub">${dmy(r.fecha)}${r.unidad === "US$ mil M" ? " · miles de M US$" : ""}</span>`, `<b>${u(r, r.valor)}</b>`, u(r, r.d_sem, true), u(r, r.d_mes, true),
      `${u(r, r.min12)} – ${u(r, r.max12)}`, r.pctl12 != null ? fmt(r.pctl12, 0) : "—", spark(r.serie, r.tension)], idCf[r.id] ? { ind: idCf[r.id], cls: "clic" } : {})), [0])
      + `<div class="note">Percentil: dónde está hoy dentro de los últimos 12 meses (100 = máximo). Cambios en rojo: más tensión (en la liquidez de la Fed, subir es holgura). Tocá una fila para ver qué es y cómo leerla.</div>`;
    return `${L.lect}<div class="cols-2"><div class="view">${panel("Fed", fedHtml, { meta: meta(D, "fed") })}${L.real}</div>
      <div class="view">${panel("Treasuries", tsyHtml, { meta: meta(D, "treasuries") })}${L.mvf}</div></div>
      ${panel("Condiciones financieras", cfHtml, { meta: meta(D, "condiciones_fin") })}
      <div class="cols-2"><div class="view">${panel("Macro EE.UU.", macroHtml, { meta: meta(D, "us_macro") })}</div><div class="view">${panel("Sorpresa de los datos", sorpresasUS(), { meta: meta(D, "sorpresas") })}</div></div>`;
  }
  // dato publicado contra el consenso: lo que mueve al mercado es la diferencia
  function sorpresasUS() {
    const f = ((blk(D, "sorpresas") || {}).us || []).filter((r) => r.real != null).slice(0, 10);
    const lee = (r) => { if (Math.abs(r.sorpresa) < 1e-9) return chip("neutro", "En línea");
      const alto = r.sorpresa > 0, inf = r.tipo === "inflacion", des = r.tipo === "desempleo";
      return inf ? chip(alto ? "rojo" : "verde", alto ? "Más inflación" : "Menos inflación") : des ? chip(alto ? "rojo" : "verde", alto ? "Más desempleo" : "Menos desempleo") : chip(alto ? "verde" : "rojo", alto ? "Más fuerte" : "Más débil"); };
    const num = (r, v) => (v == null ? "—" : r.tipo === "actividad" && r.dec === 0 ? fmt(v, 0) : `${fmt(v, r.dec)}%`);
    return (f.length ? table(["Dato", "Publicado", "Esperado", "Real", "Sorpresa", ""], f.map((r) => [`${esc(r.nombre)}<span class="sub">${esc(mesTxt(r.periodo))}</span>`, dmy(r.fecha.slice(0, 10)), num(r, r.esperado), `<b>${num(r, r.real)}</b>`,
        `${r.sorpresa > 0 ? "+" : ""}${r.dec === 0 ? fmt(r.sorpresa, 0) : fmt(r.sorpresa, 1)}`, lee(r)]), [0])
      : `<div class="empty">Se arma a partir de ahora: el consenso se guarda la semana de cada dato y se compara cuando sale.</div>`)
      + `<div class="note">Esperado: consenso del calendario de Forex Factory, guardado antes del dato. Real: FRED, calculado con el índice (puede diferir en 0,1 del redondeo oficial). Para la Fed y los bonos, más inflación o más actividad de lo esperado suele significar tasas más altas por más tiempo.</div>`;
  }

  // rendimiento relativo: cuánto le ganó (o perdió) un activo a su referencia en el mismo período
  const rel = (a, b) => (a == null || b == null ? null : ((1 + a / 100) / (1 + b / 100) - 1) * 100);
  const pct = (v, d = 2) => (v === null || v === undefined ? "—" : fmt(v, d) + "%");
  // capitalización de cada empresa (miles de millones de US$): sale de la ficha diaria; antes, de megacaps_info
  const capsEmp = () => ((blk(D, "fichas_empresas") || {}).caps) || blk(D, "megacaps_info") || {};
  const merv = () => ((blk(P, "markets") || {}).argentina || [])[0] || {};

  /* ---------- Franja de números clave al principio de cada pestaña ---------- */
  const K = (n, v, pie, tip) => `<div class="kpi-big"${tip ? ` title="${esc(tip)}"` : ""}><span class="n">${esc(n)}</span><b>${v}</b><span>${pie || ""}</span></div>`;
  const kpis = (cards) => { const c = cards.filter(Boolean); return c.length ? `<div class="kpi-row">${c.join("")}</div>` : ""; };
  const enHoy = (h) => (h ? `${h} <span class="na">hoy</span>` : "");
  const enMes = (h) => (h ? `${h} <span class="na">en el mes</span>` : "");
  const mkId = (id) => Object.values(blk(P, "markets") || {}).flat().find((x) => x && x.id === id) || {};
  const tsyPl = (pl) => ((blk(D, "treasuries") || {}).curva || []).find((r) => r.plazo === pl) || {};
  const mkK = (id, n, inv, d) => { const r = mkId(id); return r.last == null ? "" : K(n, fmt(r.last, d ?? dec(r.last)), enHoy((inv ? chgInv : chg)(r.d))); };
  const ustK = (pl, n) => { const t = tsyPl(pl); return t.tasa == null ? "" : K(n, pct(t.tasa, 2), enHoy(chgInv(t.d_pb, 0, " pb"))); };
  const rpK = () => { const rp = blk(D, "riesgo_pais") || {}; return K("Riesgo país", `${fmt(rp.last, 0)} pb`, enHoy(chgInv(rp.d_pb, 0, " pb"))); };
  const KP = {
    ar_macro() {
      const dol = blk(P, "dolares") || {}, cot = dol.cotizaciones || [], br = dol.brechas || {}, ta = blk(D, "tablero_ar") || {};
      const may = byId(cot, "mayorista"), ccl = byId(cot, "contadoconliqui"), rs = ta.reservas || {}, b = ta.brecha || {};
      return kpis([K("Mayorista (A3500)", fmt(may.venta, 2), enHoy(chg(may.d))), K("CCL", fmt(ccl.venta, 2), enHoy(chg(ccl.d))),
        K("Brecha CCL / oficial", pct(br.ccl_a3500 ?? b.valor, 1), enMes(b.d_mes != null ? chgInv(b.d_mes, 1, " pp") : "")),
        K("Reservas BCRA", rs.valor != null ? `US$ ${fmt(rs.valor / 1000, 1)} mil M` : "—", enMes(rs.d_mes != null ? chg(rs.d_mes, 0, " M") : "")), rpK()]);
    },
    eeuu() {
      const fed = blk(D, "fed") || {}, macro = blk(D, "us_macro") || [], fo = fedOutlook(0);
      const cpi = macro.find((r) => r.id === "CPIAUCSL") || {}, un = macro.find((r) => r.id === "UNRATE") || {};
      return kpis([K("Tasa de la Fed", fed.rango ? `${fmt(fed.rango[0], 2)}–${fmt(fed.rango[1], 2)}%` : "—",
          `<span class="na">FOMC ${dmy((fed.proximo_fomc || fed.fomc || [])[0])}${fo ? ` · ${[["recorte", fo.cut], ["mantener", fo.hold], ["suba", fo.hike]].sort((a, b) => b[1] - a[1])[0].map((x, i) => (i ? fmt(x, 0) + "%" : x)).join(" ")}` : ""}</span>`),
        ustK("2y", "Treasury 2 años"), ustK("10y", "Treasury 10 años"),
        K("Inflación (CPI)", pct(cpi.valor, 1), `<span class="na">interanual · ${esc(mesTxt(cpi.periodo || ""))}</span>`),
        K("Desempleo", pct(un.valor, 1), `<span class="na">${esc(mesTxt(un.periodo || ""))}${un.anterior != null ? ` · antes ${pct(un.anterior, 1)}` : ""}</span>`)]);
    },
    ar_usd() {
      const sob = (blk(P, "ar_market") || {}).soberanos || [], b = (t) => sob.find((r) => r.ticker === t) || {};
      const tirK = (t) => { const r = b(t); return r.tir == null ? "" : K(`TIR ${t}`, pct(r.tir, 2), `US$ ${fmt(r.usd, 2)} ${chg(r.d)} <span class="na">hoy</span>`); };
      const al = b("AL30"), gd = b("GD30"), dif = al.tir != null && gd.tir != null ? (al.tir - gd.tir) * 100 : null;
      return kpis([rpK(), tirK("GD30"), tirK("GD35"),
        K("AL30 – GD30", dif != null ? `${fmt(dif, 0)} pb` : "—", `<span class="na">TIR ley local menos ley NY</span>`, "Diferencia de TIR entre el AL30 (ley argentina) y el GD30 (ley Nueva York). Su historia está en la tabla Ley local vs ley Nueva York."),
        ustK("10y", "Treasury 10 años")]);
    },
    ar_pesos() {
      const c = carryPesos(), rf = c.ref, bc = blk(D, "ar_bcra") || {}, cau = blk(P, "cauciones") || [], rem = (blk(D, "rem") || {}).ipc_mensual || [];
      const c7 = [...cau].sort((a, b) => Math.abs(a.plazo - 7) - Math.abs(b.plazo - 7))[0];
      const r0 = rem[0];
      return kpis([rf ? K(`TEM ${rf.r.ticker}`, pct(rf.r.tem, 2), `<span class="na">LECAP de referencia, ${rf.r.dias} días</span>`) : "",
        rf && rf.real != null ? K("Tasa real", pct(rf.real, 2), `<span class="${rf.real >= 0 ? "up" : "down"}">${rf.real >= 0 ? "le gana" : "le pierde"} a la inflación esperada</span>`, "TEM de la LECAP de referencia contra la inflación mensual que espera el REM hasta su vencimiento.") : "",
        c7 ? K(`Caución ${c7.plazo} días`, `${pct(c7.tna, 1)}`, `<span class="na">TNA · TEM ${pct(c7.tem, 2)}</span>`) : "",
        K("TAMAR", pct(bc.tamar?.valor, 2), `<span class="na">TNA bancos grandes</span>`),
        r0 ? K(`Inflación esperada ${mesTxt(r0.mes)}`, pct(r0.mediana, 1), `<span class="na">mediana del REM</span>`) : ""]);
    },
    ons() {
      const ons = (blk(P, "ar_market") || {}).ons || [], mep = byId((blk(P, "dolares") || {}).cotizaciones || [], "bolsa");
      if (!ons.length) return "";
      const hoy = (r) => (mep.venta ? (r.monto_usd_dc || 0) + (r.monto_ars_o || 0) / mep.venta : 0);
      const tot = ons.reduce((a, r) => a + hoy(r), 0), prom = ons.reduce((a, r) => a + (r.monto_prom || 0), 0);
      const top = [...ons].sort((a, b) => hoy(b) - hoy(a))[0];
      const sub = ons.filter((r) => r.d > 0.0001).length, baj = ons.filter((r) => r.d < -0.0001).length;
      return kpis([K("Monto operado hoy", `US$ ${fmt(tot / 1e6, 1)} M`, prom ? `<span class="${tot / prom >= 2 ? "volalto" : "na"}">${fmt(tot / prom, 1)}× el promedio</span>` : "", `Suma de las ${ons.length} ONs de la tabla, en dólares MEP.`),
        top ? K("La más operada hoy", esc(top.especie), `<span class="na">${esc(nombreCorto(top.nombre || ""))} · US$ ${fmt(hoy(top) / 1e6, 1)} M</span>`) : "",
        (() => { const fs = curvaSob(), sp = ons.map((r) => spreadOn(r, fs)).filter((v) => v != null).sort((a, b) => a - b), tirs = ons.map((r) => r.tir).filter((v) => v != null).sort((a, b) => a - b);
          const med = (v) => v[Math.floor(v.length / 2)];
          return tirs.length ? K("TIR mediana", pct(med(tirs), 1), sp.length ? `<span class="na">${med(sp) > 0 ? "+" : ""}${fmt(med(sp), 0)} pb vs soberano</span>` : "", "Mediana de las ONs con flujo cargado; el spread, contra la curva soberana ley NY a igual duration.") : ""; })(),
        K("Suben / bajan hoy", `${sub} / ${baj}`, `<span class="na">de ${ons.length}</span>`), K("Dólar MEP", fmt(mep.venta, 2), enHoy(chg(mep.d)))]);
    },
    ar_acciones() {
      const arm = blk(P, "ar_market") || {}, cot = (blk(P, "dolares") || {}).cotizaciones || [], mv = merv(), ccl = byId(cot, "contadoconliqui");
      const mu = (blk(D, "fichas_acciones") || {}).merval_usd, muHoy = mv.last && ccl.venta ? mv.last / ccl.venta : null, etf = arm.etf_merval;
      const pl = arm.panel_lider || [], sub = pl.filter((r) => r.d > 0.0001).length, baj = pl.filter((r) => r.d < -0.0001).length;
      const d0 = (v) => (v != null && v < 1000 ? 1 : 0);
      return kpis([K("MSCI Merval", fmt(mv.last, 0), `${chg(mv.d)} <span class="na">hoy</span> · ${chg(mv.m)} <span class="na">mes</span>`, "Desde el 19/10/2026 el Merval lo calcula MSCI (base 100.000). Hasta el 16/10 se usa el S&P Merval llevado a esa base, para no perder la historia."),
        K("Merval en dólares (CCL)", muHoy ? fmt(muHoy, d0(muHoy)) : "—", mu && mu.pctl12 != null ? `<span class="na">percentil 12 m: ${fmt(mu.pctl12, 0)} (${fmt(mu.min12, d0(mu.max12))} – ${fmt(mu.max12, d0(mu.max12))})</span>` : mu && mu.d_mes_pct != null ? enMes(chg(mu.d_mes_pct, 1)) : ""),
        etf ? K("ETF MERV", `$ ${fmt(etf.precio, 2)}`, enHoy(chg(etf.d)), "gForce MSCI Merval ETF: replica el MSCI Merval; cotiza en BYMA en pesos.") : "",
        K("Panel líder", `${sub} <span class="na">suben</span> · ${baj} <span class="na">bajan</span>`, `<span class="na">de ${pl.length} acciones hoy</span>`), K("CCL", fmt(ccl.venta, 2), enHoy(chg(ccl.d)))]);
    },
    empresas: () => kpis([mkK("SPX", "S&P 500", false, 0), mkK("NDX", "Nasdaq 100", false, 0), mkK("DJI", "Dow Jones", false, 0), mkK("VIX", "VIX", true, 2), ustK("10y", "Treasury 10 años")]),
    mercados: () => kpis([mkK("DXY", "Dólar global (DXY)", true, 2), mkK("BRENT", "Brent", false, 2), mkK("ORO", "Oro", false, 0), mkK("BTC", "Bitcoin", false, 0), mkK("EEM", "Emergentes (EEM)", false, 2)]),
  };

  /* ---------- Pestañas y subpestañas ---------- */
  const TABS = [
    { k: "resumen", n: "Resumen", subs: [["resumen", "", ""]] },
    { k: "macro", n: "Macro", subs: [["ar_macro", "Argentina", "argentina"], ["eeuu", "EE.UU.", "eeuu"]] },
    { k: "renta", n: "Renta fija", subs: [["ar_usd", "Dólares", "dolares"], ["ar_pesos", "Pesos", "pesos"], ["ons", "ONs", "ons"]] },
    { k: "acciones", n: "Acciones", subs: [["ar_acciones", "Argentina", "argentina"], ["empresas", "Empresas", "empresas"]] },
    { k: "mercados", n: "Mundo", subs: [["mercados", "", ""]] },
    { k: "calendario", n: "Calendario", subs: [["calendario", "", ""]] },
  ];
  const tabDe = (v) => TABS.find((t) => t.subs.some((x) => x[0] === v)) || TABS[0];
  let ultSub = {};
  try { ultSub = JSON.parse(localStorage.getItem("ultSub") || "{}") || {}; } catch {}
  const hashDe = (v) => { const t = tabDe(v), s_ = t.subs.find((x) => x[0] === v); return t.subs.length > 1 ? `${t.k}/${s_[2]}` : t.k; };
  const vistaDeHash = (h) => {
    const [a, b] = String(h || "").split("/"); if (VIEWS[a] && !TABS.some((t) => t.k === a && t.subs.length > 1)) return a;   // direcciones viejas (#ar_usd)
    const t = TABS.find((x) => x.k === a); if (!t) return null;
    const s_ = t.subs.find((x) => x[2] === b) || t.subs.find((x) => x[0] === ultSub[t.k]) || t.subs[0]; return s_[0];
  };
  function ir(v) {
    if (!VIEWS[v]) return;
    current = v; const t = tabDe(v); ultSub[t.k] = v;
    try { localStorage.setItem("ultSub", JSON.stringify(ultSub)); } catch {}
    try { history.replaceState(null, "", "#" + hashDe(v)); } catch {}
    $("#ficha").hidden = true; render(); window.scrollTo(0, 0);
  }
  const subnav = () => { const t = tabDe(current); return t.subs.length < 2 ? "" : `<nav class="subtabs" aria-label="${esc(t.n)}">${t.subs.map(([v, n]) => `<button data-sub="${v}" aria-selected="${v === current}">${esc(n)}</button>`).join("")}<span class="na subtabs-ayuda">← → para cambiar</span></nav>`; };

  // paneles plegables (pestañas largas): se tocan desde el título y el estado queda guardado
  const PLEG_VISTAS = { ar_pesos: ["Curva CER", "Inflación implícita (tasa fija vs. CER)", "Dólar linked", "Última licitación del Tesoro", "Bonos TAMAR", "Cauciones en pesos"] };
  let PLEG = {};
  try { PLEG = JSON.parse(localStorage.getItem("pleg") || "{}") || {}; } catch {}
  function plegarPaneles(root) {
    const cerrados = PLEG_VISTAS[current]; if (!cerrados) return;
    root.querySelectorAll("section.panel > h2").forEach((h) => {
      const t = (h.firstElementChild?.textContent || "").trim(), k = `${current}:${t}`;
      const cerrado = PLEG[k] ?? cerrados.includes(t);
      h.classList.add("pleg-h"); h.dataset.pleg = k; h.title = "Tocá para plegar o desplegar";
      h.firstElementChild?.insertAdjacentHTML("afterbegin", `<i class="pleg-ic">${cerrado ? "▸" : "▾"}</i>`);
      h.parentElement.classList.toggle("plegado", cerrado);
    });
  }
  document.addEventListener("click", (e) => {
    const h = e.target.closest("h2.pleg-h"); if (!h || e.target.closest("a, button, details")) return;
    const sec = h.parentElement, cerr = !sec.classList.contains("plegado");
    sec.classList.toggle("plegado", cerr); h.querySelector(".pleg-ic").textContent = cerr ? "▸" : "▾";
    PLEG[h.dataset.pleg] = cerr; try { localStorage.setItem("pleg", JSON.stringify(PLEG)); } catch {}
  });
  // notas largas: quedan plegadas detrás de un ⓘ
  function plegarNotas(root) {
    root.querySelectorAll(".note").forEach((n) => {
      if (n.closest("details, .ficha, .ctx-card") || n.textContent.trim().length < 140) return;
      const d = document.createElement("details"); d.className = "note nota-pleg";
      d.innerHTML = `<summary>ⓘ Cómo leerlo</summary><div>${n.innerHTML}</div>`; n.replaceWith(d);
    });
  }

  function viewArMacro() {
    const dol = blk(P, "dolares") || {}, cot = dol.cotizaciones || [], br = dol.brechas || {};
    const ban = blk(D, "bandas"), bc = blk(D, "ar_bcra") || {}, rp = blk(D, "riesgo_pais") || {};
    const ip = blk(D, "ipc") || {}, em = blk(D, "emae") || {}, rem = blk(D, "rem") || {};
    const a3500 = byId(cot, "mayorista").venta;
    const dolHtml = table(["", "Compra", "Venta", "Día", "Sem", "Mes", "Año"], cot.filter((r) => r.id !== "oficial").map((r) => [esc(r.nombre), fmt(r.compra, 2), fmt(r.venta, 2), chg(r.d), chg(r.w), chg(r.m), chg(r.y)]))
      + `<h3>Brechas y banda</h3><dl class="kv"><dt>CCL / A3500</dt><dd>${pct(br.ccl_a3500, 1)}</dd><dt>MEP / A3500</dt><dd>${pct(br.mep_a3500, 1)}</dd><dt>CCL / MEP</dt><dd>${pct(br.ccl_mep, 1)}</dd>
        <dt>Piso / techo ${ban ? `(${dmy(ban.fecha)})` : ""}</dt><dd>${ban ? `${fmt(ban.piso, 2)} / ${fmt(ban.techo, 2)}` : "—"}</dd><dt>Distancia del A3500 al techo</dt><dd>${ban && a3500 ? pct((ban.techo / a3500 - 1) * 100, 1) : "—"}</dd></dl>`;
    const riesgoHtml = `<dl class="kv"><dt>Riesgo país (${dmy(rp.date)})</dt><dd>${fmt(rp.last, 0)} pb</dd><dt>Variación diaria</dt><dd>${chgInv(rp.d_pb, 0, " pb")} · ${chgInv(rp.d)}</dd>
      <dt>Variación semanal</dt><dd>${chgInv(rp.w)}</dd><dt>Variación mensual</dt><dd>${chgInv(rp.m)}</dd><dt>Variación anual</dt><dd>${chgInv(rp.y)}</dd></dl>
      <div class="note">Colores invertidos: verde = baja el riesgo país.</div>`;
    const bcraHtml = `<dl class="kv"><dt>Reservas brutas (${dmy(bc.reservas?.fecha)})</dt><dd>US$ ${fmt(bc.reservas?.valor, 0)} M · ${chg(bc.reservas?.m)} mes</dd>
      <dt>Compras del BCRA (${dmy(bc.compras?.fecha)})</dt><dd>US$ ${fmt(bc.compras?.valor, 0)} M</dd>
      <dt>Compras acumuladas en el mes</dt><dd>US$ ${fmt(bc.compras?.mes_acum, 0)} M</dd><dt>Compras acumuladas en el año</dt><dd>US$ ${fmt(bc.compras?.anio_acum, 0)} M</dd></dl>`;
    const tasasHtml = table(["", "TNA", "Fecha"], [["TAMAR bancos privados", bc.tamar], ["BADLAR bancos privados", bc.badlar], ["Plazo fijo 30 días", bc.plazo_fijo]].map(([n, v]) => [n, v ? pct(v.valor) : "—", dmy(v?.fecha)]));
    const sa = (blk(D, "sorpresas") || {}).ar || {}, sIpc = sa.ipc || [], uS = sIpc[sIpc.length - 1];
    const sorpTxt = (v) => (v == null ? "—" : chgInv(v, 1, " pp"));
    const sorpHtml = `<h3>Sorpresa de inflación · INDEC vs REM</h3>` + (sIpc.length ? table(["Mes", "REM esperaba", "INDEC", "Sorpresa"], sIpc.slice(-6).reverse().map((r) => Object.assign([mesTxt(r.mes), pct(r.rem, 1), pct(r.real, 1), sorpTxt(r.sorpresa)], { ind: "sorp_ipc", cls: "clic" })), [0])
        : `<div class="empty">Se arma a partir de ahora: cada mes se guarda lo que esperaba el REM antes del dato.</div>`)
      + (sa.proximo ? `<div class="note">Próximo dato (${esc(mesTxt(sa.proximo.mes))}): el REM espera ${pct(sa.proximo.rem, 1)}. Sorpresa en rojo cuando la inflación vino más alta de lo esperado. Clic para ver su interpretación.</div>` : "");
    const actHtml = `<dl class="kv"><dt>IPC ${esc(ip.periodo || "")}</dt><dd>${pct(ip.mensual, 1)} m/m · ${pct(ip.interanual, 1)} i.a.${uS && uS.mes === ip.periodo ? ` · ${sorpTxt(uS.sorpresa)} vs REM` : ""}</dd>
      <dt>EMAE ${esc(em.periodo || "")} (desest.)</dt><dd>${chg(em.mensual_desest, 1)} m/m · ${chg(em.interanual, 1)} i.a.</dd></dl>`
      + `<h3>Inflación esperada · REM ${esc(rem.informe || "")}</h3>` + table(["", ...(rem.ipc_mensual || []).map((r) => r.mes.slice(5, 7) + "/" + r.mes.slice(2, 4)), "12 meses"],
        rem.ipc_mensual ? [["IPC mensual (mediana)", ...rem.ipc_mensual.map((r) => pct(r.mediana, 1)), pct(rem.ipc_12m, 1)]] : [])
      + ((rem.tipo_cambio || []).length ? table(["", ...rem.tipo_cambio.map((r) => r.mes.slice(5, 7) + "/" + r.mes.slice(2, 4))], [["Dólar mayorista esperado", ...rem.tipo_cambio.map((r) => fmt(r.mediana, 0))]]) : "") + sorpHtml;
    const fu = blk(D, "futuros_dolar") || {};
    const fwFut = fu.spot ? forwards((fu.contratos || []).map((c) => ({ ...c, ticker: c.especie })), (c) => c.dias, (c) => (c.precio ? c.precio / fu.spot : NaN), 20, 30) : {};
    const futHtml = table(["Contrato", "Vto.", "Días", "Precio", "Var. día", "Tasa efectiva", "TNA", "TEA", `<span title="Devaluación mensual que descuenta el mercado entre el contrato indicado debajo y este">Dev. forward mensual</span>`, "Int. abierto"],
        (fu.contratos || []).map((c) => [esc(c.especie), dmy(c.vto), c.dias, fmt(c.precio, 2), chg(c.var), pct(c.tasa_efectiva), pct(c.tna), pct(c.tea), fwCell(fwFut[c.especie]), fmt(c.interes_abierto, 0)]))
      + `<div class="note">Cierres oficiales de A3 (ex Matba-Rofex). Tasas implícitas contra el mayorista A3500 ${fmt(fu.spot, 2)}: efectiva = futuro ÷ mayorista − 1; TNA en base 365. Devaluación forward: la mensual implícita entre el vencimiento del contrato indicado debajo y el de este (el primero, desde hoy); permite ver en qué meses el mercado concentra la suba del dólar.</div>`;
    return `<div class="cols-2"><div class="view">${panel("Dólares", dolHtml, { lead: true, meta: meta(P, "dolares") })}${panel("Riesgo país", riesgoHtml, { meta: meta(D, "riesgo_pais") })}</div>
      <div class="view">${panel("BCRA", bcraHtml, { meta: meta(D, "ar_bcra") })}${panel("Tasas de referencia", tasasHtml, { meta: meta(D, "ar_bcra") })}${panel("Inflación y actividad", actHtml, { meta: meta(D, "rem") })}</div></div>
      ${panel("Dólar futuro", futHtml, { meta: meta(D, "futuros_dolar") })}`;
  }

  // Tabla estilo bonistas para bonos en dólares
  /* ---------- Columnas a elección: cada tabla tiene columnas fijas y opcionales; la elección queda guardada ---------- */
  let COLS = {};
  try { COLS = JSON.parse(localStorage.getItem("cols") || "{}") || {}; } catch {}
  // id: nombre de la elección (tablas que comparten columnas usan el mismo); fijas: [{h, f}]; opc: [{k, h, n, f, def}]
  function columnas(id, fijas, opc) {
    const sel = COLS[id] || opc.filter((o) => o.def).map((o) => o.k);
    const usadas = [...fijas, ...opc.filter((o) => sel.includes(o.k))];
    const boton = `<details class="cols-sel"><summary>Columnas ▾</summary><div class="cols-menu"><b>Siempre visibles</b><span class="na">${fijas.map((c) => c.n || c.h).join(", ")}</span><b>Opcionales</b>
      ${opc.map((o) => `<label><input type="checkbox" data-colid="${id}" data-colk="${o.k}" ${sel.includes(o.k) ? "checked" : ""}>${esc(o.n || o.h)}</label>`).join("")}</div></details>`;
    return { head: usadas.map((c) => c.h), row: (r) => usadas.map((c) => c.f(r)), boton };
  }
  // Treasury interpolado a una duration (para el spread de cada bono contra EE.UU.)
  const ustA = (x) => { const pl = { "3m": 0.25, "2y": 2, "5y": 5, "10y": 10, "30y": 30 }, c = ((blk(D, "treasuries") || {}).curva || []).map((r) => [pl[r.plazo], r.tasa]).filter((p) => p[0] != null && p[1] != null).sort((a, b) => a[0] - b[0]);
    if (!c.length || x == null) return null; if (x <= c[0][0]) return c[0][1]; for (let i = 0; i < c.length - 1; i++) if (x <= c[i + 1][0]) return c[i][1] + (c[i + 1][1] - c[i][1]) * (x - c[i][0]) / (c[i + 1][0] - c[i][0]); return c[c.length - 1][1]; };
  // convexidad (años²), con capitalización anual y los flujos futuros por 100 VN
  function convexidad(r) {
    const liq = (blk(P, "ar_market") || {}).liquidacion; if (!r.flujos || r.tir == null || !liq) return null;
    const y = r.tir / 100, t0 = new Date(liq + "T12:00:00Z"); let pv = 0, cx = 0;
    for (const f of r.flujos) { const t = (new Date(f[0] + "T12:00:00Z") - t0) / 864e5 / 365; if (t <= 0) continue; const v = f[4] / Math.pow(1 + y, t); pv += v; cx += v * t * (t + 1); }
    return pv ? cx / pv / Math.pow(1 + y, 2) : null;
  }
  const COLS_BONOS = () => columnas("bonos",
    [{ h: "Ticker", f: tk }, { h: "Precio", f: (r) => fmt(r.usd, 2) }, { h: "Dif", n: "Día", f: (r) => chg(r.d) }, { h: "TIR", f: (r) => pct(r.tir, 1) },
     { h: `<span title="TIR del bono menos la de sus vecinos de duration, en pb. Positivo: rinde más (barato)">vs curva</span>`, n: "vs curva", f: (r) => vcCell(r._vc) },
     { h: "MD", f: (r) => fmt(r.dur_mod, 2) }, { h: "Próx. pago", f: (r) => (r.dias_prox != null ? `${r.dias_prox} d<span class="sub">${fmt(r.monto_prox, 2)}</span>` : "—") }],
    [{ k: "tir1m", def: true, h: `<span title="Cambio de la TIR en el último mes, en pb. Rojo: subió (el precio cayó)">TIR 1 m</span>`, n: "Cambio de TIR en el mes", f: (r) => dTasa(r.tir, (atras()[r.ticker] || {}).m) },
     { k: "ust", h: `<span title="TIR del bono menos la del Treasury de igual plazo (interpolado), en pb: el riesgo país de cada bono">vs UST</span>`, n: "Spread contra el Treasury", f: (r) => { const u = ustA(r.dur_mod); return r.tir != null && u != null ? `${fmt((r.tir - u) * 100, 0)} pb` : "—"; } },
     { k: "rc", h: `<span title="Cupón anual vigente sobre el precio: lo que paga en efectivo por año">Rend. corr.</span>`, n: "Rendimiento corriente", f: (r) => { const c = (r.cond || {}).cupon; return c != null && r.usd ? pct(c / r.usd * 100, 1) : "—"; } },
     { k: "cupon", h: "Cupón", n: "Cupón vigente", f: (r) => { const c = (r.cond || {}).cupon; return c != null ? pct(c, 3) : "—"; } },
     { k: "anio", h: `<span title="Variación del precio en el año (sin contar cupones)">Precio año</span>`, n: "Variación del precio en el año", f: (r) => chg(r.y) },
     { k: "tir1s", h: `<span title="Cambio de la TIR en la última semana, en pb. Rojo: subió (el precio cayó)">TIR 1 s</span>`, n: "Cambio de TIR en la semana", f: (r) => dTasa(r.tir, (atras()[r.ticker] || {}).s) },
     { k: "conv", h: `<span title="Convexidad: cuánto de más gana el precio si la TIR baja (o de menos pierde si sube) frente a lo que dice la duration">Convex.</span>`, n: "Convexidad", f: (r) => { const c = convexidad(r); return c != null ? fmt(c, 1) : "—"; } },
     { k: "vol", h: "Vol (M)", n: "Volumen", f: (r) => fmt(r.vol, 1) }, { k: "par", h: "Paridad", n: "Paridad", f: (r) => pct(r.paridad, 1) },
     { k: "vt", h: "VT", n: "Valor técnico", f: (r) => fmt(r.vt, 2) }, { k: "dvto", h: "Días vto.", n: "Días al vencimiento", f: (r) => r.dias_vto ?? "—" }]);
  /* ---------- Filtros por tabla: botones (guardados) y un buscador de texto ---------- */
  let FILT = {}, BUSQ = {};
  try { FILT = JSON.parse(localStorage.getItem("filt") || "{}") || {}; } catch {}
  // grupos: [{k, ops: [[valor, texto]]}] (el primero de cada grupo es "todos"); chk: [{k, n}] interruptores
  function barraFiltros(id, grupos, chk = []) {
    const f = FILT[id] || {};
    return `<div class="filtros" data-fid="${id}">${grupos.map((g) => `<span class="fgrupo">${g.ops.map(([v, n]) => `<button class="fchip" data-fk="${g.k}" data-fv="${v}" aria-pressed="${(f[g.k] || "") === v}">${esc(n)}</button>`).join("")}</span>`).join("")}
      ${chk.map((c) => `<button class="fchip" data-fk="${c.k}" data-fv="${f[c.k] ? "" : "1"}" aria-pressed="${!!f[c.k]}">${esc(c.n)}</button>`).join("")}
      <input class="fbusq" data-fid="${id}" type="search" placeholder="Filtrar por ticker…" value="${esc(BUSQ[id] || "")}" aria-label="Filtrar filas"></div>`;
  }
  const filtro = (id) => FILT[id] || {};
  const tramoDe = (md) => (md == null ? "" : md < 2 ? "corto" : md <= 5 ? "medio" : "largo");
  // filas que pasan los filtros de bonos (ley, tramo de duration y si operó hoy)
  const pasaBono = (r) => { const f = filtro("bonos"); return (!f.tramo || tramoDe(r.dur_mod) === f.tramo) && (!f.op || r.opero !== false); };
  const tablaBonos = (rows) => { const c = COLS_BONOS(), v = rows.filter(pasaBono);
    return `<div class="tabla-barra">${c.boton}</div>` + (v.length ? table(c.head, v.map((r) => fila(r, c.row(r)))) : `<div class="empty">Ningún bono con los filtros elegidos.</div>`); };

  // Obligaciones negociables más operadas (la lista se arma cada día con el monto promedio de 20 ruedas)
  // TIR de la curva soberana ley NY (ajuste logarítmico) a una duration dada: referencia para el spread de las ONs
  function curvaSob() {
    const ny = ((blk(P, "ar_market") || {}).soberanos || []).filter((r) => r.ley === "NY" && r.tir != null && r.dur_mod != null).sort((a, b) => a.dur_mod - b.dur_mod);
    const aj = ajusteLog(ny.map((r) => ({ x: r.dur_mod, y: r.tir }))); if (!aj) return null;
    const lo = ny[0].dur_mod * 0.6, hi = ny[ny.length - 1].dur_mod * 1.3;   // fuera del tramo de los soberanos no se extrapola
    return (x) => (x >= lo && x <= hi ? aj.f(x) : NaN);
  }
  const spreadOn = (r, f) => { if (!f || r.tir == null || r.dur_mod == null) return null; const v = (r.tir - f(r.dur_mod)) * 100; return Number.isFinite(v) ? v : null; };
  function tablaOns(arm, m) {
    const ons = arm.ons || []; if (!ons.length) return "";
    const mep = byId((blk(P, "dolares") || {}).cotizaciones || [], "bolsa").venta;
    const hoy = (r) => (mep ? (r.monto_usd_dc || 0) + (r.monto_ars_o || 0) / mep : null);
    const rel = (r) => { const h = hoy(r); if (h == null || !r.monto_prom) return `<span class="na">—</span>`; const x = h / r.monto_prom;
      return `<span class="${x >= 2 ? "volalto" : x < 0.5 ? "na" : ""}" title="Monto de hoy ÷ promedio de las 20 ruedas anteriores (US$ ${fmt(r.monto_prom / 1e6, 2)} M)">${fmt(x, 1)}×</span>`; };
    const usd = (v) => (v == null ? "—" : `US$ ${fmt(v / 1e6, v < 1e5 ? 2 : 1)} M`);
    const fs = curvaSob();
    const spTxt = (r) => { const v = spreadOn(r, fs); return v == null ? `<span class="na">—</span>` : `${v > 0 ? "+" : ""}${fmt(v, 0)} pb`; };
    // cupón de los próximos 12 meses (por 100 VN) y rendimiento corriente, a partir del flujo
    const cup12 = (r) => { if (!r.flujos || !r.flujos.length) return null; const lim = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
      return r.flujos.filter((f) => f[0] <= lim).reduce((a, f) => a + f[2], 0); };
    const cO = columnas("ons",
      [{ h: "Ticker", f: (r) => tk({ ...r, ticker: r.especie }) }, { h: "Emisor", f: (r) => (r.nombre ? `<span class="na nom" title="${esc(r.nombre)}">${esc(nombreCorto(r.nombre))}</span>` : `<span class="na">—</span>`) },
       { h: "Precio", f: (r) => (r.precio != null ? `${r.usd != null ? "US$ " : "$ "}${fmt(r.precio, 2)}` : "—") }, { h: "Día", f: (r) => chg(r.d) },
       { h: "TIR", f: (r) => (r.tir != null ? pct(r.tir, 1) : `<span class="na">—</span>`) }, { h: "MD", f: (r) => (r.dur_mod != null ? fmt(r.dur_mod, 2) : `<span class="na">—</span>`) },
       { h: `<span title="TIR de la ON menos la de la curva soberana ley NY a la misma duration">vs soberano</span>`, n: "vs soberano", f: spTxt }],
      [{ k: "mes", def: true, h: "Mes", n: "Variación del mes", f: (r) => chg(r.m) },
       { k: "prox", def: true, h: "Próx. pago", n: "Próximo pago", f: (r) => (r.proximo_pago ? `${dmy(r.proximo_pago)}${r.monto_prox != null ? ` <span class="sub">${fmt(r.monto_prox, 2)}</span>` : ""}` : "—") },
       { k: "vto", def: true, h: "Vto.", n: "Vencimiento", f: (r) => (r.vto ? dmy(r.vto) : "—") },
       { k: "monto", def: true, h: "Monto hoy", n: "Monto operado hoy", f: (r) => usd(hoy(r)) }, { k: "volrel", def: true, h: "Vol. rel.", n: "Volumen relativo", f: rel },
       { k: "cupon", h: `<span title="Intereses que paga en los próximos 12 meses, por 100 VN">Cupón 12 m</span>`, n: "Cupón de los próximos 12 meses", f: (r) => { const c = cup12(r); return c != null ? fmt(c, 2) : "—"; } },
       { k: "rc", h: `<span title="Intereses de los próximos 12 meses sobre el precio">Rend. corr.</span>`, n: "Rendimiento corriente", f: (r) => { const c = cup12(r); return c != null && r.usd ? pct(c / r.usd * 100, 1) : "—"; } },
       { k: "par", h: "Paridad", n: "Paridad", f: (r) => (r.paridad != null ? pct(r.paridad, 1) : "—") }, { k: "vt", h: "VT", n: "Valor técnico", f: (r) => (r.vt != null ? fmt(r.vt, 2) : "—") },
       { k: "ley", h: `<span title="Por el ISIN: los locales empiezan con AR; los internacionales son emisiones bajo ley extranjera (casi siempre Nueva York)">Ley</span>`, n: "Ley", f: (r) => (r.ley === "NY" ? "NY" : r.ley === "Local" ? "Local" : "—") },
       { k: "sector", h: "Sector", n: "Sector del emisor", f: (r) => `<span class="na">${esc(r.sector || "—")}</span>` }]);
    const fO = filtro("ons"), onsV = ons.filter((r) => (!fO.tramo || tramoDe(r.dur_mod) === fO.tramo) && (!fO.op || r.opero !== false) && (!fO.ley || r.ley === fO.ley) && (!fO.sec || r.sector === fO.sec));
    const secsO = [...new Set(ons.map((r) => r.sector).filter(Boolean))].sort();
    const barraO = barraFiltros("ons", [{ k: "tramo", ops: [["", "Todo plazo"], ["corto", "Corto (MD < 2)"], ["medio", "Medio (2 a 5)"], ["largo", "Largo (> 5)"]] },
      { k: "ley", ops: [["", "Todas las leyes"], ["NY", "Ley NY"], ["Local", "Ley local"]] }, ...(secsO.length > 1 ? [{ k: "sec", ops: [["", "Todos los sectores"], ...secsO.map((x) => [x, x])] }] : [])], [{ k: "op", n: "Solo las que operaron" }]);
    const tabla = `<div class="tabla-barra">${cO.boton}</div>` + (onsV.length ? table(cO.head, onsV.map((r) => fila(r, cO.row(r))), [1]) : `<div class="empty">Ninguna ON con los filtros elegidos.</div>`);
    const pts = ons.filter((r) => r.tir != null && r.dur_mod != null);
    // curva propia de las ONs (la soberana queda fuera de la escala: rinde varios puntos más y aplastaba el gráfico)
    const sp = pts.map((r) => ({ label: r.base || r.especie, v: spreadOn(r, fs), nombre: r.nombre })).filter((x) => x.v != null).sort((a, b) => a.v - b.v);
    const tramo = fs && pts.length ? [Math.min(...pts.map((r) => r.dur_mod)), Math.max(...pts.map((r) => r.dur_mod))].map((d) => fs(d)).filter(Number.isFinite) : [];
    const graf = pts.length >= 2 ? `<div class="cols-2">${panel("Curva de ONs en dólares", curve([
        { name: "Obligaciones negociables", cls: "s1", fit: true, points: pts.map((r) => ({ x: r.dur_mod, y: r.tir, label: r.base || r.especie, sinop: r.opero === false })) }],
        { xlabel: "Duration modificada (años)", ylabel: "TIR %", title: "Curva de ONs" })
      + `<div class="note">Cada punto es una ON (especie en dólares MEP); la línea, el ajuste de la curva. Por encima de la línea, la ON rinde más que sus pares de igual duration.${tramo.length === 2 ? ` En este tramo, la curva soberana ley NY rinde entre ${pct(Math.min(...tramo), 1)} y ${pct(Math.max(...tramo), 1)}.` : ""}</div>`, { meta: m })}
      ${sp.length ? panel("Spread contra el soberano", barrasH(sp, " pb") + `<div class="note">TIR de cada ON menos la de la curva soberana ley NY a la misma duration, en pb. Negativo: el mercado le pide menos tasa que al Tesoro (mejor crédito).</div>`, { src: "" }) : ""}</div>` : "";
    return barraO + panel("Obligaciones negociables · más operadas", tabla
      + `<div class="note">Las ${ons.length} obligaciones negociables con más monto operado (promedio de las últimas 20 ruedas, sumando la especie en pesos, la de dólar MEP y la de cable). Precio por 100 VN de la especie en dólares MEP. TIR y duration: cálculo propio con el flujo de fondos de Rava (por 100 VN) y ese precio; tocá una fila para ver la ficha con el flujo. "vs soberano": TIR de la ON menos la de la curva soberana ley NY a la misma duration. La lista se actualiza sola cada día.</div>`, { meta: m, src: m.source ? `${esc(m.source.split(";")[0])} · ${hhmm(m.updated)}` : "" })
      + graf;
  }

  function viewArUSD() {
    const arm = blk(P, "ar_market") || {}, sob = arm.soberanos || [], bop = arm.bopreal || [];
    const byMd = (a) => [...a].sort((x, y) => (x.dur_mod ?? 99) - (y.dur_mod ?? 99));
    const ny = byMd(sob.filter((r) => r.ley === "NY")), ar = byMd(sob.filter((r) => r.ley === "Local"));
    for (const g of [ny, ar]) { const v = vsCurva(g, "dur_mod", "tir", 0.08); for (const r of g) r._vc = v[r.ticker]; }
    const m = meta(P, "ar_market");
    const ley = filtro("bonos").ley || "";
    const tablas = barraFiltros("bonos", [{ k: "ley", ops: [["", "Todas las leyes"], ["NY", "Ley NY"], ["Local", "Ley local"]] },
        { k: "tramo", ops: [["", "Todo plazo"], ["corto", "Corto (MD < 2)"], ["medio", "Medio (2 a 5)"], ["largo", "Largo (> 5)"]] }], [{ k: "op", n: "Solo los que operaron" }])
      + (ley !== "Local" ? panel("Bonos USD · Ley Nueva York", tablaBonos(ny), { lead: true, meta: m }) : "")
      + (ley !== "NY" ? panel("Bonos USD · Ley Argentina", tablaBonos(ar), { lead: ley === "Local", meta: m }) : "");
    const grafico = panel("Curva en dólares MEP", curve([
        { name: "Ley Nueva York", cls: "s1", fit: true, points: ny.filter((r) => r.tir != null).map((r) => ({ x: r.dur_mod, y: r.tir, label: r.ticker, sinop: r.opero === false })) },
        { name: "Ley Argentina", cls: "s2", fit: true, points: ar.filter((r) => r.tir != null).map((r) => ({ x: r.dur_mod, y: r.tir, label: r.ticker, sinop: r.opero === false })) },
        { name: "BOPREAL", cls: "s3", points: (arm.bopreal || []).filter((r) => r.tir != null && r.dur_mod != null && r.tir >= 3).map((r) => ({ x: r.dur_mod, y: r.tir, label: r.ticker, sinop: r.opero === false })) },
        { name: "Hace 1 mes (punteada)", cls: "ghost", fit: true, nodots: true, nolabel: true, ghost: true, points: curvaAtras(ny, "dur_mod", "tir", 30 / 365) },
        { name: "", cls: "ghost", fit: true, nodots: true, nolabel: true, ghost: true, points: curvaAtras(ar, "dur_mod", "tir", 30 / 365) }],
        { xlabel: "Duration modificada (años)", ylabel: "TIR %", title: "Curva de bonos en dólares" })
      + `<div class="note">Precio por 100 VN en dólares MEP, liquidación ${dmy(arm.liquidacion)}. Línea: ajuste logarítmico de cada curva. "vs curva": cuántos pb rinde por encima (verde, relativamente barato) o por debajo (rojo, caro) de lo que marcan sus 4 vecinos de duration de la misma ley; con menos de un mes al vencimiento no se calcula. Próx. pago: días y monto por 100 VN.</div>`, { src: "" });
    const leyH = ((blk(D, "fichas_bonos") || {}).ley) || [];
    const leyHtml = leyH.length ? table(["Par", "Hoy", "Mes", "Rango 12 meses", "Percentil", "6 meses", "Lectura"], leyH.map((h) => { const x = datosLey(h.local);
        const lect = x.pctl == null ? `<span class="na">—</span>` : x.pctl >= 80 ? chip("verde", `${h.local} barato`) : x.pctl <= 20 ? chip("rojo", `${h.local} caro`) : chip("amarillo", "Normal");
        return Object.assign([`${h.local} – ${h.ny}`, `<b>${fmt(x.valor, 0)} pb</b>`, chg(x.d_mes, 0, " pb"), `${fmt(h.min12, 0)} – ${fmt(h.max12, 0)} pb`, x.pctl != null ? fmt(x.pctl, 0) : "—", spark(h.serie, null), lect], { ind: "ley:" + h.local, cls: "clic" }); }), [0])
      + `<div class="note">TIR del bono de ley argentina menos la de su gemelo de ley Nueva York, en pb. Positiva: el de ley local rinde más (el mercado cobra la menor protección legal). Lectura según dónde está dentro de su rango de 12 meses: percentil 80 o más, el de ley local está barato contra su par; 20 o menos, caro. Hoy: con los precios en vivo; la historia sale de las fichas diarias. Clic en cada par para ver su interpretación.</div>` : `<div class="empty">Se calcula con la historia de las fichas (corrida diaria).</div>`;
    const PL = [1, 2, 3, 4, 5, 6], tN = tramosFw(ny, PL), tA = tramosFw(ar, PL);
    const claves = [...new Set([...tN, ...tA].map((t) => t.tramo.join("-")))].sort((x, y) => parseFloat(x) - parseFloat(y));
    const fwUsd = claves.length ? panel("Tasas forward en dólares", table(["Tramo de duration", "Ley NY", "Ley local"], claves.map((k) => {
        const n = tN.find((t) => t.tramo.join("-") === k), a = tA.find((t) => t.tramo.join("-") === k), [x, y] = k.split("-").map(Number);
        return [`${anios(x)} → ${anios(y)}`, n ? pct(n.fw, 1) : "—", a ? pct(a.fw, 1) : "—"]; }), [0])
      + `<div class="note">TIR anual que descuenta el mercado para cada tramo, calculada sobre la curva ajustada (la línea del gráfico), no bono contra bono, que salta mucho. Si las forwards largas son más bajas que la TIR corta, el mercado espera que el riesgo de crédito baje con el tiempo; si son más altas, que siga alto o empeore.</div>`, { src: "" }) : "";
    return `${rueda()}<div class="cols-split"><div class="view">${tablas}${panel("Ley local vs ley Nueva York", leyHtml, { meta: meta(D, "fichas_bonos") })}</div><div class="sticky">${grafico}${fwUsd}</div></div>
      ${panel("BOPREAL", tablaBonos(bop) + `<div class="note">Serie 1 (A a D): vencimiento 31/10/27. Serie 4 (A8, B8, en el gráfico de la curva): 3% anual semestral, amortización íntegra el 31/10/28; la A8 tiene rescate anticipado a opción del tenedor desde el 30/04/28 (Com. "B" 12999 del BCRA).</div>`, { meta: m })}
`;
  }
  function viewOns() { const arm = blk(P, "ar_market") || {}; return `${rueda()}${tablaOns(arm, meta(P, "ar_market")) || `<div class="empty">Sin datos todavía.</div>`}`; }

  function viewArPesos() {
    const arm = blk(P, "ar_market") || {}, bc = blk(D, "ar_bcra") || {}, rem = blk(D, "rem") || {};
    const pf = (arm.pesos_fija || []).filter((r) => r.precio != null);
    const cer = (arm.cer_tamar || []).filter((r) => r.tipo === "CER"), tamar = (arm.cer_tamar || []).filter((r) => r.tipo === "TAMAR");
    const m = meta(P, "ar_market");
    const ref = `<div class="strip">${[["TAMAR", bc.tamar], ["BADLAR", bc.badlar], ["Plazo fijo 30 d", bc.plazo_fijo]].map(([n, v]) => `<span><b>${n}</b> ${v ? pct(v.valor) : "—"} TNA</span>`).join("")}
      ${(blk(P, "cauciones") || []).map((c) => `<span><b>Caución ${c.plazo} d</b> ${pct(c.tna)} TNA</span>`).join("")}
      <span><b>CER</b> ${fmt(bc.cer?.valor, 2)}</span><span><b>UVA</b> ${fmt(bc.uva?.valor, 2)}</span></div>`;
    const vcF = vsCurva(pf, "dias", "tem", 30), vcC = vsCurva(cer, "dur_mod", "tir", 0.08);
    const fwF = forwards(pf, (r) => r.dias, (r) => (r.pago_final && r.precio ? r.pago_final / r.precio : NaN), 20, 30);
    // columnas a elección y filtros (tipo, plazo, operados) de las tablas en pesos
    const fP = filtro("pesos"), pasaP = (r, dias) => (!fP.plazo || (fP.plazo === "c" ? dias < 90 : fP.plazo === "m" ? dias >= 90 && dias <= 180 : dias > 180)) && (!fP.op || r.opero !== false);
    const cpMap = Object.fromEntries(carryPesos().rows.map((x) => [x.r.ticker, x]));
    const cF = columnas("fija",
      [{ h: "Ticker", f: tk }, { h: "Vto.", f: (r) => dmy(r.vto) }, { h: "Días", f: (r) => r.dias }, { h: "Precio", f: (r) => fmt(r.precio, 2) }, { h: "Dif", n: "Día", f: (r) => chg(r.d) }, { h: "TEM", f: (r) => pct(r.tem) },
       { h: `<span title="TEM de la letra menos la de la curva ajustada a su plazo, en pb de TEM. Positivo: rinde más que sus vecinas">vs curva</span>`, n: "vs curva", f: (r) => vcCell(vcF[r.ticker]) }],
      [{ k: "tem1m", def: true, h: `<span title="Cambio de la TEM en el último mes, en pb de TEM">TEM 1 m</span>`, n: "Cambio de TEM en el mes", f: (r) => dTasa(r.tem, (atras()[r.ticker] || {}).m) },
       { k: "fw", def: true, h: `<span title="TEM que el mercado descuenta para el tramo que empieza en el vencimiento de la letra anterior">Forward</span>`, n: "Tasa forward", f: (r) => fwCell(fwF[r.ticker]) },
       { k: "real", h: `<span title="TEM descontada la inflación mensual que espera el REM hasta el vencimiento">Tasa real</span>`, n: "Tasa real (vs. REM)", f: (r) => { const x = cpMap[r.ticker]; return x && x.real != null ? `<span class="${x.real >= 0 ? "up" : "down"}">${x.real > 0 ? "+" : ""}${fmt(x.real, 2)}%</span>` : "—"; } },
       { k: "be", h: `<span title="Inflación mensual que iguala la letra con un bono CER de igual plazo">Infl. implícita</span>`, n: "Inflación implícita (vs. CER)", f: (r) => (r.inflacion_implicita != null ? pct(r.inflacion_implicita) : "—") },
       { k: "eq", h: `<span title="Mayorista al vencimiento que iguala invertir en la letra con comprar dólares hoy">Dólar equil.</span>`, n: "Dólar de equilibrio", f: (r) => { const x = cpMap[r.ticker]; return x && x.eq ? fmt(x.eq, 0) : "—"; } },
       { k: "tipo", h: "Tipo", n: "Tipo (LECAP o BONCAP)", f: (r) => r.tipo }, { k: "pago", h: "Pago final", n: "Pago final por 100 VN", f: (r) => fmt(r.pago_final, 2) },
       { k: "tna", h: "TNA", n: "TNA", f: (r) => pct(r.tna, 1) }, { k: "vol", h: "Vol (M)", n: "Volumen", f: (r) => (r.vol != null ? fmt(r.vol / 1e6, 1) : "—") }]);
    const pfV = pf.filter((r) => (!fP.tipo || r.tipo === fP.tipo) && pasaP(r, r.dias));
    const barraP = barraFiltros("pesos", [{ k: "tipo", ops: [["", "LECAP y BONCAP"], ["LECAP", "LECAP"], ["BONCAP", "BONCAP"]] },
      { k: "plazo", ops: [["", "Todo plazo"], ["c", "Hasta 3 meses"], ["m", "3 a 6 meses"], ["l", "Más de 6 meses"]] }], [{ k: "op", n: "Solo las que operaron" }]);
    const fija = panel("Tasa fija · LECAP y BONCAP", `<div class="tabla-barra">${cF.boton}</div>` + (pfV.length ? table(cF.head, pfV.map((r) => fila(r, cF.row(r)))) : `<div class="empty">Ninguna letra con los filtros elegidos.</div>`)
      + (() => { const la = blk(D, "lecaps_auto") || {}, sinPago = pf.filter((r) => r.pago_final == null).map((r) => r.ticker);
          return `<div class="note">"vs curva": pb de TEM por encima (verde, relativamente barata) o por debajo (roja, cara) de lo que marcan sus 4 vecinos de plazo; con menos de 30 días no se calcula. Forward: TEM que el mercado descuenta para el tramo entre el vencimiento de la letra indicada debajo (al menos 20 días antes) y el de esta; si va bajando a lo largo de la curva, el mercado espera bajas de tasa. Las letras nuevas se suman solas: el pago final se calcula con la TEM y la fecha de emisión de la ficha de BYMA (o del resultado de licitación de Finanzas).${(la.automaticas || []).length ? ` Calculadas automáticamente: ${esc(la.automaticas.join(", "))}.` : ""}${sinPago.length ? ` Todavía sin condiciones publicadas: ${esc(sinPago.join(", "))} (se reintenta cada día).` : ""}</div>`; })(), { lead: true, meta: m });
    const cerT = panel("Bonos CER", table(["Ticker", "Vto.", "Días", "Precio", "Dif", "TIR real", "TIR 1 m", "vs curva", "MD"],
        cer.filter((r) => pasaP(r, r.dias_vto ?? 9999)).map((r) => fila(r, [tk(r) + (r.auto ? `<span class="sub" title="Dado de alta automáticamente con la ficha de BYMA">auto</span>` : ""), dmy(r.vto), r.dias_vto ?? "—", fmt(r.precio, 2), chg(r.d), pct(r.tir), dTasa(r.tir, (atras()[r.ticker] || {}).m), vcCell(vcC[r.ticker]), fmt(r.dur_mod, 2)])))
      + `<div class="note">TIR real: precio deflactado por CER (t−10 hábiles) sobre el CER inicial de cada bono. "vs curva": pb de TIR por encima (verde, barato) o por debajo (rojo, caro) de lo que marcan sus 4 vecinos de duration. Los CER con cupón y amortización (TX) suelen rendir distinto a los cero cupón por su estructura, no necesariamente por estar baratos.</div>`, { meta: m });
    const cerCurva = panel("Curva CER", curve([{ name: "TIR real", cls: "s2", fit: true, points: cer.filter((r) => r.tir != null).map((r) => ({ x: r.dur_mod, y: r.tir, label: r.ticker, sinop: r.opero === false })) },
        { name: "Hace 1 mes (punteada)", cls: "ghost", fit: true, nodots: true, nolabel: true, ghost: true, points: curvaAtras(cer, "dur_mod", "tir", 30 / 365) }],
        { xlabel: "Duration modificada (años)", ylabel: "TIR real %", title: "Curva CER" })
      + (() => { const t = tramosFw(cer, [0.25, 0.5, 1, 1.5, 2, 3]); return t.length ? `<h3>Tasas forward reales</h3>` + table(["Tramo de duration", "TIR real al inicio", "TIR real al final", "Forward real"],
          t.map((x) => [`${anios(x.tramo[0])} → ${anios(x.tramo[1])}`, pct(x.ra, 1), pct(x.rb, 1), `<b>${pct(x.fw, 1)}</b>`]), [0])
          + `<div class="note">Tasa real anual (por encima del CER) que descuenta el mercado para cada tramo, sobre la curva ajustada.</div>` : ""; })(), { src: "" });
    // inflación implícita vs REM (promedio de las medianas mensuales disponibles hasta el vencimiento)
    const remM = rem.ipc_mensual || [];
    const remHasta = (vto) => { const v = remM.filter((r) => r.mes <= vto.slice(0, 7)); return v.length ? v.reduce((a, r) => a + r.mediana, 0) / v.length : null; };
    const be = pf.filter((r) => r.inflacion_implicita != null);
    const beT = panel("Inflación implícita (tasa fija vs. CER)", table(["Letra", "Vto.", "TEM fija", "TEM real CER", "Inflación mensual implícita", "REM promedio"],
        be.map((r) => [r.ticker, dmy(r.vto), pct(r.tem), pct(r.tem_real_cer), `<b>${pct(r.inflacion_implicita)}</b>`, pct(remHasta(r.vto), 1)]))
      + `<div class="note">Inflación mensual que iguala el rendimiento de la letra a tasa fija con el de un bono CER del mismo plazo (curva CER interpolada). Si es mayor que el REM, el mercado espera más inflación que los analistas.</div>`, { meta: m });
    // dólar de equilibrio: el mayorista al vencimiento que iguala invertir en la letra con comprar dólares hoy
    const cot = (blk(P, "dolares") || {}).cotizaciones || [], ban = blk(D, "bandas"), ipm = (blk(D, "ipc") || {}).mensual;
    const a35 = byId(cot, "mayorista").venta;
    const techoAl = (dias) => (ban && ban.techo && ipm != null ? ban.techo * Math.pow(1 + ipm / 100, dias / 30.4) : null);
    // dólar futuro interpolado al vencimiento de cada letra (lineal en días entre contratos)
    const fut = ((blk(D, "futuros_dolar") || {}).contratos || []).filter((c) => c.precio && c.vto);
    const hoyMs = Date.now();
    const futPts = fut.map((c) => ({ x: Math.round((new Date(c.vto + "T12:00:00-03:00") - hoyMs) / 864e5), y: c.precio, label: c.especie })).filter((p) => p.x > 0);
    const futAl = (d) => { for (let i = 0; i < futPts.length - 1; i++) { const a = futPts[i], b = futPts[i + 1]; if (d >= a.x && d <= b.x) return a.y + (b.y - a.y) * (d - a.x) / (b.x - a.x); } return null; };
    // tablero de carry: tasa real esperada, devaluación implícita (futuro y banda) y dólar de equilibrio de cada letra
    const cp = carryPesos(), rf = cp.ref;
    const signo = (v, d = 2) => (v == null ? "—" : `<span class="${v > 0.005 ? "up" : v < -0.005 ? "down" : "flat"}">${v > 0 ? "+" : ""}${fmt(v, d)}%</span>`);
    const carryRows = cp.rows.map((x) => [tk(x.r), x.r.dias, pct(x.r.tem), pct(x.inf, 2), signo(x.real), pct(x.devFut, 2), signo(x.devFut != null ? ((1 + x.r.tem / 100) / (1 + x.devFut / 100) - 1) * 100 : null),
      `<b>${fmt(x.eq, 0)}</b>`, x.fu ? fmt(x.fu, 0) : "—", x.te ? fmt(x.te, 0) : "—", signo(x.vsTecho, 1)]);
    let lectCarry = "";
    if (rf) {
      const carryFut = rf.devFut != null ? ((1 + rf.r.tem / 100) / (1 + rf.devFut / 100) - 1) * 100 : null;
      const partes = [`A ~${rf.r.dias} días (${rf.r.ticker}) la tasa fija paga ${pct(rf.r.tem, 2)} mensual`];
      if (rf.real != null) partes.push(`${rf.real >= 0 ? "" : "−"}${fmt(Math.abs(rf.real), 2)} puntos ${rf.real >= 0 ? "por encima" : "por debajo"} de la inflación que espera el REM (${pct(rf.inf, 2)})`);
      if (carryFut != null) partes.push(`y ${fmt(Math.abs(carryFut), 2)} puntos ${carryFut >= 0 ? "por encima" : "por debajo"} de la devaluación mensual que descuenta el futuro (${pct(rf.devFut, 2)})`);
      lectCarry = `<ul class="lectura"><li>${esc(partes.join(", "))}.</li>`
        + (rf.eq && cp.a35 ? `<li>${esc(`Para que hubiera convenido comprar dólares hoy, el mayorista tendría que superar ${fmt(rf.eq, 0)} al vencimiento (+${fmt((rf.eq / cp.a35 - 1) * 100, 1)}% desde ${fmt(cp.a35, 0)}).`)}${rf.te ? esc(` El techo estimado de la banda para esa fecha es ${fmt(rf.te, 0)}: ${rf.vsTecho > 0 ? "aun con el dólar en el techo, la letra gana" : "si el dólar llegara al techo, la letra perdería"}.`) : ""}</li>` : "")
        + (cp.distTecho != null ? `<li>${esc(`Hoy el mayorista está a ${fmt(cp.distTecho, 1)}% del techo de la banda (${fmt(cp.techoHoy, 0)}).`)}</li>` : "") + `</ul>`;
    }
    const eqT = panel("Carry en pesos: ¿quedarse en pesos o pasarse a dólares?", lectCarry + table(["Letra", "Días", "TEM", "Inflación REM", "Tasa real", "Dev. implícita futuro", "Carry vs. futuro", "Dólar equil.", "Futuro A3", "Techo est.", "Equil. vs. techo"], carryRows)
      + `<div class="note">Todo en tasas mensuales. Inflación REM: promedio de las medianas mensuales hasta el vencimiento. Tasa real: TEM descontada esa inflación. Devaluación implícita: la que descuenta el dólar futuro A3 (interpolado al vencimiento) contra el mayorista de hoy (${fmt(cp.a35, 2)}). Carry vs. futuro: lo que gana la letra por encima de cubrirse con futuro. Dólar de equilibrio: el mayorista al vencimiento que empata la letra con comprar dólares hoy. Techo estimado: el de hoy ajustado por la última inflación (${pct(cp.ipm, 1)}), según la regla vigente; equilibrio vs. techo en verde = la letra gana aun con el dólar en el techo.</div>`, { lead: true, meta: m });
    // curva del dólar de equilibrio contra la banda cambiaria proyectada
    const pfEq = a35 ? pf.filter((r) => r.pago_final && r.dias > 0) : [];
    const maxD = Math.max(30, ...pfEq.map((r) => r.dias));
    const pasos = Array.from({ length: 13 }, (_, k) => Math.round(maxD * k / 12));
    // un solo gráfico: la curva de tasa fija (eje izquierdo) y, en pesos por dólar, el dólar de equilibrio de cada letra
    // contra el techo de la banda proyectado y el mayorista de hoy (eje derecho)
    const curvaPesos = panel("Curva de tasa fija y banda cambiaria", curvaDoble(
        [{ name: "TEM de cada letra", cls: "s1", fit: true, labels: true, points: pf.filter((r) => r.tem != null).map((r) => ({ x: r.dias, y: r.tem, label: r.ticker, sinop: r.opero === false })) },
         { name: "TEM hace 1 mes", cls: "ghost", fit: true, nodots: true, ghost: true, points: curvaAtras(pf, "dias", "tem", 30) }],
        [{ name: "Dólar de equilibrio", cls: "s3", line: true, small: true, points: pfEq.map((r) => ({ x: r.dias, y: a35 * r.pago_final / r.precio, label: r.ticker })) },
         { name: "Techo de la banda", cls: "s2", line: true, nodots: true, points: pasos.map((d) => ({ x: d, y: techoAl(d) })).filter((p) => p.y != null) },
         { name: "Dólar futuro A3", cls: "s4", line: true, small: true, points: futPts.filter((p) => p.x <= maxD * 1.05) },
         { name: "Mayorista hoy", cls: "ghost", line: true, ghost: true, nodots: true, points: a35 ? [{ x: 0, y: a35 }, { x: maxD, y: a35 }] : [] }],
        { xlabel: "Días al vencimiento", ylabel: "TEM %", ylabel2: "$ por US$", title: "Curva de tasa fija y banda cambiaria" })
      + `<div class="note">Eje izquierdo: TEM de cada letra. Eje derecho: dólar de equilibrio (el mayorista al vencimiento que empata la letra con comprar dólares hoy) contra el techo de la banda estimado. Mientras el dólar termine por debajo de la línea verde, la letra le gana al dólar.</div>`, { src: "" });
    const cau = blk(P, "cauciones") || [];
    const cauT = panel("Cauciones en pesos", table(["Plazo", "TNA", "Día", "TEM", "TEA"],
        cau.map((c) => [`${c.plazo} día${c.plazo > 1 ? "s" : ""}`, pct(c.tna), chg(c.d_pb, 0, " pb"), pct(c.tem), pct(c.tea, 1)]))
      + `<div class="note">Tasa colocadora de BYMA. TEM y TEA: renovando la caución al mismo plazo y tasa. Sirve para comparar contra la LECAP más corta.</div>`, { meta: meta(P, "cauciones") });
    // dólar linked: TIR en dólares y dólar implícito contra la tasa fija (a qué dólar empatan LECAP y dólar linked)
    const dlk = (arm.dolar_linked || []);
    const temAl = (d) => { const pts = pf.filter((r) => r.tem != null).sort((x, y) => x.dias - y.dias); if (!pts.length) return null;
      if (d <= pts[0].dias) return pts[0].tem; if (d >= pts[pts.length - 1].dias) return pts[pts.length - 1].tem;
      for (let i = 0; i < pts.length - 1; i++) if (d >= pts[i].dias && d <= pts[i + 1].dias) return pts[i].tem + (pts[i + 1].tem - pts[i].tem) * (d - pts[i].dias) / (pts[i + 1].dias - pts[i].dias); return null; };
    const dlT = panel("Dólar linked", dlk.length ? table(["Ticker", "Vto.", "Días", "Precio $", "Precio US$", "TIR en US$", "Dólar implícito", "Futuro A3"],
        dlk.map((r) => { const tf = temAl(r.dias), imp = a35 && r.precio_usd && tf != null ? a35 * Math.pow(1 + tf / 100, r.dias / 30) / (100 / r.precio_usd) : null, fu = futAl(r.dias);
          return fila(r, [tk(r), dmy(r.vto), r.dias, fmt(r.precio, 2), fmt(r.precio_usd, 2), pct(r.tir), imp ? `<b>${fmt(imp, 0)}</b>` : "—", fu ? fmt(fu, 0) : "—"]); }))
      + `<div class="note">Pagan en pesos el valor nominal en dólares al A3500 del vencimiento. TIR en US$: contra el A3500 de hoy (${fmt(a35, 2)}). Dólar implícito: el mayorista al vencimiento que empata el dólar linked con una LECAP del mismo plazo; si el dólar termina arriba, gana el dólar linked.</div>`
      : `<div class="empty">No hay letras dólar linked cotizando.</div>`, { meta: m });
    const lic = blk(D, "licitaciones_resultado") || [], ult = lic[0];
    const bill = (v) => (v == null ? "—" : `$ ${fmt(v / 1e12, 2)} billones`);
    const licT = panel("Última licitación del Tesoro", ult ? `<div class="strip"><span><b>Fecha</b> ${dmy(ult.fecha)}</span><span><b>Ofertado</b> ${bill(ult.ofertado)}</span>
        <span><b>Adjudicado</b> ${bill(ult.adjudicado)}</span>${ult.rollover != null ? `<span><b>Rollover</b> ${pct(ult.rollover, 1)}</span>` : ""}
        ${ult.ofertado && ult.adjudicado ? `<span><b>Adjudicado / ofertado</b> ${pct(ult.adjudicado / ult.ofertado * 100, 0)}</span>` : ""}</div>`
      + table(["Instrumento", "VE adjudicado ($ M)", "Precio", "TEM", "TIREA"], (ult.instrumentos || []).map((i) => [esc(i.instrumento) + (i.nueva ? `<span class="sub">nueva</span>` : ""),
          i.usd ? `${fmt(i.ve_adjudicado, 0)}<span class="sub">en $</span>` : fmt(i.ve_adjudicado, 0), i.precio != null ? fmt(i.precio, 2) : "—", pct(i.tem), pct(i.tirea)]), [0])
      + (lic.length > 1 ? `<h3>Anteriores</h3>` + table(["Fecha", "Ofertado", "Adjudicado", "Adj./ofertado"], lic.slice(1).map((r) => [dmy(r.fecha), bill(r.ofertado), bill(r.adjudicado), r.ofertado ? pct(100 * r.adjudicado / r.ofertado, 0) : "—"])) : "")
      + `<div class="note">Fuente: <a href="${esc(ult.url)}" target="_blank" rel="noopener">resultado publicado por la Secretaría de Finanzas</a>. El rollover aparece solo cuando el comunicado lo informa.</div>`
      : `<div class="empty">Sin resultados leídos todavía.</div>`, { meta: meta(D, "licitaciones_resultado") });
    const tt = blk(D, "tamar_terms") || {}, tu = tt.tamar_ultima;
    const tam = panel("Bonos TAMAR", table(["Ticker", "Vto.", "Precio", "Margen", "Pago final", "TIR", "TEM"],
        tamar.map((r) => fila(r, [tk(r), dmy(r.vto), fmt(r.precio, 2), r.cond?.margen != null ? `+${fmt(r.cond.margen, 1)}` : "—",
          fmt(r.pago_final, 2), `<b>${pct(r.tir)}</b>`, pct(r.tem_mercado)])))
      + `<div class="note">Capitalizan mensualmente a TAMAR (bancos privados) + margen hasta el vencimiento. Pago final proyectado: TAMAR publicada desde la emisión y, para lo que falta, la última (${tu ? `${fmt(tu[1], 2)}% del ${dmy(tu[0])}` : "—"}). Si la TAMAR baja, el pago final y la TIR bajan.</div>`, { meta: meta(D, "tamar_terms") });
    return `${rueda()}${ref}${eqT}${barraP}<div class="cols-split"><div class="view">${fija}</div><div class="sticky view">${curvaPesos}${cauT}</div></div>
      <div class="cols-split"><div class="view">${cerT}</div><div class="sticky">${cerCurva}</div></div>
      <div class="cols-split"><div class="view">${beT}${dlT}</div><div class="view">${licT}${tam}</div></div>`;
  }

  // "Central Costanera Sociedad Anonima" → "Central Costanera"
  const nombreCorto = (n) => String(n || "").replace(/\s*(Sociedad An[oó]nima|S\.?\s?A\.?(\s?[ICFAG]\.?)*|S\.?A\.?U\.?|S\.?R\.?L\.?|Inc\.?|Ltd\.?)\s*$/i, "").replace(/\s*\((Argentina)\)\s*/i, " ").trim();
  function viewArAcciones() {
    const arm = blk(P, "ar_market") || {}, mk = blk(P, "markets") || {}, cot = (blk(P, "dolares") || {}).cotizaciones || [];
    const mv = merv(), ccl = byId(cot, "contadoconliqui").venta;
    const m = meta(P, "ar_market");
    const mu = (blk(D, "fichas_acciones") || {}).merval_usd, muHoy = mv.last && ccl ? mv.last / ccl : null;
    // percentil con el valor de hoy contra la muestra de 12 meses (mínimo y máximo de la corrida diaria)
    const muPos = mu && mu.pctl12 != null ? `<span title="Dónde está el Merval en dólares dentro de su rango de los últimos 12 meses (0 = mínimo, 100 = máximo). Rango: ${fmt(mu.min12, mu.max12 < 1000 ? 1 : 0)} – ${fmt(mu.max12, mu.max12 < 1000 ? 1 : 0)}"><b>Percentil 12 m</b> ${fmt(mu.pctl12, 0)} <span class="na">(${fmt(mu.min12, mu.max12 < 1000 ? 1 : 0)} – ${fmt(mu.max12, mu.max12 < 1000 ? 1 : 0)})</span> ${spark(mu.serie)}</span>` : "";
    const etf = arm.etf_merval;
    const head = `<div class="strip"><span title="Desde el 19/10/2026 el Merval lo calcula MSCI (base 100.000). Hasta el 16/10 se usa el S&P Merval llevado a esa base, para no perder la historia."><b>MSCI Merval</b> ${fmt(mv.last, 0)} ${chg(mv.d)} <span class="na">mes</span> ${chg(mv.m)} <span class="na">año</span> ${chg(mv.y)}</span>
      ${etf ? `<span title="gForce MSCI Merval ETF (Galicia / Fondos Fima): replica el MSCI Merval; cotiza en BYMA en pesos"><b>ETF MERV</b> $ ${fmt(etf.precio, 2)} ${chg(etf.d)}${etf.m != null ? ` <span class="na">mes</span> ${chg(etf.m)}` : ""}</span>` : ""}
      <span><b>Merval en USD (CCL)</b> ${muHoy ? fmt(muHoy, muHoy < 1000 ? 1 : 0) : "—"}${mu && mu.d_mes_pct != null ? ` <span class="na">mes</span> ${chg(mu.d_mes_pct, 1)}` : ""}</span>${muPos}</div>`;
    // monto del día en dólares CCL y volumen relativo (hoy contra el promedio de las 20 ruedas anteriores)
    const montoHoy = (r) => (r.vol && r.precio && ccl ? r.vol * r.precio / ccl : null);
    const montoTxt = (r) => { const v = montoHoy(r); return v == null ? "—" : `US$ ${fmt(v / 1e6, v < 1e5 ? 2 : 1)} M`; };
    const volRel = (r) => { const v = montoHoy(r), p = r.monto_prom && ccl ? r.monto_prom / ccl : null; if (v == null || !p) return `<span class="na">—</span>`;
      const x = v / p; return `<span class="${x >= 2 ? "volalto" : x < 0.5 ? "na" : ""}" title="Monto de hoy ÷ promedio de las 20 ruedas anteriores (US$ ${fmt(p / 1e6, 1)} M)">${fmt(x, 1)}×</span>`; };
    const srcAcc = m.source ? `${esc(m.source.split(";")[0])} · ${hhmm(m.updated)}` : "";
    const pl = arm.panel_lider || [], secs = arm.sectores || {};
    const secDe = (t) => Object.keys(secs).find((k) => secs[k].includes(t));
    // referencia de sector: promedio de los demás papeles del mismo sector (sin contar al propio)
    const promSector = (t, k) => { const s = secDe(t); if (!s || s === "Otros") return null; const v = pl.filter((r) => r.ticker !== t && secs[s].includes(r.ticker) && r[k] != null).map((r) => r[k]); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    // estadísticas de la corrida diaria (historia hasta el cierre anterior); la distancia al rango usa el precio de hoy
    const st = (t) => (((blk(D, "fichas_acciones") || {}).stats) || {})[t] || {};
    const dist = (v, ref) => (v != null && ref ? chg((v / ref - 1) * 100, 1) : `<span class="na">—</span>`);
    // filtros: sector (solo panel líder), si sube o baja hoy y si operó
    const fA = filtro("acc"), pasaA = (r) => (!fA.dir || (fA.dir === "up" ? r.d > 0.0001 : r.d < -0.0001)) && (!fA.op || r.opero !== false);
    const plV = pl.filter((r) => pasaA(r) && (!fA.sec || secDe(r.ticker) === fA.sec));
    const barraA = barraFiltros("acc", [{ k: "sec", ops: [["", "Todos los sectores"], ...Object.keys(secs).filter((k) => k !== "Otros").map((k) => [k, k])] },
      { k: "dir", ops: [["", "Suben y bajan"], ["up", "Suben hoy"], ["down", "Bajan hoy"]] }], [{ k: "op", n: "Solo las que operaron" }]);
    const cL = columnas("lider",
      [{ h: "Ticker", f: tk }, { h: "Sector", f: (r) => `<span class="na">${esc(secDe(r.ticker) || "—")}</span>` }, { h: "Precio", f: (r) => fmt(r.precio, 2) }, { h: "Día", f: (r) => chg(r.d) }, { h: "Mes", f: (r) => chg(r.m) }],
      [{ k: "sem", def: true, h: "Sem", n: "Variación de la semana", f: (r) => chg(r.w) }, { k: "anio", def: true, h: "Año", n: "Variación del año", f: (r) => chg(r.y) },
       { k: "vsm", def: true, h: "vs. Merval (mes)", n: "vs. Merval en el mes", f: (r) => chg(rel(r.m, mv.m)) }, { k: "vss", def: true, h: "vs. sector (mes)", n: "vs. su sector en el mes", f: (r) => chg(rel(r.m, promSector(r.ticker, "m"))) },
       { k: "vsma", def: true, h: "vs. Merval (año)", n: "vs. Merval en el año", f: (r) => chg(rel(r.y, mv.y)) },
       { k: "monto", def: true, h: "Monto hoy", n: "Monto operado hoy", f: montoTxt }, { k: "volrel", def: true, h: "Vol. rel.", n: "Volumen relativo", f: volRel },
       { k: "usd", h: `<span title="Precio en pesos dividido el CCL de hoy">US$ CCL</span>`, n: "Precio en dólares (CCL)", f: (r) => (r.precio && ccl ? fmt(r.precio / ccl, 2) : "—") },
       { k: "dmax", h: `<span title="Distancia del precio de hoy al máximo de las últimas 52 semanas">vs máx 52s</span>`, n: "Distancia al máximo de 52 semanas", f: (r) => dist(r.precio, st(r.ticker).max52) },
       { k: "dmin", h: `<span title="Distancia del precio de hoy al mínimo de las últimas 52 semanas">vs mín 52s</span>`, n: "Distancia al mínimo de 52 semanas", f: (r) => dist(r.precio, st(r.ticker).min52) },
       { k: "vol30", h: `<span title="Desvío de los rendimientos diarios de las últimas 30 ruedas, anualizado">Volat. 30 r</span>`, n: "Volatilidad de 30 ruedas (anual)", f: (r) => (st(r.ticker).vol30 != null ? pct(st(r.ticker).vol30, 0) : "—") },
       { k: "beta", h: `<span title="Cuánto se mueve la acción cuando el Merval se mueve 1% (últimas 120 ruedas)">Beta</span>`, n: "Beta contra el Merval", f: (r) => (st(r.ticker).beta != null ? fmt(st(r.ticker).beta, 2) : "—") },
       { k: "ma200", h: `<span title="Precio de hoy contra su promedio de las últimas 200 ruedas: arriba, tendencia alcista">vs media 200</span>`, n: "Precio contra la media de 200 ruedas", f: (r) => dist(r.precio, st(r.ticker).ma200) },
       { k: "rsi", h: `<span title="Índice de fuerza relativa de 14 ruedas: más de 70, sobrecompra; menos de 30, sobreventa">RSI 14</span>`, n: "RSI de 14 ruedas", f: (r) => { const v = st(r.ticker).rsi14; return v == null ? "—" : `<span class="${v >= 70 ? "down" : v <= 30 ? "up" : ""}">${fmt(v, 0)}</span>`; } }]);
    const panelT = panel("Panel líder", `<div class="tabla-barra">${cL.boton}</div>` + (plV.length || !pl.length ? table(cL.head,
        plV.map((r) => Object.assign(fila(r, cL.row(r)), { acc: r.ticker, cls: `${r.opero === false ? "sinop " : ""}clic` })), [1]) : `<div class="empty">Ninguna acción con los filtros elegidos.</div>`)
      + `<div class="note">"vs." = cuánto le ganó (verde) o perdió (rojo) cada acción a su referencia en el período, en pesos. Sector: promedio simple de los otros papeles del panel del mismo sector. Monto hoy: en dólares CCL. Vol. rel.: monto de hoy dividido el promedio de las 20 ruedas anteriores; resaltado desde 2× (actividad inusual), atenuado por debajo de 0,5×.</div>`, { lead: true, meta: m, src: srcAcc });
    const al = arm.adr_local || {};
    const adrs = panel("ADRs en Nueva York", table(["", "USD", "Día", "Sem", "Mes", "Año"], priceRows(mk.adrs, ["d", "w", "m", "y"])
      .map((fl, k) => { const loc = al[(mk.adrs[k] || {}).id]; return loc ? Object.assign(fl, { acc: loc, cls: "clic" }) : fl; }))
      + `<div class="note">Tocá un ADR para ver la ficha de la acción local.</div>`, { meta: meta(P, "markets") });
    const pg = (arm.panel_general || []).filter(pasaA);
    const genT = panel("Panel general · más operadas", table(["Ticker", "Empresa", "Precio", "Día", "Mes", "vs. Merval", "Monto", "Vol. rel."],
        pg.map((r) => Object.assign(fila(r, [tk(r), r.nombre ? `<span class="na nom" title="${esc(r.nombre)}">${esc(nombreCorto(r.nombre))}</span>` : `<span class="na">—</span>`, fmt(r.precio, 2), chg(r.d), chg(r.m), chg(rel(r.m, mv.m)),
          montoTxt(r), volRel(r)]), { acc: r.ticker, cls: `${r.opero === false ? "sinop " : ""}clic` })), [1])
      + `<div class="note">Las ${pg.length || 15} acciones fuera del panel líder con más monto operado (promedio de las últimas 20 ruedas). Monto hoy en dólares CCL; Vol. rel.: hoy contra ese promedio. "vs. Merval": en el mes. La lista se actualiza sola cada día.</div>`, { meta: m, src: srcAcc });
    return `${rueda()}${barraA}${panelT}<div class="cols-split">${genT}${adrs}</div>`;
  }

  function viewEmpresas() {
    const mk = blk(P, "markets") || {}, cap = capsEmp() || {}, earn = blk(D, "earnings") || [];
    const cm = (blk(P, "ar_market") || {}).cedears_mega || {};
    const prox = (id) => { const e = earn.filter((r) => r.ticker === id).sort((a, b) => (a.fecha < b.fecha ? -1 : 1))[0]; return e ? dmy(e.fecha) : "—"; };
    const spx = (mk.indices_eeuu || []).find((x) => x.id === "SPX") || {};
    const secs = Object.fromEntries((mk.sectores || []).map((x) => [x.id, x]));
    const res = ((blk(D, "fichas_empresas") || {}).resumen) || {}, R = (id) => res[id] || {};
    const cclHoy = byId((blk(P, "dolares") || {}).cotizaciones || [], "contadoconliqui").venta;
    const REC = { strong_buy: "Compra fuerte", buy: "Compra", hold: "Mantener", underperform: "Bajo rendimiento", sell: "Venta", strong_sell: "Venta fuerte" };
    const cE = columnas("emp",
      [{ h: "Empresa", f: (r) => `${esc(r.nombre)}<span class="sub">${esc(r.id)}</span>` }, { h: "Precio US$", f: (r) => fmt(r.last, 2) }, { h: "Día", f: (r) => chg(r.d) }, { h: "Mes", f: (r) => chg(r.m) }, { h: "Año", f: (r) => chg(r.y) }],
      [{ k: "cap", def: true, h: "Cap. US$ mM", n: "Capitalización", f: (r) => (cap[r.id] != null ? fmt(cap[r.id], 0) : "—") },
       { k: "spm", def: true, h: "vs S&P mes", n: "vs. S&P 500 en el mes", f: (r) => chg(rel(r.m, spx.m)) }, { k: "spy", def: true, h: "vs S&P año", n: "vs. S&P 500 en el año", f: (r) => chg(rel(r.y, spx.y)) },
       { k: "sec", def: true, h: "vs sector año", n: "vs. su sector en el año", f: (r) => { const sx = secs[r.sector] || {}; return `${chg(rel(r.y, sx.y))}<span class="sub" title="${esc(sx.nombre || "")}">${esc(sx.id || "")}</span>`; } },
       { k: "dd52", def: true, h: "vs máx 52s", n: "Distancia al máximo de 52 semanas", f: (r) => chg(r.dd52, 1) }, { k: "bal", def: true, h: "Balance", n: "Próximo balance", f: (r) => prox(r.id) },
       { k: "ccl", def: true, h: "CCL CEDEAR", n: "CCL implícito del CEDEAR", f: (r) => { const c = r.cedear ? cm[r.cedear] : null; return c ? `${fmt(c.ccl, 0)}` : (r.cedear ? "—" : `<span class="na">sin CEDEAR</span>`); } },
       { k: "cclvs", h: `<span title="CCL implícito del CEDEAR contra el CCL del día: positivo, el CEDEAR está caro contra comprar la acción afuera">CEDEAR vs CCL</span>`, n: "CEDEAR contra el CCL del día", f: (r) => { const c = r.cedear ? cm[r.cedear] : null; return c && c.ccl && cclHoy ? chgInv((c.ccl / cclHoy - 1) * 100, 1) : "—"; } },
       { k: "pe", h: "P/E", n: "P/E (últimos 12 meses)", f: (r) => (R(r.id).pe != null ? fmt(R(r.id).pe, 1) : "—") }, { k: "pef", h: "P/E proy.", n: "P/E proyectado", f: (r) => (R(r.id).pe_fwd != null ? fmt(R(r.id).pe_fwd, 1) : "—") },
       { k: "obj", h: `<span title="Precio objetivo promedio de los analistas contra el precio de hoy">Potencial</span>`, n: "Potencial según analistas", f: (r) => (R(r.id).objetivo && r.last ? chg((R(r.id).objetivo / r.last - 1) * 100, 1) : "—") },
       { k: "rec", h: "Recomendación", n: "Recomendación de los analistas", f: (r) => `<span class="na">${esc(REC[R(r.id).recom] || "—")}</span>` },
       { k: "div", h: "Dividendo", n: "Rendimiento por dividendo", f: (r) => (R(r.id).div != null ? pct(R(r.id).div, 2) : "—") }, { k: "beta", h: "Beta", n: "Beta", f: (r) => (R(r.id).beta != null ? fmt(R(r.id).beta, 2) : "—") },
       { k: "crec", h: "Crec. ganancias", n: "Crecimiento de ganancias", f: (r) => (R(r.id).crec_ganancias != null ? pct(R(r.id).crec_ganancias, 0) : "—") },
       { k: "mn", h: "Margen neto", n: "Margen neto", f: (r) => (R(r.id).margen_neto != null ? pct(R(r.id).margen_neto, 0) : "—") }]);
    const fE = filtro("emp"), pasaE = (r) => (!fE.sec || r.sector === fE.sec) && (!fE.dir || (fE.dir === "up" ? r.d > 0.0001 : r.d < -0.0001)) && (!fE.ced || (fE.ced === "si" ? !!r.cedear : !r.cedear));
    const barraE = barraFiltros("emp", [{ k: "sec", ops: [["", "Todos los sectores"], ...(mk.sectores || []).map((x) => [x.id, x.nombre.replace(/^Sector\s*/i, "")])] },
      { k: "dir", ops: [["", "Suben y bajan"], ["up", "Suben hoy"], ["down", "Bajan hoy"]] }, { k: "ced", ops: [["", "Con y sin CEDEAR"], ["si", "Con CEDEAR"], ["no", "Sin CEDEAR"]] }]);
    const tablaE = (arr) => { const v = [...(arr || [])].filter(pasaE).sort((a, b) => (cap[b.id] ?? 0) - (cap[a.id] ?? 0));
      return `<div class="tabla-barra">${cE.boton}</div>` + (v.length ? table(cE.head, v.map((r) => Object.assign(cE.row(r), { emp: r.id, cls: "clic" })), [0]) : `<div class="empty">Ninguna empresa con los filtros elegidos.</div>`); };
    const m = meta(P, "markets");
    return `${barraE}${panel("Grandes del S&P 500", tablaE(mk.megacaps_eeuu), { lead: true, meta: m })}
      ${panel("Gigantes fuera de EE.UU.", tablaE(mk.megacaps_global) + `<div class="note">Precios en US$ de su ADR en EE.UU.; solo empresas con CEDEAR. Capitalización: cierre del día anterior. Cap.: capitalización en miles de millones de US$. Ordenadas por capitalización; hacé clic en un encabezado para reordenar. "vs." = cuánto le ganó (verde) o perdió (rojo) al S&P 500 o al ETF de su sector en EE.UU. (XLK tecnología, XLC comunicaciones, XLY consumo discrecional, XLP consumo básico, XLF financiero, XLV salud, XLE energía, XLB materiales, XLI industria).</div>`, { meta: m })}
      ${panel("Tu selección", tablaE(mk.empresas_seleccion) + `<div class="note">Empresas elegidas a mano (Argentina, Brasil, tecno). Se editan en config/instruments.json → empresas_seleccion.</div>`, { meta: m })}`;
  }

  // Bolsas abiertas o cerradas (lunes a viernes, sin contemplar feriados)
  const BOLSAS = [["Nueva York", "America/New_York", 570, 960, "us"], ["Londres", "Europe/London", 480, 990, "uk"], ["Fráncfort", "Europe/Berlin", 540, 1050, "de"],
    ["Tokio", "Asia/Tokyo", 540, 930, "jp"], ["Hong Kong", "Asia/Hong_Kong", 570, 960, "hk"], ["San Pablo", "America/Sao_Paulo", 600, 1020, "br"], ["BYMA", "America/Argentina/Buenos_Aires", 660, 1020, "ar"]];
  const feriadoHoy = (mercado, tz) => { const hoy = new Date().toLocaleDateString("en-CA", { timeZone: tz }); return ((blk(D, "feriados") || {})[mercado] || []).find((f) => f.fecha === hoy); };
  function bolsas() {
    return `<div class="strip">${BOLSAS.map(([n, tz, a, b, k]) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
      const fer = feriadoHoy(k, tz);
      const mins = (+p.hour % 24) * 60 + +p.minute, open = !fer && !["Sat", "Sun"].includes(p.weekday) && mins >= a && mins < b;
      return `<span class="${open ? "abierta" : "cerrada"}" ${fer ? `title="${esc(fer.nombre)}"` : ""}><i></i>${n} ${p.hour}:${p.minute}${fer ? " · feriado" : ""}</span>`;
    }).join("")}</div>`;
  }

  function viewMercados() {
    const mk = blk(P, "markets") || {};
    const head = ["", "Último", ...Object.values(VARS)];
    const g = (k) => table(head, priceRows(mk[k], Object.keys(VARS), k === "volatilidad"));
    const m = meta(P, "markets");
    const tbc = blk(D, "tasas_bc") || [], prox = {};
    for (const b of ((blk(D, "calendar_intl") || {}).bancos || [])) if (!prox[b.banco]) prox[b.banco] = b.fecha;
    prox.Fed = ((blk(D, "fed") || {}).proximo_fomc || [])[0];
    const tbcT = panel("Tasas de política monetaria", table(["Banco central", "Tasa", "Qué tasa", "Dato del", "Próxima decisión"],
      tbc.map((b) => [esc(b.banco), pct(b.tasa, 2), `<span class="na">${esc(b.detalle)}</span>`, dmy(b.fecha), dmy(prox[b.banco] || (b.banco.startsWith("Banco Central de Brasil") ? prox["Banco Central de Brasil (Copom)"] : null))]), [0, 2]), { meta: meta(D, "tasas_bc") });
    return `${tbcT}<div class="cols-2">
      <div class="view">${panel("EE.UU.", g("indices_eeuu") + `<h3>Futuros</h3>` + g("futuros") + `<h3>Volatilidad</h3>` + g("volatilidad"), { lead: true, meta: m })}${panel("Sectores del S&P 500", g("sectores"), { meta: m })}${panel("Bonos globales (ETFs)", g("bonos_etf"), { meta: m })}</div>
      <div class="view">${panel("Resto del mundo", g("indices_mundo"), { meta: m })}${panel("Monedas", g("monedas"), { meta: m })}${panel("Commodities y cripto", g("commodities") + `<h3>Cripto</h3>` + g("cripto"), { meta: m })}</div></div>`;
  }

  function upcoming() {
    const now = new Date().toISOString();
    const ev = [];
    for (const r of blk(D, "calendar_us") || []) if (new Date(r.fecha) >= new Date()) ev.push({ t: r.fecha, txt: `EE.UU. · ${r.evento}${r.esperado ? ` · esp. ${r.esperado}` : ""}${r.previo ? ` · prev. ${r.previo}` : ""}`, imp: r.impacto });
    for (const r of blk(D, "calendar_ar") || []) ev.push({ t: `${r.fecha}T${r.hora || "00:00"}:00-03:00`, txt: `Argentina · ${r.evento}`, imp: "High" });
    for (const f of (blk(D, "fed") || {}).fomc || []) ev.push({ t: `${f}T15:00:00-03:00`, txt: "Fed · Decisión FOMC", imp: "High" });
    for (const b of ((blk(D, "calendar_intl") || {}).bancos || [])) ev.push({ t: `${b.fecha}T${b.hora || "08:00"}:00-03:00`, txt: `${b.banco} · Decisión de tasa`, imp: "High" });
    for (const r of ((blk(D, "calendar_intl") || {}).especiales || [])) ev.push({ t: `${r.fecha}T${r.hora || "00:00"}:00-03:00`, txt: `${r.pais ? r.pais + " · " : ""}${r.evento}`, imp: "High" });
    return ev.filter((e) => new Date(e.t) >= (() => { const t0 = new Date(); t0.setHours(0, 0, 0, 0); return t0; })()).sort((a, b) => (new Date(a.t) - new Date(b.t)));
  }
  // eventos del día (o del próximo día con eventos), debajo del encabezado del Resumen
  function franjaHoy() {
    const tz = "America/Argentina/Buenos_Aires", dia = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: tz });
    const hora = (t) => { const h = new Date(t).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }); return h === "00:00" ? "" : h; };
    const ev = upcoming(), hoy0 = dia(Date.now());
    let lista = ev.filter((e) => dia(e.t) === hoy0), tit = "Hoy";
    if (!lista.length && ev.length) { const d0 = dia(ev[0].t); lista = ev.filter((e) => dia(e.t) === d0); tit = `Próximo · ${dmy(d0)}`; }
    if (!lista.length) return "";
    return `<div class="hoy clic" data-ir="calendario" title="Ver el calendario"><b>${tit}</b>${lista.slice(0, 8).map((e) => `<span class="imp-${esc(e.imp)}">${hora(e.t) ? `<i>${hora(e.t)}</i>` : ""}${esc(e.txt)}</span>`).join("")}${lista.length > 8 ? `<span class="na">y ${lista.length - 8} más</span>` : ""}</div>`;
  }
  function eventsList(ev) {
    return ev.length ? `<ul class="events">${ev.map((e) => `<li><span class="t">${hhmm(e.t)}</span><span class="imp-${esc(e.imp)}">${esc(e.txt)}</span></li>`).join("")}</ul>` : `<div class="empty">Sin eventos cargados.</div>`;
  }
  function mergedNews() { const n = blk(P, "news") || {}; return [...(n.eeuu || []), ...(n.argentina || [])].sort((a, b) => ((a.hora || "") < (b.hora || "") ? 1 : -1)); }
  function newsList(items) {
    return items.length ? `<ul class="news">${items.map((n) => `<li><span class="t">${hhmm(n.hora)}</span><span><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.titulo)}</a> <span class="f">${esc(n.fuente)}</span></span></li>`).join("")}</ul>` : `<div class="empty">Sin titulares.</div>`;
  }

  /* ---------- Calendario unificado: una sola agenda, cada tipo de evento con su color ---------- */
  const CATS = { us: "Datos EE.UU.", fed: "Fed", ar: "INDEC", lic: "Licitaciones", pago: "Pagos de deuda AR", bc: "Bancos centrales", intl: "Datos internacionales", pol: "Política y eventos", earn: "Balances", div: "Dividendos", fer: "Feriados" };
  let calOff = new Set(), calVista = "semana", calImp = false, calAncla = null;
  try { calOff = new Set(JSON.parse(localStorage.getItem("calOff") || "[]")); calVista = localStorage.getItem("calVista") || "semana"; calImp = localStorage.getItem("calImp") === "1"; } catch {}
  const TZ_AR = "America/Argentina/Buenos_Aires";
  const diaIso = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ_AR });
  const sumarDias = (iso, n) => { const d = new Date(iso + "T12:00:00-03:00"); d.setDate(d.getDate() + n); return diaIso(d); };
  const diaSem = (iso) => (new Date(iso + "T12:00:00-03:00").getDay() + 6) % 7;   // 0 = lunes
  const INDEC_CLAVE = /IPC|EMAE|PBI|Balanza comercial|Desempleo/i;
  // eventos entre dos fechas (ISO, inclusive). Balances y dividendos: un solo evento por día con la lista adentro.
  function agenda(desde, hasta) {
    const ev = [];
    const imp = (x) => (x === "High" ? "alto" : x === "Medium" ? "medio" : "");
    const reales = Object.fromEntries(((blk(D, "sorpresas") || {}).us || []).filter((x) => x.real != null).map((x) => [`${x.evento}|${x.fecha.slice(0, 10)}`, x]));
    const diasEsp = new Set(((blk(D, "calendar_intl") || {}).especiales || []).map((r) => r.fecha));
    for (const r of blk(D, "calendar_us") || []) { if (/election/i.test(r.evento || "") && diasEsp.has((r.fecha || "").slice(0, 10))) continue;   // ya está como evento especial
      const re = reales[`${r.evento}|${(r.fecha || "").slice(0, 10)}`];
      ev.push({ cat: "us", t: r.fecha, hora: true, txt: r.evento, det: [re && `real ${re.dec === 0 ? fmt(re.real, 0) + "K" : fmt(re.real, re.dec) + "%"}`, r.esperado && `esp. ${r.esperado}`, r.previo && `prev. ${r.previo}`].filter(Boolean).join(" · "), imp: imp(r.impacto) }); }
    for (const f of (blk(D, "fed") || {}).fomc || []) ev.push({ cat: "fed", t: `${f}T15:00:00-03:00`, hora: true, txt: "Decisión de tasas (FOMC)", det: "", imp: "alto" });
    for (const r of blk(D, "calendar_ar") || []) { const cat = r.tipo === "licitacion" ? "lic" : r.tipo === "pago" ? "pago" : "ar";
      ev.push({ cat, t: `${r.fecha}T${r.hora || "12:00"}:00-03:00`, hora: !!r.hora, txt: r.evento, det: "", imp: cat === "pago" ? "" : cat === "ar" && !INDEC_CLAVE.test(r.evento || "") ? "medio" : "alto" }); }
    const intl = blk(D, "calendar_intl") || {};
    for (const r of intl.bancos || []) ev.push({ cat: "bc", t: `${r.fecha}T${r.hora || "12:00"}:00-03:00`, hora: !!r.hora, txt: `${r.banco} · decisión de tasa`, det: "", imp: "alto" });
    for (const r of intl.especiales || []) ev.push({ cat: "pol", t: `${r.fecha}T${r.hora || "12:00"}:00-03:00`, hora: !!r.hora, txt: `${r.pais ? r.pais + " · " : ""}${r.evento}`, det: r.detalle || "", imp: "alto" });
    for (const r of intl.datos_semana || []) ev.push({ cat: "intl", t: r.fecha, hora: true, txt: `${r.pais} · ${r.evento}`, det: [r.esperado && `esp. ${r.esperado}`, r.previo && `prev. ${r.previo}`].filter(Boolean).join(" · "), imp: "alto" });
    const fer = blk(D, "feriados") || {};
    for (const r of fer.ar || []) ev.push({ cat: "fer", t: `${r.fecha}T12:00:00-03:00`, hora: false, txt: `Argentina · ${r.nombre}`, det: "BYMA cerrado", imp: "alto" });
    for (const r of fer.us || []) ev.push({ cat: "fer", t: `${r.fecha}T12:00:00-03:00`, hora: false, txt: `EE.UU. · ${r.nombre}`, det: "Wall Street cerrado", imp: "alto" });
    const agrupar = (cat, filas, fechaDe) => {
      const por = {};
      for (const r of filas) { const f = fechaDe(r); if (f) (por[f] = por[f] || []).push(r); }
      for (const [f, items] of Object.entries(por)) ev.push({ cat, t: `${f}T12:00:00-03:00`, hora: false, grupo: items, txt: "", det: "", imp: items.some((x) => x.importante) ? "alto" : "" });
    };
    agrupar("earn", blk(D, "earnings") || [], (r) => r.fecha);
    agrupar("div", blk(D, "dividendos") || [], (r) => r.fecha_corte);
    return ev.filter((e) => { const d = diaIso(e.t); return d >= desde && d <= hasta; }).sort((x, y) => new Date(x.t) - new Date(y.t));
  }
  const horaAR = (iso) => new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ_AR });
  const fechaLarga = (iso, o = { weekday: "long", day: "numeric", month: "long" }) => new Date(iso + "T12:00:00-03:00").toLocaleDateString("es-AR", { ...o, timeZone: TZ_AR });
  // filas de un grupo (balances o dividendos), con el filtro de importantes aplicado
  const itemsDe = (e) => (calImp ? e.grupo.filter((x) => x.importante) : e.grupo);
  const tituloGrupo = (e) => { const it = itemsDe(e), n = it.map((x) => x.ticker);
    return `${e.cat === "earn" ? "Balances" : "Dividendos (corte)"}: ${n.slice(0, 3).join(", ")}${n.length > 3 ? ` y ${n.length - 3} más` : ""}`; };
  function detalleGrupo(e) {
    const it = itemsDe(e);
    if (e.cat === "earn") return table(["Empresa", "Cuándo", "EPS esperado", "EPS real", "Sorpresa"], it.map((x) => [
      `${esc(x.ticker)}<span class="sub">${esc(x.nombre || "")}${x.grupo ? ` · ${esc(x.grupo)}` : ""}</span>`, esc(x.hora || "—"), x.eps_estimado != null ? fmt(x.eps_estimado, 2) : "—",
      x.eps_real != null ? `<b>${fmt(x.eps_real, 2)}</b>` : "—", x.eps_real != null && x.eps_estimado ? chg((x.eps_real / Math.abs(x.eps_estimado) - Math.sign(x.eps_estimado)) * 100, 1) : "—"]), [0, 1]);
    return table(["Empresa", "Corte", "Pago", "Monto por acción", "Rendimiento anual"], it.map((x) => [
      `${esc(x.ticker)}<span class="sub">${esc(x.nombre || "")}${x.grupo ? ` · ${esc(x.grupo)}` : ""}</span>`, dmy(x.fecha_corte), x.fecha_pago ? dmy(x.fecha_pago) : "—",
      x.monto != null ? `US$ ${fmt(x.monto, 2)}` : "—", x.rendimiento != null ? pct(x.rendimiento, 2) : "—"]), [0]);
  }
  const visible = (e) => !calOff.has(e.cat) && (!calImp || e.imp === "alto") && (!e.grupo || itemsDe(e).length);
  const evLi = (e) => e.grupo
    ? `<li class="cat-${e.cat} grupo"><span class="t"></span><span class="tag"><i></i>${esc(CATS[e.cat])}</span><details><summary class="e">${esc(tituloGrupo(e))}</summary>${detalleGrupo(e)}</details></li>`
    : `<li class="cat-${e.cat}"><span class="t">${e.hora ? horaAR(e.t) : ""}</span><span class="tag"><i></i>${esc(CATS[e.cat])}</span>
        <span class="e${e.imp === "alto" ? " alto" : ""}">${esc(e.txt)}</span><span class="d">${esc(e.det || "")}</span></li>`;
  const evCorto = (e) => `<div class="cev cat-${e.cat}${e.imp === "alto" ? " alto" : ""}" title="${esc(e.grupo ? itemsDe(e).map((x) => `${x.ticker} ${x.nombre || ""}`).join("\n") : `${e.txt}${e.det ? " · " + e.det : ""}`)}"><i></i>${e.hora ? `<b>${horaAR(e.t)}</b> ` : ""}${esc(e.grupo ? tituloGrupo(e) : e.txt)}</div>`;
  function viewCalendario() {
    const hoy = diaIso(Date.now()), ancla = calAncla || hoy;
    let desde, hasta, titulo;
    if (calVista === "dia") { desde = hasta = ancla; titulo = fechaLarga(ancla); }
    else if (calVista === "semana") { desde = sumarDias(ancla, -diaSem(ancla)); hasta = sumarDias(desde, 6); titulo = `Semana del ${fechaLarga(desde, { day: "numeric", month: "long" })}`; }
    else { desde = ancla.slice(0, 8) + "01"; const fin = new Date(desde + "T12:00:00-03:00"); fin.setMonth(fin.getMonth() + 1); fin.setDate(0); hasta = diaIso(fin);
      titulo = fechaLarga(desde, { month: "long", year: "numeric" }); }
    const ev = agenda(desde, hasta), vis = ev.filter(visible);
    const cuenta = Object.fromEntries(Object.keys(CATS).map((k) => [k, ev.filter((e) => e.cat === k && (!calImp || e.imp === "alto")).length]));
    const barra = `<div class="cal-barra"><div class="cal-vistas">${[["dia", "Día"], ["semana", "Semana"], ["mes", "Mes"]].map(([k, n]) => `<button class="cal-v" data-vista="${k}" aria-pressed="${calVista === k}">${n}</button>`).join("")}</div>
      <div class="cal-nav"><button class="cal-mov" data-mov="-1" aria-label="Anterior">‹</button><button class="cal-mov" data-mov="0">Hoy</button><button class="cal-mov" data-mov="1" aria-label="Siguiente">›</button><b>${esc(titulo.replace(/^./, (x) => x.toUpperCase()))}</b></div>
      <button class="cal-imp" aria-pressed="${calImp}" title="Datos de alto impacto, Fed, IPC y otros datos clave del INDEC, licitaciones, bancos centrales, feriados, y balances y dividendos de las 10 más grandes y de los ADRs argentinos">Solo lo importante</button></div>`;
    const filtros = `<div class="cal-filtros">${Object.entries(CATS).map(([k, n]) => `<button class="cal-f cat-${k}" data-cat="${k}" aria-pressed="${!calOff.has(k)}"><i></i>${n} <span>${cuenta[k]}</span></button>`).join("")}</div>`;
    let cuerpo = "";
    if (calVista === "dia") cuerpo = vis.length ? `<ul class="cal">${vis.map(evLi).join("")}</ul>` : `<div class="empty">Sin eventos este día con los filtros elegidos.</div>`;
    else if (calVista === "semana") {
      const dias = [0, 1, 2, 3, 4, 5, 6].map((k) => sumarDias(desde, k)).filter((d, k) => k < 5 || vis.some((e) => diaIso(e.t) === d));
      cuerpo = `<div class="cal-semana" style="grid-template-columns:repeat(${dias.length},minmax(0,1fr))">${dias.map((d) => { const es = vis.filter((e) => diaIso(e.t) === d);
        return `<div class="cal-col${d === hoy ? " hoy-col" : ""}"><button class="cal-dia-b" data-dia="${d}">${esc(fechaLarga(d, { weekday: "short", day: "numeric" }))}</button>${es.map(evCorto).join("") || `<div class="na cev-vacio">—</div>`}</div>`; }).join("")}</div>`;
    } else {
      const ini = sumarDias(desde, -diaSem(desde)), celdas = [];
      for (let d = ini; d <= hasta || diaSem(d) !== 0; d = sumarDias(d, 1)) celdas.push(d);
      cuerpo = `<div class="cal-mes">${["lun", "mar", "mié", "jue", "vie", "sáb", "dom"].map((x) => `<div class="cal-mes-h">${x}</div>`).join("")}${celdas.map((d) => {
        const es = vis.filter((e) => diaIso(e.t) === d), fuera = d < desde || d > hasta;
        const cats = [...new Set(es.map((e) => e.cat))];
        return `<button class="cal-celda${fuera ? " fuera" : ""}${d === hoy ? " hoy-col" : ""}" data-dia="${d}"><span class="num">${+d.slice(8)}</span>
          <span class="puntos">${cats.map((k) => `<i class="cat-${k}" title="${esc(CATS[k])}"></i>`).join("")}</span>${es.length ? `<span class="cnt">${es.length} evento${es.length > 1 ? "s" : ""}</span>` : ""}
          ${es.filter((e) => e.imp === "alto").slice(0, 2).map((e) => `<span class="mini">${esc(e.grupo ? tituloGrupo(e) : e.txt)}</span>`).join("")}</button>`; }).join("")}</div>`;
    }
    const n = blk(P, "news") || {};
    return `${panel("Calendario", barra + filtros + cuerpo + `<div class="note">Hora de Argentina. Datos de EE.UU. e internacionales: semana en curso (Forex Factory). Bancos centrales, Fed e INDEC: fechas oficiales. Balances: Finnhub (megacaps, tu selección y ADRs argentinos; con el EPS real cuando ya se publicó). Dividendos: Yahoo; la fecha que cuenta es la de corte (ex-dividendo): hay que tener la acción el día anterior. El monto es el del último dividendo pagado. Tocá un día para verlo en detalle; tocá un tipo para ocultarlo o mostrarlo.</div>`, { src: "" })}
      <div class="cols-2">${panel("Noticias EE.UU.", newsList(n.eeuu || []), { meta: meta(P, "news") })}${panel("Noticias Argentina", newsList(n.argentina || []), { meta: meta(P, "news") })}</div>`;
  }

  /* ---------- Flujo de fondos de un bono o letra (clic en la fila) ---------- */
  function buscarRF(t) {
    const a = blk(P, "ar_market") || {};
    return [...(a.soberanos || []), ...(a.bopreal || []), ...(a.pesos_fija || []), ...(a.cer_tamar || []), ...(a.dolar_linked || []), ...(a.ons || [])].find((r) => r.ticker === t);
  }
  /* ---------- Ficha de un bono o letra (clic en la fila) ---------- */
  let RAW = null, fichaAbierta = null;
  const HIST_FICHA = {};
  async function historiaFicha(t) {
    if (HIST_FICHA[t] !== undefined) return HIST_FICHA[t];
    const getJ = (u) => fetch(u + `?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    HIST_FICHA[t] = (RAW && (await getJ(`${RAW}fichas/${t}.json`))) || (await getJ(`data/fichas/${t}.json`));
    return HIST_FICHA[t];
  }
  // gráfico de línea en el tiempo (fechas ISO en x)
  function serieTiempo(f, ys, o) {
    const pts = f.map((d, i) => [i, ys[i]]).filter(([, y]) => y != null);
    if (pts.length < 2) return `<div class="empty">Sin historia suficiente para el gráfico.</div>`;
    const W = 700, H = 230, L = 50, R = 14, T = 12, B = 26;
    const extra = (o.extra || []).map((e) => ({ ...e, pts: f.map((d, i) => [i, e.ys[i]]).filter(([, y]) => y != null) }));
    const todos = [...pts, ...extra.flatMap((e) => e.pts)];
    let y0 = Math.min(...todos.map((p) => p[1])), y1 = Math.max(...todos.map((p) => p[1]));
    const m = (y1 - y0) * 0.08 || Math.abs(y1) * 0.02 || 1; y0 -= m; y1 += m;
    const X = (i) => L + (i / (f.length - 1)) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    let g = niceTicks(y0, y1, 5).map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t, o.dec)}</text>`).join("");
    let mes = "";
    f.forEach((d, i) => { const mm = d.slice(0, 7); if (mm !== mes) { if (mes && d.slice(5, 7) % 2 === 1) g += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${d.slice(5, 7)}/${d.slice(2, 4)}</text>`; mes = mm; } });
    for (const e of extra) g += `<polyline class="${e.cls}" stroke-width="1.4" points="${e.pts.map(([i, y]) => `${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")}"/>`;
    if (o.base != null) g += `<line class="grid" stroke-dasharray="4 4" x1="${L}" x2="${W - R}" y1="${Y(o.base)}" y2="${Y(o.base)}"/>`;
    g += `<polyline class="s1" stroke-width="1.8" points="${pts.map(([i, y]) => `${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")}"/>`;
    const [li, ly] = pts[pts.length - 1];
    g += `<circle class="s1" cx="${X(li)}" cy="${Y(ly)}" r="3"><title>${dmy(f[li])}: ${fmt(ly, o.dec)}${o.suf}</title></circle>`;
    const leg = o.leyenda ? `<div class="legend">${o.leyenda.map(([c, n]) => `<span class="${c}"><i></i>${esc(n)}</span>`).join("")}</div>` : "";
    return `${leg}<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.titulo)}">${g}</svg></div>`;
  }
  // valor de la serie en la última fecha <= iso
  const valorAl = (h, iso, campo = "p") => { let v = null; for (let i = 0; i < h.f.length && h.f[i] <= iso; i++) if (h[campo][i] != null) v = h[campo][i]; return v; };
  const isoMenos = (iso, dias) => new Date(new Date(iso + "T12:00:00Z").getTime() - dias * 864e5).toISOString().slice(0, 10);
  function rendimientoFicha(h) {
    const n = h.f.length, ult = h.p[n - 1], fin = h.f[n - 1];
    const vr = (iso) => { const v = valorAl(h, iso); return v ? (ult / v - 1) * 100 : null; };
    const anio = h.f.filter((d) => d >= isoMenos(fin, 365)), idx0 = h.f.indexOf(anio[0]);
    const ps = h.p.slice(idx0).filter((x) => x != null), max = Math.max(...ps), min = Math.min(...ps);
    const vs = (h.v || []).filter((x) => x != null), vol20 = vs.slice(-21, -1), prom = vol20.length ? vol20.reduce((a, b) => a + b, 0) / vol20.length : null;
    const volU = (h.v || [])[n - 1];
    return `<dl class="kv"><dt>Último cierre</dt><dd>${fmt(ult, dec(ult))} <span class="na">(${dmy(fin)})</span></dd>
      <dt>Semana</dt><dd>${chg(vr(isoMenos(fin, 7)))}</dd><dt>Mes</dt><dd>${chg(vr(isoMenos(fin, 30)))}</dd>
      <dt>En el año</dt><dd>${chg(vr(`${+fin.slice(0, 4) - 1}-12-31`))}</dd><dt>12 meses</dt><dd>${h.f[0] <= isoMenos(fin, 355) ? chg((ult / h.p[Math.max(0, h.f.findIndex((d) => d >= isoMenos(fin, 365)))] - 1) * 100) : `<span class="na">—</span>`}</dd>
      <dt>Rango del período</dt><dd>${fmt(min, dec(min))} – ${fmt(max, dec(max))}</dd><dt>Distancia al máximo</dt><dd>${chg((ult / max - 1) * 100)}</dd>
      <dt>Volumen vs. prom. 20 ruedas</dt><dd>${volU && prom ? `${fmt(volU / prom, 1)}×` : "—"}</dd></dl>`;
  }
  // precio teórico con una TIR dada, descontando el flujo de fondos desde la liquidación
  function precioCon(flujos, tir, liq) {
    const s = new Date(liq + "T12:00:00Z");
    return flujos.reduce((a, f) => { const t = (new Date(f[0] + "T12:00:00Z") - s) / 864e5 / 365; return t > 0 ? a + f[4] / Math.pow(1 + tir / 100, t) : a; }, 0);
  }
  function abrirFlujos(t) {
    const r = buscarRF(t); if (!r) return;
    const arm = blk(P, "ar_market") || {}, liq = arm.liquidacion;
    const usd = r.usd != null, cer = r.tipo === "CER", fija = r.tipo === "LECAP" || r.tipo === "BONCAP", dlnk = r.tipo === "Dólar linked", tamar = r.tipo === "TAMAR";
    const precio = usd ? r.usd : r.precio, tir = r.tir ?? r.tirea, c = r.cond || {};
    const on = r.tipo === "ON";
    const nombre = on ? `Obligación negociable${r.nombre ? ` · ${nombreCorto(r.nombre)}` : ""}` : usd ? (r.ley ? `Bono en dólares · Ley ${r.ley === "NY" ? "Nueva York" : "argentina"}` : "BOPREAL (BCRA)") : r.tipo;
    const kv = (pares) => `<dl class="kv">${pares.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const strip = [["Precio", fmt(precio, 2) + (usd ? " US$" : " $")], ["Día", chg(r.d)],
      tamar && tir == null ? null : [fija ? "TEM" : cer ? "TIR real" : dlnk ? "TIR en US$" : "TIR", pct(fija ? r.tem : tir, 2)],
      r.dur_mod != null ? ["Duration mod.", fmt(r.dur_mod, 2)] : null, ["Vencimiento", dmy(r.vto || c.vto)]].filter(Boolean);
    // condiciones de emisión
    const cond = kv([c.emision && ["Emisión", dmy(c.emision)], ["Vencimiento", dmy(c.vto || r.vto)],
      c.cupon != null && (c.cupon === 0 && !c.escalones ? ["Cupón", "Cero cupón"] : [cer ? "Cupón (sobre capital ajustado)" : "Cupón vigente", `${fmt(c.cupon, 3)}% anual, ${c.frecuencia}`]),
      c.escalones && ["Cupón escalonado", c.escalones.map(([f, v]) => `${fmt(v, 3)}% desde ${dmy(f)}`).join("<br>")],
      c.amortizacion && ["Amortización", esc(c.amortizacion)], c.cer_inicial && ["CER inicial", fmt(c.cer_inicial, 4)],
      c.tem_emision != null && ["TEM de emisión", pct(c.tem_emision)], c.pago_final && !tamar && ["Pago final por 100 VN", fmt(c.pago_final, 3)],
      on && c.interes && ["Interés", esc(c.interes)], on && ["Moneda de pago", c.moneda ? esc(String(c.moneda).replace(/^./, (x) => x.toUpperCase())) : "—"], on && c.ley && ["Ley", esc(c.ley)],
      !on && usd && ["Moneda de pago", "Dólares"], !on && usd && r.ley && ["Ley", r.ley === "NY" ? "Nueva York" : "Argentina"],
      on && c.isin && ["ISIN", esc(c.isin)], on && c.emitido && ["Monto emitido", `${fmt(c.emitido / 1e6, 0)} M`],
      dlnk && ["Moneda", "Pesos, ajustado por A3500 del vencimiento"],
      c.fuente && ["Origen de las condiciones", esc(c.fuente)],
      tamar && c.margen != null && ["Tasa", `TAMAR bancos privados + ${fmt(c.margen, 2)} pts, capitaliza mensual`],
      tamar && c.tamar_publicada != null && ["TAMAR promedio publicada", `${pct(c.tamar_publicada, 2)} <span class="na">(${c.dias_publicados} de ${c.dias_totales} días)</span>`],
      tamar && c.tamar_ultima != null && ["TAMAR supuesta para lo que falta", pct(c.tamar_ultima, 2)],
      tamar && c.pago_final != null && ["Pago final proyectado por 100 VN", fmt(c.pago_final, 3)],
      tamar && c.valor_tecnico != null && ["Valor técnico hoy", fmt(c.valor_tecnico, 3)],
      tamar && c.margen == null && ["Nota", "Falta cargar el margen sobre TAMAR: sin TIR."]]);
    // métricas y sensibilidad
    let sens = null;
    if (r.flujos && tir != null && liq) {
      const b = precioCon(r.flujos, tir, liq), up = precioCon(r.flujos, tir + 1, liq), dn = precioCon(r.flujos, tir - 1, liq);
      if (b > 0) sens = `${chg((dn / b - 1) * 100)} / ${chg((up / b - 1) * 100)}`;
    }
    const prox = r.flujos && r.flujos.length ? r.flujos[0] : null;
    const met = kv([tir != null && [cer ? "TIR real" : dlnk ? "TIR en US$" : fija ? "TIREA" : "TIR", pct(tir, 2)],
      r.tem != null && ["TEM / TNA", `${pct(r.tem, 2)} / ${pct(r.tna, 2)}`], r.dur_mod != null && ["Duration modificada", fmt(r.dur_mod, 2)],
      r.paridad != null && ["Paridad", pct(r.paridad, 1)], r.vt != null && ["Valor técnico", fmt(r.vt, 3)],
      r.vt != null && r.residual != null && ["Intereses corridos", fmt(r.vt - r.residual, 3)], r.residual != null && ["Valor residual", fmt(r.residual, 2)],
      prox && ["Próximo pago", `${dmy(prox[0])} · ${fmt(prox[4], 3)}`], sens && ["Precio si la TIR baja / sube 1 pto", sens],
      r.coef_cer != null && ["Coeficiente CER", fmt(r.coef_cer, 4)], r.precio_usd != null && ["Precio en US$ (A3500 de hoy)", fmt(r.precio_usd, 2)]]);
    // comparaciones propias de cada tipo
    let extra = "";
    if (r.ley) {
      const par = r.ticker.startsWith("GD") ? (r.ticker === "GD38" ? "AE38" : r.ticker.replace(/^GD/, "AL")) : (r.ticker === "AE38" ? "GD38" : r.ticker.replace(/^AL/, "GD"));
      const o = (arm.soberanos || []).find((x) => x.ticker === par);
      if (o && o.tir != null && tir != null) {
        const [loc, ny] = r.ley === "NY" ? [o, r] : [r, o];
        extra += `<h3>Contra su par de la otra ley</h3>` + kv([[`${par} · TIR`, pct(o.tir, 2)], [`${par} · precio`, fmt(o.usd, 2) + " US$"],
          ["Diferencia de TIR (ley local − ley NY)", `${fmt((loc.tir - ny.tir) * 100, 0)} pb`]]);
      }
    }
    if (on && tir != null && r.dur_mod != null) {
      const fs = curvaSob(), sp = spreadOn(r, fs);
      if (sp != null) extra += `<h3>Contra el soberano</h3>` + kv([["Curva soberana ley NY a igual duration", pct(fs(r.dur_mod), 2)], ["Diferencia de TIR", `${sp > 0 ? "+" : ""}${fmt(sp, 0)} pb`],
        ["Lectura", sp < 0 ? "Rinde menos que el soberano: el mercado ve a la empresa como mejor crédito que el Tesoro" : "Rinde más que el soberano de igual duration"]]);
    }
    const cot = (blk(P, "dolares") || {}).cotizaciones || [], a35 = byId(cot, "mayorista").venta || arm.a3500_ref;
    const fut = ((blk(D, "futuros_dolar") || {}).contratos || []).filter((x) => x.precio && x.vto)
      .map((x) => ({ d: Math.round((new Date(x.vto + "T12:00:00-03:00") - Date.now()) / 864e5), p: x.precio })).filter((x) => x.d > 0);
    const futAl = (d) => { for (let i = 0; i < fut.length - 1; i++) if (d >= fut[i].d && d <= fut[i + 1].d) return fut[i].p + (fut[i + 1].p - fut[i].p) * (d - fut[i].d) / (fut[i + 1].d - fut[i].d); return null; };
    if (fija && r.pago_final && a35) {
      const rem = (blk(D, "rem") || {}).ipc_mensual || [], rv = rem.filter((x) => x.mes <= r.vto.slice(0, 7));
      extra += `<h3>Contra inflación y dólar</h3>` + kv([r.inflacion_implicita != null && ["Inflación mensual implícita (vs. CER)", pct(r.inflacion_implicita)],
        rv.length && ["REM promedio hasta el vencimiento", pct(rv.reduce((a, x) => a + x.mediana, 0) / rv.length, 1)],
        ["Dólar de equilibrio al vencimiento", fmt(a35 * r.pago_final / r.precio, 0)], futAl(r.dias) && ["Dólar futuro A3 al vencimiento", fmt(futAl(r.dias), 0)]]);
    }
    if (dlnk && a35 && r.precio_usd) {
      const pf = (arm.pesos_fija || []).filter((x) => x.tem != null).sort((x, y) => x.dias - y.dias);
      let tf = null;
      if (pf.length) { tf = r.dias <= pf[0].dias ? pf[0].tem : r.dias >= pf[pf.length - 1].dias ? pf[pf.length - 1].tem : null;
        for (let i = 0; tf == null && i < pf.length - 1; i++) if (r.dias >= pf[i].dias && r.dias <= pf[i + 1].dias) tf = pf[i].tem + (pf[i + 1].tem - pf[i].tem) * (r.dias - pf[i].dias) / (pf[i + 1].dias - pf[i].dias); }
      extra += `<h3>Contra tasa fija y futuro</h3>` + kv([tf != null && ["Dólar implícito (empata con LECAP)", fmt(a35 * Math.pow(1 + tf / 100, r.dias / 30) / (100 / r.precio_usd), 0)],
        futAl(r.dias) && ["Dólar futuro A3 al vencimiento", fmt(futAl(r.dias), 0)], ["A3500 hoy", fmt(a35, 2)]]);
    }
    const tot = r.flujos ? r.flujos.reduce((a, f) => a + f[4], 0) : null;
    const nota = tamar ? `Un único pago al vencimiento, proyectado con la TAMAR publicada hasta hoy y la última para el resto: el monto real depende de la TAMAR futura.`
      : dlnk ? `Paga US$ 100 por cada 100 VN, en pesos al A3500 del vencimiento.`
      : cer ? `Montos por 100 VN ajustados por el CER de hoy; el pago real depende del CER a la fecha de cada pago.`
      : fija ? `Letra capitalizable: un único pago al vencimiento.` : on ? `Flujo de Rava, por 100 VN original; el residual y los intereses corridos se reconstruyen a partir de los pagos que faltan. Fechas corridas al día hábil siguiente si caen en feriado o fin de semana.` : `Montos por 100 VN original. Fechas corridas al día hábil siguiente si caen en feriado o fin de semana.`;
    const flujosHtml = r.flujos ? `<h3>Flujo de fondos</h3>${table(["Fecha", "Saldo", "Cupón", "Amort.", "Total"], r.flujos.map((f) => [dmy(f[0]), fmt(f[1], 3), fmt(f[2], 3), fmt(f[3], 3), `<b>${fmt(f[4], 3)}</b>`]))}
      <div class="note">Total a cobrar por 100 VN: <b>${fmt(tot, 2)}</b>. ${nota}</div>` : "";
    const box = $("#ficha");
    fichaAbierta = { t, modo: tamar ? "p" : "m" };
    box.innerHTML = `<div class="ficha-caja" role="dialog" aria-label="Ficha ${esc(t)}"><button class="cerrar" aria-label="Cerrar">×</button>
      <h2>${esc(t)} <span class="sub">${esc(nombre)}</span></h2>
      <div class="strip">${strip.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div>
      <div id="ficha-graf"><div class="empty">Cargando historia…</div></div>
      <div class="ficha-cols"><div><h3>Rendimiento del precio</h3><div id="ficha-rend"><div class="empty">Cargando…</div></div></div><div><h3>Condiciones de emisión</h3>${cond}</div></div>
      <div class="ficha-cols"><div><h3>Métricas de hoy</h3>${met}</div><div>${extra}</div></div>
      ${flujosHtml}</div>`;
    box.hidden = false;
    historiaFicha(t).then((h) => { if (fichaAbierta && fichaAbierta.t === t) dibujarFicha(h); });
  }
  function dibujarFicha(h) {
    const g = $("#ficha-graf"), rd = $("#ficha-rend"); if (!g) return;
    if (!h || !h.f || h.f.length < 2) { g.innerHTML = `<div class="empty">Todavía no hay historia de este papel (se arma en la corrida de Datos diarios).</div>`; rd.innerHTML = `<div class="empty">—</div>`; return; }
    const tieneM = h.m && h.m.some((x) => x != null), modo = tieneM ? fichaAbierta.modo : "p";
    const botones = tieneM ? `<div class="togs">${[["m", h.metrica], ["p", "Precio"]].map(([k, n]) => `<button class="tog" data-modo="${k}" aria-pressed="${modo === k}">${esc(n)}</button>`).join("")}</div>` : "";
    g.innerHTML = botones + serieTiempo(h.f, modo === "m" ? h.m : h.p, { dec: modo === "m" ? 1 : dec(h.p[h.p.length - 1]), suf: modo === "m" ? "%" : "", titulo: `${h.ticker} ${modo === "m" ? h.metrica : "precio"}` })
      + `<div class="note">Último año, cierres diarios (${esc(h.fuente || "")}). ${modo === "m" ? `${esc(h.metrica)} calculada con el precio de cada día.` : buscarRF(h.ticker)?.flujos?.length > 1 ? "El precio baja en las fechas de pago de cupón y amortización." : ""}</div>`;
    rd.innerHTML = rendimientoFicha(h);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".tog"); if (!b || !fichaAbierta) return;
    fichaAbierta.modo = b.dataset.modo;
    if (fichaAbierta.t.startsWith("emp:")) graficoEmpresa(HIST_EMP[fichaAbierta.t.slice(4)]);
    else if (fichaAbierta.t.startsWith("acc:")) graficoAccion(HIST_ACC[fichaAbierta.t.slice(4)]);
    else dibujarFicha(HIST_FICHA[fichaAbierta.t]);
  });

  /* ---------- Ficha de una empresa (clic en la fila de la pestaña Empresas) ---------- */
  const HIST_EMP = {};
  async function historiaEmpresa(id) {
    if (HIST_EMP[id] !== undefined) return HIST_EMP[id];
    const getJ = (u) => fetch(u + `?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    HIST_EMP[id] = (RAW && (await getJ(`${RAW}fichas/emp/${id}.json`))) || (await getJ(`data/fichas/emp/${id}.json`));
    return HIST_EMP[id];
  }
  const RECOM = { strong_buy: "Compra fuerte", buy: "Compra", hold: "Mantener", underperform: "Bajo rendimiento", sell: "Venta", strong_sell: "Venta fuerte" };
  const montoMM = (v, mon) => (v == null ? "—" : `${mon && mon !== "USD" ? esc(mon) + " " : "US$ "}${fmt(v / 1e9, Math.abs(v) >= 1e11 ? 0 : 1)} mM`);
  function filaEmpresa(id) {
    const mk = blk(P, "markets") || {};
    for (const g of ["megacaps_eeuu", "megacaps_global", "empresas_seleccion"]) { const r = (mk[g] || []).find((x) => x.id === id); if (r) return r; }
    return null;
  }
  function abrirEmpresa(id) {
    const r = filaEmpresa(id); if (!r) return;
    const box = $("#ficha");
    fichaAbierta = { t: "emp:" + id, modo: "p" };
    box.innerHTML = `<div class="ficha-caja" role="dialog" aria-label="Ficha ${esc(r.nombre)}"><button class="cerrar" aria-label="Cerrar">×</button>
      <h2>${esc(r.nombre)} <span class="sub">${esc(id)}</span></h2><div id="emp-cuerpo"><div class="empty">Cargando…</div></div></div>`;
    box.hidden = false;
    historiaEmpresa(id).then((h) => { if (fichaAbierta && fichaAbierta.t === "emp:" + id) dibujarEmpresa(r, h); });
  }
  function dibujarEmpresa(r, h) {
    const cuerpo = $("#emp-cuerpo"); if (!cuerpo) return;
    const i = (h && h.info) || {}, earn = blk(D, "earnings") || [], cap = (capsEmp() || {})[r.id];
    const kv = (pares) => `<dl class="kv">${pares.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const x = (v, d = 1) => (v == null ? "—" : `${fmt(v, d)}×`);
    const prox = earn.filter((e) => e.ticker === r.id).sort((a, b) => (a.fecha < b.fecha ? -1 : 1))[0];
    const precio = r.last ?? (h && h.p ? h.p[h.p.length - 1] : null);
    const strip = [["Precio", `${fmt(precio, 2)} US$`], ["Día", chg(r.d)], ["Cap.", cap != null ? `US$ ${fmt(cap, 0)} mM` : montoMM(i.cap)],
      ["P/E", x(i.pe)], ["vs máx. 52s", chg(r.dd52, 1)], ["Próximo balance", prox ? dmy(prox.fecha) : "—"]];
    const sub = [i.sector, i.industria, i.pais].filter(Boolean).map(esc).join(" · ");
    if (!h) { cuerpo.innerHTML = `<div class="strip">${strip.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div><div class="empty">Todavía no hay ficha de esta empresa (se arma en la corrida de Datos diarios).</div>`; return; }
    // rendimiento comparado: empresa, S&P 500 y ETF del sector en los mismos períodos
    const n = h.f.length, fin = h.f[n - 1];
    const idxDesde = (iso) => { const k = h.f.findIndex((d) => d >= iso); return k < 0 ? null : k; };
    const varS = (arr, k) => (k == null || arr == null || arr[k] == null || arr[n - 1] == null ? null : (arr[n - 1] / arr[k] - 1) * 100);
    const periodos = [["1 mes", isoMenos(fin, 30)], ["3 meses", isoMenos(fin, 91)], ["En el año", `${fin.slice(0, 4)}-01-01`], ["12 meses", isoMenos(fin, 365)]];
    const rendT = table(["", esc(r.id), "S&P 500", `Sector (${esc(h.sector_etf || "—")})`, "Le ganó al S&P", "Le ganó al sector"], periodos.map(([nom, iso]) => {
      const k = idxDesde(iso), e = varS(h.p, k), sp = varS(h.spx, k), se = varS(h.sec, k);
      return [nom, chg(e), chg(sp), chg(se), chg(rel(e, sp)), chg(rel(e, se))];
    }), [0]);
    const ps = h.p.filter((v) => v != null), mx = Math.max(...ps), mn = Math.min(...ps);
    const vs = (h.v || []).filter((v) => v != null), prom = vs.length > 21 ? vs.slice(-21, -1).reduce((a, b) => a + b, 0) / 20 : null;
    const rango = kv([["Rango 12 meses", `${fmt(mn, 2)} – ${fmt(mx, 2)}`], ["Distancia al máximo", chg((h.p[n - 1] / mx - 1) * 100)],
      ["Volumen vs. prom. 20 ruedas", prom && vs[vs.length - 1] ? `${fmt(vs[vs.length - 1] / prom, 1)}×` : "—"], ["Beta", fmt(i.beta, 2)]]);
    const mb = i.moneda_balance;
    const valuacion = kv([["Capitalización", cap != null ? `US$ ${fmt(cap, 0)} mM` : montoMM(i.cap)], ["P/E (últimos 12 meses)", x(i.pe)], ["P/E proyectado", x(i.pe_fwd)],
      ["EV / EBITDA", x(i.ev_ebitda)], ["Precio / ventas", x(i.p_ventas)], ["Precio / valor libro", x(i.p_libro)],
      ["Rendimiento por dividendo", i.div ? pct(i.div, 2) : "—"], i.payout != null && ["Payout", pct(i.payout, 0)]]);
    const negocio = kv([["Ventas (12 meses)", montoMM(i.ventas, mb)], ["Crecimiento de ventas", i.crec_ventas != null ? chg(i.crec_ventas, 1) + ` <span class="sub">interanual</span>` : "—"],
      ["Crecimiento de ganancias", i.crec_ganancias != null ? chg(i.crec_ganancias, 1) + ` <span class="sub">interanual</span>` : "—"],
      ["Margen bruto / operativo / neto", [i.margen_bruto, i.margen_operativo, i.margen_neto].map((v) => (v == null ? "—" : fmt(v, 1) + "%")).join(" / ")],
      ["ROE", i.roe != null ? pct(i.roe, 1) : "—"], ["EBITDA", montoMM(i.ebitda, mb)], ["Flujo de caja libre", montoMM(i.fcf, mb)],
      ["Deuda neta", i.deuda_neta != null ? (i.deuda_neta < 0 ? `caja neta ${montoMM(-i.deuda_neta, mb)}` : montoMM(i.deuda_neta, mb)) : "—"]]);
    const bal = (h.balances || []).length ? table(["Trimestre", "EPS esperado", "EPS real", "Sorpresa"], h.balances.map((b) => [esc(b.trimestre ? dmy(b.trimestre) : "—"), fmt(b.estimado, 2), fmt(b.real, 2), chg(b.sorpresa, 1)]), [0])
      : `<div class="empty">Sin historial de balances.</div>`;
    const rc = h.recomendaciones, totR = rc ? Object.values(rc).reduce((a, b) => a + b, 0) : 0;
    const barra = totR ? `<div class="recom">${[["strongBuy", "Compra fuerte", "rc1"], ["buy", "Compra", "rc2"], ["hold", "Mantener", "rc3"], ["sell", "Venta", "rc4"], ["strongSell", "Venta fuerte", "rc5"]]
      .filter(([k]) => rc[k]).map(([k, nmb, c]) => `<span class="${c}" style="flex:${rc[k]}" title="${nmb}: ${rc[k]}">${rc[k]}</span>`).join("")}</div>
      <div class="recom-ley"><span class="rc1">Compra fuerte</span><span class="rc2">Compra</span><span class="rc3">Mantener</span><span class="rc4">Venta</span><span class="rc5">Venta fuerte</span></div>` : "";
    const local = i.moneda && i.moneda !== "USD", monTxt = local ? ` ${esc(i.moneda)}` : "";
    const precioLocal = local ? h.p[h.p.length - 1] : precio;  // los objetivos vienen en la moneda en que cotiza
    const analistas = kv([["Recomendación promedio", i.recom ? `${esc(RECOM[i.recom] || i.recom)}${i.recom_media ? ` <span class="na">(${fmt(i.recom_media, 1)} de 1 a 5)</span>` : ""}` : "—"],
      ["Analistas", i.analistas ?? (totR || "—")], ["Precio objetivo promedio", i.objetivo ? `${fmt(i.objetivo, 2)}${monTxt} ${precioLocal ? chg((i.objetivo / precioLocal - 1) * 100, 1) : ""}` : "—"],
      i.objetivo_min && ["Rango de precios objetivo", `${fmt(i.objetivo_min, 2)} – ${fmt(i.objetivo_max, 2)}`]]) + barra;
    // CEDEAR: precio en pesos, CCL implícito contra el de mercado y ratio aproximado
    let ced = "";
    const cm = r.cedear ? ((blk(P, "ar_market") || {}).cedears_mega || {})[r.cedear] : null;
    if (cm) {
      const cclM = byId((blk(P, "dolares") || {}).cotizaciones || [], "contadoconliqui").venta;
      const ratio = cm.ccl && precio && cm.precio ? cm.ccl * precio / cm.precio : null;
      ced = `<h3>CEDEAR (${esc(r.cedear)})</h3>` + kv([["Precio en pesos", `$ ${fmt(cm.precio, 2)} ${chg(cm.d)}`], ["CCL implícito", fmt(cm.ccl, 2)],
        ["Contra el CCL de mercado", cm.ccl && cclM ? `${chg((cm.ccl / cclM - 1) * 100, 1)} <span class="na">(CCL ${fmt(cclM, 2)})</span>` : "—"],
        ratio && ["Ratio (aprox.)", `${fmt(ratio, ratio < 3 ? 2 : 0)} CEDEAR por acción`]])
        + `<div class="note">CCL implícito = precio del CEDEAR × ratio ÷ precio en EE.UU. Si está por encima del CCL de mercado, el CEDEAR está caro contra comprar la acción afuera.</div>`;
    }
    const noticias = (h.noticias || []).length ? `<ul class="news">${h.noticias.map((x) => `<li><span class="t">${x.fecha ? hhmm(x.fecha) : ""}</span><span><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.titulo)}</a> <span class="f">${esc(x.fuente || "")}</span></span></li>`).join("")}</ul>` : `<div class="empty">Sin noticias.</div>`;
    cuerpo.innerHTML = `${sub ? `<div class="note" style="margin-top:-6px">${sub}</div>` : ""}<div class="strip">${strip.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div>
      <div id="emp-graf"></div>
      <h3>Rendimiento comparado</h3>${rendT}
      <div class="ficha-cols"><div><h3>Valuación</h3>${valuacion}${rango}</div><div><h3>Negocio</h3>${negocio}</div></div>
      <div class="ficha-cols"><div><h3>Últimos balances</h3>${bal}${prox ? `<div class="note">Próximo: ${dmy(prox.fecha)}${prox.hora ? `, ${esc(prox.hora)}` : ""}${prox.eps_estimado != null ? ` · EPS esperado ${fmt(prox.eps_estimado, 2)}` : ""}.</div>` : ""}</div><div><h3>Analistas</h3>${analistas}</div></div>
      <div class="ficha-cols"><div><h3>Noticias</h3>${noticias}</div><div>${ced}</div></div>
      <div class="note">Fuente: ${esc(h.fuente || "")}, actualizado ${hhmm(h.updated)}. Precios ajustados por dividendos y splits${local ? `; el gráfico y los precios objetivo están en ${esc(i.moneda)}` : ""}. Montos del negocio en ${esc(mb || "USD")}, mM = miles de millones. EPS: ganancia por acción.${i.multiplos_omitidos ? ` EV/EBITDA, precio/ventas y precio/libro no se muestran: la empresa reporta en ${esc(mb)} y cotiza en ${esc(i.moneda)}, y la fuente los calcula mezclando monedas.` : ""}</div>`;
    graficoEmpresa(h);
  }
  function graficoEmpresa(h) {
    const g = $("#emp-graf"); if (!g || !h || !h.f || h.f.length < 2) { if (g) g.innerHTML = `<div class="empty">Sin historia de precios.</div>`; return; }
    const modo = fichaAbierta.modo;
    const botones = `<div class="togs">${[["p", "Precio"], ["c", "Contra S&P 500 y sector"]].map(([k, n]) => `<button class="tog" data-modo="${k}" aria-pressed="${modo === k}">${esc(n)}</button>`).join("")}</div>`;
    if (modo === "c") {
      const b = (arr) => { const k = (arr || []).findIndex((v) => v != null); return (arr || []).map((v) => (v == null || k < 0 ? null : (v / arr[k]) * 100)); };
      g.innerHTML = botones + serieTiempo(h.f, b(h.p), { dec: 0, suf: "", titulo: `${h.id} contra S&P 500 y sector`, base: 100,
        extra: [{ ys: b(h.spx), cls: "s2" }, ...(h.sec ? [{ ys: b(h.sec), cls: "s3" }] : [])], leyenda: [["s1", h.id], ["s2", "S&P 500"], ...(h.sec ? [["s3", h.sector_etf]] : [])] })
        + `<div class="note">Base 100 hace un año: cuánto rindió cada uno en el período.</div>`;
    } else g.innerHTML = botones + serieTiempo(h.f, h.p, { dec: dec(h.p[h.p.length - 1]), suf: "", titulo: `${h.id} precio` });
  }

  /* ---------- Ficha de una acción argentina (clic en la fila del panel líder) ---------- */
  const HIST_ACC = {};
  async function historiaAccion(t) {
    if (HIST_ACC[t] !== undefined) return HIST_ACC[t];
    const getJ = (u) => fetch(u + `?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    HIST_ACC[t] = (RAW && (await getJ(`${RAW}fichas/acc/${t}.json`))) || (await getJ(`data/fichas/acc/${t}.json`));
    return HIST_ACC[t];
  }
  function abrirAccion(t) {
    const arm = blk(P, "ar_market") || {};
    const r = [...(arm.panel_lider || []), ...(arm.acciones || []), ...(arm.panel_general || [])].find((x) => x.ticker === t); if (!r) return;
    fichaAbierta = { t: "acc:" + t, modo: "u" };
    const box = $("#ficha");
    box.innerHTML = `<div class="ficha-caja" role="dialog" aria-label="Ficha ${esc(t)}"><button class="cerrar" aria-label="Cerrar">×</button>
      <h2>${esc(t)} <span class="sub" id="acc-nombre"></span></h2><div id="acc-cuerpo"><div class="empty">Cargando…</div></div></div>`;
    box.hidden = false;
    historiaAccion(t).then((h) => { if (fichaAbierta && fichaAbierta.t === "acc:" + t) dibujarAccion(r, h); });
  }
  function dibujarAccion(r, h) {
    const cuerpo = $("#acc-cuerpo"); if (!cuerpo) return;
    const kv = (pares) => `<dl class="kv">${pares.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const cot = (blk(P, "dolares") || {}).cotizaciones || [], cclM = byId(cot, "contadoconliqui").venta;
    const precioUsd = r.precio && cclM ? r.precio / cclM : null;
    const mkAdr = ((blk(P, "markets") || {}).adrs || []);
    const adr = h && h.adr, adrRow = adr ? mkAdr.find((x) => x.yahoo === adr.simbolo || x.id === adr.simbolo) : null;
    const adrUlt = adr ? (adrRow?.last ?? [...adr.p].reverse().find((v) => v != null)) : null;
    const cclImp = adr && adr.ratio && adrUlt && r.precio ? r.precio * adr.ratio / adrUlt : null;
    const strip = [["Precio", `$ ${fmt(r.precio, 2)}`], ["Día", chg(r.d)], ["En dólares CCL", precioUsd ? `US$ ${fmt(precioUsd, precioUsd < 10 ? 3 : 2)}` : "—"],
      adr && ["ADR " + esc(adr.simbolo), `US$ ${fmt(adrUlt, 2)} ${adrRow ? chg(adrRow.d) : ""}`], cclImp && ["CCL implícito", fmt(cclImp, 0)]].filter(Boolean);
    if (h) $("#acc-nombre").textContent = `${h.nombre}${h.sector ? " · " + h.sector : ""}`;
    if (!h) { cuerpo.innerHTML = `<div class="strip">${strip.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div><div class="empty">Todavía no hay ficha de esta acción (se arma en la corrida de Datos diarios).</div>`; return; }
    const n = h.f.length, fin = h.f[n - 1];
    const enUsd = h.p.map((v, k) => (v != null && h.ccl[k] ? v / h.ccl[k] : null));
    const mvUsd = h.merval ? h.merval.map((v, k) => (v != null && h.ccl[k] ? v / h.ccl[k] : null)) : null;
    h._usd = enUsd; h._mvUsd = mvUsd;
    const idxDesde = (iso) => { const k = h.f.findIndex((d) => d >= iso); return k < 0 ? null : k; };
    const varS = (arr, k) => (k == null || !arr || arr[k] == null || arr[n - 1] == null ? null : (arr[n - 1] / arr[k] - 1) * 100);
    const periodos = [["1 mes", isoMenos(fin, 30)], ["3 meses", isoMenos(fin, 91)], ["En el año", `${fin.slice(0, 4)}-01-01`], ["12 meses", isoMenos(fin, 365)]];
    const rendT = table(["", "En pesos", "En US$ CCL", "Merval US$", "Sector US$", "Le ganó al Merval", "Le ganó al sector"], periodos.map(([nom, iso]) => {
      const k = idxDesde(iso), u = varS(enUsd, k), mv = varS(mvUsd, k), se = varS(h.sector_idx, k);
      return [nom, chg(varS(h.p, k)), chg(u), chg(mv), chg(se), chg(rel(u, mv)), chg(rel(u, se))];
    }), [0]);
    const us = enUsd.filter((v) => v != null), mx = Math.max(...us), mn = Math.min(...us);
    const montos = h.v.map((v, k) => (v != null && h.p[k] && h.ccl[k] ? v * h.p[k] / h.ccl[k] : null)).filter((v) => v != null);
    const prom20 = montos.length > 21 ? montos.slice(-21, -1).reduce((a, b) => a + b, 0) / 20 : null;
    const mercado = kv([["Rango 12 meses (US$)", `${fmt(mn, dec(mn))} – ${fmt(mx, dec(mx))}`], ["Distancia al máximo (US$)", chg((enUsd[n - 1] / mx - 1) * 100)],
      ["Volumen vs. prom. 20 ruedas", montos.length > 21 && montos[montos.length - 1] ? `${fmt(montos[montos.length - 1] / prom20, 1)}×` : "—"],
      ["Monto operado por día (prom. 20 ruedas)", prom20 ? `US$ ${fmt(prom20 / 1e6, 1)} M` : "—"],
      ["Sector", `${esc(h.sector || "—")}${h.pares && h.pares.length ? ` <span class="na">(${esc(h.pares.join(", "))})</span>` : ""}`]]);
    // ADR: arbitraje y rendimiento comparado
    let adrHtml = "";
    if (adr) {
      const kA = idxDesde(`${fin.slice(0, 4)}-01-01`);
      adrHtml = `<h3>ADR en Nueva York (${esc(adr.simbolo)})</h3>` + kv([["Precio del ADR", `US$ ${fmt(adrUlt, 2)}`], ["Equivalencia", `1 ADR = ${fmt(adr.ratio, 0)} ${adr.ratio === 1 ? "acción" : "acciones"} locales`],
        ["CCL implícito", cclImp ? fmt(cclImp, 2) : "—"], ["Contra el CCL de mercado", cclImp && cclM ? `${chg((cclImp / cclM - 1) * 100, 1)} <span class="na">(CCL ${fmt(cclM, 2)})</span>` : "—"],
        ["En el año: ADR / local en US$", `${chg(varS(adr.p, kA))} / ${chg(varS(enUsd, kA))}`]])
        + `<div class="note">CCL implícito = precio local × ${fmt(adr.ratio, 0)} ÷ precio del ADR. Si está por encima del CCL de mercado, la acción está más cara acá que en Nueva York.${cclImp && cclM && Math.abs(cclImp / cclM - 1) > 0.15 ? " <b>Diferencia mayor al 15%: revisar el ratio.</b>" : ""}</div>`;
    }
    // valuación con los estados contables (en pesos) pasados a dólares al CCL de hoy
    const i = h.info || {}, fu = h.fund || {}, cap = i.cap;
    let val = "";
    if (adr && (cap || fu.utilidad_12m)) {
      const banco = h.sector === "Bancos y financieras";
      val = `<h3>Valuación (aprox.)</h3>` + kv([["Capitalización", cap ? `US$ ${fmt(cap / 1e9, 2)} mM` : "—"],
        ["P/E (últimos 12 meses)", cap && fu.utilidad_12m > 0 ? `${fmt(cap / fu.utilidad_12m, 1)}×` : fu.utilidad_12m < 0 ? "pérdida" : "—"],
        ["Precio / valor libro", cap && fu.patrimonio ? `${fmt(cap / fu.patrimonio, 2)}×` : "—"],
        ["ROE (últimos 12 meses)", fu.utilidad_12m != null && fu.patrimonio ? pct(fu.utilidad_12m / fu.patrimonio * 100, 1) : "—"],
        !banco && ["Ventas 12 meses", fu.ventas_12m ? `US$ ${fmt(fu.ventas_12m / 1e9, 2)} mM` : "—"],
        !banco && ["Margen neto", fu.utilidad_12m != null && fu.ventas_12m ? pct(fu.utilidad_12m / fu.ventas_12m * 100, 1) : "—"],
        ["Resultado 12 meses", fu.utilidad_12m != null ? `US$ ${fmt(fu.utilidad_12m / 1e9, 2)} mM` : "—"], ["Patrimonio", fu.patrimonio ? `US$ ${fmt(fu.patrimonio / 1e9, 2)} mM` : "—"],
        ["Beta (del ADR)", fmt(i.beta, 2)]])
        + `<div class="note">${fu.moneda === "USD" ? `Estados contables en dólares (la empresa reporta en dólares; último balance: ${dmy(fu.patrimonio_fecha)}).` : `Estados contables en pesos (último balance: ${dmy(fu.patrimonio_fecha)}) pasados a dólares al CCL de hoy; la suma de los últimos 4 trimestres mezcla pesos de distintos momentos, por eso es aproximado.`} ${banco ? "En bancos se mira sobre todo precio/valor libro y ROE." : ""}</div>`;
    }
    const bal = adr && (h.balances || []).length ? `<h3>Últimos balances (ADR)</h3>` + table(["Trimestre", "EPS esperado", "EPS real", "Sorpresa"], h.balances.map((b) => [esc(b.trimestre ? dmy(b.trimestre) : "—"), fmt(b.estimado, 2), fmt(b.real, 2), chg(b.sorpresa, 1)]), [0]) : "";
    const rc = h.recomendaciones, totR = rc ? Object.values(rc).reduce((a, b) => a + b, 0) : 0;
    const ana = adr && (i.recom || totR) ? `<h3>Analistas (ADR)</h3>` + kv([["Recomendación promedio", i.recom ? esc(RECOM[i.recom] || i.recom) : "—"], ["Analistas", i.analistas ?? totR],
      ["Precio objetivo del ADR", i.objetivo && adrUlt ? `US$ ${fmt(i.objetivo, 2)} ${chg((i.objetivo / adrUlt - 1) * 100, 1)}` : "—"]])
      + (totR ? `<div class="recom">${[["strongBuy", "rc1"], ["buy", "rc2"], ["hold", "rc3"], ["sell", "rc4"], ["strongSell", "rc5"]].filter(([k]) => rc[k]).map(([k, c]) => `<span class="${c}" style="flex:${rc[k]}">${rc[k]}</span>`).join("")}</div>
        <div class="recom-ley"><span class="rc1">Compra fuerte</span><span class="rc2">Compra</span><span class="rc3">Mantener</span><span class="rc4">Venta</span><span class="rc5">Venta fuerte</span></div>` : "") : "";
    // noticias: titulares de los diarios argentinos que nombran a la empresa, más las del ADR
    const claves = (h.buscar || []).map((w) => w.toLowerCase());
    const locales = (((blk(P, "news") || {}).argentina) || []).filter((x) => claves.some((w) => (x.titulo || "").toLowerCase().includes(w)))
      .map((x) => ({ titulo: x.titulo, url: x.url, fecha: x.hora, fuente: x.fuente }));
    const notas = [...locales, ...(h.noticias || [])].slice(0, 8);
    const noticias = notas.length ? `<ul class="news">${notas.map((x) => `<li><span class="t">${x.fecha ? hhmm(x.fecha) : ""}</span><span><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.titulo)}</a> <span class="f">${esc(x.fuente || "")}</span></span></li>`).join("")}</ul>`
      : `<div class="empty">Sin noticias recientes que la nombren.</div>`;
    cuerpo.innerHTML = `<div class="strip">${strip.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div>
      <div id="acc-graf"></div>
      <h3>Rendimiento comparado</h3>${rendT}
      <div class="ficha-cols"><div><h3>Mercado</h3>${mercado}${adrHtml}</div><div>${val || `<h3>Datos de la empresa</h3><div class="empty">${adr ? "Sin datos contables." : "No tiene ADR: no hay una fuente gratis confiable de sus balances."}</div>`}</div></div>
      ${bal || ana ? `<div class="ficha-cols"><div>${bal}</div><div>${ana}</div></div>` : ""}
      <h3>Noticias</h3>${noticias}
      <div class="note">Fuente: ${esc(h.fuente || "")}, actualizado ${hhmm(h.updated)}. Precios ajustados por dividendos. Sector: promedio simple de las otras acciones del panel del mismo sector, en dólares.</div>`;
    graficoAccion(h);
  }
  function graficoAccion(h) {
    const g = $("#acc-graf"); if (!g || !h || h.f.length < 2) return;
    const modo = fichaAbierta.modo;
    const botones = `<div class="togs">${[["u", "En dólares (CCL)"], ["p", "En pesos"], ["c", "Contra Merval y sector"]].map(([k, n]) => `<button class="tog" data-modo="${k}" aria-pressed="${modo === k}">${esc(n)}</button>`).join("")}</div>`;
    const b = (arr) => { const k = (arr || []).findIndex((v) => v != null); return (arr || []).map((v) => (v == null || k < 0 ? null : (v / arr[k]) * 100)); };
    if (modo === "c") {
      const extra = [...(h._mvUsd ? [{ ys: b(h._mvUsd), cls: "s2" }] : []), ...(h.sector_idx ? [{ ys: b(h.sector_idx), cls: "s3" }] : [])];
      g.innerHTML = botones + serieTiempo(h.f, b(h._usd), { dec: 0, suf: "", titulo: `${h.ticker} contra Merval y sector`, base: 100, extra,
        leyenda: [["s1", h.ticker], ...(h._mvUsd ? [["s2", "Merval"]] : []), ...(h.sector_idx ? [["s3", h.sector]] : [])] }) + `<div class="note">En dólares CCL, base 100 hace un año.</div>`;
    } else if (modo === "p") g.innerHTML = botones + serieTiempo(h.f, h.p, { dec: dec(h.p[h.p.length - 1]), suf: "", titulo: `${h.ticker} en pesos` });
    else g.innerHTML = botones + serieTiempo(h.f, h._usd, { dec: dec(h._usd[h._usd.length - 1]), suf: "", titulo: `${h.ticker} en dólares CCL` }) + `<div class="note">Precio en pesos dividido por el CCL de cada día.</div>`;
  }

  /* ---------- Buscador: cualquier activo con ficha ---------- */
  function indiceActivos() {
    const out = [], visto = new Set(), arm = blk(P, "ar_market") || {}, mk = blk(P, "markets") || {}, nom = arm.nombres || {};
    const add = (tk, nombre, tipo, abrir) => { const k = tipo + ":" + tk; if (!tk || visto.has(k)) return; visto.add(k); out.push({ tk, nombre: nombre || "", tipo, abrir }); };
    for (const r of arm.soberanos || []) add(r.ticker, `Bono en dólares · Ley ${r.ley === "NY" ? "NY" : "local"}`, "Bono USD", () => abrirFlujos(r.ticker));
    for (const r of arm.bopreal || []) add(r.ticker, "BOPREAL", "Bono USD", () => abrirFlujos(r.ticker));
    for (const r of arm.ons || []) add(r.especie, r.nombre ? `ON de ${r.nombre}` : "Obligación negociable", "ON", () => { ir("ons"); });
    for (const r of [...(arm.pesos_fija || []), ...(arm.cer_tamar || []), ...(arm.dolar_linked || [])]) add(r.ticker, `${r.tipo}${r.vto ? " · vto " + dmy(r.vto) : ""}`, "Pesos", () => abrirFlujos(r.ticker));
    for (const r of [...(arm.panel_lider || []), ...(arm.acciones || []), ...(arm.panel_general || [])]) add(r.ticker, nom[r.ticker] || r.nombre, "Acción AR", () => abrirAccion(r.ticker));
    for (const [adr, loc] of Object.entries(arm.adr_local || {})) add(adr, `ADR de ${nom[loc] || loc} (abre ${loc})`, "ADR", () => abrirAccion(loc));
    for (const g of ["megacaps_eeuu", "megacaps_global", "empresas_seleccion"]) for (const r of mk[g] || []) add(r.id, r.nombre, "Empresa", () => abrirEmpresa(r.id));
    return out;
  }
  const sinTilde = (x) => String(x || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  function buscarActivos(q) {
    const s = sinTilde(q.trim()); if (!s) return [];
    const pts = (a) => { const t = sinTilde(a.tk), n = sinTilde(a.nombre); return t === s ? 0 : t.startsWith(s) ? 1 : n.split(/\s+/).some((w) => w.startsWith(s)) ? 2 : (t.includes(s) || n.includes(s)) ? 3 : 9; };
    return indiceActivos().map((a) => [pts(a), a]).filter(([p]) => p < 9).sort((x, y) => x[0] - y[0] || x[1].tk.localeCompare(y[1].tk)).slice(0, 10).map(([, a]) => a);
  }
  let resBusqueda = [], selBusqueda = 0;
  function pintarBusqueda() {
    const ul = $("#buscar-res"), q = $("#buscar").value;
    if (!q.trim()) { ul.hidden = true; return; }
    resBusqueda = buscarActivos(q); selBusqueda = Math.min(selBusqueda, Math.max(0, resBusqueda.length - 1));
    ul.innerHTML = resBusqueda.length ? resBusqueda.map((a, k) => `<li role="option" data-k="${k}" aria-selected="${k === selBusqueda}"><b>${esc(a.tk)}</b><span>${esc(a.nombre)}</span><span class="t">${esc(a.tipo)}</span></li>`).join("")
      : `<li class="vacio">Sin resultados para "${esc(q)}".</li>`;
    ul.hidden = false;
  }
  function elegirBusqueda(k) {
    const a = resBusqueda[k]; if (!a) return;
    $("#buscar").value = ""; $("#buscar-res").hidden = true; $("#buscar").blur(); a.abrir();
  }
  document.addEventListener("input", (e) => { if (e.target.id === "buscar") { selBusqueda = 0; pintarBusqueda(); } });
  document.addEventListener("keydown", (e) => {
    const inp = $("#buscar");
    if (e.key === "/" && document.activeElement !== inp && !/input|textarea/i.test(document.activeElement?.tagName || "")) { e.preventDefault(); inp.focus(); return; }
    if (document.activeElement !== inp) return;
    if (e.key === "ArrowDown") { e.preventDefault(); selBusqueda = Math.min(selBusqueda + 1, resBusqueda.length - 1); pintarBusqueda(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selBusqueda = Math.max(selBusqueda - 1, 0); pintarBusqueda(); }
    else if (e.key === "Enter") { e.preventDefault(); elegirBusqueda(selBusqueda); }
    else if (e.key === "Escape") { inp.value = ""; $("#buscar-res").hidden = true; inp.blur(); }
  });
  document.addEventListener("mousedown", (e) => {
    const li = e.target.closest("#buscar-res li[data-k]"); if (li) { e.preventDefault(); elegirBusqueda(+li.dataset.k); return; }
    if (!e.target.closest(".buscar")) $("#buscar-res").hidden = true;
  });

  // cada bloque que se arma por separado queda aislado: si falla, no tira abajo la pestaña
  movers = envolver("Qué se movió hoy", movers); sorpresasUS = envolver("la sorpresa de los datos", sorpresasUS); tablaOns = envolver("las obligaciones negociables", tablaOns);
  agenda = envolver("el calendario", agenda, () => []); bolsas = envolver("el estado de las bolsas", bolsas); eventsList = envolver("los eventos", eventsList); newsList = envolver("los titulares", newsList);
  curve = envolver("el gráfico", curve); barrasH = envolver("el gráfico", barrasH); curvaDoble = envolver("el gráfico", curvaDoble); serieTiempo = envolver("el gráfico", serieTiempo); spark = envolver("el minigráfico", spark, () => "");
  lecturaEEUU = envolver("la lectura del momento", lecturaEEUU, (h) => ({ lect: h, real: "", mvf: "" }));
  tableroRiesgo = envolver("el tablero de riesgo", tableroRiesgo, (h) => ({ ctx: h, tarjetas: h, balance: "" }));
  carryPesos = envolver("el carry en pesos", carryPesos, () => ({ rows: [], ref: null, distTecho: null }));
  fedOutlook = envolver("las probabilidades de la Fed", fedOutlook, () => null); franjaHoy = envolver("los eventos de hoy", franjaHoy, () => "");
  const VIEWS = { ons: viewOns, resumen: viewResumen, eeuu: viewEEUU, ar_macro: viewArMacro, ar_usd: viewArUSD, ar_pesos: viewArPesos, ar_acciones: viewArAcciones,
    mercados: viewMercados, empresas: viewEmpresas, calendario: viewCalendario };
  let current = "resumen";

  // horas hábiles (lunes a viernes) transcurridas desde una fecha: el fin de semana no cuenta como atraso
  function horasHabiles(iso) {
    if (!iso) return Infinity;
    let t = new Date(iso).getTime(), h = 0; const fin = Date.now();
    while (t < fin) { const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) h += 1; t += 36e5; }
    return h;
  }
  const NOMBRES = { markets: "Mercados (Yahoo)", dolares: "Dólares", ar_market: "Precios Argentina (data912)", fed_probs: "Probabilidades Fed (Kalshi)",
    cauciones: "Cauciones", news: "Noticias", us_macro: "Macro EE.UU.", fed: "Fed", treasuries: "Treasuries", ar_bcra: "BCRA", ipc: "IPC", riesgo_pais: "Riesgo país",
    emae: "EMAE", rem: "REM", sorpresas: "Sorpresa de los datos", bandas: "Bandas cambiarias", calendar_us: "Calendario EE.UU.", calendar_ar: "Calendario INDEC", calendar_intl: "Calendario internacional",
    earnings: "Balances", megacaps_info: "Capitalizaciones", lecaps_auto: "Altas de LECAP", tamar_terms: "Condiciones de bonos TAMAR", fichas_empresas: "Fichas de empresas", fichas_acciones: "Fichas de acciones argentinas", fichas_bonos: "Historia de bonos (fichas)", licitaciones_resultado: "Resultado de licitaciones", tasas_bc: "Tasas de bancos centrales", futuros_dolar: "Dólar futuro", cer_auto: "Altas de bonos CER", feriados: "Feriados" };
  function problemas() {
    const out = [];
    // un bloque que no se actualiza hace más de 2 días hábiles (48 h de lunes a viernes)
    for (const [src, lim] of [[P, 48], [D, 48]]) for (const [k, v] of Object.entries(src)) {
      if (!v || typeof v !== "object" || !("updated" in v) || k === "dolares_hist" || k === "ar_backfill" || k === "avisos") continue;
      const h = horasHabiles(v.updated);
      if (h > lim) out.push(`${NOMBRES[k] || k}: sin actualizar desde ${v.updated ? hhmm(v.updated) : "siempre"}${v.error ? ` (${v.error})` : ""}`);
    }
    if (horasHabiles(P.generated) > 48) out.unshift(`La actualización de precios no corre desde ${hhmm(P.generated)}`);
    if (horasHabiles(D.generated) > 48) out.unshift(`La actualización diaria no corre desde ${hhmm(D.generated)}`);
    return out;
  }
  // condiciones que hay que revisar o cargar (no son datos viejos): calendario que se acaba, ratio de un ADR, margen TAMAR faltante
  function revisar() {
    const out = [...(blk(D, "avisos") || [])];
    for (const a of (blk(D, "tamar_terms") || {}).faltan || []) out.push(`Bonos TAMAR · ${a}`);
    for (const k of ["fichas_acciones", "fichas_empresas", "fichas_bonos"]) for (const a of (blk(D, k) || {}).avisos || []) out.push(a);
    return out;
  }

  // Datos que no tienen sentido (un precio que salta, una tasa imposible): se muestran en el mismo aviso rojo.
  function sospechosos() {
    const out = [], a = blk(P, "ar_market") || {}, mk = blk(P, "markets") || {};
    const cot = (blk(P, "dolares") || {}).cotizaciones || [], ccl = byId(cot, "contadoconliqui").venta;
    const salto = (r, lim, nombre) => { if (r.d != null && Math.abs(r.d) > lim) out.push(`${nombre || r.ticker}: variación del día de ${fmt(r.d, 1)}%`); };
    for (const r of [...(a.soberanos || []), ...(a.bopreal || [])]) {
      salto(r, 15);
      if (r.tir != null && (r.tir < -5 || r.tir > 40)) out.push(`${r.ticker}: TIR de ${fmt(r.tir, 1)}% fuera de rango`);
    }
    for (const r of a.pesos_fija || []) {
      salto(r, 10);
      if (r.tem != null && (r.tem < 0.3 || r.tem > 8)) out.push(`${r.ticker}: TEM de ${fmt(r.tem, 2)}% fuera de rango`);
    }
    for (const r of (a.cer_tamar || []).filter((x) => x.tipo === "CER")) {
      salto(r, 10);
      if (r.tir != null && (r.tir < -20 || r.tir > 40)) out.push(`${r.ticker}: TIR real de ${fmt(r.tir, 1)}% fuera de rango`);
    }
    for (const r of [...(a.panel_lider || []), ...(a.cedears || [])]) salto(r, 25);
    for (const r of a.cedears || []) if (r.ccl && ccl && Math.abs(r.ccl / ccl - 1) > 0.1) out.push(`${r.ticker}: CCL implícito ${fmt(r.ccl, 0)} lejos del CCL ${fmt(ccl, 0)}`);
    for (const r of cot) if (r.d != null && Math.abs(r.d) > 10) out.push(`Dólar ${r.nombre}: variación del día de ${fmt(r.d, 1)}%`);
    for (const [g, arr] of Object.entries(mk)) for (const r of arr || []) salto(r, g === "cripto" ? 30 : 25, r.nombre);
    // precios que dejaron de actualizarse: último dato con más de 3 ruedas (días hábiles) de antigüedad
    const ruedas = (iso) => { let n = 0; const d = new Date(String(iso).slice(0, 10) + "T12:00:00"), hoy = new Date();
      for (d.setDate(d.getDate() + 1); d <= hoy; d.setDate(d.getDate() + 1)) if (d.getDay() % 6) n++; return n; };
    for (const arr of Object.values(mk)) for (const r of arr || []) if (r.date && ruedas(r.date) > 3) out.push(`${r.nombre}: último dato del ${dmy(r.date)} (la fuente no lo actualiza)`);
    const mu = (blk(D, "fichas_acciones") || {}).merval_usd;
    if (mu && mu.fecha && ruedas(mu.fecha) > 3) out.push(`Merval en dólares: último dato del ${dmy(mu.fecha)}`);
    for (const c of blk(P, "cauciones") || []) if (c.tna != null && (c.tna < 2 || c.tna > 150)) out.push(`Caución a ${c.plazo} días: TNA de ${fmt(c.tna, 2)}% fuera de rango`);
    const rp = blk(D, "riesgo_pais") || {};
    if (rp.d != null && Math.abs(rp.d) > 25) out.push(`Riesgo país: variación del día de ${fmt(rp.d, 1)}%`);
    return out;
  }

  // Estado de la rueda en BYMA (11 a 17 h): para saber si los precios argentinos son de hoy o del último cierre.
  function estadoRueda() {
    const ahora = new Date(), tz = "America/Argentina/Buenos_Aires";
    const hoy = ahora.toLocaleDateString("en-CA", { timeZone: tz });
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(ahora).map((x) => [x.type, x.value]));
    const fer = new Set(((blk(D, "feriados") || {}).ar || []).map((f) => f.fecha));
    const habil = (iso) => { const d = new Date(iso + "T12:00:00-03:00").getUTCDay(); return d !== 0 && d !== 6 && !fer.has(iso); };
    const ultimoHabil = (iso) => { let d = new Date(iso + "T12:00:00-03:00"); do { d = new Date(d.getTime() - 864e5); } while (!habil(d.toISOString().slice(0, 10))); return d.toISOString().slice(0, 10); };
    const mins = (+p.hour % 24) * 60 + +p.minute;
    if (!habil(hoy)) return `Hoy no hay rueda${fer.has(hoy) ? " (feriado)" : ""} · precios del cierre del ${dmy(ultimoHabil(hoy))}`;
    if (mins < 660) return `Antes de la apertura (11 h) · precios del cierre del ${dmy(ultimoHabil(hoy))}`;
    if (mins < 1020) return `Rueda en curso · precios con demora, actualizados ${hhmm(P.generated)} · "s/op" = no operó hoy`;
    return `Rueda cerrada · precios del cierre de hoy (${dmy(hoy)})`;
  }
  const rueda = () => `<div class="strip rueda"><span><b>BYMA</b> ${esc(estadoRueda())}</span></div>`;

  function render() {
    // CEDEAR que apareció solo (empresa sin CEDEAR cargado cuyo ticker ya cotiza en BYMA)
    const cAuto = (blk(P, "ar_market") || {}).cedear_auto || {};
    for (const arr of Object.values(blk(P, "markets") || {})) for (const r of arr || []) if (!r.cedear && cAuto[r.id]) r.cedear = cAuto[r.id];
    ERR_UI.length = 0;
    const est = guardarEstado();
    $("#view").innerHTML = seguro("las subpestañas", subnav) + seguro("los números clave", () => (KP[current] ? KP[current]() : "")) + seguro("la pestaña", VIEWS[current]);
    seguro("las notas", () => plegarNotas($("#view"))); seguro("los paneles plegables", () => plegarPaneles($("#view"))); seguro("el buscador", aplicarBusqueda);
    restaurarEstado(est);
    document.querySelectorAll("nav.tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.v === tabDe(current).k));
    const stale = [...Object.entries(P), ...Object.entries(D)].filter(([k, v]) => v && v.stale).map(([k]) => NOMBRES[k] || k);
    const prob = [...problemas(), ...revisar(), ...sospechosos()];
    $("#status").innerHTML = `<span>Precios ${hhmm(P.generated)}</span><span>Diario ${hhmm(D.generated)}</span>`
      + (current !== "resumen" ? "" : prob.length ? `<button class="alerta" title="${esc(prob.join("\n"))}" aria-label="Datos a revisar">! ${prob.length === 1 ? "1 dato a revisar" : `${prob.length} datos a revisar`}</button>`
        : stale.length ? `<span class="bad" title="${esc(stale.join(", "))}">${stale.length} fuente(s) sin responder en la última corrida</span>` : "");
  }

  async function load() {
    if (window.__SAMPLE__) { P = window.__SAMPLE__.prices; D = window.__SAMPLE__.daily; $("#sample").hidden = false; return render(); }
    // Los datos viven en la rama "datos" del repo (se reescribe en cada corrida). Si no responde, se usa la copia local.
    const owner = location.hostname.split(".")[0], repo = location.pathname.split("/")[1];
    RAW = owner && repo && location.hostname.endsWith("github.io") ? `https://raw.githubusercontent.com/${owner}/${repo}/datos/` : null;
    const bust = `?t=${Date.now()}`;
    // cada descarga tiene un tiempo máximo y un reintento; si falla todo, se siguen mostrando los últimos datos
    const getJ = (u, ms = 15000) => { const c = new AbortController(), tm = setTimeout(() => c.abort(), ms);
      return fetch(u, { signal: c.signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null).finally(() => clearTimeout(tm)); };
    const get = async (f) => (RAW && ((await getJ(RAW + f + bust)) || (await getJ(RAW + f + bust + "&r=1")))) || (await getJ("data/" + f + bust)) || null;
    ultimaCarga = Date.now();
    const pP = get("prices.json"), pD = get("daily.json");
    const p = await pP; if (p) P = p;
    if (!dibujado) { dibujado = true; render(); }   // primera vez: se dibuja apenas llegan los precios
    const d = await pD; if (d) D = d;
    const f = `${P.generated}|${D.generated}|${Math.floor(Date.now() / 9e5)}`;   // sin datos nuevos, solo se redibuja cada 15 min (hora, rueda abierta)
    if (f !== firma) { firma = f; render(); }
  }
  let dibujado = false, firma = "", ultimaCarga = 0;

  // ordenar tablas al hacer clic en el encabezado; el orden de las tablas de cada pestaña queda guardado
  const parseCell = (t) => { const s = t.replace(/\s.*$/, "").replace(/\./g, "").replace(",", ".").replace(/[^\d.+-]/g, ""); const n = parseFloat(s); return Number.isNaN(n) ? t : n; };
  function ordenar(table_, idx, dir) {
    const tb = table_.tBodies[0], th = table_.tHead && table_.tHead.rows[0] && table_.tHead.rows[0].cells[idx]; if (!tb || !th) return;
    table_.querySelectorAll("th").forEach((x) => { delete x.dataset.dir; });
    th.dataset.dir = dir;
    const rows = [...tb.rows].sort((a, b) => {
      const va = parseCell(a.cells[idx]?.textContent.trim() || ""), vb = parseCell(b.cells[idx]?.textContent.trim() || "");
      const r = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return dir === "asc" ? r : -r;
    });
    rows.forEach((r) => tb.appendChild(r));
  }
  let ORDEN = {};
  try { ORDEN = JSON.parse(localStorage.getItem("orden") || "{}") || {}; } catch {}
  document.addEventListener("click", (e) => {
    const th = e.target.closest("thead th"); if (!th) return;
    const table_ = th.closest("table"), idx = [...th.parentNode.children].indexOf(th);
    const dir = th.dataset.dir === "asc" ? "desc" : "asc";
    ordenar(table_, idx, dir);
    if (table_.closest("#view")) {
      ORDEN[`${current}:${[...$("#view").querySelectorAll("table")].indexOf(table_)}`] = [idx, dir];
      try { localStorage.setItem("orden", JSON.stringify(ORDEN)); } catch {}
    }
  });
  // al actualizar los datos (cada 5 minutos) se conservan la posición, las notas abiertas y el orden de las tablas
  function guardarEstado() {
    const v = $("#view"); if (!v || v.dataset.vista !== current) return null;
    return { y: window.scrollY, abiertos: [...v.querySelectorAll("details")].map((d) => d.open) };
  }
  function restaurarEstado(e) {
    const v = $("#view"); v.dataset.vista = current;
    v.querySelectorAll("table").forEach((t, i) => { const o = ORDEN[`${current}:${i}`]; if (o) seguro("el orden de la tabla", () => ordenar(t, o[0], o[1])); });
    if (!e) return;
    v.querySelectorAll("details").forEach((d, i) => { if (e.abiertos[i]) d.open = true; });
    window.scrollTo(0, e.y);
  }
  document.addEventListener("click", (e) => {
    const box = $("#ficha");
    if (!box.hidden && (e.target.closest(".cerrar") || e.target === box)) { box.hidden = true; return; }
    if (e.target.closest("a, button, .ficha-caja")) return;
    const tr = e.target.closest("[data-tk]"); if (tr) abrirFlujos(tr.dataset.tk);
    const te = e.target.closest("[data-emp]"); if (te) abrirEmpresa(te.dataset.emp);
    const ta = e.target.closest("[data-acc]"); if (ta) abrirAccion(ta.dataset.acc);
    const ti = e.target.closest("[data-ind]"); if (ti) abrirIndicador(ti.dataset.ind);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#ficha").hidden = true; });
  // atajos: 1 a 6 cambian de pestaña; ← y → cambian de subpestaña (salvo mientras se escribe en el buscador)
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /input|textarea|select/i.test(document.activeElement?.tagName || "")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!$("#ficha").hidden) return;
      const subs = tabDe(current).subs; if (subs.length < 2) return;
      const i = subs.findIndex((x) => x[0] === current), j = (i + (e.key === "ArrowRight" ? 1 : -1) + subs.length) % subs.length;
      e.preventDefault(); return ir(subs[j][0]);
    }
    const n = +e.key; if (!n || !TABS[n - 1]) return;
    const t = TABS[n - 1]; ir(t.subs.find((x) => x[0] === ultSub[t.k])?.[0] || t.subs[0][0]);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".alerta"); if (!b) return;
    const box = $("#alertas");
    if (box.hidden) {
      const viejos = problemas(), rev = revisar(), raros = sospechosos();
      box.innerHTML = (viejos.length ? `<b>Desactualizados hace más de 2 días hábiles</b><ul>${viejos.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "")
        + (rev.length ? `<b>Para revisar o completar</b><ul>${rev.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "")
        + (raros.length ? `<b>Valores que no tienen sentido</b><ul>${raros.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "")
        + `<div class="note">Se siguen mostrando los últimos datos. Los desactualizados desaparecen cuando la fuente vuelve a responder; los valores raros pueden ser un error de la fuente o un movimiento real fuerte: conviene chequearlos antes de usarlos.</div>`;
      box.hidden = false;
    }
    else box.hidden = true;
  });
  document.addEventListener("change", (e) => {
    const c = e.target.closest("input[data-colid]"); if (!c) return;
    const id = c.dataset.colid, menu = c.closest(".cols-menu");
    COLS[id] = [...menu.querySelectorAll("input[data-colk]:checked")].map((x) => x.dataset.colk);
    try { localStorage.setItem("cols", JSON.stringify(COLS)); } catch {}
    render();
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".fchip"); if (!b) return;
    const id = b.closest(".filtros").dataset.fid, f = (FILT[id] = FILT[id] || {});
    f[b.dataset.fk] = b.dataset.fv;
    try { localStorage.setItem("filt", JSON.stringify(FILT)); } catch {}
    render();
  });
  function aplicarBusqueda() {
    document.querySelectorAll("#view .fbusq").forEach((inp) => {
      const q = sinTilde(inp.value.trim()), cont = inp.closest(".filtros").parentElement;
      cont.querySelectorAll("table tbody tr[data-tk], table tbody tr[data-acc], table tbody tr[data-emp]").forEach((tr) => { tr.hidden = !!q && !sinTilde(tr.cells[0]?.textContent || "").includes(q); });
    });
  }
  document.addEventListener("input", (e) => { const i = e.target.closest(".fbusq"); if (!i) return; BUSQ[i.dataset.fid] = i.value; aplicarBusqueda(); });
  const guardarCal = () => { try { localStorage.setItem("calVista", calVista); localStorage.setItem("calImp", calImp ? "1" : "0"); } catch {} };
  document.addEventListener("click", (e) => {
    const v = e.target.closest(".cal-v"); if (v) { calVista = v.dataset.vista; guardarCal(); return render(); }
    const im = e.target.closest(".cal-imp"); if (im) { calImp = !calImp; guardarCal(); return render(); }
    const mv = e.target.closest(".cal-mov");
    if (mv) { const k = +mv.dataset.mov, a = calAncla || diaIso(Date.now());
      if (!k) calAncla = null;
      else if (calVista === "dia") calAncla = sumarDias(a, k);
      else if (calVista === "semana") calAncla = sumarDias(a, 7 * k);
      else { const d = new Date(a.slice(0, 8) + "15T12:00:00-03:00"); d.setMonth(d.getMonth() + k); calAncla = diaIso(d); }
      return render(); }
    const dd = e.target.closest("[data-dia]"); if (dd && e.target.closest("#view")) { calAncla = dd.dataset.dia; calVista = "dia"; guardarCal(); return render(); }
  });
  document.addEventListener("click", (e) => {
    const f = e.target.closest(".cal-f"); if (!f) return;
    const k = f.dataset.cat; if (calOff.has(k)) calOff.delete(k); else calOff.add(k);
    try { localStorage.setItem("calOff", JSON.stringify([...calOff])); } catch {}
    render();
  });
  document.addEventListener("click", (e) => {
    const sb = e.target.closest("nav.subtabs button"); if (sb) return ir(sb.dataset.sub);
    const di = e.target.closest("[data-ir]"); if (di && !e.target.closest("a")) return ir(di.dataset.ir);
    const b = e.target.closest("nav.tabs button"); if (!b) return;
    const t = TABS.find((x) => x.k === b.dataset.v); if (!t) return;
    ir(t.subs.find((x) => x[0] === ultSub[t.k])?.[0] || t.subs[0][0]);
  });
  window.addEventListener("hashchange", () => { const v = vistaDeHash(location.hash.slice(1)); if (v && v !== current) { current = v; render(); } });
  { const v = vistaDeHash(location.hash.slice(1)); if (v) current = v; }
  load();
  // cada 5 minutos, solo si la pestaña del navegador está a la vista; al volver a ella, si pasaron más de 5 minutos
  setInterval(() => { if (!document.hidden) load(); }, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - ultimaCarga > 5 * 60 * 1000) load(); });
})();
