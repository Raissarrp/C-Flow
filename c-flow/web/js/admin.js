import { validateBank } from './model.js';

const form = document.querySelector('#extract-form');
const token = document.querySelector('#token');
const status = document.querySelector('#admin-status');
const review = document.querySelector('#review');
const summary = document.querySelector('#extraction-summary');
const editor = document.querySelector('#editor');
const confirmed = document.querySelector('#confirmed');
const publish = document.querySelector('#publish');
const file = document.querySelector('#json-file');
const extractButton = form.querySelector('button');
let busy = false;

function announce(message, kind = '') {
  status.className = 'section notice ' + kind;
  status.textContent = message;
}

function controls() {
  extractButton.disabled = busy;
  file.disabled = busy;
  publish.disabled = busy || !confirmed.checked;
}

function showReview(bank, excluded = []) {
  const valid = validateBank(bank);
  editor.value = JSON.stringify(valid, null, 2);
  summary.textContent = valid.questoes.length + (valid.questoes.length === 1 ? ' questão · ' : ' questões · ')
    + valid.assuntos.length + (valid.assuntos.length === 1 ? ' assunto.' : ' assuntos.')
    + (excluded.length ? ' Questões anuladas excluídas: ' + excluded.join(', ') + '.' : '');
  review.hidden = false;
  confirmed.checked = false;
  controls();
  review.scrollIntoView({ block: 'start' });
}

async function request(action, data) {
  if (!token.reportValidity()) return null;
  const headers = { Authorization: 'Bearer ' + token.value };
  if (typeof data === 'string') headers['Content-Type'] = 'application/json';
  const response = await fetch('./api/ingest?acao=' + action, { method: 'POST', headers, body: data });
  const output = await response.json().catch(() => null);
  if (!response.ok || !output) throw new Error(output?.erro || 'Falha ao acessar o servidor. Confira o tamanho dos arquivos.');
  return output;
}

async function execute(task) {
  if (busy) return;
  busy = true;
  controls();
  try {
    await task();
  } catch (error) {
    announce(error.message, 'error');
    status.scrollIntoView({ block: 'nearest' });
  } finally {
    busy = false;
    controls();
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void execute(async () => {
    announce('Extraindo prova e conferindo o gabarito…');
    const extracted = await request('extrair', new FormData(form));
    if (extracted) {
      showReview(extracted.banco, extracted.anuladas);
      announce('Extração concluída. Revise o pacote antes de publicar.', 'success');
    }
  });
});

file.addEventListener('change', () => {
  void execute(async () => {
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > 3_500_000) throw new Error('Use um pacote com até 3,5 MB.');
    showReview(JSON.parse(await selected.text()));
    announce('Pacote carregado para revisão.', 'success');
    file.value = '';
  });
});
confirmed.addEventListener('change', controls);
editor.addEventListener('input', () => {
  confirmed.checked = false;
  controls();
});
publish.addEventListener('click', () => {
  if (!confirmed.checked) return;
  void execute(async () => {
    const body = JSON.stringify(validateBank(JSON.parse(editor.value)));
    if (new Blob([body]).size > 3_500_000) throw new Error('Use um pacote com até 3,5 MB.');
    announce('Publicando…');
    const result = await request('publicar', body);
    if (!result) return;
    confirmed.checked = false;
    announce(result.versao === null ? 'Todos os IDs deste pacote já foram publicados.'
      : 'Pacote ' + result.versao + ' publicado com ' + result.questoes + ' novas questões.', 'success');
    status.scrollIntoView({ block: 'nearest' });
  });
});
