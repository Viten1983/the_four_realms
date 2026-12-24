"""Fabrique l'image du sol du plateau 3D (plateau/frontend/assets/sol/plateau3d.jpg).

Le sol est dessiné une fois pour toutes à partir des tuiles de
plateau/frontend/assets/sol/ (hex_prairie.jpg, hex_collines.jpg, hex_foret.jpg,
hex_montagne.jpg...) : le jeu n'a plus qu'à charger l'image (rapide).
À relancer après avoir changé une tuile ou la carte.

    python tools/cuire_plateau.py

Il faut Playwright et Chrome (pip install playwright).
Le script lance le jeu sur un port libre, ouvre une nouvelle partie en 3D,
fait dessiner le sol par le navigateur, l'enregistre, puis arrête le jeu.
"""
import base64
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "plateau" / "frontend" / "assets" / "sol" / "plateau3d.jpg"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def board_frame(page):
    for _ in range(120):
        for f in page.frames:
            try:
                if f.evaluate("() => typeof window.lwBakeGround === 'function'"):
                    return f
            except Exception:
                pass
        time.sleep(0.5)
    raise SystemExit("Plateau 3D introuvable.")


def main():
    port = free_port()
    server = subprocess.Popen(
        [sys.executable, "-m", "streamlit", "run", str(ROOT / "app.py"),
         "--server.port", str(port), "--server.headless", "true"],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True,
                                        args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            page = browser.new_page(viewport={"width": 1600, "height": 1100})
            for _ in range(60):
                try:
                    page.goto(f"http://localhost:{port}")
                    break
                except Exception:
                    time.sleep(1)
            page.wait_for_selector(".st-key-home_player_name input", timeout=120000)
            page.locator(".st-key-home_player_name input").fill("Atelier")
            page.keyboard.press("Enter"); time.sleep(2)
            page.get_by_role("tab", name="Duel local").first.click(); time.sleep(1)
            page.get_by_role("button", name="Commencer").first.click(); time.sleep(6)
            ready = page.get_by_role("button", name="prêt")
            if ready.count():
                ready.first.click(); time.sleep(4)
            page.wait_for_selector("#lw-announce-veil", state="detached", timeout=60000)
            page.locator(".st-key-lw_view_mode").get_by_text("3D").click()
            frame = board_frame(page)
            print("Dessin du sol...")
            url = frame.evaluate("() => window.lwBakeGround()")
            data = base64.b64decode(url.split(",", 1)[1])
            OUT.write_bytes(data)
            print(f"Écrit {OUT} ({len(data) / 1e6:.1f} Mo)")
            browser.close()
    finally:
        server.terminate()


if __name__ == "__main__":
    os.chdir(ROOT)
    main()
