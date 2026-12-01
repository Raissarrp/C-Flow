-- Execute no SQL Editor do projeto Supabase do C-Flow.
begin;

create table if not exists public.cflow_assuntos (
  id text primary key,
  dados jsonb not null,
  constraint cflow_assunto_id check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$')
);

create table if not exists public.cflow_questoes (
  id text primary key,
  assunto_id text not null references public.cflow_assuntos(id),
  dados jsonb not null,
  constraint cflow_questao_id check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$')
);
create index if not exists cflow_questoes_assunto_idx on public.cflow_questoes(assunto_id);

-- Cada versão publicada contém apenas IDs novos e os assuntos necessários.
create table if not exists public.cflow_pacotes (
  versao bigint generated always as identity primary key,
  banco jsonb not null,
  criado_em timestamptz not null default now(),
  constraint cflow_pacote_tamanho check (octet_length(banco::text) <= 3500000)
);

alter table public.cflow_assuntos enable row level security;
alter table public.cflow_questoes enable row level security;
alter table public.cflow_pacotes enable row level security;

revoke all on public.cflow_assuntos, public.cflow_questoes, public.cflow_pacotes
  from public, anon, authenticated;
grant select on public.cflow_pacotes to anon, authenticated;

drop policy if exists cflow_catalogo_leitura on public.cflow_pacotes;
create policy cflow_catalogo_leitura on public.cflow_pacotes
  for select to anon, authenticated using (true);

-- O dono da função escreve em uma transação. Somente o backend tem permissão de executar.
create or replace function public.cflow_publicar(p_banco jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  item jsonb;
  anterior jsonb;
  chave text;
  texto jsonb;
  novos_assuntos jsonb := '[]'::jsonb;
  novas_questoes jsonb := '[]'::jsonb;
  pacote jsonb;
  nova_versao bigint;
begin
  if jsonb_typeof(p_banco) is distinct from 'object'
     or not (p_banco ?& array['assuntos','questoes'])
     or p_banco - array['assuntos','questoes'] <> '{}'::jsonb
     or jsonb_typeof(p_banco->'assuntos') is distinct from 'array'
     or jsonb_typeof(p_banco->'questoes') is distinct from 'array'
  then raise exception using message = 'Estrutura do pacote inválida.', errcode = '22023';
  end if;
  if octet_length(p_banco::text) > 3500000
     or jsonb_array_length(p_banco->'assuntos') > 2000
     or jsonb_array_length(p_banco->'questoes') > 10000
     or (jsonb_array_length(p_banco->'assuntos') + jsonb_array_length(p_banco->'questoes')) = 0
  then raise exception using message = 'O pacote está vazio ou excede os limites.', errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_banco->'assuntos') x group by x->>'id' having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(p_banco->'questoes') x group by x->>'id' having count(*) > 1)
  then raise exception using message = 'O pacote contém IDs duplicados.', errcode = '22023';
  end if;

  -- A ordem das versões acompanha a ordem dos commits, mesmo com publicações simultâneas.
  perform pg_catalog.pg_advisory_xact_lock(482705930119);
  for item in select value from jsonb_array_elements(p_banco->'assuntos') loop
    if jsonb_typeof(item) is distinct from 'object'
       or not (item ?& array['id','disciplina','titulo','pilula_teorica'])
       or item - array['id','disciplina','titulo','pilula_teorica'] <> '{}'::jsonb
       or jsonb_typeof(item->'id') is distinct from 'string'
       or item->>'id' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$'
    then raise exception using message = 'ID ou campos de assunto inválidos.', errcode = '22023';
    end if;
    for chave, texto in select key, value from jsonb_each(item - 'id') loop
      if jsonb_typeof(texto) is distinct from 'string' or (texto #>> '{}') !~ '[^[:space:]]'
         or char_length(texto #>> '{}') > (case chave when 'disciplina' then 120 when 'titulo' then 180 else 2500 end)
      then raise exception using message = 'Texto de assunto inválido.', errcode = '22023';
      end if;
    end loop;
    select dados into anterior from public.cflow_assuntos where id = item->>'id';
    if not found then
      insert into public.cflow_assuntos(id, dados) values (item->>'id', item);
      novos_assuntos := novos_assuntos || jsonb_build_array(item);
    elsif anterior <> item then
      raise exception 'Assunto % já publicado com conteúdo diferente.', item->>'id' using errcode = '23505';
    end if;
  end loop;

  for item in select value from jsonb_array_elements(p_banco->'questoes') loop
    if jsonb_typeof(item) is distinct from 'object'
       or not (item ?& array['id','assunto_id','banca_ano','enunciado','alternativas','gabarito','explicacao'])
       or item - array['id','assunto_id','banca_ano','enunciado','alternativas','gabarito','explicacao'] <> '{}'::jsonb
       or jsonb_typeof(item->'id') is distinct from 'string'
       or item->>'id' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$'
       or item->>'gabarito' !~ '^[A-E]$'
       or jsonb_typeof(item->'alternativas') is distinct from 'object'
       or not ((item->'alternativas') ?& array['A','B','C','D','E'])
       or (item->'alternativas') - array['A','B','C','D','E'] <> '{}'::jsonb
       or not exists (select 1 from jsonb_array_elements(p_banco->'assuntos') x where x->'id' = item->'assunto_id')
    then raise exception using message = 'Campos, assunto, alternativas ou gabarito inválidos.', errcode = '22023';
    end if;
    for chave, texto in
      select key, value from jsonb_each((item->'alternativas') || (item - 'alternativas' - 'id'))
    loop
      if jsonb_typeof(texto) is distinct from 'string' or (texto #>> '{}') !~ '[^[:space:]]'
         or char_length(texto #>> '{}') > (case chave
           when 'banca_ano' then 180 when 'explicacao' then 8000 when 'enunciado' then 15000 else 6000 end)
      then raise exception using message = 'Texto de questão inválido.', errcode = '22023';
      end if;
    end loop;
    select dados into anterior from public.cflow_questoes where id = item->>'id';
    if not found then
      insert into public.cflow_questoes(id, assunto_id, dados) values (item->>'id', item->>'assunto_id', item);
      novas_questoes := novas_questoes || jsonb_build_array(item);
    elsif anterior <> item then
      raise exception 'Questão % já publicada com conteúdo diferente.', item->>'id' using errcode = '23505';
    end if;
  end loop;

  if jsonb_array_length(novos_assuntos) + jsonb_array_length(novas_questoes) > 0 then
    select jsonb_build_object('assuntos', coalesce(jsonb_agg(t.dados order by t.id), '[]'::jsonb),
                              'questoes', novas_questoes)
      into pacote
      from public.cflow_assuntos t
     where t.id in (select x->>'id' from jsonb_array_elements(novos_assuntos) x
                    union
                    select x->>'assunto_id' from jsonb_array_elements(novas_questoes) x);
    insert into public.cflow_pacotes(banco) values (pacote) returning versao into nova_versao;
  end if;
  return jsonb_build_object('versao', nova_versao,
    'assuntos', jsonb_array_length(novos_assuntos), 'questoes', jsonb_array_length(novas_questoes));
end;
$function$;

revoke all on function public.cflow_publicar(jsonb) from public, anon, authenticated;
grant execute on function public.cflow_publicar(jsonb) to service_role;

-- Banco inicial embarcado no aplicativo. Os IDs coincidem com o cache local.
select public.cflow_publicar($cflow_seed$
{
  "assuntos": [
    {
      "id": "portugues-sentido",
      "disciplina": "Língua Portuguesa",
      "titulo": "Sentido das palavras e conectivos",
      "pilula_teorica": "- **Equivalência:** uma troca de palavras precisa manter o sentido naquele contexto.\n- **Em voga:** equivale a «na moda» ou «em evidência».\n- **Concessão:** embora e conquanto podem introduzir um obstáculo que não impede o fato principal.\n- **Radical:** erradicar é eliminar pela raiz. Arredar é afastar ou mover.\nExemplo: «Embora esteja cansada, vou revisar» mantém a relação de concessão com «Conquanto esteja cansada, vou revisar»."
    },
    {
      "id": "sql-joins",
      "disciplina": "Banco de Dados",
      "titulo": "Junções e filtros em SQL",
      "pilula_teorica": "- **INNER JOIN:** mantém apenas as combinações que atendem à condição de junção.\n- **LEFT JOIN:** preserva todas as linhas da esquerda e preenche com NULL o lado direito sem correspondência.\n- **DISTINCT:** elimina linhas repetidas do resultado. Use quando a unicidade fizer parte da consulta.\n- **NOT EXISTS:** é verdadeiro quando a subconsulta não retorna linhas.\nExemplo: Clientes LEFT JOIN Pedidos preserva quem nunca comprou. Use INNER JOIN para listar apenas clientes com pedidos."
    }
  ],
  "questoes": [
    {
      "id": "cebraspe-pcdf-ed2024-cb2-16",
      "assunto_id": "portugues-sentido",
      "banca_ano": "Cebraspe - 2024 (edital) · PCDF · Item 16 adaptado",
      "enunciado": "Em um texto sobre tecnologias que ganharam atenção recente, a expressão «em voga» pode ser substituída por qual alternativa sem mudar o sentido?",
      "alternativas": {"A":"Em segredo.", "B":"Na moda.", "C":"Em decadência.", "D":"Por acaso.", "E":"De forma provisória."},
      "gabarito": "B",
      "explicacao": "«Em voga» se refere a algo em evidência ou na moda. O contexto indica popularidade. As outras opções acrescentam ideias de sigilo, declínio, acaso ou duração."
    },
    {
      "id": "cebraspe-pcdf-ed2024-cb2-17",
      "assunto_id": "portugues-sentido",
      "banca_ano": "Cebraspe - 2024 (edital) · PCDF · Item 17 adaptado",
      "enunciado": "Um texto afirma que certas falhas são «inerradicáveis». É possível trocar o adjetivo por «inarredáveis» preservando o sentido em que o autor fala da eliminação dessas falhas?",
      "alternativas": {"A":"Sim. As duas palavras remetem à ideia de eliminação.", "B":"Sim. As duas expressam uma simples dificuldade passageira.", "C":"Não. O primeiro adjetivo indica algo que não pode ser eliminado. O segundo remete ao que não pode ser afastado ou movido.", "D":"Não. O primeiro significa descartável e o segundo, obrigatório.", "E":"Sim. Muda apenas a intensidade do adjetivo."},
      "gabarito": "C",
      "explicacao": "O radical de «inerradicável» vem de erradicar, que é eliminar pela raiz. «Inarredável» se liga a arredar, no sentido de afastar. A troca altera a propriedade atribuída às falhas."
    },
    {
      "id": "cebraspe-pcdf-ed2024-cb2-18",
      "assunto_id": "portugues-sentido",
      "banca_ano": "Cebraspe - 2024 (edital) · PCDF · Item 18 adaptado",
      "enunciado": "Leia «Embora o modelo avance, algumas falhas persistem». Mantendo o modo verbal e o sentido da frase, que conectivo pode ocupar o lugar de «embora»?",
      "alternativas": {"A":"Portanto.", "B":"Conforme.", "C":"Visto que.", "D":"Conquanto.", "E":"A fim de que."},
      "gabarito": "D",
      "explicacao": "«Conquanto» preserva a relação de concessão e aceita o subjuntivo «avance». Portanto indica conclusão, conforme indica conformidade, visto que indica causa e a fim de que indica finalidade."
    },
    {
      "id": "fgv-ibge-2016-t3-31",
      "assunto_id": "sql-joins",
      "banca_ano": "FGV - 2016 · IBGE · Tipo 3 · Questão 31 adaptada",
      "enunciado": "Em uma base de livrarias, toda oferta tem um livro e uma livraria correspondentes. Todo livro ofertado também tem um autor correspondente. Três consultas partem de OFERTA e seguem essas mesmas relações: I usa tabelas separadas por vírgula e condições no WHERE, II usa INNER JOIN e III usa LEFT JOIN. Selecionando as mesmas colunas, como se comparam os resultados?",
      "alternativas": {"A":"Apenas I e II coincidem.", "B":"Apenas I e III coincidem.", "C":"Apenas II e III coincidem.", "D":"As três são diferentes entre si.", "E":"As três coincidem."},
      "gabarito": "E",
      "explicacao": "A condição de igualdade no WHERE dá a mesma junção interna de II. Como toda linha de OFERTA encontra os pares exigidos, os LEFT JOINs de III também produzem as mesmas linhas. A diferença apareceria se algum par faltasse."
    },
    {
      "id": "fgv-ibge-2016-t3-48",
      "assunto_id": "sql-joins",
      "banca_ano": "FGV - 2016 · IBGE · Tipo 3 · Questão 48 adaptada",
      "enunciado": "Ao revisar consultas SQL, considere três orientações.\nI. Reserve DISTINCT para situações em que remover duplicatas seja necessário.\nII. Prefira sempre junções externas a junções internas.\nIII. Use subconsultas escalares no SELECT sempre que possível.\nQuais são adequadas como recomendações gerais?",
      "alternativas": {"A":"Nenhuma.", "B":"Somente I.", "C":"I e II.", "D":"II e III.", "E":"I, II e III."},
      "gabarito": "B",
      "explicacao": "DISTINCT muda a cardinalidade e pode exigir ordenação ou agregação. INNER JOIN e OUTER JOIN servem a requisitos diferentes, e o custo de uma subconsulta escalar depende da consulta e do plano de execução. Por isso apenas I funciona como regra geral."
    },
    {
      "id": "fgv-ibge-2016-t3-56",
      "assunto_id": "sql-joins",
      "banca_ano": "FGV - 2016 · IBGE · Tipo 3 · Questão 56 adaptada",
      "enunciado": "Uma consulta compara cada livraria que tem alguma oferta com cada autor cadastrado. Um par passa no filtro se não existir livro daquele autor para o qual não exista oferta da livraria. O que o filtro identifica?",
      "alternativas": {"A":"Livrarias sem ofertas daquele autor.", "B":"Livrarias que vendem um título comercializado por todas as concorrentes.", "C":"Livrarias que oferecem todos os títulos daquele autor.", "D":"Livrarias que têm ao menos uma oferta exclusiva daquele autor.", "E":"Livrarias que oferecem algum título do autor em conjunto com apenas parte das concorrentes."},
      "gabarito": "C",
      "explicacao": "O NOT EXISTS externo elimina os pares para os quais se encontra pelo menos um livro sem oferta. Sem nenhum título faltante, a livraria cobre todos os livros daquele autor. O filtro nada exige sobre as ofertas de concorrentes."
    }
  ]
}
$cflow_seed$::jsonb);
notify pgrst, 'reload schema';
commit;
