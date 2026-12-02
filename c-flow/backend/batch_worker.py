"""Worker independente para extrair cadernos da fila privada do C-Flow."""

import argparse
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import pdfplumber

from backend.batch_import import MAX_PDF_BYTES, fetch_fgv, stable_question_id
from backend.http_api import ApiError, supabase
from backend.pdf_ingest import extract_pdf_with_pages, pdf_answers_for_heading
from extrator_questoes import parse_questions

MAX_PDF_PAGES = 400
MAX_QUESTIONS = 250
STORAGE_BUCKET = "cflow-private-imports"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def rpc(name, body):
    return supabase("rpc/" + name, admin=True, body=body)


def _private_object(document, batch_id):
    expected_path = f"{batch_id}/{document['id']}.pdf"
    if document.get("caminho_privado") != expected_path:
        raise ValueError("Referência de armazenamento privado inválida.")
    base = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SECRET_KEY", "").strip()
    parsed = urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or not key:
        raise ApiError(503, "Configure SUPABASE_URL e SUPABASE_SECRET_KEY para o worker.")
    path = "/storage/v1/object/authenticated/" + STORAGE_BUCKET + "/" + quote(expected_path, safe="/")
    request = Request(base + path, headers={
        "apikey": key, "Authorization": "Bearer " + key, "Accept": "application/pdf"
    })
    try:
        with build_opener(NoRedirect).open(request, timeout=30) as response:
            data = response.read(MAX_PDF_BYTES + 1)
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        raise ValueError("Não foi possível baixar um PDF do armazenamento privado.") from error
    if len(data) > MAX_PDF_BYTES:
        raise ValueError("Um PDF excede o limite de 32 MB.")
    return data


def _download(document, batch_id):
    if document.get("caminho_privado"):
        data = _private_object(document, batch_id)
    else:
        source = document.get("url_origem", "")
        _, data, media_type, _ = fetch_fgv(source, limit=MAX_PDF_BYTES)
        if media_type != "application/pdf":
            raise ValueError("A fonte oficial não retornou um PDF.")
    if not data.startswith(b"%PDF-"):
        raise ValueError("O arquivo não contém um PDF válido.")
    digest = hashlib.sha256(data).hexdigest()
    if document.get("sha256") and digest != document["sha256"]:
        raise ValueError("O arquivo enviado difere do hash informado pelo navegador.")
    rpc("cflow_worker_document", {
        "p_document_id": document["id"],
        "p_sha256": digest,
        "p_size": len(data)
    })
    return data, digest


def _page_count(path):
    with pdfplumber.open(path) as pdf:
        if len(pdf.pages) > MAX_PDF_PAGES:
            raise ValueError(f"O PDF excede o limite de {MAX_PDF_PAGES} páginas.")
        return len(pdf.pages)


def _item_data(block, answer, booklet, year, question_id):
    options = {
        letter: "\n".join(block.get("alternativas", {}).get(letter, [])).strip()
        for letter in "ABCDE"
    }
    return {
        "id": question_id,
        "assunto_id": booklet["assunto_id"],
        "banca_ano": f"FGV - {year} · {booklet['cargo']} · {booklet['tipo']}"[:180],
        "enunciado": "\n".join(block.get("enunciado", [])).strip() if block else "",
        "alternativas": options,
        "gabarito": answer or "",
        "explicacao": "Comentário editorial pendente."
    }


def _extract_items(exam_path, key_path, documents, job, key_version):
    booklet = job["booklet"]
    batch = job["batch"]
    exam_doc = next(document for document in documents if document["funcao"] == "prova")
    key_doc = next((document for document in documents if document["funcao"] == "gabarito"), None)
    answers = {}
    key_error = ""
    if key_path:
        try:
            _, answers = pdf_answers_for_heading(key_path, booklet["secao_gabarito"])
        except ValueError as error:
            key_error = str(error)

    text = ""
    page_map = {}
    extraction_error = ""
    try:
        text, page_map = extract_pdf_with_pages(exam_path, booklet["layout"])
    except ValueError as error:
        extraction_error = str(error)

    expected = set(answers) if answers else None
    blocks = parse_questions(text, expected)
    by_number = {}
    duplicates = set()
    for block in blocks:
        number = block["number"]
        if not 1 <= number <= 9999:
            continue
        if expected is None and not block.get("alternativas") and not "".join(block.get("enunciado", [])).strip():
            continue
        if expected is not None and number not in expected:
            continue
        if number in by_number:
            duplicates.add(number)
        else:
            by_number[number] = block

    numbers = sorted(set(answers) | set(by_number))
    if len(numbers) > MAX_QUESTIONS:
        raise ValueError(f"O caderno excede o limite de {MAX_QUESTIONS} questões.")
    definitive = bool(answers and not key_error)
    result = []
    for number in numbers:
        answer = answers.get(number)
        question_id = stable_question_id(booklet["chave_externa"], number)
        block = by_number.get(number)
        if number in answers and answer is None:
            result.append({
                "numero": number, "questao_id": question_id, "estado": "anulada",
                "motivos": [], "dados": None, "gabarito_definitivo": definitive,
                "versao_gabarito": key_version, "documento_prova_id": exam_doc["id"],
                "documento_gabarito_id": key_doc["id"] if key_doc else None,
                "pagina_prova": page_map.get(number)
            })
            continue
        reasons = []
        if key_error:
            if "não foi identificada uma única vez" in key_error.casefold():
                reasons.append("Metadados ambíguos: seção do gabarito não identificada.")
            elif "definitivo" in key_error.casefold():
                reasons.append("Falta de gabarito definitivo.")
            else:
                reasons.append("Gabarito definitivo não reconhecido.")
        elif not answers:
            reasons.append("Falta de gabarito definitivo.")
        if extraction_error:
            reasons.append("PDF sem texto selecionável.")
        if number in duplicates:
            reasons.append("Número de questão duplicado na extração.")
        if not block:
            reasons.append("Questão não identificada no caderno.")
        if block and (not block.get("enunciado") or not "".join(block["enunciado"]).strip()
                      or block.get("duplicate_option")
                      or set(block.get("alternativas", {})) != set("ABCDE")
                      or any(not "".join(block["alternativas"].get(letter, [])).strip() for letter in "ABCDE")):
            reasons.append("Alternativa incompleta ou enunciado ausente.")
        if answer is None and not key_error and answers:
            reasons.append("Gabarito ausente para esta questão.")
        stem = "\n".join(block.get("enunciado", [])) if block else ""
        if re.search(r"\b(tabela|figura|imagem|diagrama|quadro)\b", stem, re.IGNORECASE):
            reasons.append("Tabela ou apoio visual citado precisa de conferência.")
        data = _item_data(block, answer, booklet, batch.get("ano") or "", question_id)
        result.append({
            "numero": number, "questao_id": question_id,
            "estado": "pronta" if not reasons and definitive else "pendente",
            "motivos": reasons, "dados": data,
            "gabarito_definitivo": definitive, "versao_gabarito": key_version,
            "documento_prova_id": exam_doc["id"],
            "documento_gabarito_id": key_doc["id"] if key_doc else None,
            "pagina_prova": page_map.get(number)
        })
    return result


def process_job(job_id):
    if not rpc("cflow_worker_claim", {"p_job_id": job_id}):
        return False
    job = rpc("cflow_worker_get_job", {"p_job_id": job_id})
    if not isinstance(job, dict) or not job.get("documents"):
        raise ValueError("Trabalho sem documentos válidos.")
    documents = job["documents"]
    exam_doc = next((document for document in documents if document["funcao"] == "prova"), None)
    key_doc = next((document for document in documents if document["funcao"] == "gabarito"), None)
    if not exam_doc:
        raise ValueError("O caderno não está associado ao PDF da prova.")
    batch_id = job["batch"]["id"]
    rpc("cflow_worker_progress", {
        "p_job_id": job_id, "p_stage": "baixando_documentos", "p_progress": 10
    })
    with TemporaryDirectory(prefix="cflow-batch-") as directory:
        exam_path = Path(directory) / "prova.pdf"
        exam_data, _ = _download(exam_doc, batch_id)
        exam_path.write_bytes(exam_data)
        key_path = None
        if key_doc:
            key_path = Path(directory) / "gabarito.pdf"
            key_data, key_version = _download(key_doc, batch_id)
            key_path.write_bytes(key_data)
        else:
            key_version = None
        if not _page_count(exam_path):
            raise ValueError("O PDF da prova está vazio.")
        if key_path and not _page_count(key_path):
            raise ValueError("O PDF do gabarito está vazio.")
        rpc("cflow_worker_progress", {
            "p_job_id": job_id, "p_stage": "extraindo", "p_progress": 45
        })
        items = _extract_items(exam_path, key_path, documents, job, key_version)
        if not items:
            raise ValueError("Nenhuma questão numerada foi reconhecida no PDF. Confira o texto selecionável e o layout.")
        rpc("cflow_worker_progress", {
            "p_job_id": job_id, "p_stage": "salvando_resultados", "p_progress": 80
        })
        return rpc("cflow_worker_save_items", {"p_job_id": job_id, "p_items": items})


def handle_message(message):
    try:
        job_id = message["message"]["job_id"]
        if not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", job_id):
            raise ValueError("Mensagem da fila com ID inválido.")
    except (KeyError, TypeError, ValueError) as error:
        print(f"Mensagem ignorada: {error}", file=sys.stderr)
        return rpc("cflow_worker_archive", {"p_message_id": message["msg_id"]})
    try:
        result = process_job(job_id)
        print(json.dumps({"job_id": job_id, "resultado": result}, ensure_ascii=False))
    except Exception as error:
        try:
            rpc("cflow_worker_fail", {"p_job_id": job_id, "p_error": str(error)[:1200]})
        except Exception as report_error:
            print(f"Falha ao registrar erro do trabalho {job_id}: {report_error}", file=sys.stderr)
            raise
        print(f"Trabalho {job_id} falhou: {error}", file=sys.stderr)
    finally:
        rpc("cflow_worker_archive", {"p_message_id": message["msg_id"]})
    return True


def run(once=False, poll_interval=3):
    while True:
        messages = rpc("cflow_worker_read", {})
        if not isinstance(messages, list):
            raise ApiError(502, "Resposta inválida da fila Supabase.")
        if messages:
            for message in messages:
                handle_message(message)
            if once:
                return
        elif once:
            return
        else:
            time.sleep(poll_interval)


def main():
    parser = argparse.ArgumentParser(description="Worker de importação em lote do C-Flow")
    parser.add_argument("--once", action="store_true", help="processa até uma mensagem e encerra")
    parser.add_argument("--poll-interval", type=float, default=3, help="intervalo entre leituras da fila")
    args = parser.parse_args()
    if not 0.2 <= args.poll_interval <= 60:
        parser.error("--poll-interval deve ficar entre 0,2 e 60 segundos")
    try:
        run(once=args.once, poll_interval=args.poll_interval)
    except ApiError as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
