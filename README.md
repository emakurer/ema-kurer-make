# EMA Kurer — Make.com Custom App (IMLJSON)

Officiel Make.com Custom App-definition (Make Apps SDK / IMLJSON) til **EMA Kurer ApS Customer API v1** (`https://api.emakurer.dk/api/v1`).

## Indhold / Included Components

- **Base (`app/base.imljson`)**: `X-EMA-API-Key`-autentificering, default `https://api.emakurer.dk/api/v1`, fejl-mapping (401/403/400/422/429/5xx) og log-sanitering af API-nøgle.
- **Connection (`app/connections/ema-kurer-api/`)**: Validerer API-nøgle (`ema_test_...` / `ema_live_...`) mod `GET /health`.
- **Moduler**:
  1. `createShipment` — `POST /parcels` (aftenlevering på brofast Sjælland `1000–3699` & `4000–4799` ekskl. ikke-brofaste færgeøer, kun tørpakker, maks. 11 kg).
  2. `trackShipment` — `GET /parcels/{trackingNumber}` (status + fuld tidslinje).
  3. `getLabel` — `GET /parcels/{trackingNumber}/label.pdf` eller `.zpl` (returnerer binær fil til print/lagring).
  4. `cancelShipment` — `POST /parcels/{trackingNumber}/cancel`.
  5. `watchParcelStatus` — Instant Trigger via `parcelStatusWebhook` (modtager pakkestatus-webhooks med valgfri statusfiltrering og `X-EMA-Webhook-Secret`-verifikation).

## Sådan importerer du i Make Developer Portal (DA)

1. Log ind på **Make** med EMA Kurer-kontoen (`kontakt@emakurer.dk`) og åbn **My Apps** (eller installer **Make Apps SDK** extension i VS Code).
2. Klik **Create a new app**:
   - **Name**: `EMA Kurer`
   - **Theme color**: `#0B1F3A`
3. Under **Base**, indsæt indholdet af `app/base.imljson` og gem.
4. Under **Connections**, opret en ny forbindelse (`EMA Kurer API Key`, type `Account`):
   - **Communication**: indsæt `app/connections/ema-kurer-api/connection.imljson`
   - **Parameters**: indsæt `app/connections/ema-kurer-api/parameters.imljson`
   - **Common data**: indsæt `app/connections/ema-kurer-api/common.imljson`
5. Under **Webhooks**, opret `parcelStatusWebhook` (type `Dedicated` / `Shared` webhook):
   - **Communication**: indsæt `app/webhooks/parcelStatusWebhook/webhook.imljson`
   - **Parameters**: indsæt `app/webhooks/parcelStatusWebhook/parameters.imljson`
6. Under **Modules**, opret hvert af de 5 moduler og kopiér de tilhørende filer:
   - `createShipment`, `trackShipment`, `getLabel`, `cancelShipment` (type `Action`, connection `ema-kurer-api`): kopiér `api.imljson` → Communication, `mappable-parameters.imljson` → Mappable parameters, `interface.imljson` → Interface, `samples.imljson` → Samples.
   - `watchParcelStatus` (type `Instant Trigger`, webhook `parcelStatusWebhook`): kopiér `api.imljson`, `interface.imljson` og `samples.imljson`.
7. Test først i et Make-scenarie med en `ema_test_...`-nøgle, og skift derefter til `ema_live_...` før appen deles/udgives.

## Import Steps for Make Developer Portal (EN)

1. Sign in to **Make** (`kontakt@emakurer.dk`), open **My Apps** (or use the **Make Apps SDK** VS Code extension), and create a new app named `EMA Kurer` (`#0B1F3A`).
2. Paste `app/base.imljson` into **Base**.
3. Create the `ema-kurer-api` connection using `connection.imljson`, `parameters.imljson`, and `common.imljson`.
4. Create the `parcelStatusWebhook` webhook using `webhook.imljson` and `parameters.imljson`.
5. Create the 4 Action modules (`createShipment`, `trackShipment`, `getLabel`, `cancelShipment`) and 1 Instant Trigger module (`watchParcelStatus`) using each module's `api.imljson`, `mappable-parameters.imljson`, `interface.imljson`, and `samples.imljson`.
6. Verify end-to-end in a Make scenario with an `ema_test_...` API key before requesting Make review/publication.

## Lokal validering & test

```bash
npm run validate
npm test
```

## License

MIT © EMA Kurer ApS — [emakurer.dk](https://emakurer.dk)
