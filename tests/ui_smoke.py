"""Prueba de la página: abre cada pestaña en un navegador sin pantalla con los datos de una carpeta
(por defecto, los de la corrida simulada) y falla si hay errores de JavaScript o algún bloque no se pudo dibujar.

Uso: python tests/ui_smoke.py [carpeta_con_prices.json_y_daily.json]"""
import functools
import http.server
import shutil
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DATOS = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "tests" / "out"
VISTAS = ["resumen", "macro/argentina", "macro/eeuu", "renta/dolares", "renta/pesos", "renta/ons",
          "acciones/argentina", "acciones/empresas", "mercados", "calendario"]


def main():
    web = Path(tempfile.mkdtemp())
    for f in ("index.html", "app.js", "style.css"):
        shutil.copy(ROOT / "docs" / f, web / f)
    (web / "data").mkdir()
    for f in ("prices.json", "daily.json"):
        shutil.copy(DATOS / f, web / "data" / f)
    class Silencioso(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    h = functools.partial(Silencioso, directory=str(web))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}/index.html"
    fallas = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": 1440, "height": 900})
        pg.route("**/fonts.googleapis.com/**", lambda r: r.abort())   # sin internet en la prueba
        pg.on("pageerror", lambda e: fallas.append(f"error de JavaScript: {e}"))
        for v in VISTAS:
            pg.goto(f"{base}#{v}")
            pg.wait_for_function("document.querySelector('#view') && document.querySelector('#view').children.length > 0", timeout=15000)
            pg.wait_for_timeout(400)
            for x in pg.evaluate("window.__errUI || []"):
                fallas.append(f"{v}: {x}")
            print(f"ok  #{v}" if not any(f.startswith(v + ":") for f in fallas) else f"MAL #{v}")
        # una ficha de bono y el cambio de subpestaña con el teclado
        pg.goto(f"{base}#renta/dolares"); pg.wait_for_timeout(500)
        fila = pg.query_selector("tr[data-tk]")
        if fila:
            fila.click(); pg.wait_for_timeout(400)
            if pg.is_hidden("#ficha"):
                fallas.append("la ficha de bono no se abrió")
        pg.keyboard.press("Escape"); pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(300)
        if pg.evaluate("location.hash") != "#renta/pesos":
            fallas.append("la flecha → no pasó a la subpestaña siguiente")
        b.close()
    srv.shutdown()
    if fallas:
        print("FALLAS:\n  " + "\n  ".join(fallas))
        sys.exit(1)
    print("página: sin errores")


if __name__ == "__main__":
    main()
