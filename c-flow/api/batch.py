"""API administrativa para criar e acompanhar importações em lote."""

import hashlib
import json
import os
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlsplit, urlunsplit
from urllib.request import Request, build_opener

from backend.batch_import import ImportSourceError, fold, list_fgv_documents, stable_booklet_key
from backend.http_api import ApiError, authorize, payload, send_json, supabase
from extrator_questoes import unique_object

BUCKET = "cflow-private-imports"
MAX_FILES = 8
MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_BATCH_BYTES = 96 * 1024 * 1024
UUID = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def _json_body(handler):
    if handler.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
        raise ApiError(415, "Envie os dados do lote como JSON.")
    try:
        return json.loads(payload(handler), object_pairs_hook=unique_object)
    except (ValueError, UnicodeDecodeError) as error:
        raise ApiError(400, "JSON inválido ou com chaves duplicadas.") from error


def _rpc(name, data):
    return supabase("rpc/" + name, admin=True, body=data)


def _config():
    base = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    parsed = urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.path or parsed.query or parsed.fragment or not key:
        raise ApiError(503, "Configure SUPABASE_URL e SUPABASE_SECRET_KEY no ambiente do servidor.")
    return base, key


def _storage_signed(path, *, upload=False):
    base, key = _config()
    encoded_path = quote(path, safe="/")
    action = "upload/sign" if upload else "sign"
    endpoint = f"{base}/storage/v1/object/{action}/{BUCKET}/{encoded_path}"
    body = {"upsert": False} if upload else {"expiresIn": 600}
    request = Request(endpoint, data=json.dumps(body).encode(), headers={
        "apikey": key, "Authorization": "Bearer " + key,
        "Content-Type": "application/json", "Accept": "application/json"
    })
    try:
        with build_opener(NoRedirect).open(request, timeout=8) as response:
            result = json.loads(response.read(32000))
    except HTTPError as error:
        raise ApiError(502, "O armazenamento privado recusou a criação do link temporário. Confira a migration.") from error
    except (URLError, TimeoutError, OSError, ValueError) as error:
        raise ApiError(502, "Não foi possível gerar um link temporário para o armazenamento privado.") from error
    if not isinstance(result, dict):
        raise ApiError(502, "Resposta inválida do armazenamento privado.")
    signed = result.get("signedURL") or result.get("url")
    if not isinstance(signed, str) or not signed:
        raise ApiError(502, "O armazenamento não retornou um link assinado.")
    if signed.startswith("/storage/v1/"):
        signed = base + signed
    elif signed.startswith("/"):
        signed = base + "/storage/v1" + signed
    parsed_signed = urlsplit(signed)
    parsed_base = urlsplit(base)
    if parsed_signed.scheme != "https" or parsed_signed.hostname != parsed_base.hostname:
        raise ApiError(502, "O armazenamento retornou um domínio inesperado.")
    token = result.get("token")
    if upload and isinstance(token, str) and token:
        query = dict(parse_qs(parsed_signed.query))
        query.setdefault("token", [token])
        signed = urlunsplit(parsed_signed._replace(query=urlencode(query, doseq=True)))
    return signed


def _text(value, label, maximum):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > maximum:
        raise ApiError(400, f"Informe {label} com até {maximum} caracteres.")
    return value.strip()


def _batch_status(batch_id):
    if not isinstance(batch_id, str) or not UUID.fullmatch(batch_id):
        raise ApiError(400, "ID de lote inválido.")
    result = _rpc("cflow_admin_batch", {"p_batch_id": batch_id})
    if not isinstance(result, dict) or not result.get("lote"):
        raise ApiError(404, "Lote não encontrado.")
    return result


def _file_reference(data, document_id):
    result = _batch_status(data)
    for job in result.get("trabalhos", []):
        for item in job.get("documentos", []):
            document = item.get("documento", {})
            if document.get("id") == document_id:
                return document
    return None


def _create_link_batch(data):
    page_url = _text(data.get("page_url"), "o link oficial da FGV", 2048)
    page = list_fgv_documents(page_url)
    if not re.fullmatch(r"(?:19|20)\d{2}", page["year"]):
        raise ApiError(400, "A página oficial não informou um ano válido.")
    available = {document["id"]: document for document in page["documents"]}
    selected = data.get("cadernos")
    if not isinstance(selected, list) or not 1 <= len(selected) <= 20:
        raise ApiError(400, "Selecione de 1 a 20 cadernos.")
    source_urls = {}
    booklet_rows = []
    for selection in selected:
        if not isinstance(selection, dict):
            raise ApiError(400, "Seleção de caderno inválida.")
        exam = available.get(selection.get("exam_id"))
        key_id = selection.get("key_id") or ""
        key = available.get(key_id) if key_id else None
        if not exam or exam["kind"] != "exam":
            raise ApiError(400, "Um caderno selecionado não pertence à página oficial da FGV.")
        if key_id and (not key or key["kind"] != "answer_key"):
            raise ApiError(400, "O gabarito selecionado não pertence à página oficial.")
        cargo = _text(selection.get("cargo"), "o cargo", 180)
        booklet_title = _text(selection.get("titulo"), "o título do caderno", 180)
        booklet_type = _text(selection.get("tipo"), "o tipo do caderno", 80)
        section = _text(selection.get("secao_gabarito"), "a seção do gabarito", 240)
        discipline = _text(selection.get("disciplina"), "a disciplina", 120)
        subject_title = _text(selection.get("titulo_assunto"), "o título do assunto", 180)
        layout = selection.get("layout")
        if layout not in ("simples", "duas-colunas"):
            raise ApiError(400, "Selecione um layout de prova válido.")
        subject_id = selection.get("assunto_id")
        if subject_id is None:
            subject_id = "fgv-" + stable_booklet_key(page["page_url"], exam["url"])[:32]
        subject_id = _text(subject_id, "o ID do assunto", 120)
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,119}", subject_id):
            raise ApiError(400, "ID de assunto inválido.")
        source_urls[exam["url"]] = ("prova", exam)
        if key:
            source_urls[key["url"]] = ("gabarito", key)
        booklet_rows.append({
            "chave_externa": stable_booklet_key(page["page_url"], exam["url"]),
            "titulo": booklet_title, "cargo": cargo, "tipo": booklet_type,
            "layout": layout, "secao_gabarito": section, "assunto_id": subject_id,
            "disciplina": discipline, "titulo_assunto": subject_title,
            "exam_url": exam["url"], "key_url": key["url"] if key else None
        })
    document_ids = {url: str(uuid.uuid4()) for url in source_urls}
    documents = [{
        "id": document_ids[url], "tipo": kind, "nome": doc["title"][:240] or url.rsplit("/", 1)[-1],
        "url_origem": url, "versao_gabarito": doc["title"] if kind == "gabarito" else None
    } for url, (kind, doc) in source_urls.items()]
    for row in booklet_rows:
        row["documento_prova_id"] = document_ids[row.pop("exam_url")]
        row["documento_gabarito_id"] = document_ids[row.pop("key_url")] if row.get("key_url") else None
        row.pop("key_url", None)
    batch_id = str(uuid.uuid4())
    return _rpc("cflow_batch_create_link", {
        "p_batch_id": batch_id, "p_source_url": page["page_url"],
        "p_title": page["title"][:240], "p_year": page["year"],
        "p_documents": documents, "p_booklets": booklet_rows
    })


def _prepare_upload(data):
    title = _text(data.get("titulo"), "o nome do concurso", 240)
    year = _text(data.get("ano"), "o ano", 4)
    if not re.fullmatch(r"(?:19|20)\d{2}", year):
        raise ApiError(400, "Ano inválido.")
    files = data.get("arquivos")
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        raise ApiError(400, "Envie de 1 a 8 PDFs.")
    publishable_key = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not publishable_key:
        raise ApiError(503, "Configure SUPABASE_PUBLISHABLE_KEY para enviar PDFs do navegador.")
    batch_id = str(uuid.uuid4())
    docs = []
    total = 0
    for item in files:
        if not isinstance(item, dict):
            raise ApiError(400, "Metadados de PDF inválidos.")
        kind = item.get("tipo")
        name = _text(item.get("nome"), "o nome do arquivo", 180)
        if "/" in name or "\\" in name or not name.lower().endswith(".pdf"):
            raise ApiError(400, "Envie apenas arquivos PDF com nome válido.")
        if kind not in ("prova", "gabarito"):
            raise ApiError(400, "Classifique cada PDF como prova ou gabarito.")
        digest = item.get("sha256")
        size = item.get("tamanho_bytes")
        if not isinstance(digest, str) or not SHA256.fullmatch(digest):
            raise ApiError(400, "Hash SHA-256 de arquivo inválido.")
        if not isinstance(size, int) or not 1 <= size <= MAX_FILE_BYTES:
            raise ApiError(400, "Cada PDF deve ter até 32 MB.")
        total += size
        if total > MAX_BATCH_BYTES:
            raise ApiError(400, "O lote não pode exceder 96 MB.")
        if name[-4:].lower() != ".pdf":
            raise ApiError(400, "Arquivo sem extensão PDF.")
        name = name[:-4] + ".pdf"
        doc_id = str(uuid.uuid4())
        path = f"{batch_id}/{doc_id}.pdf"
        docs.append({
            "id": doc_id, "tipo": kind, "nome": name, "sha256": digest,
            "tamanho_bytes": size, "caminho_privado": path,
            "versao_gabarito": item.get("versao_gabarito") if kind == "gabarito" else None
        })
    signed = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        for document, url in zip(docs, pool.map(lambda doc: _storage_signed(doc["caminho_privado"], upload=True), docs)):
            signed.append({"id": document["id"], "url": url, "nome": document["nome"]})
    _rpc("cflow_batch_prepare_upload", {
        "p_batch_id": batch_id, "p_title": title, "p_year": year, "p_documents": docs
    })
    return {
        "lote_id": batch_id, "uploads": signed,
        "storage_url": _config()[0],
        "publishable_key": publishable_key
    }


def _start_upload(data):
    batch_id = data.get("lote_id")
    if not isinstance(batch_id, str) or not UUID.fullmatch(batch_id):
        raise ApiError(400, "ID de lote inválido.")
    batch = _batch_status(batch_id)
    if batch["lote"].get("origem") != "upload" or batch["lote"].get("estado") != "recebendo":
        raise ApiError(400, "Lote de upload inexistente ou já iniciado.")
    contest = batch.get("concurso") or {}
    booklets = data.get("cadernos")
    if not isinstance(booklets, list) or not 1 <= len(booklets) <= 20:
        raise ApiError(400, "Selecione de 1 a 20 cadernos.")
    prepared = []
    for booklet in booklets:
        if not isinstance(booklet, dict):
            raise ApiError(400, "Seleção de caderno inválida.")
        if not isinstance(booklet.get("prova_id"), str) or not UUID.fullmatch(booklet["prova_id"]):
            raise ApiError(400, "Referência do PDF da prova inválida.")
        if booklet.get("gabarito_id") and (
            not isinstance(booklet["gabarito_id"], str) or not UUID.fullmatch(booklet["gabarito_id"])
        ):
            raise ApiError(400, "Referência do PDF do gabarito inválida.")
        cargo = _text(booklet.get("cargo"), "o cargo", 180)
        title = _text(booklet.get("titulo"), "o título do caderno", 180)
        booklet_type = _text(booklet.get("tipo"), "o tipo do caderno", 80)
        section = _text(booklet.get("secao_gabarito"), "a seção do gabarito", 240)
        discipline = _text(booklet.get("disciplina"), "a disciplina", 120)
        subject_title = _text(booklet.get("titulo_assunto"), "o título do assunto", 180)
        subject_id = _text(booklet.get("assunto_id"), "o ID do assunto", 120)
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,119}", subject_id):
            raise ApiError(400, "ID de assunto inválido.")
        layout = booklet.get("layout")
        if layout not in ("simples", "duas-colunas"):
            raise ApiError(400, "Selecione um layout de prova válido.")
        prepared.append({
            "chave_externa": hashlib.sha256(
                "\n".join(fold(value) for value in (
                    contest.get("titulo", ""), contest.get("ano", ""),
                    cargo, title, booklet_type
                )).encode()
            ).hexdigest(),
            "titulo": title, "cargo": cargo, "tipo": booklet_type, "layout": layout,
            "secao_gabarito": section, "assunto_id": subject_id, "disciplina": discipline,
            "titulo_assunto": subject_title, "documento_prova_id": booklet.get("prova_id"),
            "documento_gabarito_id": booklet.get("gabarito_id") or None
        })
    return _rpc("cflow_batch_start_upload", {"p_batch_id": batch_id, "p_booklets": prepared})


def _review(data):
    batch_id = data.get("lote_id")
    changes = data.get("alteracoes")
    if not isinstance(batch_id, str) or not UUID.fullmatch(batch_id):
        raise ApiError(400, "ID de lote inválido.")
    if not isinstance(changes, list) or not 1 <= len(changes) <= 250:
        raise ApiError(400, "Selecione de 1 a 250 itens para revisão.")
    return _rpc("cflow_admin_review", {"p_batch_id": batch_id, "p_changes": changes})


def _publish(data):
    batch_id = data.get("lote_id")
    item_ids = data.get("itens")
    if not isinstance(batch_id, str) or not UUID.fullmatch(batch_id):
        raise ApiError(400, "ID de lote inválido.")
    if not isinstance(item_ids, list) or not 1 <= len(item_ids) <= 250 or any(
        not isinstance(item_id, str) or not UUID.fullmatch(item_id) for item_id in item_ids
    ):
        raise ApiError(400, "Selecione de 1 a 250 questões aprovadas.")
    return _rpc("cflow_publicar_lote", {"p_batch_id": batch_id, "p_item_ids": item_ids})


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            authorize(self.headers)
            query = parse_qs(urlsplit(self.path).query)
            action = query.get("acao", [""])[0]
            if action == "listar":
                page_url = query.get("url", [""])[0]
                result = list_fgv_documents(page_url)
            elif action == "status":
                result = _batch_status(query.get("lote_id", [""])[0])
                for job in result.get("trabalhos", []):
                    for entry in job.get("documentos", []):
                        entry.get("documento", {}).pop("caminho_privado", None)
            elif action == "origem":
                batch_id = query.get("lote_id", [""])[0]
                document_id = query.get("documento_id", [""])[0]
                if not UUID.fullmatch(document_id):
                    raise ApiError(400, "ID de documento inválido.")
                document = _file_reference(batch_id, document_id)
                if not document:
                    raise ApiError(404, "Documento não pertence a este lote.")
                result = {"url": document["url_origem"] or _storage_signed(document["caminho_privado"])}
            else:
                raise ApiError(404, "Operação desconhecida.")
            send_json(self, 200, result)
        except ApiError as error:
            send_json(self, error.status, {"erro": str(error)})
        except ImportSourceError as error:
            send_json(self, 400, {"erro": str(error)})

    def do_POST(self):
        try:
            authorize(self.headers)
            action = parse_qs(urlsplit(self.path).query).get("acao", [""])[0]
            data = _json_body(self)
            if not isinstance(data, dict):
                raise ApiError(400, "Envie um objeto JSON.")
            if action == "criar-link":
                result = _create_link_batch(data)
            elif action == "preparar-upload":
                result = _prepare_upload(data)
            elif action == "iniciar-upload":
                result = _start_upload(data)
            elif action == "repetir":
                batch_id = data.get("lote_id")
                job_ids = data.get("trabalhos")
                if not isinstance(batch_id, str) or not UUID.fullmatch(batch_id) or not isinstance(job_ids, list):
                    raise ApiError(400, "Informe os trabalhos do lote que falharam.")
                if not 1 <= len(job_ids) <= 20 or any(not isinstance(item, str) or not UUID.fullmatch(item)
                                                       for item in job_ids):
                    raise ApiError(400, "Selecione de 1 a 20 trabalhos com falha.")
                result = _rpc("cflow_batch_retry", {"p_batch_id": batch_id, "p_job_ids": job_ids})
            elif action == "revisar":
                result = _review(data)
            elif action == "publicar":
                result = _publish(data)
            else:
                raise ApiError(404, "Operação desconhecida.")
            send_json(self, 200, result)
        except ApiError as error:
            send_json(self, error.status, {"erro": str(error)})
        except ImportSourceError as error:
            send_json(self, 400, {"erro": str(error)})
        except (ValueError, TypeError) as error:
            send_json(self, 400, {"erro": str(error)[:1500]})

