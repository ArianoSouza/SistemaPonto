# Guia de Implantação — Local (LAN) → Nuvem (HTTPS)

Este projeto segue os princípios **12-Factor App**: a API é 100% *stateless*, todas as configurações vêm de variáveis de ambiente (`.env`) e toda a stack roda via Docker.

---

## 1. Execução Local (Desenvolvimento)
```powershell
docker compose up -d --build
```
- **Aplicação Web:** `http://localhost:3000`
- **API Swagger (apenas `DEBUG=true`):** `http://localhost:8000/api/docs`
- **MinIO Console:** `http://localhost:9001`

---

## 2. Acesso na Rede Local (LAN) com HTTPS Obrigatório
Navegadores (Chrome/Safari/Android/iOS) exigem **HTTPS (Secure Context)** para liberar **GPS (`Geolocation`)** e **Câmera (`getUserMedia`)** em dispositivos que acessam por IP ou domínio.

### Opção A — Caddy Interno na LAN (100% Offline)
1. Descubra o IPv4 local do servidor (`ipconfig` no Windows / `hostname -I` no Linux).
2. No `.env`, configure:
   ```env
   CADDY_DOMAIN=192.168.1.50
   COOKIE_SECURE=true
   CORS_ORIGINS=https://192.168.1.50
   ```
3. Suba a stack com o profile `proxy` (Caddy TLS nas portas 80/443):
   ```powershell
   docker compose --profile proxy up -d
   ```
4. Libere as portas `80` e `443` no Firewall do servidor.
5. Para evitar aviso de certificado autoassinado nos tablets/celulares da empresa, exporte a CA raiz do Caddy (`docker compose exec caddy cat /data/caddy/pki/authorities/local/root.crt`) e instale como certificado confiável nos dispositivos.

### Opção B — Cloudflare Tunnel (HTTPS Válido Sem Abrir Portas no Roteador)
Ideal para acesso simultâneo na LAN e por administradores externos:
1. Crie um túnel gratuito no Cloudflare Zero Trust apontando o hostname (ex.: `ponto.suaempresa.com.br`) para `http://ponto-frontend:80` (ou `http://localhost:3000`).
2. Ajuste no `.env`:
   ```env
   APP_ENV=production
   DEBUG=false
   COOKIE_SECURE=true
   CORS_ORIGINS=https://ponto.suaempresa.com.br
   JWT_SECRET_KEY=<chave-aleatoria-min-64-caracteres>
   ```
3. Reinicie: `docker compose up -d --force-recreate backend frontend`.

---

## 3. Migração para a Nuvem (VPS, AWS, GCP ou Azure)
Nenhuma linha de código precisa ser alterada. Apenas ajuste o `.env` de produção:
1. **Hardening obrigatório (validado no startup em `APP_ENV=production`):**
   - `APP_ENV=production`
   - `DEBUG=false` (desativa `/api/docs` e `/api/redoc`)
   - `COOKIE_SECURE=true`
   - `JWT_SECRET_KEY` gerada com alta entropia (`openssl rand -hex 64`)
   - Troque `SEED_MASTER_PASSWORD` e `POSTGRES_PASSWORD`
2. **Banco de Dados Gerenciado:** aponte `DATABASE_URL` para PostgreSQL 16+ com extensões `vector` e `pgcrypto` habilitadas (ex.: AWS RDS, Cloud SQL, Supabase ou Neon). As migrações Alembic rodam automaticamente em `python -m app.start`.
3. **Armazenamento de Evidências (S3 / R2):** aponte `S3_ENDPOINT_URL`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` e `S3_BUCKET_NAME` para AWS S3 ou Cloudflare R2 e desative o container local `minio`.
4. **Sincronização de Relógio (NTP):** mantenha `chrony` ou `systemd-timesyncd` sincronizado com `a.st1.ntp.br` / `pool.ntp.br` no host/VM.
5. **HTTPS Automático em Domínio Real:** em VPS com domínio público, remova `tls internal` de [docker/caddy/Caddyfile](docker/caddy/Caddyfile) e defina `CADDY_DOMAIN=ponto.suaempresa.com.br` — o Caddy emitirá e renovará certificados Let's Encrypt automaticamente.
