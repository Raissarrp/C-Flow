"""Regressions for FGV source validation and the first real contest page."""

import unittest
from unittest.mock import patch

from backend.batch_import import ImportSourceError, fgv_url, list_fgv_documents


class BatchImportTest(unittest.TestCase):
    def test_only_official_https_pages_and_pdfs_are_accepted(self):
        self.assertEqual(
            fgv_url("https://conhecimento.fgv.br/concursos/banestes21", page=True),
            "https://conhecimento.fgv.br/concursos/banestes21"
        )
        for value in (
            "http://conhecimento.fgv.br/concursos/banestes21",
            "https://example.com/concursos/banestes21",
            "https://conhecimento.fgv.br:invalid/concursos/banestes21",
            "https://conhecimento.fgv.br/sites/default/files/concursos/prova.pdf?next=1"
        ):
            with self.subTest(value=value), self.assertRaises(ImportSourceError):
                fgv_url(value, page="/concursos/" in value and "files" not in value)

    def test_lists_banestes_booklets_and_differentiates_final_key(self):
        html = """<html><head><title>Concurso Banestes 2021</title></head><body>
        <a href="/sites/default/files/concursos/resultado_definitivo_prova_objetiva.pdf">Resultado Definitivo da Prova Objetiva</a>
        <a href="/sites/default/files/concursos/gabarito_preliminar.pdf">Gabarito Oficial Preliminar da Prova</a>
        <a href="/sites/default/files/concursos/gabarito_definitivo.pdf">Gabarito Oficial Definitivo da Prova</a>
        <a href="/sites/default/files/concursos/desenvolvimento_tipo_1.pdf">Desenvolvimento de Sistemas</a>
        <a href="/sites/default/files/concursos/suporte_tipo_1.pdf">Suporte e Infraestrutura</a>
        <a href="/sites/default/files/concursos/seguranca_tipo_1.pdf">Segurança da Informação</a>
        </body></html>""".encode("iso-8859-1")
        with patch("backend.batch_import.fetch_fgv", return_value=(
            "https://conhecimento.fgv.br/concursos/banestes21", html, "text/html", "iso-8859-1"
        )):
            result = list_fgv_documents("https://conhecimento.fgv.br/concursos/banestes21")
        exams = [doc["title"] for doc in result["documents"] if doc["kind"] == "exam"]
        keys = [doc for doc in result["documents"] if doc["kind"] == "answer_key"]
        self.assertEqual(exams, [
            "Desenvolvimento de Sistemas", "Suporte e Infraestrutura", "Segurança da Informação"
        ])
        self.assertEqual(len(keys), 2)
        self.assertFalse(next(doc for doc in keys if "Preliminar" in doc["title"])["definitive"])
        self.assertTrue(next(doc for doc in keys if "Definitivo" in doc["title"])["definitive"])


if __name__ == "__main__":
    unittest.main()
