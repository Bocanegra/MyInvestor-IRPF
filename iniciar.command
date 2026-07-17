#!/bin/bash
set -e
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  osascript -e 'display alert "Python 3 no está instalado" message "Instala Python 3 y vuelve a ejecutar iniciar.command." as critical'
  exit 1
fi
PORT=8765
URL="http://localhost:${PORT}"
python3 servidor_local.py --port "$PORT" &
SERVER_PID=$!
cleanup() { kill "$SERVER_PID" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM
sleep 1
if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
  echo "No se pudo iniciar el servidor local. Puede que el puerto $PORT esté ocupado."
  exit 1
fi
open -a Safari "$URL" 2>/dev/null || open "$URL"
wait "$SERVER_PID"
