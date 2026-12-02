"""Focused tests for stable, independently reviewable batch extraction."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.batch_import import stable_question_id
from backend.batch_worker import _extract_items, run


class BatchWorkerTest(unittest.TestCase):
    def test_questions_keep_stable_ids_pages_and_annulment(self):
        key = "a" * 64
        job = {
            "batch": {"ano": "2021"},
            "booklet": {
                "chave_externa": key,
                "secao_gabarito": "Analista de Sistemas - Tipo 1",
                "layout": "simples",
                "cargo": "Analista de Sistemas",
                "tipo": "Tipo 1",
                "assunto_id": "banestes-ds",
            },
        }
        documents = [{"funcao": "prova", "id": "proof"}, {"funcao": "gabarito", "id": "key"}]
        text = "\n".join([
            "1. Qual alternativa está correta?",
            "(A) Primeira alternativa",
            "(B) Segunda alternativa",
            "(C) Terceira alternativa",
            "(D) Quarta alternativa",
            "(E) Quinta alternativa",
            "2. Questão anulada.",
        ])
        with TemporaryDirectory() as directory:
            exam = Path(directory) / "exam.pdf"
            answer_key = Path(directory) / "key.pdf"
            exam.write_bytes(b"%PDF-")
            answer_key.write_bytes(b"%PDF-")
            with patch("backend.batch_worker.pdf_answers_for_heading", return_value=(2, {1: "A", 2: None})), \
                 patch("backend.batch_worker.extract_pdf_with_pages", return_value=(text, {1: 4, 2: 5})):
                items = _extract_items(exam, answer_key, documents, job, "b" * 64)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["questao_id"], stable_question_id(key, 1))
        self.assertEqual(items[0]["estado"], "pronta")
        self.assertEqual(items[0]["pagina_prova"], 4)
        self.assertTrue(items[0]["gabarito_definitivo"])
        self.assertEqual(items[1]["estado"], "anulada")
        self.assertIsNone(items[1]["dados"])
        self.assertEqual(items[1]["pagina_prova"], 5)

    def test_ambiguous_answer_section_stays_pending(self):
        job = {
            "batch": {"ano": "2021"},
            "booklet": {
                "chave_externa": "c" * 64,
                "secao_gabarito": "Cargo e tipo ambíguos",
                "layout": "simples",
                "cargo": "Cargo",
                "tipo": "Tipo 1",
                "assunto_id": "banestes",
            },
        }
        documents = [{"funcao": "prova", "id": "proof"}, {"funcao": "gabarito", "id": "key"}]
        text = "\n".join([
            "1. Enunciado.",
            "(A) Um",
            "(B) Dois",
            "(C) Tres",
            "(D) Quatro",
            "(E) Cinco",
        ])
        with TemporaryDirectory() as directory:
            exam = Path(directory) / "exam.pdf"
            answer_key = Path(directory) / "key.pdf"
            exam.write_bytes(b"%PDF-")
            answer_key.write_bytes(b"%PDF-")
            with patch("backend.batch_worker.pdf_answers_for_heading",
                       side_effect=ValueError("A seção do gabarito não foi identificada uma única vez.")), \
                 patch("backend.batch_worker.extract_pdf_with_pages", return_value=(text, {1: 3})):
                items = _extract_items(exam, answer_key, documents, job, "d" * 64)
        self.assertEqual(items[0]["estado"], "pendente")
        self.assertEqual(items[0]["motivos"], ["Metadados ambíguos: seção do gabarito não identificada."])

    def test_one_failed_booklet_does_not_stop_later_queue_messages(self):
        messages = [
            {"msg_id": 1, "message": {"job_id": "11111111-1111-4111-8111-111111111111"}},
            {"msg_id": 2, "message": {"job_id": "22222222-2222-4222-8222-222222222222"}},
        ]
        rpc_calls = []

        def fake_rpc(name, body):
            rpc_calls.append((name, body))
            if name == "cflow_worker_read":
                return messages
            return True

        with patch("backend.batch_worker.rpc", side_effect=fake_rpc), \
             patch("backend.batch_worker.process_job", side_effect=[RuntimeError("simulated"), {"items": 1}]), \
             patch("builtins.print"):
            run(once=True)
        self.assertIn(("cflow_worker_fail", {
            "p_job_id": "11111111-1111-4111-8111-111111111111", "p_error": "simulated"
        }), rpc_calls)
        self.assertIn(("cflow_worker_archive", {"p_message_id": 1}), rpc_calls)
        self.assertIn(("cflow_worker_archive", {"p_message_id": 2}), rpc_calls)


if __name__ == "__main__":
    unittest.main()
