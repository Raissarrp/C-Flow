"""Limites e acesso à Data API do Supabase para as funções do C-Flow."""

import json
import os
import secrets
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_BODY = 4_000_000


class ApiError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def authorize(headers):
    token = os.environ.get("CFLOW_ADMIN_TOKEN", "")
    if len(token) < 32:
        raise ApiError(503, "Configure um token administrativo com pelo menos 32 caracteres no Vercel.")
    received = headers.get("Authorization", "").encode()
    if not secrets.compare_digest(received, ("Bearer " + token).encode()):
        raise ApiError(401, "Token administrativo inválido.")


def send_json(handler, status, document, cors=False):
    body = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    if cors and handler.headers.get("Origin") == "https://localhost":
        handler.send_header("Access-Control-Allow-Origin", "https://localhost")
        handler.send_header("Vary", "Origin")
    handler.end_headers()
    handler.wfile.write(body)


def payload(handler):
    try:
        length = int(handler.headers.get("Content-Length", "0"))
    except ValueError as error:
        raise ApiError(400, "Tamanho de requisição inválido.") from error
    if not 0 < length <= MAX_BODY:
        raise ApiError(413, "Envie até 4 MB por requisição.")
    data = handler.rfile.read(length)
    if len(data) != length:
        raise ApiError(400, "Upload incompleto.")
    return data


def supabase(path, *, admin=False, body=None):
    env_key = "SUPABASE_SECRET_KEY" if admin else "SUPABASE_PUBLISHABLE_KEY"
    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get(env_key, "").strip()
    parsed = urlsplit(url)
    if not key or parsed.scheme != "https" or not parsed.hostname or parsed.path or parsed.query or parsed.fragment or parsed.username:
        raise ApiError(503, "Configure a conexão do Supabase no ambiente.")
    headers = {"apikey": key, "Accept": "application/json"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    request = Request(url + "/rest/v1/" + path, data=data, headers=headers)
    try:
        with build_opener(NoRedirect).open(request, timeout=8) as response:
            raw = response.read(MAX_BODY + 1)
    except HTTPError as error:
        if admin and error.code in (400, 409):
            try:
                message = json.loads(error.read(4096)).get("message", "")
                if isinstance(message, str) and message:
                    raise ApiError(error.code, message[:240]) from error
            except (ValueError, AttributeError):
                pass
        raise ApiError(502, "O Supabase recusou a operação. Confira as chaves e execute o SQL do C-Flow.") from error
    except (URLError, TimeoutError, OSError) as error:
        raise ApiError(502, "O Supabase está indisponível no momento.") from error
    if len(raw) > MAX_BODY:
        raise ApiError(502, "O pacote publicado excede o limite do catálogo.")
    try:
        return json.loads(raw)
    except ValueError as error:
        raise ApiError(502, "Resposta inválida do Supabase.") from error
