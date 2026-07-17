#!/usr/bin/env python3
"""Servidor local y almacenamiento atómico para IRPF Inversiones.

Escucha únicamente en 127.0.0.1. Cada cartera se almacena y respalda de forma
independiente; la configuración de Gmail es común a toda la instalación.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import shutil
import tempfile
import uuid
from decimal import Decimal, InvalidOperation
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
APP_VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip() if (ROOT / "VERSION").exists() else "desconocida"
APP_DIR = ROOT / "app"
DATA_DIR = ROOT / "data"
BACKUP_DIR = ROOT / "backups"
CONFIG_DIR = ROOT / "config"

# Rutas heredadas de las versiones de una sola cartera. Se conservan para que
# la migración sea reversible y para mantener compatibilidad con las pruebas.
DATA_FILE = DATA_DIR / "operaciones-irpf.json"
REJECTED_DIR = BACKUP_DIR / "rejected"

PORTFOLIO_CATALOG_FILE = DATA_DIR / "portfolios.json"
PORTFOLIO_CATALOG_BACKUP_FILE = BACKUP_DIR / "portfolios-catalog.json"
PORTFOLIO_DATA_DIR = DATA_DIR / "portfolios"
PORTFOLIO_BACKUP_DIR = BACKUP_DIR / "portfolios"
CONFIG_FILE = CONFIG_DIR / "config.json"
MAX_BODY_BYTES = 10 * 1024 * 1024
BACKUP_LIMIT = 10
DEFAULT_PORTFOLIO_NAME = "Mi cartera"

DEFAULT_DATA: dict[str, Any] = {
    "schemaVersion": 1,
    "updatedAt": None,
    "settings": {
        "baseCurrency": "EUR",
        "fiscalCountry": "ES",
        "ownershipPercentage": "100"
    },
    "operations": [],
    "trash": [],
    "assetPrices": {},
    "auditLog": []
}

DEFAULT_CONFIG: dict[str, Any] = {
    "googleClientId": "",
    "gmailLabel": "IRPF",
    "gmailQuery": 'from:notificaciones@myinvestor.es subject:"CONFIRMACIÓN DE OPERACIÓN DE VALORES" -label:IRPF'
}


def read_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as handle:
            value = json.load(handle)
        if not isinstance(value, dict):
            raise ValueError("La raíz JSON debe ser un objeto")
        return value
    except FileNotFoundError:
        return json.loads(json.dumps(default))


def atomic_write_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)

def _require_object(value: Any, path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{path} debe ser un objeto")
    return value


def _require_list(value: Any, path: str) -> list[Any]:
    if not isinstance(value, list):
        raise ValueError(f"{path} debe ser una lista")
    return value


def _require_string(value: Any, path: str, *, allow_empty: bool = True) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{path} debe ser texto")
    if not allow_empty and not value.strip():
        raise ValueError(f"{path} no puede estar vacío")
    return value


def _require_decimal(
    value: Any,
    path: str,
    *,
    positive: bool = False,
    non_negative: bool = False,
) -> Decimal:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{path} debe ser un decimal guardado como texto")
    try:
        number = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError(f"{path} no contiene un decimal válido") from exc
    if not number.is_finite():
        raise ValueError(f"{path} debe ser un número finito")
    if positive and number <= 0:
        raise ValueError(f"{path} debe ser mayor que cero")
    if non_negative and number < 0:
        raise ValueError(f"{path} no puede ser negativo")
    return number


def _require_date(value: Any, path: str, *, nullable: bool = False) -> str | None:
    if value is None and nullable:
        return None
    text = _require_string(value, path, allow_empty=False)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        raise ValueError(f"{path} debe usar el formato AAAA-MM-DD")
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError(f"{path} no es una fecha válida") from exc
    return text


def _require_datetime(value: Any, path: str, *, nullable: bool = False) -> str | None:
    if value is None and nullable:
        return None
    text = _require_string(value, path, allow_empty=False)
    try:
        datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"{path} no es una fecha y hora ISO válida") from exc
    return text


def _validate_money_block(value: Any, path: str, *, require_eur: bool = False) -> None:
    block = _require_object(value, path)
    currency = _require_string(block.get("currency"), f"{path}.currency", allow_empty=False)
    if not re.fullmatch(r"[A-Z]{3}", currency):
        raise ValueError(f"{path}.currency debe ser un código de tres letras")
    if require_eur and currency != "EUR":
        raise ValueError(f"{path}.currency debe ser EUR")
    for field in ("gross", "commission", "otherExpenses", "taxes", "net", "unitPrice"):
        _require_decimal(block.get(field), f"{path}.{field}", non_negative=True)


def _validate_operation(value: Any, path: str, *, in_trash: bool = False) -> None:
    operation = _require_object(value, path)
    _require_string(operation.get("id"), f"{path}.id", allow_empty=False)
    if operation.get("type") not in {"COMPRA", "VENTA"}:
        raise ValueError(f"{path}.type debe ser COMPRA o VENTA")
    if operation.get("status") not in {"CONFIRMADA", "BORRADOR"}:
        raise ValueError(f"{path}.status debe ser CONFIRMADA o BORRADOR")
    source = _require_string(operation.get("source"), f"{path}.source", allow_empty=False)
    reference = _require_string(operation.get("sourceReference"), f"{path}.sourceReference")
    if source != "MANUAL" and not reference.strip():
        raise ValueError(f"{path}.sourceReference es obligatoria para operaciones importadas")
    reference_aliases = operation.get("sourceReferences")
    if reference_aliases is not None:
        aliases = _require_list(reference_aliases, f"{path}.sourceReferences")
        normalized_aliases: set[str] = set()
        for alias_index, alias in enumerate(aliases):
            alias_text = _require_string(alias, f"{path}.sourceReferences[{alias_index}]", allow_empty=False)
            normalized = alias_text.strip().upper()
            if normalized in normalized_aliases:
                raise ValueError(f"{path}.sourceReferences contiene referencias repetidas")
            normalized_aliases.add(normalized)
        if reference.strip() and reference.strip().upper() not in normalized_aliases:
            raise ValueError(f"{path}.sourceReferences debe incluir sourceReference")

    _require_date(operation.get("dateOperation"), f"{path}.dateOperation")
    _require_date(operation.get("dateValue"), f"{path}.dateValue", nullable=True)
    _require_datetime(operation.get("dateExecution"), f"{path}.dateExecution", nullable=True)

    asset = _require_object(operation.get("asset"), f"{path}.asset")
    _require_string(asset.get("name"), f"{path}.asset.name", allow_empty=False)
    isin = _require_string(asset.get("isin"), f"{path}.asset.isin", allow_empty=False)
    if not re.fullmatch(r"[A-Z0-9]{10,14}", isin):
        raise ValueError(f"{path}.asset.isin no tiene un formato válido")
    _require_string(asset.get("ticker"), f"{path}.asset.ticker")
    _require_string(asset.get("market"), f"{path}.asset.market")
    if asset.get("assetType") not in {"ACCION", "ETF", "ETC", "ETN", "OTRO_ETP", "PENDIENTE"}:
        raise ValueError(f"{path}.asset.assetType no es compatible")

    _require_decimal(operation.get("quantity"), f"{path}.quantity", positive=True)
    _require_decimal(operation.get("priceOriginal"), f"{path}.priceOriginal", non_negative=True)
    _require_decimal(operation.get("grossOriginal"), f"{path}.grossOriginal", non_negative=True)
    currency = _require_string(operation.get("currencyOriginal"), f"{path}.currencyOriginal", allow_empty=False)
    if not re.fullmatch(r"[A-Z]{3}", currency):
        raise ValueError(f"{path}.currencyOriginal debe ser un código de tres letras")

    expenses = _require_object(operation.get("expenses"), f"{path}.expenses")
    if expenses.get("currency") != currency:
        raise ValueError(f"{path}.expenses.currency debe coincidir con currencyOriginal")
    for field in ("commission", "otherExpenses", "taxes"):
        _require_decimal(expenses.get(field), f"{path}.expenses.{field}", non_negative=True)
    _require_decimal(operation.get("netOriginal"), f"{path}.netOriginal", non_negative=True)

    fiscal = operation.get("fiscal")
    if fiscal is not None:
        _validate_money_block(fiscal, f"{path}.fiscal", require_eur=True)
    elif operation.get("status") == "CONFIRMADA":
        raise ValueError(f"{path}.fiscal es obligatorio en una operación confirmada")

    exchange_rate = operation.get("exchangeRate")
    if exchange_rate is not None:
        rate = _require_object(exchange_rate, f"{path}.exchangeRate")
        _require_string(rate.get("source"), f"{path}.exchangeRate.source", allow_empty=False)
        _require_string(rate.get("direction"), f"{path}.exchangeRate.direction", allow_empty=False)
        _require_decimal(rate.get("value"), f"{path}.exchangeRate.value", positive=True)

    _require_string(operation.get("notes"), f"{path}.notes")
    if not isinstance(operation.get("manuallyModified"), bool):
        raise ValueError(f"{path}.manuallyModified debe ser booleano")
    _require_datetime(operation.get("createdAt"), f"{path}.createdAt")
    _require_datetime(operation.get("updatedAt"), f"{path}.updatedAt")
    if in_trash and operation.get("deletedAt") is not None:
        _require_datetime(operation.get("deletedAt"), f"{path}.deletedAt")


def validate_data(value: Any) -> dict[str, Any]:
    document = _require_object(value, "documento")
    if document.get("schemaVersion") != 1:
        raise ValueError("schemaVersion debe ser 1")

    updated_at = document.get("updatedAt")
    if updated_at is not None:
        _require_datetime(updated_at, "updatedAt")

    settings = _require_object(document.get("settings"), "settings")
    if settings.get("baseCurrency") != "EUR":
        raise ValueError("settings.baseCurrency debe ser EUR")
    if settings.get("fiscalCountry") != "ES":
        raise ValueError("settings.fiscalCountry debe ser ES")
    ownership = _require_decimal(settings.get("ownershipPercentage"), "settings.ownershipPercentage", positive=True)
    if ownership > 100:
        raise ValueError("settings.ownershipPercentage no puede superar 100")

    operations = _require_list(document.get("operations"), "operations")
    trash = _require_list(document.get("trash"), "trash")
    audit_log = _require_list(document.get("auditLog"), "auditLog")
    asset_prices = _require_object(document.get("assetPrices"), "assetPrices")
    for isin_key, quote_value in asset_prices.items():
        if not isinstance(isin_key, str) or not re.fullmatch(r"[A-Z0-9]{10,14}", isin_key):
            raise ValueError("assetPrices debe usar el ISIN en mayúsculas como clave")
        quote_path = f"assetPrices.{isin_key}"
        quote = _require_object(quote_value, quote_path)
        if quote.get("provider") != "TRADINGVIEW":
            raise ValueError(f"{quote_path}.provider debe ser TRADINGVIEW")
        symbol = _require_string(quote.get("symbol"), f"{quote_path}.symbol", allow_empty=False)
        if not (re.fullmatch(r"[A-Z0-9._-]+", symbol) or re.fullmatch(r"[A-Z0-9_]+:[A-Z0-9._-]+", symbol)):
            raise ValueError(f"{quote_path}.symbol debe ser un ticker o usar el formato BOLSA:SÍMBOLO")
        _require_string(quote.get("assetName"), f"{quote_path}.assetName", allow_empty=False)
        _require_datetime(quote.get("updatedAt"), f"{quote_path}.updatedAt")

    ids: set[str] = set()
    for index, operation in enumerate(operations):
        path = f"operations[{index}]"
        _validate_operation(operation, path)
        operation_id = operation["id"]
        if operation_id in ids:
            raise ValueError(f"{path}.id está repetido")
        ids.add(operation_id)

    for index, operation in enumerate(trash):
        path = f"trash[{index}]"
        _validate_operation(operation, path, in_trash=True)
        operation_id = operation["id"]
        if operation_id in ids:
            raise ValueError(f"{path}.id ya existe en operaciones o papelera")
        ids.add(operation_id)

    for index, entry in enumerate(audit_log):
        path = f"auditLog[{index}]"
        item = _require_object(entry, path)
        _require_string(item.get("id"), f"{path}.id", allow_empty=False)
        _require_string(item.get("action"), f"{path}.action", allow_empty=False)
        _require_datetime(item.get("at"), f"{path}.at")

    return document



def _new_portfolio_id() -> str:
    return f"portfolio-{uuid.uuid4().hex[:16]}"


def _normalize_portfolio_name(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("El nombre de la cartera debe ser texto")
    name = " ".join(value.strip().split())
    if not name:
        raise ValueError("El nombre de la cartera no puede estar vacío")
    if len(name) > 80:
        raise ValueError("El nombre de la cartera no puede superar 80 caracteres")
    if any(ord(char) < 32 for char in name):
        raise ValueError("El nombre de la cartera contiene caracteres no válidos")
    return name


def validate_portfolio_catalog(value: Any) -> dict[str, Any]:
    catalog = _require_object(value, "catálogo")
    if catalog.get("schemaVersion") != 1:
        raise ValueError("El catálogo de carteras debe usar schemaVersion 1")
    portfolios = _require_list(catalog.get("portfolios"), "portfolios")
    if not portfolios:
        raise ValueError("Debe existir al menos una cartera")
    ids: set[str] = set()
    names: set[str] = set()
    for index, item in enumerate(portfolios):
        record = _require_object(item, f"portfolios[{index}]")
        portfolio_id = _require_string(record.get("id"), f"portfolios[{index}].id", allow_empty=False)
        if not re.fullmatch(r"portfolio-[a-f0-9]{16}", portfolio_id):
            raise ValueError(f"portfolios[{index}].id no es válido")
        name = _normalize_portfolio_name(record.get("name"))
        record["name"] = name
        if portfolio_id in ids:
            raise ValueError("Hay identificadores de cartera repetidos")
        if name.casefold() in names:
            raise ValueError("Hay nombres de cartera repetidos")
        ids.add(portfolio_id)
        names.add(name.casefold())
    active = _require_string(catalog.get("activePortfolioId"), "activePortfolioId", allow_empty=False)
    if active not in ids:
        raise ValueError("La cartera activa no existe")
    return catalog


def portfolio_data_file(portfolio_id: str) -> Path:
    return PORTFOLIO_DATA_DIR / portfolio_id / "operaciones-irpf.json"


def portfolio_backup_dir(portfolio_id: str) -> Path:
    return PORTFOLIO_BACKUP_DIR / portfolio_id


def portfolio_rejected_dir(portfolio_id: str) -> Path:
    return portfolio_backup_dir(portfolio_id) / "rejected"


def _copy_legacy_backups(portfolio_id: str) -> None:
    destination = portfolio_backup_dir(portfolio_id)
    destination.mkdir(parents=True, exist_ok=True)
    portfolio_rejected_dir(portfolio_id).mkdir(parents=True, exist_ok=True)
    for source in BACKUP_DIR.glob("operaciones-irpf-*.json"):
        target = destination / source.name
        if not target.exists():
            shutil.copy2(source, target)
    if REJECTED_DIR.exists():
        for source in REJECTED_DIR.glob("*.json"):
            target = portfolio_rejected_dir(portfolio_id) / source.name
            if not target.exists():
                shutil.copy2(source, target)


def ensure_layout() -> None:
    for directory in (DATA_DIR, BACKUP_DIR, CONFIG_DIR, PORTFOLIO_DATA_DIR, PORTFOLIO_BACKUP_DIR, REJECTED_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    if not CONFIG_FILE.exists():
        atomic_write_json(CONFIG_FILE, DEFAULT_CONFIG)

    if not PORTFOLIO_CATALOG_FILE.exists():
        portfolio_id = _new_portfolio_id()
        catalog = {
            "schemaVersion": 1,
            "activePortfolioId": portfolio_id,
            "portfolios": [{"id": portfolio_id, "name": DEFAULT_PORTFOLIO_NAME}],
        }
        target = portfolio_data_file(portfolio_id)
        target.parent.mkdir(parents=True, exist_ok=True)
        if DATA_FILE.exists():
            shutil.copy2(DATA_FILE, target)
        else:
            atomic_write_json(target, DEFAULT_DATA)
        _copy_legacy_backups(portfolio_id)
        atomic_write_json(PORTFOLIO_CATALOG_FILE, catalog)
        atomic_write_json(PORTFOLIO_CATALOG_BACKUP_FILE, catalog)

    catalog = load_portfolio_catalog()
    if not PORTFOLIO_CATALOG_BACKUP_FILE.exists():
        atomic_write_json(PORTFOLIO_CATALOG_BACKUP_FILE, catalog)
    for record in catalog["portfolios"]:
        portfolio_id = record["id"]
        data_file = portfolio_data_file(portfolio_id)
        portfolio_backup_dir(portfolio_id).mkdir(parents=True, exist_ok=True)
        portfolio_rejected_dir(portfolio_id).mkdir(parents=True, exist_ok=True)
        if not data_file.exists():
            atomic_write_json(data_file, DEFAULT_DATA)


def load_portfolio_catalog() -> dict[str, Any]:
    try:
        catalog = validate_portfolio_catalog(read_json(PORTFOLIO_CATALOG_FILE, {}))
    except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as primary_error:
        try:
            catalog = validate_portfolio_catalog(read_json(PORTFOLIO_CATALOG_BACKUP_FILE, {}))
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as backup_error:
            raise ValueError(f"No se pudo recuperar el catálogo de carteras: {primary_error}; copia: {backup_error}") from backup_error
        atomic_write_json(PORTFOLIO_CATALOG_FILE, catalog)
        print("Catálogo de carteras restaurado desde su copia de seguridad")
    return catalog


def save_portfolio_catalog(catalog: dict[str, Any]) -> None:
    validated = validate_portfolio_catalog(catalog)
    atomic_write_json(PORTFOLIO_CATALOG_FILE, validated)
    atomic_write_json(PORTFOLIO_CATALOG_BACKUP_FILE, validated)


def resolve_portfolio_id(requested_id: str | None = None) -> tuple[dict[str, Any], str]:
    catalog = load_portfolio_catalog()
    portfolio_id = (requested_id or catalog["activePortfolioId"]).strip()
    if not any(item["id"] == portfolio_id for item in catalog["portfolios"]):
        raise ValueError("La cartera indicada no existe")
    return catalog, portfolio_id


def portfolio_name(catalog: dict[str, Any], portfolio_id: str) -> str:
    return next(item["name"] for item in catalog["portfolios"] if item["id"] == portfolio_id)


def load_validated_data(portfolio_id: str | None = None) -> dict[str, Any]:
    """Carga una cartera válida y recupera su última copia ante corrupción."""
    if portfolio_id is None:
        data_file = DATA_FILE
        backup_dir = BACKUP_DIR
        rejected_dir = REJECTED_DIR
    else:
        _, portfolio_id = resolve_portfolio_id(portfolio_id)
        data_file = portfolio_data_file(portfolio_id)
        backup_dir = portfolio_backup_dir(portfolio_id)
        rejected_dir = portfolio_rejected_dir(portfolio_id)

    rejected_dir.mkdir(parents=True, exist_ok=True)
    backup_dir.mkdir(parents=True, exist_ok=True)
    try:
        return validate_data(read_json(data_file, DEFAULT_DATA))
    except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        if data_file.exists():
            rejected = rejected_dir / f"operaciones-irpf-rechazado-{timestamp}.json"
            shutil.copy2(data_file, rejected)
        print(f"Datos principales rechazados: {exc}")

        backups = sorted(backup_dir.glob("operaciones-irpf-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        for backup in backups:
            try:
                restored = validate_data(read_json(backup, DEFAULT_DATA))
            except (ValueError, json.JSONDecodeError, UnicodeDecodeError):
                continue
            restored = json.loads(json.dumps(restored))
            restored["updatedAt"] = datetime.now(timezone.utc).isoformat()
            atomic_write_json(data_file, restored)
            print(f"Restaurada automáticamente la copia {backup.name}")
            return restored

        empty = json.loads(json.dumps(DEFAULT_DATA))
        empty["updatedAt"] = datetime.now(timezone.utc).isoformat()
        atomic_write_json(data_file, empty)
        print("No había copias válidas; se ha creado un documento vacío")
        return empty


def make_backup(portfolio_id: str | None = None) -> str | None:
    if portfolio_id is None:
        data_file = DATA_FILE
        backup_dir = BACKUP_DIR
    else:
        _, portfolio_id = resolve_portfolio_id(portfolio_id)
        data_file = portfolio_data_file(portfolio_id)
        backup_dir = portfolio_backup_dir(portfolio_id)
    if not data_file.exists():
        return None
    backup_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    target = backup_dir / f"operaciones-irpf-{timestamp}.json"
    shutil.copy2(data_file, target)
    backups = sorted(backup_dir.glob("operaciones-irpf-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in backups[BACKUP_LIMIT:]:
        old.unlink(missing_ok=True)
    return target.name


def safe_backup_path(filename: str, portfolio_id: str) -> Path:
    if Path(filename).name != filename or not filename.startswith("operaciones-irpf-") or not filename.endswith(".json"):
        raise ValueError("Nombre de copia no válido")
    backup_dir = portfolio_backup_dir(portfolio_id).resolve()
    path = (backup_dir / filename).resolve()
    if path.parent != backup_dir or not path.exists():
        raise ValueError("La copia no existe")
    return path


def create_portfolio(name_value: Any) -> dict[str, Any]:
    name = _normalize_portfolio_name(name_value)
    catalog = load_portfolio_catalog()
    if any(item["name"].casefold() == name.casefold() for item in catalog["portfolios"]):
        raise ValueError("Ya existe una cartera con ese nombre")
    portfolio_id = _new_portfolio_id()
    catalog["portfolios"].append({"id": portfolio_id, "name": name})
    catalog["activePortfolioId"] = portfolio_id
    atomic_write_json(portfolio_data_file(portfolio_id), DEFAULT_DATA)
    portfolio_rejected_dir(portfolio_id).mkdir(parents=True, exist_ok=True)
    save_portfolio_catalog(catalog)
    return catalog


def select_portfolio(portfolio_id: Any) -> dict[str, Any]:
    if not isinstance(portfolio_id, str):
        raise ValueError("Debe indicar una cartera")
    catalog, resolved = resolve_portfolio_id(portfolio_id)
    catalog["activePortfolioId"] = resolved
    save_portfolio_catalog(catalog)
    return catalog


def delete_portfolio(portfolio_id: Any, confirmation_name: Any) -> dict[str, Any]:
    if not isinstance(portfolio_id, str):
        raise ValueError("Debe indicar una cartera")
    catalog, resolved = resolve_portfolio_id(portfolio_id)
    if len(catalog["portfolios"]) <= 1:
        raise ValueError("No se puede eliminar la única cartera")
    expected_name = portfolio_name(catalog, resolved)
    if not isinstance(confirmation_name, str) or confirmation_name != expected_name:
        raise ValueError("El nombre de confirmación no coincide")
    catalog["portfolios"] = [item for item in catalog["portfolios"] if item["id"] != resolved]
    if catalog["activePortfolioId"] == resolved:
        catalog["activePortfolioId"] = catalog["portfolios"][0]["id"]
    save_portfolio_catalog(catalog)
    shutil.rmtree(portfolio_data_file(resolved).parent, ignore_errors=True)
    shutil.rmtree(portfolio_backup_dir(resolved), ignore_errors=True)
    return catalog


class Handler(SimpleHTTPRequestHandler):
    server_version = "IRPFLocal/1.1"

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    @staticmethod
    def _portfolio_id_from_query(parsed: Any) -> str | None:
        values = parse_qs(parsed.query).get("portfolioId", [])
        return values[0] if values else None

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            return self.send_json({"ok": True, "appVersion": APP_VERSION, "schemaVersion": 1, "portfolioSchemaVersion": 1})
        if parsed.path == "/api/portfolios":
            return self.send_json(load_portfolio_catalog())
        if parsed.path == "/api/data":
            _, portfolio_id = resolve_portfolio_id(self._portfolio_id_from_query(parsed))
            return self.send_json(load_validated_data(portfolio_id))
        if parsed.path == "/api/config":
            return self.send_json(read_json(CONFIG_FILE, DEFAULT_CONFIG))
        if parsed.path == "/api/backups":
            _, portfolio_id = resolve_portfolio_id(self._portfolio_id_from_query(parsed))
            backups = []
            for path in sorted(portfolio_backup_dir(portfolio_id).glob("operaciones-irpf-*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
                stat = path.stat()
                backups.append({
                    "filename": path.name,
                    "size": stat.st_size,
                    "modifiedAt": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat()
                })
            return self.send_json({"portfolioId": portfolio_id, "backups": backups})
        if parsed.path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        try:
            body = self.read_json_body()
            if parsed.path == "/api/portfolios/create":
                return self.send_json({"ok": True, "catalog": create_portfolio(body.get("name") if isinstance(body, dict) else None)})
            if parsed.path == "/api/portfolios/select":
                return self.send_json({"ok": True, "catalog": select_portfolio(body.get("portfolioId") if isinstance(body, dict) else None)})
            if parsed.path == "/api/portfolios/delete":
                if not isinstance(body, dict):
                    raise ValueError("Solicitud no válida")
                catalog = delete_portfolio(body.get("portfolioId"), body.get("confirmationName"))
                return self.send_json({"ok": True, "catalog": catalog})
            if parsed.path == "/api/data":
                _, portfolio_id = resolve_portfolio_id(self._portfolio_id_from_query(parsed))
                data = validate_data(body)
                data["updatedAt"] = datetime.now(timezone.utc).isoformat()
                backup = make_backup(portfolio_id)
                atomic_write_json(portfolio_data_file(portfolio_id), data)
                return self.send_json({"ok": True, "portfolioId": portfolio_id, "backup": backup, "updatedAt": data["updatedAt"]})
            if parsed.path == "/api/config":
                if not isinstance(body, dict):
                    raise ValueError("Configuración no válida")
                config = read_json(CONFIG_FILE, DEFAULT_CONFIG)
                client_id = str(body.get("googleClientId", config.get("googleClientId", ""))).strip()
                if client_id and not client_id.endswith(".apps.googleusercontent.com"):
                    raise ValueError("El Client ID de Google no tiene un formato válido")
                config["googleClientId"] = client_id
                config["gmailLabel"] = "IRPF"
                config["gmailQuery"] = DEFAULT_CONFIG["gmailQuery"]
                atomic_write_json(CONFIG_FILE, config)
                return self.send_json({"ok": True, "config": config})
            if parsed.path == "/api/restore":
                if not isinstance(body, dict) or not isinstance(body.get("filename"), str):
                    raise ValueError("Debe indicar una copia")
                _, portfolio_id = resolve_portfolio_id(self._portfolio_id_from_query(parsed))
                source = safe_backup_path(body["filename"], portfolio_id)
                restored = validate_data(read_json(source, DEFAULT_DATA))
                backup = make_backup(portfolio_id)
                restored["updatedAt"] = datetime.now(timezone.utc).isoformat()
                atomic_write_json(portfolio_data_file(portfolio_id), restored)
                return self.send_json({"ok": True, "portfolioId": portfolio_id, "backup": backup, "data": restored})
            return self.send_error(HTTPStatus.NOT_FOUND)
        except (ValueError, json.JSONDecodeError) as exc:
            return self.send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
        except Exception as exc:  # pragma: no cover - defensive boundary
            print(f"Error interno: {exc!r}")
            return self.send_json({"ok": False, "error": "Error interno del servidor local"}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    def read_json_body(self) -> Any:
        length_raw = self.headers.get("Content-Length")
        if not length_raw:
            raise ValueError("Solicitud sin contenido")
        length = int(length_raw)
        if length < 0 or length > MAX_BODY_BYTES:
            raise ValueError("El contenido es demasiado grande")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def send_json(self, value: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        payload = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main() -> None:
    parser = argparse.ArgumentParser(description="Servidor local de IRPF Inversiones")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    ensure_layout()
    mimetypes.add_type("text/javascript", ".js")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"IRPF Inversiones {APP_VERSION} disponible en http://localhost:{args.port}")
    print("Pulsa Ctrl+C para detener el servidor.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
