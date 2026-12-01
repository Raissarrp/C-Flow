"""Regressões para cabeçalhos, tipos de alternativa e fusão incremental."""

import json
import tempfile
import unittest
from pathlib import Path

import extrator_questoes as extractor


class ExtractorTest(unittest.TestCase):
    def test_cabecalho_numeros_e_alternativas_em_linha(self):
        raw = """
        1 Arthur Conan Doyle
        2 Agatha Christie
        31
        Analise o cenário.
        (A) um (B) dois (C) três
        (D) quatro
        (E) cinco.
        Continuação.
        32. Outra questão
        A) A
        """
        _, first, second = extractor.parse_questions(raw, {31, 32})
        self.assertEqual(first["number"], 31)
        self.assertEqual(first["alternativas"]["E"], ["cinco.", "Continuação."])
        self.assertEqual(second["number"], 32)

    def test_cabecalhos_e_rodapes_repetidos(self):
        first = ["PROVA BANCA", "1. Enunciado", "(A) Opcao A", "Concurso de 2024"]
        second = ["PROVA BANCA", "2. Enunciado", "(A) Opcao A", "Concurso de 2025"]
        result = extractor.clean_pages([(first, first, [first]), (second, second, [second])])
        self.assertNotIn("PROVA BANCA", result)
        self.assertNotIn("Concurso", result)
        self.assertEqual(result.count("(A) Opcao A"), 2)

    def test_converte_aspas_francesas_em_aspas_tipograficas(self):
        self.assertEqual(list(extractor.text_lines("«Embora avance»")), ["“Embora avance”"])

    def test_gabarito_anulado_e_duplicado(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "gabarito.txt"
            path.write_text("1:A, 2:C\n3:ANULADA", encoding="utf-8")
            self.assertEqual(extractor.read_answers(path), {1: "A", 2: "C", 3: None})
            path.write_text("1:A, 1:B", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicado"):
                extractor.read_answers(path)

    def test_texto_exemplo_e_banco_idempotente(self):
        project = Path(__file__).resolve().parents[1]
        pill, questions = extractor.convert_text(project / "pipeline/exemplos/resumo.md")
        self.assertIn("Exemplo:", pill)
        self.assertEqual(questions[0]["inline_key"], "C")
        seed = json.loads((project / "web/banco_estudos.json").read_text(encoding="utf-8"))
        self.assertEqual(extractor.merge_banks(seed, seed), seed)


if __name__ == "__main__":
    unittest.main()
