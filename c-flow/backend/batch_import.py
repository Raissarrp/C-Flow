"""Fontes e validação para lotes de provas oficiais da FGV."""

import hashlib
import html.parser
import re
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_INDEX_BYTES = 2 * 1024 * 1024
MAX_PDF_BYTES = 32 * 1024 * 1024
FGV_HOSTS = {"conhecimento.fgv.br", "www.conhecimento.fgv.br"}


class ImportSourceError(ValueError):
    pass


def fold(value):
    ascii_text = unicodedata.normalize("NFKD", value.replace("\ufffd", "")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", ascii_text.casefold()).strip()


def fgv_url(value, *, page=False):
    if not isinstance(value, str) or len(value) > 2048:
        raise ImportSourceError("Informe um endereço oficial da FGV válido.")
    parsed = urlsplit(value)
    try:
        port = parsed.port
    except ValueError as error:
        raise ImportSourceError("Informe um endereço oficial da FGV válido.") from error
    if (parsed.scheme != "https" or parsed.hostname not in FGV_HOSTS or parsed.username
            or parsed.password or port not in (None, 443) or parsed.query or parsed.fragment):
        raise ImportSourceError("Só são aceitos endereços HTTPS oficiais da FGV, sem redirecionamento externo.")
    if page:
        if not re.fullmatch(r"/concursos/[A-Za-z0-9_-]+/?", parsed.path):
            raise ImportSourceError("Use a página oficial do concurso da FGV.")
    elif not (parsed.path.lower().endswith(".pdf")
              and parsed.path.startswith("/sites/default/files/concursos/")):
        raise ImportSourceError("O documento precisa ser um PDF oficial de concursos da FGV.")
    return parsed.geturl()


class _FgvRedirect(HTTPRedirectHandler):
    def __init__(self):
        super().__init__()
        self.count = 0

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.count += 1
        if self.count > 4:
            raise ImportSourceError("A fonte oficial excedeu o limite de redirecionamentos.")
        fgv_url(newurl, page=urlsplit(newurl).path.startswith("/concursos/"))
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_fgv(url, *, page=False, limit=MAX_PDF_BYTES, timeout=20):
    url = fgv_url(url, page=page)
    request = Request(url, headers={"User-Agent": "C-Flow-import/1.0", "Accept": "text/html,application/pdf"})
    try:
        with build_opener(_FgvRedirect()).open(request, timeout=timeout) as response:
            final_url = fgv_url(response.geturl(), page=page)
            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) > limit:
                raise ImportSourceError("O documento excede o limite de tamanho.")
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ImportSourceError("O documento excede o limite de tamanho.")
            return final_url, data, response.headers.get_content_type(), response.headers.get_content_charset() or "utf-8"
    except ImportSourceError:
        raise
    except (HTTPError, URLError, TimeoutError, OSError, ValueError) as error:
        raise ImportSourceError("Não foi possível acessar a fonte oficial da FGV.") from error


class _LinkParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links = []
        self.title_parts = []
        self._anchor = None
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag.lower() == "title":
            self._in_title = True
        if tag.lower() == "a" and attributes.get("href"):
            self._anchor = {"href": attributes["href"], "text": []}

    def handle_endtag(self, tag):
        if tag.lower() == "title":
            self._in_title = False
        if tag.lower() == "a" and self._anchor:
            self.links.append((self._anchor["href"], " ".join(self._anchor["text"])))
            self._anchor = None

    def handle_data(self, data):
        if self._in_title:
            self.title_parts.append(data)
        if self._anchor:
            self._anchor["text"].append(data.strip())


def list_fgv_documents(page_url):
    final_url, raw, media_type, charset = fetch_fgv(page_url, page=True, limit=MAX_INDEX_BYTES)
    if media_type not in {"text/html", "application/xhtml+xml"}:
        raise ImportSourceError("A página oficial não retornou HTML.")
    parser = _LinkParser()
    page_text = raw.decode(charset, errors="replace")
    parser.feed(page_text)
    title = " ".join(parser.title_parts).strip() or "Concurso FGV"
    text = fold(title + " " + page_text)
    year_match = re.search(r"\b20\d{2}\b", text)
    year = year_match.group(0) if year_match else ""
    documents, seen = [], set()
    for href, label in parser.links:
        url = urljoin(final_url, href)
        try:
            url = fgv_url(url)
        except ImportSourceError:
            continue
        folded = fold(label + " " + url.rsplit("/", 1)[-1])
        is_key = "gabarito" in folded
        is_booklet = (not is_key and "resultado" not in folded and bool(re.search(
            r"\b(tipo \d|caderno|prova|desenvolvimento de sistemas|suporte e infraestrutura|seguranca da informacao)\b",
            folded
        )))
        if not (is_key or is_booklet) or url in seen:
            continue
        seen.add(url)
        documents.append({
            "id": hashlib.sha256(url.encode()).hexdigest()[:24],
            "title": re.sub(r"\s+", " ", label).strip() or url.rsplit("/", 1)[-1],
            "url": url,
            "kind": "answer_key" if is_key else "exam",
            "definitive": is_key and bool(re.search(r"\b(definitivo|definitiva|final)\b", folded))
        })
    if not documents:
        raise ImportSourceError("A página não contém PDFs de prova ou gabarito reconhecidos.")
    return {"page_url": final_url, "title": title, "year": year, "documents": documents}


def stable_booklet_key(contest_url, exam_url):
    return hashlib.sha256((fgv_url(contest_url, page=True) + "\n" + fgv_url(exam_url)).encode()).hexdigest()


def stable_question_id(booklet_key, number):
    if not re.fullmatch(r"[a-f0-9]{64}", booklet_key) or not 1 <= number <= 9999:
        raise ValueError("Identidade do caderno ou número de questão inválido.")
    return f"fgv-{booklet_key[:32]}-{number:04}"
