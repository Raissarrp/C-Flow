"""Regressões da leitura do gabarito definitivo em PDF."""

import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend.pdf_ingest import extract_pdf_with_pages, pdf_answers, pdf_answers_for_heading


class PdfAnswerTest(unittest.TestCase):
    def answers(self, text, heading=""):
        page = SimpleNamespace(extract_text=lambda: text)
        pdf = nullcontext(SimpleNamespace(pages=[page]))
        with patch("backend.pdf_ingest.pdfplumber.open", return_value=pdf):
            return pdf_answers(Path("amostra.pdf"), 1, heading)

    def test_caderno_com_item_anulado(self):
        text = "Gabarito definitivo\nTipo 1\n1 2 3\nA * C\n4 5 6\nC E B"
        self.assertEqual(self.answers(text, "Tipo 1"), {1: "A", 2: None, 3: "C", 4: "C", 5: "E", 6: "B"})

    def test_mais_de_um_caderno_exige_cabecalho(self):
        text = "Gabarito definitivo\nTipo 1\n1 2 3\nA B C\nTipo 2\n1 2 3\nC E B"
        with self.assertRaisesRegex(ValueError, "mais de uma grade"):
            self.answers(text)
        self.assertEqual(self.answers(text, "Tipo 2"), {1: "C", 2: "E", 3: "B"})

    def test_recusa_gabarito_preliminar(self):
        with self.assertRaisesRegex(ValueError, "definitivo"):
            self.answers("Gabarito preliminar\n1 2 3\nA B C")

    def test_associa_secao_com_caracteres_corrompidos_no_pdf(self):
        text = (
            "GABARITO DEFINITIVO\n"
            "Analista em Tecnologia da Informa��o - Seguran�a da Informa��o - Tipo 1\n"
            "1 2 3\nA B C"
        )
        page = SimpleNamespace(extract_text=lambda: text)
        pdf = nullcontext(SimpleNamespace(pages=[page]))
        with patch("backend.pdf_ingest.pdfplumber.open", return_value=pdf):
            page_number, answers = pdf_answers_for_heading(
                Path("gabarito.pdf"),
                "Analista em Tecnologia da Informação - Segurança da Informação - Tipo 1"
            )
        self.assertEqual(page_number, 1)
        self.assertEqual(answers, {1: "A", 2: "B", 3: "C"})

    def test_mapa_de_pagina_ignora_pagina_vazia(self):
        class Page:
            bbox = (0, 0, 100, 100)

            def __init__(self, text):
                self.text = text

            def extract_text(self, **_kwargs):
                return self.text

        pages = [Page(""), Page("47. Enunciado\n(A) alternativa")]
        pdf = nullcontext(SimpleNamespace(pages=pages))
        with patch("backend.pdf_ingest.pdfplumber.open", return_value=pdf):
            text, page_map = extract_pdf_with_pages(Path("prova.pdf"))
        self.assertIn("47. Enunciado", text)
        self.assertEqual(page_map[47], 2)
