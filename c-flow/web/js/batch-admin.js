const token = document.querySelector('#token');
const status = document.querySelector('#admin-status');
const fgvForm = document.querySelector('#fgv-form');
const fgvUrl = document.querySelector('#fgv-url');
const fgvList = document.querySelector('#fgv-list');
const uploadForm = document.querySelector('#batch-upload-form');
const filesInput = document.querySelector('#batch-files');
const filesList = document.querySelector('#upload-files');
const uploadBooklets = document.querySelector('#upload-booklets');
const progress = document.querySelector('#batch-progress');
const batchSummary = document.querySelector('#batch-summary');
const batchJobs = document.querySelector('#batch-jobs');
const batchReview = document.querySelector('#batch-review');
const retryButton = document.querySelector('#retry-batch');
const refreshButton = document.querySelector('#refresh-batch');
const publishButton = document.querySelector('#publish-batch');

let pageData = null;
let selectedFiles = [];
let uploadedFiles = [];
let uploadSession = null;
let batchId = (() => {
  try { return sessionStorage.getItem('cflow-batch-id') || ''; } catch { return ''; }
})();
let lastBatch = null;
let batchBusy = false;
let pollTimer = 0;

function rememberBatch(id) {
  batchId = id;
  try { sessionStorage.setItem('cflow-batch-id', id); } catch { /* Storage is optional. */ }
}

function announce(message, kind = '') {
  status.className = 'section notice ' + kind;
  status.textContent = message;
}

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function field(labelText, value, options = {}) {
  const label = element('label', '', 'label');
  label.append(element('span', labelText));
  const input = element(options.multiline ? 'textarea' : 'input');
  if (!options.multiline) input.type = options.type || 'text';
  input.value = value || '';
  if (options.maxlength) input.maxLength = options.maxlength;
  if (options.required) input.required = true;
  if (options.pattern) input.pattern = options.pattern;
  if (options.inputmode) input.inputMode = options.inputmode;
  if (options.placeholder) input.placeholder = options.placeholder;
  label.append(input);
  return { label, input };
}

function selectField(labelText, values, selected) {
  const label = element('label', '', 'label');
  label.append(element('span', labelText));
  const select = element('select');
  for (const [value, text] of values) {
    const option = element('option', text);
    option.value = value;
    option.selected = value === selected;
    select.append(option);
  }
  label.append(select);
  return { label, input: select };
}

function button(text, className, action) {
  const control = element('button', text, className);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

async function batchRequest(action, data = null, method = 'GET') {
  if (!token.reportValidity()) throw new Error('Informe o token administrativo.');
  const url = new URL('./api/batch', document.baseURI);
  url.searchParams.set('acao', action);
  if (method === 'GET' && data) {
    for (const [key, value] of Object.entries(data)) url.searchParams.set(key, value);
  }
  const headers = { Authorization: 'Bearer ' + token.value };
  const body = method === 'POST' ? JSON.stringify(data) : undefined;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method, headers, body,
    signal: AbortSignal.timeout(method === 'POST' ? 25000 : 15000),
    cache: 'no-store'
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(result?.erro || 'Não foi possível acessar a API de importação em lote.');
  }
  return result;
}

async function runBatch(action) {
  if (batchBusy) return;
  batchBusy = true;
  try {
    await action();
  } catch (error) {
    announce(error.message, 'error');
  } finally {
    batchBusy = false;
  }
}

function makeSourceLink(doc, currentBatchId) {
  if (doc.url) {
    const link = element('a', 'Abrir fonte oficial', 'batch-source');
    link.href = doc.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  return button('Abrir PDF privado', async () => {
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      announce('Permita a abertura de uma nova aba para conferir o PDF.', 'error');
      return;
    }
    try {
      const result = await batchRequest('origem', { lote_id: currentBatchId, documento_id: doc.id });
      popup.location.href = result.url;
    } catch (error) {
      popup.close();
      announce(error.message, 'error');
    }
  }, 'secondary');
}

function sourceMap(job) {
  const result = new Map();
  for (const entry of job.documentos || []) {
    const doc = entry.documento || {};
    result.set(doc.id, {
      id: doc.id, url: doc.url_origem, name: doc.nome, role: entry.funcao
    });
  }
  return result;
}

function renderFgvDocuments() {
  fgvList.replaceChildren();
  if (!pageData) {
    fgvList.hidden = true;
    return;
  }
  const exams = pageData.documents.filter(doc => doc.kind === 'exam');
  const keys = pageData.documents.filter(doc => doc.kind === 'answer_key');
  fgvList.hidden = false;
  fgvList.append(element('h3', pageData.title + ' · ' + pageData.year));
  fgvList.append(element('p', 'Selecione os cadernos desejados e confira o cabeçalho que identifica cada seção do gabarito.', 'subtle'));
  const rows = [];
  for (const exam of exams) {
    const card = element('article', '', 'batch-card');
    const checkLine = element('label', '', 'batch-checkline');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    const name = element('span', exam.title);
    checkLine.append(checkbox, name);
    card.append(checkLine);
    const cargo = field('Cargo', 'Analista em Tecnologia da Informação', { required: true, maxlength: 180 });
    const title = field('Identificação do caderno', exam.title, { required: true, maxlength: 180 });
    const type = field('Tipo', 'Tipo 1', { required: true, maxlength: 80 });
    const section = field('Seção no gabarito (cargo + caderno + tipo)',
      'Analista em Tecnologia da Informação - ' + exam.title + ' - Tipo 1', { required: true, maxlength: 240 });
    const discipline = field('Disciplina', exam.title, { required: true, maxlength: 120 });
    const subjectTitle = field('Título do assunto', exam.title, { required: true, maxlength: 180 });
    const subjectId = field('ID do assunto', 'fgv-' + exam.id, {
      required: true, maxlength: 120, pattern: '[A-Za-z0-9][A-Za-z0-9_-]{0,119}'
    });
    let editedSection = false;
    for (const input of [cargo.input, title.input, type.input]) {
      input.addEventListener('input', () => {
        if (!editedSection) section.input.value = `${cargo.input.value} - ${title.input.value} - ${type.input.value}`;
      });
    }
    section.input.addEventListener('input', () => { editedSection = true; });
    const answerOptions = [['', 'Sem gabarito (questões ficarão pendentes)']];
    for (const doc of keys) {
      answerOptions.push([doc.id, doc.title + (doc.definitive ? ' · definitivo' : ' · não confirmado')]);
    }
    const defaultKey = keys.find(doc => doc.definitive)?.id || '';
    const answer = selectField('PDF de gabarito para este caderno', answerOptions, defaultKey);
    const layout = selectField('Layout da prova', [
      ['duas-colunas', 'Duas colunas'], ['simples', 'Uma coluna']
    ], 'duas-colunas');
    const fields = element('div', '', 'admin-field-grid');
    for (const item of [cargo, title, type, section, discipline, subjectTitle, subjectId, answer, layout]) {
      fields.append(item.label);
    }
    card.append(fields);
    const source = element('a', 'Conferir PDF da prova', 'batch-source');
    source.href = exam.url;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    card.append(source);
    fgvList.append(card);
    rows.push({ exam, checkbox, cargo, title, type, section, discipline, subjectTitle, subjectId, answer, layout });
  }
  fgvList.append(button('Criar lote e processar cadernos selecionados', 'primary', () => {
    void runBatch(async () => {
      const cadernos = rows.filter(row => row.checkbox.checked).map(row => ({
        exam_id: row.exam.id, key_id: row.answer.input.value,
        cargo: row.cargo.input.value, titulo: row.title.input.value, tipo: row.type.input.value,
        secao_gabarito: row.section.input.value, disciplina: row.discipline.input.value,
        titulo_assunto: row.subjectTitle.input.value, assunto_id: row.subjectId.input.value,
        layout: row.layout.input.value
      }));
      if (!cadernos.length) throw new Error('Selecione ao menos um caderno.');
      const result = await batchRequest('criar-link', { page_url: pageData.page_url, cadernos }, 'POST');
      rememberBatch(result.lote_id);
      pageData = null;
      fgvList.hidden = true;
      announce('Lote criado. O worker pode continuar mesmo que esta página seja fechada.', 'success');
      await loadBatch();
    });
  }));
}

fgvForm.addEventListener('submit', event => {
  event.preventDefault();
  void runBatch(async () => {
    announce('Consultando a página oficial da FGV…');
    pageData = await batchRequest('listar', { url: fgvUrl.value });
    renderFgvDocuments();
    announce('Cadernos e gabaritos localizados. Confira os vínculos antes de iniciar.', 'success');
  });
});

function inferDocumentRole(file) {
  return /gabarito/i.test(file.name) ? 'gabarito' : 'prova';
}

filesInput.addEventListener('change', () => {
  selectedFiles = Array.from(filesInput.files || []);
  filesList.replaceChildren();
  uploadSession = null;
  uploadBooklets.hidden = true;
  if (!selectedFiles.length) return;
  for (const file of selectedFiles) {
    const row = element('div', '', 'batch-card');
    row.dataset.name = file.name;
    const title = element('strong', file.name + ' · ' + (file.size / 1024 / 1024).toFixed(1) + ' MB');
    const kind = selectField('Tipo de arquivo', [
      ['prova', 'Caderno de prova'], ['gabarito', 'Gabarito']
    ], inferDocumentRole(file));
    const version = field('Versão/identificação do gabarito', /definitiv/i.test(file.name) ? 'definitivo' : '');
    version.label.hidden = kind.input.value !== 'gabarito';
    kind.input.addEventListener('change', () => { version.label.hidden = kind.input.value !== 'gabarito'; });
    row.append(title, kind.label, version.label);
    row._file = file;
    row._kind = kind.input;
    row._version = version.input;
    filesList.append(row);
  }
});

async function sha256(file) {
  const data = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(data), value => value.toString(16).padStart(2, '0')).join('');
}

async function uploadPreparedFiles() {
  for (const item of uploadSession.files) {
    if (item.uploaded) continue;
    announce('Enviando PDF privado: ' + item.file.name);
    const response = await fetch(item.upload.url, {
      method: 'PUT',
      headers: {
        apikey: uploadSession.publishableKey,
        'Content-Type': 'application/pdf',
        'x-upsert': 'false'
      },
      body: item.file,
      signal: AbortSignal.timeout(120000)
    });
    if (!response.ok) throw new Error('Falha ao enviar ' + item.file.name + ' ao armazenamento privado.');
    item.uploaded = true;
  }
  uploadedFiles = uploadSession.files.map(item => ({
    id: item.upload.id, file: item.file, kind: item.kind, sha256: item.sha256,
    version: item.version, name: item.file.name
  }));
  renderUploadBooklets();
  announce('PDFs privados carregados. Confira as sugestões de agrupamento.', 'success');
}

function renderUploadBooklets() {
  uploadBooklets.replaceChildren();
  const exams = uploadedFiles.filter(item => item.kind === 'prova');
  const keys = uploadedFiles.filter(item => item.kind === 'gabarito');
  if (!exams.length) {
    uploadBooklets.hidden = true;
    throw new Error('Classifique ao menos um arquivo como prova.');
  }
  uploadBooklets.hidden = false;
  uploadBooklets.append(element('h3', 'Sugestão de agrupamento'));
  uploadBooklets.append(element('p', 'Um caderno por PDF de prova. O mesmo gabarito pode ser associado a vários cadernos; escolha a seção pelo cargo e pelo tipo.', 'subtle'));
  const rows = [];
  for (const exam of exams) {
    const card = element('article', '', 'batch-card');
    card.append(element('strong', exam.name));
    const cargo = field('Cargo', '', { required: true, maxlength: 180, placeholder: 'Ex.: Analista em Tecnologia da Informação' });
    const title = field('Identificação do caderno', exam.name.replace(/\.pdf$/i, ''), { required: true, maxlength: 180 });
    const type = field('Tipo do caderno', 'Tipo 1', { required: true, maxlength: 80 });
    const section = field('Seção do gabarito (cargo + caderno + tipo)', '', { required: true, maxlength: 240 });
    const discipline = field('Disciplina', exam.name.replace(/\.pdf$/i, ''), { required: true, maxlength: 120 });
    const subjectTitle = field('Título do assunto', exam.name.replace(/\.pdf$/i, ''), { required: true, maxlength: 180 });
    const subjectId = field('ID do assunto', 'fgv-' + exam.sha256.slice(0, 32), {
      required: true, maxlength: 120, pattern: '[A-Za-z0-9][A-Za-z0-9_-]{0,119}'
    });
    const answerOptions = [['', 'Sem gabarito definitivo']];
    for (const doc of keys) answerOptions.push([doc.id, doc.name + (doc.version ? ' · ' + doc.version : '')]);
    const defaultKey = keys.find(doc => /definitiv/i.test(doc.version || doc.name))?.id || '';
    const answer = selectField('PDF de gabarito', answerOptions, defaultKey);
    const layout = selectField('Layout da prova', [
      ['duas-colunas', 'Duas colunas'], ['simples', 'Uma coluna']
    ], 'duas-colunas');
    const fields = element('div', '', 'admin-field-grid');
    for (const item of [cargo, title, type, section, discipline, subjectTitle, subjectId, answer, layout]) {
      fields.append(item.label);
    }
    for (const input of [cargo.input, title.input, type.input]) {
      input.addEventListener('input', () => {
        if (!section.input.dataset.edited) section.input.value = `${cargo.input.value} - ${title.input.value} - ${type.input.value}`;
      });
    }
    section.input.addEventListener('input', () => { section.input.dataset.edited = 'true'; });
    card.append(fields);
    rows.push({ exam, cargo, title, type, section, discipline, subjectTitle, subjectId, answer, layout });
    uploadBooklets.append(card);
  }
  uploadBooklets.append(button('Enfileirar cadernos selecionados', 'primary', () => {
    void runBatch(async () => {
      const cadernos = rows.map(row => {
        const key = uploadedFiles.find(file => file.id === row.answer.input.value);
        return {
          prova_id: row.exam.id, gabarito_id: key?.id || null,
          cargo: row.cargo.input.value, titulo: row.title.input.value, tipo: row.type.input.value,
          secao_gabarito: row.section.input.value, disciplina: row.discipline.input.value,
          titulo_assunto: row.subjectTitle.input.value, assunto_id: row.subjectId.input.value,
          layout: row.layout.input.value
        };
      });
      const result = await batchRequest('iniciar-upload', {
        lote_id: uploadSession.batchId, cadernos
      }, 'POST');
      rememberBatch(result.lote_id);
      uploadBooklets.hidden = true;
      announce('Lote enfileirado. O worker processa cada caderno independentemente.', 'success');
      await loadBatch();
    });
  }));
}

uploadForm.addEventListener('submit', event => {
  event.preventDefault();
  void runBatch(async () => {
    if (uploadSession) {
      await uploadPreparedFiles();
      return;
    }
    if (selectedFiles.length < 1 || selectedFiles.length > 8) throw new Error('Selecione de 1 a 8 PDFs.');
    if (!globalThis.crypto?.subtle) throw new Error('O envio privado requer uma origem HTTPS segura.');
    let total = 0;
    const entries = [];
    for (const row of filesList.children) {
      const file = row._file;
      if (!file || file.size < 1 || file.size > 32 * 1024 * 1024) {
        throw new Error('Cada PDF deve ter até 32 MB.');
      }
      total += file.size;
      entries.push({
        file, kind: row._kind.value, version: row._version.value,
        sha256: await sha256(file)
      });
    }
    if (!entries.some(entry => entry.kind === 'prova')) {
      throw new Error('Classifique ao menos um arquivo como prova.');
    }
    if (total > 96 * 1024 * 1024) throw new Error('O lote não pode exceder 96 MB.');
    announce('Preparando armazenamento privado…');
    const prepared = await batchRequest('preparar-upload', {
      titulo: document.querySelector('#upload-title').value,
      ano: document.querySelector('#upload-year').value,
      arquivos: entries.map(entry => ({
        nome: entry.file.name, tipo: entry.kind, sha256: entry.sha256,
        tamanho_bytes: entry.file.size, versao_gabarito: entry.version
      }))
    }, 'POST');
    uploadSession = {
      batchId: prepared.lote_id, publishableKey: prepared.publishable_key,
      files: entries.map((entry, index) => ({
        ...entry, upload: prepared.uploads[index], uploaded: false
      }))
    };
    await uploadPreparedFiles();
  });
});

function renderBatch(data) {
  lastBatch = data;
  progress.hidden = false;
  batchJobs.replaceChildren();
  batchReview.replaceChildren();
  const jobs = data.trabalhos || [];
  const counts = { queued: 0, processing: 0, review: 0, failed: 0, published: 0 };
  const stateLabel = {
    na_fila: 'Na fila', processando: 'Processando', revisao: 'Pronto para revisão',
    falhou: 'Falhou', publicado: 'Publicado'
  };
  const allDocuments = new Map();
  const readyItems = [];
  const approvedItems = [];
  const failures = [];
  let totalItems = 0;
  for (const row of jobs) {
    const job = row.trabalho;
    const card = element('article', '', 'batch-card');
    card.append(element('h3', row.caderno.titulo));
    card.append(element('p', stateLabel[job.estado] || job.estado, 'batch-status'));
    const progressBar = element('progress');
    progressBar.max = 100;
    progressBar.value = job.progresso;
    card.append(progressBar);
    card.append(element('p', `${job.etapa} · ${job.progresso}% · tentativas ${job.tentativas}`, 'subtle'));
    if (job.erro) {
      card.append(element('p', job.erro, 'notice error'));
      failures.push(job.id);
    }
    const sources = sourceMap(row);
    for (const [id, source] of sources) allDocuments.set(id, source);
    for (const [key, target] of [
      ['na_fila', 'queued'], ['processando', 'processing'], ['revisao', 'review'],
      ['falhou', 'failed'], ['publicado', 'published']
    ]) if (job.estado === key) counts[target] += 1;
    const items = row.itens || [];
    totalItems += items.length;
    const list = element('ul', '', 'queue');
    for (const item of items) {
      if (item.estado === 'pronta') readyItems.push(item);
      if (item.estado === 'aprovada') approvedItems.push(item);
      const cardItem = element('li', '', 'batch-item');
      cardItem.append(element('strong', `Questão ${item.numero} · ${item.estado}`));
      if (item.motivos?.length) {
        const issues = element('ul', '', 'batch-issues');
        for (const reason of item.motivos) issues.append(element('li', reason));
        cardItem.append(issues);
      }
      cardItem.append(element('span', item.pagina_prova
        ? `Prova: página ${item.pagina_prova}` : 'Página da prova não identificada.', 'subtle'));
      for (const documentId of [item.documento_prova_id, item.documento_gabarito_id].filter(Boolean)) {
        const source = allDocuments.get(documentId);
        if (!source) continue;
        const link = makeSourceLink(source, data.lote.id);
        if (link) cardItem.append(link);
      }
      if (item.estado === 'pronta' || item.estado === 'pendente') {
        const details = element('details');
        details.append(element('summary', 'Conferir ou corrigir questão'));
        const editor = element('textarea');
        editor.setAttribute('aria-label', `Dados da questão ${item.numero}`);
        editor.spellcheck = false;
        editor.value = JSON.stringify(item.dados || {}, null, 2);
        details.append(editor);
        const controls = element('div', '', 'batch-actions');
        controls.append(button('Salvar correção e aprovar', 'secondary', () => {
          void runBatch(async () => {
            const corrected = JSON.parse(editor.value);
            await batchRequest('revisar', {
              lote_id: data.lote.id,
              alteracoes: [{ id: item.id, estado: 'aprovada', dados: corrected, motivos: [] }]
            }, 'POST');
            await loadBatch();
            announce(`Questão ${item.numero} aprovada.`, 'success');
          });
        }));
        controls.append(button('Excluir do lote', 'secondary', () => {
          void runBatch(async () => {
            await batchRequest('revisar', {
              lote_id: data.lote.id, alteracoes: [{ id: item.id, estado: 'excluida' }]
            }, 'POST');
            await loadBatch();
            announce(`Questão ${item.numero} excluída.`, 'success');
          });
        }));
        details.append(controls);
        cardItem.append(details);
      }
      if (item.estado === 'aprovada') {
        const check = element('label', '', 'batch-checkline');
        const input = element('input');
        input.type = 'checkbox';
        input.checked = true;
        input.dataset.publishId = item.id;
        check.append(input, element('span', 'Incluir na publicação'));
        cardItem.append(check);
      }
      list.append(cardItem);
    }
    if (items.length) card.append(list);
    batchJobs.append(card);
  }
  batchSummary.textContent = `Lote ${data.lote.id} · Estado: ${data.lote.estado}. ${jobs.length} cadernos; `
    + `${counts.queued} na fila, ${counts.processing} em processamento, ${counts.review} para revisão, `
    + `${counts.failed} com falha, ${counts.published} publicados; ${totalItems} itens extraídos.`;
  retryButton.hidden = !failures.length;
  retryButton.onclick = () => {
    void runBatch(async () => {
      await batchRequest('repetir', { lote_id: data.lote.id, trabalhos: failures }, 'POST');
      await loadBatch();
      announce('Somente os trabalhos com falha foram reenfileirados.', 'success');
    });
  };
  publishButton.hidden = !approvedItems.length;
  publishButton.textContent = `Confirmar publicação (${approvedItems.length} aprovadas)`;
  publishButton.onclick = () => {
    const selected = [...batchJobs.querySelectorAll('[data-publish-id]:checked')]
      .map(input => input.dataset.publishId);
    if (!selected.length) {
      announce('Selecione ao menos uma questão aprovada para publicar.', 'error');
      return;
    }
    if (!window.confirm(`Publicar ${selected.length} questões aprovadas no catálogo?`)) return;
    void runBatch(async () => {
      const totals = { novos: 0, repetidos: 0, conflitos: 0, revisoes: 0 };
      for (let offset = 0; offset < selected.length; offset += 250) {
        try {
          const result = await batchRequest('publicar', {
            lote_id: data.lote.id, itens: selected.slice(offset, offset + 250)
          }, 'POST');
          for (const key of Object.keys(totals)) totals[key] += result[key] || 0;
        } catch (error) {
          await loadBatch();
          announce(`Publicação parcial: ${totals.novos} novas, ${totals.repetidos} repetidas, `
            + `${totals.conflitos} conflitos e ${totals.revisoes} correções antes do erro. ${error.message}`, 'error');
          return;
        }
      }
      await loadBatch();
      announce(`Publicação concluída: ${totals.novos} novas, ${totals.repetidos} repetidas, `
        + `${totals.conflitos} conflitos e ${totals.revisoes} correções.`, 'success');
    });
  };
  if (readyItems.length) {
    batchReview.append(element('p', `${readyItems.length} questões prontas para aprovação conjunta. Anuladas e pendentes não serão incluídas.`, 'subtle'));
    batchReview.append(button('Aprovar todas as questões prontas', 'secondary', () => {
      void runBatch(async () => {
        for (let offset = 0; offset < readyItems.length; offset += 250) {
          await batchRequest('revisar', {
            lote_id: data.lote.id,
            alteracoes: readyItems.slice(offset, offset + 250)
              .map(item => ({ id: item.id, estado: 'aprovada', motivos: [] }))
          }, 'POST');
        }
        await loadBatch();
        announce('Questões prontas aprovadas para publicação.', 'success');
      });
    }));
  }
  if (approvedItems.length) {
    batchReview.prepend(element('p', `${approvedItems.length} questões aprovadas com gabarito definitivo. Revise a seleção antes de publicar.`, 'subtle'));
  }
  schedulePoll(data);
}

function schedulePoll(data) {
  window.clearTimeout(pollTimer);
  if (data.trabalhos?.some(row => ['na_fila', 'processando'].includes(row.trabalho.estado))) {
    pollTimer = window.setTimeout(() => {
      void loadBatch().catch(error => announce(error.message, 'error'));
    }, 5000);
  }
}

async function loadBatch() {
  if (!batchId) return;
  const data = await batchRequest('status', { lote_id: batchId });
  renderBatch(data);
}

refreshButton.addEventListener('click', () => {
  void runBatch(async () => {
    await loadBatch();
    announce('Progresso atualizado.', 'success');
  });
});

token.addEventListener('blur', () => {
  if (batchId && token.value.length >= 32) {
    void loadBatch().catch(error => announce(error.message, 'error'));
  }
});
