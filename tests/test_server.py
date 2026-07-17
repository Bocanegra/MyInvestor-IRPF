#!/usr/bin/env python3
from __future__ import annotations

import json
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def request(base: str, path: str, body: dict | None = None) -> dict:
    payload = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        f"{base}{path}",
        data=payload,
        headers={"Content-Type": "application/json"} if payload else {},
    )
    with urllib.request.urlopen(req, timeout=2) as response:
        return json.load(response)


def main() -> int:
    port = free_port()
    with tempfile.TemporaryDirectory() as temporary:
        test_root = Path(temporary) / "app"
        shutil.copytree(ROOT, test_root, ignore=shutil.ignore_patterns("__pycache__", "portfolios.json", "portfolios"))

        # Simula una actualización desde una versión de una sola cartera.
        legacy_file = test_root / "data" / "operaciones-irpf.json"
        legacy = json.loads(legacy_file.read_text(encoding="utf-8"))
        legacy["auditLog"] = [{"id": "audit-legacy", "action": "LEGACY_DATA", "at": "2026-07-13T10:00:00Z"}]
        legacy_file.write_text(json.dumps(legacy), encoding="utf-8")

        process = subprocess.Popen(
            [sys.executable, "servidor_local.py", "--port", str(port)],
            cwd=test_root,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(40):
                try:
                    health = request(base, "/api/health")
                    assert health["ok"] is True
                    assert health["appVersion"] == "0.5.0"
                    break
                except Exception:
                    time.sleep(0.1)
            else:
                raise RuntimeError("El servidor no arrancó")

            catalog = request(base, "/api/portfolios")
            assert len(catalog["portfolios"]) == 1
            assert catalog["portfolios"][0]["name"] == "Mi cartera"
            first_id = catalog["activePortfolioId"]

            first_data = request(base, f"/api/data?portfolioId={first_id}")
            assert first_data["auditLog"][0]["action"] == "LEGACY_DATA"

            created = request(base, "/api/portfolios/create", {"name": "Cartera de mi padre"})["catalog"]
            second_id = created["activePortfolioId"]
            assert second_id != first_id
            assert len(created["portfolios"]) == 2

            second_data = request(base, f"/api/data?portfolioId={second_id}")
            second_data["auditLog"].append({"id": "audit-second", "action": "SECOND_ONLY", "at": "2026-07-13T11:00:00Z"})
            request(base, f"/api/data?portfolioId={second_id}", second_data)
            assert len(request(base, f"/api/data?portfolioId={first_id}")["auditLog"]) == 1
            assert len(request(base, f"/api/data?portfolioId={second_id}")["auditLog"]) == 1
            assert request(base, f"/api/backups?portfolioId={second_id}")["backups"]

            try:
                request(base, "/api/portfolios/delete", {"portfolioId": second_id, "confirmationName": "incorrecto"})
            except urllib.error.HTTPError as error:
                assert error.code == 400
            else:
                raise AssertionError("Se permitió eliminar sin confirmar el nombre")

            deleted = request(base, "/api/portfolios/delete", {
                "portfolioId": second_id,
                "confirmationName": "Cartera de mi padre",
            })["catalog"]
            assert len(deleted["portfolios"]) == 1
            assert deleted["activePortfolioId"] == first_id

            with urllib.request.urlopen(f"{base}/") as response:
                html = response.read().decode("utf-8")
            assert "IRPF Inversiones" in html
            assert "v0.5.0" in html
            assert "portfolio-select" in html
            assert "portfolio-dialog" in html
            assert "Destino de la importación" in html
            print("OK: migración, aislamiento, backups y gestión mínima de carteras")
            return 0
        finally:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()


if __name__ == "__main__":
    raise SystemExit(main())
