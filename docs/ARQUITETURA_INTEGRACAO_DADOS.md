# Arquitetura de Integração de Dados — Administra Barragens

Este documento registra a arquitetura acordada de governança cadastral e integração entre o **Administra** e os sistemas **Classifica**, **Notifica** e **Fiscaliza** no âmbito da Coordenadoria de Segurança de Barragens (CSB / SURH / SEMA-MT).

> **Escopo desta entrega:** documentação arquitetural de referência e especificação do contrato S2S v2 versionado neste repositório. As migrations incrementais `supabase/migrations/20261127_s2s_v2_fix_cadastro_novo_entidade_origens.sql` e `supabase/migrations/20261211_notifica_s2s_consultas_e_solicitacoes.sql` estão preparadas no repositório para revisão e execução controlada — **não** devem ser presumidas como aplicadas em produção enquanto não executadas explicitamente no ambiente alvo.

---

## 1. Fonte Oficial e Única (Master Data)

O **Administra** é a **fonte oficial e única** de cadastros mestres para as quatro entidades centrais:

1. **Empreendedores** (`empreendedores`)
2. **Empreendimentos** (no banco coexistem a tabela `public.empreendimentos` — `id text`, sem coluna `empreendedor_id`, referenciada por `barragens.empreendimento_id ON DELETE RESTRICT` — e o array JSONB `empreendedores.empreendimentos`, que é atualmente lido/gravado pela UI do Administra e pelo catálogo de consulta `GET /api/v2/empreendimentos`)
3. **Barragens** (`barragens`, incluindo titularidade vigente e histórico de vínculos)
4. **Responsáveis Técnicos — RTs** (`rts` e vínculos oficiais em `responsaveis_tecnicos_barragens`)

Todas as decisões de criação, consolidação, vinculação, transferência de titularidade, alteração aprovada e inativação controlada dessas entidades pertencem exclusivamente ao domínio do Administra.

---

## 2. Papel dos Sistemas Satélites

Os sistemas **Classifica**, **Notifica** e **Fiscaliza**:

- **Mantêm seus próprios fluxos operacionais** e regras de negócio específicas (classificação CRI/DPA, emissão de notificações/ofícios/Mesa Virtual, planejamento e execução de vistorias/fiscalização).
- **Referenciam as entidades mestras pelo identificador oficial do Administra**, nunca tratando correspondências aproximadas de nome ou referências externas como vínculo oficial.
- **Consultam cadastros e acompanham suas próprias solicitações** via API v2 autenticada por assinatura Ed25519 + nonce anti-replay + escopo explícito.

---

## 3. Consultas Oficiais S2S (API v2)

Todos os endpoints de leitura abaixo aceitam exclusivamente `GET`, validam assinatura Ed25519 + `x-s2s-jti` + timestamp + escopo estrito (sem curingas), aplicam paginação por cursor opaco (`limit`, `cursor`) e usam apenas relacionamentos persistidos:

1. **`GET /api/v2/empreendedores`** (escopo `empreendedores:read`):
   - Retorna identificação oficial, cidade/UF, situação e empreendimentos vinculados com mascaramento fail-closed de CPF/CNPJ, telefone e e-mail.
   - Aceita busca sanitizada `q`.
2. **`GET /api/v2/empreendimentos`** (escopo `empreendimentos:read`):
   - Lista empreendimentos derivados da representação JSONB `empreendedores.empreendimentos` (alinhada com a UI atual do Administra) com `empreendedorId`, CAR, município/UF, identificação sanitizada do empreendedor titular e ID oficial da barragem vinculada (`barragemId` persistido ou referência exata `barragens.empreendimento`). Não consulta `public.empreendimentos` nem `barragens.empreendimento_id` enquanto não houver sincronização oficial entre ambas as representações.
   - Aceita busca `q` e filtro `situacao` (`Ativo` / `Inativo` / `Ativa` / `Inativa`).
3. **`GET /api/v2/rts`** (escopo `rts:read`):
   - Lista responsáveis técnicos (`id`, nome, registro/conselho, UF, formação, contatos mascarados, situação) acompanhados exclusivamente dos vínculos oficiais persistidos em `responsaveis_tecnicos_barragens` (`barragemId`, `barragemNome`, `artNumero`, `status`).
   - Aceita busca `q` e filtro `situacao` (`Ativo` / `Inativo`).
4. **`GET /api/v2/barragens`** (escopo `barragens:read`):
   - Lista barragens (`id`, nome, empreendimento, CAR, município/UF, coordenadas, características técnicas e `empreendedorId` oficial persistido).
   - Aceita busca `q`.
5. **`GET /api/v2/solicitacoes`** (escopo `solicitacoes:read` + `x-consumer-user-id` obrigatório):
   - Permite que o sistema consumidor acompanhe **somente as solicitações abertas por sua própria origem e usuário solicitante** (`sistema_origem` + `usuario_origem`), retornando status atual, resumo mascarado da proposta, verificação de vínculos e histórico cronológico do ciclo de vida (`integracao_s2s_solicitacoes_historico`).
   - Chamadas S2S em `POST /api/v2/solicitacoes` são sempre bloqueadas (`403 S2S_FORBIDDEN`).

---

## 4. Política Híbrida e Operações S2S (`POST /api/v2/operacoes`, `default-deny`)

As operações de escrita seguem `default-deny`: exigem política ativa em `public.integracao_s2s_politicas` para `(sistema_origem, operacao)`, assinatura Ed25519 válida, escopo `operacoes:write`, `x-consumer-user-id` obrigatório igual a `autorOrigem.usuario`, preservação literal de `autorOrigem.matricula` como texto (mantendo zeros à esquerda), `idempotencyKey` e auditoria transacional.

### 4.1. Operações Liberadas (Mediante Política Ativa)

1. **Cadastro novo (`execucao_direta`, somente se inexistente):** `cadastrar_empreendedor`, `cadastrar_barragem`, `cadastrar_rt`. Não sobrescrevem registros existentes (`409 DUPLICATE_RECORD`) e registram vínculo obrigatório em `public.entidade_origens`.
2. **Proposta de alteração (`proposta_aprovacao` obrigatório):**
   - `propor_alteracao_empreendedor`, `propor_alteracao_barragem`, `propor_alteracao_rt`
   - Criam solicitação `Pendente` em `public.integracao_s2s_solicitacoes` e **nunca** aplicam alteração direta no cadastro mestre. Para `barragens`, `empreendedor_id` é validado contra `public.empreendedores` (existente e ativo) antes de criar e antes de aprovar, e `empreendimento_id` não é alterável via S2S enquanto o contrato de `empreendimento` estiver bloqueado.
3. **Proposta de exclusão / inativação controlada (`proposta_aprovacao` obrigatório):**
   - `propor_exclusao_empreendedor`, `propor_exclusao_barragem`, `propor_exclusao_rt`
   - Verificam vínculos bloqueantes no servidor (`public.s2s_verificar_vinculos_bloqueantes`) sobre relacionamentos oficiais persistidos:
     - **Empreendedor:** `barragens.empreendedor_id`, `empreendedores.empreendimentos` (JSONB), `empreendedor_barragem_titularidade`, `solicitacoes_vistoria.empreendedor_id`, `documentos_catalogo.empreendedor_id` e `documento_vinculos.empreendedor_id`;
     - **Barragem:** `responsaveis_tecnicos_barragens.barragem_id`, `empreendedor_barragem_titularidade`, `empreendedores.empreendimentos` (`barragemId`/`barragem_id`), `solicitacoes_vistoria.barragem_id`, `documentos_catalogo.barragem_id` e `documento_vinculos.barragem_id`;
     - **RT:** `responsaveis_tecnicos_barragens.rt_id`, `documentos_catalogo.responsavel_tecnico_id` e `documento_vinculos.rt_id`.
   - Tabelas externas sem DDL versionado neste repositório (`solicitacoes_vistoria`, `documentos_catalogo`, `documento_vinculos`) são verificadas defensivamente em runtime (`to_regclass` + `information_schema.columns` e comparações `::text`), sem jamais referenciar `documento_vinculos.empreendimento_id` nem `documentos_catalogo.empreendimento_id` sem checagem de coluna.
   - **Semântica fail-closed de status/conciliação:** são ignoradas apenas referências em estados terminais explícitos de rejeição, cancelamento ou inatividade (`inativo`, `inativa`, `cancelado`, `cancelada`, `rejeitado`, `rejeitada` — e `cancelada`/`cancelado` em `solicitacoes_vistoria`). Estados `NULL`, vazios, em análise (`pendente`, `confirmado`, `solicitada`, `em_planejamento`, `realizada`, `emitido`) ou **desconhecidos** permanecem bloqueantes para impedir inativação indevida diante de estados não catalogados.
   - Se houver qualquer vínculo bloqueante, rejeitam a criação da solicitação com `409 BLOCKING_LINKS_EXIST` e retornam o resumo sanitizado dos vínculos. Declarações do cliente tentando atestar ausência de vínculos são rejeitadas.
   - Após aprovação administrativa explícita, aplicam **inativação lógica controlada** (`situacao = 'Inativo'`/`'Inativa'`), preservando registros, IDs oficiais, vínculos históricos e trilha de auditoria (nunca remoção física `DELETE`).
4. **Cancelamento de solicitação ainda pendente (`execucao_direta` restrita):** `cancelar_solicitacao_pendente`, permitido apenas ao mesmo sistema de origem e ao solicitante autenticado (ou delegados explícitos na política), com proteção transacional contra replay de `jti` e concorrência de `idempotencyKey`, registrando transição `CANCELADA` no histórico.

### 4.2. Operações Bloqueadas por Padrão

- **Bloqueadas por lacuna de contrato / divergência de representação (`ativo = false` por constraint e bloqueio no backend):**
  - `cadastrar_empreendimento`, `propor_alteracao_empreendimento`, `propor_alteracao_empreendimento_vinculado` e `propor_exclusao_empreendimento`: coexistem no banco `public.empreendimentos` (referenciada por `barragens.empreendimento_id ON DELETE RESTRICT`, sem coluna `empreendedor_id`) e a coluna JSONB `empreendedores.empreendimentos` (única representação usada hoje pela UI e por `GET /api/v2/empreendimentos`), sem sincronização nem vínculo oficial entre ambas. Sem unificação ou contrato explícito de chave/vínculo e sincronização, qualquer escrita de `empreendimento` via S2S permanece bloqueada (`OPERATION_BLOCKED`).
  - `registrar_documento` (sem DDL/migration versionada para `public.documentos_catalogo` neste repositório).
- **Bloqueadas nesta etapa até definição de fluxo específico:**
  - `desativar_cadastro`, `cancelar_ato_aplicado`, `transferir_titularidade`, `reverter_ato`.

### 4.3. Concorrência: Classificação de Relações, Escritores e Serialização Real

Como a exclusão controlada aplica **inativação lógica** (`UPDATE situacao`), chaves estrangeiras SQL tradicionais protegem apenas contra `DELETE` físico, não contra `UPDATE situacao = 'Inativo'`. Além disso, executar `SELECT ... FOR SHARE` apenas em linhas filhas já existentes não bloqueia novos `INSERT`s nem `UPDATE`s concorrentes.

| Tabela filha | Possui FK real para o cadastro mestre? | Escritores identificados no repositório | Mecanismo de proteção sob concorrência (`READ COMMITTED`) |
| :--- | :--- | :--- | :--- |
| `empreendedores` (`empreendimentos` JSONB) | **Não** (referências `barragemId`/`barragem_id` em array JSONB sem FK SQL) | `notificaDataService.saveRecord`, `s2s_executar_cadastro_novo`, `correlacao_leve`, escritores diretos na UI/SQL | Trigger `BEFORE INSERT OR UPDATE` (`trg_s2s_guard_parent_ref`) detecta inclusões, alterações ou reativações de referências ativas `barragemId`/`barragem_id`, adquire lock consultivo compartilhado `pg_advisory_xact_lock_shared('s2s_ref_guard:barragem:<id>')` em ordem determinística (sem `FOR SHARE` na tupla de `barragens`), lê `situacao` em novo statement e rejeita vínculo ativo para barragem inativa (`23514 REFERENCED_ENTITY_INACTIVE`). Quando a própria linha de `empreendedores` é inativada diretamente, adquire `pg_advisory_xact_lock('s2s_ref_guard:empreendedor:<id>')`, re-executa `s2s_verificar_vinculos_bloqueantes` e rejeita qualquer vínculo bloqueante ou item ativo em `empreendimentos` (`23514 BLOCKING_LINKS_EXIST`). |
| `barragens` | Sim (`empreendedor_id -> empreendedores(id) ON DELETE SET NULL`; `empreendimento_id -> empreendimentos(id) ON DELETE RESTRICT`) | `notificaDataService.saveRecord`, `aceitar_campo_sema`, `executar_conciliacao_assistida`, `s2s_executar_cadastro_novo`, `admin_decidir_solicitacao_s2s` | Trigger `BEFORE INSERT OR UPDATE` (`trg_s2s_guard_parent_ref`) adquire `pg_advisory_xact_lock_shared('s2s_ref_guard:empreendedor:<id>')` (sem `FOR SHARE` na tupla de `empreendedores`) e rejeita vínculo ativo para pai inativo (`REFERENCED_ENTITY_INACTIVE` / `409 TARGET_INACTIVE`); na inativação direta da barragem adquire `pg_advisory_xact_lock('s2s_ref_guard:barragem:<id>')`, re-executa `s2s_verificar_vinculos_bloqueantes` e rejeita vínculos ativos (`23514 BLOCKING_LINKS_EXIST`). |
| `rts` | Sim (referenciada por `responsaveis_tecnicos_barragens`, `documentos_catalogo` e `documento_vinculos`) | `notificaDataService.saveRecord`, `admin_decidir_solicitacao_s2s`, `UPDATE` direto | Trigger `BEFORE INSERT OR UPDATE` (`trg_s2s_guard_parent_ref`) em inativação direta adquire `pg_advisory_xact_lock('s2s_ref_guard:rt:<id>')`, re-executa `s2s_verificar_vinculos_bloqueantes` e rejeita vínculos ativos (`23514 BLOCKING_LINKS_EXIST`). |
| `empreendedor_barragem_titularidade` | Sim (`barragem_id -> barragens(id) ON DELETE CASCADE`; `empreendedor_id -> empreendedores(id) ON DELETE RESTRICT`) | `aceitar_campo_sema`, `aprovar_vinculo_titularidade`, `executar_conciliacao_assistida` | Trigger `trg_s2s_guard_parent_ref` adquire `pg_advisory_xact_lock_shared` em `barragem` -> `empreendedor` quando `vigente = true`. |
| `responsaveis_tecnicos_barragens` | **Não** (`rt_id` e `barragem_id` em `text` sem FK SQL) | `notificaDataService.saveRecord`, `executar_conciliacao_assistida` | Trigger `trg_s2s_guard_parent_ref` adquire `pg_advisory_xact_lock_shared` em `barragem` -> `rt` para vínculos não inativos. |
| `solicitacoes_vistoria` | **Não** (tabela opcional/externa sem FK SQL em `docs/sql/solicitacoes_vistoria.sql`) | `criar_solicitacao_vistoria`, `atualizar_solicitacao_vistoria` (`api/solicitacoesVistoria.ts`) | Trigger `trg_s2s_guard_parent_ref` anexado condicionalmente (`to_regclass`) adquire `pg_advisory_xact_lock_shared` em `barragem` -> `empreendedor` quando `status` não é `cancelada`/`cancelado`. |
| `documentos_catalogo` / `documento_vinculos` | **Não** (DDL externo sem FKs versionadas neste repositório) | Fluxos externos de Classifica / Notifica / Fiscaliza / conciliação de documentos | Trigger `trg_s2s_guard_parent_ref` anexado condicionalmente (`to_regclass`, lendo `to_jsonb(NEW)`) adquire `pg_advisory_xact_lock_shared` em `barragem` -> `empreendedor` -> `rt` quando não rejeitado/cancelado/inativo. |

**Protocolo de travamento e serialização (`READ COMMITTED`, sem `FOR SHARE` cruzado entre tuplas mestre):**
1. Como um `UPDATE` em `public.empreendedores` já adquire trava na tupla do empreendedor antes dos triggers `BEFORE UPDATE`, e um `UPDATE` em `public.barragens` já adquire trava na tupla da barragem antes dos triggers `BEFORE UPDATE`, **não** utilizamos `FOR SHARE` cruzado entre tuplas de `barragens` e `empreendedores` (o que inverteria a ordem das travas de linha e causaria deadlock `40P01`).
2. Em seu lugar, a serialização é feita por locks consultivos transacionais dedicados (`s2s_ref_guard:<entidade>:<id>`):
   - `admin_decidir_solicitacao_s2s` trava a solicitação (`FOR UPDATE`), adquire `pg_advisory_xact_lock('s2s_entidade:...')`, trava **apenas a linha alvo do cadastro mestre** (`FOR UPDATE`), e na inativação adquire a trava consultiva exclusiva `pg_advisory_xact_lock('s2s_ref_guard:<entidade>:<id>')` na mesma ordem (`tupla -> s2s_ref_guard`) usada pelos triggers `BEFORE UPDATE`, re-executando `s2s_verificar_vinculos_bloqueantes` em seguida.
   - Qualquer `UPDATE` direto em `barragens`, `empreendedores` ou `rts` que altere `situacao` de ativo para `'Inativo'`/`'Inativa'` também executa esse mesmo protocolo no trigger `trg_s2s_guard_parent_ref` (`pg_advisory_xact_lock('s2s_ref_guard:<entidade>:<id>')` seguido de `s2s_verificar_vinculos_bloqueantes`), rejeitando com `23514 BLOCKING_LINKS_EXIST` quando houver vínculos bloqueantes — impedindo contorno do fluxo controlado.
   - Todo escritor de vínculo/referência em tabela filha ou em `public.empreendedores.empreendimentos` (JSONB) adquire a trava consultiva compartilhada `pg_advisory_xact_lock_shared('s2s_ref_guard:<entidade>:<id>')` em ordem determinística (`barragem` por `id::text` -> `empreendedor` -> `rt`) e, em statement SQL subsequente (novo snapshot `READ COMMITTED`), verifica `situacao` sem `FOR SHARE`:
     - **Resultado serializado 1 (inativação vence primeiro):** se a inativação (controlada ou `UPDATE` direto) obtiver `pg_advisory_xact_lock('s2s_ref_guard:...')` primeiro, o escritor concorrente (inclusive `INSERT`/`UPDATE` em `empreendedores.empreendimentos`) bloqueia no `pg_advisory_xact_lock_shared`, lê `'Inativo'`/`'Inativa'` após o commit e aborta com `23514 REFERENCED_ENTITY_INACTIVE`.
     - **Resultado serializado 2 (vínculo/referência vence primeiro):** se o escritor obtiver `pg_advisory_xact_lock_shared('s2s_ref_guard:...')` primeiro (inclusive via inclusão, alteração ou reativação em `empreendedores.empreendimentos`), a inativação bloqueia em `pg_advisory_xact_lock` até o commit do escritor, re-executa `s2s_verificar_vinculos_bloqueantes` já enxergando o novo vínculo ativo e rejeita a inativação com `409 BLOCKING_LINKS_EXIST` (via RPC) ou `23514 BLOCKING_LINKS_EXIST` (via `UPDATE` direto).
   - **Atualizações concorrentes `UPDATE empreendedores (JSONB)` ↔ `UPDATE barragens (empreendedor_id)`:** como nenhuma das duas sessões adquire trava de tupla na tabela oposta (apenas locks consultivos compartilhados de inativação no registro mestre referenciado), ambas prosseguem sem inversão de locks e sem deadlock.
3. **Observação sobre tabelas externas:** para `solicitacoes_vistoria`, `documentos_catalogo` ou `documento_vinculos`, se ainda não existirem no PostgreSQL quando a migration `20261211` rodar (ou residirem em outro banco físico), é obrigatório anexar `trg_s2s_guard_parent_ref` executando `trg_s2s_proteger_vinculos_contra_inativacao()` após criar essas tabelas.

### 4.4. Matriz Oficial de Idempotência e Replay de `jti`

Todas as operações de escrita (`s2s_executar_cadastro_novo`, `s2s_criar_solicitacao_alteracao`, `s2s_criar_solicitacao_exclusao`, `s2s_cancelar_solicitacao_pendente`) e a autenticação S2S (`s2sAuth.ts`) seguem o mesmo contrato determinístico:

| Cenário | Comportamento na camada HTTP (`s2sAuth.ts`) | Comportamento transacional no PostgreSQL | Status HTTP & Código |
| :--- | :--- | :--- | :--- |
| **(a) Retry legítimo:** mesma `idempotencyKey` + mesma operação/hash com **novo `jti`** | `reservar_nonce_s2s` reserva e consome o novo `jti` (impedindo replay desse retry); segue para o RPC. | RPC adquire `s2s_jti` -> `s2s_idem`, encontra log `'sucesso'` com mesma `operacao` e mesmo `request_hash_sha256` e devolve `resultado_resumo` original sem nova mutação. | `200 OK` com `idempotentReplay: true` e os identificadores originais. |
| **(b) Colisão de chave:** mesma `idempotencyKey` + payload ou `operacao` divergente (com novo `jti`) | Novo `jti` é reservado em `integracao_s2s_nonces`; segue para o RPC. | RPC encontra log ativo/sucesso (ou solicitação existente) para `(sistema_origem, idempotency_key)` com `operacao` ou `request_hash_sha256` distintos e rejeita. | `409 Conflict` (`IDEMPOTENCY_CONFLICT`). |
| **(c) Replay de `jti`:** mesmo `jti` reutilizado (mesmo ou outro payload) | `reservar_nonce_s2s` (`INSERT ... ON CONFLICT DO NOTHING`) detecta reutilização antes de executar a operação. | Mesmo em chamada SQL direta sem `s2sAuth`, os RPCs verificam `integracao_s2s_operacoes_log` (`em_processamento`/`sucesso`) e `integracao_s2s_solicitacoes`, protegidos pelo índice único `uq_s2s_op_log_sistema_jti_sucesso`. | `409 Conflict` (`JTI_REPLAY`). |
| **(d) Chamadas concorrentes** (mesmo `jti` OU mesma `idempotencyKey` com `jti`s distintos) | Para mesmo `jti`, apenas 1 sessão reserva o nonce (`23505`/false -> `409 JTI_REPLAY`). Para `jti`s distintos, ambas chegam ao RPC. | Locks determinísticos `pg_advisory_xact_lock('s2s_jti:...')` -> `pg_advisory_xact_lock('s2s_idem:...')` serializam a segunda transação até o `COMMIT`/`ROLLBACK` da primeira; índices únicos (`uq_s2s_op_log_sistema_jti_sucesso`, `uq_s2s_solic_sistema_idempotency`) impedem duplicidade mesmo sob corrida. | 1ª vence (`201`/`202`/`200`); 2ª recebe `409 JTI_REPLAY` (mesmo `jti`), `200 idempotentReplay: true` (mesmo hash) ou `409 IDEMPOTENCY_CONFLICT` (hash/op divergente). |

---

## 5. Governança, Aprovação Administrativa e Restrições Vigentes

- **Gestão e análise exclusivas de Administrador ativo:** apenas usuário com papel ativo `Administrador` autenticado no Administra (`/api/v2/politicas` e `/api/v2/solicitacoes`, validadas novamente no banco por `public._validar_admin_ativo_s2s`) pode alterar políticas ou aprovar/rejeitar solicitações, mediante justificativa administrativa obrigatória (5 a 1000 caracteres). Na aprovação de exclusão controlada, os vínculos bloqueantes são revalidados ao vivo sob travas transacionais (`pg_advisory_xact_lock('s2s_ref_guard:<entidade>:<id>')` e `FOR UPDATE` na linha alvo, em conjunto com os locks consultivos compartilhados `s2s_ref_guard` nos gatilhos `trg_s2s_guard_parent_ref` sem `FOR SHARE` cruzado) antes da inativação; o mesmo bloqueio exclusivo `s2s_ref_guard` rejeita inativações diretas por `UPDATE` quando existirem vínculos bloqueantes (`23514 BLOCKING_LINKS_EXIST`).
- **Histórico completo e imutável do ciclo de vida:** toda criação (`CRIADA`), aprovação (`APROVADA`), rejeição (`REJEITADA`) e cancelamento (`CANCELADA`) grava evento append-only em `public.integracao_s2s_solicitacoes_historico`, com separação entre ator solicitante externo e Administrador decisor (inclusive em `public.historico_alteracoes_dados`). A tabela de histórico é protegida por FK `ON DELETE RESTRICT`, revogação de `UPDATE`/`DELETE`/`TRUNCATE` inclusive para `service_role` e gatilhos `BEFORE UPDATE OR DELETE` / `BEFORE TRUNCATE` (`IMMUTABLE_AUDIT_LOG`). Se `integracao_s2s_solicitacoes_historico` já existir antes da migration `20261211`, a Seção 0 valida integralmente colunas, tipos (`udt_name`), nulidade, `CHECK`s e FK `ON DELETE RESTRICT` (rejeitando `CASCADE`), abortando com `MIGRATION_COMPAT_ERROR` antes de qualquer alteração de schema.
- **Isolamento do navegador:** as tabelas `integracao_s2s_politicas`, `integracao_s2s_solicitacoes`, `integracao_s2s_solicitacoes_historico` e `integracao_s2s_operacoes_log` e as funções `SECURITY DEFINER` relacionadas têm acesso revogado para `PUBLIC`, `anon` e `authenticated`.
- **Desindexação preservada:** o domínio oficial e os deployments Preview mantêm `<meta name="robots" content="noindex, nofollow" />` em `index.html` e o cabeçalho `X-Robots-Tag: noindex, nofollow` em `vercel.json`.
- **Validação antes da aplicação em banco:** antes de aplicar a migration `20261211` em produção, validar em ambiente isolado (sem nunca executar em produção ou em staging compartilhado os testes com `COMMIT`):
  1. Ausência de políticas `ativo = true` para as 9 operações bloqueadas (incluindo as 4 de `empreendimento`) e compatibilidade de linhas e estrutura preexistente em `integracao_s2s_solicitacoes` e `integracao_s2s_solicitacoes_historico`;
  2. Schema efetivo das tabelas externas (`solicitacoes_vistoria`, `documentos_catalogo`, `documento_vinculos`), confirmação de que o trigger `trg_s2s_guard_parent_ref` foi anexado a todas as que existem no banco alvo, e compatibilidade de tipos (`uuid`/`text`);
  3. Ausência de duplicidades `(sistema_origem, jti)` ativas/bem-sucedidas em `integracao_s2s_operacoes_log` para criação do índice único `uq_s2s_op_log_sistema_jti_sucesso`;
  4. **Procedimento obrigatório de testes no PostgreSQL:**
     - Criar um **projeto Supabase descartável** dedicado (clone/réplica isolada do schema) e aplicar nele a migration `20261211_notifica_s2s_consultas_e_solicitacoes.sql`.
     - Executar `supabase/tests/20261211_pg_staging_contracts.sql` via `psql` (cada bloco termina em `ROLLBACK`, validando contratos, vínculos, `ON DELETE RESTRICT`, idempotência e inativação direta rejeitada com vínculos / permitida sem vínculos).
     - Executar `supabase/tests/20261211_pg_staging_concurrency.sh` **exclusivamente nesse projeto Supabase descartável**, definindo `DISPOSABLE_SUPABASE_CONFIRM=CONFIRMO_PROJETO_SUPABASE_DESCARTAVEL`. Ele executa `COMMIT`s reais entre sessões paralelas (incluindo os dois resultados serializados para `empreendedores.empreendimentos` JSONB via S2S nos cenários `5a`/`5b`, via `UPDATE` direto em `5e` e a corrida bidirecional `barragem ↔ empreendedor` sem deadlock no cenário `5c`), **não tenta apagar** linhas do histórico *append-only* (`integracao_s2s_solicitacoes_historico`, `historico_alteracoes_dados`), solicitações referenciadas (`integracao_s2s_solicitacoes`) nem os cadastros sintéticos criados durante o teste e **não desativa nem contorna triggers de imutabilidade**; apenas remove arquivos temporários locais, restaura exatamente políticas preexistentes (ou mantém `ativo = false` para políticas criadas pelo teste) e imprime `RUN_TAG`, IDs sintéticos e contagens remanescentes (`empreendedores`: 7; `barragens`: 6–7; `rts`: 2; vínculos: 2; `integracao_s2s_solicitacoes`: 6; `integracao_s2s_solicitacoes_historico`: 3–6; `integracao_s2s_operacoes_log`: 1–2; `historico_alteracoes_dados`: 2–25, conforme triggers `trg_hist_*`) identificáveis pelo prefixo `RUN_TAG` (`conc_...`).
     - Conferir os resultados e **eliminar (excluir) o projeto Supabase descartável após os testes**.

