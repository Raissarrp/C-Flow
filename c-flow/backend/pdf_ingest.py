"""Adapta os PDFs submetidos pelo painel ao extrator existente."""

import hashlib
import json
import re
import unicodedata
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import pdfplumber

from extrator_questoes import extract_pdf, format_pill, pack_questions, page_ids, parse_questions, read_answers, validate_bank

NUMBERS = re.compile(r"\d{1,4}(?:\s+\d{1,4}){2,}")
ANSWERS = re.compile(r"[A-E*X-](?:\s+[A-E*X-]){2,}", re.IGNORECASE)


def fold(text):
    return " ".join(unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().casefold().split())


def required(fields, field, limit=180):
    value = fields.get(field, "").strip()
    if not value or len(value) > limit:
        raise ValueError(f"Preencha o campo {field} com até {limit} caracteres.")
    return value


def pdf_answers(path, page, heading=""):
    with pdfplumber.open(path) as pdf:
        if not 1 <= page <= len(pdf.pages):
            raise ValueError("A página do gabarito indicada não existe.")
        lines = [line.strip() for line in (pdf.pages[page - 1].extract_text() or "").splitlines() if line.strip()]
    if not any(re.search(r"\bdefinitiv[oa]s?\b", fold(line)) for line in lines):
        raise ValueError("A página do PDF precisa identificar um gabarito definitivo. Se necessário, envie o gabarito em TXT.")
    if heading:
        matches = [index for index, line in enumerate(lines) if fold(heading) in fold(line)]
        if len(matches) != 1:
            raise ValueError("O cabeçalho do caderno precisa aparecer uma vez na página do gabarito.")
        lines = lines[matches[0] + 1:]
    result = {}
    started = False
    last_row = -1
    for index, line in enumerate(lines[:-1]):
        if not NUMBERS.fullmatch(line):
            if started and not ANSWERS.fullmatch(line):
                break
            continue
        if not ANSWERS.fullmatch(lines[index + 1]):
            if started:
                break
            continue
        numbers = [int(item) for item in line.split()]
        answers = lines[index + 1].upper().split()
        if len(numbers) != len(answers) or not numbers[0] or numbers != list(range(numbers[0], numbers[0] + len(numbers))):
            raise ValueError("A grade do gabarito não pôde ser alinhada. Envie o gabarito em TXT.")
        if any(number in result for number in numbers):
            raise ValueError("Há mais de um caderno nesta página. Informe o cabeçalho do caderno.")
        result.update({number: answer if answer in "ABCDE" else None for number, answer in zip(numbers, answers)})
        started = True
        last_row = index + 1
    if not result:
        raise ValueError("Grade de gabarito FGV não encontrada. Envie um TXT como 1:A, 2:C, 3:ANULADA.")
    if not heading and any(NUMBERS.fullmatch(a) and ANSWERS.fullmatch(b)
                           for a, b in zip(lines[last_row + 1:], lines[last_row + 2:])):
        raise ValueError("Há mais de uma grade nesta página. Informe o cabeçalho do caderno.")
    return result


def extract_batch(fields, prova, gabarito):
    identity = [required(fields, key, 100) for key in ("banca", "ano", "orgao", "cargo", "caderno")]
    banca, ano, orgao, cargo, caderno = identity
    if not re.fullmatch(r"\d{4}", ano):
        raise ValueError("Use quatro dígitos no ano da prova.")
    if not prova.startswith(b"%PDF-") or not gabarito:
        raise ValueError("Envie a prova em PDF e o gabarito definitivo em PDF ou TXT.")
    canonical = list(map(fold, identity))
    slug = re.sub("[^a-z0-9]+", "-", "-".join(canonical)).strip("-")[:90]
    digest = hashlib.sha256(json.dumps(canonical).encode()).hexdigest()[:12]
    prefix = slug + "-" + digest
    topic = {
        "id": required(fields, "assunto_id", 120),
        "disciplina": required(fields, "disciplina", 120),
        "titulo": required(fields, "titulo", 180),
        "pilula_teorica": format_pill(required(fields, "pilula", 2500))
    }
    validate_bank({"assuntos": [topic], "questoes": []})
    context = fields.get("contexto", "").strip()
    if len(context) > 12000:
        raise ValueError("Limite de 12.000 caracteres no contexto compartilhado.")
    layout = fields.get("layout", "duas-colunas")
    if layout not in {"simples", "duas-colunas"}:
        raise ValueError("Layout de prova inválido.")
    selected = page_ids(required(fields, "questoes", 140))
    pages = page_ids(required(fields, "paginas", 100))
    if len(pages) > 20 or len(selected) > 150:
        raise ValueError("Selecione até 20 páginas e 150 questões por lote.")
    metadata = f"{banca} - {ano} · {orgao} · {cargo} · {caderno}"
    args = SimpleNamespace(questoes=fields["questoes"].strip(), prefixo=prefix, assunto_id=topic["id"],
                           banca_ano=metadata, permitir_parcial=False)
    with TemporaryDirectory(prefix="c-flow-") as directory:
        exam = Path(directory) / "prova.pdf"
        exam.write_bytes(prova)
        key_file = Path(directory) / "gabarito"
        key_file.write_bytes(gabarito)
        if gabarito.startswith(b"%PDF-"):
            if fold(banca) != "fgv":
                raise ValueError("A leitura do PDF do gabarito está disponível para FGV. Outra banca pode usar TXT A–E.")
            page = fields.get("pagina_gabarito", "").strip() or "1"
            if not re.fullmatch(r"[1-9]\d{0,2}", page):
                raise ValueError("Página do gabarito inválida.")
            answers = pdf_answers(key_file, int(page), fields.get("cabecalho_gabarito", "").strip())
        else:
            answers = read_answers(key_file)
        if selected - answers.keys():
            raise ValueError("Há questões fora do gabarito selecionado. Confira o caderno e a faixa.")
        raw = extract_pdf(exam, layout=layout, selection=pages)
    questions = pack_questions(parse_questions(raw, selected), answers, {}, args, True, context)
    if not questions:
        raise ValueError("Nenhuma questão válida no lote.")
    bank = validate_bank({"assuntos": [topic], "questoes": questions})
    return {"banco": bank, "anuladas": sorted(number for number in selected if answers[number] is None)}
