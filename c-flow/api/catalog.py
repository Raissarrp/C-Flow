"""Consulta pública, somente leitura, de uma versão do catálogo por chamada."""

from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlencode, urlsplit

from backend.http_api import ApiError, send_json, supabase


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            cursor = parse_qs(urlsplit(self.path).query).get("depois", ["0"])[0]
            if not cursor.isascii() or not cursor.isdigit() or len(cursor) > 16 or int(cursor) >= 2**53:
                raise ApiError(400, "Versão de catálogo inválida.")
            query = urlencode({
                "select": "versao,banco,atualizacoes", "versao": f"gt.{int(cursor)}", "order": "versao.asc", "limit": 1
            })
            entries = supabase("cflow_pacotes?" + query)
            if not isinstance(entries, list) or len(entries) > 1:
                raise ApiError(502, "Resposta inválida do catálogo.")
            send_json(self, 200, {"pacote": entries[0] if entries else None}, cors=True)
        except ApiError as error:
            send_json(self, error.status, {"erro": str(error)}, cors=True)
