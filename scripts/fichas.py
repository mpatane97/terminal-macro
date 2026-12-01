"""Historia de un año de cada bono y letra argentina, para la ficha (gráfico y variaciones).

Fuente: serie histórica diaria de BYMA (la misma del gráfico de su sitio, liquidación T+1).
Respaldo para bonos en dólares: los cierres guardados en history/ar_closes.json (data912).
Con cada precio se calcula la métrica del día: TIR (dólares y BOPREAL), TEM (LECAP/BONCAP),
TIR real (CER, con el CER t-10 hábiles de esa fecha) y TIR en dólares (dólar linked, con el A3500 de esa fecha).
Escribe un archivo por papel en <datos>/fichas/<TICKER>.json; la página lo pide solo al abrir la ficha.
"""
import bisect
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import bonds
import feriados
from common import http_get, log, now_iso, num

BYMA_HIST = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/chart/historical-series/history"
AR = timezone(timedelta(hours=-3))


# BYMA responde 503 si recibe muchos pedidos juntos: como mucho 4 a la vez entre todos los bloques
# (fichas de bonos, fichas de acciones e historia de precios corren en paralelo).
_BYMA_SEM = __import__("threading").Semaphore(4)


def historia_byma(simbolo, dias=380, plazo=" 24HS", intentos=3, timeout=15):
    """[(fecha, cierre, volumen)] de la especie en BYMA, plazo 24hs (los índices van sin plazo: plazo="")."""
    import time
    hasta = datetime.now(AR)
    params = {"symbol": f"{simbolo}{plazo}", "resolution": "D",
              "from": int((hasta - timedelta(days=dias)).timestamp()), "to": int(hasta.timestamp())}
    from common import BYMA_CC
    for intento in range(intentos):
        BYMA_CC.control()
        with _BYMA_SEM:
            try:
                js = http_get(BYMA_HIST, params=params, headers={"Accept": "application/json"}, timeout=timeout, retries=0)
                BYMA_CC.ok()
                break
            except Exception as e:  # noqa: BLE001
                BYMA_CC.falla(e)
                if intento == intentos - 1 or BYMA_CC.abierto():
                    raise
        time.sleep(3 * (intento + 1))  # esperar fuera del semáforo, así no frena a los demás
    if not isinstance(js, dict) or js.get("s") != "ok":
        return []
    out = []
    for t, c, v in zip(js.get("t", []), js.get("c", []), js.get("v", []) or [None] * len(js.get("t", []))):
        if c:
            out.append((datetime.fromtimestamp(t, AR).date().isoformat(), float(c), float(v) if v else None))
    return out


# El S&P Merval se publicó hasta el 16/10/2026. Desde el 19/10 el índice lo calcula MSCI ("MSCI Merval"), con base
# 100.000 puntos. Para no perder la historia (variaciones, percentil, Merval en dólares) se encadena: hasta el 16/10 se
# usa el S&P Merval llevado a la base del índice nuevo (su cierre de ese día pasa a valer 100.000).
MERVAL_FIN_SP = "2026-10-16"
MERVAL_SP_CIERRE = 2848945.25   # cierre del S&P Merval el 16/10/2026
MERVAL_BASE_MSCI = 100000.0


def escala_msci(v):
    """Un valor en la escala del MSCI Merval (no del S&P Merval, que estaba en millones)."""
    return v is not None and 2e4 < v < 1e6


def merval_sp_historia(sp_yahoo=None):
    """Historia del S&P Merval hasta el 16/10/2026 (ya no cambia). Se guarda una vez en history/merval_sp.json:
    Yahoo dejó de devolverla (ahora da solo el último valor). Si no está guardada, se baja de Yahoo con fechas
    explícitas o de Stooq; se intenta una vez por día."""
    import json
    from common import HIST, http_get, today_ar
    arch = HIST / "merval_sp.json"
    try:
        g = json.loads(arch.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        g = {}
    serie = dict(g.get("serie") or [])
    serie.update({d: v for d, v in sp_yahoo or [] if d <= MERVAL_FIN_SP and v and v > 1e5})
    if len(serie) < 150 and g.get("intento_v2") != today_ar().isoformat():
        g["intento_v2"] = today_ar().isoformat()
        try:
            import yfinance as yf
            df = yf.download("^MERV", start="2025-06-01", end="2026-10-17", interval="1d", auto_adjust=False, progress=False)
            c = df["Close"]
            c = c.iloc[:, 0] if getattr(c, "ndim", 1) > 1 else c
            serie.update({d.strftime("%Y-%m-%d"): float(v) for d, v in c.dropna().items() if float(v) > 1e5})
        except Exception as e:  # noqa: BLE001
            g["diag_yahoo"] = f"error: {str(e)[-100:]}"
            log.warning("S&P Merval Yahoo: %s", e)
        g["diag"] = {"yahoo": len(serie)}
        for sim in ("^mrv", "^merv", "mrv"):
            if len(serie) >= 150:
                break
            try:
                txt = http_get("https://stooq.com/q/d/l/", params={"s": sim, "i": "d", "d1": "20250601", "d2": "20261016"},
                               as_json=False, timeout=20, retries=1).text
                g["diag"][f"stooq {sim}"] = txt[:80]
                for ln in txt.splitlines()[1:]:
                    pt = ln.split(",")
                    if len(pt) >= 5 and pt[4] and float(pt[4]) > 1e5:
                        serie[pt[0]] = float(pt[4])
            except Exception as e:  # noqa: BLE001
                g["diag"][f"stooq {sim}"] = f"error: {str(e)[-100:]}"
                log.warning("S&P Merval Stooq: %s", e)
        log.info("S&P Merval: %d ruedas guardadas", len(serie))
    g["serie"] = sorted((d, v) for d, v in serie.items() if d <= MERVAL_FIN_SP)
    try:
        HIST.mkdir(parents=True, exist_ok=True)
        arch.write_text(json.dumps(g), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        log.warning("no pude guardar %s: %s", arch, e)
    return g["serie"]


def merval_msci(sp_yahoo, *otras):
    """Serie del Merval en la escala del MSCI Merval. sp_yahoo: [(fecha, valor)] de Yahoo (^MERV); otras: series
    [(fecha, valor)] del índice nuevo (BYMA). Se suman los valores guardados por la corrida de precios.
    Después del 16/10 se acepta solo un valor en la escala nueva y sin saltos de más de 25% contra el anterior."""
    k = MERVAL_BASE_MSCI / MERVAL_SP_CIERRE
    junta = {d: v * k for d, v in merval_sp_historia(sp_yahoo)}
    nuevos = {}
    for serie in (sp_yahoo or [], *otras, sorted(merval_guardado().items())):
        for d, v in serie:
            if d > MERVAL_FIN_SP and escala_msci(v):
                nuevos[d] = v
    for d in sorted(nuevos):
        prev = [x for f, x in junta.items() if f < d]
        if prev and abs(nuevos[d] / prev[-1] - 1) > 0.25:
            log.warning("Merval: descarto %s del %s (salto de más de 25%%)", nuevos[d], d)
            continue
        junta[d] = nuevos[d]
    return sorted(junta.items())


def merval_guardado():
    """{fecha: valor} del Merval guardados por la corrida de precios cuando Yahoo no lo actualiza."""
    import json
    from common import HIST
    try:
        return json.loads((HIST / "merval.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def guardar_merval(valores):
    import json
    from common import HIST
    from datetime import date as _d
    corte = (_d.today() - timedelta(days=400)).isoformat()
    HIST.mkdir(parents=True, exist_ok=True)
    (HIST / "merval.json").write_text(json.dumps(dict(sorted((k, v) for k, v in valores.items() if k >= corte))), encoding="utf-8")


def merval_byma(dias=400):
    """Historia diaria del S&P Merval desde la serie de BYMA (respaldo de Yahoo, que a veces deja de actualizarlo).
    El símbolo del índice en el gráfico de BYMA no está documentado: se prueban los posibles y se acepta el que
    devuelva una serie larga en el nivel del Merval (millones de puntos).
    Se consulta una sola vez por día (history/merval_byma.json), con un intento corto por símbolo: la corrida de
    precios es cada 15 minutos y BYMA a veces no responde; si falla, no se reintenta hasta el día siguiente."""
    import json
    from common import HIST, today_ar
    arch = HIST / "merval_byma.json"
    hoy = today_ar().isoformat()
    try:
        cache = json.loads(arch.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        cache = {}
    if cache.get("consulta") == hoy:
        return [tuple(x) for x in cache.get("serie") or []]
    serie = []
    for sim in ("M", "MERVAL", "S&P MERVAL", "IMV"):
        try:
            filas = historia_byma(sim, dias, plazo="", intentos=1, timeout=12)
        except Exception as e:  # noqa: BLE001  BYMA no responde: no tiene sentido probar los otros símbolos
            log.warning("Merval BYMA (%s): %s", sim, e)
            break
        vals = sorted(c for _, c, _ in filas)
        if len(filas) > 50 and vals[len(vals) // 2] > 2e4:
            serie = [(d, c) for d, c, _ in filas]
            log.info("Merval BYMA: símbolo %s, %d ruedas", sim, len(serie))
            break
    try:
        arch.parent.mkdir(parents=True, exist_ok=True)
        arch.write_text(json.dumps({"consulta": hoy, "serie": serie}), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        log.warning("no pude guardar %s: %s", arch, e)
    return serie


def historia_d912(simbolo, dias=380):
    """[(fecha, cierre, volumen)] desde el histórico de data912 (respaldo de BYMA). Las letras pueden estar como
    bonos o como notas: se prueban las dos listas."""
    corte = (datetime.now(AR) - timedelta(days=dias)).date().isoformat()
    for tipo in ("bonds", "notes"):
        try:
            rows = http_get(f"https://data912.com/historical/{tipo}/{simbolo}", timeout=20, retries=0)
        except Exception:  # noqa: BLE001
            continue
        if isinstance(rows, list):
            out = sorted((str(r.get("date", ""))[:10], float(num(r.get("c"))), num(r.get("v"))) for r in rows
                         if num(r.get("c")) and str(r.get("date", ""))[:10] >= corte)
            if len(out) >= 5:
                return out
    return []


def _valor_al(serie, iso):
    """Último valor de una serie [(fecha, valor)] ordenada con fecha <= iso."""
    i = bisect.bisect_right([d for d, _ in serie], iso)
    return serie[i - 1][1] if i else None


def desajustar(filas, papel, cer=None):
    """La serie de BYMA viene ajustada por los pagos (cada cupón o amortización reescala los precios anteriores,
    como un ajuste por dividendos). Para calcular la TIR de cada día hace falta el precio real: se deshace el ajuste.
    Fecha ex: la primera rueda cuya liquidación (T+1) cae en la fecha de pago o después. Si a es el precio ajustado
    de la rueda anterior a la fecha ex y c el pago, el factor de los precios anteriores es F_antes = F_despues + c / a."""
    flujos = papel.get("flujos")
    if not flujos or papel["clase"] not in ("usd", "cer") or len(filas) < 2:
        return filas
    fechas = [d for d, _, _ in filas]
    liq = [bonds.settle_date(date.fromisoformat(d)).isoformat() for d in fechas]
    pagos = []
    for d, c, a in flujos:
        pago = d
        while not feriados.es_habil(pago):
            pago += timedelta(days=1)
        monto = c + a
        if papel["clase"] == "cer":
            v = cer and _valor_al(cer, feriados.sumar_habiles(pago, -10).isoformat())
            if not v:
                continue
            monto *= v / papel["cer_inicial"]
        ex = next((i for i, l in enumerate(liq) if l >= pago.isoformat()), None)
        if ex and monto > 0:
            pagos.append((ex, monto))
    if not pagos:
        return filas
    factor = [1.0] * len(filas)
    f = 1.0
    for ex, monto in sorted(pagos, reverse=True):
        f += monto / filas[ex - 1][1]
        for i in range(ex):
            factor[i] = f
    return [(d, c * factor[i], v) for i, (d, c, v) in enumerate(filas)]


def _r(x, d):
    return None if x is None else round(x, d)


def metrica(papel, iso, precio, cer=None, a3500=None):
    """Métrica del día para un precio histórico. papel: dict con 'clase' y lo que necesita cada cálculo."""
    if not precio:
        return None
    settle = bonds.settle_date(date.fromisoformat(iso))
    try:
        if papel["clase"] == "usd":
            m = bonds.bond_metrics(papel["flujos"], precio, settle)
            v = m and m["tir"]
            return v if v is not None and -50 < v < 100 else None
        if papel["clase"] == "fija":
            mat = date.fromisoformat(papel["vto"])
            t = bonds.tem(precio, papel["pago_final"], settle, mat)
            return t and t["tem"]
        if papel["clase"] == "cer" and cer:
            c = _valor_al(cer, feriados.sumar_habiles(settle, -10).isoformat())
            m = c and bonds.bond_metrics(papel["flujos"], precio / (c / papel["cer_inicial"]), settle)
            v = m and m["tir"]
            return v if v is not None and -50 < v < 100 else None
        if papel["clase"] == "dl" and a3500:
            a = _valor_al(a3500, iso)
            mat = date.fromisoformat(papel["vto"])
            dias = (mat - settle).days
            if not a or dias <= 0:
                return None
            usd = precio / a
            for escala in (1, 100, 0.1):
                if 40 <= usd * escala <= 130:
                    return ((100 / (usd * escala)) ** (365 / dias) - 1) * 100
    except Exception:  # noqa: BLE001  un día con un precio raro no corta la serie
        return None
    return None


def armar(papeles, cer, a3500, cierres_respaldo, carpeta):
    """papeles: {ticker: {...}}; escribe un JSON por papel. Devuelve resumen."""
    carpeta.mkdir(parents=True, exist_ok=True)
    errores, ok = {}, 0

    def uno(t):
        p = papeles[t]
        fuente = "BYMA (serie histórica 24hs)"
        try:
            filas = historia_byma(p["simbolo"])
        except Exception as e:  # noqa: BLE001
            filas, fuente = [], None
            errores[t] = str(e)[:120]
        if filas:
            filas = desajustar(filas, p, cer)
            exactos = cierres_respaldo.get(p["simbolo"]) or {}
            if exactos:  # bonos en dólares: donde hay cierre guardado de data912 (sin ajustar), se usa ese
                filas = [(d, exactos.get(d) or c, v) for d, c, v in filas]
        if not filas:   # BYMA no respondió: historia de data912 (precios sin ajustar por pagos, no hace falta desajustar)
            filas = historia_d912(p["simbolo"])
            if filas:
                fuente = "data912 (serie histórica)"
                errores.pop(t, None)
        if not filas and cierres_respaldo.get(p["simbolo"]):
            filas = [(d, v, None) for d, v in sorted(cierres_respaldo[p["simbolo"]].items())]
            fuente = "data912 (cierres guardados)"
        if not filas:
            errores.setdefault(t, "sin historia")
            return False
        doc = {"ticker": t, "simbolo": p["simbolo"], "metrica": p.get("metrica"), "fuente": fuente, "updated": now_iso(),
               "f": [d for d, _, _ in filas], "p": [_r(c, 4) for _, c, _ in filas],
               "v": [_r(v, 0) for _, _, v in filas],
               "m": [_r(metrica(p, d, c, cer, a3500), 3) for d, c, _ in filas] if p.get("metrica") else None}
        (carpeta / f"{t}.json").write_text(__import__("json").dumps(doc, separators=(",", ":")), encoding="utf-8")
        return True

    with ThreadPoolExecutor(6) as ex:
        ok = sum(1 for r in ex.map(uno, sorted(papeles)) if r)
    if not ok:
        raise RuntimeError(f"ninguna historia disponible ({len(errores)} errores)")
    # si un papel falla hoy queda su ficha de ayer: solo se avisa si no tiene ficha o tiene más de 3 días
    # (la fecha va dentro de la ficha: la del archivo no sirve, GitHub la renueva en cada corrida)
    avisos = []
    limite = (datetime.now(AR) - timedelta(days=3)).isoformat()
    for t in sorted(errores):
        try:
            ult = __import__("json").loads((carpeta / f"{t}.json").read_text(encoding="utf-8")).get("updated") or ""
        except Exception:  # noqa: BLE001
            ult = ""
        if ult < limite:
            avisos.append(f"Ficha de {t}: sin historia de precios desde hace más de 3 días ({errores[t][:60]})")
    if len(avisos) > 5:   # muchas juntas: casi siempre es la fuente caída; una sola línea
        viejas = [a.split(":")[0].replace("Ficha de ", "") for a in avisos]
        avisos = [f"{len(viejas)} fichas de bonos sin historia nueva desde hace más de 3 días (BYMA no responde): "
                  f"{', '.join(viejas[:8])}{'…' if len(viejas) > 8 else ''}"]
    # métrica (TIR/TEM) de hace 1 semana y 1 mes de cada papel, para dibujar la curva anterior y su cambio
    import json as _json
    atras = {}
    for t in papeles:
        try:
            d = _json.loads((carpeta / f"{t}.json").read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        if not d.get("m") or not d.get("f"):
            continue
        fin = date.fromisoformat(d["f"][-1])
        def al(dias):
            obj = (fin - timedelta(days=dias)).isoformat()
            c = [m for f, m in zip(d["f"], d["m"]) if f <= obj and m is not None]
            return c[-1] if c else None
        atras[t] = {"s": al(7), "m": al(30), "hoy": next((m for m in reversed(d["m"]) if m is not None), None), "fecha": d["f"][-1]}
    return {"papeles": ok, "sin_historia": sorted(errores), "avisos": avisos, "errores": dict(list(errores.items())[:10]), "atras": atras,
            "ley": diferencial_ley(carpeta, papeles)}


def pares_ley(tickers):
    """Pares (ley local, ley NY) del mismo bono: AL30/GD30, ..., AE38/GD38."""
    out = []
    for t in sorted(tickers):
        if t.startswith("GD"):
            loc = "AE38" if t == "GD38" else "AL" + t[2:]
            if loc in tickers:
                out.append((loc, t))
    return out


def diferencial_ley(carpeta, papeles):
    """Historia de la diferencia de TIR ley local − ley NY de cada par (pb), con su contexto de 12 meses.
    Positiva: el bono de ley local rinde más (el mercado cobra un premio por la ley argentina)."""
    import json as _json
    from common import contexto
    out = []
    for loc, ny in pares_ley(set(papeles)):
        try:
            a, b = (_json.loads((carpeta / f"{t}.json").read_text(encoding="utf-8")) for t in (loc, ny))
        except Exception:  # noqa: BLE001
            continue
        mb = dict(zip(b.get("f") or [], b.get("m") or []))
        serie = [(f, (x - mb[f]) * 100) for f, x in zip(a.get("f") or [], a.get("m") or [])
                 if x is not None and mb.get(f) is not None and abs(x - mb[f]) < 10]
        c = contexto(serie)
        if c:
            out.append({"local": loc, "ny": ny, **c})
    return out


def papeles_de(ar_market, bonos_cfg, hoy):
    """Arma la lista de papeles a partir del último prices.json (para tomar los mismos tickers que la página)."""
    flujos = {}
    for fam in bonos_cfg["familias"].values():
        fl = bonds.build_flows(fam)
        for t in fam["tickers"]:
            flujos[t] = fl
    out = {}
    import re
    for r in (ar_market.get("soberanos") or []) + (ar_market.get("bopreal") or []):
        t = r["ticker"]
        m = re.fullmatch(r"BPO([A-D]\d)", t)
        out[t] = {"clase": "usd", "simbolo": f"BP{m.group(1)}D" if m else t + "D", "flujos": flujos.get(t), "metrica": "TIR" if t in flujos else None}
    for r in ar_market.get("pesos_fija") or []:
        out[r["ticker"]] = {"clase": "fija", "simbolo": r["ticker"], "vto": r["vto"], "pago_final": r.get("pago_final"),
                            "metrica": "TEM" if r.get("pago_final") else None}
    for r in ar_market.get("cer_tamar") or []:
        t = r["ticker"]
        fam = (bonos_cfg.get("cer") or {}).get(t)
        if r["tipo"] == "CER" and r.get("coef_cer") and not fam and r.get("cond"):
            c = r["cond"]
            fam = {"cer_inicial": c["cer_inicial"], "pago_mes_dia": [c["vto"][5:]],
                   "amortizacion": {"primera": c["vto"], "cuotas_pct": 100.0, "n": 1}, "cupones": [[c["emision"], 0.0]]}
        if r["tipo"] == "CER" and fam:
            out[t] = {"clase": "cer", "simbolo": t, "flujos": bonds.build_flows(fam), "cer_inicial": fam["cer_inicial"], "metrica": "TIR real"}
        else:
            out[t] = {"clase": "precio", "simbolo": t, "metrica": None}
    for r in ar_market.get("dolar_linked") or []:
        out[r["ticker"]] = {"clase": "dl", "simbolo": r["ticker"], "vto": r["vto"], "metrica": "TIR en US$"}
    return out
