-- Apply manually after c-flow-supabase.sql. This migration contains no seed data.
begin;

create extension if not exists pgmq;

do $queue$
begin
  if not exists (select 1 from pgmq.list_queues() where queue_name = 'cflow_import_jobs') then
    perform pgmq.create('cflow_import_jobs');
  end if;
end;
$queue$;

create table if not exists public.cflow_concursos (
  id uuid primary key default gen_random_uuid(),
  pagina_url text unique,
  titulo text not null,
  ano text,
  criado_em timestamptz not null default now()
);

create table if not exists public.cflow_lotes (
  id uuid primary key default gen_random_uuid(),
  concurso_id uuid references public.cflow_concursos(id),
  origem text not null check (origem in ('fgv_link', 'upload')),
  estado text not null default 'recebendo'
    check (estado in ('recebendo', 'na_fila', 'processando', 'revisao', 'publicado', 'falhou')),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists public.cflow_documentos (
  id uuid primary key,
  lote_id uuid not null references public.cflow_lotes(id) on delete cascade,
  tipo text not null check (tipo in ('prova', 'gabarito')),
  nome text not null,
  url_origem text,
  caminho_privado text,
  tamanho_bytes bigint check (tamanho_bytes between 1 and 33554432),
  sha256 text check (sha256 is null or sha256 ~ '^[a-f0-9]{64}$'),
  versao_gabarito text,
  estado text not null default 'aguardando'
    check (estado in ('aguardando', 'disponivel', 'falhou')),
  criado_em timestamptz not null default now(),
  check ((url_origem is null) <> (caminho_privado is null))
);
create unique index if not exists cflow_documentos_caminho_uidx
  on public.cflow_documentos(caminho_privado) where caminho_privado is not null;

create table if not exists public.cflow_cadernos (
  id uuid primary key default gen_random_uuid(),
  concurso_id uuid not null references public.cflow_concursos(id),
  chave_externa text not null unique check (chave_externa ~ '^[a-f0-9]{64}$'),
  titulo text not null,
  cargo text not null,
  tipo text not null,
  layout text not null check (layout in ('simples', 'duas-colunas')),
  secao_gabarito text not null,
  assunto_id text not null,
  disciplina text not null,
  titulo_assunto text not null,
  criado_em timestamptz not null default now()
);

create table if not exists public.cflow_caderno_documentos (
  caderno_id uuid not null references public.cflow_cadernos(id) on delete cascade,
  documento_id uuid not null references public.cflow_documentos(id),
  funcao text not null check (funcao in ('prova', 'gabarito')),
  primary key (caderno_id, funcao)
);

create table if not exists public.cflow_trabalhos (
  id uuid primary key default gen_random_uuid(),
  lote_id uuid not null references public.cflow_lotes(id) on delete cascade,
  caderno_id uuid not null references public.cflow_cadernos(id),
  estado text not null default 'na_fila'
    check (estado in ('na_fila', 'processando', 'revisao', 'falhou', 'publicado')),
  etapa text not null default 'na_fila',
  progresso smallint not null default 0 check (progresso between 0 and 100),
  tentativas integer not null default 0 check (tentativas >= 0),
  erro text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (lote_id, caderno_id)
);

create table if not exists public.cflow_lote_itens (
  id uuid primary key default gen_random_uuid(),
  trabalho_id uuid not null references public.cflow_trabalhos(id) on delete cascade,
  numero integer not null check (numero between 1 and 9999),
  questao_id text not null check (questao_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$'),
  estado text not null check (estado in ('pendente', 'pronta', 'anulada', 'aprovada', 'excluida', 'publicada')),
  motivos text[] not null default '{}',
  dados jsonb,
  gabarito_definitivo boolean not null default false,
  versao_gabarito text,
  documento_prova_id uuid references public.cflow_documentos(id),
  documento_gabarito_id uuid references public.cflow_documentos(id),
  pagina_prova integer check (pagina_prova is null or pagina_prova > 0),
  atualizado_em timestamptz not null default now(),
  unique (trabalho_id, numero)
);

alter table public.cflow_questoes
  add column if not exists caderno_id uuid references public.cflow_cadernos(id),
  add column if not exists numero integer,
  add column if not exists revisao integer not null default 1;
create unique index if not exists cflow_questoes_caderno_numero_uidx
  on public.cflow_questoes(caderno_id, numero) where caderno_id is not null;

create table if not exists public.cflow_questao_revisoes (
  questao_id text not null references public.cflow_questoes(id),
  revisao integer not null check (revisao > 0),
  dados jsonb not null,
  versao_gabarito text,
  documento_prova_id uuid references public.cflow_documentos(id),
  documento_gabarito_id uuid references public.cflow_documentos(id),
  pagina_prova integer,
  revisado_em timestamptz not null default now(),
  primary key (questao_id, revisao)
);

alter table public.cflow_pacotes
  add column if not exists atualizacoes jsonb not null default '[]'::jsonb;

create table if not exists public.cflow_publicacoes (
  id uuid primary key default gen_random_uuid(),
  lote_id uuid not null references public.cflow_lotes(id),
  versoes_catalogo bigint[] not null default '{}',
  novos integer not null default 0,
  repetidos integer not null default 0,
  conflitos integer not null default 0,
  revisoes integer not null default 0,
  criado_em timestamptz not null default now()
);

create table if not exists public.cflow_publicacao_itens (
  publicacao_id uuid not null references public.cflow_publicacoes(id) on delete cascade,
  item_id uuid not null references public.cflow_lote_itens(id),
  questao_id text not null references public.cflow_questoes(id),
  revisao integer not null,
  primary key (publicacao_id, item_id)
);

alter table public.cflow_concursos enable row level security;
alter table public.cflow_lotes enable row level security;
alter table public.cflow_documentos enable row level security;
alter table public.cflow_cadernos enable row level security;
alter table public.cflow_caderno_documentos enable row level security;
alter table public.cflow_trabalhos enable row level security;
alter table public.cflow_lote_itens enable row level security;
alter table public.cflow_questao_revisoes enable row level security;
alter table public.cflow_publicacoes enable row level security;
alter table public.cflow_publicacao_itens enable row level security;
revoke all on public.cflow_concursos, public.cflow_lotes, public.cflow_documentos,
  public.cflow_cadernos, public.cflow_caderno_documentos, public.cflow_trabalhos,
  public.cflow_lote_itens, public.cflow_questao_revisoes, public.cflow_publicacoes,
  public.cflow_publicacao_itens from public, anon, authenticated;
grant all on public.cflow_concursos, public.cflow_lotes, public.cflow_documentos,
  public.cflow_cadernos, public.cflow_caderno_documentos, public.cflow_trabalhos,
  public.cflow_lote_itens, public.cflow_questao_revisoes, public.cflow_publicacoes,
  public.cflow_publicacao_itens to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cflow-private-imports', 'cflow-private-imports', false, 33554432, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 33554432,
  allowed_mime_types = array['application/pdf'];

create or replace function public._cflow_add_booklet_jobs(p_batch_id uuid, p_booklets jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_booklet jsonb;
  v_exam uuid;
  v_key uuid;
  v_caderno uuid;
  v_job uuid;
  v_count integer := 0;
begin
  if jsonb_typeof(p_booklets) is distinct from 'array'
     or jsonb_array_length(p_booklets) not between 1 and 20 then
    raise exception 'Selecione de 1 a 20 cadernos.';
  end if;
  for v_booklet in select value from jsonb_array_elements(p_booklets) loop
    if jsonb_typeof(v_booklet) is distinct from 'object'
       or (v_booklet - array['chave_externa','titulo','cargo','tipo','layout','secao_gabarito',
                              'assunto_id','disciplina','titulo_assunto','documento_prova_id',
                              'documento_gabarito_id']) <> '{}'::jsonb then
      raise exception 'Metadados de caderno inválidos.';
    end if;
    if coalesce(v_booklet->>'chave_externa','') !~ '^[a-f0-9]{64}$'
       or coalesce(length(v_booklet->>'titulo'),0) not between 1 and 180
       or coalesce(length(v_booklet->>'cargo'),0) not between 1 and 180
       or coalesce(length(v_booklet->>'tipo'),0) not between 1 and 80
       or coalesce(v_booklet->>'layout','') not in ('simples','duas-colunas')
       or coalesce(length(v_booklet->>'secao_gabarito'),0) not between 1 and 240
       or coalesce(v_booklet->>'assunto_id','') !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$'
       or coalesce(length(v_booklet->>'disciplina'),0) not between 1 and 120
       or coalesce(length(v_booklet->>'titulo_assunto'),0) not between 1 and 180 then
      raise exception 'Cargo, tipo, seção do gabarito ou assunto inválido.';
    end if;
    v_exam := (v_booklet->>'documento_prova_id')::uuid;
    v_key := nullif(v_booklet->>'documento_gabarito_id','')::uuid;
    if not exists (select 1 from public.cflow_documentos
                   where id = v_exam and lote_id = p_batch_id and tipo = 'prova')
       or (v_key is not null and not exists (select 1 from public.cflow_documentos
                      where id = v_key and lote_id = p_batch_id and tipo = 'gabarito')) then
      raise exception 'Cada caderno precisa de uma prova e, se enviado, um gabarito deste lote.';
    end if;
    insert into public.cflow_cadernos
      (concurso_id, chave_externa, titulo, cargo, tipo, layout, secao_gabarito,
       assunto_id, disciplina, titulo_assunto)
    select b.concurso_id, v_booklet->>'chave_externa', v_booklet->>'titulo', v_booklet->>'cargo',
           v_booklet->>'tipo', v_booklet->>'layout', v_booklet->>'secao_gabarito',
           v_booklet->>'assunto_id', v_booklet->>'disciplina', v_booklet->>'titulo_assunto'
      from public.cflow_lotes b where b.id = p_batch_id
    on conflict (chave_externa) do update set
      concurso_id = excluded.concurso_id, titulo = excluded.titulo, cargo = excluded.cargo,
      tipo = excluded.tipo, layout = excluded.layout, secao_gabarito = excluded.secao_gabarito,
      assunto_id = excluded.assunto_id, disciplina = excluded.disciplina,
      titulo_assunto = excluded.titulo_assunto
    returning id into v_caderno;
    insert into public.cflow_caderno_documentos (caderno_id, documento_id, funcao)
      values (v_caderno, v_exam, 'prova')
      on conflict (caderno_id, funcao) do update set documento_id = excluded.documento_id;
    if v_key is not null then
      insert into public.cflow_caderno_documentos (caderno_id, documento_id, funcao)
        values (v_caderno, v_key, 'gabarito')
        on conflict (caderno_id, funcao) do update set documento_id = excluded.documento_id;
    else
      delete from public.cflow_caderno_documentos
       where caderno_id = v_caderno and funcao = 'gabarito';
    end if;
    insert into public.cflow_trabalhos (lote_id, caderno_id)
      values (p_batch_id, v_caderno)
      returning id into v_job;
    perform pgmq.send('cflow_import_jobs', jsonb_build_object('job_id', v_job));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;

create or replace function public.cflow_batch_create_link(
  p_batch_id uuid, p_source_url text, p_title text, p_year text,
  p_documents jsonb, p_booklets jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_contest uuid;
  v_document jsonb;
  v_jobs integer;
begin
  if p_source_url !~ '^https://(www\.)?conhecimento\.fgv\.br/concursos/[A-Za-z0-9_-]+/?$'
     or coalesce(length(p_title),0) not between 1 and 240
     or coalesce(p_year,'') !~ '^(19|20)[0-9]{2}$'
     or jsonb_typeof(p_documents) is distinct from 'array' then
    raise exception 'Fonte ou metadados do concurso inválidos.';
  end if;
  insert into public.cflow_concursos (pagina_url, titulo, ano)
    values (p_source_url, p_title, p_year)
    on conflict (pagina_url) do update set titulo = excluded.titulo, ano = excluded.ano
    returning id into v_contest;
  insert into public.cflow_lotes (id, concurso_id, origem, estado)
    values (p_batch_id, v_contest, 'fgv_link', 'recebendo');
  for v_document in select value from jsonb_array_elements(p_documents) loop
    if coalesce(v_document->>'tipo','') not in ('prova','gabarito')
       or coalesce(v_document->>'url_origem','') !~* '^https://(www\.)?conhecimento\.fgv\.br/sites/default/files/concursos/.+\.pdf$'
       or coalesce(length(v_document->>'nome'),0) not between 1 and 240 then
      raise exception 'Documento oficial inválido.';
    end if;
    insert into public.cflow_documentos
      (id, lote_id, tipo, nome, url_origem, versao_gabarito)
    values ((v_document->>'id')::uuid, p_batch_id, v_document->>'tipo',
            v_document->>'nome', v_document->>'url_origem', v_document->>'versao_gabarito');
  end loop;
  v_jobs := public._cflow_add_booklet_jobs(p_batch_id, p_booklets);
  update public.cflow_lotes set estado = 'na_fila', atualizado_em = now() where id = p_batch_id;
  return jsonb_build_object('lote_id', p_batch_id, 'trabalhos', v_jobs);
end;
$function$;

create or replace function public.cflow_batch_prepare_upload(
  p_batch_id uuid, p_title text, p_year text, p_documents jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_contest uuid;
  v_document jsonb;
  v_docs jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_id uuid;
  v_path text;
begin
  if coalesce(length(p_title),0) not between 1 and 240
     or coalesce(p_year,'') !~ '^(19|20)[0-9]{2}$'
     or jsonb_typeof(p_documents) is distinct from 'array'
     or jsonb_array_length(p_documents) not between 1 and 8 then
    raise exception 'Informe o concurso e de 1 a 8 PDFs.';
  end if;
  insert into public.cflow_concursos (titulo, ano) values (p_title, p_year) returning id into v_contest;
  insert into public.cflow_lotes (id, concurso_id, origem, estado)
    values (p_batch_id, v_contest, 'upload', 'recebendo');
  for v_document in select value from jsonb_array_elements(p_documents) loop
    v_id := (v_document->>'id')::uuid;
    v_path := v_document->>'caminho_privado';
    v_total := v_total + (v_document->>'tamanho_bytes')::bigint;
    if coalesce(v_document->>'tipo','') not in ('prova','gabarito')
       or coalesce(v_document->>'nome','') !~ '^[^/\\]{1,180}\.pdf$'
       or coalesce(v_document->>'sha256','') !~ '^[a-f0-9]{64}$'
       or coalesce((v_document->>'tamanho_bytes')::bigint,0) not between 1 and 33554432
       or v_path !~ ('^' || p_batch_id::text || '/' || v_id::text || '\.pdf$') then
      raise exception 'Metadados ou limite de PDF inválidos.';
    end if;
    insert into public.cflow_documentos
      (id, lote_id, tipo, nome, caminho_privado, tamanho_bytes, sha256, versao_gabarito)
    values (v_id, p_batch_id, v_document->>'tipo', v_document->>'nome', v_path,
            (v_document->>'tamanho_bytes')::bigint, v_document->>'sha256',
            v_document->>'versao_gabarito');
    v_docs := v_docs || jsonb_build_array(jsonb_build_object('id', v_id, 'caminho_privado', v_path));
  end loop;
  if v_total > 100663296 then
    raise exception 'O lote excede o limite total de 96 MB.';
  end if;
  return jsonb_build_object('lote_id', p_batch_id, 'documentos', v_docs);
end;
$function$;

create or replace function public.cflow_batch_start_upload(p_batch_id uuid, p_booklets jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_jobs integer;
begin
  if not exists (select 1 from public.cflow_lotes where id = p_batch_id and origem = 'upload'
                 and estado = 'recebendo') then
    raise exception 'Lote de upload inexistente ou já iniciado.';
  end if;
  v_jobs := public._cflow_add_booklet_jobs(p_batch_id, p_booklets);
  update public.cflow_lotes set estado = 'na_fila', atualizado_em = now() where id = p_batch_id;
  return jsonb_build_object('lote_id', p_batch_id, 'trabalhos', v_jobs);
end;
$function$;

create or replace function public.cflow_batch_retry(p_batch_id uuid, p_job_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_job record;
  v_count integer := 0;
begin
  if coalesce(cardinality(p_job_ids),0) not between 1 and 20 then
    raise exception 'Selecione de 1 a 20 trabalhos com falha.';
  end if;
  for v_job in
    update public.cflow_trabalhos
       set estado = 'na_fila', etapa = 'na_fila', progresso = 0, erro = null, atualizado_em = now()
     where lote_id = p_batch_id and id = any(p_job_ids) and estado = 'falhou'
     returning id
  loop
    perform pgmq.send('cflow_import_jobs', jsonb_build_object('job_id', v_job.id));
    v_count := v_count + 1;
  end loop;
  if v_count <> cardinality(p_job_ids) then
    raise exception 'Só é permitido repetir trabalhos deste lote que estejam com falha.';
  end if;
  update public.cflow_lotes set estado = 'na_fila', atualizado_em = now() where id = p_batch_id;
  return jsonb_build_object('repetidos', v_count);
end;
$function$;

create or replace function public.cflow_worker_read()
returns table (msg_id bigint, message jsonb)
language sql
security definer
set search_path = ''
as $function$
  select q.msg_id, q.message from pgmq.read('cflow_import_jobs', 3600, 1) q;
$function$;

create or replace function public.cflow_worker_get_job(p_job_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'job', to_jsonb(j), 'batch', to_jsonb(b) || jsonb_build_object('ano', cn.ano),
    'booklet', to_jsonb(c),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'tipo', d.tipo, 'nome', d.nome,
        'url_origem', d.url_origem, 'caminho_privado', d.caminho_privado,
        'sha256', d.sha256, 'tamanho_bytes', d.tamanho_bytes, 'funcao', cd.funcao)
        order by cd.funcao)
      from public.cflow_caderno_documentos cd
      join public.cflow_documentos d on d.id = cd.documento_id
      where cd.caderno_id = c.id
    ), '[]'::jsonb)
  )
  from public.cflow_trabalhos j
  join public.cflow_lotes b on b.id = j.lote_id
  join public.cflow_concursos cn on cn.id = b.concurso_id
  join public.cflow_cadernos c on c.id = j.caderno_id
  where j.id = p_job_id;
$function$;

create or replace function public.cflow_worker_claim(p_job_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_state text;
  v_updated timestamptz;
begin
  select estado, atualizado_em into v_state, v_updated
    from public.cflow_trabalhos where id = p_job_id for update;
  if not found or v_state not in ('na_fila','processando')
     or (v_state = 'processando' and v_updated > now() - interval '30 minutes') then
    return false;
  end if;
  update public.cflow_trabalhos
     set estado = 'processando', etapa = 'baixando_documentos', progresso = 5,
         tentativas = tentativas + 1, erro = null, atualizado_em = now()
   where id = p_job_id;
  update public.cflow_lotes set estado = 'processando', atualizado_em = now()
   where id = (select lote_id from public.cflow_trabalhos where id = p_job_id);
  return true;
end;
$function$;

create or replace function public.cflow_worker_progress(p_job_id uuid, p_stage text, p_progress smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_stage not in ('baixando_documentos','extraindo','associando_gabarito','salvando_resultados')
     or p_progress not between 5 and 95 then
    raise exception 'Progresso de trabalho inválido.';
  end if;
  update public.cflow_trabalhos set etapa = p_stage, progresso = p_progress, atualizado_em = now()
   where id = p_job_id and estado = 'processando';
  if not found then raise exception 'Trabalho não está em processamento.'; end if;
end;
$function$;

create or replace function public.cflow_worker_document(
  p_document_id uuid, p_sha256 text, p_size bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  update public.cflow_documentos set
    sha256 = p_sha256, tamanho_bytes = p_size, estado = 'disponivel',
    versao_gabarito = case when tipo = 'gabarito' then p_sha256 else versao_gabarito end
  where id = p_document_id and p_size between 1 and 33554432 and p_sha256 ~ '^[a-f0-9]{64}$'
    and (sha256 is null or sha256 = p_sha256);
  if not found then raise exception 'Documento ausente, divergente ou fora do limite.'; end if;
end;
$function$;

create or replace function public.cflow_worker_save_items(p_job_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item jsonb;
  v_count integer := 0;
  v_state text;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 250 then
    raise exception 'Resultado do worker inválido.';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_state := v_item->>'estado';
    if v_state not in ('pendente','pronta','anulada')
       or coalesce((v_item->>'numero')::integer,0) not between 1 and 9999
       or coalesce(v_item->>'questao_id','') !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$'
       or jsonb_typeof(v_item->'motivos') is distinct from 'array' then
      raise exception 'Item de questão extraído inválido.';
    end if;
    insert into public.cflow_lote_itens
      (trabalho_id, numero, questao_id, estado, motivos, dados, gabarito_definitivo,
       versao_gabarito, documento_prova_id, documento_gabarito_id, pagina_prova)
    values
      (p_job_id, (v_item->>'numero')::integer, v_item->>'questao_id', v_state,
       array(select jsonb_array_elements_text(v_item->'motivos')), v_item->'dados',
       coalesce((v_item->>'gabarito_definitivo')::boolean,false), v_item->>'versao_gabarito',
       (v_item->>'documento_prova_id')::uuid, (v_item->>'documento_gabarito_id')::uuid,
       nullif(v_item->>'pagina_prova','')::integer)
    on conflict (trabalho_id, numero) do update set
      questao_id = excluded.questao_id, estado = excluded.estado, motivos = excluded.motivos,
      dados = excluded.dados, gabarito_definitivo = excluded.gabarito_definitivo,
      versao_gabarito = excluded.versao_gabarito,
      documento_prova_id = excluded.documento_prova_id,
      documento_gabarito_id = excluded.documento_gabarito_id,
      pagina_prova = excluded.pagina_prova, atualizado_em = now()
    where public.cflow_lote_itens.estado not in ('aprovada','publicada');
    v_count := v_count + 1;
  end loop;
  update public.cflow_trabalhos set estado = 'revisao', etapa = 'revisao',
    progresso = 100, erro = null, atualizado_em = now() where id = p_job_id and estado = 'processando';
  if not found then raise exception 'Trabalho não está em processamento.'; end if;
  update public.cflow_lotes set estado = case when exists (
      select 1 from public.cflow_trabalhos where lote_id = public.cflow_lotes.id
        and estado in ('na_fila','processando')
    ) then 'processando' else 'revisao' end, atualizado_em = now()
    where id = (select lote_id from public.cflow_trabalhos where id = p_job_id);
  return jsonb_build_object('itens', v_count);
end;
$function$;

create or replace function public.cflow_worker_fail(p_job_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  update public.cflow_trabalhos set estado = 'falhou', etapa = 'falhou',
    erro = left(coalesce(p_error, 'Falha sem detalhe.'), 1200), atualizado_em = now()
   where id = p_job_id and estado = 'processando';
  update public.cflow_lotes set estado = 'falhou', atualizado_em = now()
   where id = (select lote_id from public.cflow_trabalhos where id = p_job_id)
     and not exists (select 1 from public.cflow_trabalhos
                     where lote_id = public.cflow_lotes.id and estado in ('na_fila','processando'));
end;
$function$;

create or replace function public.cflow_worker_archive(p_message_id bigint)
returns boolean
language sql
security definer
set search_path = ''
as $function$
  select pgmq.archive('cflow_import_jobs', p_message_id);
$function$;

create or replace function public.cflow_admin_batch(p_batch_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'lote', to_jsonb(b),
    'concurso', to_jsonb(cn),
    'trabalhos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'trabalho', to_jsonb(j), 'caderno', to_jsonb(c),
        'documentos', coalesce((
          select jsonb_agg(jsonb_build_object('documento', to_jsonb(d), 'funcao', cd.funcao))
          from public.cflow_caderno_documentos cd
          join public.cflow_documentos d on d.id = cd.documento_id
          where cd.caderno_id = c.id
        ), '[]'::jsonb),
        'itens', coalesce((
          select jsonb_agg(to_jsonb(i) order by i.numero)
          from public.cflow_lote_itens i where i.trabalho_id = j.id
        ), '[]'::jsonb)
      ) order by j.criado_em)
      from public.cflow_trabalhos j join public.cflow_cadernos c on c.id = j.caderno_id
      where j.lote_id = b.id
    ), '[]'::jsonb)
  )
  from public.cflow_lotes b
  left join public.cflow_concursos cn on cn.id = b.concurso_id
  where b.id = p_batch_id;
$function$;

create or replace function public.cflow_admin_review(p_batch_id uuid, p_changes jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_change jsonb;
  v_item public.cflow_lote_itens%rowtype;
  v_caderno public.cflow_cadernos%rowtype;
  v_state text;
  v_data jsonb;
  v_count integer := 0;
begin
  if jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) not between 1 and 250 then
    raise exception 'Selecione de 1 a 250 itens para revisão.';
  end if;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    select i.* into v_item
    from public.cflow_lote_itens i join public.cflow_trabalhos j on j.id = i.trabalho_id
    where i.id = (v_change->>'id')::uuid and j.lote_id = p_batch_id
    for update of i;
    if not found then raise exception 'Item não pertence a este lote.'; end if;
    v_state := v_change->>'estado';
    if v_state not in ('aprovada','excluida') then raise exception 'Estado de revisão inválido.'; end if;
    if v_state = 'aprovada' then
      if v_item.estado not in ('pronta','pendente') or not v_item.gabarito_definitivo
         or cardinality(coalesce(array(select jsonb_array_elements_text(v_change->'motivos')), '{}')) > 0 then
        raise exception 'Pendência ou gabarito definitivo não confirmado impede aprovação.';
      end if;
      v_data := coalesce(v_change->'dados', v_item.dados);
      select c.* into v_caderno
        from public.cflow_trabalhos j join public.cflow_cadernos c on c.id = j.caderno_id
       where j.id = v_item.trabalho_id;
      if jsonb_typeof(v_data) is distinct from 'object'
         or jsonb_object_length(v_data) <> 7
         or v_data->>'id' <> v_item.questao_id
         or v_data->>'assunto_id' <> v_caderno.assunto_id
         or v_data->>'gabarito' not in ('A','B','C','D','E')
         or jsonb_typeof(v_data->'alternativas') is distinct from 'object'
         or jsonb_object_length(v_data->'alternativas') <> 5
         or exists (select 1 from unnest(array['A','B','C','D','E']) x
                     where not ((v_data->'alternativas') ? x)
                        or jsonb_typeof(v_data->'alternativas'->x) is distinct from 'string'
                        or length(trim(v_data->'alternativas'->>x)) = 0
                        or length(v_data->'alternativas'->>x) > 6000)
         or exists (select 1 from unnest(array['banca_ano','enunciado','explicacao']) x
                     where jsonb_typeof(v_data->x) is distinct from 'string'
                        or length(trim(v_data->>x)) = 0
                        or length(v_data->>x) > case x
                             when 'banca_ano' then 180
                             when 'enunciado' then 15000
                             else 8000 end)
        then raise exception 'A questão revisada não corresponde ao contrato do aplicativo.'; end if;
      update public.cflow_lote_itens set estado = 'aprovada', dados = v_data, motivos = '{}',
        atualizado_em = now() where id = v_item.id;
    else
      update public.cflow_lote_itens set estado = 'excluida', atualizado_em = now()
       where id = v_item.id;
    end if;
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('revisados', v_count);
end;
$function$;

create or replace function public.cflow_publicar_lote(p_batch_id uuid, p_item_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item record;
  v_caderno public.cflow_cadernos%rowtype;
  v_previous jsonb;
  v_previous_caderno uuid;
  v_previous_revision integer;
  v_topic jsonb;
  v_new_questions jsonb := '[]'::jsonb;
  v_new_topics jsonb := '[]'::jsonb;
  v_revision_questions jsonb := '[]'::jsonb;
  v_revision_topics jsonb := '[]'::jsonb;
  v_revision_ids jsonb := '[]'::jsonb;
  v_selected uuid[] := '{}';
  v_new_item_ids uuid[] := '{}';
  v_revision_item_ids uuid[] := '{}';
  v_seen integer := 0;
  v_versions bigint[] := '{}';
  v_version bigint;
  v_new integer := 0;
  v_repeated integer := 0;
  v_conflicts integer := 0;
  v_revisions integer := 0;
  v_result jsonb;
  v_publication uuid;
begin
  if coalesce(cardinality(p_item_ids),0) not between 1 and 250 then
    raise exception 'Selecione de 1 a 250 questões aprovadas.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(482705930119);
  for v_item in
    select i.*, j.caderno_id
      from public.cflow_lote_itens i
      join public.cflow_trabalhos j on j.id = i.trabalho_id
     where i.id = any(p_item_ids) and j.lote_id = p_batch_id
     order by i.questao_id
     for update of i
  loop
    v_seen := v_seen + 1;
    if v_item.estado <> 'aprovada' or not v_item.gabarito_definitivo or v_item.dados is null then
      raise exception 'Só questões aprovadas com gabarito definitivo podem ser publicadas.';
    end if;
    select * into v_caderno from public.cflow_cadernos where id = v_item.caderno_id;
    select dados, caderno_id, revisao into v_previous, v_previous_caderno, v_previous_revision
      from public.cflow_questoes where id = v_item.questao_id for update;
    if not found then
      v_new_questions := v_new_questions || jsonb_build_array(v_item.dados);
      v_new_item_ids := array_append(v_new_item_ids, v_item.id);
      select dados into v_topic from public.cflow_assuntos where id = v_caderno.assunto_id;
      if not found then
        v_topic := jsonb_build_object('id', v_caderno.assunto_id, 'disciplina', v_caderno.disciplina,
          'titulo', v_caderno.titulo_assunto, 'pilula_teorica', 'Conteúdo editorial pendente.');
      end if;
      if not (v_new_topics @> jsonb_build_array(v_topic)) then
        v_new_topics := v_new_topics || jsonb_build_array(v_topic);
      end if;
      v_new := v_new + 1;
    elsif v_previous_caderno is distinct from v_item.caderno_id then
      v_conflicts := v_conflicts + 1;
      continue;
    elsif v_previous = v_item.dados then
      v_repeated := v_repeated + 1;
    else
      v_revision_questions := v_revision_questions || jsonb_build_array(v_item.dados);
      v_revision_item_ids := array_append(v_revision_item_ids, v_item.id);
      select dados into v_topic from public.cflow_assuntos where id = v_caderno.assunto_id;
      if found and not (v_revision_topics @> jsonb_build_array(v_topic)) then
        v_revision_topics := v_revision_topics || jsonb_build_array(v_topic);
      end if;
      v_revision_ids := v_revision_ids || jsonb_build_array(jsonb_build_object(
        'id', v_item.questao_id, 'revisao', v_previous_revision + 1));
      v_revisions := v_revisions + 1;
    end if;
    v_selected := array_append(v_selected, v_item.id);
  end loop;
  if v_seen <> cardinality(p_item_ids) then
    raise exception 'Um ou mais itens não pertencem a este lote.';
  end if;
  if jsonb_array_length(v_new_questions) > 0 then
    v_result := public.cflow_publicar(jsonb_build_object(
      'assuntos', v_new_topics, 'questoes', v_new_questions));
    v_version := nullif(v_result->>'versao','')::bigint;
    if v_version is not null then v_versions := array_append(v_versions, v_version); end if;
    for v_item in
      select i.*, j.caderno_id
        from public.cflow_lote_itens i join public.cflow_trabalhos j on j.id = i.trabalho_id
       where i.id = any(v_new_item_ids)
    loop
      update public.cflow_questoes set caderno_id = v_item.caderno_id, numero = v_item.numero
       where id = v_item.questao_id;
      insert into public.cflow_questao_revisoes
        (questao_id, revisao, dados, versao_gabarito, documento_prova_id,
         documento_gabarito_id, pagina_prova)
      values (v_item.questao_id, 1, v_item.dados, v_item.versao_gabarito,
        v_item.documento_prova_id, v_item.documento_gabarito_id, v_item.pagina_prova)
      on conflict do nothing;
    end loop;
  end if;
  if jsonb_array_length(v_revision_questions) > 0 then
    for v_item in
      select i.*, j.caderno_id
        from public.cflow_lote_itens i join public.cflow_trabalhos j on j.id = i.trabalho_id
       where i.id = any(v_revision_item_ids)
    loop
      select dados, revisao into v_previous, v_previous_revision
        from public.cflow_questoes where id = v_item.questao_id for update;
      insert into public.cflow_questao_revisoes
        (questao_id, revisao, dados, versao_gabarito, documento_prova_id,
         documento_gabarito_id, pagina_prova)
      values (v_item.questao_id, v_previous_revision, v_previous, null, null, null, null)
      on conflict do nothing;
      update public.cflow_questoes set dados = v_item.dados, revisao = v_previous_revision + 1
       where id = v_item.questao_id;
      insert into public.cflow_questao_revisoes
        (questao_id, revisao, dados, versao_gabarito, documento_prova_id,
         documento_gabarito_id, pagina_prova)
      values (v_item.questao_id, v_previous_revision + 1, v_item.dados,
        v_item.versao_gabarito, v_item.documento_prova_id,
        v_item.documento_gabarito_id, v_item.pagina_prova);
    end loop;
    insert into public.cflow_pacotes (banco, atualizacoes)
      values (jsonb_build_object('assuntos', v_revision_topics, 'questoes', v_revision_questions),
              v_revision_ids)
      returning versao into v_version;
    v_versions := array_append(v_versions, v_version);
  end if;
  if cardinality(v_selected) > 0 then
    update public.cflow_lote_itens set estado = 'publicada', atualizado_em = now()
     where id = any(v_selected);
  end if;
  insert into public.cflow_publicacoes (lote_id, versoes_catalogo, novos, repetidos, conflitos, revisoes)
    values (p_batch_id, v_versions, v_new, v_repeated, v_conflicts, v_revisions)
    returning id into v_publication;
  insert into public.cflow_publicacao_itens (publicacao_id, item_id, questao_id, revisao)
    select v_publication, i.id, i.questao_id, q.revisao
      from public.cflow_lote_itens i
      join public.cflow_questoes q on q.id = i.questao_id
     where i.id = any(v_selected);
  update public.cflow_lotes set estado = 'publicado', atualizado_em = now() where id = p_batch_id;
  return jsonb_build_object('publicacao_id', v_publication, 'versoes', v_versions,
    'novos', v_new, 'repetidos', v_repeated, 'conflitos', v_conflicts, 'revisoes', v_revisions);
end;
$function$;

do $grants$
declare
  v_function record;
begin
  for v_function in
    select p.oid::regprocedure as signature
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in (
       '_cflow_add_booklet_jobs','cflow_batch_create_link','cflow_batch_prepare_upload',
       'cflow_batch_start_upload','cflow_batch_retry','cflow_worker_read','cflow_worker_get_job',
       'cflow_worker_claim','cflow_worker_progress','cflow_worker_document','cflow_worker_save_items',
       'cflow_worker_fail','cflow_worker_archive','cflow_admin_batch','cflow_admin_review',
       'cflow_publicar_lote'
     )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function.signature);
    execute format('grant execute on function %s to service_role', v_function.signature);
  end loop;
end;
$grants$;

notify pgrst, 'reload schema';
commit;
