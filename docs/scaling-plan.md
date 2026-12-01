# Scaling plan for MyTrophyService

- **Status:** draft. Not started.
- **Written:** 2026-11-27, against the code on `develop` (after P4).
- **Pre-go-live plan:** added 2026-11-28 (section 4).
- **First measured sizes:** added 2026-11-28 (4.3), from the largest project so far (Bangkok 21K, hexagon 200 mm).
- **Deployment target:** one VM with Docker Compose for go-live (section 4). Each phase lists options that work on Docker Compose, Kubernetes or managed containers.

## 1. Goal

- Give each service its own resources. For example, model-service runs on a bigger machine than project-service.
- Run more than one instance of the heavy services (model-service, terrain-service) when load grows.
- Keep product behavior the same, unless a phase says it needs a product decision.

## 2. Current state

### 2.1 Services

| Service | Load profile | State held in process memory | Storage it touches |
|---|---|---|---|
| api-gateway | Light. HTTP, upload, download streaming. | `ModelsGatewayService.running`: one generation per project at a time (double-click safe). | Writes `gpx/`. Reads `models/` for downloads. Removes `models/<id>` when saving the record fails. |
| project-service | Light. JSON reads and writes, GPX parsing. | `RunSerialized` write chains (`json-file-io.ts`): per collection file, per project update (`project:<id>`), per route export (`route:<gpxFileId>`). | Reads and writes `db/*.json`. Reads `gpx/`. Writes `routes/`. |
| terrain-service | Network bound (tile downloads), some CPU (PNG decode, resample). | `TileSourceService.inFlight`: shares one download per tile. | Reads and writes `tile-cache/` and `grids/`. |
| model-service | CPU and memory heavy (manifold-3d WASM). | manifold-3d WASM module, loaded once per process. | Reads `grids/` and `routes/`. Writes `models/`. |

### 2.2 Facts that matter for scaling

- Each service is its own process with its own build output (`dist/apps/<app>/...`).
- The gateway finds each service through `<KEY>_SERVICE_HOST` and `<KEY>_SERVICE_PORT` (`GetTcpEndpoint`).
- The same two variables also set the address the service listens on (`StartTcpService`). Default host is `127.0.0.1`.
- Messages carry only ids and paths. Grids, routes and meshes go through `storage/`.
- All writes to `storage/` and `db/` are atomic (temp file + rename).
- Grid ids come from the grid layout, so two builds of the same area write the same file. The tile cache and the grid cache are safe to build twice.
- Data access already goes through `Repository<T>` with DI tokens, so PostgreSQL needs new repository classes and a new provider binding only.
- Model generation blocks the model-service event loop for the whole mesh work: a few seconds for a small area, about 50 s for a dense city at 200 mm (4.3). Health pings to model-service can time out during it (see `apps/model-service/CLAUDE.md`).
- The gateway sends one generation as one synchronous HTTP request with a 300 s deadline for all steps (120 s until 2026-11-28, when the Bangkok project timed out).

## 3. Blockers

### B1. One local `storage/` folder

Every service reads and writes the same folder on the same disk. If model-service moves to another machine, it cannot read the grid that terrain-service wrote. The gateway also needs `gpx/` (upload) and `models/` (download).

### B2. project-service can run only one instance

`RunSerialized` is an in-memory lock. Two instances would both read `db/projects.json`, change it, and write it back. One of the two writes is lost.

### B3. TCP is point to point

- The gateway has one `ClientProxy` per service, with one host and port (`apps/api-gateway/src/app.module.ts`).
- The Nest TCP client keeps one long-lived socket.
- A layer-4 load balancer in front of several instances spreads connections, not requests. One gateway has one connection, so all its requests go to one instance.

### B4. Node runs JavaScript on one thread

- One model-service process uses about one CPU core for generation.
- A bigger machine with more cores does not make one process faster.
- While one generation runs, the next request to that process waits.
- `--max-old-space-size` limits only the V8 heap. WASM memory and typed arrays (mesh buffers) live outside it. Memory limits must be set on the process or container, and checked with RSS.

### B5. Listen address and network security

- A service on its own machine must listen on a non-loopback address, but today the listen host and the gateway's connect host are the same variable name. Each process reads its own `.env`, so it works, but it is easy to get wrong.
- The Nest TCP transport has no authentication and no TLS. A service that listens on a non-loopback address must be reachable only from a private network.

### B6. Gateway state is per instance

`ModelsGatewayService.running` works only inside one gateway process. With two gateways, a double click can start two generations for the same project.

## 4. Pre-go-live plan

The minimum setup for go-live. It uses parts of the phases in section 5. The rest of section 5 stays for growth after go-live.

Items marked "Decided" in 4.1 are decided. Everything else in this section is the proposed design and needs review.

### 4.1 Decisions

| Topic | Choice | Status |
|---|---|---|
| Frontend | Vercel, with its Git integration (a preview per pull request, production from `main`). | Decided |
| Backend host | One VM, every service in Docker Compose. | Decided |
| Staging | A second, small VM for the backend. Vercel previews call it. | Decided |
| VM provider | AWS EC2 in `ap-southeast-1` (Singapore), the same region as the Neon database. | Proposed |
| Target load | Size for 10 generations at the same time. 4 run at once; the others wait in the queue. | Decided |
| Over 10 jobs | A new job still goes to the end of the queue. No `429`. | Decided |
| Queue | BullMQ with Redis. Redis runs in Docker on the VM. | Decided |
| Database | Neon (PostgreSQL). | Decided |
| Storage | Cloudflare R2. | Decided |
| API gateway | Traefik. | Decided |
| CI/CD | GitHub Actions. | Proposed |
| Config | AWS SSM Parameter Store, changed in the AWS console, with no SSH (4.10). | Proposed |
| Server logs | Grafana Cloud Free (4.11). | Proposed |
| Overpass | The public instance at the start (4.13). | Decided |
| Budget | No budget yet. Choose the lowest cost that passes the go-live gate (4.19). | Decided |
| Statistics | Own tables in Neon, kept at least 2 years, with Grafana dashboards (4.17). | Proposed |
| Users and login | Google or Facebook login, an optional password, JWT. From the shop and admin plan (4.18). | Decided |
| Payment methods | PromptPay QR and credit card. The gateway and the sales channel are not chosen yet (4.18). | Decided |
| File cleanup | A daily job removes files older than 15 days (replaced models: 3 days, `MODEL_HISTORY_RETENTION_DAYS`, 2026-12-01). The current files of each project stay. | Decided |

**Why the backend is not on Vercel:** Vercel Functions cannot run TCP services or long-running workers, and they limit request and response bodies to 4.5 MB. The GPX upload allows 20 MB and the landmark STL upload 30 MB.

**Why not Kong:** the free edition stopped at 3.9, and 3.9 reached end of life in January 2026 ([Kong blog](https://www.konghq.com/blog/product-releases/kong-gateway-enterprise-3-9-eol)). From 3.10 on, Kong Gateway needs an Enterprise license (price on request). Traefik is free (MIT) and covers what go-live needs: TLS, routing, rate limits and load balancing.

### 4.2 Target layout

```
Browser
  ├── Vercel: shop and admin apps (Next.js)
  └── HTTPS ── Cloudflare (DNS, proxy)
                  │
VM (Docker Compose, one private network)
  traefik :443 ── api-gateway ──TCP── project-service ── Neon (PostgreSQL)
                      │        ──TCP── terrain-service ── Overpass, tiles, WorldCover
                      │        ──TCP── user-service ── Neon; Google and Facebook login
                      │        ──TCP── order-service ── Neon; payment gateway
                      │
                    redis (BullMQ)
                      │
                  generation-worker ──TCP── project-service, terrain-service,
                                            model-service (4 worker threads)

Every service ── Cloudflare R2 (gpx, grids, routes, layers, models)
Local disk: tile-cache only
alloy (log shipper) ── Grafana Cloud Logs
.env ── written from AWS SSM Parameter Store
```

- user-service and order-service come with the shop and admin plan (4.18).
- Only Traefik publishes a port (443). The other containers are reachable only on the private network (B5).
- The AWS security group allows 443 only from the Cloudflare IP ranges. No SSH port is open: admin access and deploys go through AWS Systems Manager (Session Manager, Run Command).
- Cloudflare SSL mode is "Full (strict)", with a Cloudflare origin certificate in Traefik.

### 4.3 VM size and cost

**Measured on 2026-11-28** (dev machine: AMD Ryzen AI 7 350, 8 cores / 16 threads, up to 5.0 GHz, 31 GB RAM). One generation at a time, model-service code run in one process:

| Project | Mesh work | CPU | Peak RSS | Triangles | Files |
|---|---|---|---|---|---|
| Chiang Mai moat loop, 200 mm, city blocks (D6) | 29 s | 1 core | 1.4 GB | 652k | — |
| Bangkok 21K: hexagon 200 mm, 9.6 km, city blocks, roads with minor roads, 2 landmark models (pipeline 19) | 51 s | 54 s, 1 core | 2.6 GB | 1.63M | 3MF 19.8 MB, ZIP 35.8 MB, model folder 134 MB |
| The same on pipeline 20 (wider smoothing in flat areas) | 52 s | 1 core | about 2.3 GB | 1.37M | 3MF 16.4 MB, ZIP 28.9 MB, model folder 114 MB |

- Other steps of the Bangkok project: the Overpass answer is 16.5 MB (the first download can take up to the 60 s budget, then it is cached for 30 days); the building layer takes 7.8 s in terrain-service (peak RSS 0.45 GB); the road and waterway layers 0.3 s together.
- Longest mesh steps (Bangkok, pipeline 19): assemble 19 s, holes and checks 6.4 s, water and road caps 6.2 s, level strips 5.8 s, buildings 4.7 s, mesh export 3.7 s, file writes 3.0 s.
- Earlier the same day the same machine ran about 1.8× slower (power or thermal state). The 300 s gateway deadline covers that plus a first Overpass download.
- The triangle cap is 2M (pipeline 20; over 1.5M the model is made with a notice). Peak RSS grows with the triangles: plan about 3 GB per generation, up to about 3.5 GB at the cap (estimate from 2.6 GB at 1.63M).

**Sizing (proposed, from the numbers above):**
- 4 generations at once need about 4 × 3–3.5 GB = 12–14 GB in model-service. manifold-3d's WASM memory grows and is never given back, so each of the 4 worker threads keeps its peak after one large job: count it as held, not as a short peak.
- The gateway, project-service, terrain-service (0.5 GB or more while it builds a layer), Redis, Traefik, Alloy and the OS need about 2–3 GB more.
- That is over the 12 GB limit set for 16 GB, so start with **8 vCPU and 32 GB RAM**:
  - `m7a.2xlarge` (AMD EPYC 4th gen, up to 3.7 GHz; each vCPU is a full core, so the 4 generations get 4 real cores). Check that it is offered in `ap-southeast-1`.
  - Otherwise `m7i.2xlarge` (Intel Xeon 4th gen, 3.2 GHz all-core; 8 vCPU are 4 cores with 2 threads each).
- EC2 cores run at a lower clock than the dev machine (5.0 GHz), so expect about 60–90 s of mesh work for the Bangkok project there (estimate). Phase 0 measures it on the chosen type.
- Use an instance type with full-time CPU. Do not use burstable types (`t3`, `t4g`, Lightsail). A generation keeps one core busy for about a minute, so the CPU credits run out and the VM slows down.
- Phase 0 still measures 4 generations at the same time (peak RSS of the whole model-service process). If it stays under about 12 GB, 16 GB (`c7a.2xlarge` / `c7i.2xlarge`) is enough after all.
- Disk: 50 GB gp3. Only the OS, the Docker images, the Redis data, the tile cache and temp files are local. Generated files go to R2.
- R2 size: on the dev machine, 178 models take 4.7 GB (about 27 MB each). A dense city at 200 mm is about 115 MB (Bangkok). With the cleanup job (4.8), R2 holds the newest model of each project plus 15 days of other models.
- The 3D preview downloads the part STLs: about 70 MB for the Bangkok project. R2 has no egress fee, but it is slow on a mobile connection.

**Cost (no budget yet, so the lowest cost that passes the go-live gate):**
- The VM is the largest cost. Start on-demand. After Phase 0 and a month of real load, buy a 1-year Compute Savings Plan for the size that holds.
- Staging: a small burstable instance (for example `t3.large`) is fine there. Stop it when nobody tests.
- Before ordering, compare with a cheaper provider, for example Hetzner Singapore dedicated vCPU (CCX). That choice gives up SSM (4.10) and the same-region link to Neon.
- Free tiers used (check the current terms before go-live):
  - Neon Free plan (4.6)
  - Cloudflare R2: 10 GB-month of storage and the first million operations a month, no egress fee
  - Grafana Cloud Free (4.11)
  - SSM Parameter Store standard parameters (4.10)
  - GitHub Actions minutes of the GitHub plan
  - Traefik, Redis and BullMQ are free software

### 4.4 Queue and asynchronous generation

Phase 7, with BullMQ as the job queue. For model generation it replaces Phase 4.

**Why:** under load a generation can wait for minutes. An HTTP request cannot stay open that long: Cloudflare closes a proxied request after 100 s (error 524).

**API:**
- `POST /api/projects/:id/models` adds a job and returns `202` with the job state (`queued`). It does not wait for the model.
- One job per project at a time. The job id comes from the project id, so a double click adds no second job. This replaces the `running` map of the gateway (B6).
- The queue has no cap. A job over the 10 of the sizing target goes to the end of the queue and waits longer.
- With users (shop plan phase 3), a job carries the `userId` of the project owner.
- Fairness: each job of a user that already waits lowers the priority of that user's next job (BullMQ priority), so one user cannot fill the queue. No job is refused.
- Priority: jobs of paid orders and of the admin workshop get a higher priority.
- Who may generate without login follows shop plan question 8. Without login, the Traefik rate limit per IP is the only limit.
- `GET /api/projects/:id/models/progress` reads the job:
  - `queued`, with the place in the queue
  - `running`, with the checklist rows as today
  - `done`, with the model id
  - `failed`, with the error code and message (the same codes as today)
- The frontend polls the progress endpoint until `done` or `failed`, then reloads the model list. The checklist gets a "waiting in the queue" state (new wording keys).

**Worker:**
- New app `apps/generation-worker`. It runs the BullMQ worker with concurrency 4, and the orchestration that `ModelsGatewayService.RunGeneration` runs today. It writes the checklist rows into the job with `job.updateProgress`.
- The gateway only adds and reads jobs. A gateway deploy does not stop a running generation.
- model-service runs the mesh work in a pool of 4 `worker_threads` (Phase 5 Option A). Its main thread stays free, so health pings and `model.inspectLandmark` answer during generation.
- Deadline per job: 300 s, counted from the job start, not from the request. 4 running jobs can wait behind each other at Overpass (one request at a time, 30–45 s each). Tune the deadline after Phase 0.
- Retries: see 4.12. A job that waits for an outside service that is down uses no retry (4.15).
- Shutdown: on deploy, the worker stops taking jobs and waits for the running ones (`stop_grace_period: 300s` in Compose).

**Redis:**
- `appendonly yes`, so jobs survive a restart.
- `maxmemory-policy noeviction`, which BullMQ needs.
- Data on a Docker volume. No published port.

**terrain-service stays one instance.** The Overpass rule (one request at a time, `OverpassClientService.queue`) and the Wikidata rule live in its process memory. A second instance would break the fair-use limit.

### 4.5 Storage on Cloudflare R2

Phase 2 Option B.
- `ObjectStorageService` talks to R2 through its S3 API. The keys stay the same relative POSIX paths, for example `models/<id>/model.3mf`.
- `tile-cache/` stays on the local disk. It is only a cache.
- Downloads and preview files: the API checks the access token (`Authorization` header) and the model record, then answers JSON `{ url, expiresAt }` with a signed R2 URL that expires after 5 minutes. It does not redirect: a plain link cannot send the header. The frontend then opens the URL. The signed URL sets `Content-Disposition`, so the download name stays `ModelDownloadName`. R2 has no egress fee, and the file does not pass through the VM.
  - `GET /api/models/:id/files/:fileName` gives one URL. `GET /api/models/:id/files` gives the URLs of every file the caller may get, so the preview needs one call.
  - The API takes only the `Authorization` header. The only cookie is the refresh token, limited to the refresh route.
- R2 bucket CORS: `GET` and `HEAD` from the shop and admin origins of that environment, so the preview can `fetch` the STL parts. A download opens the URL directly and needs no CORS.
- Who gets the signed URL: the owner of the project, and for a sold file only after payment (shop plan problem 2). Admins get every file. The preview files follow shop plan question 13: the full parts, or a lighter preview mesh that cannot be printed.
- The bucket is private, with the location hint Asia-Pacific.
- The R2 API token is limited to this bucket. It is kept in the VM `.env`.

### 4.6 Database on Neon

Phase 3.
- Neon project in `aws-ap-southeast-1`, the same region as the VM.
- The services use the pooled connection string.
- Start on the Free plan, to keep the cost at zero. It always scales to zero after 5 minutes without queries, so the first request after a quiet time is slower.
- Move to the Launch plan (usage-based) when the Free limits run out (at the time of writing: 100 CU-hours a month and 1 GB of storage per project), or when the cold start hurts. Launch can turn scale to zero off.
- Staging uses a Neon branch of the same project.
- Driver or ORM: one choice for every service. The shop plan recommends `prisma`; `pg` with plain SQL is the other choice (4.20).
- Each service owns its tables:
  - project-service: projects, GPX files, models, filaments, landmark models, wordings, banners, statistics
  - user-service: users and their linked logins
  - order-service: packages, prices, promo codes, points, orders, payments, the print queue
- The deploy job runs the database migrations before the new containers start (4.9).
- Seed merge: wordings keep `ON CONFLICT DO NOTHING`. Filaments today replace a stored entry with the same id on every start. Once admins edit filaments (shop plan phase 5), the seed must stop replacing them, or their changes are lost at the next start.
- One-time import from `db/*.json`.
- BullMQ job data lives in Redis. Model records live in Neon.
- The restore window (point-in-time restore) depends on the Neon plan.
- **Spec (2026-11-30):** `docs/database-spec.md` holds the tables, the naming rules, the R2 folders and keys, and the order of the data move. It chose `pg` with plain SQL migrations (question 9 of 4.22) and names the statistics tables of 4.17 with the `logs_` prefix.

### 4.7 API gateway: Traefik

- Traefik routes `api.<domain>` to api-gateway. The routes come from Docker labels.
- Rate limit per client IP, read from `CF-Connecting-IP` (Cloudflare sends the real client IP there). Stricter limits on `POST /api/projects/:id/models` and on the uploads.
- Request body limit 35 MB (the STL upload allows 30 MB).
- Later: more api-gateway instances behind the same router (Phase 6), or more VMs.
- `CORS_ORIGIN` lists the shop and admin origins (4.9).
- `/api/admin/*` checks the admin role in the JWT (shop plan). Traefik adds a stricter rate limit on it and on the login routes.
- The payment webhook route is outside the client rate limit. order-service checks its signature (4.18).

### 4.8 File cleanup job

- **Built 2026-12-01, models in history only:** project-service `ModelCleanupService` with a timer (until BullMQ comes), 1 minute after the start and daily at 03:00 Asia/Bangkok. A replaced model stays `MODEL_HISTORY_RETENTION_DAYS` in `Model/History/` (3 days; the user changed it from 15), then its files are deleted and it becomes `expired`. Dry run until `MODEL_CLEANUP_DRY_RUN=false`. Generation never reads `Model/History/`, so it does not pause the queue. Details: `docs/database-spec.md` 3.5. Orphan files and the caches are not cleaned yet.
- A BullMQ repeatable job, every day at 03:00 Asia/Bangkok, run by generation-worker.
- It pauses the generation queue and waits until no generation runs, then cleans, then resumes the queue. So it never removes a file that a running generation reads.
- **Never removed:**
  - The newest `ready` model of each project, with all its files.
  - The GPX file and the route file of each project.
  - `landmark-models/` and `bases/`.
  - The statistics tables in Neon (4.17).
  - The models that belong to an order, once sales exist (4.17).
- **Removed when older than 15 days** (by the last write time: R2 `LastModified` or the file mtime):
  - The other models of a project. The files are removed, and the record stays with a new status `expired`. The UI shows that the files expired and offers to generate again. A download of an expired model gets `410` with the code `MODEL_EXPIRED`.
  - Model folders and GPX files that no record points to (a failed save or upload).
  - Caches: `grids/`, `buildings/osm`, `buildings/layers`, `buildings/nearby`, `roads/`, `waterways/`, and the local `tile-cache/`. `BUILDINGS_CACHE_DAYS` goes from 30 to 15, so the cache rule and the cleanup match.
- **Account deletion (PDPA):** when a user deletes the account, their projects, GPX files and models are removed at once, not after 15 days. Their orders stay for accounting, with the personal data removed.
- The first runs are dry runs: they log what they would remove, and the bytes. Removal is turned on after a review.
- Every run logs the counts and the bytes freed.

### 4.9 CI/CD and staging

**Environments:**

| Environment | Backend | Frontend | Deploy |
|---|---|---|---|
| Staging | Small VM (4.3). Neon branch `staging`, R2 bucket `mytrophy-staging`, payment gateway in test mode. | Shop and admin from `develop`, on staging subdomains | Automatic on push to `develop` |
| Production | The VM of 4.3. Neon main branch, R2 bucket `mytrophy-production`. | Shop and admin from `main` | On push to `main`, after a manual approval |

**Backend pipeline (GitHub Actions in this repository):**
1. `ci.yml`, on every pull request and push: `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`.
2. `deploy.yml`, on push to `develop` (staging) and to `main` (production):
   1. Build one Docker image with all apps. Each Compose service starts its own `dist/apps/<app>/apps/<app>/src/main.js`.
   2. Tag the image with the commit SHA and push it to Amazon ECR. An ECR lifecycle rule keeps the last 10 images.
   3. Production only: wait for a required reviewer in the GitHub environment `production`.
   4. Send an SSM Run Command to the VM: write `.env` from Parameter Store (4.10), set `IMAGE_TAG`, run `docker compose pull`, run the database migrations, then `docker compose up -d`.
   5. Check `GET /api/health` for up to 2 minutes. If it fails, deploy the previous tag again.
3. `apply-config.yml`, run by hand: write `.env` from Parameter Store again and restart the services (4.10).
4. GitHub Actions signs in to AWS with OIDC. No AWS keys are stored in GitHub.

**Why ECR and not GHCR:** the free GitHub plan includes only 500 MB of private package storage, which holds few images. ECR costs a few cents a month for the kept images, and the VM pulls them with its IAM role.

**Frontend:** two Vercel projects from the `MyTrophy` monorepo of the shop plan, one per app (`apps/shop`, `apps/admin`), each with its own root directory. Set `NEXT_PUBLIC_API_URL` per environment.

**Login cookie and CORS:** the shop plan proposes a refresh token in an httpOnly cookie (its question 7). Browsers block or limit cookies across sites, so the frontends and the API should share one domain, for example `shop.<domain>`, `admin.<domain>` and `api.<domain>`.
- `CORS_ORIGIN` becomes a list: the shop and admin origins of each environment, with credentials allowed. Today it holds one origin.
- Staging gets its own subdomains: Vercel binds a domain to the `develop` branch.
- Previews of single pull requests on `*.vercel.app` cannot keep the login cookie. Test login on the staging subdomains.

### 4.10 Config without SSH

- Every value of `.env` lives in AWS SSM Parameter Store, under `/mytrophy/<environment>/<KEY>`. Secrets (the Neon URL, the R2 keys) are `SecureString`.
- Standard parameters have no charge.
- To change a value: edit it in the AWS console, then run `apply-config.yml` in GitHub Actions (or the same SSM Run Command from the AWS console).
- The services read env only at start (`ConfigModule`), so a change applies after a restart of the containers. generation-worker first waits for its running jobs (`stop_grace_period`).
- Parameter Store keeps a version history of each value, so a wrong change can be rolled back.
- The VM reads Parameter Store with its IAM role. No AWS keys on the VM.

### 4.11 Server logs and alerts

- Every service writes JSON log lines: Nest `ConsoleLogger` with `json: true` (built in, no package). Each line of a generation carries `jobId` and `projectId`.
- Grafana Alloy runs as a container on the VM. It reads the Docker logs and sends them to Grafana Cloud Logs.
- Grafana Cloud Free (at the time of writing): 50 GB of logs a month, kept 14 days. Check the usage after the first month.
- Alerts (Grafana alerting, to email or a chat channel):
  - `GET /api/health` fails (uptime check).
  - The circuit of an outside service opens, or stays open for more than 10 minutes (4.14).
  - More than 10 jobs wait in the queue.
  - A job fails after its last retry.
  - The cleanup job fails.
  - The VM disk is more than 80 % full.
- Docker log rotation stays on the VM as a local copy (4.16).

### 4.12 Retries of failed jobs

- **Automatic:** BullMQ `attempts: 3` with exponential backoff (30 s, then 2 minutes), for errors from outside services (`*_UNAVAILABLE`, timeouts).
- **Worker crash:** when a worker dies in a job (crash, out of memory), BullMQ marks the job as stalled and runs it again. This uses an attempt.
- **No retry** for errors from the input (`TOO_MANY_COLORS`, `INVALID_PAYLOAD`, `NOT_FOUND`): the job fails at once (BullMQ `UnrecoverableError`).
- **An outside service that is down** uses no attempt. The job waits in the queue instead (4.15).
- **By the user:** a failed job shows the error and a "Try again" button. The button sends the same `POST /api/projects/:id/models`, which adds a new job.
- **By an admin:** failed jobs are kept 7 days. `POST /api/admin/jobs/:id/retry` runs one again. It is behind the admin login of the shop plan (until that exists, Traefik basic auth). A job dashboard (Bull Board) is an option and needs package approval.
- Every retry is logged with its reason.

### 4.13 Outside services: limits

Checked on 2026-11-28. The limits can change; check them again before go-live.

| Source | Used for | Published limits | Our use |
|---|---|---|---|
| Overpass API (`overpass-api.de`) | Buildings, roads, waterways, nearby buildings | About 10,000 requests and 1 GB a day. A few slots per IP at the same time (the count is in `/api/status`). A request waits up to 15 s for a slot. `429` when over the rate, `504` when a query runs out of time or memory (default 180 s, 512 MiB). | At most one request per generation, plus the map layer and the landmark picker. One at a time, 1 s apart. Cached. |
| Wikidata API (Wikimedia) | Landmark fame, place search | Per minute: 200 with a compliant User-Agent, 10 without one. At most 3 requests at the same time. `429` with `Retry-After`; without it, wait at least 5 s or back off. The limits are new in 2026. | 50 ids per request, at most 1000 ids (20 requests) per layer. One at a time. Sitelinks cached; place search not cached. |
| AWS Terrain Tiles (`elevation-tiles-prod`, us-east-1) | Elevation | No published limit. AWS pays the transfer (Open Data Sponsorship Program). | At most 64 tiles per grid, 6 at the same time. Cached on the local disk. |
| ESA WorldCover (`esa-worldcover`, eu-central-1) | Land cover | No published limit. Public, no AWS account needed. | Range reads, 4 at the same time. Cached per block. |
| OpenFreeMap | Map tiles in the browser | No limit on views or requests. The public instance runs on donations. | Called by the browser, not by the backend. Not part of the guard (4.14). |

**Outside services from the shop plan:** Google and Facebook login, the payment gateway, and an email service if the shop plan needs one (its questions 1 and 4). Check their limits when they are chosen, and put them behind the guard (4.14).

**Findings to fix before go-live:**
- **Overpass policy:** the usage page lists "setting up an app for more than just OSM mappers and relying on the public instances as backend" as problematic use. It says only an own instance serves such an app. The start stays on the public instance (decided). Plan an own or paid Overpass instance when the daily count nears the limit, or when the public instance blocks us.
- **User-Agent:** Wikimedia gives 200 requests a minute only to a User-Agent with contact information (a URL or an email). Today it is `MyTrophy-POC/0.1 (OSM landmark ranking)` with no contact, so it can count as unidentified (10 a minute) or be blocked. Use the product site URL and a team email (not a personal one) when the domain exists. Use the same User-Agent for Overpass, the tiles and WorldCover (today `MyTrophy-POC`).

### 4.14 Outside service guard

One guard in `libs/common`. Every outside call goes through it. Today all of them are in terrain-service; with the shop plan, user-service (login) and order-service (payment) use it too. Own code, no new package.

**Settings per source** (env, kept in Parameter Store):

| Setting | Overpass | Wikidata | Terrain tiles | WorldCover |
|---|---|---|---|---|
| Calls at the same time | 1 | 1 | 6 | 4 |
| Rate | 1 start per second | 60 a minute | none | none |
| Daily budget | 8,000 (80 % of 10,000) | none | none | none |
| Open the circuit after | 3 failures in a row | 5 failures in a row | 5 failures in a row | 5 failures in a row |
| Open time | 60 s, doubled after each failed trial, at most 10 minutes | same | same | same |

**Rate and concurrency:** a call over the limit waits in the guard's in-process queue, in order. This wait is short (seconds).

**Circuit breaker:** three states: closed, open and half-open.
- A failure is a timeout, a network error, a `5xx` or a `429`.
- A `429` with `Retry-After` opens the circuit for at least that time.
- While the circuit is open, calls fail at once with the source's code (`BUILDINGS_UNAVAILABLE` and so on) and `details: { source, retryAfterMs }`. No request reaches the source.
- After the open time, the circuit is half-open: one trial call. A success closes the circuit. A failure opens it again, for a longer time.

**Daily budget used up:** the same as an open circuit, until 00:00 UTC.

**Stale cache first:** when a source fails or its circuit is open, a cached answer is used, even when it is stale. Overpass does this today.

**Status:** terrain-service answers `terrain.externalStatus` with the state of each source. The gateway serves it at `GET /api/status` (4.15). Every state change is logged (4.11).

**State:** terrain-service stays one instance (4.4), so the guard state lives in its memory. With more instances later, move the counters to Redis.

**Login and payment calls:** a person waits for the answer, so they are never queued. While the circuit is open they fail at once with a notice (4.15).

### 4.15 When an outside service is down

The system never shuts down as a whole. Each feature works as long as it does not need the source that is down.

| Feature | Needs | When the source is down |
|---|---|---|
| Projects, upload, settings, model list, downloads | Neon, R2 | Works |
| Map view | OpenFreeMap (browser) | The map tiles are missing. The rest of the page works. |
| Building layer on the map | Overpass, or its cache | A notice on the map. Cached areas still show. |
| Landmark ranking | Wikidata | Ranked by tags, with a notice (as today). The generation goes on. |
| Landmark place search | Wikidata | An error notice in the search box. |
| Login with Google or Facebook | Google, Facebook | A notice. Users who set a password can still log in with it. |
| Checkout | Payment gateway | Checkout shows a notice and stays closed. Existing orders and downloads work. A webhook that could not arrive comes again (the gateway retries), and the daily comparison catches the rest (4.18). |
| Generation | Overpass (every model, for the waterways), terrain tiles, WorldCover. Not when the area is cached. | The job waits in the queue (below). |

**A job that needs a source that is down:**
1. terrain-service answers with the source's `*_UNAVAILABLE` code and `retryAfterMs` (open circuit).
2. generation-worker puts the job back in the queue, delayed by `retryAfterMs` (BullMQ `moveToDelayed`). This uses no attempt. Other jobs whose data is cached go on.
3. The job state is `waitingForService`, with the names of the sources. The frontend shows: "Waiting for <source>. Your model continues on its own when it is back." The user can leave the page. (New wording keys.)
4. When the source is back, the job runs. A job that still waits after 60 minutes fails with the source's code, and the user can try again (4.12).

**Status banner:** the frontend reads `GET /api/status` every 60 s. While a source is down, a banner says what does not work and that jobs wait. It sits with the banners of the shop plan (4.18).

**Core services:** Neon, R2 and Redis are not outside sources in this sense. When one of them is down, the API answers `503` and the health alert fires (4.11).

### 4.16 Stability

- `restart: unless-stopped` and a health check for every container.
- Docker log rotation (`json-file`, `max-size` 10 MB, `max-file` 5).
- An outside uptime check on `GET /api/health` every minute, with an alert (4.11).
- A daily EBS snapshot of the VM disk (AWS Data Lifecycle Manager).
- The data that matters lives in Neon and R2, and the config in Parameter Store. A new VM can be built from the Compose file and one SSM Run Command. Write these rebuild steps in a runbook before go-live.

### 4.17 Statistics

**Goal:** data for daily reports (outside calls, usage, and sales later) and for scale-up decisions. Collect it from the first day of go-live: data that was not recorded cannot be rebuilt later.

**What the system records today (checked 2026-11-28):**

| Need | Recorded today | Enough? |
|---|---|---|
| Outside calls per day | Nothing is counted. Only the Overpass and Wikidata cache files carry `fetchedAt`, and the cleanup job removes them (4.8). | No |
| Projects and uploads per day | `projects.createdAt`, and `gpx-files.uploadedAt` with `bytes`, `pointCount` and `distanceMeters` | Yes |
| Generations per day | `models.createdAt`, for successful generations only. `ModelStatus` has `failed`, but no code writes it. | No: failures are lost |
| Time per step, queue wait | `stats.elapsedMs` covers only the mesh step. The other steps go only to the log (`StepTimer.Summary`). The queue does not exist yet. | No |
| Error codes | Only in the log | No |
| Settings of each generation | The model has `stats.sizeMm` and `configHash`. Shape, material, buildings and roads exist only as the project's current values, which change later. | No |
| Downloads | Not recorded | No |
| Visitors | Not recorded. User accounts come with the shop plan (phase 3). | No |
| CPU, memory, storage use | Not recorded | No |
| Sales | No orders, payments or customers in the system | No |

**Rules:**
- Logs are for debugging, not for statistics: Grafana keeps them 14 days (4.11), and R2 files and caches are removed after 15 days (4.8). Statistics go into their own Neon tables, written when the event happens.
- The cleanup job never touches the statistics tables. Keep the rows at least 2 years.
- Writing a statistic never fails the user's action. A failed write is logged and dropped.
- Each service owns its tables (4.6). The statistics tables belong to project-service, and the other services send their rows to it over TCP (`stats.*` patterns). Sales are read from the order-service tables, not copied.
- No personal data: no IP address, no names, no file names, no GPX points. An area is stored as its center rounded to 0.1° (about 11 km).
- Timestamps are in UTC. Daily reports use the Asia/Bangkok day.

**Tables (Neon):**

1. `stats_external_calls_daily`: one row per day, environment, source and outcome, with `count`, `totalMs`, `maxMs` and `bytes`.
   - Sources: `overpass`, `wikidata`, `terrainTiles`, `worldCover`.
   - Outcomes: `ok`, `cacheHit`, `staleCache`, `rateLimited` (429), `serverError` (5xx), `timeout`, `circuitOpen`, `budgetUsedUp`.
   - The guard (4.14) counts in memory. terrain-service sends the counters to project-service every minute, which adds them to the row of the day (upsert).
   - Counters, not one row per call: tile calls are many, and the Neon Free plan has 1 GB.
2. `stats_generation_jobs`: one row per job, failed jobs too.
   - Ids: `jobId`, `projectId`, `modelId` (null when failed).
   - Times: `enqueuedAt`, `startedAt`, `finishedAt`, the queue wait, the time spent waiting for outside services (and which ones), and the time of each step (map, buildings, roads, waterways, model, save).
   - Result: status (`done` or `failed`), error code, attempts.
   - Settings at that moment: shape, size, material, number of colors, color limit, buildings on and their mode, roads on, route width, exaggeration mode and value.
   - Area: `sizeMeters`, and the center rounded to 0.1°.
   - Output: triangle count, bytes of the 3MF and the ZIP, number of buildings, roads and waterways, cache hits (grid, OSM).
   - Resources: the peak RSS of model-service during the job, sampled every 500 ms. It is the whole process, so it includes jobs that ran at the same time.
   - generation-worker writes the row when the job ends.
3. `stats_usage_events`: one row per event, with `at`, `userId` (null when not logged in), `projectId`, `modelId` and a small `details` JSON.
   - Events: `signedUp`, `loggedIn` (with the method: `google`, `facebook` or `password`), `projectCreated`, `gpxUploaded`, `modelDownloaded` (with the format), `landmarkModelUploaded`, `placeSearched`, `buildingLayerViewed`.
4. `stats_system_daily`: one row per day and environment.
   - R2 bytes per area (`models/`, `grids/` and so on), VM disk use.
   - The longest queue of the day, the most jobs running at once, the highest peak RSS.
   - The cleanup job writes it at the end of its run.

**Visitors:**
- Logged-in use: counted by the `userId` in the events. Daily active users = distinct `userId` per day. The statistics hold only the id; the name and the email stay in user-service.
- Page views, also of visitors who do not log in: Cloudflare Web Analytics (free, no cookies). It is a script tag on the frontend and needs approval.

**Sales (shop plan phase 7):**
- Sales live in the order-service tables. The reports read them there; they are not copied into the statistics tables.
- Fields the reports need:
  - order type: file download or print service
  - a status history: each status, its time, and who set it (an admin, the system or the gateway). It gives the time in each status of the print queue, and the queue jumps.
  - who created the order: the customer or an admin (shop plan feature 7)
  - items: model id, package, shape, size, material, number of colors
  - price, promo code and discount, points used and earned, shipping fee (print orders, shop plan question 11), currency (THB)
  - payments: method (`promptPay` or `card`), amount, the gateway fee when the gateway reports it, refunds
- Customer data stays in user-service, not in the statistics.
- Cost per model, so sales can show a margin: model-service records the volume of each part and of the base (manifold-3d `volume()`). Filament grams = volume × density (PLA about 1.24 g/cm³, PETG about 1.27 g/cm³). Add `volumeMm3` to `ModelPart` and `ModelBase` now, so every model carries it from go-live.
- The cleanup job keeps the files of every model that belongs to an order (4.8).

**Scale-up signals (proposed thresholds):**

| Signal | From | Act when | Action |
|---|---|---|---|
| Queue wait, 95th percentile | `stats_generation_jobs` | Over 5 minutes on 3 days of a week | More workers or a bigger VM (section 5) |
| Peak RSS | `stats_generation_jobs` | Over 80 % of the VM RAM | More RAM |
| Overpass calls a day | `stats_external_calls_daily` | Over 8,000 (the budget) on any day | Own or paid Overpass instance (4.13) |
| Wikidata `rateLimited` | `stats_external_calls_daily` | More than 10 on any day | Check the User-Agent, lower the rate |
| Waits for outside services | `stats_generation_jobs` | Over 5 % of the jobs of a week | Find the source: own instance or longer cache |
| Slowest step | `stats_generation_jobs` | One step takes over half of the job time | Scale that service first |
| R2 and VM disk | `stats_system_daily` | Over 80 % of the free tier or of the disk | Shorter cleanup age or more space |
| Neon CU-hours, storage | Neon console | Over 80 % of the Free plan | Launch plan (4.6) |
| Print queue time (paid to shipped) | Order status history | Grows 3 weeks in a row | More printers or more people |

**Reports:** Grafana Cloud (the same account as the logs, 4.11) reads Neon through its PostgreSQL data source, with a read-only database role.
- Dashboards: outside calls per day, usage per day, generation times and queue wait, the scale-up signals, and sales (from the order-service tables).
- Dashboards query only while open, so Neon can still scale to zero. Do not put alert rules on SQL queries: they would keep Neon awake.

### 4.18 Shop and admin plan

The client plan `MyTrophy/docs/plan-shop-admin.md` (draft, 2026-11-28) adds users, an admin app, orders and payment. This section lists what it changes in this plan. The sections above already carry the changes.

**Shared items:**
- Neon is the PostgreSQL of shop plan phase 2 (its question 14). The driver or ORM is one open choice for both plans (4.6).
- The new services user-service and order-service run in the same Compose file and the same pipeline (4.2, 4.9).
- `/api/admin/*` behind the admin role replaces the basic auth of 4.12.
- The download check closes shop plan problem 2 for files (4.5). The preview leak stays with its question 13.
- The queue with fairness per user answers shop plan problem 3 (4.4), together with its question 8.
- Projects get an owner (shop plan problem 4). The cleanup rules stay the same (4.8).

**Banners:** project-service owns the promo and urgent banners of the shop plan. The outside service banner of 4.15 joins them. Proposed order: the urgent banner first, then the outside service banner, then the promo banners.

**Two queues, two names:**
- The generation queue: BullMQ jobs that build models (4.4).
- The print queue: paid print orders in FIFO order, which an admin can reorder (shop plan feature 8). It is a table in order-service, not a BullMQ queue.

**Payment (PromptPay QR and credit card):**
- The gateway is not chosen yet. It must take both methods: a slip upload checked by an admin does not cover cards.
- Cards: the gateway's hosted payment page is recommended (a redirect, no gateway script on our pages). Card data never reaches our servers or our pages, which keeps the PCI DSS scope smallest, and it works the same with any gateway. An embedded card form needs a gateway script (approval) and more PCI work. The final choice goes with the gateway (4.22).
- PromptPay: the QR comes from the gateway, on our page or on the hosted page, depending on the gateway.
- An order becomes paid only from the gateway's webhook (or a server-side status check), never from the browser's return page.
- Webhook: `POST /api/payments/webhook`, public through Traefik, outside the client rate limit (4.7). order-service checks the signature, stores the raw event with the gateway's event id as a unique key, and applies it in the same transaction. A repeated event changes nothing. On an error it answers `5xx`, and the gateway sends the event again.
- An unpaid order expires when its QR code expires (a scheduled job). Its promo code and points are released.
- A daily job compares the gateway's transactions with the orders, and alerts on a difference (4.11).
- Staging uses the gateway's test mode and test keys (4.9).
- Checkout never waits in a queue. The webhook and the daily comparison are the only payment work in the background.

**Login and cookies:** the frontends and the API share one domain, so the login cookie works (4.9).

**PDPA:** user accounts hold personal data (email, name). They need a privacy policy, consent where needed, and account deletion (4.8). The statistics keep only the `userId` (4.17).

### 4.19 Order of work

| Step | Work | From |
|---|---|---|
| 1 | Measure 1 and 4 generations at the same time | Phase 0 |
| 2 | Docker image, Compose, Traefik, production and staging VMs | Phase 1, 4.7 |
| 3 | CI/CD | 4.9 |
| 4 | Config in Parameter Store, JSON logs, Grafana Cloud | 4.10, 4.11 |
| 5 | R2 storage | Phase 2 Option B, 4.5 |
| 6 | Neon database and the chosen driver or ORM (shop plan phase 2) | Phase 3, 4.6 |
| 7 | Frontend monorepo (shop plan phase 1). It can run beside steps 1–6. | shop plan |
| 8 | Users, login, JWT, project owners (shop plan phase 3) | shop plan |
| 9 | Queue, async generation, worker threads, retries, fairness per user | Phase 7, Phase 5 Option A, 4.4, 4.12 |
| 10 | Outside service guard, outage handling, User-Agent | 4.13, 4.14, 4.15 |
| 11 | Statistics tables, part volumes, dashboards | 4.17 |
| 12 | File cleanup job | 4.8 |
| 13 | Admin app, CMS and banners, packages and prices, orders and payment (shop plan phases 4–7) | shop plan, 4.18 |
| 14 | Load test and payment test | 4.19 |
| 15 | Points and the admin workshop (shop plan phases 8–9) | shop plan |

Proposed go-live scope: steps 1–14. Step 15 can follow go-live. It needs confirmation (4.22).

**Done when (go-live gate):**
- 10 generations started at the same time all finish without error, with at most 4 running at once.
- `GET /api/health` stays OK during the load test.
- A deploy during a running generation does not fail it.
- With Overpass made unreachable (a wrong `OVERPASS_URL` on staging), jobs wait as `waitingForService`, the banner shows, and the jobs finish after the URL is fixed.
- A config change in Parameter Store reaches the services with no SSH.
- The logs of one job can be found in Grafana by its `jobId`.
- The cleanup dry run lists only files that the rules in 4.8 allow.
- The dashboards show the load test: the 10 jobs with their step times and queue wait, and the outside calls of the day.
- A test payment (PromptPay and card, in the gateway's test mode) marks the order paid only through the webhook. The same webhook sent twice changes nothing.
- A download link works only for the owner of the model, and for a sold file only after payment.

### 4.20 New packages (need approval)

| Package | For |
|---|---|
| `bullmq`, `@nestjs/bullmq` | Queue and worker |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | R2 storage and signed download URLs |
| `pg` and `@types/pg`, or the ORM of the shop plan (`prisma` recommended there) | Neon. One choice for every service (4.6). |
| `@nestjs/jwt` | Login tokens (shop plan) |
| `@bull-board/api`, `@bull-board/express` | Optional: job dashboard for admins |

- **Approved and installed 2026-11-30:** `pg`, `@types/pg`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, then `typeorm` and `@nestjs/typeorm` (entities; `docs/database-spec.md`).
- Frontend: no npm package. Cloudflare Web Analytics is a script tag (4.17) and needs approval.
- Tools that run beside the app (not npm packages): Traefik, Redis, Grafana Alloy, the AWS SSM Agent.
- Own code, no package: the outside service guard (4.14), the JSON logs (Nest `ConsoleLogger`) and the statistics (4.17, through the chosen driver or ORM).
- The shop plan adds no package for OAuth (`fetch`), password hashes (`crypto.scrypt`) or the payment gateway (`fetch`).

### 4.21 Product decisions to update in the root `CLAUDE.md`

- "Generation: synchronous request" becomes a queued job. A job is never refused for load; it waits.
- "Database: JSON files" becomes Neon. Storage moves to R2.
- "Settings changes: older models are kept" becomes: the files of older models expire after 3 days in history (`MODEL_HISTORY_RETENTION_DAYS`; was 15), and the newest model of each project stays.
- The OSM and Wikidata caches keep 15 days instead of 30.
- "If Overpass fails during generation, generation fails" (buildings, roads, waterways) becomes: the job waits for the source for up to 60 minutes, then fails (4.15).
- A status banner shows the outside sources that are down.
- "No auth for the POC" becomes login with JWT (shop plan).

### 4.22 Open questions

**Answered on 2026-11-28:**
1. Over 10 jobs: the job waits in the queue (4.1).
2. Overpass: the public instance at the start (4.13 lists the policy risk).
3. Vercel previews: a staging backend on its own VM, so the pipeline can be tried there (4.9).
4. Budget: none yet; the lowest cost (4.3).
5. Payment methods: PromptPay QR and credit card. The sales channel is not chosen yet (4.18).
6. Anonymous `clientId`: dropped. Usage is counted by the `userId` of the shop plan's accounts (4.17).

**Still open:**
1. Domain names for the shop, the admin and the API. The login cookie (4.9) and the User-Agent contact (4.13) wait for this.
2. A team contact email for the User-Agent (not a personal one).
3. The longest wait for a source that is down: 60 minutes is proposed (4.15).
4. Where alerts go: email or a chat channel.
5. Payment gateway: one that takes both PromptPay QR and cards (shop plan question 10).
6. Go-live scope: steps 1–14 of 4.19 are proposed (with orders and payment). Points and the workshop come after go-live.
7. Fairness and priority in the generation queue (4.4): OK?
8. PDPA: privacy policy, consent and account deletion for user accounts (4.8, 4.18).
9. Driver or ORM for Neon: `pg` or `prisma` (4.6). **Answered 2026-11-30:** TypeORM entities with the schema in plain SQL migrations (`docs/database-spec.md`).

## 5. Phases

Phases are in the recommended order. Each phase can ship on its own.

### Phase 0. Measure first

**Why:** sizing and the choice between phases depend on real numbers.

**Steps:**
1. Record per generation: time of each step (grid, route export, model generate, save). `stats.elapsedMs` already covers the model step.
2. Record peak RSS of model-service and terrain-service for the largest allowed input (300 cells per side, 2M triangles, 64 tiles).
3. Run 2, 4 and 8 generations at the same time, with cold and warm tile caches. Record response times and timeouts.

**Done when:** there is a short table of time and memory per service, and a target for concurrent generations.

**First numbers (2026-11-28):** one generation of the largest project so far, on the dev machine, in 4.3. Steps 2 (the 2M cap is new) and 3 are still open.

### Phase 1. One container per service, on one host

**Fixes:** gives each service its own CPU and memory limits. Prepares B5.

**Steps:**
1. Split the listen host from the connect host. Add `<KEY>_SERVICE_BIND_HOST` for `StartTcpService` (default `127.0.0.1`). The gateway keeps `<KEY>_SERVICE_HOST`.
2. Build one image per service, or one image with a different start command per service (`node dist/apps/<app>/apps/<app>/src/main.js`).
3. Mount `storage/` and `db/` as shared volumes on the host.
4. Set CPU and memory limits per container from the Phase 0 numbers. model-service gets the most.
5. Put the containers on one private network. Publish only the gateway port.

**Done when:** all 4 services run in separate containers on one host, with per-service limits, and `GET /api/health` reports OK.

**New packages:** none.

### Phase 2. Shared storage

**Fixes:** B1. After this phase, a service can run on another machine.

**Option A: network file share (NFS, SMB, or a managed file share).**
- Mount the same share at `STORAGE_DIR` on every host.
- No code change. Atomic rename works inside one folder on the share.
- Slower than a local disk. Fine for files of a few MB.

**Option B: object storage (S3 compatible).** This is the long-term plan in `CLAUDE.md`.
- Turn `StorageService` into an interface with two classes: `LocalStorageService` (today's code) and `ObjectStorageService`.
- Map the methods: `WriteFile` to PUT (already atomic), `ReadFile` to GET, `Stat` to HEAD, `CreateReadStream` to a GET stream, `Remove` to DELETE, `RemoveDir` to a prefix delete.
- Keep the path rules: relative POSIX keys, checked by `ResolvePath`.
- Optional: the gateway answers downloads with a short-lived signed URL instead of streaming the file itself.

**Either option:**
- `tile-cache/` is only a cache. It can stay on the local disk of each terrain-service instance, so it does not load the share.
- `grids/`, `routes/`, `gpx/` and `models/` must be shared.

**Done when:** model-service runs on a different host from terrain-service, and generation and download still work.

**New packages:** Option A: none. Option B: an S3 client (for example `@aws-sdk/client-s3`), which needs approval.

### Phase 3. PostgreSQL for project-service

**Fixes:** B2.

**Steps:**
1. Add PostgreSQL repository classes for projects, GPX files, models and wordings. Change only the provider binding in `PersistenceModule`.
2. Replace `RunSerialized` with database guarantees:
   - Project update: a transaction with `SELECT ... FOR UPDATE` on the project row.
   - Route export (`route:<gpxFileId>`): write the file first, then rely on a unique key, or keep it idempotent as today (the file is the same every time).
   - Wording seed merge on start: `INSERT ... ON CONFLICT DO NOTHING`, so two instances starting together do not clash.
3. Write a one-time import from `db/*.json`.

**Done when:** two project-service instances run against one database, and parallel updates to one project do not lose data.

**New packages:** a PostgreSQL driver (for example `pg`), which needs approval.

**Note:** project-service is light. This phase is about correctness with more than one instance, not about speed. It can wait until the JSON files become a problem.

### Phase 4. Spread requests over several instances

**Fixes:** B3, for terrain-service and model-service.

**Option A: message broker transport (recommended when instances are added and removed by an orchestrator).**
- Nest supports request and reply over a broker: `Transport.RMQ` (RabbitMQ), `Transport.NATS`, `Transport.REDIS`.
- All instances of one service read from one queue. Adding an instance adds capacity with no gateway change.
- RabbitMQ with `prefetchCount: 1` on model-service gives each instance one generation at a time. A busy instance does not get new work. This fits CPU-heavy work best.
- NATS queue groups also spread requests, but send work round-robin, even to an instance whose event loop is blocked.
- Only the transport options change in `StartTcpService` and in the gateway `ClientsModule`. Message patterns stay the same.
- The broker is one more component to run and monitor.

**Option B: client pool in the gateway, still TCP.**
- New env, for example `MODEL_SERVICE_ENDPOINTS=10.0.0.5:4003,10.0.0.6:4003`.
- The gateway creates one `ClientProxy` per endpoint and picks one per call (round robin, or the one with the fewest calls in progress).
- No new package and no broker. The instance list is static, and the gateway must skip instances that are down.
- Good for a small, fixed number of instances.

**Not recommended: layer-4 load balancer in front of TCP.** See B3. Requests stay on one instance per gateway connection.

**Health check:** with a broker, a ping reaches any one instance, not all of them. Per-instance health should come from the orchestrator (process or port probe), and `GET /api/health` reports the service as a whole.

**Done when:** with 2 model-service instances, 2 generations at the same time run on different instances.

**New packages:** Option A: the broker client (`amqplib` and `amqp-connection-manager` for RabbitMQ, `nats` for NATS, `ioredis` for Redis), which needs approval. Option B: none.

### Phase 5. Use more cores inside model-service

**Fixes:** B4.

**Option A: `worker_threads` pool (built into Node).**
- The main thread receives the TCP message and passes `{ modelId, project, grid, route }` to a free worker. The payload is ids and paths only, so it is small.
- Each worker loads manifold-3d once and runs `ModelGeneratorService.Generate`.
- The main thread stays free, so health pings answer during generation.
- Pool size = min(CPU cores, available memory / peak memory per generation from Phase 0).
- Requests wait in a small in-process queue when all workers are busy.

**Option B: one process per core.** Run several model-service instances on the same machine, with Phase 4 in front of them. Simpler code, more processes to manage.

**Recommendation:** Option A when the service runs on a few big machines. Option B when an orchestrator adds and removes small instances.

**Done when:** on a 4-core machine, 4 generations at the same time finish in about the time of one, and `GET /api/health` stays OK during generation.

**New packages:** none.

### Phase 6. More than one gateway (optional)

**Fixes:** B6. The gateway is light, so this is for availability more than for load.

**Steps:**
1. Needs Phase 2 (uploads and downloads use shared storage).
2. Move the "one generation per project" guard out of process memory. For example, a row per running generation with a unique key on the project id (needs Phase 3), or a short lock in Redis when Redis is already the broker.
3. Put an HTTP load balancer in front. No sticky sessions are needed.

**Done when:** two gateways run behind one load balancer, and a double click still gives one generation.

### Phase 7. Asynchronous generation (optional, product decision)

**Why:** today one HTTP request stays open for the whole generation (up to 300 s). Under load, requests wait in queues and can hit the deadline.

**Change:**
- `POST /api/projects/:id/models` returns `202` with a model id and status `queued`.
- A worker updates the record to `running`, then `done` or `failed`. The `models.json` record already has `status` and `error?` fields.
- The frontend polls `GET /api/models/:id` (new endpoint) or the model list.

**Needs:** changing the product decision "Generation: synchronous request" in the root `CLAUDE.md`, and a frontend change. Works best with Phase 4 Option A (the broker is the job queue).

## 6. Order and dependencies

| Phase | Depends on | Fixes | New packages (need approval) |
|---|---|---|---|
| 0. Measure | none | input for all phases | none |
| 1. Containers on one host | none | per-service limits, B5 | none |
| 2. Shared storage | none (easier after 1) | B1 | Option B: S3 client |
| 3. PostgreSQL | none | B2 | PostgreSQL driver |
| 4. Spread requests | 2 | B3 | Option A: broker client |
| 5. Worker threads | none | B4 | none |
| 6. Several gateways | 2, and 3 or a Redis broker | B6 | none |
| 7. Async generation | 4 (Option A) | long HTTP requests | none beyond phase 4 |

**Shortest path to "model-service on its own bigger machine":** Phase 1, then Phase 2.

**Shortest path to "more generations at the same time":** Phase 5 on one bigger machine. Add Phase 4 when one machine is not enough.

## 7. Decisions needed

1. Deployment target: Docker Compose on VMs, Kubernetes, or managed containers. **Decided for go-live:** Docker Compose on one VM (4.1).
2. Shared storage: network file share or object storage, and which provider. **Decided:** Cloudflare R2 (4.5).
3. Request spreading: RabbitMQ, NATS, Redis, or the TCP client pool. **Decided for generation:** a BullMQ job queue on Redis (4.4).
4. Generation stays synchronous, or moves to jobs (Phase 7). **Decided:** jobs (4.4).
5. Target load: how many generations at the same time, and the accepted wait time. **Decided:** up to 10 accepted, 4 run at once (4.1).

## 8. Code touch points

| Area | Files |
|---|---|
| Listen and connect addresses | `libs/common/src/tcp-endpoint.ts`, `libs/common/src/tcp-bootstrap.ts`, `.env.example` |
| Gateway clients and calls | `apps/api-gateway/src/app.module.ts`, `apps/api-gateway/src/rpc/send-rpc.ts`, `apps/api-gateway/src/app.service.ts` (health) |
| Generation guard | `apps/api-gateway/src/models/models-gateway.service.ts` (`running`) |
| Storage | `libs/common/src/storage.service.ts`, `libs/common/src/fs-atomic.ts` |
| Persistence | `apps/project-service/src/persistence/*`, `apps/project-service/src/persistence/json-file-io.ts` (`RunSerialized`) |
| Per-project locks | `apps/project-service/src/projects/projects.service.ts` (`project:<id>`, `route:<gpxFileId>`) |
| Tile download sharing | `apps/terrain-service/src/tiles/tile-source.service.ts` (`inFlight`) |
| Generation and WASM | `apps/model-service/src/models/model-generator.service.ts`, `apps/model-service/src/manifold/manifold.service.ts` |
