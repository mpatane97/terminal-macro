"""Corrida diaria (20 h): macro de EE.UU. y Argentina, Fed, curva de Treasuries, BCRA, riesgo país,
bandas, calendario y earnings. Escribe docs/data/daily.json."""
import csv
import io
import os
import json
import re
import time
from datetime import date, datetime, timedelta

import openpyxl

from common import (DATA, HIST, changes_from_series, contexto, http_get, load_config, log, now_iso, num, pct,
                    read_json, run_blocks, today_ar, write_json)

CFG = load_config("instruments.json")
BONOS = load_config("bonos.json")
FRED_KEY = os.environ.get("FRED_API_KEY", "")
FINNHUB_KEY = os.environ.get("FINNHUB_API_KEY", "")
BCRA = "https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias"


# ---------- FRED ----------

def fred(series_id, start=None):
    if not FRED_KEY:
        raise RuntimeError("falta FRED_API_KEY")
    p = {"series_id": series_id, "api_key": FRED_KEY, "file_type": "json"}
    if start:
        p["observation_start"] = start
    js = http_get("https://api.stlouisfed.org/fred/series/observations", params=p)
    return [(o["date"], num(o["value"])) for o in js["observations"] if num(o["value"]) is not None]


def fred_next_release(series_id):
    try:
        rel = http_get("https://api.stlouisfed.org/fred/series/release",
                       params={"series_id": series_id, "api_key": FRED_KEY, "file_type": "json"})
        rid = rel["releases"][0]["id"]
        js = http_get("https://api.stlouisfed.org/fred/release/dates",
                      params={"release_id": rid, "api_key": FRED_KEY, "file_type": "json",
                              "realtime_start": today_ar().isoformat(), "include_release_dates_with_no_data": "true",
                              "sort_order": "asc", "limit": 3})
        fut = [d["date"] for d in js.get("release_dates", []) if d["date"] > today_ar().isoformat()]
        return fut[0] if fut else None
    except Exception as e:  # noqa: BLE001
        log.warning("próximo release %s: %s", series_id, e)
        return None


def _mes_o_vecinos(serie, d):
    """Valor de un mes en una serie mensual {fecha: valor}; si falta (el CPI de octubre de 2025 no se publicó por el
    cierre del gobierno de EE.UU.), el promedio geométrico del mes anterior y el siguiente."""
    k = d.isoformat()
    if serie.get(k) is not None:
        return serie[k]
    ant = (d.replace(day=1) - timedelta(days=1)).replace(day=1).isoformat()
    sig = (d.replace(day=28) + timedelta(days=4)).replace(day=1).isoformat()
    a, b = serie.get(ant), serie.get(sig)
    return (a * b) ** 0.5 if a and b else None


def _yoy(s, i):
    d = datetime.strptime(s[i][0], "%Y-%m-%d").date()
    prev = _mes_o_vecinos(dict(s), date(d.year - 1, d.month, 1))
    return pct(s[i][1], prev) if prev else None


def us_macro():
    start = (today_ar() - timedelta(days=800)).isoformat()
    out = []

    def monthly_index(sid, nombre, tema):
        s = fred(sid, start)
        last, prev = s[-1], s[-2]
        out.append({"id": sid, "tema": tema, "nombre": nombre, "periodo": last[0][:7],
                    "valor": _yoy(s, -1), "anterior": _yoy(s, -2), "unidad": "% i.a.",
                    "mensual": pct(last[1], prev[1]), "proximo": fred_next_release(sid)})

    monthly_index("CPIAUCSL", "CPI", "Inflación")
    monthly_index("PCEPILFE", "Core PCE", "Inflación")

    s = fred("PAYEMS", start)
    out.append({"id": "PAYEMS", "tema": "Empleo", "nombre": "Nóminas no agrícolas", "periodo": s[-1][0][:7],
                "valor": s[-1][1] - s[-2][1], "anterior": s[-2][1] - s[-3][1], "unidad": "miles",
                "proximo": fred_next_release("PAYEMS")})
    s = fred("UNRATE", start)
    out.append({"id": "UNRATE", "tema": "Empleo", "nombre": "Desempleo", "periodo": s[-1][0][:7],
                "valor": s[-1][1], "anterior": s[-2][1], "unidad": "%", "proximo": fred_next_release("UNRATE")})
    s = fred("A191RL1Q225SBEA", start)
    trim = f"{s[-1][0][:4]} T{(int(s[-1][0][5:7]) - 1) // 3 + 1}"
    out.append({"id": "GDP", "tema": "Actividad", "nombre": "PBI (t/t anualizado)", "periodo": trim,
                "valor": s[-1][1], "anterior": s[-2][1], "unidad": "%", "proximo": fred_next_release("A191RL1Q225SBEA")})
    out.append(_ism())
    return out, "FRED (datos BLS, BEA); ISM: comunicado de prensa"


MESES_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
            "November", "December"]


def _mes_es(mes, anio):
    return f"{anio}-{MESES_EN.index(mes) + 1:02d}" if mes in MESES_EN else f"{mes} {anio}"


def _ism():
    row = {"id": "ISM", "tema": "Actividad", "nombre": "ISM manufacturero", "unidad": "pts",
           "valor": None, "anterior": None, "periodo": None, "proximo": None}
    try:
        r = http_get("https://www.prnewswire.com/news/institute-for-supply-management/", as_json=False)
        vals = re.findall(r"Manufacturing PMI®?\s*at\s*(\d{2}(?:\.\d)?)%[;,]?\s*([A-Z][a-z]+)\s*(\d{4})", r.text)
        unicos = []
        for v in vals:  # el mismo titular aparece varias veces en la página
            if v not in unicos:
                unicos.append(v)
        if unicos:
            row["valor"], row["periodo"] = float(unicos[0][0]), _mes_es(unicos[0][1], unicos[0][2])
            if len(unicos) > 1:
                row["anterior"] = float(unicos[1][0])
    except Exception as e:  # noqa: BLE001
        log.warning("ISM: %s", e)
    return row


_MESES_EN = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                         "september", "october", "november", "december"], 1)}


def _fomc_web():
    """Fechas de decisión del FOMC (último día de cada reunión) desde el calendario oficial de la Fed."""
    html = http_get("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", as_json=False, timeout=30).text
    out = []
    partes = re.split(r"(\d{4}) FOMC Meetings", html)
    for i in range(1, len(partes) - 1, 2):
        anio, bloque = int(partes[i]), partes[i + 1]
        meses = re.findall(r'fomc-meeting__month[^>]*>\s*(?:<[^>]+>\s*)*([A-Za-z/]+)', bloque)
        dias = re.findall(r'fomc-meeting__date[^>]*>\s*(?:<[^>]+>\s*)*([\d\-–]+)', bloque)
        for mes, dd in zip(meses, dias):
            partes_d = [x for x in re.split(r"[-–]", dd) if x]
            ultimo_dia = partes_d[-1]
            # "Apr/May 30-1": si el último día es menor que el primero, la decisión cae en el segundo mes
            cruza = len(partes_d) > 1 and partes_d[-1].isdigit() and partes_d[0].isdigit() and int(partes_d[-1]) < int(partes_d[0])
            ultimo_mes = mes.split("/")[-1 if cruza else 0].lower()
            mm = next((v for k, v in _MESES_EN.items() if k.startswith(ultimo_mes[:3])), None)
            if mm and ultimo_dia.isdigit():
                out.append(date(anio, mm, int(ultimo_dia)).isoformat())
    out = sorted(set(out))
    if len(out) < 8:
        raise RuntimeError(f"calendario FOMC: sólo {len(out)} fechas leídas")
    return out


def fed():
    lo, hi = fred("DFEDTARL", (today_ar() - timedelta(days=400)).isoformat())[-1], fred("DFEDTARU", (today_ar() - timedelta(days=400)).isoformat())[-1]
    effr = None
    try:
        js = http_get("https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json")
        r = js["refRates"][0]
        effr = {"valor": num(r["percentRate"]), "fecha": r["effectiveDate"]}
    except Exception as e:  # noqa: BLE001
        log.warning("EFFR: %s", e)
    today = today_ar().isoformat()
    try:
        fechas = _fomc_web()
    except Exception as e:  # noqa: BLE001
        log.warning("calendario FOMC: %s (uso config)", e)
        fechas = []
    proximas = sorted({d for d in fechas + CFG.get("fomc_2026_2027", []) if d >= today}) if not fechas else [d for d in fechas if d >= today]
    return {"rango": [lo[1], hi[1]], "fecha_rango": hi[0], "effr": effr, "proximo_fomc": proximas[:1],
            "fomc": proximas[:4], "dot_plot": _dot_plot()}, "FRED / NY Fed / federalreserve.gov"


def _dot_plot():
    """Mediana de la tasa de fed funds del último Resumen de Proyecciones (SEP)."""
    try:
        cal = http_get("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", as_json=False).text
        fechas = sorted(set(re.findall(r"fomcprojtabl(\d{8})\.htm", cal)))
        if not fechas:
            return None
        f = fechas[-1]
        html = http_get(f"https://www.federalreserve.gov/monetarypolicy/fomcprojtabl{f}.htm", as_json=False).text
        texto = re.sub(r"<[^>]+>", " ", html)
        texto = re.sub(r"\s+", " ", texto)
        i = texto.find("Federal funds rate")
        if i < 0:
            return None
        cab = texto[:i]
        anios = []
        for y in re.findall(r"\b(20\d\d)\b", cab[cab.rfind("Median"):] if "Median" in cab else cab[-600:]):
            if y not in anios:
                anios.append(y)
        vals = re.findall(r"-?\d+\.\d", texto[i:i + 300])
        cols = anios[:len(vals) - 1] + ["Largo plazo"] if len(vals) > len(anios) else anios
        n = min(len(cols), len(vals), 5)
        return {"fecha": f"{f[:4]}-{f[4:6]}-{f[6:]}", "mediana": [{"periodo": cols[k], "tasa": float(vals[k])} for k in range(n)]}
    except Exception as e:  # noqa: BLE001
        log.warning("dot plot: %s", e)
        return None


def treasuries():
    plazos = [("3m", "DGS3MO"), ("2y", "DGS2"), ("5y", "DGS5"), ("10y", "DGS10"), ("30y", "DGS30")]
    start = (today_ar() - timedelta(days=400)).isoformat()
    rows, mes, ctx10 = [], [], None
    for lab, sid in plazos:
        s = fred(sid, start)
        last = s[-1]
        d_last = datetime.strptime(last[0], "%Y-%m-%d").date()

        def at(days):
            t = (d_last - timedelta(days=days)).isoformat()
            c = [v for d, v in s if d <= t]
            return c[-1] if c else None
        m1 = at(30)
        if lab == "10y":
            ctx10 = contexto(s)
        rows.append({"plazo": lab, "tasa": last[1], "fecha": last[0],
                     "d_pb": (last[1] - s[-2][1]) * 100, "m_pb": (last[1] - m1) * 100 if m1 else None,
                     "y_pb": (last[1] - at(365)) * 100 if at(365) else None, "hace_1m": m1})
    t = {r["plazo"]: r["tasa"] for r in rows}
    spread = (t["10y"] - t["2y"]) * 100 if t.get("10y") and t.get("2y") else None
    return {"curva": rows, "spread_10_2_pb": spread, "ctx_10y": ctx10}, "FRED (dato del Tesoro de EE.UU.), cierre diario"


# ---------- BCRA ----------

def _bcra_list():
    out, offset = [], 0
    while True:
        js = http_get(BCRA, params={"limit": 1000, "offset": offset}, timeout=30)
        res = js.get("results", [])
        out += res
        if len(res) < 1000:
            break
        offset += 1000
    return out


def _bcra_series(idv, days=400):
    d = today_ar()
    js = http_get(f"{BCRA}/{idv}", params={"desde": (d - timedelta(days=days)).isoformat(), "hasta": d.isoformat(),
                                             "limit": 3000}, timeout=30)
    det = js["results"][0]["detalle"] if js.get("results") else []
    return sorted((x["fecha"], num(x["valor"])) for x in det)


def _habiles_atras(d, n):
    """Retrocede n días hábiles de Argentina (descuenta fines de semana y feriados)."""
    import feriados
    return feriados.sumar_habiles(d, -n)


def ar_bcra():
    lst = _bcra_list()
    by_id = {v["idVariable"]: v for v in lst}

    def find(pattern):
        for v in lst:
            if re.search(pattern, v.get("descripcion", ""), re.I):
                return v["idVariable"]
        return None

    ids = {"a3500": 5, "reservas": 1, "compras": 78, "tamar": 44, "badlar": 7, "plazo_fijo": 12,
           "inflacion_m": 27, "inflacion_ia": 28, "rem_12m": 29,
           "cer": find(r"^\s*CER\b|Coeficiente de Estabilizaci"), "uva": find(r"\bUVA\b|Unidad de Valor Adquisitivo")}
    out = {}
    for k, idv in ids.items():
        v = by_id.get(idv) if idv else None
        if not v:
            out[k] = None
            continue
        out[k] = {"id": idv, "descripcion": v.get("descripcion"), "valor": num(v.get("ultValorInformado")),
                  "fecha": v.get("ultFechaInformada")}
    for k in ("a3500", "reservas"):
        if out.get(k):
            try:
                ch = changes_from_series(_bcra_series(out[k]["id"]))
                out[k].update({x: ch[x] for x in ("d", "w", "m", "y")})
            except Exception as e:  # noqa: BLE001
                log.warning("serie BCRA %s: %s", k, e)
    if out.get("cer"):
        try:
            s_cer = _bcra_series(out["cer"]["id"], days=40)
            ref = _habiles_atras(today_ar() + timedelta(days=1), 10).isoformat()
            cand = [(d, v) for d, v in s_cer if d <= ref and v is not None]
            if cand:
                out["cer_t10"] = {"fecha": cand[-1][0], "valor": cand[-1][1]}
        except Exception as e:  # noqa: BLE001
            log.warning("CER t-10: %s", e)
    if out.get("compras"):
        try:
            s = _bcra_series(78, days=60)
            mes = out["compras"]["fecha"][:7]
            out["compras"]["mes_acum"] = sum(v for d, v in s if d.startswith(mes) and v is not None)
            s_anio = _bcra_series(78, days=(today_ar() - date(today_ar().year, 1, 1)).days + 1)
            out["compras"]["anio_acum"] = sum(v for d, v in s_anio if d.startswith(str(today_ar().year)) and v is not None)
        except Exception as e:  # noqa: BLE001
            log.warning("compras BCRA: %s", e)
    return out, "API BCRA v4 (oficial)"


def _ipc_argentinadatos():
    """IPC mensual e interanual de argentinadatos (copia de INDEC; suele actualizarse antes que datos.gob.ar)."""
    m = http_get("https://api.argentinadatos.com/v1/finanzas/indices/inflacion")
    mens = {r["fecha"][:7]: num(r["valor"]) for r in m if num(r.get("valor")) is not None}
    try:
        ia = {r["fecha"][:7]: num(r["valor"]) for r in http_get("https://api.argentinadatos.com/v1/finanzas/indices/inflacionInteranual")}
    except Exception as e:  # noqa: BLE001
        log.warning("IPC interanual argentinadatos: %s", e)
        ia = {}
    return mens, ia


def ipc():
    """IPC de INDEC: datos.gob.ar (oficial) y argentinadatos; se usa la que tenga el último mes publicado.
    hist: variación mensual de los últimos 13 meses (para comparar con lo que esperaba el REM)."""
    start = (today_ar() - timedelta(days=800)).isoformat()
    base = "148.3_INIVELNAL_DICI_M_26"
    mens, ia, fuente = {}, {}, "INDEC vía datos.gob.ar (oficial)"
    try:
        js = http_get("https://apis.datos.gob.ar/series/api/series/",
                      params={"ids": f"{base}:percent_change,{base}:percent_change_a_year_ago", "start_date": start,
                              "format": "json", "limit": 1000})
        for r in js.get("data") or []:
            if r[1] is not None:
                mens[r[0][:7]] = r[1] * 100
                if r[2] is not None:
                    ia[r[0][:7]] = r[2] * 100
    except Exception as e:  # noqa: BLE001
        log.warning("IPC datos.gob.ar: %s", e)
    try:
        m2, ia2 = _ipc_argentinadatos()
        if m2 and (not mens or max(m2) > max(mens)):
            fuente = "INDEC vía argentinadatos.com (datos.gob.ar todavía sin el último mes)" if mens else "INDEC vía argentinadatos.com"
            for k in m2:
                if k > (max(mens) if mens else ""):
                    mens[k] = m2[k]
                    if k in ia2:
                        ia[k] = ia2[k]
    except Exception as e:  # noqa: BLE001
        log.warning("IPC argentinadatos: %s", e)
    meses = sorted(mens)
    if len(meses) < 2:
        raise RuntimeError("sin serie del IPC (datos.gob.ar y argentinadatos)")
    ult = meses[-1]
    inter = ia.get(ult)
    if inter is None and len(meses) >= 12:  # interanual aproximada componiendo los 12 meses
        p = 1.0
        for k in meses[-12:]:
            p *= 1 + mens[k] / 100
        inter = (p - 1) * 100
    return {"periodo": ult, "mensual": mens[ult], "interanual": inter, "mensual_anterior": mens[meses[-2]],
            "hist": [[k, round(mens[k], 2)] for k in meses[-13:]]}, fuente


def riesgo_pais():
    s = http_get("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais")
    serie = [(r["fecha"][:10], num(r["valor"])) for r in s]
    ch = changes_from_series(serie)
    ch["ctx"] = contexto(serie)
    ch["d_pb"] = None
    pts = sorted(serie)
    if len(pts) > 1:
        ch["d_pb"] = pts[-1][1] - pts[-2][1]
    return ch, "argentinadatos.com (secundaria; EMBI de JP Morgan)"


def bandas():
    url = "https://www.bcra.gob.ar/archivos/Pdfs/PublicacionesEstadisticas/serie-completa-bandas-cambiarias.xlsx"
    r = http_get(url, as_json=False, timeout=40)
    wb = openpyxl.load_workbook(io.BytesIO(r.content), data_only=True, read_only=True)
    today = today_ar()
    best, hist = None, {}
    for ws in wb.worksheets:
        for row in ws.iter_rows(values_only=True):
            dts = [c for c in row if isinstance(c, (datetime, date))]
            nums = [c for c in row if isinstance(c, (int, float)) and 100 < c < 100000]
            if dts and len(nums) >= 2:
                d = dts[0].date() if isinstance(dts[0], datetime) else dts[0]
                if d <= today:
                    hist[d.isoformat()] = [min(nums[:2]), max(nums[:2])]
                if d <= today and (best is None or d > best[0]):
                    best = (d, min(nums[:2]), max(nums[:2]))
    if not best:
        raise RuntimeError("no se encontró la fila de hoy en el Excel de bandas")
    corte = (today - timedelta(days=400)).isoformat()
    write_json(HIST / "bandas.json", {d: v for d, v in sorted(hist.items()) if d >= corte})
    return {"fecha": best[0].isoformat(), "piso": best[1], "techo": best[2]}, "BCRA (Excel de bandas, oficial)"


def dolares_hist():
    rows = http_get("https://api.argentinadatos.com/v1/cotizaciones/dolares", timeout=60)
    cutoff = (today_ar() - timedelta(days=400)).isoformat()
    h = {}
    for r in rows:
        if r.get("fecha", "") >= cutoff and num(r.get("venta")):
            h.setdefault(r["casa"], {})[r["fecha"][:10]] = num(r["venta"])
    write_json(HIST / "dolares.json", h)
    return {"casas": sorted(h)}, "argentinadatos.com"


def ar_backfill():
    """Completa la historia de precios de bonos, acciones y CEDEARs si todavía es corta.
    Fuente: serie histórica de BYMA (rápida, una por papel, en paralelo); respaldo: histórico de data912.
    Un papel sin historia en ninguna de las dos no se vuelve a pedir hasta dentro de 7 días."""
    import fichas
    from concurrent.futures import ThreadPoolExecutor
    hist = read_json(HIST / "ar_closes.json", {}) or {}
    sin = read_json(HIST / "backfill_sin_datos.json", {}) or {}
    a = CFG["argentina"]
    def usd(t):
        m = re.fullmatch(r"BPO([A-D]\d)", t)
        return f"BP{m.group(1)}D" if m else t + "D"
    pg = (read_json(HIST / "panel_general.json", {}) or {}).get("tickers", [])
    acciones = list(dict.fromkeys(a["acciones"] + a.get("panel_lider", []) + pg))
    pedidos = [("bonds", usd(t)) for t in a["soberanos_usd"] + a["bopreal"]] + \
              [("stocks", t) for t in acciones] + [("cedears", t) for t in a["cedears"]]
    hoy = today_ar()
    cutoff = (hoy - timedelta(days=400)).isoformat()
    faltan = [(k, t) for k, t in pedidos if len(hist.get(t, {})) < 200 and sin.get(t, "") < (hoy - timedelta(days=7)).isoformat()]

    def byma(t):
        try:
            filas = fichas.historia_byma(t, dias=400)
            return {d: c for d, c, _ in filas} if len(filas) >= 20 else None
        except Exception as e:  # noqa: BLE001
            log.warning("historia BYMA %s: %s", t, e)
            return None

    def d912(kind, t):
        try:
            rows = http_get(f"https://data912.com/historical/{kind}/{t}", timeout=20, retries=0)
            return {str(r.get("date", ""))[:10]: num(r["c"]) for r in rows if num(r.get("c"))} if isinstance(rows, list) else None
        except Exception as e:  # noqa: BLE001
            log.warning("historia data912 %s: %s", t, e)
            return None

    def uno(kt):
        kind, t = kt
        # bonos: primero data912 (BYMA ajusta los precios viejos por los pagos de cupón y amortización)
        serie = (d912(kind, t) or byma(t)) if kind == "bonds" else (byma(t) or d912(kind, t))
        return t, serie, None if serie else "sin historia en BYMA ni en data912"
    hechos, errores = 0, {}
    with ThreadPoolExecutor(6) as ex:
        for t, serie, err in ex.map(uno, faltan):
            if serie:
                for d, c in serie.items():
                    if d >= cutoff:
                        hist.setdefault(t, {}).setdefault(d, c)
                hechos += 1
            else:
                errores[t] = err or "sin datos"
                sin[t] = hoy.isoformat()
    write_json(HIST / "ar_closes.json", hist)
    write_json(HIST / "backfill_sin_datos.json", sin)
    return {"completados": hechos, "errores": errores, "pendientes": len(faltan)}, "BYMA (serie histórica); respaldo: data912"


def emae():
    """EMAE desestacionalizado (variación mensual) y original (variación interanual), INDEC vía datos.gob.ar.
    Si el pedido conjunto vuelve vacío, se piden las dos series por separado."""
    url = "https://apis.datos.gob.ar/series/api/series/"
    desde = (today_ar() - timedelta(days=500)).isoformat()
    def pedir(ids):
        js = http_get(url, params={"ids": ids, "start_date": desde, "format": "json", "limit": 1000})
        return js.get("data") or [], js
    data, js = pedir("143.3_NO_PR_2004_A_31:percent_change,143.3_NO_PR_2004_A_21:percent_change_a_year_ago")
    rows = [r for r in data if r[1] is not None]
    if len(rows) < 2:
        m, js = pedir("143.3_NO_PR_2004_A_31:percent_change")
        a, _ = pedir("143.3_NO_PR_2004_A_21:percent_change_a_year_ago")
        ia = {r[0]: r[1] for r in a}
        rows = [[r[0], r[1], ia.get(r[0])] for r in m if r[1] is not None]
    if len(rows) < 2:
        raise RuntimeError(f"datos.gob.ar devolvió la serie del EMAE vacía: {str(js)[:150]}")
    last, prev = rows[-1], rows[-2]
    ia = last[2] * 100 if last[2] is not None else None
    fuente = "INDEC vía datos.gob.ar (oficial)"
    if ia is None:  # la serie original no respondió: interanual con la serie desestacionalizada (aproximado)
        try:
            niv = {r[0]: r[1] for r in pedir("143.3_NO_PR_2004_A_31")[0] if r[1] is not None}
            y, mth = int(last[0][:4]), last[0][5:7]
            hace = niv.get(f"{y - 1}-{mth}-01")
            if hace and niv.get(last[0]):
                ia = (niv[last[0]] / hace - 1) * 100
                fuente += "; interanual sobre la serie desestacionalizada"
        except Exception as e:  # noqa: BLE001
            log.warning("EMAE interanual: %s", e)
    return {"periodo": last[0][:7], "mensual_desest": last[1] * 100, "interanual": ia,
            "mensual_anterior": prev[1] * 100}, fuente


def rem():
    rows = http_get("https://api.argentinadatos.com/v1/finanzas/rem/ultimo")
    rows = [r for r in rows if r.get("muestra", "todos") == "todos"]
    ipc = [r for r in rows if str(r.get("indicador", "")).startswith("Precios minoristas (IPC nivel general")]
    mens = sorted((r for r in ipc if r.get("periodoTipo") == "mensual"), key=lambda r: r.get("periodoDesde") or "")
    hoy = today_ar().isoformat()[:7]
    mens = [r for r in mens if (r.get("periodoDesde") or "")[:7] >= hoy][:6] or mens[-6:]
    p12 = next((r for r in ipc if r.get("periodoTipo") == "proximos_12_meses"), None)
    anual = [r for r in ipc if r.get("periodoTipo") == "anual"]

    def serie(nombre):
        rs = [r for r in rows if r.get("indicador") == nombre and r.get("periodoTipo") == "mensual"]
        rs.sort(key=lambda r: r.get("periodoDesde") or "")
        return [{"mes": (r.get("periodoDesde") or "")[:7], "mediana": num(r.get("mediana"))} for r in rs
                if (r.get("periodoDesde") or "")[:7] >= hoy][:4]
    return {"informe": rows[0].get("informe") if rows else None,
            "ipc_mensual": [{"mes": (r.get("periodoDesde") or "")[:7], "mediana": num(r.get("mediana"))} for r in mens],
            "ipc_12m": num(p12.get("mediana")) if p12 else None,
            "ipc_anual": [{"anio": r.get("periodo"), "mediana": num(r.get("mediana"))} for r in anual],
            "tipo_cambio": serie("Tipo de cambio nominal"), "tamar": serie("Tasa de interés (TAMAR)")}, \
        "REM del BCRA vía argentinadatos.com"


# Datos de EE.UU. cuyo consenso se guarda (título de Forex Factory → serie FRED, cálculo, decimales, nombre, tipo)
SORPRESA_US = {
    "CPI m/m": ("CPIAUCSL", "mm", 1, "CPI mensual", "inflacion"),
    "Core CPI m/m": ("CPILFESL", "mm", 1, "CPI núcleo mensual", "inflacion"),
    "CPI y/y": ("CPIAUCSL", "yy", 1, "CPI interanual", "inflacion"),
    "Core CPI y/y": ("CPILFESL", "yy", 1, "CPI núcleo interanual", "inflacion"),
    "Core PCE Price Index m/m": ("PCEPILFE", "mm", 1, "PCE núcleo mensual", "inflacion"),
    "PPI m/m": ("PPIFIS", "mm", 1, "Precios mayoristas (PPI) mensual", "inflacion"),
    "Non-Farm Employment Change": ("PAYEMS", "dif", 0, "Nóminas no agrícolas (miles)", "actividad"),
    "Unemployment Rate": ("UNRATE", "nivel", 1, "Desempleo", "desempleo"),
    "Retail Sales m/m": ("RSAFS", "mm", 1, "Ventas minoristas mensual", "actividad"),
    "Core Retail Sales m/m": ("RSFSXMV", "mm", 1, "Ventas minoristas sin autos mensual", "actividad"),
}


def _num_ff(txt):
    """'0.3%' → 0.3; '199K' → 199; '-1.2%' → -1.2."""
    m = re.search(r"-?\d+(?:\.\d+)?", str(txt or "").replace(",", ""))
    return float(m.group()) if m else None


def _sorpresas_us():
    hist_f = HIST / "consenso_us.json"
    cons = read_json(hist_f, {}) or {}
    try:  # se guarda el consenso de la semana; Forex Factory no publica el dato real
        for r in _ff_semana():
            if r.get("country") == "USD" and r.get("title") in SORPRESA_US and _num_ff(r.get("forecast")) is not None:
                cons[f"{r['title']}|{r['date'][:10]}"] = {"esperado": _num_ff(r["forecast"]), "texto": r["forecast"], "fecha": r["date"]}
    except Exception as e:  # noqa: BLE001
        log.warning("consenso Forex Factory: %s", e)
    corte = (today_ar() - timedelta(days=550)).isoformat()
    cons = {k: v for k, v in cons.items() if k.split("|")[1] >= corte}
    write_json(hist_f, cons)
    hoy, series, out = today_ar().isoformat(), {}, []
    for k, c in sorted(cons.items(), key=lambda kv: kv[0].split("|")[1], reverse=True):
        titulo, dia = k.split("|")
        sid, calc, dec, nombre, tipo = SORPRESA_US[titulo]
        fila = {"evento": titulo, "nombre": nombre, "tipo": tipo, "fecha": c["fecha"], "esperado": c["esperado"], "dec": dec}
        d = date.fromisoformat(dia)
        per = (d.replace(day=1) - timedelta(days=1)).replace(day=1)   # el dato publicado es del mes anterior
        fila["periodo"] = per.isoformat()[:7]
        if dia <= hoy:
            if sid not in series:
                try:
                    series[sid] = dict(fred(sid, (today_ar() - timedelta(days=800)).isoformat()))
                except Exception as e:  # noqa: BLE001
                    log.warning("FRED %s: %s", sid, e)
                    series[sid] = {}
            s = series[sid]
            v = s.get(per.isoformat())
            ant = s.get((per - timedelta(days=1)).replace(day=1).isoformat())
            ant12 = _mes_o_vecinos(s, per.replace(year=per.year - 1))
            real = None
            if v is not None:
                if calc == "nivel":
                    real = v
                elif calc == "dif" and ant is not None:
                    real = v - ant
                elif calc == "mm" and ant:
                    real = (v / ant - 1) * 100
                elif calc == "yy" and ant12:
                    real = (v / ant12 - 1) * 100
            if real is not None:
                real = round(real, dec)
                fila.update(real=real, sorpresa=round(real - c["esperado"], max(dec, 1)))
        out.append(fila)
    return out[:16]


def _sorpresas_ar():
    """IPC publicado contra la mediana del REM del BCRA. Para cada mes se guarda lo que esperaba la última
    encuesta hecha antes de conocerse el dato (el REM de un mes incluye la estimación de ese mismo mes)."""
    hist_f = HIST / "rem_ipc.json"
    esp = read_json(hist_f, {}) or {}
    try:
        rows = http_get("https://api.argentinadatos.com/v1/finanzas/rem/ultimo")
        rows = [r for r in rows if r.get("muestra", "todos") == "todos"]
        inf = str(rows[0].get("informe") or "")[:7] if rows else ""
        for r in rows:
            mes = (r.get("periodoDesde") or "")[:7]
            if (str(r.get("indicador", "")).startswith("Precios minoristas (IPC nivel general") and r.get("periodoTipo") == "mensual"
                    and inf and mes >= inf and num(r.get("mediana")) is not None
                    and (mes not in esp or esp[mes]["informe"] <= inf)):
                esp[mes] = {"mediana": num(r["mediana"]), "informe": inf}
    except Exception as e:  # noqa: BLE001
        log.warning("REM para sorpresas: %s", e)
    write_json(hist_f, dict(sorted(esp.items())[-36:]))
    ip, _ = ipc()
    real = dict(ip.get("hist") or [])
    filas = [{"mes": m, "rem": esp[m]["mediana"], "informe": esp[m]["informe"], "real": round(real[m], 1),
              "sorpresa": round(round(real[m], 1) - esp[m]["mediana"], 1)} for m in sorted(real) if m in esp]
    prox = next(({"mes": m, "rem": esp[m]["mediana"], "informe": esp[m]["informe"]} for m in sorted(esp) if m > ip["periodo"]), None)
    return {"ipc": filas[-12:], "proximo": prox}


def sorpresas():
    """Sorpresa de los datos: lo publicado contra lo esperado (IPC vs REM; datos de EE.UU. vs consenso).
    Los mercados reaccionan a la diferencia, no al dato en sí."""
    out = {}
    try:
        out["ar"] = _sorpresas_ar()
    except Exception as e:  # noqa: BLE001
        log.warning("sorpresas AR: %s", e)
    try:
        out["us"] = _sorpresas_us()
    except Exception as e:  # noqa: BLE001
        log.warning("sorpresas EE.UU.: %s", e)
    if not out:
        raise RuntimeError("sin datos de sorpresas")
    return out, "IPC: INDEC; esperado: REM del BCRA (argentinadatos). EE.UU.: consenso de Forex Factory; dato: FRED"


def us_senales():
    """Regla de Sahm: promedio móvil de 3 meses del desempleo menos su mínimo de los 12 meses previos."""
    s_ = fred("UNRATE", (today_ar() - timedelta(days=800)).isoformat())
    v = [x for _, x in s_]
    m3 = [sum(v[i - 2:i + 1]) / 3 for i in range(2, len(v))]
    sahm = m3[-1] - min(m3[-13:-1]) if len(m3) >= 13 else None
    return {"sahm": sahm, "desempleo_min12": min(v[-13:-1]) if len(v) >= 13 else None}, "FRED (BLS); cálculo propio"


def megacaps_info():
    """Capitalización de mercado (USD) de las empresas grandes, una vez por día."""
    import yfinance as yf
    tasas = {"SAR": 1 / 3.75}
    out = {}
    from concurrent.futures import ThreadPoolExecutor

    def una(it):
        try:
            fi = yf.Ticker(it["yahoo"]).fast_info
            cap = getattr(fi, "market_cap", None)
            cur = (getattr(fi, "currency", None) or "USD").upper()
            if cap:
                return it["id"], (cap * tasas.get(cur, 1.0) / 1e9 if cur in tasas or cur == "USD" else None)
        except Exception as e:  # noqa: BLE001
            log.warning("market cap %s: %s", it["id"], e)
        return it["id"], None

    items = [it for g in ("megacaps_eeuu", "megacaps_global", "empresas_seleccion") for it in CFG["mercados"].get(g, [])]
    with ThreadPoolExecutor(max_workers=8) as ex:
        for k, v in ex.map(una, items):
            if v is not None:
                out[k] = v
    if not out:
        raise RuntimeError("sin capitalizaciones")
    return out, "Yahoo Finance (yfinance), miles de millones de USD"


_FF_LOCK = __import__("threading").Lock()
_FF = {}


def _ff_semana():
    """Calendario de la semana de Forex Factory, pedido una sola vez por corrida: lo usan tres bloques en
    paralelo y el sitio limita los pedidos repetidos (responde 429)."""
    with _FF_LOCK:
        if "rows" not in _FF:
            _FF["rows"] = http_get("https://nfs.faireconomy.media/ff_calendar_thisweek.json", retries=3)
        return _FF["rows"]


def calendar_intl():
    try:
        rows = _ff_semana()
    except Exception as e:  # noqa: BLE001  sin Forex Factory igual salen bancos centrales y eventos especiales
        log.warning("Forex Factory: %s", e)
        rows = []
    nombres = {"EUR": "Eurozona", "GBP": "Reino Unido", "JPY": "Japón", "CNY": "China"}
    datos = [{"fecha": r.get("date"), "pais": nombres[r["country"]], "evento": r.get("title"),
              "esperado": r.get("forecast") or None, "previo": r.get("previous") or None}
             for r in rows if r.get("country") in nombres and r.get("impact") == "High"
             and not re.search(r"speaks|speech|testifies|remarks", r.get("title", ""), re.I)]
    hoy = today_ar().isoformat()
    bancos = [{"fecha": f, "hora": v.get("hora"), "banco": k}
              for k, v in CFG.get("bancos_centrales", {}).items() if not k.startswith("_") for f in v["fechas"] if f >= hoy]
    bancos.sort(key=lambda r: r["fecha"])
    # eventos especiales cargados a mano (elecciones, etc.): config/eventos.json
    try:
        esp = load_config("eventos.json").get("eventos") or []
    except Exception as e:  # noqa: BLE001
        log.warning("config/eventos.json: %s", e)
        esp = []
    esp = sorted((e for e in esp if e.get("fecha", "") >= hoy), key=lambda e: e["fecha"])
    return {"datos_semana": datos, "bancos": bancos, "especiales": esp}, "Forex Factory (datos), bancos centrales (fechas oficiales) y eventos cargados a mano"


# ---------- Calendario y earnings ----------

def calendar_us():
    rows = _ff_semana()
    out = [{"fecha": r.get("date"), "evento": r.get("title"), "impacto": r.get("impact"),
            "esperado": r.get("forecast") or None, "previo": r.get("previous") or None}
           for r in rows if r.get("country") == "USD" and r.get("impact") in ("High", "Medium")
           and not re.search(r"speaks|speech|testifies|remarks", r.get("title", ""), re.I)]
    return out, "Forex Factory (secundaria)"


def _vto_futuro(simbolo):
    """DLR102026 vence el último día hábil de octubre de 2026."""
    import feriados
    m = re.fullmatch(r"DLR(\d{2})(\d{4})", simbolo)
    if not m:
        return None
    mes, anio = int(m.group(1)), int(m.group(2))
    d = (date(anio + (mes == 12), mes % 12 + 1, 1) - timedelta(days=1))
    while not feriados.es_habil(d):
        d -= timedelta(days=1)
    return d


def futuros_dolar():
    """Dólar futuro de A3 (ex Matba-Rofex): precios de cierre oficiales y tasas implícitas contra el mayorista."""
    hoy = today_ar()
    filas = []
    try:
        js = http_get("https://apicem.matbarofex.com.ar/api/v2/closing-prices",
                      params={"product": "DLR", "segment": "Monedas", "type": "FUT", "excludeEmptyVol": "false",
                              "from": (hoy - timedelta(days=10)).isoformat(), "to": hoy.isoformat(),
                              "page": 1, "pageSize": 500, "sortDir": "ASC"}, timeout=30)
        ultimo = {}
        for r in js.get("data", []):
            sym = r.get("symbol", "")
            if re.fullmatch(r"DLR\d{6}", sym) and (r.get("settlement") or r.get("close")):
                if sym not in ultimo or r["dateTime"] > ultimo[sym]["dateTime"]:
                    ultimo[sym] = r
        filas = [{"especie": k, "precio": num(v.get("settlement") or v.get("close")), "fecha": v["dateTime"][:10],
                  "vol": v.get("volume"), "interes_abierto": num(v.get("openInterest")), "var": num(v.get("changePercent"))}
                 for k, v in ultimo.items()]
        fuente = "A3 Mercados (cierres oficiales)"
    except Exception as e:  # noqa: BLE001
        log.warning("futuros A3: %s", e)
    if not filas:
        raise RuntimeError("A3 no devolvió contratos de dólar futuro")
    # dólar base: mayorista A3500 (último dato del BCRA)
    try:
        spot = _bcra_series(5, days=10)[-1][1]
    except Exception:  # noqa: BLE001
        spot = None
    out = []
    for f in filas:
        vto = _vto_futuro(f["especie"])
        if not vto or vto < hoy:
            continue
        dias = (vto - hoy).days
        f.update({"vto": vto.isoformat(), "dias": dias})
        if spot and f["precio"] and dias > 0:
            r = f["precio"] / spot
            f.update({"tasa_efectiva": (r - 1) * 100, "tna": (r - 1) * 365 / dias * 100, "tea": (r ** (365 / dias) - 1) * 100,
                      "tem": (r ** (30 / dias) - 1) * 100})
        out.append(f)
    out.sort(key=lambda x: x["vto"])
    return {"spot": spot, "contratos": out[:14]}, fuente


_MESES_ES = {"ene": 1, "feb": 2, "mar": 3, "abr": 4, "may": 5, "jun": 6, "jul": 7, "ago": 8, "sep": 9, "set": 9, "oct": 10, "nov": 11, "dic": 12}


def _fechas_texto(txt, anio):
    """Todas las fechas de un texto, en orden: 28/10/2026, 28/10/26, 28/10, 28-oct, 28 de octubre (de 2026)."""
    out = []
    patron = r"(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?|(\d{1,2})[-\s](?:de\s+)?([a-záéíóú]{3,10})\.?(?:[-\s](?:de\s+)?(\d{4}))?"
    for m in re.finditer(patron, txt, re.I):
        try:
            if m.group(1):
                y = int(m.group(3)) if m.group(3) else anio
                out.append(date(y + 2000 if y < 100 else y, int(m.group(2)), int(m.group(1))))
            else:
                mm = _MESES_ES.get(m.group(5)[:3].lower())
                if mm:
                    out.append(date(int(m.group(6)) if m.group(6) else anio, mm, int(m.group(4))))
        except ValueError:
            pass
    return out


_MESES_NOM = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]


def _color(c):
    if c is None:
        return None
    if isinstance(c, (int, float)):
        c = (c, c, c)
    c = tuple(round(float(x), 2) for x in c)
    if len(c) == 4:  # CMYK -> RGB aproximado
        k = c[3]
        c = tuple(round((1 - x) * (1 - k), 2) for x in c[:3])
    return c


def _lic_desde_pdf(contenido, anio):
    """El cronograma es un calendario anual: cada día de llamado, licitación y liquidación está pintado de un
    color, explicado en la leyenda de arriba ("Llamado", "Licitación", "Liquidación"). Se lee el color de fondo
    detrás de cada número de día."""
    import io
    import pdfplumber
    eventos = {"llamado": [], "licitacion": [], "liquidacion": []}
    with pdfplumber.open(io.BytesIO(contenido)) as pdf:
        leyenda = {}
        for page in pdf.pages:
            words = page.extract_words(extra_attrs=["non_stroking_color"])
            rects = [r for r in page.rects if r.get("fill")] + [c for c in getattr(page, "curves", []) if c.get("fill")]
            def fondo(w):
                cx, cy = (w["x0"] + w["x1"]) / 2, (w["top"] + w["bottom"]) / 2
                cands = [r for r in rects if r["x0"] - 1 <= cx <= r["x1"] + 1 and r["top"] - 1 <= cy <= r["bottom"] + 1
                         and (r["x1"] - r["x0"]) < 60 and (r["bottom"] - r["top"]) < 40]
                cands.sort(key=lambda r: (r["x1"] - r["x0"]) * (r["bottom"] - r["top"]))
                return _color(cands[0].get("non_stroking_color")) if cands else None
            # leyenda: el cuadradito de color a la izquierda de cada palabra
            for w in words:
                clave = {"llamado": "llamado", "licitación": "licitacion", "licitacion": "licitacion", "liquidación": "liquidacion", "liquidacion": "liquidacion"}.get(w["text"].lower())
                if clave and clave not in leyenda:
                    cy = (w["top"] + w["bottom"]) / 2
                    cerca = [r for r in rects if r["x1"] <= w["x0"] + 2 and w["x0"] - r["x1"] < 40 and r["top"] - 3 <= cy <= r["bottom"] + 3]
                    if cerca:
                        leyenda[clave] = _color(max(cerca, key=lambda r: r["x1"]).get("non_stroking_color"))
                    else:
                        leyenda[clave] = _color(w.get("non_stroking_color"))
            # meses: encabezados con su posición; cada número de día pertenece al encabezado más cercano por arriba en su columna
            meses = [(w, _MESES_NOM.index(w["text"].lower()) + 1) for w in words if w["text"].lower() in _MESES_NOM]
            for w in words:
                if not re.fullmatch(r"\d{1,2}", w["text"]):
                    continue
                arriba = [(m, n) for m, n in meses if m["top"] < w["top"] and abs((m["x0"] + m["x1"]) / 2 - (w["x0"] + w["x1"]) / 2) < page.width / 4]
                if not arriba:
                    continue
                mes = max(arriba, key=lambda x: x[0]["top"])[1]
                col = fondo(w) or _color(w.get("non_stroking_color"))
                for clave, c in leyenda.items():
                    if c and col and all(abs(a - b) < 0.06 for a, b in zip(c, col)):
                        try:
                            eventos[clave].append(date(anio, mes, int(w["text"])))
                        except ValueError:
                            pass
    return eventos, leyenda


def _licitaciones():
    """Fechas de licitación del Tesoro, del cronograma anual (PDF) de la Secretaría de Finanzas."""
    from urllib.parse import urljoin
    hoy = today_ar()
    ev = []
    for anio in (hoy.year, hoy.year + 1):
        url = f"https://www.argentina.gob.ar/economia/finanzas/licitaciones-de-letras-y-bonos-del-tesoro/cronograma-{anio}"
        try:
            html = http_get(url, as_json=False, timeout=30).text
        except Exception as e:  # noqa: BLE001
            log.warning("cronograma licitaciones %s: %s", anio, e)
            continue
        for pdf in dict.fromkeys(re.findall(r'href="([^"]+\.pdf)"', html, re.I)):
            try:
                contenido = http_get(urljoin(url, pdf), as_json=False, timeout=30).content
                (HIST / f"licitaciones_{anio}.pdf").write_bytes(contenido)  # copia para revisar el formato
                fechas, leyenda = _lic_desde_pdf(contenido, anio)
                log.info("cronograma %s: leyenda %s, %s", anio, leyenda, {k: len(v) for k, v in fechas.items()})
            except Exception as e:  # noqa: BLE001
                log.warning("cronograma PDF %s: %s", pdf, e)
                continue
            liqs = sorted(set(fechas["liquidacion"]))
            for lic in sorted(set(fechas["licitacion"])):
                liq = next((d for d in liqs if 0 <= (d - lic).days <= 7), None)
                if lic >= hoy:
                    ev.append({"fecha": lic.isoformat(), "hora": "15:00", "tipo": "licitacion",
                               "evento": "Licitación del Tesoro" + (f" (liquida {liq.strftime('%d/%m')})" if liq else "")})
            if fechas["licitacion"]:
                break
    vistos = set()
    return [e for e in sorted(ev, key=lambda x: x["fecha"]) if not (e["fecha"] in vistos or vistos.add(e["fecha"]))]


def _pagos_deuda():
    """Pagos de bonos soberanos y BOPREAL (de los flujos cargados) y vencimientos de letras y bonos en pesos."""
    import bonds
    hoy = today_ar()
    lim = hoy + timedelta(days=200)
    ev = {}
    import feriados
    for nombre, fam in BONOS.get("familias", {}).items():
        for d, c, a in bonds.build_flows(fam):
            # sólo los pagos grandes: los cupones mensuales chicos (AO27, AO28…) sin amortización no se muestran
            if hoy <= d <= lim and (a > 0 or not fam.get("fin_de_mes")):
                while not feriados.es_habil(d):
                    d += timedelta(days=1)
                k = ev.setdefault(d.isoformat(), {"tks": set(), "amort": False})
                k["tks"].update(fam["tickers"]); k["amort"] |= a > 0
    out = []
    for f, k in sorted(ev.items()):
        out.append({"fecha": f, "hora": None, "tipo": "pago",
                    "evento": f"Pago de bonos en dólares ({'cupón y amortización' if k['amort'] else 'cupón'}): {', '.join(sorted(k['tks']))}"})
    prices = read_json(DATA / "prices.json", {}) or {}
    arm = ((prices.get("ar_market") or {}).get("data")) or {}
    venc = {}
    for r in (arm.get("pesos_fija") or []) + (arm.get("dolar_linked") or []) + [x for x in (arm.get("cer_tamar") or []) if x.get("vto")]:
        v = r.get("vto")
        if v and hoy.isoformat() <= v <= lim.isoformat():
            venc.setdefault(v, []).append(r["ticker"])
    for v, tks in sorted(venc.items()):
        out.append({"fecha": v, "hora": None, "evento": f"Vencimiento en pesos: {', '.join(tks)}", "tipo": "pago"})
    return sorted(out, key=lambda e: e["fecha"])


def calendar_ar():
    """Calendario del INDEC leído de sus PDF semestrales. Lo cargado a mano en config/calendario_ar.json
    (licitaciones u otros eventos) se suma; si el PDF no responde, queda sólo eso."""
    import indec
    hoy = today_ar().isoformat()
    auto, leidos = indec.calendario()
    manual = [e for e in load_config("calendario_ar.json").get("eventos", []) if e["fecha"] >= hoy]
    tipo = lambda e: e["evento"].split(" ")[0].upper()  # noqa: E731
    claves = {(e["fecha"], tipo(e)) for e in auto}
    eventos = sorted(auto + [e for e in manual if (e["fecha"], tipo(e)) not in claves], key=lambda e: e["fecha"])
    if not eventos:
        raise RuntimeError("sin eventos futuros del INDEC")
    for e in eventos:
        e.setdefault("tipo", "indec")
    try:
        lic = _licitaciones()
    except Exception as e:  # noqa: BLE001
        log.warning("licitaciones: %s", e)
        lic = []
    try:
        pagos = _pagos_deuda()
    except Exception as e:  # noqa: BLE001
        log.warning("pagos de deuda: %s", e)
        pagos = []
    eventos = sorted(eventos + lic + pagos, key=lambda e: e["fecha"])
    fuente = "INDEC, calendario de difusión (PDF)" if auto else "INDEC (carga manual; el PDF no respondió)"
    fuente += f" · Finanzas, cronograma de licitaciones ({len(lic)})" + " · pagos: flujos propios"
    return eventos, fuente + (f" · {'; '.join(leidos)}" if leidos else "")


def earnings():
    if not FINNHUB_KEY:
        raise RuntimeError("falta FINNHUB_API_KEY")
    d = today_ar()
    nombres = _empresas_calendario()
    universe = set(nombres)
    # Finnhub recorta los pedidos por rango: se consulta empresa por empresa. Límite: 60 por minuto y 30 por
    # segundo; con menos de 50 empresas se piden en paralelo sin esperar (antes, 1 por segundo: ~45 s).
    from concurrent.futures import ThreadPoolExecutor
    pausa = 0 if len(universe) <= 50 else 1.1

    def una(sym):
        for intento in range(2):
            try:
                r = http_get("https://finnhub.io/api/v1/calendar/earnings",   # desde 2 semanas atrás: los recientes traen el EPS real
                             params={"symbol": sym, "from": (d - timedelta(days=14)).isoformat(), "to": (d + timedelta(days=90)).isoformat(),
                                     "token": FINNHUB_KEY}, retries=0).get("earningsCalendar", [])
                time.sleep(pausa)
                return r
            except Exception as e:  # noqa: BLE001
                if intento:
                    log.warning("earnings %s: %s", sym, e)
                time.sleep(3)  # probablemente el límite por segundo: se espera y se reintenta una vez
        return []
    filas = []
    with ThreadPoolExecutor(max_workers=4 if not pausa else 1) as ex:
        for r in ex.map(una, sorted(universe)):
            filas += r
    js = {"earningsCalendar": filas}
    out = [{"fecha": r["date"], "ticker": r["symbol"], "hora": {"bmo": "antes de apertura", "amc": "después del cierre"}.get(r.get("hour"), r.get("hour")),
            "eps_estimado": r.get("epsEstimate"), "eps_real": r.get("epsActual"), "nombre": nombres.get(r.get("symbol")),
            "grupo": "ADR argentino" if r.get("symbol") in CFG.get("calendario_adrs", []) else None,
            "importante": r.get("symbol") in set(CFG.get("calendario_importantes", [])) | set(CFG.get("calendario_adrs", []))}
           for r in js.get("earningsCalendar", []) if r.get("symbol") in universe]
    vistos, unicos = set(), []
    for r in out:   # Finnhub puede repetir una misma fila
        if (r["ticker"], r["fecha"]) not in vistos:
            vistos.add((r["ticker"], r["fecha"])); unicos.append(r)
    unicos.sort(key=lambda r: r["fecha"])
    return unicos, "Finnhub (secundaria)"


def _empresas_calendario():
    """Empresas del calendario de balances y dividendos: megacaps, tu selección y algunos ADRs argentinos.
    {ticker: nombre}"""
    out = {}
    for g in ("megacaps_eeuu", "megacaps_global", "empresas_seleccion"):
        for it in CFG["mercados"].get(g, []):
            out[it["id"]] = it.get("nombre") or it["id"]
    nom_adr = {it["id"]: it.get("nombre") for it in CFG["mercados"].get("adrs", [])}
    for t in CFG.get("calendario_adrs", []):
        out[t] = nom_adr.get(t) or t
    return out


def dividendos():
    """Próximos dividendos (y los de las últimas 2 semanas) de las empresas del calendario, desde Yahoo:
    fecha de corte (ex-dividendo), fecha de pago, monto (el último pagado, que es la referencia habitual) y rendimiento anual."""
    import yfinance as yf
    from concurrent.futures import ThreadPoolExecutor
    hoy = today_ar()
    yahoo = {}
    for g in ("megacaps_eeuu", "megacaps_global", "empresas_seleccion", "adrs"):
        for it in CFG["mercados"].get(g, []):
            yahoo[it["id"]] = it.get("yahoo") or it["id"]
    nombres = _empresas_calendario()

    def fecha(v):
        if v is None:
            return None
        if isinstance(v, (list, tuple)):
            v = v[0] if v else None
        try:
            return v.date() if hasattr(v, "date") and callable(v.date) else date.fromisoformat(str(v)[:10])
        except Exception:  # noqa: BLE001
            return None

    def una(t):
        tk = yf.Ticker(yahoo.get(t, t))
        cal = tk.calendar or {}
        ex = fecha(cal.get("Ex-Dividend Date"))
        if not ex or not (hoy - timedelta(days=14) <= ex <= hoy + timedelta(days=75)):
            return None
        div = tk.dividends
        ult, anual = None, None
        if div is not None and len(div):
            ult = float(div.iloc[-1])
            desde = div.index[-1] - timedelta(days=365)
            anual = float(div[div.index > desde].sum())
        try:
            precio = float(tk.fast_info.last_price)
        except Exception:  # noqa: BLE001
            precio = None
        fp = fecha(cal.get("Dividend Date"))
        return {"ticker": t, "nombre": nombres.get(t), "fecha_corte": ex.isoformat(), "fecha_pago": fp.isoformat() if fp else None, "monto": ult,
                "rendimiento": anual / precio * 100 if anual and precio else None,
                "grupo": "ADR argentino" if t in CFG.get("calendario_adrs", []) else None,
                "importante": t in set(CFG.get("calendario_importantes", [])) | set(CFG.get("calendario_adrs", []))}

    def segura(t):
        try:
            return una(t)
        except Exception as e:  # noqa: BLE001
            log.warning("dividendos %s: %s", t, e)
            return None
    with ThreadPoolExecutor(6) as ex:
        out = [r for r in ex.map(segura, sorted(nombres)) if r]
    out.sort(key=lambda r: r["fecha_corte"])
    return out, "Yahoo Finance (yfinance)"


def feriados_block():
    import feriados
    f = feriados.actualizar()
    hoy = today_ar().isoformat()
    return {k: [r for r in v if r["fecha"] >= hoy][:40] for k, v in f.items()}, "argentinadatos (Argentina); librería holidays (bolsas del exterior)"


def cer_auto():
    """Altas automáticas de bonos y letras CER cero cupón (TZX…, X…)."""
    import lecaps
    tickers = _tickers_d912()
    if not tickers:
        raise RuntimeError("data912 no devolvió tickers")
    lst = _bcra_list()
    idv = next((v["idVariable"] for v in lst if re.search(r"^\s*CER\b|Coeficiente de Estabilizaci", v.get("descripcion", ""), re.I)), None)
    if not idv:
        raise RuntimeError("no se encontró la serie CER en el BCRA")

    def cer_en(fecha):
        d = date.fromisoformat(fecha)
        js = http_get(f"{BCRA}/{idv}", params={"desde": (d - timedelta(days=10)).isoformat(), "hasta": d.isoformat(), "limit": 100}, timeout=30)
        det = sorted((x["fecha"], num(x["valor"])) for x in (js["results"][0]["detalle"] if js.get("results") else []))
        cand = [v for f, v in det if f <= fecha and v]
        return cand[-1] if cand else None

    manuales = {t: f["cer_inicial"] for t, f in BONOS.get("cer", {}).items()}
    vtos = {t: (f.get("amortizacion") or {}).get("primera") for t, f in BONOS.get("cer", {}).items() if (f.get("amortizacion") or {}).get("primera")}
    terms, resumen = lecaps.actualizar_cer(tickers, manuales, cer_en, vtos)
    resumen["automaticos"] = sorted(t for t, e in terms.items() if e.get("cer_inicial") and t not in manuales)
    return resumen, "BYMA ficha técnica + CER del BCRA"


def avisos():
    """Datos que dependen de calendarios y están por quedarse sin fechas futuras."""
    hoy = today_ar()
    lim = (hoy + timedelta(days=45)).isoformat()
    out = []
    for k, v in CFG.get("bancos_centrales", {}).items():
        if k.startswith("_"):
            continue
        if not any(f >= hoy.isoformat() for f in v.get("fechas", [])):
            out.append(f"Calendario de {v.get('nombre', k)}: no quedan fechas cargadas")
    cal = read_json(DATA / "daily.json", {}) or {}
    ar = ((cal.get("calendar_ar") or {}).get("data")) or []
    if not any("IPC" in e.get("evento", "") and e["fecha"] <= lim for e in ar):
        out.append("Calendario INDEC: no hay fecha de IPC en los próximos 45 días")
    return out, "controles propios"


import threading
_lock912 = threading.Lock()
_cache912 = {}


def _tickers_d912():
    """Lista de tickers de bonos y letras de data912, pedida una sola vez por corrida (varios bloques la usan
    en paralelo y data912 corta si recibe muchos pedidos juntos)."""
    with _lock912:
        if "t" not in _cache912:
            t = []
            for path in ("/live/arg_notes", "/live/arg_bonds"):
                for intento in range(1):  # un solo intento corto: si data912 anda lenta, BYMA da la misma lista
                    try:
                        t += [r.get("symbol") for r in http_get(f"https://data912.com{path}", timeout=10, retries=0) if r.get("symbol")]
                        break
                    except Exception as e:  # noqa: BLE001
                        log.warning("data912 %s: %s", path, e)
                else:  # data912 caído: la misma lista desde los paneles públicos de BYMA
                    try:
                        from fetch_prices import _desde_byma
                        t += [r.get("symbol") for r in _desde_byma(path) if r.get("symbol")]
                    except Exception as e:  # noqa: BLE001
                        log.warning("BYMA en lugar de data912 %s: %s", path, e)
            _cache912["t"] = t
        return list(_cache912["t"])


def licitaciones_resultado():
    """Últimos resultados de licitación del Tesoro (Secretaría de Finanzas)."""
    import licitaciones
    r = licitaciones.resultados(4)
    if not r or not any(x["instrumentos"] or x["adjudicado"] for x in r):
        raise RuntimeError("no se pudieron leer resultados de licitación")
    return r, "Secretaría de Finanzas (resultados de licitación)"


def tasas_bancos_centrales():
    """Tasa de política vigente de los bancos centrales que sigue la terminal."""
    out = []
    # Fed: rango objetivo (FRED)
    try:
        lo, hi = fred("DFEDTARL", (today_ar() - timedelta(days=400)).isoformat())[-1], fred("DFEDTARU", (today_ar() - timedelta(days=400)).isoformat())[-1]
        out.append({"banco": "Fed", "tasa": hi[1], "detalle": f"rango {lo[1]:.2f}–{hi[1]:.2f}%", "fecha": hi[0]})
    except Exception as e:  # noqa: BLE001
        log.warning("tasa Fed: %s", e)
    # BCE: tasa de la facilidad de depósito (la que guía el mercado)
    try:
        f, v = fred("ECBDFR", (today_ar() - timedelta(days=400)).isoformat())[-1]
        out.append({"banco": "BCE", "tasa": v, "detalle": "facilidad de depósito", "fecha": f})
    except Exception as e:  # noqa: BLE001
        log.warning("tasa BCE: %s", e)
    # Banco de Inglaterra: Bank Rate (base de datos del BoE)
    try:
        hoy = today_ar()
        txt = http_get("https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp",
                       params={"csv.x": "yes", "Datefrom": (hoy - timedelta(days=120)).strftime("%d/%b/%Y"), "Dateto": "now",
                               "SeriesCodes": "IUDBEDR", "CSVF": "TN", "UsingCodes": "Y", "VPD": "Y", "VFD": "N"},
                       headers={"User-Agent": "Mozilla/5.0"}, as_json=False, timeout=30).text
        filas = [l.split(",") for l in txt.strip().splitlines()[1:] if "," in l]
        f, v = filas[-1][0], num(filas[-1][1])
        out.append({"banco": "Banco de Inglaterra", "tasa": v, "detalle": "Bank Rate", "fecha": datetime.strptime(f.strip(), "%d %b %Y").date().isoformat()})
    except Exception as e:  # noqa: BLE001
        log.warning("tasa BoE: %s", e)
    # Banco de Japón y Brasil: base de tasas de política del BIS (diaria, todos los bancos centrales)
    bis = {}
    try:
        txt = http_get("https://stats.bis.org/api/v1/data/WS_CBPOL/D.JP+BR/all",
                       params={"startPeriod": (today_ar() - timedelta(days=60)).isoformat(), "format": "csv"},
                       headers={"User-Agent": "Mozilla/5.0"}, as_json=False, timeout=30).text
        for r in csv.DictReader(io.StringIO(txt)):
            if r.get("OBS_VALUE") not in (None, "", "NaN"):
                bis[r["REF_AREA"]] = (r["TIME_PERIOD"], float(r["OBS_VALUE"]))  # filas en orden: queda la última
    except Exception as e:  # noqa: BLE001
        log.warning("tasas BIS: %s", e)
    if "JP" in bis:
        out.append({"banco": "Banco de Japón", "tasa": bis["JP"][1], "detalle": "call rate objetivo", "fecha": bis["JP"][0]})
    else:
        log.warning("tasa BoJ: el BIS no devolvió dato")
    # Brasil: meta Selic (Banco Central do Brasil, SGS 432); si no responde, BIS
    try:
        r = http_get("https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1", params={"formato": "json"},
                     headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"}, timeout=30)[-1]
        d, m, y = r["data"].split("/")
        out.append({"banco": "Banco Central de Brasil (Copom)", "tasa": num(r["valor"]), "detalle": "meta Selic", "fecha": f"{y}-{m}-{d}"})
    except Exception as e:  # noqa: BLE001
        log.warning("tasa Selic (BCB): %s", e)
        if "BR" in bis:
            out.append({"banco": "Banco Central de Brasil (Copom)", "tasa": bis["BR"][1], "detalle": "meta Selic", "fecha": bis["BR"][0]})
    if not out:
        raise RuntimeError("ningún banco central respondió")
    return out, "FRED (Fed, BCE), Bank of England, BIS (BoJ), Banco Central do Brasil (respaldo: BIS)"


def fichas_bonos():
    """Historia de un año (precio y TIR/TEM) de cada bono y letra, un archivo por papel para la ficha."""
    import fichas
    am = (((read_json(DATA / "prices.json", {}) or {}).get("ar_market") or {}).get("data")) or {}
    if not am:
        raise RuntimeError("todavía no hay precios de Argentina")
    papeles = fichas.papeles_de(am, BONOS, today_ar())
    cer = a35 = None
    if any(p["clase"] == "cer" for p in papeles.values()):
        try:
            cer_id = ((((read_json(DATA / "daily.json", {}) or {}).get("ar_bcra") or {}).get("data") or {}).get("cer") or {}).get("id")
            if not cer_id:
                cer_id = next(v["idVariable"] for v in _bcra_list() if re.search(r"^\s*CER\b|Coeficiente de Estabilizaci", v.get("descripcion", "")))
            cer = [(d, v) for d, v in _bcra_series(cer_id, days=420) if v]
        except Exception as e:  # noqa: BLE001
            log.warning("CER histórico: %s", e)
    if any(p["clase"] == "dl" for p in papeles.values()):
        try:
            a35 = [(d, v) for d, v in _bcra_series(5, days=400) if v]
        except Exception as e:  # noqa: BLE001
            log.warning("A3500 histórico: %s", e)
    res = fichas.armar(papeles, cer, a35, read_json(HIST / "ar_closes.json", {}) or {}, DATA / "fichas")
    return res, "BYMA (serie histórica 24hs); respaldo: cierres de data912. TIR/TEM: cálculo propio"


def fichas_empresas():
    """Ficha de cada empresa de la pestaña Empresas: historia, negocio, balances, analistas y noticias."""
    import empresas
    items = [it for g in ("megacaps_eeuu", "megacaps_global", "empresas_seleccion") for it in CFG["mercados"].get(g, [])]
    res = empresas.armar(items, DATA / "fichas" / "emp", FINNHUB_KEY)
    return res, "Yahoo Finance (respaldo: Finnhub y Stooq)"


def fichas_acciones():
    """Ficha de cada acción argentina del panel líder: historia en pesos y dólares, Merval, sector y ADR."""
    import acciones_ar
    pg = read_json(HIST / "panel_general.json", {}) or {}
    res = acciones_ar.armar(CFG["argentina"], DATA / "fichas" / "acc", read_json(HIST / "dolares.json", {}) or {},
                            read_json(HIST / "ar_closes.json", {}) or {}, extra=pg.get("tickers", []), nombres=pg.get("nombres", {}))
    return res, "BYMA (serie 24hs), argentinadatos (CCL), Yahoo Finance (Merval y ADR)"


def tamar_terms():
    """Bonos TAMAR: fechas (ficha de BYMA), margen (config) y TAMAR promedio del período, para la TIR en precios."""
    import lecaps
    import tamar
    a = CFG["argentina"]
    margenes = a.get("tamar_margenes", {})
    previos = read_json(HIST / "tamar_terms.json", {}) or {}
    tickers = sorted(set(a.get("tamar", [])) | set(margenes) | {t for t in _tickers_d912() if re.match(tamar.PATRON, t)})
    serie = [(d, v) for d, v in _bcra_series(44, days=900) if v is not None]  # TAMAR bancos privados
    out, faltan = {}, []
    for t in tickers:
        e = dict(previos.get(t) or {})
        if not e.get("emision") or not e.get("vto"):
            try:
                f = lecaps.ficha_byma(t) or {}
                e["emision"], e["vto"] = str(f.get("fechaEmision") or "")[:10] or None, str(f.get("fechaVencimiento") or "")[:10] or None
            except Exception as ex:  # noqa: BLE001
                log.warning("ficha BYMA %s: %s", t, ex)
        if not e.get("emision") or not e.get("vto") or e["vto"] <= today_ar().isoformat():
            if e.get("vto", "9") > today_ar().isoformat():
                faltan.append(f"{t}: sin fechas de emisión/vencimiento")
            continue
        e["margen"] = margenes.get(t)
        if e["margen"] is None:
            faltan.append(f"{t}: falta el margen sobre TAMAR en config/instruments.json (tamar_margenes)")
        em, vt = date.fromisoformat(e["emision"]), date.fromisoformat(e["vto"])
        p = tamar.tamar_promedio(serie, em, vt)
        if p and e["margen"] is not None:
            e.update({"tamar_prom": p[0], "tamar_publicada": p[1], "dias_publicados": p[2], "dias_totales": p[3], "tamar_ultima": p[4],
                      "tem": tamar.tem(p[0], e["margen"]) * 100, "pago_final": tamar.pago_final(em, vt, p[0], e["margen"]),
                      "valor_tecnico": tamar.valor_tecnico(em, today_ar(), p[1], e["margen"])})
        out[t] = e
    write_json(HIST / "tamar_terms.json", out)
    return {"bonos": out, "faltan": faltan, "tamar_ultima": serie[-1] if serie else None}, \
        "BCRA (TAMAR bancos privados), BYMA (fechas), margen de licitación (config)"


def panel_general():
    """Las acciones más operadas del panel general (fuera del panel líder), por monto promedio de 20 ruedas.
    Guarda el monto de cada día en history/montos_ar.json y la selección en history/panel_general.json.
    También el monto promedio del panel líder (para el volumen relativo); su historia se completa al principio
    con el volumen diario de BYMA de las fichas de acciones."""
    import feriados
    import lecaps
    a = CFG["argentina"]
    n_sel = a.get("panel_general_cantidad", 15)
    lider = set(a.get("panel_lider", [])) | set(a.get("acciones", []))
    filas = http_get("https://data912.com/live/arg_stocks", timeout=30)
    if not isinstance(filas, list) or not filas:
        raise RuntimeError("data912 no devolvió acciones")
    simbolos = {r.get("symbol") for r in filas}
    montos = read_json(HIST / "montos_ar.json", {}) or {}
    hoy = today_ar()
    if feriados.es_habil(hoy):
        for r in filas:
            t = r.get("symbol") or ""
            # sin las especies en dólares (YPFDD, ...) ni el ETF del Merval (MERV), que no es una acción
            if "." in t or t == "MERV" or (t[-1:] in ("D", "C") and t[:-1] in simbolos):
                continue
            m = (num(r.get("v")) or 0) * (num(r.get("c")) or 0)
            montos.setdefault(t, {})[hoy.isoformat()] = m
    corte = (hoy - timedelta(days=45)).isoformat()
    for t in lider:  # días sin dato propio: volumen × cierre de la serie diaria de BYMA (ficha de la acción)
        f = read_json(DATA / "fichas" / "acc" / f"{t}.json", {}) or {}
        for d, pr, v in zip(f.get("f") or [], f.get("p") or [], f.get("v") or []):
            if d >= corte and pr and v and d not in montos.get(t, {}):
                montos.setdefault(t, {})[d] = pr * v
    montos = {t: {d: v for d, v in s.items() if d >= corte} for t, s in montos.items()}
    montos = {t: s for t, s in montos.items() if s}
    write_json(HIST / "montos_ar.json", montos)
    def promedio(s):  # últimas 20 ruedas anteriores a hoy (el volumen relativo compara hoy contra esto)
        v = [x for d, x in sorted(s.items()) if d < hoy.isoformat()][-20:] or list(s.values())[-1:]
        return sum(v) / len(v) if v else 0
    prom = {t: promedio(s) for t, s in montos.items()}
    sel = [t for t, _ in sorted(((t, v) for t, v in prom.items() if t not in lider), key=lambda x: -x[1])[:n_sel] if prom[t] > 0]
    nombres = read_json(HIST / "nombres_ar.json", {}) or {}
    def nombre(t):  # ficha de BYMA; si no trae un nombre útil se guarda vacío y no se vuelve a pedir
        try:
            f = lecaps.ficha_byma(t, intentos=2) or {}
        except Exception as e:  # noqa: BLE001
            log.warning("nombre BYMA %s: %s", t, e)
            return t, None
        n = f.get("emisor") or f.get("razonSocial") or f.get("denominacion") or f.get("descripcion")
        # la ficha a veces trae la descripción del título ("ACCIONES ORDINARIAS ...") y no la empresa
        if not n or re.search(r"ACCION|LETRA|BONO|CEDEAR|OBLIGACI", str(n), re.I):
            # sin nombre de la empresa: se usa la descripción del título, sin el tipo de acción
            d = re.sub(r"\b(ACCIONES?|ACC|ORD(INARIAS?)?|ESCRIT(URALES?)?|ESC|PREF(ERIDAS?)?|CLASE \w|V\.?N\.?\s*\$?\s*[\d.,]+|\d+\s*VOTOS?|1 VOTO)\b\.?", " ",
                       str(f.get("denominacion") or f.get("descripcion") or ""), flags=re.I)
            n = re.sub(r"\s+", " ", d).strip(" -.,")
            if len(n) < 3 or n.upper() == t or re.search(r"LETRA|BONO|OBLIGACI", n, re.I):
                return t, ""
        ws = str(n).split()
        return t, " ".join(w.upper() if "." in w else w.capitalize() if (len(w) > 3 or i == 0) else w.lower() for i, w in enumerate(ws))
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(6) as ex:
        for t, n in ex.map(nombre, [t for t in sel if not nombres.get(t)]):   # los vacíos se vuelven a intentar
            if n is not None:
                nombres[t] = n
    write_json(HIST / "nombres_ar.json", nombres)
    # "S.a." → "S.A." también en los nombres ya guardados
    nombres = {t: re.sub(r"\bS\.a\.?(?=\s|$)", "S.A.", n, flags=re.I) if n else n for t, n in nombres.items()}
    nombres.update(a.get("nombres_panel_general", {}))  # nombres cargados a mano, si hiciera falta
    out = {"tickers": sel, "nombres": {t: nombres.get(t) or None for t in sel}, "monto_prom": {t: prom[t] for t in sel + sorted(lider) if prom.get(t)},
           "ruedas": max((len(montos[t]) for t in sel), default=0)}
    write_json(HIST / "panel_general.json", out)
    return out, "data912 (monto operado), BYMA (nombres)"


def _base_on(sym, simbolos):
    """YM34O / YM34D / YM34C → YM34 (misma ON en pesos, dólar MEP y cable)."""
    return sym[:-1] if sym[-1:] in ("O", "D", "C") and len(sym) > 2 and any(sym[:-1] + x in simbolos for x in "ODC" if x != sym[-1]) else sym


# ---------- Flujo de fondos de las ONs: página pública de Rava (perfil de cada especie) ----------
def _num_ar(x):
    """'4,1479' / '1.234,50' / 4.1479 → float."""
    if isinstance(x, (int, float)):
        return float(x)
    t = str(x or "").strip().replace("\xa0", "").replace("%", "")
    if not t:
        return None
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    try:
        return float(t)
    except ValueError:
        return None


def _fecha_ar(x):
    t = str(x or "").strip()[:10]
    for fmt_ in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(t, fmt_).date()
        except ValueError:
            pass
    return None


def _flujos_de_json(obj):
    """Busca en el JSON que trae la página una lista de pagos (fecha + interés/renta + amortización)."""
    mejor = None
    def visitar(o):
        nonlocal mejor
        if isinstance(o, list) and len(o) >= 1 and all(isinstance(x, dict) for x in o):
            k = {kk.lower() for kk in o[0].keys()}
            if any("fecha" in kk for kk in k) and any(("amort" in kk) for kk in k) and any(x in kk for kk in k for x in ("renta", "interes", "interés", "cupon", "cupón")):
                filas = []
                for x in o:
                    lx = {kk.lower(): v for kk, v in x.items()}
                    f = next((_fecha_ar(v) for kk, v in lx.items() if "fecha" in kk and _fecha_ar(v)), None)
                    i = next((_num_ar(v) for kk, v in lx.items() if any(z in kk for z in ("renta", "interes", "interés", "cupon", "cupón"))), None)
                    a = next((_num_ar(v) for kk, v in lx.items() if "amort" in kk), None)
                    if f and i is not None and a is not None:
                        filas.append((f, i, a))
                if filas and (mejor is None or len(filas) > len(mejor)):
                    mejor = filas
            for x in o:
                visitar(x)
        elif isinstance(o, dict):
            for v in o.values():
                visitar(v)
    visitar(obj)
    return mejor


def _flujos_de_tabla(html_):
    """Respaldo: la tabla HTML con columnas Fecha | Interés | Amort. | Total | Saldo."""
    import html as H
    for tabla in re.findall(r"<table.*?</table>", html_, flags=re.S | re.I):
        txt = re.sub(r"<[^>]+>", " ", tabla)
        if not re.search(r"amort", txt, re.I) or not re.search(r"fecha", txt, re.I):
            continue
        filas = []
        for tr in re.findall(r"<tr.*?</tr>", tabla, flags=re.S | re.I):
            celdas = [H.unescape(re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, flags=re.S | re.I)]
            if len(celdas) >= 3 and _fecha_ar(celdas[0]):
                i, a = _num_ar(celdas[1]), _num_ar(celdas[2])
                if i is not None and a is not None:
                    filas.append((_fecha_ar(celdas[0]), i, a))
        if filas:
            return filas
    return None


def flujo_rava(especie):
    """[(fecha, interés, amortización)] por 100 VN, pagos futuros, y un diagnóstico de cómo se leyó."""
    import html as H
    html_ = http_get(f"https://www.rava.com/perfil/{especie}", as_json=False, timeout=20, retries=1).text
    diag = {"bytes": len(html_), "titulo": (re.search(r"<title>([^<]*)</title>", html_) or [None, None])[1]}
    filas = None
    for m in re.finditer(r':res="([^"]+)"', html_):
        try:
            filas = _flujos_de_json(json.loads(H.unescape(m.group(1))))
        except Exception:  # noqa: BLE001
            continue
        if filas:
            diag["origen"] = "json :res"
            break
    if not filas:
        for m in re.finditer(r"<script[^>]*>(.*?)</script>", html_, flags=re.S | re.I):
            cuerpo = m.group(1).strip()
            if "amort" not in cuerpo.lower():
                continue
            for js in re.findall(r"(\{.*\}|\[.*\])", cuerpo, flags=re.S)[:3]:
                try:
                    filas = _flujos_de_json(json.loads(js))
                except Exception:  # noqa: BLE001
                    continue
                if filas:
                    diag["origen"] = "json en script"
                    break
            if filas:
                break
    if not filas:
        filas = _flujos_de_tabla(html_)
        if filas:
            diag["origen"] = "tabla html"
    if not filas:
        i = html_.lower().find("amort")
        diag["contexto"] = re.sub(r"\s+", " ", html_[max(0, i - 600): i + 600]) if i >= 0 else None
        return None, diag
    texto = re.sub(r"<[^>]+>", " ", html_)
    diag["moneda"] = "dólares" if re.search(r"nominales,\s*en\s*d[oó]lares", texto, re.I) else ("pesos" if re.search(r"nominales,\s*en\s*pesos", texto, re.I) else None)
    diag["filas"] = len(filas)
    return sorted(filas), diag


def flujos_ons(seleccion, especie):
    """Baja (una vez por semana, o si falta) el flujo de cada ON elegida. Guarda history/flujos_ons.json."""
    import lecaps
    path = HIST / "flujos_ons.json"
    guard = read_json(path, {}) or {}
    hoy = today_ar()
    diag = {}
    for b in seleccion:
        e = guard.get(b) or {}
        if e.get("fecha") and (hoy - date.fromisoformat(e["fecha"])).days < 7 and e.get("flujos"):
            continue
        sp = especie.get(b, b)
        try:
            filas, d = flujo_rava(sp)
        except Exception as ex:  # noqa: BLE001
            diag[b] = {"error": str(ex)[:200]}
            continue
        diag[b] = d
        if not filas:
            continue
        cond = {}
        try:   # condiciones de emisión: ficha técnica de BYMA (si responde)
            f = lecaps.ficha_byma(sp, intentos=1) or {}
            cond = {k: v for k, v in f.items() if isinstance(v, (str, int, float)) and len(str(v)) < 400 and v not in ("", None)}
        except Exception as ex:  # noqa: BLE001
            cond = guard.get(b, {}).get("byma") or {}
            diag[b]["byma"] = str(ex)[:120]
        guard[b] = {"especie": sp, "fecha": hoy.isoformat(), "fuente": f"Rava (perfil/{sp})", "moneda": d.get("moneda"),
                    "flujos": [[f_.isoformat(), i, a] for f_, i, a in filas], "byma": cond}
    write_json(path, guard)
    write_json(HIST / "diagnostico_flujos_ons.json", {"fecha": now_iso(), "ons": diag})
    return sum(1 for b in seleccion if (guard.get(b) or {}).get("flujos"))


def ons():
    """Obligaciones negociables más operadas: monto promedio de las últimas 20 ruedas, sumando la especie en pesos,
    la de dólar MEP y la de cable (todo pasado a pesos al MEP). Guarda el monto de cada día en history/montos_ons.json
    y la selección en history/ons.json, que usa la corrida de precios."""
    import feriados
    import lecaps
    n_sel = CFG["argentina"].get("ons_cantidad", 15)
    filas = http_get("https://data912.com/live/arg_corp", timeout=30)
    if not isinstance(filas, list) or not filas:
        raise RuntimeError("data912 no devolvió obligaciones negociables")
    simbolos = {r.get("symbol") for r in filas if r.get("symbol")}
    cot = ((((read_json(DATA / "prices.json", {}) or {}).get("dolares") or {}).get("data") or {}).get("cotizaciones") or [])
    mep = next((num(c.get("venta")) for c in cot if c.get("id") == "bolsa"), None)
    if not mep:   # respaldo: último MEP de la historia de dólares
        h = (read_json(HIST / "dolares.json", {}) or {}).get("bolsa") or {}
        mep = h[max(h)] if h else None
    if not mep:
        raise RuntimeError("sin dólar MEP para pasar los montos a una misma moneda")
    hoy = today_ar()
    montos = read_json(HIST / "montos_ons.json", {}) or {}
    dia = {}
    # diagnóstico: qué devuelve data912 (las ONs se quedaron sin montos guardados y desde acá no se ve la fuente)
    con_cv = sum(1 for r in filas if num(r.get("c")) and num(r.get("v")))
    write_json(HIST / "diagnostico_ons.json", {"fecha": now_iso(), "filas": len(filas), "con_precio_y_volumen": con_cv,
               "claves": sorted((filas[0] or {}).keys()) if isinstance(filas[0], dict) else None, "ejemplo": filas[:3]})
    for r in filas:
        t, c, v = r.get("symbol") or "", num(r.get("c")) or num(r.get("px_bid")) or 0, num(r.get("v")) or 0
        if not t or not c or not v:
            continue
        b = _base_on(t, simbolos)
        dia[b] = dia.get(b, 0) + v * c / 100 * (mep if t.endswith(("D", "C")) and b != t else 1)   # precio por 100 VN
    if feriados.es_habil(hoy):   # se guarda solo el monto de días hábiles
        for b, m in dia.items():
            montos.setdefault(b, {})[hoy.isoformat()] = m
    corte = (hoy - timedelta(days=45)).isoformat()
    montos = {b: {d: v for d, v in s_.items() if d >= corte} for b, s_ in montos.items()}
    montos = {b: s_ for b, s_ in montos.items() if s_}
    write_json(HIST / "montos_ons.json", montos)

    def promedio(s_):
        v = [x for d, x in sorted(s_.items()) if d < hoy.isoformat()][-20:] or list(s_.values())[-1:]
        return sum(v) / len(v) if v else 0
    prom = {b: promedio(s_) for b, s_ in montos.items()}
    if not prom:   # todavía sin historia (primera corrida o feriado): el monto que muestra data912 ahora
        prom = dict(dia)
    sel = [b for b, v in sorted(prom.items(), key=lambda x: -x[1])[:n_sel] if v > 0]
    if not sel:   # sin montos (feriado sin historia, o la fuente sin volumen): se mantiene la última lista
        raise RuntimeError(f"data912 sin montos de ONs ({len(filas)} filas, {con_cv} con precio y volumen)")
    # especie que se muestra: la de dólar MEP (D) si existe; si no, la que haya
    especie = {b: next((b + x for x in ("D", "C", "O") if b + x in simbolos), b) for b in sel}
    # emisor: ficha técnica de BYMA (se guarda; sin BYMA, el ticker) y nombres cargados a mano
    nombres = read_json(HIST / "nombres_ons.json", {}) or {}

    def nombre(b):
        try:
            f = lecaps.ficha_byma(especie[b], intentos=1) or {}
        except Exception:  # noqa: BLE001
            return b, None
        n = f.get("emisor") or f.get("razonSocial")
        return b, (" ".join(w.capitalize() if len(w) > 3 else w for w in str(n).split()) if n else "")
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as ex:
        for b, n in ex.map(nombre, [b for b in sel if not nombres.get(b)]):
            if n is not None:
                nombres[b] = n
    write_json(HIST / "nombres_ons.json", nombres)
    nombres.update(CFG["argentina"].get("nombres_ons", {}))
    out = {"tickers": sel, "especie": especie, "nombres": {b: nombres.get(b) or None for b in sel},
           "monto_prom": {b: prom[b] / mep for b in sel}, "ruedas": max((len(montos.get(b, {})) for b in sel), default=0)}
    write_json(HIST / "ons.json", out)
    try:
        out["con_flujo"] = flujos_ons(sel, especie)
    except Exception as e:  # noqa: BLE001  — el flujo es un agregado: si falla, la lista sigue
        log.warning("flujos de ONs: %s", e)
    return out, "data912 (monto operado), BYMA (emisor), Rava (flujo de fondos)"


COND_FIN = [  # (serie FRED, nombre, unidad, multiplicador, sube = más tensión)
    ("BAMLH0A0HYM2", "Spread high yield EE.UU.", "pb", 100, True),
    ("BAMLC0A0CM", "Spread grado de inversión EE.UU.", "pb", 100, True),
    ("DFII10", "Tasa real 10 años (TIPS)", "%", 1, True),
    ("T10YIE", "Inflación esperada 10 años", "%", 1, None),
    ("T10Y2Y", "Pendiente 10 años – 2 años", "pb", 100, None),
    ("NFCI", "Condiciones financieras (Chicago Fed)", "índice", 1, True),
    ("LIQ_FED", "Liquidez neta de la Fed", "US$ mil M", 1, False),   # sube = más liquidez = menos tensión
]


def _stats_cf(sid, nombre, unidad, tension, s):
    """Último dato, cambio en la semana y el mes, rango y percentil de 12 meses, y la serie de 6 meses."""
    if not s:
        return None
    f, v = s[-1]
    def hace(dias):
        obj = (date.fromisoformat(f) - timedelta(days=dias)).isoformat()
        c = [x for d, x in s if d <= obj]
        return c[-1] if c else None
    ult12 = [x for d, x in s if d >= (date.fromisoformat(f) - timedelta(days=365)).isoformat()]
    pctl = sum(1 for x in ult12 if x <= v) / len(ult12) * 100 if ult12 else None
    w, m = hace(7), hace(30)
    seis = [round(x, 3) for d, x in s if d >= (date.fromisoformat(f) - timedelta(days=183)).isoformat()]
    return {"id": sid, "nombre": nombre, "unidad": unidad, "valor": v, "fecha": f, "tension": tension,
            "d_sem": v - w if w is not None else None, "d_mes": v - m if m is not None else None,
            "min12": min(ult12) if ult12 else None, "max12": max(ult12) if ult12 else None, "pctl12": pctl,
            "serie": seis[::2] if len(seis) > 60 else seis}


def _liquidez_fed(desde):
    """Liquidez neta de la Fed (miles de millones de US$): activos de la Fed (WALCL) menos la cuenta del Tesoro
    (TGA, WTREGEN) menos los repos reversos (RRP). Semanal, los miércoles."""
    walcl, tga, rrp = (fred(x, desde) for x in ("WALCL", "WTREGEN", "RRPONTSYD"))
    def al(serie, d):
        c = [v for f, v in serie if f <= d]
        return c[-1] if c else None
    out = []
    for d, v in walcl:
        t, r = al(tga, d), al(rrp, d)
        if t is not None and r is not None:
            out.append((d, v / 1000 - t / 1000 - r))
    return out


def condiciones_fin():
    """Condiciones financieras de EE.UU. (FRED): spreads de crédito, tasa real, inflación esperada, pendiente, NFCI
    y liquidez neta de la Fed. Para cada una: último dato, cambio en la semana y el mes, y su rango de 12 meses."""
    from concurrent.futures import ThreadPoolExecutor
    desde = (today_ar() - timedelta(days=400)).isoformat()

    def una(cfg):
        sid, nombre, unidad, k, tension = cfg
        try:
            s = _liquidez_fed(desde) if sid == "LIQ_FED" else [(d, v * k) for d, v in fred(sid, desde)]
        except Exception as e:  # noqa: BLE001
            log.warning("FRED %s: %s", sid, e)
            return None
        return _stats_cf(sid, nombre, unidad, tension, s)
    with ThreadPoolExecutor(7) as ex:
        out = [r for r in ex.map(una, COND_FIN) if r]
    if not out:
        raise RuntimeError("FRED no devolvió ninguna serie")
    return out, "FRED (ICE BofA, Tesoro de EE.UU., Fed de Chicago, Fed)"


def tablero_ar():
    """Contexto histórico de los indicadores argentinos del tablero de riesgo (Resumen): brecha, distancia del
    mayorista al techo de la banda, reservas y compras del BCRA (suma de 20 ruedas)."""
    dol = read_json(HIST / "dolares.json", {}) or {}
    bandas_h = read_json(HIST / "bandas.json", {}) or {}
    may, ccl = dol.get("mayorista", {}), dol.get("contadoconliqui", {})
    out = {}
    out["brecha"] = contexto([(d, (ccl[d] / may[d] - 1) * 100) for d in may if d in ccl and may[d]])
    techo = sorted((d, v[1]) for d, v in bandas_h.items())
    def techo_al(d):
        c = [v for f, v in techo if f <= d]
        return c[-1] if c else None
    out["dist_techo"] = contexto([(d, (techo_al(d) / v - 1) * 100) for d, v in may.items() if v and techo_al(d)]) if techo else None
    try:
        out["reservas"] = contexto([(d, v) for d, v in _bcra_series(1, days=400) if v])
    except Exception as e:  # noqa: BLE001
        log.warning("reservas históricas: %s", e)
    try:
        c = [(d, v or 0) for d, v in _bcra_series(78, days=420)]
        out["compras20"] = contexto([(c[i][0], sum(v for _, v in c[i - 19:i + 1])) for i in range(19, len(c))])
    except Exception as e:  # noqa: BLE001
        log.warning("compras históricas: %s", e)
    out = {k: v for k, v in out.items() if v}
    if not out:
        raise RuntimeError("sin datos para el tablero")
    return out, "argentinadatos (dólares), BCRA (bandas, reservas, compras); cálculo propio"


def lecaps_auto():
    """Altas automáticas de LECAPs/BONCAPs: busca condiciones de emisión de los tickers nuevos."""
    import lecaps
    tickers = _tickers_d912()
    if not tickers:
        raise RuntimeError("data912 no devolvió tickers")
    manuales = BONOS.get("pago_final_pesos", {})
    terms, resumen = lecaps.actualizar(tickers, manuales)
    resumen["automaticas"] = sorted(t for t, e in terms.items() if e.get("pago_final") and t not in manuales)
    return resumen, "BYMA ficha técnica; respaldo: Secretaría de Finanzas"


def foto_diaria():
    """Foto de los datos clave al cierre de cada día hábil, en un archivo que crece con el tiempo.
    Así la historia de largo plazo no depende de que las fuentes sigan dando series viejas."""
    import feriados
    hoy = today_ar()
    if not feriados.es_habil(hoy):
        return
    d = read_json(DATA / "daily.json", {}) or {}
    p = read_json(DATA / "prices.json", {}) or {}
    g = lambda src, k: ((src.get(k) or {}).get("data")) or {}
    foto = {}
    def pon(k, v, dec=2):
        if isinstance(v, (int, float)):
            foto[k] = round(float(v), dec)
    rp = g(d, "riesgo_pais"); pon("riesgo_pais", rp.get("last"), 0)
    ta = g(d, "tablero_ar")
    for k in ("brecha", "dist_techo", "reservas", "compras20"):
        pon(k, (ta.get(k) or {}).get("valor"))
    cot = {c.get("id"): c for c in (g(p, "dolares").get("cotizaciones") or [])}
    for k, nom in (("mayorista", "mayorista"), ("bolsa", "mep"), ("contadoconliqui", "ccl"), ("blue", "blue")):
        pon(nom, (cot.get(k) or {}).get("venta"))
    mk = {x.get("id"): x for arr in g(p, "markets").values() for x in (arr or []) if isinstance(x, dict)}
    for k in ("MERVAL", "SPX", "NDX", "VIX", "DXY", "BRENT", "ORO", "SOJA", "BTC", "EEM"):
        pon(k.lower(), (mk.get(k) or {}).get("last"))
    for r in g(d, "treasuries").get("curva") or []:
        pon("ust_" + r.get("plazo", ""), r.get("tasa"))
    for r in g(d, "condiciones_fin") or []:
        pon({"BAMLH0A0HYM2": "hy", "BAMLC0A0CM": "ig", "DFII10": "real10", "T10YIE": "be10", "LIQ_FED": "liq_fed"}.get(r.get("id"), ""), r.get("valor"), 3)
    foto.pop("", None)
    arm = g(p, "ar_market")
    tir = {r.get("ticker"): r.get("tir") for r in (arm.get("soberanos") or []) + (arm.get("bopreal") or [])}
    for t in ("GD30", "GD35", "GD38", "GD41", "AL30", "AL35", "BPOA8", "BPOB8"):
        pon("tir_" + t.lower(), tir.get(t))
    ip = g(d, "ipc"); pon("ipc_mensual", ip.get("mensual")); pon("ipc_interanual", ip.get("interanual"))
    bc = g(d, "ar_bcra"); pon("tamar", (bc.get("tamar") or {}).get("valor"))
    if not foto:
        return
    path = HIST / "historia_diaria.json"
    h = read_json(path, {}) or {}
    filas = h.get("filas") or {}
    filas[hoy.isoformat()] = foto   # si corre más de una vez en el día, queda la última
    write_json(path, {"nota": "Foto diaria de los datos clave (una fila por día hábil). La arma fetch_daily.py al final de cada corrida.",
                      "actualizado": now_iso(), "filas": dict(sorted(filas.items()))})
    log.info("foto diaria: %d datos guardados para %s", len(foto), hoy)


if __name__ == "__main__":
    run_blocks(DATA / "daily.json", primero=("feriados",), hilos=12, builders={
        "feriados": feriados_block,   # primero: los cálculos de días hábiles lo usan
        # los más lentos arrancan primero, así no quedan esperando lugar
        "panel_general": panel_general,       # la ficha de estas acciones se arma con la lista del día anterior
        "ons": ons,
        "fichas_empresas": fichas_empresas,   # también da la capitalización de cada empresa
        "fichas_acciones": fichas_acciones,
        "fichas_bonos": fichas_bonos,
        "earnings": earnings,
        "dividendos": dividendos,
        "ar_backfill": ar_backfill,
        "calendar_ar": calendar_ar,
        "lecaps_auto": lecaps_auto,
        "cer_auto": cer_auto,
        "tamar_terms": tamar_terms,
        "us_macro": us_macro,
        "condiciones_fin": condiciones_fin,
        "tablero_ar": tablero_ar,
        "fed": fed,
        "treasuries": treasuries,
        "ar_bcra": ar_bcra,
        "ipc": ipc,
        "riesgo_pais": riesgo_pais,
        "emae": emae,
        "rem": rem,
        "sorpresas": sorpresas,
        "bandas": bandas,
        "dolares_hist": dolares_hist,
        "calendar_us": calendar_us,
        "calendar_intl": calendar_intl,
        "us_senales": us_senales,
        "futuros_dolar": futuros_dolar,
        "licitaciones_resultado": licitaciones_resultado,
        "tasas_bc": tasas_bancos_centrales,
        "avisos": avisos,
    })
    log.info("daily.json actualizado %s", now_iso())
    try:
        foto_diaria()
    except Exception as e:   # la foto nunca debe tirar abajo la corrida
        log.warning("foto diaria: %s", e)
