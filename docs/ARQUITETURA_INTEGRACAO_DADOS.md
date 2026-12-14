# Arquitetura de Integração de Dados — Administra Barragens

Este documento registra a arquitetura acordada de governança cadastral e integração entre o **Administra** e os sistemas **Classifica**, **Notifica** e **Fiscaliza** no âmbito da Coordenadoria de Segurança de Barragens (CSB / SURH / SEMA-MT).

> **Escopo desta entrega:** documentação arquitetural de referência e especificação do contrato S2S v2 versionado neste repositório. As migrations incrementais `supabase/migrations/20261127_s2s_v2_fix_cadastro_novo_entidade_origens.sql` e `supabase/migrations/20261211_notifica_s2s_consultas_e_solicitacoes.sql` estão preparadas no repositório para revisão e execução controlada — **não** devem ser presumidas como aplicadas em produção enquanto não executadas explicitamente no ambiente alvo.

---

## 1. Fonte Oficial e Única (Master Data)

O **Administra** é a **fonte oficial e única** de cadastros mestres para as quatro entidades centrais:

1. **Empreendedores** (`empreendedores`)
2. **Empreendimentos** (unidades/propriedades rurais ou urbanas persistidas em `empreendedores.empreendimentos` e associadas às barragens pelo identificador oficial do empreendedor/barragem)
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
   - Lista empreendimentos oficiais derivados de `empreendedores.empreendimentos` com `empreendedorId`, CAR, município/UF, identificação sanitizada do empreendedor titular e ID oficial da barragem vinculada (`barragemId` persistido).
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
   - `propor_alteracao_empreendimento_vinculado` (exige `entidadePaiId` do empreendedor titular e `registroId` do empreendimento no array persistido `empreendedores.empreendimentos`)
   - Criam solicitação `Pendente` em `public.integracao_s2s_solicitacoes` e **nunca** aplicam alteração direta no cadastro mestre.
3. **Proposta de exclusão / inativação controlada (`proposta_aprovacao` obrigatório):**
   - `propor_exclusao_empreendedor`, `propor_exclusao_empreendimento`, `propor_exclusao_barragem`, `propor_exclusao_rt`
   - Verificam vínculos bloqueantes no servidor (`public.s2s_verificar_vinculos_bloqueantes`) sobre relacionamentos oficiais persistidos (`barragens`, `empreendedores.empreendimentos`, `responsaveis_tecnicos_barragens`, `empreendedor_barragem_titularidade`, `solicitacoes_vistoria`, `documentos_catalogo` e `documento_vinculos`). Tabelas externas sem DDL versionado neste repositório (`solicitacoes_vistoria`, `documentos_catalogo`, `documento_vinculos`) são verificadas defensivamente em runtime (`to_regclass` + `information_schema.columns`) e dependem de conferência prévia do schema real do banco alvo.
   - Se houver qualquer vínculo bloqueante, rejeitam a criação da solicitação com `409 BLOCKING_LINKS_EXIST` e retornam o resumo sanitizado dos vínculos. Declarações do cliente tentando atestar ausência de vínculos são rejeitadas.
   - Após aprovação administrativa explícita (executada sob travas de entidade/titularidade, `FOR UPDATE` no cadastro alvo e `FOR SHARE` nas relações oficiais), aplicam **inativação lógica controlada** (`situacao = 'Inativo'`/`'Inativa'`), preservando registros, IDs oficiais, vínculos históricos e trilha de auditoria (nunca remoção física silenciosa).
4. **Cancelamento de solicitação ainda pendente (`execucao_direta` restrita):** `cancelar_solicitacao_pendente`, permitido apenas ao mesmo sistema de origem e ao solicitante autenticado (ou delegados explícitos na política), com proteção transacional contra replay de `jti` e concorrência de `idempotencyKey`, registrando transição `CANCELADA` no histórico.

### 4.2. Operações Bloqueadas por Padrão

- **Bloqueadas por lacuna de contrato no repositório (`ativo = false` por constraint e bloqueio no backend):**
  - `cadastrar_empreendimento` e `propor_alteracao_empreendimento` (sem tabela `public.empreendimentos` autônoma; alterações de empreendimentos já vinculados ao empreendedor devem usar `propor_alteracao_empreendimento_vinculado`).
  - `registrar_documento` (sem DDL/migration versionada para `public.documentos_catalogo` neste repositório).
- **Bloqueadas nesta etapa até definição de fluxo específico:**
  - `desativar_cadastro`, `cancelar_ato_aplicado`, `transferir_titularidade`, `reverter_ato`.

---

## 5. Governança, Aprovação Administrativa e Restrições Vigentes

- **Gestão e análise exclusivas de Administrador ativo:** apenas usuário com papel ativo `Administrador` autenticado no Administra (`/api/v2/politicas` e `/api/v2/solicitacoes`, validadas novamente no banco por `public._validar_admin_ativo_s2s`) pode alterar políticas ou aprovar/rejeitar solicitações, mediante justificativa administrativa obrigatória (5 a 1000 caracteres). Na aprovação de exclusão controlada, os vínculos bloqueantes são revalidados ao vivo sob travas transacionais (`pg_advisory_xact_lock`, `FOR UPDATE` e `FOR SHARE`) antes da inativação.
- **Histórico completo e imutável do ciclo de vida:** toda criação (`CRIADA`), aprovação (`APROVADA`), rejeição (`REJEITADA`) e cancelamento (`CANCELADA`) grava evento append-only em `public.integracao_s2s_solicitacoes_historico`, com separação entre ator solicitante externo e Administrador decisor (inclusive em `public.historico_alteracoes_dados`). A tabela de histórico é protegida por FK `ON DELETE RESTRICT`, revogação de `UPDATE`/`DELETE`/`TRUNCATE` inclusive para `service_role` e gatilhos `BEFORE UPDATE OR DELETE` / `BEFORE TRUNCATE` (`IMMUTABLE_AUDIT_LOG`).
- **Isolamento do navegador:** as tabelas `integracao_s2s_politicas`, `integracao_s2s_solicitacoes`, `integracao_s2s_solicitacoes_historico` e `integracao_s2s_operacoes_log` e as funções `SECURITY DEFINER` relacionadas têm acesso revogado para `PUBLIC`, `anon` e `authenticated`.
- **Desindexação preservada:** o domínio oficial e os deployments Preview mantêm `<meta name="robots" content="noindex, nofollow" />` em `index.html` e o cabeçalho `X-Robots-Tag: noindex, nofollow` em `vercel.json`.
- **Validação antes da aplicação em banco:** antes de aplicar a migration `20261211` em produção, validar em ambiente de homologação/staging o schema efetivo das tabelas legadas sem DDL versionado (`empreendedores`, `barragens`, `solicitacoes_vistoria`, `documentos_catalogo`, `documento_vinculos`), ausência de duplicidades de `(sistema_origem, jti)` ou `id` em JSONB, além de testes transacionais de concorrência, imutabilidade e rollback.

