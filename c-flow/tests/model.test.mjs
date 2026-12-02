import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  candidates, makeBackup, mergeBackup, mergeBanks, mergeCatalogPackage,
  reviewAfter, studySummary, validateBank
} from '../web/js/model.js';

const seed = JSON.parse(await readFile(new URL('../web/banco_estudos.json', import.meta.url)));
const question = seed.questoes[0];

test('seed e relacionamentos', () => {
  assert.equal(validateBank(seed).questoes.length, 6);
  assert.equal(new Set(seed.assuntos.map(item => item.disciplina)).size, 2);
  const invalid = structuredClone(seed);
  invalid.questoes[0].assunto_id = 'fantasma';
  assert.throws(() => validateBank(invalid), /Assunto ausente/);
});

test('calendário civil, escalonamento e retorno após chute ou erro', () => {
  let review;
  const day = '2028-02-28';
  const dates = ['2028-02-29', '2028-03-06', '2028-03-14', '2028-03-29', '2028-03-29'];
  for (const date of dates) {
    review = reviewAfter(review, 'acerto', day);
    assert.equal(review.proxima_revisao, date);
  }
  for (const outcome of ['erro', 'chute']) {
    assert.deepEqual(reviewAfter(review, outcome, day), {
      acertos_consecutivos: 0, proxima_revisao: '2028-02-29', outcome
    });
  }
});

const attempt = {
  id: '8b609220-020a-4de9-adc0-a964d188adc4', questionId: question.id, answer: question.gabarito,
  outcome: 'acerto', at: Date.parse('2028-02-28T13:00:00Z'), day: '2028-02-28'
};
const local = { bank: seed, attempts: [attempt], notes: [{ questionId: question.id, text: 'local', at: 100 }], session: null };

test('revisão inclui o dia do vencimento', () => {
  assert.equal(candidates(local, 'revisao', '', '', '2028-02-28').length, 0);
  assert.equal(candidates(local, 'revisao', '', '', '2028-02-29')[0].id, question.id);
});

test('importação de banco é idempotente e preserva a semântica de IDs de questões existentes', () => {
  const incoming = structuredClone(seed);
  incoming.questoes[0].gabarito = 'E';
  assert.deepEqual(mergeBanks(seed, incoming).bank, seed);
  const added = { ...question, id: 'nova' };
  incoming.questoes.push(added);
  const merged = mergeBanks(seed, incoming);
  assert.equal(merged.report.questoes, 1);
  assert.equal(mergeBanks(merged.bank, incoming).report.questoes, 0);
});

test('backup idempotente, preserva notas mais novas e mantém chute já registrado', () => {
  const backup = makeBackup({ ...local, attempts: [{ ...attempt, outcome: 'chute' }],
    notes: [{ ...local.notes[0], text: 'antiga', at: 99 }] });
  const { state } = mergeBackup(local, backup);
  assert.equal(state.notes[0].text, 'local');
  assert.equal(state.attempts[0].outcome, 'chute');
  assert.equal(mergeBackup(state, makeBackup(local)).state.attempts.length, 1);
  assert.equal(studySummary(state.attempts).stats.chute, 1);
});

test('backup não associa progresso a uma questão diferente com o mesmo ID', () => {
  const different = structuredClone(local);
  different.bank.questoes[0].enunciado = 'Outro enunciado.';
  const restored = mergeBackup({ ...local, attempts: [], notes: [] }, makeBackup(different));
  assert.equal(restored.report.conflitos, 2);
  assert.equal(restored.state.attempts.length, 0);
  assert.equal(restored.state.notes.length, 0);
});

test('correção versionada mantém a questão, as tentativas e as notas offline', () => {
  const stableId = 'fgv-0123456789abcdef0123456789abcdef-0001';
  const original = { ...question, id: stableId };
  const current = { assuntos: structuredClone(seed.assuntos), questoes: [original] };
  const revised = structuredClone(original);
  revised.gabarito = revised.gabarito === 'A' ? 'B' : 'A';
  const { bank, report } = mergeCatalogPackage(current, {
    assuntos: structuredClone(seed.assuntos), questoes: [revised]
  }, [{ id: stableId, revisao: 2 }]);
  assert.equal(bank.questoes[0].gabarito, revised.gabarito);
  assert.equal(report.updated, 1);

  const oldAttempt = { ...attempt, questionId: stableId, answer: original.gabarito, outcome: 'acerto' };
  const oldState = {
    bank: current, attempts: [oldAttempt],
    notes: [{ questionId: stableId, text: 'anotação antiga', at: 100 }]
  };
  const restored = mergeBackup({ bank, attempts: [], notes: [] }, makeBackup(oldState));
  assert.equal(restored.state.bank.questoes[0].gabarito, revised.gabarito);
  assert.equal(restored.state.attempts[0].id, oldAttempt.id);
  assert.equal(restored.state.notes[0].text, 'anotação antiga');
  assert.doesNotThrow(() => makeBackup({ ...oldState, bank }));
});

test('catálogo não aplica mudança de conteúdo sem marca de revisão', () => {
  const stableId = 'fgv-fedcba9876543210fedcba9876543210-0001';
  const original = { ...question, id: stableId };
  const changed = { ...original, gabarito: original.gabarito === 'A' ? 'B' : 'A' };
  const result = mergeCatalogPackage({
    assuntos: structuredClone(seed.assuntos), questoes: [original]
  }, { assuntos: structuredClone(seed.assuntos), questoes: [changed] });
  assert.equal(result.bank.questoes[0].gabarito, original.gabarito);
  assert.equal(result.report.conflitos, 1);
});
