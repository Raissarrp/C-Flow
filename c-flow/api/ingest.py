"""Extrai PDFs temporários e publica pacotes revisados com autorização administrativa."""

import json
import os
import secrets
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

from backend.http_api import ApiError, payload, send_json, supabase
from backend.pdf_ingest import extract_batch
from extrator_questoes import unique_object, validate_bank


def authorize(headers):
    token = os.environ.get("CFLOW_ADMIN_TOKEN", "")
    if len(token) < 32:
        raise ApiError(503, "Configure um token administrativo com pelo menos 32 caracteres no Vercel.")
    received = headers.get("Authorization", "").encode()
    if not secrets.compare_digest(received, ("Bearer " + token).encode()):
        raise ApiError(401, "Token administrativo inválido.")


def multipart(content_type, raw):
    if not content_type.startswith("multipart/form-data;") or "\r" in content_type or "\n" in content_type:
        raise ApiError(415, "Envie a prova e o gabarito como formulário.")
    message = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: " + content_type.encode() + b"\r\nMIME-Version: 1.0\r\n\r\n" + raw)
    if not message.is_multipart() or message.defects:
        raise ApiError(400, "O formulário de upload está incompleto.")
    fields, files = {}, {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        value = part.get_payload(decode=True)
        if not name or value is None or name in fields or name in files:
            raise ApiError(400, "Campo inválido ou repetido no formulário.")
        if name in {"prova", "gabarito"}:
            files[name] = value
        else:
            fields[name] = value.decode("utf-8")
    return fields, files


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            authorize(self.headers)
            action = parse_qs(urlsplit(self.path).query).get("acao", [""])[0]
            content_type = self.headers.get("Content-Type", "")
            if action == "extrair":
                fields, files = multipart(content_type, payload(self))
                response = extract_batch(fields, files.get("prova", b""), files.get("gabarito", b""))
            elif action == "publicar":
                if content_type.split(";")[0] != "application/json":
                    raise ApiError(415, "Envie um pacote JSON.")
                bank = validate_bank(json.loads(payload(self), object_pairs_hook=unique_object))
                response = supabase("rpc/cflow_publicar", admin=True, body={"p_banco": bank})
            else:
                raise ApiError(404, "Operação desconhecida.")
            send_json(self, 200, response)
        except ApiError as error:
            send_json(self, error.status, {"erro": str(error)})
        except (ValueError, TypeError) as error:
            send_json(self, 400, {"erro": str(error)[:1500]})
        except Exception as error:
            if type(error).__module__.startswith(("pdfplumber", "pdfminer", "pypdfium")):
                send_json(self, 400, {"erro": "PDF protegido, danificado ou sem texto legível."})
            else:
                raise
