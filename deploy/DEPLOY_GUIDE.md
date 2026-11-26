# Guida Deploy Produzione — Azure for Students (Backend) + Cloudflare Pages (Frontend)

Architettura a **$0/mese** per uso hobby / amici:
- **Frontend (`frontend/`)** → **Cloudflare Pages** (CDN globale, HTTPS automatico, banda illimitata, $0/mese).
- **Backend (`backend/`)** → **Azure VM `Standard_B2ats_v2`** (750 ore/mese gratis per 12 mesi con Azure for Students, 2 vCPU, 1 GiB RAM + 2 GB swap) + **Caddy** (HTTPS automatico + WebSocket `/ws`).

---

## Cartelle e file da spostare / usare

| Cartella / File | Dove va | Note |
|---|---|---|
| `backend/` | **VM Azure** | Contiene `src/`, `package.json`, `package-lock.json`, `tsconfig.json`, `.env.example`, `ecosystem.config.cjs`. **NON copiare** `node_modules/`, `dist/`, `.cache/`, `.env` (si generano sulla VM). |
| `deploy/` | **VM Azure** | Contiene `setup-azure-vm.sh` e `Caddyfile`. |
| `frontend/` | **Cloudflare Pages** | Collegato direttamente dal tuo repository GitHub/GitLab. Include già `public/_redirects` e `public/_headers`. |

---

## Parte 1 — Creare la VM su Azure for Students

1. Vai su [portal.azure.com](https://portal.azure.com/) → **Virtual machines** → **Create** → **Azure virtual machine**.
2. Imposta:
   - **Subscription**: `Azure for Students`
   - **Resource group**: creane uno nuovo (es. `livetracking-rg`)
   - **Virtual machine name**: `livetracking-vm`
   - **Region**: `Italy North` (Milano) oppure `West Europe` (se `B2ats v2` non ha disponibilità in Italy North).
   - **Security type**: **Standard** *(importante! Se lasci "Trusted Launch", le taglie free `B2ats v2` spesso non compaiono)*.
   - **Image**: `Ubuntu Server 24.04 LTS - x64 Gen2`
   - **Size**: **`Standard_B2ats_v2`** (2 vCPU, 1 GiB RAM — 750h/mese free student) oppure `Standard_B2ts_v2`.
   - **Authentication type**: `SSH public key` (scarica il file `.pem` quando richiesto).
   - **Inbound ports**: seleziona **SSH (22)**, **HTTP (80)** e **HTTPS (443)**.
3. Nel tab **Disks**:
   - **OS disk type**: `Standard SSD` o `Standard HDD` 30 GB (basta e avanza, costa pochissimo sui $100 di credito).
4. Clicca **Review + create** → **Create**.
5. *(Se non avevi spuntato 80/443)*: apri la VM → **Networking** → **Network settings** → **Create port rule** → **Inbound port rule** per porte `80` e `443` (TCP, Allow).
6. Copia il **Public IP address** della VM (es. `20.x.x.x`).

---

## Parte 2 — Dominio / Sottodominio per il Backend (HTTPS + WebSocket)

Per avere HTTPS (`https://...`) e WebSocket sicuro (`wss://...`, obbligatorio da Cloudflare Pages HTTPS) ti serve un hostname puntato all'IP pubblico della VM:

- **Opzione A (hai già un dominio su Cloudflare)**:
  1. Vai su Cloudflare DNS → aggiungi record `A`:
     - Name: `api` (quindi `api.tuodominio.it`)
     - IPv4 address: `<IP pubblico VM Azure>`
     - Proxy status: **DNS only** (nuvoletta grigia) al primo avvio per far emettere il certificato a Caddy, poi puoi attivare **Proxied** (nuvoletta arancione) impostando SSL/TLS su **Full (Strict)**.
- **Opzione B (zero spesa, senza comprare dominio)**:
  1. Crea un sottodominio gratuito su [duckdns.org](https://www.duckdns.org/) (es. `livetracking-tom.duckdns.org`) e inserisci l'IP pubblico della VM Azure.

---

## Parte 3 — Deploy del Backend sulla VM Azure

Collegati in SSH alla VM:
```bash
chmod 400 ~/Downloads/livetracking-vm_key.pem
ssh -i ~/Downloads/livetracking-vm_key.pem azureuser@<IP_PUBBLICO_VM>
```

Clona il repository sulla VM (oppure carica `backend/` + `deploy/` con `scp`):
```bash
git clone <URL_TUO_REPO_GIT> ~/LiveTracking
cd ~/LiveTracking
git checkout feat/cache-dedup-and-ui-improvements   # o main dopo il merge
chmod +x deploy/setup-azure-vm.sh
sudo ./deploy/setup-azure-vm.sh api.tuodominio.it https://tuosito.pages.dev
```

*(Sostituisci `api.tuodominio.it` col tuo dominio/DuckDNS e `https://tuosito.pages.dev` con l'URL del tuo progetto Cloudflare Pages).*

### Verifica Backend
```bash
curl https://api.tuodominio.it/health
pm2 status
pm2 logs livetracking-backend --lines 30
```
Se vuoi aggiungere API key opzionali (es. OpenSky, AISStream, Windy), modifica `~/LiveTracking/backend/.env` e riavvia:
```bash
nano ~/LiveTracking/backend/.env
pm2 restart livetracking-backend --update-env
```

---

## Parte 4 — Deploy del Frontend su Cloudflare Pages ($0/mese)

1. Vai su [dash.cloudflare.com](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Seleziona il tuo repository `LiveTracking`.
3. Configura il build:
   - **Production branch**: `main` (o `feat/cache-dedup-and-ui-improvements`)
   - **Framework preset**: `Vite`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Root directory (advanced)**: **`frontend`** *(fondamentale perché è un monorepo!)*
4. Aggiungi le **Environment variables (Production)**:
   - `VITE_API_URL` = `https://api.tuodominio.it`
   - `VITE_WS_URL` = `wss://api.tuodominio.it/ws`
   - `NODE_VERSION` = `22` *(o `24`)*
5. Clicca **Save and Deploy**.
6. Appena Cloudflare ti assegna l'URL (es. `https://livetracking-abc.pages.dev`), verifica che `CORS_ORIGIN` nel `backend/.env` sulla VM coincida esattamente con quell'URL (puoi separare più domini con virgola, es. `https://livetracking-abc.pages.dev,https://tuodominio.it`), poi fai `pm2 restart livetracking-backend --update-env`.

---

## Parte 5 — Comandi utili in produzione

- **Aggiornare il backend dopo un `git push`**:
  ```bash
  cd ~/LiveTracking && git pull && cd backend && npm ci && npm run build && pm2 restart livetracking-backend --update-env
  ```
- **Monitorare RAM/CPU/Disco sulla VM**:
  ```bash
  free -h
  df -h
  du -sh ~/LiveTracking/backend/.cache
  pm2 monit
  ```
- **Migrazione futura su Google Cloud (`europe-west8` Milano)**:
  Lo stesso identico script `deploy/setup-azure-vm.sh` funziona senza modifiche anche su una VM Ubuntu 24.04 LTS di Google Cloud (`e2-micro` o `e2-small`)!
