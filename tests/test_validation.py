#!/usr/bin/env python3
from __future__ import annotations

import copy
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import servidor_local as server  # noqa: E402

DEFAULT_DATA = server.DEFAULT_DATA
validate_data = server.validate_data
validate_portfolio_catalog = server.validate_portfolio_catalog


def sample_operation(reference: str = "REF-001") -> dict:
    return {
        "id": "op-test-1",
        "type": "COMPRA",
        "status": "CONFIRMADA",
        "source": "EML",
        "sourceReference": reference,
        "sourceReferences": [reference],
        "dateOperation": "2026-06-05",
        "dateValue": "2026-06-08",
        "dateExecution": "2026-06-05T09:38:09",
        "asset": {
            "name": "ACTIVO DE PRUEBA",
            "isin": "XS2819844387",
            "ticker": "",
            "assetType": "OTRO_ETP",
            "market": "CONTINUO ITALIA",
        },
        "quantity": "800",
        "priceOriginal": "1.222",
        "currencyOriginal": "EUR",
        "grossOriginal": "977.60",
        "expenses": {
            "commission": "0.37",
            "otherExpenses": "0",
            "taxes": "0",
            "currency": "EUR",
        },
        "netOriginal": "977.97",
        "fiscal": {
            "currency": "EUR",
            "gross": "977.60",
            "commission": "0.37",
            "otherExpenses": "0",
            "taxes": "0",
            "net": "977.97",
            "unitPrice": "1.222",
        },
        "exchangeRate": None,
        "notes": "",
        "manuallyModified": False,
        "createdAt": "2026-07-12T12:00:00Z",
        "updatedAt": "2026-07-12T12:00:00Z",
    }


def expect_rejected(document: dict, expected_fragment: str) -> None:
    try:
        validate_data(document)
    except ValueError as exc:
        assert expected_fragment in str(exc), str(exc)
    else:
        raise AssertionError("El documento inválido fue aceptado")



def test_automatic_recovery(valid_document: dict) -> None:
    original = (server.DATA_FILE, server.BACKUP_DIR, server.REJECTED_DIR)
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        data_dir = root / "data"
        backup_dir = root / "backups"
        rejected_dir = backup_dir / "rejected"
        data_dir.mkdir()
        backup_dir.mkdir()
        rejected_dir.mkdir()
        server.DATA_FILE = data_dir / "operaciones-irpf.json"
        server.BACKUP_DIR = backup_dir
        server.REJECTED_DIR = rejected_dir

        server.DATA_FILE.write_text('{"schemaVersion": 1, "operations": [', encoding="utf-8")
        backup = backup_dir / "operaciones-irpf-20260712T120000.000000Z.json"
        backup.write_text(json.dumps(valid_document), encoding="utf-8")

        recovered = server.load_validated_data()
        assert recovered["operations"][0]["sourceReference"] == "REF-001"
        assert list(rejected_dir.glob("operaciones-irpf-rechazado-*.json"))
        assert validate_data(json.loads(server.DATA_FILE.read_text(encoding="utf-8")))

    server.DATA_FILE, server.BACKUP_DIR, server.REJECTED_DIR = original

def main() -> int:
    valid = copy.deepcopy(DEFAULT_DATA)
    valid["operations"] = [sample_operation()]
    assert validate_data(valid) is valid

    bad_number = copy.deepcopy(valid)
    bad_number["operations"][0]["quantity"] = "no-es-numero"
    expect_rejected(bad_number, "quantity")

    bad_shape = copy.deepcopy(valid)
    bad_shape["operations"][0]["asset"] = None
    expect_rejected(bad_shape, "asset")

    duplicate_id = copy.deepcopy(valid)
    duplicate_id["operations"].append(sample_operation("REF-002"))
    expect_rejected(duplicate_id, "id está repetido")

    bad_date = copy.deepcopy(valid)
    bad_date["operations"][0]["dateOperation"] = "05/06/2026"
    expect_rejected(bad_date, "AAAA-MM-DD")

    bad_aliases = copy.deepcopy(valid)
    bad_aliases["operations"][0]["sourceReferences"] = ["OTRA-REF"]
    expect_rejected(bad_aliases, "debe incluir sourceReference")

    repeated_aliases = copy.deepcopy(valid)
    repeated_aliases["operations"][0]["sourceReferences"] = ["REF-001", "ref-001"]
    expect_rejected(repeated_aliases, "referencias repetidas")

    valid_quote = copy.deepcopy(valid)
    valid_quote["assetPrices"] = {
        "XS2819844387": {
            "provider": "TRADINGVIEW",
            "symbol": "MIL:3OIS",
            "assetName": "WT WTI CRUDE 3X DAILY SHORT",
            "updatedAt": "2026-07-13T10:00:00Z",
        }
    }
    assert validate_data(valid_quote) is valid_quote

    simple_quote = copy.deepcopy(valid_quote)
    simple_quote["assetPrices"]["XS2819844387"]["symbol"] = "QUTM"
    assert validate_data(simple_quote) is simple_quote

    bad_quote_symbol = copy.deepcopy(valid_quote)
    bad_quote_symbol["assetPrices"]["XS2819844387"]["symbol"] = "QUTM INVALIDO"
    expect_rejected(bad_quote_symbol, "ticker o usar el formato")

    bad_quote_key = copy.deepcopy(valid_quote)
    bad_quote_key["assetPrices"] = {"xs2819844387": bad_quote_key["assetPrices"]["XS2819844387"]}
    expect_rejected(bad_quote_key, "ISIN en mayúsculas")

    valid_catalog = {
        "schemaVersion": 1,
        "activePortfolioId": "portfolio-0123456789abcdef",
        "portfolios": [
            {"id": "portfolio-0123456789abcdef", "name": "Mi cartera"},
            {"id": "portfolio-fedcba9876543210", "name": "Cartera de mi padre"},
        ],
    }
    assert validate_portfolio_catalog(valid_catalog) is valid_catalog
    duplicate_name_catalog = copy.deepcopy(valid_catalog)
    duplicate_name_catalog["portfolios"][1]["name"] = " mi   CARTERA "
    try:
        validate_portfolio_catalog(duplicate_name_catalog)
    except ValueError as exc:
        assert "nombres de cartera repetidos" in str(exc)
    else:
        raise AssertionError("Se aceptaron nombres de cartera repetidos")

    test_automatic_recovery(valid)

    print("OK: validación exhaustiva del JSON y catálogo de carteras")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
