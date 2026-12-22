# CONTEXT.md — Sistema de Controle de Ponto e Gestão de Jornadas

## 1. Visão Geral do Projeto
Aplicação web multi-tenant ("Organizações") para registro de ponto eletrônico de funcionários com validação biométrica facial (principal) ou PIN individual (secundário), captura obrigatória de geolocalização e carimbo de data/hora sincronizado no fuso horário oficial de Brasília (`America/Sao_Paulo`).

O sistema fornece um **Dashboard em Tempo Real** para administradores acompanharem jornadas ativas, atrasos, saldo de banco de horas e projeções financeiras (horas extras a pagar ou descontos previstos).

A aplicação deve operar inicialmente em **servidor local (on-premise via Docker)**, mas seguir princípios *12-Factor App* para migração transparente para a nuvem (VPS, AWS, GCP ou Azure) sem reescrita de código.

---

## 2. Stack Tecnológica e Arquitetura

### 2.1 Stack Definida
- **Frontend:** React + TypeScript + Vite + Tailwind CSS + TanStack Query (cache/sync) + Zustand (estado leve).
  - Câmera & Detecção Facial/Liveness leve no cliente: `getUserMedia` + `@mediapipe/tasks-vision` (Face Landmarker para detectar rosto centralizado e prova de vida ativa).
- **Backend:** Python 3.12+ + FastAPI (async) + Pydantic v2 + SQLAlchemy 2.0 (async) + Alembic (migrações).
  - Tempo Real: Server-Sent Events (SSE) ou WebSockets nativos do FastAPI para atualizar o Dashboard dos administradores a cada batida de ponto.
  - Biometria (Provedor Padrão): `insightface` (ONNX Runtime CPU) isolado atrás de uma interface (`BiometricProvider`) para permitir troca futura para AWS Rekognition/Azure sem alterar regras de negócio.
- **Banco de Dados:** PostgreSQL 16+ com extensão `pgvector` (para busca vetorial rápida de *embeddings* faciais) e `pgcrypto`.
- **Armazenamento de Evidências (Fotos de auditoria opcional):** Abstração compatível com S3 (`MinIO` no servidor local → `AWS S3` / `Cloudflare R2` na nuvem).
- **Infraestrutura & Deploy:** Docker + Docker Compose + Proxy Reverso (Caddy ou Nginx com TLS/HTTPS obrigatório).

### 2.2 Preparação Local → Nuvem (Regras Obrigatórias)
1. **API Stateless:** Nenhuma sessão ou arquivo temporário pode depender de estado em disco local do container da API.
2. **Configuração 100% via `.env`:** Credenciais de banco, chaves JWT, `TIMEZONE=America/Sao_Paulo`, provedor biométrico e endpoint S3 devem vir de variáveis de ambiente validadas via `pydantic-settings`.
3. **HTTPS Obrigatório:** Câmera e Geolocation API exigem *Secure Context*. Documentar setup com Caddy/Cloudflare Tunnel para acesso na LAN e acesso externo seguro pelos administradores.

---

## 3. Multi-Tenancy e Controle de Acesso (RBAC)

Todo dado operacional pertence a uma **Organização (`organization_id`)**. Todas as queries de banco (exceto rotas exclusivas do `ADM_MASTER`) devem filtrar obrigatoriamente pelo `organization_id` extraído do token JWT autenticado (nunca confiado via payload do cliente).

### Perfis de Usuário (`role`)
1. **`ADM_MASTER` (Superadministrador do Sistema)**
   - Gerencia organizações (criar, suspender, configurar limites).
   - Acesso a métricas técnicas, saúde do banco de dados, logs de auditoria globais, feature flags e configurações globais do sistema.
   - Pode criar/gerenciar `ADM` de qualquer organização e realizar suporte técnico auditado.
2. **`ADM` (Administrador da Organização)**
   - Visualiza o Dashboard em tempo real apenas da sua organização.
   - Cadastra, edita e desativa funcionários (`FUNCIONARIO`), define PINs, cadastra/recadastra biometria facial e configura jornadas individuais e dados salariais/valor-hora.
   - Revisa inconsistências, registra justificativas/abonos e aplica ajustes manuais auditados (sem apagar o registro original).
   - Exporta relatórios de ponto, banco de horas e previsão financeira (CSV/PDF).
3. **`FUNCIONARIO` (Colaborador)**
   - Registra o próprio ponto (via Reconhecimento Facial ou PIN).
   - Visualiza exclusivamente seus próprios registros históricos, espelho de ponto diário/mensal, saldo de banco de horas e resumo pessoal.
   - Não tem permissão para editar ou excluir batidas.

---

## 4. Regras de Negócio Principais

### 4.1 Fluxo de Registro de Ponto ("Bater Ponto")
Cada jornada diária possui 4 tipos de marcação ordenados:
1. `ENTRADA` — Horário de entrada
2. `SAIDA_INTERVALO` — Horário de saída para intervalo
3. `RETORNO_INTERVALO` — Horário de retorno do intervalo
4. `SAIDA` — Horário de saída

**Validações obrigatórias no backend:**
- **Relógio Autoritativo:** O timestamp oficial é SEMPRE gerado no servidor em UTC (sincronizado via NTP, ex.: `pool.ntp.br`), salvo em `TIMESTAMPTZ` no PostgreSQL e convertido para `America/Sao_Paulo` na camada de regra de negócio/exibição. O horário enviado pelo dispositivo cliente é ignorado para cálculo (pode ser logado apenas para detecção de divergência/fraude).
- **Sequência Lógica e Anti-Duplicidade:** Impedir batidas duplicadas do mesmo tipo em janela curta (ex.: cooldown de 2 minutos) e sugerir/validar a próxima marcação esperada no dia (permitindo tratamento de exceção/virada de turno noturno).
- **Geolocalização Obrigatória:** Capturar `latitude`, `longitude` e `accuracy_meters` do dispositivo no momento da batida.
  - Se a organização configurar *Geofencing* (coordenada base + raio em metros), calcular distância via fórmula de Haversine no backend e sinalizar `is_within_geofence` (permitindo configurar se bloqueia ou apenas gera alerta no dashboard).
  - Registrar também IP de origem e User-Agent/fingerprint do dispositivo.

### 4.2 Métodos de Autenticação na Batida de Ponto
Implementar suporte a **Modo Individual (celular/PC logado)** e **Modo Totem/Quiosque (dispositivo compartilhado da organização)**:
1. **Reconhecimento Facial (Principal):**
   - Frontend executa detecção facial + prova de vida leve (ex.: piscar os olhos ou leve giro de cabeça) antes de capturar o frame.
   - Backend recebe a imagem, extrai o *embedding* via `BiometricProvider`, compara contra os vetores ativos da organização (ou do usuário logado) usando distância de cosseno com threshold configurável (ex.: `>= 0.65` para ArcFace) e registra `confidence_score`.
   - Em caso de falha após 3 tentativas, oferecer fallback para PIN (se habilitado pela organização).
2. **PIN Padronizado (Secundário):**
   - PIN numérico padronizado (ex.: 6 dígitos) único/associado à matrícula ou CPF/identificador do funcionário dentro da organização.
   - Armazenado exclusivamente como hash seguro (Argon2id).
   - Sujeito a *rate limiting* estrito (bloqueio temporário após 5 tentativas incorretas + alerta de auditoria).

### 4.3 Jornadas Individuais, Banco de Horas e Cálculo Financeiro
Cada funcionário possui configuração própria (editável por `ADM` e `ADM_MASTER`), **versionada por data de vigência** (`effective_from`, `effective_to`) para que alterações futuras não distorçam cálculos passados:
- Horários esperados por dia da semana (segunda a domingo): entrada, início/fim de intervalo, saída e carga horária diária prevista.
- **Tolerância legal configurável:** Padrão CLT Art. 58 §1º (tolerância de 5 minutos por marcação, máximo de 10 minutos diários antes de computar extra ou atraso).
- **Parâmetros Financeiros por Funcionário:**
  - `salary_type`: `MONTHLY` (salário mensal + divisor mensal padrão ex.: 220h) ou `HOURLY` (valor-hora direto).
  - `overtime_rate_weekday`: percentual adicional padrão (ex.: `50%` = multiplicador `1.5`).
  - `overtime_rate_weekend_holiday`: percentual domingos/feriados (ex.: `100%` = multiplicador `2.0`).
  - `time_bank_enabled`: booleano (define se o excedente vai para Banco de Horas ou direto para Hora Extra financeira, ou regime misto com teto).

**Motor de Cálculo (`CalculationService`):**
- Trabalhar internamente com **minutos inteiros** para tempo e **`DECIMAL(12, 2)` / `Decimal` do Python** para valores monetários (nunca usar `float` para dinheiro).
- Calcular diariamente e acumular no período:
  - Horas trabalhadas líquidas = `(SAIDA_INTERVALO - ENTRADA) + (SAIDA - RETORNO_INTERVALO)`.
  - Saldo diário = `Horas trabalhadas líquidas - Carga prevista do dia` (aplicando regra de tolerância).
  - Saldo acumulado do Banco de Horas (crédito/débito).
  - Previsão financeira:
    - **Valor previsto a pagar:** horas extras × valor-hora × multiplicador correspondente.
    - **Valor previsto a descontar:** atrasos/faltas não abonadas × valor-hora (sinalizando estimativa de impacto se aplicável).

### 4.4 Dashboard em Tempo Real (Admin)
Interface limpa, visualmente direta e atualizada em tempo real via SSE/WebSocket:
- **Cards de Resumo (KPIs):** Total trabalhando agora, em intervalo, expediente encerrado, atrasados/ausentes, total de horas extras previstas (h e R$) e descontos previstos (h e R$) no mês corrente.
- **Monitor ao Vivo (Tabela/Grid):** Lista de funcionários com status visual por cor (`Em expediente`, `Em intervalo`, `Encerrado`, `Atrasado`, `Ausente`), horários das 4 marcações do dia, badge do método usado (Facial/PIN), indicador de geolocalização (dentro/fora do raio + link para mapa) e saldo do banco de horas.
- **Filtros rápidos:** Por funcionário, período, status e alertas de inconsistência (ex.: esqueceu de bater saída).

---

## 5. Modelagem de Dados (PostgreSQL)

Seguir princípios de integridade relacional, multi-tenancy explícito e **imutabilidade de registros originais de ponto**.

### Entidades Principais
1. **`organizations`**
   - `id (UUID PK)`, `name`, `cnpj_or_doc (UNIQUE)`, `timezone (DEFAULT 'America/Sao_Paulo')`, `geofence_lat`, `geofence_lng`, `geofence_radius_meters`, `geofence_enforce (BOOL)`, `allow_pin_fallback (BOOL)`, `is_active`, `created_at`, `updated_at`.
2. **`users`**
   - `id (UUID PK)`, `organization_id (UUID FK -> organizations, NULL apenas para ADM_MASTER)`, `full_name`, `email (UNIQUE)`, `employee_code` (matrícula), `password_hash`, `pin_hash`, `role (ENUM: ADM_MASTER, ADM, FUNCIONARIO)`, `biometric_consent_at (TIMESTAMPTZ)`, `is_active`, `created_at`, `updated_at`.
3. **`face_embeddings`**
   - `id (UUID PK)`, `organization_id (UUID FK)`, `user_id (UUID FK -> users)`, `embedding (VECTOR(512))`, `model_version (VARCHAR)`, `is_active`, `created_at`.
   - Índice HNSW ou IVFFlat em `embedding` para busca por cosseno filtrada por `organization_id`.
4. **`work_schedules`** (Versionada)
   - `id (UUID PK)`, `organization_id (UUID FK)`, `user_id (UUID FK -> users)`, `effective_from (DATE)`, `effective_to (DATE NULL)`, `tolerance_minutes_per_punch (INT DEFAULT 5)`, `tolerance_minutes_daily (INT DEFAULT 10)`, `salary_type (ENUM)`, `base_salary_or_rate (NUMERIC(12,2))`, `monthly_hours_divisor (INT DEFAULT 220)`, `overtime_multiplier_weekday (NUMERIC(4,2) DEFAULT 1.50)`, `overtime_multiplier_holiday (NUMERIC(4,2) DEFAULT 2.00)`, `time_bank_enabled (BOOL)`.
5. **`work_schedule_days`**
   - `id (UUID PK)`, `work_schedule_id (UUID FK)`, `day_of_week (0=Dom..6=Sab)`, `is_workday (BOOL)`, `expected_entry (TIME)`, `expected_break_start (TIME)`, `expected_break_end (TIME)`, `expected_exit (TIME)`, `expected_work_minutes (INT)`.
6. **`time_entries`** (**APPEND-ONLY / IMUTÁVEL**)
   - `id (UUID PK)`, `nsr (BIGINT)` (Número Sequencial de Registro por organização), `organization_id (UUID FK)`, `user_id (UUID FK)`, `work_date (DATE)` (data de referência no fuso de Brasília), `entry_type (ENUM: ENTRADA, SAIDA_INTERVALO, RETORNO_INTERVALO, SAIDA)`, `recorded_at_utc (TIMESTAMPTZ NOT NULL)`, `client_reported_at (TIMESTAMPTZ)`, `auth_method (ENUM: FACIAL, PIN)`, `facial_confidence (NUMERIC(5,4))`, `latitude (NUMERIC(10,7))`, `longitude (NUMERIC(10,7))`, `geo_accuracy_meters (NUMERIC(8,2))`, `is_within_geofence (BOOL)`, `ip_address (INET)`, `device_fingerprint (TEXT)`, `evidence_photo_key (TEXT NULL)`, `previous_hash (CHAR(64))`, `record_hash (CHAR(64))` (SHA-256 encadeado para garantia de integridade).
7. **`time_entry_adjustments`** (Correções sem destruir o original)
   - `id (UUID PK)`, `organization_id (UUID FK)`, `original_entry_id (UUID FK NULL)`, `user_id (UUID FK)`, `work_date (DATE)`, `entry_type (ENUM)`, `adjusted_timestamp_utc (TIMESTAMPTZ)`, `action (ENUM: ADD_MISSING, OVERRIDE_TIME, DISREGARD)`, `reason (TEXT NOT NULL)`, `approved_by_user_id (UUID FK)`, `created_at (TIMESTAMPTZ)`.
8. **`daily_summaries`** (Cache/snapshot materializado de cálculos)
   - `id (UUID PK)`, `organization_id (UUID FK)`, `user_id (UUID FK)`, `work_date (DATE)`, `worked_minutes`, `expected_minutes`, `balance_minutes`, `overtime_50_minutes`, `overtime_100_minutes`, `late_minutes`, `estimated_pay_amount (NUMERIC(12,2))`, `estimated_deduction_amount (NUMERIC(12,2))`, `status (ENUM: COMPLETE, INCOMPLETE, ABSENT, DAY_OFF, JUSTIFIED)`, `recalculated_at`.
9. **`audit_logs`**
   - `id (UUID PK)`, `organization_id (UUID FK NULL)`, `actor_user_id (UUID FK)`, `action (VARCHAR)`, `entity_type (VARCHAR)`, `entity_id (UUID)`, `old_values (JSONB)`, `new_values (JSONB)`, `ip_address (INET)`, `created_at (TIMESTAMPTZ)`.

---

## 6. Requisitos de Segurança e Conformidade

1. **Autenticação & Sessão:**
   - Access Token JWT curto (15 min) + Refresh Token rotativo em cookie `HttpOnly`, `Secure`, `SameSite=Lax`.
   - Senhas e PINs criptografados com **Argon2id** (`pwdlib` / `argon2-cffi`).
2. **Isolamento Multi-Tenant:**
   - Dependência central do FastAPI (`get_current_tenant_context`) injeta `organization_id` e `role` em todas as rotas protegidas; testes automatizados devem validar que um `ADM` da Org A nunca lê nem altera dados da Org B (IDOR prevention).
3. **Imutabilidade e Rastreabilidade:**
   - Nunca executar `DELETE` ou `UPDATE` de horário na tabela `time_entries`.
   - Cada `time_entry` gera um `record_hash = SHA256(previous_hash + organization_id + user_id + entry_type + recorded_at_utc + lat + lng)`. Isso permite auditar se houve manipulação direta no banco de dados.
4. **Proteção de Dados Biométricos (LGPD):**
   - Biometria facial é dado pessoal sensível: exigir aceite de termo (`biometric_consent_at`) antes do cadastro facial.
   - Armazenar preferencialmente apenas os **vetores matemáticos (*embeddings*)** e não manter fotos cruas de cadastro permanentemente (a menos que a organização ative explicitamente auditoria fotográfica com política de retenção/expiração automática).
   - Criptografia em trânsito (TLS 1.3) e em repouso (volume criptografado / criptografia de banco na nuvem).
5. **Anti-Fraude & Hardening de API:**
   - *Rate limiting* (ex.: `slowapi` / Redis ou memória local) especialmente em `/auth/login` e `/punches/pin`.
   - CORS restrito às origens configuradas em `.env`.
   - Headers de segurança (`CSP`, `X-Frame-Options: DENY`, `Strict-Transport-Security`).
   - Proteção contra *SQL Injection* (ORM parametrizado) e validação estrita de payload (Pydantic v2).

---

## 7. Estrutura de Diretórios Sugerida

```text
ponto-system/
├── docker-compose.yml            # Postgres (pgvector), FastAPI, React/Nginx, MinIO, Caddy
├── .env.example                  # Todas as variáveis documentadas
├── CONTEXT.md                    # Este documento
├── backend/
│   ├── alembic/                  # Migrações versionadas
│   ├── app/
│   │   ├── core/                 # config.py, security.py, timezone.py, rate_limit.py
│   │   ├── db/                   # session.py, base.py
│   │   ├── models/               # SQLAlchemy models
│   │   ├── schemas/              # Pydantic v2 DTOs
│   │   ├── api/v1/               # routers (auth, orgs, users, schedules, punches, dashboard, admin_master)
│   │   ├── services/
│   │   │   ├── punch_service.py      # Regras de batida, geofence, hash encadeado
│   │   │   ├── calculation_service.py # Banco de horas + cálculos financeiros (Decimal)
│   │   │   ├── realtime_service.py   # SSE/WebSocket broadcaster por organization_id
│   │   │   └── biometrics/
│   │   │       ├── base.py           # Interface BiometricProvider
│   │   │       ├── insightface_provider.py
│   │   │       └── cloud_provider.py # Stub pronto para AWS/Azure
│   │   └── main.py
│   └── tests/                    # Testes unitários (cálculos CLT/fuso) e integração (RBAC/tenant)
└── frontend/
    ├── src/
    │   ├── api/                  # Client HTTP + interceptors JWT
    │   ├── features/
    │   │   ├── auth/
    │   │   ├── punch/            # Tela de ponto (Câmera + Liveness + GPS + Fallback PIN)
    │   │   ├── dashboard/        # Monitor em tempo real + KPIs + cálculos
    │   │   ├── employees/        # CRUD funcionários, jornadas e biometria
    │   │   └── master/           # Painel ADM_MASTER (organizações e auditoria)
    │   └── components/
```

---

## 8. Diretrizes de Implementação para o Agente

Ao construir este projeto, siga esta ordem incremental de entregas e nunca pule validações de segurança:

1. **Fase 1 — Fundação & Banco:** Configurar Docker Compose (`pgvector/pgvector:pg16`), FastAPI, Alembic, modelos iniciais, seed do primeiro `ADM_MASTER` e autenticação JWT + RBAC + isolamento de tenant.
2. **Fase 2 — Cadastros & Jornadas:** CRUD de Organizações, Usuários (com PIN hasheado em Argon2id) e `work_schedules` versionadas por dia da semana.
3. **Fase 3 — Motor de Ponto (PIN + GPS + Brasília):** Endpoint de batida com validação de sequência das 4 marcações, hora oficial do servidor em `America/Sao_Paulo`, validação Haversine de geofence e hash SHA-256 encadeado.
4. **Fase 4 — Biometria Facial:** Implementar `BiometricProvider` (InsightFace + `pgvector`), fluxo de cadastro de rosto (captura de 3 ângulos com aceite LGPD) e fluxo de batida facial com prova de vida no frontend.
5. **Fase 5 — Cálculos & Dashboard em Tempo Real:** Implementar `CalculationService` (com cobertura de testes unitários cobrindo tolerâncias, horas extras 50%/100%, atrasos e virada de mês) + SSE/WebSocket para atualização ao vivo no painel do `ADM`.
6. **Fase 6 — Ajustes Auditados & Hardening:** Fluxo de justificativa/ajuste manual (`time_entry_adjustments`), trilha de auditoria (`audit_logs`), exportação de espelho de ponto e verificação final de HTTPS/env para deploy em nuvem.

### Regras de Código para o Agente
- **Nunca** usar `float` para valores financeiros (usar `Decimal` no Python e `NUMERIC(12,2)` no Postgres).
- **Nunca** confiar no relógio do navegador/celular para registrar o ponto.
- **Nunca** sobrescrever registros na tabela `time_entries`.
- Sempre escrever testes unitários para o `CalculationService` e testes de autorização garantindo isolamento entre organizações.