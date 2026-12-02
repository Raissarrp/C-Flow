# C-Flow

App de estudo para concursos com baterias de 5 ou 10 questões, pílulas de teoria e revisão espaçada. A interface usa creme, rosa, amarelo, verde e azul. A paleta está em `web/assets/app.css`.

## Supabase e Vercel

1. Crie ou abra seu projeto **Supabase** com a Data API habilitada. No **SQL Editor**, execute o arquivo inteiro `c-flow-supabase.sql`. Ele cria as tabelas, concede leitura do catálogo publicado, bloqueia a escrita pelo visitante e carrega os seis itens iniciais. Você pode rodar o mesmo script novamente.
2. Envie o conteúdo desta pasta para um repositório e selecione-o no Vercel. Use a raiz que contém `vercel.json` e a predefinição **Other**. O Vercel serve `web/` e executa as funções Python em `api/`.
3. Em **Settings → Environment Variables**, preencha `SUPABASE_URL` com a URL HTTPS do projeto, `SUPABASE_PUBLISHABLE_KEY` com a chave publicável, `SUPABASE_SECRET_KEY` com a chave secreta e `CFLOW_ADMIN_TOKEN` com um segredo independente de pelo menos 32 caracteres. No PC, `python -c "import secrets; print(secrets.token_urlsafe(32))"` gera um token. Mantenha as chaves e o token nas variáveis do Vercel. Faça o deploy após salvar.
4. Na URL publicada, abra **Banco e backups → Administrar questões**, informe o token e envie a prova e o gabarito. Indique as páginas e os números das questões daquele assunto. No gabarito PDF, indique também a página do caderno correto. Para cada lote, inclua a pílula e o contexto compartilhado, quando houver.
5. Confira e ajuste o JSON extraído, marque a confirmação e clique em **Publicar no catálogo**. Em **Banco e backups → Atualizar questões**, o celular baixa as novas versões e as grava no banco offline. A aba **Progresso** usa o histórico do aparelho para mostrar atividade dos últimos sete dias, acertos por disciplina e a fila de revisão.

O painel aceita PDF de prova com texto selecionável e gabarito PDF definitivo em grade FGV ou TXT A–E. Envie os dois arquivos juntos, até 4 MB por requisição. Para arquivos maiores, gere o pacote com o Python no PC e carregue o JSON no painel, com até 3,5 MB por pacote. A extração online sinaliza problemas no lote e exige confirmação antes de publicar. Revise o contexto, o gabarito e as permissões de distribuição dos itens. Os PDFs ficam temporários durante a extração. A interface de administração é servida na web e as operações exigem o token.

## Importação FGV em lote

O fluxo em lote é separado da importação manual, que continua disponível abaixo no painel:

1. Execute `c-flow-supabase.sql` no SQL Editor do projeto. Depois revise e aplique manualmente `supabase/migrations/20261201_batch_import.sql`. A migration instala a fila **Supabase Queues/PGMQ**, tabelas administrativas, RLS sem acesso público e o bucket privado de PDFs. Ela não inclui dados de exemplo e o código não a aplica automaticamente.
2. No Vercel, mantenha `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` e `CFLOW_ADMIN_TOKEN`. A chave secreta e o token ficam somente no servidor. O bucket `cflow-private-imports` deve permanecer privado.
3. Configure um worker Python em uma máquina ou serviço sempre ativo. Instale os requisitos e forneça `SUPABASE_URL` e `SUPABASE_SECRET_KEY` como variáveis de ambiente do worker:

   ```sh
   python -m pip install -r requirements.txt
   python -m backend.batch_worker
   ```

   Para processar uma mensagem e encerrar, use `python -m backend.batch_worker --once`. O worker consome PGMQ, baixa PDFs oficiais somente de hosts FGV permitidos ou objetos privados assinados, aplica limites de tamanho/tempo e registra o resultado por caderno. Se houver erro, o lote guarda o motivo e o administrador pode repetir só os cadernos com falha.
4. Em **Administrar questões**, cole uma URL `https://conhecimento.fgv.br/concursos/...` para listar provas e gabaritos. Confira cargo, tipo, seção do gabarito e PDF relacionado antes de enfileirar. Alternativamente, selecione PDFs para upload privado; o painel sugere a classificação por nome, e permite relacionar um mesmo gabarito a vários cadernos.
5. Revise as questões, páginas de origem e pendências. Questões anuladas não são publicadas. Pendências podem ser corrigidas no JSON do item; conteúdo editorial de teoria e comentários é identificado como pendente, sem texto explicativo inventado. Aprove e confirme a publicação. O relatório separa registros novos, repetidos, conflitos e correções.
6. Dispositivos já sincronizados recebem revisões pelo mesmo catálogo incremental. Para IDs FGV estáveis, o merge atualiza os dados da questão sem substituir o ID ou apagar tentativas e notas locais. A correção é validada para a estrutura do banco, mas a publicação em Supabase e o download num dispositivo real dependem de configurar o ambiente e aplicar a migration.

Para fazer uma prova ponta a ponta, configure um projeto Supabase de teste, aplique os dois SQLs nesse projeto e deixe o worker ativo. Não use dados de produção durante o ensaio. A migration deve ser aplicada manualmente após revisar seus privilégios e políticas.

Reenviar um lote idêntico mantém a mesma versão. O ID gerado identifica banca, ano, órgão, cargo, caderno e número da questão. Use os mesmos metadados e o mesmo ID de assunto em reenvios. Se um ID publicado vier com conteúdo diferente, o servidor rejeita a transação e indica o conflito. Publique apenas o material que você pode disponibilizar para quem possui o endereço do catálogo.

Exemplo de extração online com o caderno de Analista de TI — Desenvolvimento de Sistemas (FGV/Banestes/2021, tipo 1). Use as páginas `9-10` da prova, questões `47-51`, página `1` do gabarito e o layout **Duas colunas**. As questões desse trecho usam tabelas que precisam entrar no campo **Contexto comum**. Os PDFs estão na [página oficial do concurso](https://conhecimento.fgv.br/concursos/banestes21).

## Abrir no computador ou celular

Na pasta extraída do ZIP, execute:

```sh
python -m http.server 8000 --directory web --bind 127.0.0.1
```

Abra [http://localhost:8000](http://localhost:8000). No Windows, também funciona com `py -m http.server 8000 --directory web --bind 127.0.0.1`. O servidor de teste só instala o cache no dispositivo em que roda. Para instalar a PWA pelo celular, sirva a pasta `web/` em um endereço HTTPS e use a opção de instalação ou adição à tela inicial do navegador.

Aguarde **Pronto offline** na primeira abertura da PWA. As próximas aberturas usam o cache, inclusive em modo avião. O APK leva o banco inicial e os arquivos da interface dentro do aplicativo e pode abrir pela primeira vez em modo avião. A PWA e o APK usam bancos locais independentes. Um novo endereço web começa com seu próprio armazenamento local. Para levar seu progresso ao Vercel, faça o backup na instalação anterior e restaure-o no endereço publicado.

## Estudar e fazer backup

- Em **Treinar**, escolha aleatório, disciplina ou revisão do dia. Por disciplina, selecione um assunto para abrir a pílula antes da bateria. Quando o filtro tiver menos questões do que o tamanho escolhido, o botão informa a quantidade que será usada.
- Selecione uma alternativa e toque em **Confirmar resposta**. A correção mostra o gabarito, o comentário e o acesso à teoria. **Acertei no chute** altera a mesma tentativa e antecipa a revisão. A nota de cada questão é gravada no aparelho enquanto você digita.
- Durante uma bateria, a navegação inferior fica oculta. Use **Sair** no topo para encerrar a bateria; as respostas já confirmadas são mantidas.
- O primeiro acerto seguro agenda para o dia seguinte. Os próximos acertos seguidos aumentam o intervalo para 7, 15 e 30 dias, com teto de 30 dias. Erro ou chute zera a sequência e agenda para o dia seguinte. Entre as revisões vencidas ou de hoje, erros e chutes têm prioridade.
- Em **Pílulas**, filtre pela disciplina e abra o assunto. O selo **Lida** aparece após abrir a pílula pela primeira vez. Se quiser praticar aquele tema, toque em **Treinar este assunto**.
- Em **Progresso**, veja os quatro indicadores, os últimos sete dias, o desempenho por disciplina e a fila de revisão. O botão de tema no cabeçalho alterna entre claro e escuro.
- Em **Banco e backups**, use **Importar Pacote (.json)** para adicionar conteúdo. IDs já existentes são preservados. O arquivo precisa incluir os assuntos referenciados pelas questões dele. A importação inteira é validada antes de gravar.
- **Fazer Backup do Progresso** gera um JSON com o banco, as tentativas e as notas. No Android, escolha um destino na janela de compartilhamento. **Restaurar Backup (.json)** mescla o progresso, elimina tentativas repetidas e mantém a nota mais recente por questão. Guarde o arquivo em local privado se suas notas contiverem informações pessoais.

As questões, tentativas e notas ficam no IndexedDB do dispositivo. Limpar os dados do navegador ou desinstalar a versão Android pode removê-los. A taxa de acerto conta respostas corretas com e sem chute. Os respectivos totais também aparecem separadamente.

## Preparar o APK Android

Use Node.js 22 ou superior e configure o [Android Studio e o SDK para Capacitor 8](https://capacitorjs.com/docs/v8/getting-started/environment-setup). O projeto incluído usa Android SDK 36 e o Gradle Wrapper. Na raiz do projeto, execute:

```sh
npm ci
npm run android:sync
npm run android:open
```

No Android Studio, aguarde o Gradle e use a opção de gerar APK em **Build**. Pela linha de comando, após configurar o SDK, rode `./gradlew assembleDebug` na pasta `android/`. No Windows, rode `gradlew.bat assembleDebug`. O APK de teste costuma ficar em `android/app/build/outputs/apk/debug/app-debug.apk`. Para distribuir, gere uma versão assinada com sua chave no Android Studio. Refaça `npm run android:sync` após mudanças em `web/`. Para incluir **Atualizar questões** no APK, defina `CFLOW_WEB_URL` com a origem HTTPS publicada durante a sincronização. No PowerShell, use `$env:CFLOW_WEB_URL = "https://seu-projeto.vercel.app"` e rode `npm run android:sync`. O APK funciona offline e, com essa configuração, consulta somente essa origem para atualizar o catálogo.

A pasta `android/` já está inicializada. `npm run android:init` serve para criar uma nova plataforma Android em um checkout que ainda não contenha essa pasta. A PWA também pode ser empacotada pelo [PWABuilder](https://www.pwabuilder.com/) a partir de uma publicação HTTPS. Use a rota Capacitor para levar os arquivos offline junto com a instalação e dispensar uma visita inicial pela internet.

## Extrair questões no PC

É possível usar Python 3.10 ou superior. Instale o `pdfplumber` antes de abrir PDFs pela primeira vez.

```sh
python -m pip install -r requirements.txt
```

Prepare o gabarito em UTF-8 no formato `1:A, 2:C, 3:ANULADA`. Use um prefixo estável e exclusivo por prova, cargo e tipo de caderno. Reutilize o mesmo prefixo ao rodar novamente o mesmo caderno.

```sh
python extrator_questoes.py --pdf prova.pdf --gabarito gabarito.txt --banco web/banco_estudos.json --assunto-id sql-joins --prefixo fgv-prova-2024-tipo1 --banca-ano "FGV - 2024" --saida pacote.json
```

- Para um assunto novo, acrescente `--disciplina`, `--titulo` e `--pilula resumo.txt`. O texto da pílula deve ter até quatro tópicos em linhas separadas e pode incluir uma linha `Exemplo:`.
- Para PDFs em duas colunas, use `--layout duas-colunas`. `--paginas 3-8` delimita as páginas e `--questoes 12-20,25` seleciona os itens do assunto. `--margem-superior` e `--margem-inferior` cortam margens em pontos PDF.
- Informe `--comentarios comentarios.json` com um objeto como `{"1": "O comentário explica a alternativa correta."}`. Sem comentário fornecido, a questão exibe o gabarito e indica que o comentário está pendente.
- Confira os enunciados e gabaritos antes de importar. Use OCR em PDFs digitalizados. Para textos comuns a vários itens, use `--contexto contexto.txt`. Reconstitua manualmente tabelas, fórmulas, imagens e enunciados cujo leiaute impeça uma leitura consistente. `--permitir-parcial` gera o pacote com os itens completos e lista os itens ignorados.
- O extrator aceita alternativas A–E. Questões C/E podem ser adaptadas manualmente para o formato A–E no Markdown.
- A saída é mesclada com `--banco` e com o conteúdo que já existir em `--saida`. IDs idênticos são deduplicados. IDs iguais com conteúdo divergente interrompem a mesclagem para conferência. O arquivo de saída é gravado de forma atômica. Se o processo for interrompido à força e ficar um arquivo `.pacote.json.lock`, remova-o somente após confirmar que nenhuma extração continua gravando naquele destino.

Para converter TXT ou Markdown com a teoria e questões opcionais, use:

```sh
python extrator_questoes.py --texto pipeline/exemplos/resumo.md --assunto-id sql-agrupamento --disciplina "Banco de Dados" --titulo "GROUP BY e HAVING" --prefixo exemplo-md --banca-ano "Material de treino" --saida pacote.json
```

Se o texto contiver só teoria, `--prefixo` e `--banca-ano` são dispensáveis. Para incluir exercícios, siga o exemplo com `## Questão 1`, alternativas em linhas separadas e os campos `Gabarito:` e `Explicação:`. Revise e importe o JSON gerado pelo menu **Banco e backups**.

## Manutenção e validação

- `web/index.html`, `web/assets/app.css` e `web/js/` contêm a interface em HTML, CSS e JavaScript modular. O manifest e o Service Worker ficam em `web/`.
- `npm run dev:cdn` abre a variante de desenvolvimento em [http://localhost:8081](http://localhost:8081), com o [Play CDN do Tailwind](https://tailwindcss.com/docs/installation/play-cdn). A PWA distribuída e o APK usam o CSS do Tailwind já compilado e servido localmente. Se alterar classes do Tailwind, rode `npm run build:css`. Ao atualizar os arquivos pré-cacheados, incremente a versão em `web/sw.js` e aguarde que as abas antigas sejam fechadas.
- O app valida tipos, tamanho e referências de importação e renderiza o conteúdo como texto. A PWA e o APK só usam recursos da própria origem durante o estudo. Arquivos com até 32 MiB, 2.000 assuntos e 10.000 questões são aceitos dentro dos limites de cada campo.
- Rode `npm test` e `python -m unittest discover -s tests`. Foram exercitados em Chromium o layout móvel, a reabertura offline, os três tipos de feedback, notas, importação gerada pelo Python e restauração de backup. A estrutura Android foi sincronizada com Capacitor. A geração e a execução do APK exigem o ambiente Android.

## Fontes do banco inicial

Os seis itens são adaptações de questões reais, reescritas para funcionar com enunciados independentes e alternativas A–E. Os comentários foram escritos para o app.

- **FGV, IBGE 2016, Analista de Sistemas/Desenvolvimento de Sistemas, tipo 3**, questões 31, 48 e 56. [Caderno oficial](https://conhecimento.fgv.br/sites/default/files/concursos/ibge/Prova120416ibge_-___IBGE_Analista_-_Analise_de_Sistemas_-_Desenvolvimento_de_Sistemas_%28AN-ANSD%29_Tipo_3.pdf) · [Gabarito definitivo retificado](https://conhecimento.fgv.br/sites/default/files/concursos/ibge/ibge_analista_gabarito_definitivo_retificado16.05.pdf#page=6)
- **Cebraspe, PCDF, edital 2024, caderno 021 PCDF CB2**, itens 16 a 18. [Caderno com justificativas da banca](https://cdn.cebraspe.org.br/concursos/pc_df_24_adm/arquivos/021_PCDF_CB2_01.PDF#page=1)
