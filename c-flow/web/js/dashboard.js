import { dayKey, sortedQueue, studySummary } from './model.js';
import { button, el, empty, formatDate, heading, metric, section } from './view.js';

export function renderDashboard(state, renderQueue, goToReview) {
  const now = new Date();
  const today = dayKey(now);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now);
    date.setDate(date.getDate() - 6 + index);
    return { date: dayKey(date), label: new Intl.DateTimeFormat('pt-BR', { weekday: 'short' }).format(date) };
  });
  const { stats, reviews } = studySummary(state.attempts);
  const due = [...reviews.values()].filter(item => item.proxima_revisao <= today).length;
  const count = state.attempts.length;
  const accuracy = count ? Math.round((stats.acerto + stats.chute) / count * 100) + '%' : '—';
  const perDay = new Map(days.map(day => [day.date, 0]));
  const topics = new Map(state.bank.assuntos.map(topic => [topic.id, topic.disciplina]));
  const disciplines = new Map(state.bank.questoes.map(question => [question.id, topics.get(question.assunto_id)]));
  const scores = new Map();

  for (const attempt of state.attempts) {
    if (perDay.has(attempt.day)) perDay.set(attempt.day, perDay.get(attempt.day) + 1);
    const name = disciplines.get(attempt.questionId);
    if (!name) continue;
    const score = scores.get(name) ?? { total: 0, correct: 0 };
    score.total += 1;
    score.correct += Number(attempt.outcome !== 'erro');
    scores.set(name, score);
  }
  const peak = Math.max(1, ...perDay.values());
  const chart = el('ul', { class: 'week-chart', 'aria-label': 'Respostas por dia' }, days.map(day => {
    const total = perDay.get(day.date);
    return el('li', { title: formatDate(day.date, true) + ' · ' + total + ' respostas' },
      el('span', {}, String(total)),
      el('meter', { min: 0, max: peak, value: total, 'aria-label': formatDate(day.date, true) + ' · ' + total + ' respostas' }),
      el('time', { datetime: day.date }, day.label.replace('.', '')));
  }));
  const ranking = [...scores.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
    .map(([name, score]) => {
      const percent = Math.round(score.correct / score.total * 100);
      return el('li', {}, el('strong', {}, name),
        el('progress', { max: 100, value: percent, 'aria-label': name + ' · ' + percent + '% de acertos' }),
        el('span', {}, score.correct + '/' + score.total + ' acertos · ' + percent + '%'));
    });
  const weekly = [...perDay.values()].reduce((sum, total) => sum + total, 0);

  return el('div', { class: 'dashboard-layout' }, heading('Progresso', 'Seu histórico de estudo e as próximas revisões.'),
    el('div', { class: 'metrics dashboard-metrics' },
      metric(count, 'Respostas', 'blue'), metric(accuracy, 'Taxa de acerto', 'yellow'),
      metric(due, 'Para revisar hoje', 'green'), metric(stats.acerto, 'Acertos com segurança', 'pink')),
    section('Últimos 7 dias', weekly + (weekly === 1 ? ' resposta' : ' respostas'), chart),
    section('Por disciplina', '', ranking.length
      ? el('ul', { class: 'queue dashboard-disciplines' }, ranking)
      : empty('Responda sua primeira questão para ver o desempenho por disciplina.')),
    section('Fila de revisão', reviews.size + ' agendadas', renderQueue(sortedQueue(reviews)),
      due ? el('div', { class: 'actions' },
        button('Treinar revisão do dia', 'primary', goToReview, { symbol: 'review' })) : null));
}
