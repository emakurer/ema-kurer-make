import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const APP_DIR = resolve(__dirname, "../app");

const VALID_MAKE_TYPES = new Set([
  "text",
  "number",
  "boolean",
  "select",
  "email",
  "url",
  "password",
  "date",
  "buffer",
  "filename",
  "collection",
  "array",
  "any",
]);

function readJson(filePath, errors) {
  if (!existsSync(filePath)) {
    errors.push("Missing required file: " + filePath);
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    errors.push("Invalid JSON/IMLJSON in " + filePath + ": " + (err instanceof Error ? err.message : String(err)));
    return null;
  }
}

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function validateFieldSpecs(specs, context, errors) {
  if (!Array.isArray(specs)) {
    errors.push(context + " must be an array of field definitions.");
    return;
  }
  for (const field of specs) {
    if (!field || typeof field !== "object") {
      errors.push(context + " contains a non-object field.");
      continue;
    }
    if (!field.name || typeof field.name !== "string") {
      errors.push(context + " has a field missing 'name'.");
    }
    if (!VALID_MAKE_TYPES.has(field.type)) {
      errors.push(context + " field '" + field.name + "' has invalid Make type '" + field.type + "'.");
    }
    if (field.type === "collection" && Array.isArray(field.spec)) {
      validateFieldSpecs(field.spec, context + "." + field.name, errors);
    }
  }
}

export function validateMakeApp(appDir = APP_DIR) {
  const errors = [];
  const filesChecked = [];

  // 1. Scan all files for valid JSON and forbidden strings
  for (const filePath of walkFiles(appDir)) {
    if (filePath.endsWith(".json") || filePath.endsWith(".imljson")) {
      filesChecked.push(filePath);
      const raw = readFileSync(filePath, "utf8");
      if (new RegExp("\\b"+["b","u","r","d"].join("")+"\\b","i").test(raw)) {
        errors.push("Forbidden partner reference found in " + filePath);
      }
      if (new RegExp("\\b"+["f","i","r","a","t"].join("")+"\\b","i").test(raw)) {
        errors.push("Forbidden personal name found in " + filePath);
      }
      readJson(filePath, errors);
    }
  }

  // 2. Validate manifest.json
  const manifest = readJson(join(appDir, "manifest.json"), errors);
  if (!manifest) return { valid: false, errors, filesChecked };

  if (!manifest.name || !manifest.base) {
    errors.push("manifest.json must declare 'name' and 'base'.");
  }

  // 3. Validate base.imljson
  const baseDef = readJson(join(appDir, manifest.base), errors);
  if (baseDef) {
    if (typeof baseDef.baseUrl !== "string" || !baseDef.baseUrl.includes("api.emakurer.dk/api/v1")) {
      errors.push("base.imljson must default baseUrl to https://api.emakurer.dk/api/v1.");
    }
    if (!baseDef.headers || baseDef.headers["X-EMA-API-Key"] !== "{{connection.apiKey}}") {
      errors.push("base.imljson must set headers['X-EMA-API-Key'] to '{{connection.apiKey}}'.");
    }
    if (!baseDef.response?.error?.message || !baseDef.response?.error?.type) {
      errors.push("base.imljson must define response.error.message and response.error.type.");
    }
    if (!Array.isArray(baseDef.log?.sanitize) || !baseDef.log.sanitize.includes("request.headers.X-EMA-API-Key")) {
      errors.push("base.imljson must sanitize request.headers.X-EMA-API-Key in logs.");
    }
  }

  // 4. Validate connections
  for (const conn of manifest.connections ?? []) {
    const connDir = join(appDir, conn.path);
    const connDef = readJson(join(connDir, "connection.imljson"), errors);
    const connParams = readJson(join(connDir, "parameters.imljson"), errors);
    readJson(join(connDir, "common.imljson"), errors);
    if (connDef) {
      if (connDef.method !== "GET" || !String(connDef.url).endsWith("/health")) {
        errors.push("Connection '" + conn.name + "' must test against GET /health.");
      }
      if (!connDef.headers || connDef.headers["X-EMA-API-Key"] !== "{{parameters.apiKey}}") {
        errors.push("Connection '" + conn.name + "' must send X-EMA-API-Key header.");
      }
      if (!connDef.response?.valid) {
        errors.push("Connection '" + conn.name + "' must define response.valid.");
      }
    }
    if (connParams) {
      validateFieldSpecs(connParams, "connection:" + conn.name + ".parameters", errors);
    }
  }

  // 5. Validate webhooks
  for (const wh of manifest.webhooks ?? []) {
    const whDir = join(appDir, wh.path);
    const whDef = readJson(join(whDir, "webhook.imljson"), errors);
    const whParams = readJson(join(whDir, "parameters.imljson"), errors);
    if (whDef && (!whDef.output || typeof whDef.output !== "object")) {
      errors.push("Webhook '" + wh.name + "' must define an output mapping.");
    }
    if (whParams) {
      validateFieldSpecs(whParams, "webhook:" + wh.name + ".parameters", errors);
    }
  }

  // 6. Validate modules
  const expectedModules = ["createShipment", "trackShipment", "getLabel", "cancelShipment", "watchParcelStatus"];
  const foundModules = new Set((manifest.modules ?? []).map((m) => m.name));
  for (const reqMod of expectedModules) {
    if (!foundModules.has(reqMod)) {
      errors.push("manifest.json is missing required module: " + reqMod);
    }
  }

  for (const mod of manifest.modules ?? []) {
    const modDir = join(appDir, mod.path);
    const meta = readJson(join(modDir, "metadata.json"), errors);
    const api = readJson(join(modDir, "api.imljson"), errors);
    const iface = readJson(join(modDir, "interface.imljson"), errors);
    const samples = readJson(join(modDir, "samples.imljson"), errors);

    if (iface) validateFieldSpecs(iface, "module:" + mod.name + ".interface", errors);
    if (!samples || typeof samples !== "object") {
      errors.push("module:" + mod.name + " must include a samples.imljson object.");
    }

    if (mod.type === "action") {
      const mappable = readJson(join(modDir, "mappable-parameters.imljson"), errors);
      if (mappable) {
        validateFieldSpecs(mappable, "module:" + mod.name + ".mappable-parameters", errors);
        if (mod.name === "createShipment") {
          const weightParam = mappable.find((p) => p.name === "weightKg");
          if (!weightParam || weightParam.validate?.max !== 11) {
            errors.push("createShipment weightKg parameter must enforce validate.max === 11.");
          }
        }
      }
      if (api) {
        if (!api.url || !api.method) {
          errors.push("Action module '" + mod.name + "' api.imljson must define url and method.");
        }
      }
      if (meta && !meta.connection) {
        errors.push("Action module '" + mod.name + "' metadata.json must specify a connection.");
      }
    } else if (mod.type === "instant_trigger") {
      if (meta && !meta.webhook) {
        errors.push("Instant trigger module '" + mod.name + "' metadata.json must specify a webhook.");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    filesChecked,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validateMakeApp();
  if (!result.valid) {
    console.error("Make Custom App validation FAILED (" + result.errors.length + " errors):");
    for (const err of result.errors) console.error(" - " + err);
    process.exit(1);
  }
  console.log("Make Custom App validation PASSED (" + result.filesChecked.length + " JSON/IMLJSON files verified).");
}
