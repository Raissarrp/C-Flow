export const LETTERS = ['A', 'B', 'C', 'D', 'E'];
export const NOTE_LIMIT = 2000;
export const FILE_LIMIT = 32 * 1024 * 1024;
const INTERVALS = [1, 7, 15, 30];
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;
const STABLE_IMPORTED_QUESTION = /^fgv-[a-f0-9]{32}-\d{4}$/;
const ATTEMPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const outcomes = ['acerto', 'erro', 'chute'];

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function fields(value, names, label) {
  ensure(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length
    && names.every(name => Object.hasOwn(value, name)), label + ' tem campos inválidos.');
}

function checkText(value, max, label) {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    label + ' deve conter texto de até ' + max + ' caracteres.');
}

function checkIds(items, field) {
  const ids = new Set();
  for (const item of items) {
    const id = item[field];
    ensure(typeof id === 'string' && ID.test(id), 'ID inválido.');
    ensure(!ids.has(id), 'ID duplicado no arquivo: ' + id + '.');
    ids.add(id);
  }
  return ids;
}

export function validateBank(bank) {
  fields(bank, ['assuntos', 'questoes'], 'Pacote');
  ensure(Array.isArray(bank.assuntos) && Array.isArray(bank.questoes)
    && bank.assuntos.length <= 2000 && bank.questoes.length <= 10000,
  'O pacote deve ter até 2.000 assuntos e 10.000 questões.');
  for (const topic of bank.assuntos) {
    fields(topic, ['id', 'disciplina', 'titulo', 'pilula_teorica'], 'Assunto');
    checkText(topic.disciplina, 120, 'Disciplina');
    checkText(topic.titulo, 180, 'Título');
    checkText(topic.pilula_teorica, 2500, 'Pílula teórica');
  }
  const topics = checkIds(bank.assuntos, 'id');
  for (const question of bank.questoes) {
    fields(question, ['id', 'assunto_id', 'banca_ano', 'enunciado', 'alternativas', 'gabarito', 'explicacao'], 'Questão');
    ensure(topics.has(question.assunto_id), 'Assunto ausente no pacote para a questão ' + question.id + '.');
    checkText(question.banca_ano, 180, 'Banca/ano');
    checkText(question.enunciado, 15000, 'Enunciado');
    checkText(question.explicacao, 8000, 'Explicação');
    fields(question.alternativas, LETTERS, 'Alternativas');
    for (const letter of LETTERS) checkText(question.alternativas[letter], 6000, 'Alternativa ' + letter);
    ensure(LETTERS.includes(question.gabarito), 'Gabarito inválido na questão ' + question.id + '.');
  }
  checkIds(bank.questoes, 'id');
  return bank;
}

export function mergeBanks(current, incoming) {
  validateBank(incoming);
  const report = { assuntos: 0, questoes: 0, repetidos: 0, conflitos: 0 };
  const conflicts = new Set();
  const bank = {};
  for (const key of ['assuntos', 'questoes']) {
    const byId = new Map(current[key].map(item => [item.id, item]));
    for (const item of incoming[key]) {
      if (byId.has(item.id)) {
        report.repetidos += 1;
        const previous = byId.get(item.id);
        if (key === 'assuntos' && previous.disciplina !== item.disciplina) conflicts.add(item.id);
        continue;
      }
      if (key === 'questoes' && conflicts.has(item.assunto_id)) {
        report.conflitos += 1;
        continue;
      }
      byId.set(item.id, item);
      report[key] += 1;
    }
    bank[key] = [...byId.values()];
  }
  validateBank(bank);
  return { bank, report };
}

export function dayKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
}

function addDays(key, days) {
  // Use civil dates, independent of DST and the device's current time zone.
  const date = new Date(key + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function reviewAfter(previous, outcome, day) {
  const streak = outcome === 'acerto' ? (previous?.acertos_consecutivos ?? 0) + 1 : 0;
  const days = INTERVALS[Math.min(Math.max(0, streak - 1), INTERVALS.length - 1)];
  return { acertos_consecutivos: streak, proxima_revisao: addDays(day, days), outcome };
}

const compareAttempts = (a, b) => a.at - b.at || a.id.localeCompare(b.id);

export function studySummary(attempts) {
  const reviews = new Map();
  const stats = { acerto: 0, erro: 0, chute: 0 };
  for (const attempt of attempts.slice().sort(compareAttempts)) {
    const result = reviewAfter(reviews.get(attempt.questionId), attempt.outcome, attempt.day);
    reviews.set(attempt.questionId, result);
    stats[attempt.outcome] += 1;
  }
  return { reviews, stats };
}

export function sortedQueue(reviews, today = dayKey()) {
  return [...reviews.entries()].sort(([, a], [, b]) =>
    Number(a.proxima_revisao > today) - Number(b.proxima_revisao > today)
    || Number(a.outcome === 'acerto') - Number(b.outcome === 'acerto')
    || a.proxima_revisao.localeCompare(b.proxima_revisao));
}

function validTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value < 253370764800000;
}

function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateBackup(backup) {
  fields(backup, ['formato', 'versao', 'banco', 'tentativas', 'notas'], 'Backup');
  ensure(backup.formato === 'modo-onibus-progresso' && backup.versao === 1, 'Formato de backup incompatível.');
  validateBank(backup.banco);
  ensure(Array.isArray(backup.tentativas) && backup.tentativas.length <= 100000
    && Array.isArray(backup.notas) && backup.notas.length <= 10000, 'Backup excede o limite de registros.');
  const questions = new Map(backup.banco.questoes.map(question => [question.id, question]));
  const attempts = new Set();
  for (const attempt of backup.tentativas) {
    fields(attempt, ['id', 'questionId', 'answer', 'outcome', 'at', 'day'], 'Tentativa');
    const question = questions.get(attempt.questionId);
    ensure(question && typeof attempt.id === 'string' && ATTEMPT_ID.test(attempt.id)
      && !attempts.has(attempt.id) && LETTERS.includes(attempt.answer)
      && outcomes.includes(attempt.outcome)
      && ((attempt.answer === question.gabarito) === (attempt.outcome !== 'erro')
        || STABLE_IMPORTED_QUESTION.test(question.id))
      && validTime(attempt.at) && validDay(attempt.day), 'O backup contém uma tentativa inválida.');
    attempts.add(attempt.id);
  }
  const notes = checkIds(backup.notas.map(note => {
    fields(note, ['questionId', 'text', 'at'], 'Nota');
    ensure(questions.has(note.questionId) && typeof note.text === 'string'
      && note.text.length <= NOTE_LIMIT && validTime(note.at), 'O backup contém uma nota inválida.');
    return note;
  }), 'questionId');
  ensure(notes.size <= questions.size, 'O backup contém notas sem questão.');
  return backup;
}

export function makeBackup(state) {
  return { formato: 'modo-onibus-progresso', versao: 1, banco: state.bank, tentativas: state.attempts, notas: state.notes };
}

function sameQuestion(a, b) {
  return a && b && a.assunto_id === b.assunto_id && a.enunciado === b.enunciado && a.gabarito === b.gabarito
    && LETTERS.every(letter => a.alternativas[letter] === b.alternativas[letter]);
}

export function mergeCatalogPackage(current, incoming, updates = []) {
  const { bank, report } = mergeBanks(current, incoming);
  if (!Array.isArray(updates)) throw new Error('Revisões do catálogo inválidas.');
  const incomingQuestions = new Map(incoming.questoes.map(question => [question.id, question]));
  const currentQuestions = new Map(current.questoes.map(question => [question.id, question]));
  const revisions = new Set();
  report.updated = 0;
  for (const update of updates) {
    if (!update || typeof update.id !== 'string' || !ID.test(update.id)
      || !Number.isSafeInteger(update.revisao) || update.revisao < 2
      || Object.keys(update).length !== 2 || revisions.has(update.id)
      || !incomingQuestions.has(update.id) || !currentQuestions.has(update.id)) {
      throw new Error('Revisão do catálogo inválida.');
    }
    revisions.add(update.id);
  }
  const byId = new Map(bank.questoes.map((question, index) => [question.id, index]));
  for (const question of incoming.questoes) {
    const previous = currentQuestions.get(question.id);
    if (!previous) continue;
    if (revisions.has(question.id)) {
      if (previous.assunto_id !== question.assunto_id) {
        report.conflitos += 1;
        continue;
      }
      bank.questoes[byId.get(question.id)] = question;
      report.updated += 1;
    } else if (!sameQuestion(previous, question)) {
      report.conflitos += 1;
    }
  }
  validateBank(bank);
  return { bank, report };
}

export function mergeBackup(state, input) {
  const backup = validateBackup(input);
  const { bank, report } = mergeBanks(state.bank, backup.banco);
  const mergedQuestions = new Map(bank.questoes.map(question => [question.id, question]));
  const compatibleIds = new Set(backup.banco.questoes.filter(question => {
    const currentQuestion = mergedQuestions.get(question.id);
    return currentQuestion && (sameQuestion(currentQuestion, question)
      || STABLE_IMPORTED_QUESTION.test(question.id));
  }).map(question => question.id));
  const attempts = new Map(state.attempts.map(attempt => [attempt.id, attempt]));
  for (const attempt of backup.tentativas) {
    if (!compatibleIds.has(attempt.questionId)) {
      report.conflitos += 1;
      continue;
    }
    const previous = attempts.get(attempt.id);
    // An older copy of the same confirmed answer may precede the "chute" flag.
    if (!previous || (attempt.outcome === 'chute' && previous.outcome === 'acerto'
      && previous.questionId === attempt.questionId && previous.answer === attempt.answer
      && previous.at === attempt.at && previous.day === attempt.day)) attempts.set(attempt.id, attempt);
  }
  const notes = new Map(state.notes.map(note => [note.questionId, note]));
  for (const note of backup.notas) {
    if (!compatibleIds.has(note.questionId)) {
      report.conflitos += 1;
      continue;
    }
    const previous = notes.get(note.questionId);
    if (!previous || previous.at < note.at) notes.set(note.questionId, note);
  }
  return { state: { ...state, bank, attempts: [...attempts.values()], notes: [...notes.values()] }, report };
}

export function candidates(state, mode, discipline, topic, now = dayKey()) {
  const questions = state.bank.questoes;
  if (mode === 'revisao') {
    const byId = new Map(questions.map(question => [question.id, question]));
    const { reviews } = studySummary(state.attempts);
    return sortedQueue(reviews, now).filter(([, item]) => item.proxima_revisao <= now)
      .map(([id]) => byId.get(id)).filter(Boolean);
  }
  if (mode === 'disciplina') {
    const allowed = new Set(state.bank.assuntos.filter(item => item.disciplina === discipline
      && (!topic || topic === item.id)).map(item => item.id));
    return questions.filter(question => allowed.has(question.assunto_id));
  }
  return questions.slice();
}

export function shuffle(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [items[index], items[other]] = [items[other], items[index]];
  }
  return items;
}
