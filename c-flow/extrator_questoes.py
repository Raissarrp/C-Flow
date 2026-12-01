#!/usr/bin/env python3
"""Extrai provas ou converte notas em um pacote JSON do C-Flow."""

import argparse
import json
import os
import re
import sys
import tempfile
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

LETTERS = "ABCDE"
FILE_LIMIT = 32 * 1024 * 1024
ID = r"[A-Za-z0-9][A-Za-z0-9_-]{0,119}"
QUESTION = re.compile(
    r"^(?:#{1,6}\s+)?(?:quest(?:ão|ao)\s*)?(\d{1,4})"
    r"(?:(?:[.)–—:\-]\s*|\s+)(.*)|$)", re.IGNORECASE
)
OPTION = re.compile(r"^\s*(?:\(([A-E])\)|([A-E])[.)\-–:])(?:\s*(.*))$", re.IGNORECASE)
INLINE_OPTION = re.compile(r"(?<!\w)\(([A-E])\)\s+(?=\S)")
ENTRY = re.compile(r"(\d{1,4})\s*:\s*([A-E]|ANULADA|X|\*)(?=\s|[,;]|$)", re.IGNORECASE)
PAGE_NUMBER = re.compile(r"^(?:(?:página|pág\.|page)\s+\d+(?:\s*(?:/|de)\s*\d+)?|\d+\s*(?:/|de)\s*\d+)$", re.IGNORECASE)
EXAMPLE = re.compile(r"^(?:\*\*)?exemplo\b", re.IGNORECASE)
BULLET = re.compile(r"^[-*•]\s+")
METADATA = re.compile(r"^(Gabarito|Explicação)\s*:\s*(.*)$", re.IGNORECASE)


def text_file(path, limit=FILE_LIMIT):
    """Lê UTF-8, com ou sem BOM, antes de analisar o conteúdo."""
    if path.stat().st_size > limit:
        raise ValueError(f"{path.name} excede {limit // (1024 * 1024)} MB.")
    return path.read_text(encoding="utf-8-sig")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Chave JSON duplicada: {key}.")
        result[key] = value
    return result


def read_json(path):
    return json.loads(text_file(path), object_pairs_hook=unique_object)


def keys(value, expected, label):
    if not isinstance(value, dict) or value.keys() != set(expected):
        raise ValueError(f"Campos inválidos em {label}.")


def check_text(text, limit, label):
    if not isinstance(text, str) or not text.strip() or len(text.encode("utf-16-le")) // 2 > limit:
        raise ValueError(f"{label} deve conter texto de até {limit} caracteres.")


def identifiers(items):
    result = set()
    for item in items:
        identifier = item.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(ID, identifier):
            raise ValueError(f"ID inválido: {identifier!r}.")
        if identifier in result:
            raise ValueError(f"ID duplicado: {identifier}.")
        result.add(identifier)
    return result


def validate_bank(bank):
    """Valida o mesmo contrato e os mesmos limites de conteúdo do aplicativo."""
    keys(bank, ("assuntos", "questoes"), "pacote")
    topics, questions = bank["assuntos"], bank["questoes"]
    if not isinstance(topics, list) or not isinstance(questions, list) or len(topics) > 2000 or len(questions) > 10000:
        raise ValueError("O pacote deve ter até 2.000 assuntos e 10.000 questões.")
    for topic in topics:
        keys(topic, ("id", "disciplina", "titulo", "pilula_teorica"), "assunto")
        check_text(topic["disciplina"], 120, "Disciplina")
        check_text(topic["titulo"], 180, "Título")
        check_text(topic["pilula_teorica"], 2500, "Pílula teórica")
    topic_ids = identifiers(topics)
    for item in questions:
        keys(item, ("id", "assunto_id", "banca_ano", "enunciado", "alternativas", "gabarito", "explicacao"), "questão")
        if not isinstance(item["assunto_id"], str) or item["assunto_id"] not in topic_ids:
            raise ValueError(f"Assunto ausente na questão {item['id']}.")
        for field, limit in (("banca_ano", 180), ("enunciado", 15000), ("explicacao", 8000)):
            check_text(item[field], limit, field)
        keys(item["alternativas"], LETTERS, "alternativas")
        for value in item["alternativas"].values():
            check_text(value, 6000, "Alternativa")
        if item["gabarito"] not in tuple(LETTERS):
            raise ValueError(f"Gabarito inválido na questão {item['id']}.")
    identifiers(questions)
    return bank


def collapse_space(line):
    return re.sub(r"\s+", " ", line).strip()


def edge_signature(line):
    return re.sub(r"\d+", "#", collapse_space(line).casefold())


def removable_edge(line):
    # Preserve standalone question numbers and anything shaped like an alternative.
    return not (QUESTION.fullmatch(line) or OPTION.fullmatch(line)) and len(line) >= 5


def clean_pages(pages):
    """Remove numeração identificável e linhas repetidas nas três bordas externas."""
    edges = Counter()
    for first, last, _ in pages:
        edges.update({edge_signature(line) for line in first[:3] + last[-3:] if removable_edge(line)})
    minimum = max(2, (len(pages) + 1) // 2)
    cleaned = []
    for first, last, columns in pages:
        top = {i for i, line in enumerate(first[:3]) if removable_edge(line) and edges[edge_signature(line)] >= minimum}
        bottom_start = max(0, len(last) - 3)
        bottom = {i for i in range(bottom_start, len(last))
                  if removable_edge(last[i]) and edges[edge_signature(last[i])] >= minimum}
        for column_index, lines in enumerate(columns):
            for index, line in enumerate(lines):
                if PAGE_NUMBER.fullmatch(line):
                    continue
                if column_index == 0 and index in top:
                    continue
                if column_index == len(columns) - 1 and index in bottom:
                    continue
                cleaned.append(line)
    return "\n".join(cleaned)


def page_ids(spec):
    """Converte listas e faixas como 2-5,8 em um conjunto de números."""
    result = set()
    for part in spec.split(","):
        if not re.fullmatch(r"\s*\d{1,4}(?:\s*-\s*\d{1,4})?\s*", part):
            raise ValueError(f"Faixa inválida: {part!r}.")
        bounds = [int(value) for value in part.split("-")]
        first, last = bounds[0], bounds[-1]
        if not 1 <= first <= last:
            raise ValueError(f"Faixa inválida: {part!r}.")
        result.update(range(first, last + 1))
    return result


def extract_pdf(path, layout="simples", selection=None, margin_top=0, margin_bottom=0):
    """Extrai texto de PDFs com camada textual. Medidas de corte em pontos PDF."""
    try:
        import pdfplumber
    except ImportError as error:
        raise ValueError("Instale a dependência com python -m pip install -r requirements.txt.") from error
    pages = []
    empty_pages = []
    with pdfplumber.open(path) as pdf:
        if selection and max(selection) > len(pdf.pages):
            raise ValueError(f"O PDF só tem {len(pdf.pages)} páginas.")
        for index, page in enumerate(pdf.pages, 1):
            if selection and index not in selection:
                continue
            if margin_top < 0 or margin_bottom < 0 or margin_top + margin_bottom >= page.height:
                raise ValueError(f"Margens de corte inválidas na página {index}.")
            x0, y0, x1, y1 = page.bbox
            reading = page.crop((x0, y0 + margin_top, x1, y1 - margin_bottom))
            mid = (x0 + x1) / 2
            regions = [reading] if layout == "simples" else [
                reading.crop((x0, y0 + margin_top, mid, y1 - margin_bottom)),
                reading.crop((mid, y0 + margin_top, x1, y1 - margin_bottom))
            ]
            columns = []
            for region in regions:
                lines = (region.extract_text(x_tolerance=2, y_tolerance=3) or "").splitlines()
                columns.append([collapse_space(line) for line in lines if line.strip()])
            if not any(columns):
                empty_pages.append(index)
                continue
            pages.append((columns[0], columns[-1], columns))
    if not pages:
        raise ValueError("As páginas selecionadas não têm camada de texto. Faça OCR antes de extrair.")
    if empty_pages:
        print("Atenção: páginas sem texto ignoradas: " + ", ".join(map(str, empty_pages)), file=sys.stderr)
    return clean_pages(pages)


def expand_options(line):
    matches = list(INLINE_OPTION.finditer(line))
    labels = [match.group(1) for match in matches]
    if len(labels) < 2 or labels != sorted(set(labels)):
        return [line]
    chunks = [line[:matches[0].start()].strip()]
    chunks.extend(line[match.start():matches[index + 1].start() if index + 1 < len(matches) else None].strip()
                  for index, match in enumerate(matches))
    return [chunk for chunk in chunks if chunk]


def normalize_quotes(value):
    return value.replace("«", "“").replace("»", "”")


def text_lines(raw):
    for line in raw.splitlines():
        stripped = normalize_quotes(line.strip())
        if stripped:
            yield from expand_options(stripped)


def parse_questions(raw, expected=None):
    """Identifica blocos numerados e mantém parágrafos dentro de cada alternativa."""
    questions = []
    current = None
    target = None
    for line in text_lines(raw):
        header = QUESTION.fullmatch(line)
        option = OPTION.fullmatch(line)
        metadata = METADATA.fullmatch(line)
        # A standalone number from the key can start the first real item after a data table.
        known_heading = header and expected and int(header.group(1)) in expected and not header.group(2)
        if header and (
            known_heading or current is None or (current["alternativas"] and not current.get("inline_explanation"))
            or current.get("inline_key") or current.get("inline_explanation")
            or line.startswith("#") or line.casefold().startswith(("questão", "questao"))
        ):
            if current:
                questions.append(current)
            current = {"number": int(header.group(1)), "enunciado": [header.group(2) or ""], "alternativas": {}}
            target = current["enunciado"]
        elif not current:
            continue
        elif option:
            letter = (option.group(1) or option.group(2)).upper()
            if letter in current["alternativas"]:
                current["duplicate_option"] = True
            target = [option.group(3) or ""]
            current["alternativas"][letter] = target
        elif metadata and metadata.group(1).casefold() == "gabarito":
            current["inline_key"] = metadata.group(2).strip().upper()
            target = None
        elif metadata:
            target = [metadata.group(2)]
            current["inline_explanation"] = target
        elif target is not None:
            target.append(line)
    if current:
        questions.append(current)
    return questions


def read_answers(path):
    raw = text_file(path, 1024 * 1024) if path else ""
    answers = {}
    position = 0
    for match in ENTRY.finditer(raw):
        if raw[position:match.start()].strip(" \r\n\t,;"):
            raise ValueError(f"Gabarito inválido antes de {match.group(0)!r}. Use 1:A, 2:C, 3:ANULADA.")
        number = int(match.group(1))
        if number < 1 or number in answers:
            raise ValueError(f"Número inválido ou duplicado no gabarito: {number}.")
        value = match.group(2).upper()
        answers[number] = value if value in tuple(LETTERS) else None
        position = match.end()
    if raw[position:].strip(" \r\n\t,;") or path and not answers:
        raise ValueError("Gabarito inválido ou vazio. Use 1:A, 2:C, 3:ANULADA.")
    return answers


def read_comments(path):
    if not path:
        return {}
    comments = read_json(path)
    if not isinstance(comments, dict) or not all(re.fullmatch(r"[1-9]\d{0,3}", key) for key in comments):
        raise ValueError("Comentários devem usar um objeto JSON com números das questões como chaves.")
    for value in comments.values():
        check_text(value, 8000, "Comentário")
    return comments


def pack_questions(blocks, answer_key, comments, args, source_has_keys, context=""):
    selected = page_ids(args.questoes) if args.questoes else None
    targets = selected or (set(answer_key) if source_has_keys and answer_key else None)
    seen = set()
    issues = []
    packed = []
    for block in blocks:
        number = block["number"]
        if targets is not None and number not in targets:
            continue
        if not number or number in seen:
            raise ValueError(f"Questão {number} inválida ou repetida na extração. Confira o layout e as páginas.")
        seen.add(number)
        if number in answer_key and answer_key[number] is None:
            print(f"Questão {number} anulada e ignorada.", file=sys.stderr)
            continue
        inline = block.get("inline_key")
        answer = answer_key.get(number, inline)
        if inline and number in answer_key and inline != answer:
            issues.append(f"{number}: gabarito do texto diverge do arquivo")
            continue
        options = {letter: "\n".join(lines).strip() for letter, lines in block["alternativas"].items()}
        stem = "\n".join(block["enunciado"]).strip()
        if not stem or block.get("duplicate_option") or set(options) != set(LETTERS) or not all(options.values()):
            issues.append(f"{number}: enunciado ou alternativas A–E incompletas")
            continue
        if answer not in tuple(LETTERS):
            issues.append(f"{number}: gabarito ausente ou inválido")
            continue
        explanation = comments.get(str(number)) or "\n".join(block.get("inline_explanation", [])).strip()
        packed.append({
            "id": f"{args.prefixo}-{number:03}",
            "assunto_id": args.assunto_id,
            "banca_ano": args.banca_ano,
            "enunciado": normalize_quotes((context + "\n\n" if context else "") + stem),
            "alternativas": {letter: options[letter] for letter in LETTERS},
            "gabarito": answer,
            "explicacao": explanation or f"Gabarito informado: {answer}. Comentário ainda não cadastrado."
        })
    if targets:
        missing = sorted(number for number in targets - seen if number not in answer_key or answer_key[number] is not None)
        issues.extend(f"{number}: questão não encontrada" for number in missing)
    if issues:
        summary = "; ".join(issues[:15]) + (f"; e mais {len(issues)-15}" if len(issues) > 15 else "")
        if not args.permitir_parcial:
            raise ValueError("Extração incompleta: " + summary + ". Confira o PDF, o gabarito e o layout.")
        print("Questões ignoradas: " + summary, file=sys.stderr)
    return packed


def format_pill(raw, example=None):
    points = []
    examples = []
    for raw_line in raw.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        line = BULLET.sub("", line)
        if EXAMPLE.match(line):
            examples.append(line)
        else:
            points.append(line)
    if example:
        examples = ["Exemplo: " + example.strip()]
    if not 1 <= len(points) <= 4 or len(examples) > 1:
        raise ValueError("A pílula deve ter entre 1 e 4 linhas de teoria e no máximo 1 linha de exemplo.")
    return "\n".join([*(f"- {point}" for point in points), *examples])


def convert_text(path, example=None):
    """Converte TXT ou Markdown simples em teoria e, opcionalmente, questões."""
    raw = text_file(path)
    delimiter = re.search(r"^\s*#{1,6}\s+Quest(?:ão|ao)\s+\d{1,4}\b", raw, re.MULTILINE | re.IGNORECASE)
    end = delimiter.start() if delimiter else len(raw)
    pill = format_pill(raw[:end], example)
    return pill, parse_questions(raw[end:]) if delimiter else []


def merge_banks(current, incoming):
    """Mescla por ID. Colisões de conteúdo abortam antes de qualquer escrita."""
    result = {}
    for key in ("assuntos", "questoes"):
        combined = {item["id"]: item for item in current[key]}
        for item in incoming[key]:
            old = combined.get(item["id"])
            if old and old != item:
                raise ValueError(f"ID {item['id']} já existe com conteúdo diferente. Confira o prefixo, o assunto e o caderno.")
            combined[item["id"]] = item
        result[key] = list(combined.values())
    return validate_bank(result)


@contextmanager
def output_lock(path):
    """Protege o mesmo arquivo de saída contra duas execuções simultâneas."""
    lock = path.with_name(f".{path.name}.lock")
    try:
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError as error:
        raise ValueError(f"Há outra gravação em andamento para {path.name}.") from error
    try:
        os.close(descriptor)
        yield
    finally:
        lock.unlink(missing_ok=True)


def write_json(path, bank):
    content = json.dumps(bank, indent=2, ensure_ascii=False) + "\n"
    if len(content.encode("utf-8")) > FILE_LIMIT:
        raise ValueError("O JSON excede o limite de 32 MB para importação no aplicativo.")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def parse_cli():
    parser = argparse.ArgumentParser(description=__doc__)
    sources = parser.add_mutually_exclusive_group(required=True)
    sources.add_argument("--pdf", type=Path, help="Prova em PDF com camada de texto.")
    sources.add_argument("--texto", type=Path, help="Arquivo TXT/MD com pílula e questões opcionais.")
    parser.add_argument("--gabarito", type=Path, help="UTF-8 no formato 1:A, 2:C, 3:ANULADA.")
    parser.add_argument("--contexto", type=Path, help="Texto comum para incluir no enunciado de todas as questões selecionadas.")
    parser.add_argument("--comentarios", type=Path, help='JSON no formato {"1": "Comentário..."}.')
    parser.add_argument("--banco", type=Path, help="Banco base adicional para mesclar.")
    parser.add_argument("--saida", type=Path, default=Path("banco_estudos.json"))
    parser.add_argument("--assunto-id", required=True)
    parser.add_argument("--disciplina")
    parser.add_argument("--titulo")
    parser.add_argument("--pilula", type=Path, help="Pílula em TXT/MD para provas PDF.")
    parser.add_argument("--exemplo", help="Exemplo prático para a pílula.")
    parser.add_argument("--prefixo", help="ID estável e exclusivo da prova e caderno.")
    parser.add_argument("--banca-ano")
    parser.add_argument("--layout", choices=("simples", "duas-colunas"), default="simples")
    parser.add_argument("--paginas", help="Páginas PDF, como 2-5,8.")
    parser.add_argument("--questoes", help="Números das questões, como 4-9,12.")
    parser.add_argument("--margem-superior", type=float, default=0, help="Pontos PDF a cortar do topo.")
    parser.add_argument("--margem-inferior", type=float, default=0, help="Pontos PDF a cortar da base.")
    parser.add_argument("--permitir-parcial", action="store_true", help="Omite questões incompletas e lista os números afetados.")
    return parser.parse_args()


def run(args):
    if not re.fullmatch(ID, args.assunto_id):
        raise ValueError("--assunto-id inválido. Use letras ASCII, números, hífen ou sublinhado.")
    if args.pdf and not args.gabarito:
        raise ValueError("Informe --gabarito para extrair uma prova PDF.")
    if args.banco and not args.banco.is_file():
        raise ValueError("O banco base informado não existe.")

    answers = read_answers(args.gabarito)
    if args.pdf:
        selection = page_ids(args.paginas) if args.paginas else None
        raw = extract_pdf(args.pdf, args.layout, selection, args.margem_superior, args.margem_inferior)
        expected = page_ids(args.questoes) if args.questoes else set(answers)
        blocks = parse_questions(raw, expected)
        pill = format_pill(text_file(args.pilula), args.exemplo) if args.pilula else None
    else:
        pill, blocks = convert_text(args.texto, args.exemplo)
    has_questions = bool(blocks or args.pdf or args.gabarito)
    questions = []
    if has_questions:
        if not args.prefixo or not re.fullmatch(ID, args.prefixo) or len(args.prefixo) > 115 or not args.banca_ano:
            raise ValueError("Informe --prefixo (até 115 caracteres) e --banca-ano para as questões.")
        context = text_file(args.contexto).strip() if args.contexto else ""
        questions = pack_questions(blocks, answers, read_comments(args.comentarios), args, bool(args.pdf), context)
        if not questions:
            raise ValueError("Nenhuma questão completa e válida foi encontrada.")

    args.saida.parent.mkdir(parents=True, exist_ok=True)
    with output_lock(args.saida):
        base = {"assuntos": [], "questoes": []}
        paths = dict.fromkeys(path.resolve() for path in (args.banco, args.saida) if path and path.is_file())
        for path in paths:
            base = merge_banks(base, validate_bank(read_json(path)))
        existing = next((topic for topic in base["assuntos"] if topic["id"] == args.assunto_id), {})
        topic = {
            "id": args.assunto_id,
            "disciplina": args.disciplina or existing.get("disciplina"),
            "titulo": args.titulo or existing.get("titulo"),
            "pilula_teorica": pill or existing.get("pilula_teorica")
        }
        if not all(topic.values()):
            raise ValueError("Para um assunto novo, informe --disciplina, --titulo e a pílula com --pilula ou --texto.")
        package = validate_bank({"assuntos": [topic], "questoes": questions})
        complete = merge_banks(base, package)
        write_json(args.saida, complete)
    added = len(complete["questoes"]) - len(base["questoes"])
    print(f"{args.saida}: {added} questões novas, {len(complete['questoes'])} no banco e {len(complete['assuntos'])} assuntos.")


def main():
    args = parse_cli()
    try:
        run(args)
    except (OSError, TypeError, ValueError) as error:
        print(f"Erro: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        # pdfplumber / pdfminer use their own exception classes for damaged or protected PDFs.
        if type(error).__module__.startswith(("pdfplumber", "pdfminer")):
            print(f"Erro ao ler PDF: {error or type(error).__name__}", file=sys.stderr)
            return 1
        raise
    return 0


if __name__ == "__main__":
    sys.exit(main())
