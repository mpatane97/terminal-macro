"""Corrida cada 15 minutos (lun a vie, 10 a 17 h): precios de mercado, dólares, bonos, acciones,
probabilidades de la Fed y noticias. Escribe docs/data/prices.json."""
import calendar
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone

import feedparser
import pandas as pd
import yfinance as yf

import bonds
from common import (AR_TZ, DATA, HIST, Block, changes_from_series, contexto, http_get, load_config, log, now_iso,
                    num, pct, read_json, run_blocks, today_ar, write_json)

CFG = load_config("instruments.json")
BONOS = load_config("bonos.json")
D912 = "https://data912.com"


# ---------- Mercados internacionales (Yahoo Finance vía yfinance) ----------

# Respaldo de Yahoo: Stooq (CSV diario gratis). Equivalencias de símbolos que no siguen la regla "acción.us".
STOOQ = {"^GSPC": "^spx", "^NDX": "^ndx", "^DJI": "^dji", "ES=F": "es.f", "NQ=F": "nq.f", "YM=F": "ym.f",
         "^STOXX50E": "^stx", "^GDAXI": "^dax", "^FTSE": "^ukx", "^N225": "^nkx", "000001.SS": "^shc", "^HSI": "^hsi",
         "^BVSP": "^bvp", "DX-Y.NYB": "dx.f", "EURUSD=X": "eurusd", "JPY=X": "usdjpy", "GBPUSD=X": "gbpusd",
         "CNY=X": "usdcny", "BRL=X": "usdbrl", "CL=F": "cl.f", "BZ=F": "cb.f", "GC=F": "gc.f", "SI=F": "si.f",
         "ZS=F": "zs.f", "ZW=F": "zw.f", "ZC=F": "zc.f", "BTC-USD": "btcusd"}


# Respaldo de Yahoo. Stooq dejó de servir (pide una verificación anti-robots). FRED tiene la historia diaria de
# índices, monedas, petróleo y bitcoin (con un día de demora); Finnhub, el precio del momento de acciones y ETFs.
FRED_DE_YAHOO = {"^GSPC": "SP500", "^NDX": "NASDAQ100", "^DJI": "DJIA", "^VIX": "VIXCLS", "^N225": "NIKKEI225",
                 "BZ=F": "DCOILBRENTEU", "CL=F": "DCOILWTICO", "EURUSD=X": "DEXUSEU", "JPY=X": "DEXJPUS",
                 "GBPUSD=X": "DEXUSUK", "CNY=X": "DEXCHUS", "BRL=X": "DEXBZUS", "BTC-USD": "CBBTCUSD"}


_D912_USA = {}
_D912_LOCK = __import__("threading").Lock()


def _d912_usa():
    """{símbolo: fila} de ADRs y acciones de EE.UU. en data912, pedido una vez por corrida."""
    with _D912_LOCK:
        if "filas" not in _D912_USA:
            filas = {}
            for path in ("/live/usa_adrs", "/live/usa_stocks"):
                try:
                    filas.update({r["symbol"]: r for r in http_get(f"{D912}{path}", timeout=20, retries=0) if r.get("symbol")})
                except Exception as e:  # noqa: BLE001
                    log.warning("data912 %s: %s", path, e)
            _D912_USA["filas"] = filas
        return _D912_USA["filas"]


def _respaldo_yahoo(yahoo, vieja=None):
    """(serie, fuente) para un símbolo que Yahoo no dio o dio viejo. vieja: la serie de Yahoo sin actualizar, si hay.
    Orden: FRED (historia de índices, monedas, petróleo, bitcoin), data912 y Finnhub (precio del momento de acciones y
    ETFs de EE.UU.); bitcoin suma el precio del momento de CoinGecko a la historia de FRED."""
    import os
    hoy = today_ar().isoformat()
    def con_hoy(base, c, pc, fecha=hoy):
        base = [x for x in (base or []) if x[0] < fecha]
        if not base and pc:   # sin historia: al menos el cierre anterior, para la variación del día
            base = [(feriados_anterior(fecha), pc)]
        return base + [(fecha, c)]
    if yahoo == "BTC-USD":
        try:
            js = http_get("https://api.coingecko.com/api/v3/simple/price", timeout=15, retries=1,
                          params={"ids": "bitcoin", "vs_currencies": "usd", "include_24hr_change": "true"})
            c, ch = num(js["bitcoin"]["usd"]), num(js["bitcoin"].get("usd_24h_change"))
            if c:
                base, _ = _respaldo_fred(yahoo)
                return con_hoy(base or vieja, c, c / (1 + ch / 100) if ch is not None else None), "CoinGecko"
        except Exception as e:  # noqa: BLE001
            log.warning("CoinGecko: %s", e)
    serie, f = _respaldo_fred(yahoo)
    if serie:
        return serie, f
    usa = _d912_usa() if re.fullmatch(r"[A-Z][A-Z.\-]{0,6}", yahoo) else {}
    if yahoo in usa and num(usa[yahoo].get("c")):
        c, pct_ = num(usa[yahoo]["c"]), num(usa[yahoo].get("pct_change"))
        return con_hoy(vieja, c, c / (1 + pct_ / 100) if pct_ is not None else None), "data912"
    if re.fullmatch(r"[A-Z][A-Z.\-]{0,6}", yahoo) and os.environ.get("FINNHUB_API_KEY"):   # acción o ETF de EE.UU.
        try:
            q = http_get("https://finnhub.io/api/v1/quote", timeout=15, retries=1,
                         params={"symbol": yahoo, "token": os.environ["FINNHUB_API_KEY"]})
            c, pc, t = num(q.get("c")), num(q.get("pc")), q.get("t")
            if c and t:
                hoy = datetime.fromtimestamp(t, AR_TZ).date().isoformat()
                base = [x for x in (vieja or []) if x[0] < hoy]
                if not base and pc:   # sin historia: al menos el cierre anterior, para la variación del día
                    base = [(feriados_anterior(hoy), pc)]
                return base + [(hoy, c)], "Finnhub"
        except Exception as e:  # noqa: BLE001
            log.warning("Finnhub %s: %s", yahoo, e)
    return [], None


def _respaldo_fred(yahoo):
    import os
    sid = FRED_DE_YAHOO.get(yahoo)
    if sid and os.environ.get("FRED_API_KEY"):
        try:
            desde = (today_ar() - timedelta(days=400)).isoformat()
            js = http_get("https://api.stlouisfed.org/fred/series/observations", timeout=20, retries=1,
                          params={"series_id": sid, "api_key": os.environ["FRED_API_KEY"], "file_type": "json", "observation_start": desde})
            serie = [(o["date"], num(o["value"])) for o in js.get("observations", []) if num(o.get("value")) is not None]
            if len(serie) > 20:
                return serie, "FRED"
        except Exception as e:  # noqa: BLE001
            log.warning("FRED %s (%s): %s", sid, yahoo, e)
    return [], None


def feriados_anterior(iso):
    import feriados
    return feriados.sumar_habiles(date.fromisoformat(iso), -1, mercado="us").isoformat()


def _stooq(yahoo):
    """Serie diaria de 13 meses desde Stooq, o [] si no hay equivalente o no responde."""
    sym = STOOQ.get(yahoo)
    if not sym:
        if re.fullmatch(r"[A-Z][A-Z.\-]{0,6}", yahoo):  # acción o ETF de EE.UU.
            sym = yahoo.lower().replace(".", "-") + ".us"
        else:
            return []
    hoy = today_ar()
    d1 = (hoy - pd.Timedelta(days=400)).strftime("%Y%m%d")
    try:
        txt = http_get("https://stooq.com/q/d/l/", params={"s": sym, "i": "d", "d1": d1, "d2": hoy.strftime("%Y%m%d")},
                       as_json=False, timeout=20, retries=1).text
    except Exception as e:  # noqa: BLE001
        log.warning("Stooq %s: %s", sym, e)
        return []
    out = []
    for linea in txt.strip().splitlines()[1:]:
        partes = linea.split(",")
        if len(partes) >= 5 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", partes[0]) and num(partes[4]):
            out.append((partes[0], num(partes[4])))
    return out


def markets():
    from concurrent.futures import ThreadPoolExecutor
    groups = CFG["mercados"]
    tickers = sorted({i["yahoo"] for g in groups.values() for i in g})
    try:
        df = yf.download(tickers, period="13mo", interval="1d", group_by="ticker", auto_adjust=False,
                         threads=8, progress=False)
    except Exception as e:  # noqa: BLE001
        log.warning("Yahoo: %s", e)
        df = None
    series_por = {}
    for t in tickers:
        try:
            s = df[t]["Close"].dropna() if df is not None and not df.empty else pd.Series(dtype=float)
        except KeyError:
            s = pd.Series(dtype=float)
        if not s.empty:
            series_por[t] = [(d.strftime("%Y-%m-%d"), float(v)) for d, v in s.items()]
    viejo = (today_ar() - timedelta(days=6)).isoformat()
    # Merval: desde el 19/10/2026 es el MSCI Merval (base 100.000); Yahoo quedó con el S&P Merval del 16/10.
    # Se arma la serie encadenada (scripts/fichas.py); el valor del índice nuevo sale de BYMA o, si no, de Rava, y cada
    # valor del momento se guarda en history/merval.json para que la serie siga completa.
    de_merval = None
    if "^MERV" in tickers:
        import feriados
        import fichas
        yahoo_mv = series_por.pop("^MERV", [])
        nuevos_y = [x for x in yahoo_mv if x[0] > fichas.MERVAL_FIN_SP and fichas.escala_msci(x[1])]
        hist_byma = []
        if not nuevos_y or nuevos_y[-1][0] < viejo:
            try:
                hist_byma = fichas.merval_byma()
            except Exception as e:  # noqa: BLE001
                log.warning("Merval BYMA: %s", e)
            vivo, de_merval = _merval_vivo(), "BYMA"
            if not vivo:
                vivo, de_merval = _merval_rava(), "Rava"
            if vivo and not feriados.es_habil(today_ar()):   # feriado o fin de semana: es el cierre de la última rueda
                vivo = (feriados.sumar_habiles(today_ar(), -1).isoformat(), vivo[1])
            if vivo and fichas.escala_msci(vivo[1]):
                g = fichas.merval_guardado()
                g[vivo[0]] = vivo[1]
                fichas.guardar_merval(g)
            elif not vivo:
                de_merval = "BYMA" if hist_byma else "valores guardados"
        else:
            de_merval = "Yahoo"
        serie_mv = fichas.merval_msci(yahoo_mv, hist_byma)
        write_json(HIST / "diagnostico_merval.json", {"fecha": now_iso(), "fuente": de_merval, "rava": DIAG.get("rava"),
                                                      "byma_historia": len(hist_byma), "yahoo_ultimo": yahoo_mv[-1] if yahoo_mv else None})
        if serie_mv:
            series_por["^MERV"] = serie_mv
    # serie que dejó de actualizarse (Yahoo a veces congela un símbolo): se busca en Stooq; si no hay nada más nuevo,
    # queda la vieja y la página avisa por la fecha
    congelados = [t for t, sr in series_por.items() if sr[-1][0] < viejo and t != "^MERV"]
    if congelados:
        log.warning("Yahoo sin datos recientes para %s", congelados)
    respaldo = {}
    for t in congelados:
        respaldo[t] = series_por.pop(t)
    faltan = [t for t in tickers if t not in series_por and t != "^MERV"]   # Stooq solo tiene el S&P Merval viejo
    de_stooq = []
    if faltan:   # respaldo de Yahoo: FRED (índices, monedas, petróleo, bitcoin) o Finnhub (acciones y ETFs de EE.UU.)
        with ThreadPoolExecutor(max_workers=4) as ex:
            for t, (serie, fuente_r) in zip(faltan, ex.map(lambda x: _respaldo_yahoo(x, respaldo.get(x)), faltan)):
                if serie and (t not in respaldo or serie[-1][0] > respaldo[t][-1][0]):
                    series_por[t] = serie
                    de_stooq.append(fuente_r)
    for t, sr in respaldo.items():   # sin nada más nuevo: queda la serie vieja (la página avisa por la fecha)
        series_por.setdefault(t, sr)
    out = {}
    missing = []
    for gname, items in groups.items():
        rows = []
        for it in items:
            series = series_por.get(it["yahoo"])
            if not series:
                missing.append(it["yahoo"])
                rows.append({**_meta(it), "last": None})
                continue
            ch = changes_from_series(series)
            if it["yahoo"] == "^MERV" and len(series) > 1 and (date.fromisoformat(series[-1][0]) - date.fromisoformat(series[-2][0])).days > 6:
                ch["d"] = None   # hueco en la serie (cambio de índice): no es la variación de un día
            ultimos = [v for _, v in series[-252:]]
            ch["dd52"] = (ch["last"] / max(ultimos) - 1) * 100 if ultimos else None
            cx = contexto(series, puntos=30)
            if cx:
                ch["p12"], ch["spark"] = cx["pctl12"], cx["serie"]
            rows.append({**_meta(it), **ch})
        out[gname] = rows
    if len(missing) > len(tickers) / 2:
        raise RuntimeError(f"Yahoo y Stooq sin datos para {len(missing)} de {len(tickers)} símbolos")
    if missing:
        log.warning("sin datos: %s", missing)
    fuente = "Yahoo Finance (yfinance), demora ~15 min"
    if de_stooq:
        cuenta = {f: de_stooq.count(f) for f in sorted(set(de_stooq))}
        fuente += " · respaldo " + ", ".join(f"{f} para {n}" for f, n in cuenta.items())
        log.warning("respaldo de Yahoo: %s", cuenta)
    if de_merval:
        fuente += f" · MSCI Merval: {de_merval} (hasta el 16/10/26, S&P Merval en la base del índice nuevo)"
    return out, fuente


# lo que se ve de cada fuente del Merval y del ETF, para revisar desde afuera (history/diagnostico.json)
DIAG = {}


def _rava_titulo(nombre):
    """(valor, variación %) del título de la página pública de Rava: 'MERVAL Indice Merval $81.255 (0,00%) | ...'.
    El número puede venir sin decimales. Devuelve también el título, para el diagnóstico."""
    html = http_get(f"https://www.rava.com/perfil/{nombre}", as_json=False, timeout=15, retries=0).text
    t = re.search(r"<title>([^<]*)</title>", html, re.I)
    titulo = t.group(1).strip()[:160] if t else f"sin título ({len(html)} caracteres)"
    m = re.search(r"\$\s*([\d.]+(?:,\d+)?)\s*\(([+-]?[\d.,]+)\s*%\)", titulo)
    if not m:
        return None, None, titulo
    a_num = lambda x: float(x.replace(".", "").replace(",", "."))  # noqa: E731
    return a_num(m.group(1)), a_num(m.group(2)), titulo


def _merval_rava():
    """(fecha, valor) del MSCI Merval desde la página pública de Rava (perfil/MERVAL). Respaldo cuando Yahoo y BYMA
    no lo dan. Se anota el título leído en el diagnóstico."""
    try:
        v, _, titulo = _rava_titulo("MERVAL")
        DIAG.setdefault("rava", {})["MERVAL"] = titulo
    except Exception as e:  # noqa: BLE001
        DIAG.setdefault("rava", {})["MERVAL"] = f"error: {str(e)[-120:]}"
        log.warning("Merval Rava: %s", e)
        return None
    if v and 2e4 < v < 1e6:   # escala del MSCI Merval (base 100.000)
        return today_ar().isoformat(), v
    log.warning("Merval Rava: valor no reconocido en '%s'", titulo)
    return None


def _etf_rava():
    """Fila del ETF del MSCI Merval (símbolo MERV) desde Rava, cuando data912 no lo tiene."""
    try:
        v, var, titulo = _rava_titulo("MERV")
        DIAG.setdefault("rava", {})["MERV"] = titulo
    except Exception as e:  # noqa: BLE001
        DIAG.setdefault("rava", {})["MERV"] = f"error: {str(e)[-120:]}"
        return None
    if not v or re.search(r"[IÍ]ndice", titulo, re.I):   # que no sea la página del índice
        return None
    return {"symbol": "MERV", "c": v, "pct_change": var, "v": None}


def _merval_vivo():
    """(fecha, valor) del MSCI Merval en el panel de índices de BYMA, o None."""
    import requests
    from common import UA
    from common import BYMA_CC
    if BYMA_CC.abierto():
        return None
    try:   # un solo intento corto: si BYMA no responde, la corrida de precios no puede quedar esperando
        r = requests.post(f"{BYMA_FREE}/index-price", json={"page_size": 500, "Content-Type": "application/json"},
                          headers={**UA, "Content-Type": "application/json"}, timeout=10)
        r.raise_for_status()
        js = r.json()
        filas = js if isinstance(js, list) else (js.get("data") or [])
    except Exception as e:  # noqa: BLE001
        log.warning("índices BYMA: %s", e)
        return None
    def es_merval(it):
        txt = f"{it.get('symbol', '')} {it.get('description', '')}".upper()
        if re.search(r"USD|D[OÓ]LAR|U\$S", txt):   # la versión en dólares del índice también arranca en 100.000
            return False
        return it.get("symbol") == "M" or re.fullmatch(r"\s*(S&P\s*|MSCI\s*)?MERVAL\s*", str(it.get("description") or "").upper()) or (
            "MERVAL" in txt and not re.search(r"ARGENTINA|GENERAL|BURCAP|\bM\.AR\b|USD|D[OÓ]LAR|U\$S", txt))
    for it in filas:
        v = num(it.get("price") or it.get("trade") or it.get("closingPrice"))
        if es_merval(it) and v and 2e4 < v < 1e6:   # escala del MSCI Merval (base 100.000)
            return today_ar().isoformat(), v
    return None


def _meta(it):
    return {k: it[k] for k in ("id", "nombre", "unidad", "cedear", "sector") if k in it}


# ---------- Dólares (dolarapi) ----------

def _dolares_argentinadatos():
    """Respaldo: último dato de cada casa en argentinadatos, con el mismo formato que dolarapi."""
    rows = http_get("https://api.argentinadatos.com/v1/cotizaciones/dolares", timeout=40)
    ult = {}
    for r in rows:
        if r.get("casa") and (r["casa"] not in ult or r["fecha"] > ult[r["casa"]]["fecha"]):
            ult[r["casa"]] = r
    return [{"casa": k, "compra": v.get("compra"), "venta": v.get("venta"), "fechaActualizacion": v.get("fecha")} for k, v in ult.items()]


def dolares():
    fuente = "dolarapi.com (secundaria)"
    try:
        rows = http_get("https://dolarapi.com/v1/dolares")
        if not rows or not any(r.get("casa") == "mayorista" for r in rows):
            raise RuntimeError("dolarapi sin mayorista")
    except Exception as e:  # noqa: BLE001
        log.warning("dolarapi: %s; uso argentinadatos", e)
        rows = _dolares_argentinadatos()
        fuente = "argentinadatos.com (respaldo; dolarapi no respondió)"
    by = {r["casa"]: r for r in rows}
    hist = read_json(HIST / "dolares.json", {}) or {}
    names = [("mayorista", "Mayorista (A3500)"), ("bolsa", "MEP"), ("contadoconliqui", "CCL"),
             ("blue", "Blue"), ("cripto", "Cripto"), ("oficial", "Oficial minorista")]
    out = []
    for casa, nombre in names:
        r = by.get(casa)
        if not r:
            continue
        last = num(r.get("venta"))
        hoy = today_ar().isoformat()
        serie = {**{d: v for d, v in hist.get(casa, {}).items() if d < hoy}, hoy: last}
        ch = changes_from_series(sorted(serie.items())) if last else None
        out.append({"id": casa, "nombre": nombre, "compra": num(r.get("compra")), "venta": last,
                    "hora": r.get("fechaActualizacion"), **({k: ch[k] for k in ("d", "w", "m", "y")} if ch else {})})
    v = {r["id"]: r["venta"] for r in out}
    a3500 = v.get("mayorista")
    brechas = {
        "ccl_a3500": pct(v.get("contadoconliqui"), a3500),
        "mep_a3500": pct(v.get("bolsa"), a3500),
        "ccl_mep": pct(v.get("contadoconliqui"), v.get("bolsa")),
    }
    return {"cotizaciones": out, "brechas": brechas}, fuente


# ---------- Mercado argentino (data912) ----------

BYMA_FREE = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free"
# panel de BYMA equivalente a cada lista de data912 (mep/ccl implícitos no tienen equivalente)
BYMA_PANELES = {"/live/arg_bonds": ["public-bonds"], "/live/arg_notes": ["lebacs"],
                "/live/arg_stocks": ["leading-equity", "general-equity"], "/live/arg_cedears": ["cedears"]}
RESPALDOS = set()  # qué listas vinieron de BYMA en esta corrida


def _byma_panel(panel):
    import requests
    from common import UA
    from common import BYMA_CC
    verify = True
    for intento in range(2):
        BYMA_CC.control()
        try:
            r = requests.post(f"{BYMA_FREE}/{panel}", json={"page_size": 5000, "Content-Type": "application/json"},
                              headers={**UA, "Content-Type": "application/json"}, timeout=25, verify=verify)
            r.raise_for_status()
            BYMA_CC.ok()
            js = r.json()
            return js if isinstance(js, list) else (js.get("data") or [])
        except requests.exceptions.SSLError:
            verify = False
        except Exception as e:  # noqa: BLE001
            BYMA_CC.falla(e)
            if intento or BYMA_CC.abierto():
                raise
            log.warning("BYMA %s: %s", panel, e)


def _desde_byma(path):
    """Lista con el formato de data912 (symbol, c, pct_change, v) armada con los paneles públicos de BYMA.
    Se prefiere la liquidación a 24 h; si un papel sólo opera en contado, se toma esa."""
    filas = {}
    for panel in BYMA_PANELES.get(path, []):
        for it in _byma_panel(panel) or []:
            sym, liq = it.get("symbol"), str(it.get("settlementType"))
            if not sym or liq not in ("1", "2"):
                continue
            if sym in filas and not (filas[sym]["_liq"] == "1" and liq == "2"):
                continue
            ult = it.get("trade") or it.get("closingPrice") or it.get("previousClosingPrice")
            prev = it.get("previousClosingPrice")
            filas[sym] = {"symbol": sym, "c": ult, "v": it.get("volumeAmount") or it.get("volume") or 0, "_liq": liq,
                          "pct_change": (ult / prev - 1) * 100 if ult and prev else None}
    if not filas:
        raise RuntimeError(f"BYMA sin datos para {path}")
    return list(filas.values())


def _d912(path):
    try:
        rows = http_get(f"{D912}{path}", timeout=25)
        if not isinstance(rows, list) or not rows:
            raise RuntimeError("respuesta vacía")
        return rows
    except Exception as e:  # noqa: BLE001
        if path not in BYMA_PANELES:
            raise
        log.warning("data912 %s: %s; uso BYMA", path, e)
        RESPALDOS.add(path)
        return _desde_byma(path)


def _ajustar_splits(serie):
    """Corrige splits y cambios de ratio: si entre dos cierres seguidos el precio se divide o multiplica
    por más de 2 (algo que no pasa con un movimiento real de un día), reescala la historia anterior."""
    fechas = sorted(serie)
    vals = [serie[f] for f in fechas]
    for i in range(len(vals) - 1, 0, -1):
        a, b = vals[i - 1], vals[i]
        if a and b and (b / a < 0.5 or b / a > 2):
            r = b / a
            for j in range(i):
                vals[j] = vals[j] * r if vals[j] else vals[j]
    return dict(zip(fechas, vals))


def _ar_hist():
    hist = read_json(HIST / "ar_closes.json", {}) or {}
    return {t: _ajustar_splits(s) for t, s in hist.items()}


def _chg(hist, ticker, last):
    hoy = today_ar().isoformat()
    serie = _ajustar_splits({**{d: v for d, v in hist.get(ticker, {}).items() if d < hoy}, hoy: last})
    ch = changes_from_series(sorted(serie.items())) if last else None
    return {k: ch[k] for k in ("w", "m", "y", "sd")} if ch else {}


def _vol(r):
    return num((r or {}).get("v"))


def _marcar_operados(rows, campo="vol"):
    """Marca `opero` en cada fila (si hubo volumen en la rueda). Si casi nadie operó todavía (antes de la
    apertura o un feriado), no marca nada: sería avisar que no operó algo que todavía no podía operar."""
    con_precio = [r for r in rows if r.get("precio", r.get("usd")) is not None]
    n = sum(1 for r in con_precio if (r.get(campo) or 0) > 0)
    hay_rueda = con_precio and n >= 0.3 * len(con_precio)
    for r in rows:
        r["opero"] = ((r.get(campo) or 0) > 0) if hay_rueda else None
    return rows


def _usd_ticker(t):
    """Especie en dólares MEP. Los BOPREAL usan otra raíz: BPOA7 -> BPA7D."""
    m = re.fullmatch(r"BPO([A-D]\d)", t)
    return f"BP{m.group(1)}D" if m else t + "D"


def _metricas_on(info, precio_usd, settle):
    """TIR, duration, flujo y condiciones de una ON a partir del flujo de Rava (pagos futuros por 100 VN)."""
    from datetime import date as _date
    fl = [(_date.fromisoformat(f), float(i), float(a)) for f, i, a in (info.get("flujos") or [])]
    fut = [x for x in fl if x[0] > settle and (x[1] + x[2]) > 0]   # sin filas en cero (períodos sin pago)
    if not fut:
        return {}
    by = info.get("byma") or {}
    # ley: el ISIN local empieza con AR; uno internacional (US…, XS…) es una emisión bajo ley extranjera (casi siempre Nueva York)
    isin = by.get("codigoIsin") or None
    ley_on = None if not isin else "Argentina" if str(isin).upper().startswith("AR") else "Nueva York (emisión internacional)"
    out = {"flujos": None, "ley": None if not isin else ("Local" if ley_on == "Argentina" else "NY"), "cond": {"fuente": info.get("fuente"), "vto": fut[-1][0].isoformat(),
                                    "emision": str(by.get("fechaEmision") or "")[:10] or None,
                                    "interes": by.get("interes"), "amortizacion": by.get("formaAmortizacion") or by.get("amortizacion"),
                                    "moneda": info.get("moneda") or by.get("moneda"),
                                    "ley": ley_on, "isin": isin, "emitido": by.get("montoNominal"), "emisor": by.get("emisor")},
           "vto": fut[-1][0].isoformat()}
    # lo ya amortizado y la fecha del último pago no vienen en el flujo: se reconstruyen para el residual y el corrido
    residual = sum(a for _, _, a in fut)
    paso = (fut[1][0] - fut[0][0]) if len(fut) > 1 else timedelta(days=182)
    prev_d = fut[0][0] - paso
    while prev_d > settle:   # primer cupón largo: el pago anterior tiene que quedar antes de la liquidación
        prev_d -= paso
    previo = (prev_d, 0.0, max(0.0, 100 - residual))
    flows = [previo] + fut
    out["flujos"] = bonds.tabla_flujos(flows, settle)
    if info.get("moneda") == "pesos" or not precio_usd:
        return out
    m = bonds.bond_metrics(flows, precio_usd, settle)
    if m and -20 < m["tir"] < 60:
        out.update(m)
    return out


def ar_market():
    a = CFG["argentina"]
    bonds_rows = _d912("/live/arg_bonds")
    notes_rows = _d912("/live/arg_notes")
    px = {r["symbol"]: r for r in bonds_rows + notes_rows}
    hist = _ar_hist()
    settle = bonds.settle_date(today_ar())
    flows_by_ticker, fam_by_ticker = {}, {}
    for fam in BONOS["familias"].values():
        fl = bonds.build_flows(fam)
        for t in fam["tickers"]:
            flows_by_ticker[t] = fl
            fam_by_ticker[t] = fam

    def usd_row(t):
        ars, usd = px.get(t), px.get(_usd_ticker(t))
        p_usd = num(usd.get("c")) if usd else None
        vol = num(usd.get("v")) if usd else None
        row = {"ticker": t, "ars": num(ars.get("c")) if ars else None, "usd": p_usd,
               "d": num(usd.get("pct_change")) if usd else None, "vol": vol / 1e6 if vol else None,
               **_chg(hist, _usd_ticker(t), p_usd)}
        if t in flows_by_ticker:
            row["vto"] = flows_by_ticker[t][-1][0].isoformat()
            row["flujos"] = bonds.tabla_flujos(flows_by_ticker[t], settle)
            m = bonds.bond_metrics(flows_by_ticker[t], p_usd, settle) if p_usd else None
            if m:
                row.update(m)
        if t in a["soberanos_usd"]:
            row["ley"] = "NY" if t.startswith("GD") else "Local"
        if t in fam_by_ticker:
            row["cond"] = bonds.condiciones(fam_by_ticker[t], today_ar())
        return row

    soberanos = [usd_row(t) for t in a["soberanos_usd"]]
    bopreal = [usd_row(t) for t in a["bopreal"]]

    pesos = []
    # pagos finales: los calculados solos (scripts/lecaps.py) y, encima, los cargados a mano
    terms_lecap = read_json(HIST / "lecaps_terms.json", {}) or {}
    auto = {t: e["pago_final"] for t, e in terms_lecap.items() if e.get("pago_final")}
    payoffs = {**auto, **BONOS.get("pago_final_pesos", {})}
    for sym, r in px.items():
        mat = bonds.maturity_from_ticker(sym)
        if not mat or mat <= settle:
            continue
        p = num(r.get("c"))
        vol = num(r.get("v"))
        row = {"ticker": sym, "tipo": "LECAP" if sym.startswith("S") else "BONCAP", "precio": p,
               "vto": mat.isoformat(), "dias": (mat - settle).days, "d": num(r.get("pct_change")),
               "pago_final": num(payoffs.get(sym)), "vol": vol / 1e6 if vol else None}
        t = bonds.tem(p, payoffs.get(sym), settle, mat)
        if t:
            row.update(t)
        if payoffs.get(sym):  # un único pago al vencimiento: capital 100 + interés capitalizado
            pf = num(payoffs[sym])
            row["flujos"] = [[mat.isoformat(), 100.0, round(pf - 100, 4), 100.0, round(pf, 4)]]
        e = terms_lecap.get(sym) or {}
        row["cond"] = {"emision": e.get("emision"), "vto": mat.isoformat(), "tem_emision": e.get("tem_emision"),
                       "pago_final": num(payoffs.get(sym)), "fuente": e.get("fuente") or ("carga manual" if sym in BONOS.get("pago_final_pesos", {}) else None)}
        pesos.append(row)
    pesos.sort(key=lambda r: r["vto"])

    # dólar linked: pagan en pesos el valor nominal en dólares al tipo de cambio A3500 del vencimiento
    a35 = ((((read_json(DATA / "daily.json", {}) or {}).get("ar_bcra") or {}).get("data") or {}).get("a3500") or {}).get("valor")
    dl = []
    for sym, r in px.items():
        m_dl = re.fullmatch(r"D(\d{2})([EFMAYJLGSOND])(\d)", sym)
        if not m_dl:
            continue
        mat = bonds.maturity_from_ticker("S" + sym[1:])
        p = num(r.get("c"))
        if not mat or mat <= settle or not p:
            continue
        row = {"ticker": sym, "tipo": "Dólar linked", "precio": p, "vto": mat.isoformat(), "dias": (mat - settle).days,
               "d": num(r.get("pct_change")), "vol": _vol(r)}
        if a35:
            usd = p / a35
            for escala in (1, 100, 0.1):  # precio por 100 VN; si la fuente lo da por 1 o por 1.000 VN, se corrige
                if 40 <= usd * escala <= 130:
                    usd *= escala
                    break
            else:
                usd = None
            if usd:
                tir = (100 / usd) ** (365 / row["dias"]) - 1
                row.update({"precio_usd": usd, "tir": tir * 100, "tna": ((100 / usd) - 1) * 365 / row["dias"] * 100,
                            "flujos": [[mat.isoformat(), 100.0, round(100 - 100, 4), 100.0, 100.0]]})
        dl.append(row)
    dl.sort(key=lambda r: r["vto"])
    _marcar_operados(dl)

    cer_tamar = _cer_tamar(px, settle, a)
    for grupo in (soberanos, bopreal, pesos, [r for r in cer_tamar if r["tipo"] == "CER"], [r for r in cer_tamar if r["tipo"] == "TAMAR"]):
        _marcar_operados(grupo)
    _breakeven(pesos, cer_tamar)

    stocks = {r["symbol"]: r for r in _d912("/live/arg_stocks")}
    acciones = _marcar_operados([{"ticker": t, "precio": num(stocks.get(t, {}).get("c")), "d": num(stocks.get(t, {}).get("pct_change")),
                 "vol": _vol(stocks.get(t)), **_chg(hist, t, num(stocks.get(t, {}).get("c")))} for t in a["acciones"]])
    # panel general: las más operadas (las elige la corrida diaria por monto promedio de 20 ruedas)
    pg = read_json(HIST / "panel_general.json", {}) or {}
    panel = _marcar_operados([{"ticker": t, "precio": num(stocks.get(t, {}).get("c")), "d": num(stocks.get(t, {}).get("pct_change")),
              "vol": _vol(stocks.get(t)), "monto_prom": (pg.get("monto_prom") or {}).get(t),
              **_chg(hist, t, num(stocks.get(t, {}).get("c")))} for t in a.get("panel_lider", [])])
    general = _marcar_operados([{"ticker": t, "nombre": (pg.get("nombres") or {}).get(t), "precio": num(stocks.get(t, {}).get("c")),
                "d": num(stocks.get(t, {}).get("pct_change")), "vol": _vol(stocks.get(t)), "monto_prom": (pg.get("monto_prom") or {}).get(t),
                **_chg(hist, t, num(stocks.get(t, {}).get("c")))} for t in pg.get("tickers", []) if t in stocks])

    # obligaciones negociables más operadas (la lista la arma la corrida diaria): precio en dólares MEP por 100 VN
    on_sel = read_json(HIST / "ons.json", {}) or {}
    on_fl = read_json(HIST / "flujos_ons.json", {}) or {}
    ons_rows = []
    if on_sel.get("tickers"):
        try:
            corp = {r["symbol"]: r for r in _d912("/live/arg_corp")}
        except Exception as e:  # noqa: BLE001
            log.warning("data912 ONs: %s", e)
            corp = {}
        for b in on_sel["tickers"]:
            sp = (on_sel.get("especie") or {}).get(b, b)
            r = corp.get(sp) or {}
            p_ = num(r.get("c"))
            usd = sp.endswith(("D", "C")) and sp != b
            # monto de hoy: especies en dólares (MEP y cable) en US$; la de pesos aparte (la página la pasa al MEP)
            monto_usd = 0.0
            for x in ("O", "D", "C"):
                e_ = corp.get(b + x) or {}
                c_, v_ = num(e_.get("c")) or 0, num(e_.get("v")) or 0
                monto_usd += v_ * c_ / 100 * (1 if x in "DC" else 0)
            o_ = corp.get(b + "O") or {}
            row = {"ticker": sp, "base": b, "especie": sp, "nombre": (on_sel.get("nombres") or {}).get(b) or a.get("nombres_ons", {}).get(b), "usd": p_ if usd else None,
                   "precio": p_, "d": num(r.get("pct_change")), "vol": _vol(r), "tipo": "ON",
                   "monto_usd_dc": monto_usd, "monto_ars_o": (num(o_.get("v")) or 0) * (num(o_.get("c")) or 0) / 100,
                   "monto_prom": (on_sel.get("monto_prom") or {}).get(b), **_chg(hist, sp, p_)}
            try:
                row.update(_metricas_on(on_fl.get(b) or {}, p_ if usd else None, settle))
                if not row.get("nombre") and (row.get("cond") or {}).get("emisor"):
                    row["nombre"] = " ".join(w.capitalize() if len(w) > 3 else w for w in str(row["cond"]["emisor"]).split())
                nom = (row.get("nombre") or "").lower()
                row["sector"] = next((sec for k, sec in a.get("ons_sectores", {}).items() if k.lower() in nom), None)
            except Exception as e:  # noqa: BLE001
                log.warning("ON %s: %s", b, e)
            ons_rows.append(row)
        _marcar_operados(ons_rows)
    ced = {r["symbol"]: r for r in _d912("/live/arg_cedears")}
    def opcional(path):  # MEP/CCL implícitos: sin equivalente en BYMA; si data912 no responde, quedan vacíos
        try:
            return _d912(path)
        except Exception as e:  # noqa: BLE001
            log.warning("data912 %s: %s", path, e)
            return []
    mep = {r.get("ticker"): r for r in opcional("/live/mep")}
    ccl = {r.get("ticker_ar") or r.get("ticker"): r for r in opcional("/live/ccl")}
    mega, cedear_auto = {}, {}
    for g in ("megacaps_eeuu", "megacaps_global", "empresas_seleccion"):
        for it in CFG["mercados"].get(g, []):
            t = it.get("cedear")
            if not t and it.get("yahoo") in ced:   # empresa sin CEDEAR cargado: si aparece uno con su ticker, se toma solo
                t = cedear_auto[it["id"]] = it["yahoo"]
            if t and t in ced:
                mega[t] = {"precio": num(ced[t].get("c")), "d": num(ced[t].get("pct_change")),
                           "ccl": num((ccl.get(t) or {}).get("CCL_close") or (ccl.get(t) or {}).get("CCL_mark"))}
    cedears = []
    for t in a["cedears"]:
        c = ced.get(t, {})
        cedears.append({"ticker": t, "precio": num(c.get("c")), "d": num(c.get("pct_change")), "vol": _vol(c),
                        **_chg(hist, t, num(c.get("c"))),
                        "mep": num((mep.get(t) or {}).get("close") or (mep.get(t) or {}).get("mark")),
                        "ccl": num((ccl.get(t) or {}).get("CCL_close") or (ccl.get(t) or {}).get("CCL_mark"))})

    _marcar_operados(cedears)
    # ETF del MSCI Merval (gForce, Galicia; símbolo MERV en BYMA, en pesos): puede venir en la lista de acciones o en la de CEDEARs
    e = stocks.get("MERV") or ced.get("MERV")
    todos = {**px, **stocks, **ced}
    DIAG["d912_con_MERV"] = {k: {x: v.get(x) for x in ("c", "pct_change", "v")} for k, v in todos.items() if "MERV" in str(k).upper()}
    if not e:   # puede estar en una lista de ETFs: se prueban las posibles (una vez por corrida, rápido)
        for path in ("/live/arg_etfs", "/live/arg_etf", "/live/etfs"):
            try:
                filas = http_get(f"{D912}{path}", timeout=10, retries=0)
                DIAG.setdefault("d912_rutas", {})[path] = f"{len(filas)} filas" if isinstance(filas, list) else str(filas)[:80]
                e = next((r for r in filas if isinstance(r, dict) and r.get("symbol") == "MERV"), None) if isinstance(filas, list) else None
                if e:
                    break
            except Exception as ex:  # noqa: BLE001
                DIAG.setdefault("d912_rutas", {})[path] = f"error: {str(ex)[-80:]}"
        if not e:
            e = _etf_rava()
    etf = {"ticker": "MERV", "precio": num(e.get("c")), "d": num(e.get("pct_change")), "vol": _vol(e),
           **_chg(hist, "MERV", num(e.get("c")))} if e and num(e.get("c")) else None
    # guardar cierres del día para calcular variaciones semanales/mensuales/anuales (sólo días hábiles)
    import feriados
    today = today_ar().isoformat()
    if not feriados.es_habil(today_ar()):
        today = None
    for r in (soberanos + bopreal) if today else []:
        if r.get("usd"):
            hist.setdefault(_usd_ticker(r["ticker"]), {})[today] = r["usd"]
    for r in (acciones + panel + general + cedears + ([etf] if etf else [])) if today else []:
        if r.get("precio"):
            hist.setdefault(r["ticker"], {})[today] = r["precio"]
    for r in ons_rows if today else []:
        if r.get("precio"):
            hist.setdefault(r["especie"], {})[today] = r["precio"]
    write_json(HIST / "ar_closes.json", _trim(hist))
    write_json(HIST / "diagnostico_etf.json", {"fecha": now_iso(), "d912_con_MERV": DIAG.get("d912_con_MERV"), "d912_rutas": DIAG.get("d912_rutas"),
                                               "rava_MERV": (DIAG.get("rava") or {}).get("MERV"), "etf": etf})

    # papeles vencidos: dejan de mostrarse solos (aunque sigan en la lista de config/instruments.json)
    def vigente(r):
        v = r.get("vto") or (r.get("cond") or {}).get("vto")
        return not v or v >= today_ar().isoformat()
    vencidos = [r["ticker"] for g in (soberanos, bopreal, pesos, cer_tamar, dl) for r in g if not vigente(r)]
    if vencidos:
        log.info("vencidos, fuera de las tablas: %s", vencidos)
    soberanos, bopreal, pesos, cer_tamar, dl = ([r for r in g if vigente(r)] for g in (soberanos, bopreal, pesos, cer_tamar, dl))
    return {"soberanos": soberanos, "bopreal": bopreal, "pesos_fija": pesos, "cer_tamar": cer_tamar, "dolar_linked": dl, "a3500_ref": a35,
            "etf_merval": etf, "cedear_auto": cedear_auto, "vencidos": vencidos, "ons": ons_rows,
            "acciones": acciones, "panel_lider": panel, "panel_general": general, "cedears": cedears,
            "nombres": {**{t: e.get("nombre") for t, e in a.get("empresas", {}).items()}, **(pg.get("nombres") or {})},
            "adr_local": {e["adr"]: t for t, e in a.get("empresas", {}).items() if e.get("adr")}, "cedears_mega": mega, "sectores": a.get("sectores", {}), "liquidacion": settle.isoformat()}, \
        ("data912.com (secundaria)" if not RESPALDOS else "BYMA open data (respaldo; data912 no respondió)") + "; TIR y TEM: cálculo propio"


def _cer_tamar(px, settle, a):
    """Lista curada de bonos CER (con TIR real) y TAMAR (solo precio)."""
    daily = read_json(DATA / "daily.json", {}) or {}
    cer_t10 = (((daily.get("ar_bcra") or {}).get("data") or {}).get("cer_t10") or {}).get("valor")
    out = []
    # bonos CER: los de la lista curada más los que se dieron de alta solos (scripts/lecaps.py)
    auto = {t: e for t, e in (read_json(HIST / "cer_terms.json", {}) or {}).items()
            if e.get("cer_inicial") and e.get("vto", "") > settle.isoformat()}
    lista = list(dict.fromkeys(a.get("cer", []) + sorted(auto, key=lambda t: auto[t]["vto"])))
    for t in lista:
        r = px.get(t, {})
        p = num(r.get("c"))
        if t not in a.get("cer", []) and not p:
            continue
        row = {"ticker": t, "tipo": "CER", "precio": p, "d": num(r.get("pct_change")), "vol": _vol(r)}
        fam = BONOS.get("cer", {}).get(t)
        if not fam and t in auto:
            e = auto[t]
            fam = {"cer_inicial": e["cer_inicial"], "pago_mes_dia": [e["vto"][5:]],
                   "amortizacion": {"primera": e["vto"], "cuotas_pct": 100.0, "n": 1}, "cupones": [[e["emision"], 0.0]]}
            row["auto"] = True
        if fam:
            fl = bonds.build_flows(fam)
            row["vto"] = fl[-1][0].isoformat()
            row["cond"] = {**bonds.condiciones(fam, today_ar()), "cer_inicial": fam["cer_inicial"]}
            if cer_t10:
                row["flujos"] = bonds.tabla_flujos(fl, settle, cer_t10 / fam["cer_inicial"])
                row["coef_cer"] = cer_t10 / fam["cer_inicial"]
            if p and cer_t10:
                coef = cer_t10 / fam["cer_inicial"]
                m = bonds.bond_metrics(fl, p / coef, settle)
                if m and -50 < (m.get("tir") or 0) < 100:  # una TIR absurda indica un precio de otra especie
                    row.update({"tir": m["tir"], "dur_mod": m["dur_mod"], "coef_cer": coef,
                                "dias_vto": m["dias_vto"], "dias_prox": m["dias_prox"]})
        out.append(row)
    # bonos TAMAR: pago final proyectado (scripts/tamar.py, corrida diaria) → TIR con el precio de ahora
    terms = read_json(HIST / "tamar_terms.json", {}) or {}
    for t in sorted(set(a.get("tamar", [])) | set(terms), key=lambda x: (terms.get(x) or {}).get("vto") or "9"):
        r = px.get(t, {})
        p = num(r.get("c"))
        e = terms.get(t) or {}
        if t not in a.get("tamar", []) and not p:
            continue
        row = {"ticker": t, "tipo": "TAMAR", "precio": p, "d": num(r.get("pct_change")), "vol": _vol(r), "vto": e.get("vto")}
        if e.get("vto"):
            row["dias_vto"] = (date.fromisoformat(e["vto"]) - settle).days
            row["cond"] = {"emision": e.get("emision"), "vto": e["vto"], "margen": e.get("margen"), "tamar_prom": e.get("tamar_prom"),
                           "tamar_publicada": e.get("tamar_publicada"), "tamar_ultima": e.get("tamar_ultima"),
                           "dias_publicados": e.get("dias_publicados"), "dias_totales": e.get("dias_totales"),
                           "tem": e.get("tem"), "pago_final": e.get("pago_final"), "valor_tecnico": e.get("valor_tecnico")}
        pf = e.get("pago_final")
        if pf and p and row.get("dias_vto", 0) > 0:
            g = pf / p
            row.update({"tir": (g ** (365 / row["dias_vto"]) - 1) * 100, "tna": (g - 1) * 365 / row["dias_vto"] * 100,
                        "tem_mercado": (g ** (30 / row["dias_vto"]) - 1) * 100, "pago_final": pf,
                        "paridad": p / e["valor_tecnico"] * 100 if e.get("valor_tecnico") else None,
                        "flujos": [[e["vto"], 100.0, round(pf - 100, 4), 100.0, round(pf, 4)]]})
        out.append(row)
    return out


def _breakeven(pesos, cer):
    """Inflación implícita: compara la TEM de cada letra a tasa fija con la tasa real CER del mismo plazo
    (interpolada linealmente en días sobre la curva CER)."""
    pts = sorted((r["dias_vto"], r["tir"]) for r in cer if r.get("tir") is not None and r.get("dias_vto"))
    if len(pts) < 2:
        return
    for r in pesos:
        if r.get("tem") is None:
            continue
        d = r["dias"]
        if d <= pts[0][0]:
            real = pts[0][1]
        elif d >= pts[-1][0]:
            real = pts[-1][1]
        else:
            for (d0, y0), (d1, y1) in zip(pts, pts[1:]):
                if d0 <= d <= d1:
                    real = y0 + (y1 - y0) * (d - d0) / (d1 - d0)
                    break
        real_tem = (1 + real / 100) ** (30 / 365) - 1
        r["tem_real_cer"] = real_tem * 100
        r["inflacion_implicita"] = ((1 + r["tem"] / 100) / (1 + real_tem) - 1) * 100


def _trim(hist, keep=400):
    cutoff = (today_ar().toordinal() - keep)
    for t, s in hist.items():
        hist[t] = {d: v for d, v in s.items() if datetime.strptime(d, "%Y-%m-%d").toordinal() >= cutoff}
    return hist


# ---------- Probabilidades FOMC (Kalshi) ----------

def _kalshi_price(m):
    """Probabilidad implícita: punto medio entre compra y venta; si no hay puntas, último precio."""
    bid, ask = num(m.get("yes_bid_dollars")), num(m.get("yes_ask_dollars"))
    if bid is None and m.get("yes_bid") is not None:
        bid, ask = num(m.get("yes_bid")) / 100, num(m.get("yes_ask")) / 100 if m.get("yes_ask") is not None else None
    if bid is not None and ask is not None and ask > 0:
        return (bid + ask) / 2
    last = num(m.get("last_price_dollars"))
    if last is None and m.get("last_price") is not None:
        last = num(m["last_price"]) / 100
    return last


# ---------- Cauciones en pesos (1, 7 y 14 días) ----------

PLAZOS_CAUCION = (1, 7, 14)


def _caucion_rava(dias):
    """La página pública de Rava publica la TNA de cada plazo en el título:
    'CAUCION 7D Caución a 7 días $19,10 (-3,50%)'. Es la fuente principal: se lee sólo ese dato."""
    html = http_get(f"https://www.rava.com/perfil/CAUCION%20{dias}D", as_json=False, timeout=20).text
    m = re.search(r"<title>[^<]*?Cauci[oó]n a\s+(\d+)\s+d[ií]as?\s*\$?\s*([\d.,]+)\s*\((-?[\d.,]+)%\)", html, re.I)
    if not m or int(m.group(1)) != dias:
        raise RuntimeError(f"no se encontró la tasa de {dias} días en Rava")
    tna = float(m.group(2).replace(".", "").replace(",", "."))
    var = float(m.group(3).replace(".", "").replace(",", "."))
    return tna, var


def _cauciones_byma():
    """Respaldo: panel de cauciones de BYMA open data (tasa en pesos por plazo en días)."""
    for panel in ("cauciones", "repos", "caucion"):
        try:
            filas = _byma_panel(panel) or []
        except Exception as e:  # noqa: BLE001
            log.warning("BYMA %s: %s", panel, e)
            continue
        out = {}
        for it in filas:
            if (it.get("denominationCcy") or "ARS") != "ARS":
                continue
            dias = it.get("daysToMaturity") or it.get("term") or it.get("plazo")
            tasa = it.get("trade") or it.get("closingPrice") or it.get("vwap")
            if dias and tasa and int(dias) in PLAZOS_CAUCION:
                t = float(tasa)
                out[int(dias)] = (t * 100 if t < 2 else t, None)  # BYMA la da como fracción (0,201 = 20,1%)
        if out:
            return out
    return {}


def cauciones():
    out = []
    byma = None
    for d in PLAZOS_CAUCION:
        try:
            tna, var = _caucion_rava(d)
        except Exception as e:  # noqa: BLE001
            log.warning("caución %sd: %s", d, e)
            if byma is None:
                byma = _cauciones_byma()
            if d not in byma:
                continue
            tna, var = byma[d][0], 0.0
        prev = tna / (1 + var / 100) if var is not None and var > -100 else None
        out.append({"plazo": d, "tna": tna, "d_pb": (tna - prev) * 100 if prev else None,
                    "tem": ((1 + tna / 100 * d / 365) ** (30 / d) - 1) * 100,
                    "tea": ((1 + tna / 100 * d / 365) ** (365 / d) - 1) * 100})
    if not out:
        raise RuntimeError("sin datos de cauciones")
    return out, "Rava Bursátil (tasas de BYMA, secundaria)" + (" · BYMA open data como respaldo" if byma else "")


def fed_probs():
    url = "https://api.elections.kalshi.com/trade-api/v2/events"
    js = http_get(url, params={"series_ticker": "KXFED", "status": "open", "with_nested_markets": "true", "limit": 10})
    events = js.get("events", [])
    out = []
    for ev in events:
        pts = []
        for m in ev.get("markets", []):
            strike = num(m.get("floor_strike"))
            p = _kalshi_price(m)
            if strike is not None and p is not None and m.get("strike_type", "greater") in ("greater", "greater_or_equal"):
                pts.append((strike, p))
        pts.sort()
        if not pts or (ev.get("strike_date") or "") < now_iso()[:10]:
            continue
        # P(techo > s) no puede subir con s: se fuerza una curva no creciente
        mono, run = [], 1.0
        for s_, p in pts:
            run = min(run, p)
            mono.append((s_, run))
        pts = mono
        # P(tasa > s) para cada umbral -> distribución por tramos
        dist = []
        for i, (s, p) in enumerate(pts):
            nxt = pts[i + 1][1] if i + 1 < len(pts) else 0.0
            dist.append({"desde": s, "prob": max(p - nxt, 0.0) * 100})
        below = max(1 - pts[0][1], 0.0) * 100
        out.append({"evento": ev.get("event_ticker"), "titulo": ev.get("title"),
                    "fecha": ev.get("strike_date") or ev.get("close_time"),
                    "debajo_de": pts[0][0], "prob_debajo": below, "tramos": dist})
    out.sort(key=lambda e: e.get("fecha") or "")
    if not out:
        raise RuntimeError("Kalshi sin mercados KXFED abiertos")
    return out[:3], "Kalshi (mercado de predicción, secundaria)"


# ---------- Noticias (RSS) ----------

def _norm(t):
    t = unicodedata.normalize("NFKD", t.lower())
    return "".join(ch for ch in t if not unicodedata.combining(ch))


def _news(feeds, claves, n=15):
    claves = [_norm(k) for k in claves]
    items, seen = [], set()
    for f in feeds:
        try:
            d = feedparser.parse(f["url"], agent="Mozilla/5.0")
            for e in d.entries[:30]:
                titulo, fuente = (e.get("title") or "").strip(), f["fuente"]
                if "news.google.com" in f["url"] and " - " in titulo:   # Google Noticias: "Título - Medio"
                    titulo, fuente = titulo.rsplit(" - ", 1)
                if not titulo or titulo in seen:
                    continue
                if f.get("filtrar", True) and not any(k in _norm(titulo) for k in claves):
                    continue
                seen.add(titulo)
                t = e.get("published_parsed") or e.get("updated_parsed")
                ts = datetime.fromtimestamp(calendar.timegm(t), tz=timezone.utc).astimezone(AR_TZ).isoformat() if t else None
                items.append({"titulo": titulo, "url": e.get("link"), "fuente": fuente, "hora": ts})
        except Exception as ex:  # noqa: BLE001
            log.warning("RSS %s: %s", f["fuente"], ex)
    items.sort(key=lambda i: i["hora"] or "", reverse=True)
    return items[:n]


def news():
    n = CFG["noticias"]
    us, ar = _news(n["eeuu"], n.get("claves_eeuu", [])), _news(n["argentina"], n.get("claves_argentina", []))
    if not us and not ar:
        raise RuntimeError("ningún RSS respondió")
    return {"eeuu": us, "argentina": ar}, "RSS de cada medio"


if __name__ == "__main__":
    run_blocks(DATA / "prices.json", {
        "markets": markets,
        "dolares": dolares,
        "ar_market": ar_market,
        "fed_probs": fed_probs,
        "cauciones": cauciones,
        "news": news,
    })
    log.info("prices.json actualizado %s", now_iso())
