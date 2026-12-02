import {
  LETTERS, NOTE_LIMIT, FILE_LIMIT, validateBank, mergeBanks, makeBackup, mergeBackup,
  dayKey, studySummary, sortedQueue, candidates, shuffle
} from './model.js';
import { renderDashboard } from './dashboard.js';
import { hasCatalog, syncCatalog } from './catalog.js';
import { openStore } from './storage.js';
import { exportFile } from './export.js';
import { el, icon, button, select, section, heading, theory, metric, formatDate, empty } from './view.js';

const screen = document.querySelector('#screen');
const status = document.querySelector('#status');
const navigation = document.querySelector('#navigation');
const offline = document.querySelector('#offline-status');
const managementDialog = document.querySelector('#management-dialog');
const themeToggle = document.querySelector('#theme-toggle');
const managementOpen = document.querySelector('#management-open');
const filtered = { mode: 'aleatorio', count: 5, discipline: '', topic: '' };
let libraryFilter = '';
let tab = 'treinar';
let state;
let store;
let saving = false;
let syncing = false;
let result = null;
let observedDay = dayKey();

for (const node of navigation.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon));
themeToggle.append(icon('moon'));
managementOpen.append(icon('settings'));

function notify(message = '', type = '') {
  status.replaceChildren(message ? el('p', { class: 'notice ' + type }, message) : '');
}

function redraw(focus) {
  const y = scrollY;
  render();
  if (focus) {
    document.getElementById(focus)?.focus({ preventScroll: true });
    if (focus === 'feedback-title') {
      document.getElementById(focus)?.scrollIntoView({ block: 'center' });
      return;
    }
    if (focus === 'page-title' || focus === 'question-title') window.scrollTo(0, 0);
    else window.scrollTo(0, y);
  } else {
    window.scrollTo(0, y);
  }
}

function render() {
  if (state.session) tab = 'treinar';
  navigation.hidden = Boolean(state.session);
  document.querySelector('.shell').classList.toggle('session-active', Boolean(state.session));
  for (const control of navigation.querySelectorAll('button')) {
    control.disabled = false;
    if (control.dataset.tab === tab) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  const pages = {
    treinar: renderTraining, pilulas: renderLibrary,
    progresso: () => renderDashboard(state, makeQueue,
      () => { filtered.mode = 'revisao'; result = null; void changeScreen('treinar'); })
  };
  screen.replaceChildren(pages[tab]());
}

async function changeScreen(next) {
  try {
    state = await store.read();
    tab = next;
    notify();
    redraw('page-title');
  } catch (error) {
    notify(error.message, 'error');
  }
}

async function mutate(change, focus, after) {
  if (saving) return;
  saving = true;
  notify();
  try {
    state = await store.change(change);
    after?.();
    redraw(focus);
  } catch (error) {
    notify(error.name === 'QuotaExceededError' ? 'Espaço local insuficiente para gravar.' : error.message, 'error');
    state = await store.read().catch(() => state);
    redraw();
  } finally {
    saving = false;
  }
}

function renderTraining() {
  if (result) return renderResult();
  if (state.session) return renderQuestion();
  const disciplines = [...new Set(state.bank.assuntos.map(topic => topic.disciplina))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  if (!disciplines.includes(filtered.discipline)) filtered.discipline = disciplines[0] || '';
  const topics = state.bank.assuntos.filter(topic => topic.disciplina === filtered.discipline);
  const selectedTopic = topics.find(topic => topic.id === filtered.topic);
  const reviewCount = candidates(state, 'revisao').length;
  if (filtered.mode === 'revisao' && reviewCount === 0) filtered.mode = 'aleatorio';
  const available = candidates(state, filtered.mode, filtered.discipline, filtered.topic).length;
  const size = Math.min(available, filtered.count);

  const hero = el('section', { class: 'hero' },
    el('div', { class: 'route', 'aria-hidden': 'true' }),
    el('div', { class: 'ticket', 'aria-hidden': 'true' }, icon('bus')),
    el('p', { class: 'kicker' }, icon('bolt'), 'Modo Trajeto'),
    el('h1', { id: 'page-title', tabindex: '-1' }, 'Treino rápido'),
    el('p', {}, 'Escolha uma bateria e estude durante o trajeto.'));
  const modes = [
    ['aleatorio', 'Aleatório', 'Misture todo o banco', 'shuffle', 'pink'],
    ['disciplina', 'Por disciplina', 'Escolha a disciplina e o assunto', 'layers', 'blue'],
    ['revisao', 'Revisão do dia', reviewCount ? reviewCount + ' para revisar' : 'Nenhuma pendência hoje', 'review', 'green']
  ].map(([key, name, description, symbol, color]) => {
    const control = button('', 'choice', () => {
      filtered.mode = key;
      redraw('mode-' + key);
    }, { pressed: filtered.mode === key, disabled: key === 'revisao' && reviewCount === 0, id: 'mode-' + key });
    control.append(el('span', { class: 'choice-icon tone-' + color }, icon(symbol)),
      el('span', { class: 'choice-copy' }, el('strong', {}, name), el('small', {}, description)),
      el('span', { class: 'dot', 'aria-hidden': 'true' }));
    return control;
  });
  const filters = filtered.mode === 'disciplina' ? el('div', { class: 'stack' },
    select('Disciplina', disciplines.map(name => [name, name]), filtered.discipline, value => {
      filtered.discipline = value;
      filtered.topic = '';
      redraw('discipline-filter');
    }),
    select('Assunto', [['', 'Todos os assuntos'], ...topics.map(topic => [topic.id, topic.titulo])], filtered.topic, value => {
      filtered.topic = value;
      redraw('topic-filter');
    }),
    selectedTopic ? el('div', { class: 'folder' },
      el('span', { class: 'folder-tab tone-green' }, 'Pílula teórica'),
      theory(selectedTopic, 'Ler antes de começar')) : null) : null;
  if (filters) {
    const [discipline, topic] = filters.querySelectorAll('select');
    discipline.id = 'discipline-filter';
    topic.id = 'topic-filter';
  }

  const start = button(size ? 'Começar com ' + size + (size === 1 ? ' questão' : ' questões') : 'Começar treino',
    'primary', startSession, { symbol: 'arrow', disabled: !size });
  return el('div', { class: 'training-layout' },
    hero,
    section('Escolha o modo', '', el('div', { class: 'stack', role: 'group', 'aria-label': 'Modo de estudo' }, modes)),
    filters ? section('Filtrar por assunto', '', filters) : null,
    section('Tamanho da bateria', available + (available === 1 ? ' disponível' : ' disponíveis'),
      el('div', { class: 'segmented', role: 'group', 'aria-label': 'Quantidade de questões' },
        [5, 10].map(count => button(count + ' questões', '', () => {
          filtered.count = count;
          redraw('size-' + count);
        }, { pressed: filtered.count === count, id: 'size-' + count })))),
    el('div', { class: 'actions action-dock' }, start,
      size < filtered.count ? el('p', { class: 'subtle flashline' }, size
        ? size === 1 ? 'A bateria terá a única questão disponível neste filtro.'
          : 'A bateria terá as ' + size + ' questões disponíveis neste filtro.'
        : 'Escolha outro filtro ou gerencie o banco pelo cabeçalho.') : null));
}

function startSession() {
  return mutate(current => {
    if (current.session) return current;
    const available = candidates(current, filtered.mode, filtered.discipline, filtered.topic);
    const pool = filtered.mode === 'revisao' ? available : shuffle(available);
    const ids = pool.slice(0, filtered.count).map(question => question.id);
    if (!ids.length) throw new Error('Sem questões para este filtro.');
    const session = { id: crypto.randomUUID(), ids, index: 0, selected: null, attemptIds: [] };
    return { ...current, session };
  }, 'question-title');
}

function matchingSession(current, initial) {
  const session = current.session;
  if (session?.id !== initial.id || session.index !== initial.index) {
    throw new Error('A sessão mudou em outra aba. A tela foi atualizada.');
  }
  return session;
}

function renderQuestion() {
  const session = state.session;
  const question = state.bank.questoes.find(item => item.id === session.ids[session.index]);
  const topic = state.bank.assuntos.find(item => item.id === question.assunto_id);
  const attempt = state.attempts.find(item => item.id === session.attemptIds[session.index]);
  const note = state.notes.find(item => item.questionId === question.id);
  const selected = attempt?.answer ?? session.selected;
  const options = LETTERS.map(letter => {
    let style = 'option';
    if (attempt && letter === question.gabarito) style += ' is-right';
    if (attempt?.outcome === 'erro' && letter === selected) style += ' is-wrong';
    const control = button('', style, () => mutate(current => {
      const active = matchingSession(current, session);
      if (active.attemptIds[active.index]) return current;
      return { ...current, session: { ...active, selected: letter } };
    }, 'option-' + letter), { pressed: selected === letter, disabled: Boolean(attempt), id: 'option-' + letter });
    control.append(el('span', { class: 'letter', 'aria-hidden': 'true' }, letter),
      el('span', {}, question.alternativas[letter]));
    control.setAttribute('aria-label', letter + '. ' + question.alternativas[letter]
      + (attempt && letter === question.gabarito ? ' Resposta correta.' : '')
      + (attempt?.outcome === 'erro' && letter === selected ? ' Sua resposta incorreta.' : ''));
    return control;
  });
  const content = [
    button('Sair', 'exit-session', () => {
      if (!window.confirm('Sair da bateria? Seu progresso já respondido será mantido.')) return;
      result = null;
      void mutate(current => ({ ...current, session: null }), 'page-title');
    }, { symbol: 'close' }),
    el('div', { class: 'question-meta' },
      el('span', { class: 'tag tone-yellow', id: 'page-title', tabindex: '-1' }, 'Questão ' + (session.index + 1) + ' de ' + session.ids.length),
      el('span', { class: 'tag tone-blue' }, topic.disciplina)),
    el('progress', { value: session.index + Number(Boolean(attempt)), max: session.ids.length, 'aria-label': 'Progresso da bateria' }),
    el('p', { class: 'subtle' }, question.banca_ano),
    el('h2', { id: 'question-title', class: 'question-text', tabindex: '-1' }, question.enunciado),
    el('div', { class: 'stack', role: 'group', 'aria-label': 'Alternativas' }, options)
  ];

  if (attempt) {
    const { reviews } = studySummary(state.attempts);
    const review = reviews.get(question.id);
    const wrong = attempt.outcome === 'erro';
    const guess = attempt.outcome === 'chute';
    const feedbackTitle = wrong ? 'Resposta incorreta' : guess ? 'Acerto no chute' : 'Resposta correta';
    const noteStatus = el('small', { class: 'subtle', role: 'status' }, note?.text ? 'Nota salva neste aparelho.' : '');
    const textarea = el('textarea', { maxlength: NOTE_LIMIT, rows: '2', placeholder: 'Anote a pista que você quer lembrar.' });
    textarea.value = note?.text ?? '';
    textarea.addEventListener('input', () => saveNote(question.id, textarea.value, noteStatus));

    return el('article', {}, content,
      el('section', { class: 'feedback' + (wrong ? ' error' : ''), 'aria-labelledby': 'feedback-title' },
        el('h3', { id: 'feedback-title', tabindex: '-1' }, feedbackTitle),
        el('p', {}, 'Gabarito: ' + question.gabarito + '. ' + question.alternativas[question.gabarito]),
        el('p', {}, question.explicacao),
        theory(topic, 'Ver teoria do tema'),
        !wrong ? button(guess ? 'Chute registrado' : 'Acertei no chute', 'secondary', () => markGuess(session, attempt),
          { pressed: guess, disabled: guess }) : null,
        el('p', { class: 'subtle' }, 'Próxima revisão em ' + formatDate(review.proxima_revisao, true) + '.'),
        el('label', { class: 'label' }, 'Minha nota / pegadinha', textarea, noteStatus)),
      el('div', { class: 'actions action-dock' },
        button(session.index + 1 === session.ids.length ? 'Ver resultado' : 'Próxima questão',
          'primary', () => nextQuestion(session), { symbol: 'arrow' })));
  }

  return el('article', {}, content, el('div', { class: 'actions action-dock' },
    button('Confirmar resposta', 'primary', () => confirmAnswer(session, question), { disabled: !selected, symbol: 'check' })));
}

function confirmAnswer(initial, question) {
  return mutate(current => {
    const session = matchingSession(current, initial);
    if (session.attemptIds[session.index] || !LETTERS.includes(session.selected)) return current;
    if (session.selected !== initial.selected) throw new Error('A alternativa mudou em outra aba. Confira antes de confirmar.');
    const now = new Date();
    const attempt = {
      id: crypto.randomUUID(), questionId: question.id, answer: session.selected,
      outcome: session.selected === question.gabarito ? 'acerto' : 'erro', at: now.getTime(), day: dayKey(now)
    };
    return { ...current, attempts: [...current.attempts, attempt],
      session: { ...session, attemptIds: [...session.attemptIds, attempt.id] } };
  }, 'feedback-title');
}

function markGuess(initial, attempt) {
  return mutate(current => {
    matchingSession(current, initial);
    const attempts = current.attempts.map(item => item.id === attempt.id ? { ...item, outcome: 'chute' } : item);
    return { ...current, attempts };
  }, 'feedback-title');
}

let noteSequence = 0;
async function saveNote(questionId, text, label) {
  const sequence = ++noteSequence;
  label.textContent = 'Salvando…';
  try {
    await store.change(current => {
      const previous = current.notes.find(note => note.questionId === questionId);
      const next = { questionId, text, at: Math.max(Date.now(), (previous?.at ?? 0) + 1) };
      return { ...current, notes: [...current.notes.filter(note => note.questionId !== questionId), next] };
    });
    if (sequence === noteSequence) label.textContent = text.length ? 'Nota salva neste aparelho.' : 'Nota removida.';
  } catch {
    if (sequence === noteSequence) label.textContent = 'A nota não foi salva. Verifique o espaço e tente novamente.';
  }
}

function nextQuestion(initial) {
  const last = initial.index + 1 === initial.ids.length;
  return mutate(current => {
    const session = matchingSession(current, initial);
    if (!session.attemptIds[session.index]) return current;
    return { ...current, session: last ? null : { ...session, index: session.index + 1, selected: null } };
  }, last ? 'page-title' : 'question-title', () => {
    if (last) result = initial.attemptIds;
  });
}

function renderResult() {
  const attempts = state.attempts.filter(attempt => result.includes(attempt.id));
  const { stats } = studySummary(attempts);
  const percent = attempts.length ? Math.round((stats.acerto + stats.chute) * 100 / attempts.length) : 0;
  const { reviews } = studySummary(state.attempts);
  const ids = new Set(attempts.map(attempt => attempt.questionId));
  return el('div', {}, heading('Bateria concluída', attempts.length + ' questões respondidas.'),
    el('div', { class: 'metrics' },
      metric(percent + '%', 'Taxa de acerto', 'yellow'),
      metric(stats.acerto, 'Com segurança', 'green'),
      metric(stats.chute, 'No chute', 'pink'),
      metric(stats.erro, 'Erros', 'blue')),
    section('Próximas revisões', '', makeQueue(sortedQueue(reviews).filter(([id]) => ids.has(id)))),
    el('div', { class: 'actions' }, button('Nova bateria', 'primary', () => {
      result = null;
      redraw('page-title');
    }, { symbol: 'bolt' })));
}

function renderLibrary() {
  const topics = state.bank.assuntos;
  const disciplines = [...new Set(topics.map(item => item.disciplina))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const filter = select('Disciplina', [['', 'Todas as disciplinas'], ...disciplines.map(name => [name, name])],
    libraryFilter, value => {
      libraryFilter = value;
      redraw('library-filter');
    });
  filter.querySelector('select').id = 'library-filter';
  return el('div', { class: 'library-layout' }, heading('Pílulas', 'Micro-resumos por assunto para ler em cerca de 30 segundos.'),
    el('div', { class: 'section library-filter' }, filter),
    el('div', { class: 'stack section library-grid' }, topics.filter(topic => !libraryFilter || libraryFilter === topic.disciplina)
      .map((topic, index) => {
        const read = el('span', {
          class: 'read-badge', hidden: state.readTopics?.includes(topic.id) ? null : ''
        }, 'Lida');
        const summary = theory(topic, topic.titulo);
        summary.addEventListener('toggle', () => {
          if (!summary.open || state.readTopics?.includes(topic.id)) return;
          void store.change(current => ({
            ...current, readTopics: [...new Set([...(current.readTopics || []), topic.id])]
          })).then(next => {
            state = next;
            read.hidden = false;
          }).catch(error => notify('Não foi possível registrar a leitura. ' + error.message, 'error'));
        });
        return el('article', { class: 'folder' },
          el('div', { class: 'folder-heading' },
            el('span', { class: 'folder-tab tone-' + (index % 2 ? 'blue' : 'pink') }, topic.disciplina), read),
          summary,
          button('Treinar este assunto', 'secondary', () => {
            Object.assign(filtered, { mode: 'disciplina', discipline: topic.disciplina, topic: topic.id });
            result = null;
            void changeScreen('treinar');
          }, { symbol: 'arrow' }));
      })));
}

function makeQueue(entries) {
  if (!entries.length) return empty('Nenhuma revisão agendada. Faça uma bateria para montar sua fila.');
  const questions = new Map(state.bank.questoes.map(question => [question.id, question]));
  const topics = new Map(state.bank.assuntos.map(topic => [topic.id, topic]));
  const today = dayKey();
  const pageSize = 20;
  const list = el('ul', { class: 'queue' });
  const more = button('Ver mais revisões', 'secondary', appendPage);
  let shown = 0;
  function appendPage() {
    const batch = entries.slice(shown, shown + pageSize);
    for (const [id, item] of batch) {
      const question = questions.get(id);
      const topic = topics.get(question.assunto_id);
      const date = item.proxima_revisao;
      const badge = date <= today ? 'Disponível hoje' : 'Agendada';
      list.append(el('li', {}, el('time', { datetime: date }, formatDate(date, true) + ' · ' + badge),
        el('strong', {}, topic.titulo),
        el('span', {}, question.enunciado.length > 105 ? question.enunciado.slice(0, 102) + '…' : question.enunciado),
        item.outcome === 'acerto' ? null : el('span', { class: 'subtle' }, item.outcome === 'chute' ? 'Acerto no chute' : 'Erro')));
    }
    shown += batch.length;
    more.hidden = shown >= entries.length;
  }
  appendPage();
  return el('div', { class: 'stack' }, list, more);
}

function renderManagement() {
  const picker = (label, kind) => {
    const input = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
    input.addEventListener('change', () => {
      if (input.files[0]) void importFile(input.files[0], kind);
      input.value = '';
    });
    return [button(label, 'secondary', () => input.click(), { symbol: 'upload' }), input];
  };
  const showAdmin = !globalThis.Capacitor?.isNativePlatform?.();
  return el('div', {}, heading('Banco e backups', 'Gerencie o conteúdo e proteja seu progresso.', 'management-title'),
    button('Fechar', 'secondary', () => managementDialog.close(), { symbol: 'close' }),
    section('Banco local', state.bank.questoes.length + ' questões no aparelho',
      el('p', { class: 'subtle' }, 'Importe conteúdo ou guarde um backup com o banco, as respostas e suas notas.'),
      el('div', { class: 'actions' },
        hasCatalog() ? button(syncing ? 'Atualizando catálogo…' : 'Atualizar questões', 'secondary', updateCatalog,
          { symbol: 'download', disabled: syncing, id: 'catalog-update' }) : null,
        state.catalogUpdatedAt ? el('p', { class: 'subtle' },
          'Último pacote recebido em ' + new Date(state.catalogUpdatedAt).toLocaleString('pt-BR')) : null,
        picker('Importar Pacote (.json)', 'bank'),
        button('Fazer Backup do Progresso', 'primary', downloadBackup, { symbol: 'download' }),
        picker('Restaurar Backup (.json)', 'backup'),
        showAdmin ? el('a', { class: 'admin-link', href: './admin.html' }, 'Administrar questões') : null)));
}

function openManagement() {
  managementDialog.replaceChildren(renderManagement());
  managementDialog.showModal();
}

function applyTheme(theme, persist = false) {
  document.documentElement.dataset.theme = theme;
  const label = theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro';
  themeToggle.setAttribute('aria-label', label);
  themeToggle.title = label;
  themeToggle.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
  if (persist) {
    try {
      localStorage.setItem('c-flow-theme', theme);
    } catch (error) {
      notify('Tema aplicado, mas a preferência não foi salva. ' + error.message, 'error');
    }
  }
}

async function updateCatalog() {
  if (syncing) return;
  syncing = true;
  redraw();
  notify('Buscando pacotes publicados…');
  let message;
  let style;
  try {
    const report = await syncCatalog(store);
    const changes = [];
    if (report.questions) changes.push(report.questions + (report.questions === 1 ? ' questão adicionada.' : ' questões adicionadas.'));
    if (report.updated) changes.push(report.updated + (report.updated === 1 ? ' questão corrigida.' : ' questões corrigidas.'));
    message = changes.join(' ') || 'Nenhuma questão nova ou correção neste aparelho.';
    if (report.conflicts) message += ' Assuntos incompatíveis com o banco local foram ignorados.';
    if (report.pending) message += ' Toque novamente para baixar os próximos pacotes.';
    style = 'success';
  } catch (error) {
    message = error.message + ' Os pacotes já gravados continuam no aparelho.';
    style = 'error';
  } finally {
    syncing = false;
    // Repaint only on Progresso to avoid interrupting a training screen during a download.
    if (tab === 'progresso') {
      state = await store.read().catch(() => state);
      redraw();
      if (managementDialog.open) managementDialog.replaceChildren(renderManagement());
      notify(message, style);
    }
  }
}

async function importFile(file, kind) {
  if (saving) return;
  saving = true;
  notify('Validando arquivo…');
  let report;
  try {
    if (file.size > FILE_LIMIT) throw new Error('O arquivo excede o limite de 32 MB.');
    const parsed = JSON.parse(await file.text());
    state = await store.change(current => {
      if (kind === 'backup') {
        const merged = mergeBackup(current, parsed);
        report = merged.report;
        return merged.state;
      }
      const merged = mergeBanks(current.bank, parsed);
      report = merged.report;
      return { ...current, bank: merged.bank };
    });
    if (tab === 'progresso') redraw('page-title');
    notify((kind === 'backup' ? 'Backup mesclado. ' : 'Pacote importado. ')
      + report.questoes + ' questões e ' + report.assuntos + ' assuntos adicionados. '
      + report.repetidos + ' IDs já existentes. '
      + (report.conflitos ? report.conflitos + ' registros incompatíveis foram ignorados.' : ''), 'success');
  } catch (error) {
    notify(error instanceof SyntaxError ? 'Arquivo JSON inválido.' : 'Importação cancelada. ' + error.message, 'error');
  } finally {
    saving = false;
  }
}

async function downloadBackup() {
  try {
    const snapshot = await store.read();
    const content = JSON.stringify(makeBackup(snapshot));
    if (new Blob([content]).size > FILE_LIMIT) throw new Error('O progresso excede o limite de 32 MB para backup.');
    const action = await exportFile('c-flow-backup-' + dayKey() + '.json', content);
    if (action) notify(action === 'share' ? 'Arquivo de backup preparado.' : 'Download do backup iniciado.', 'success');
  } catch (error) {
    notify('Falha ao exportar. ' + error.message, 'error');
  }
}

async function prepareOffline() {
  const setStatus = (value, pending = false) => {
    offline.dataset.state = pending ? 'pending' : 'ready';
    offline.replaceChildren(el('i', { 'aria-hidden': 'true' }), value);
  };
  if (document.documentElement.dataset.preview === 'cdn') {
    setStatus('Prévia com CDN', true);
    return;
  }
  if (globalThis.Capacitor?.isNativePlatform?.()) {
    setStatus('Pronto offline');
    return;
  }
  if (!('serviceWorker' in navigator) || !isSecureContext) {
    setStatus('Offline requer HTTPS', true);
    return;
  }
  const sw = navigator.serviceWorker;
  setStatus('Preparando offline', true);
  function refreshStatus() {
    if (sw.controller?.scriptURL === new URL('../sw.js', import.meta.url).href) setStatus('Pronto offline');
  }
  sw.addEventListener('controllerchange', refreshStatus);
  try {
    const registration = await sw.register('./sw.js', { updateViaCache: 'none' });
    function observe(worker) {
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !sw.controller) setStatus('Cache indisponível', true);
      });
    }
    observe(registration.installing);
    registration.addEventListener('updatefound', () => observe(registration.installing));
    refreshStatus();
  } catch {
    setStatus('Cache indisponível', true);
  }
}

async function initialize() {
  try {
    try {
      const theme = localStorage.getItem('c-flow-theme');
      if (theme === 'light' || theme === 'dark') applyTheme(theme);
    } catch (error) {
      notify('Não foi possível carregar a preferência visual. ' + error.message, 'error');
    }
    const response = await fetch('./banco_estudos.json');
    if (!response.ok) throw new Error('Banco inicial indisponível.');
    store = await openStore(validateBank(await response.json()));
    state = await store.read();
    navigation.addEventListener('click', event => {
      const next = event.target.closest('[data-tab]')?.dataset.tab;
      if (next && next !== tab) void changeScreen(next);
    });
    themeToggle.addEventListener('click', () => applyTheme(
      document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));
    managementOpen.addEventListener('click', openManagement);
    window.addEventListener('focus', async () => {
      const today = dayKey();
      if (today !== observedDay && !saving && !state.session) {
        observedDay = today;
        state = await store.read().catch(() => state);
        redraw();
      }
    });
    redraw();
  } catch (error) {
    screen.replaceChildren(heading('Banco indisponível', 'Abra em localhost ou em um servidor HTTPS e permita o armazenamento local.'),
      empty(error.message));
  }
}

void prepareOffline();
void initialize();
