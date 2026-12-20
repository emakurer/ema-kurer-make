import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR } from "./validator.mjs";

function getPath(obj, path) {
  const parts = path.split(".");
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function splitArgs(raw, sep = ",") {
  const args = [];
  let current = "";
  let depth = 0;
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth--;
      current += ch;
    } else if (ch === sep && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim() !== "") args.push(current.trim());
  return args;
}

export function evalImlExpr(expr, ctx) {
  const trimmed = expr.trim();

  // Single string literal (no unquoted operators outside)
  if (/^'[^']*'$/.test(trimmed) || /^"[^"]*"$/.test(trimmed)) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);

  // Function calls: fn(...)
  const fnMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\((.*)\)$/);
  if (fnMatch) {
    const [, fnName, rawArgs] = fnMatch;
    if (fnName === "switch") {
      const parts = splitArgs(rawArgs, ";");
      const target = evalImlExpr(parts[0], ctx);
      for (let i = 1; i < parts.length - 1; i += 2) {
        if (target == evalImlExpr(parts[i], ctx)) {
          return evalImlExpr(parts[i + 1], ctx);
        }
      }
      return parts.length % 2 === 0 ? evalImlExpr(parts[parts.length - 1], ctx) : undefined;
    }
    const args = splitArgs(rawArgs, ",");
    if (fnName === "ifempty") {
      const val = evalImlExpr(args[0], ctx);
      return val !== undefined && val !== null && val !== "" ? val : evalImlExpr(args[1], ctx);
    }
    if (fnName === "if") {
      const cond = evalImlExpr(args[0], ctx);
      return cond ? evalImlExpr(args[1], ctx) : evalImlExpr(args[2], ctx);
    }
    if (fnName === "encodeURL") {
      return encodeURIComponent(String(evalImlExpr(args[0], ctx) ?? ""));
    }
    if (fnName === "length") {
      const v = evalImlExpr(args[0], ctx);
      return Array.isArray(v) || typeof v === "string" ? v.length : 0;
    }
    if (fnName === "contains") {
      const arr = evalImlExpr(args[0], ctx);
      const item = evalImlExpr(args[1], ctx);
      return Array.isArray(arr) ? arr.includes(item) : false;
    }
  }

  // Binary comparisons (==, >)
  if (trimmed.includes(" == ")) {
    const [l, r] = trimmed.split(" == ");
    return evalImlExpr(l, ctx) == evalImlExpr(r, ctx);
  }
  if (trimmed.includes(" > ")) {
    const [l, r] = trimmed.split(" > ");
    return Number(evalImlExpr(l, ctx)) > Number(evalImlExpr(r, ctx));
  }

  // String concatenation with +
  if (trimmed.includes(" + ")) {
    const parts = splitArgs(trimmed, "+");
    return parts.map((p) => String(evalImlExpr(p, ctx) ?? "")).join("");
  }

  return getPath(ctx, trimmed);
}

export function renderIml(template, ctx) {
  if (typeof template === "string") {
    const exact = template.match(/^\{\{([^{}]+(?:\{[^{}]*\}[^{}]*)*)\}\}$/);
    if (exact) {
      return evalImlExpr(exact[1], ctx);
    }
    return template.replace(/\{\{(.*?)\}\}/g, (_, inner) => {
      const v = evalImlExpr(inner, ctx);
      return v === undefined || v === null ? "" : String(v);
    });
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderIml(item, ctx));
  }
  if (template && typeof template === "object") {
    const out = {};
    for (const [k, v] of Object.entries(template)) {
      const rendered = renderIml(v, ctx);
      if (rendered !== undefined && rendered !== "") {
        out[k] = rendered;
      }
    }
    return out;
  }
  return template;
}

export async function runConnectionCheck({ parameters, fetchImpl, appDir = APP_DIR }) {
  const connDef = JSON.parse(readFileSync(join(appDir, "connections/ema-kurer-api/connection.imljson"), "utf8"));
  const ctx = { parameters };
  const url = renderIml(connDef.url, ctx).replace(/([^:]\/)\/+/g, "$1");
  const headers = renderIml(connDef.headers, ctx);
  const res = await fetchImpl(url, { method: connDef.method, headers });
  const body = await res.json().catch(() => ({}));
  const resCtx = { ...ctx, statusCode: res.status, body };
  const valid = res.ok && Boolean(renderIml(connDef.response.valid, resCtx));
  return {
    valid,
    statusCode: res.status,
    metadata: valid ? renderIml(connDef.response.metadata.value, resCtx) : null,
    error: valid ? null : renderIml(connDef.response.error.message, resCtx),
  };
}

export async function runModule({ moduleName, connection, parameters, fetchImpl, appDir = APP_DIR }) {
  const baseDef = JSON.parse(readFileSync(join(appDir, "base.imljson"), "utf8"));
  const apiDef = JSON.parse(readFileSync(join(appDir, "modules", moduleName, "api.imljson"), "utf8"));
  const ctx = { connection, parameters };

  const baseUrl = String(renderIml(baseDef.baseUrl, ctx)).replace(/\/+$/, "");
  const path = String(renderIml(apiDef.url, ctx));
  const url = baseUrl + path;

  const headers = {
    ...renderIml(baseDef.headers, ctx),
    ...(apiDef.headers ? renderIml(apiDef.headers, ctx) : {}),
  };

  const init = { method: apiDef.method, headers };
  if (apiDef.body) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(renderIml(apiDef.body, ctx));
  }

  const res = await fetchImpl(url, init);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const errCtx = { ...ctx, statusCode: res.status, body: errBody };
    const errorType = renderIml(baseDef.response.error.type, errCtx);
    const errorMessage = renderIml(baseDef.response.error.message, errCtx);
    const err = new Error(errorMessage);
    err.makeErrorType = errorType;
    err.statusCode = res.status;
    throw err;
  }

  if (apiDef.response?.type === "binary") {
    const buf = Buffer.from(await res.arrayBuffer());
    const outCtx = { ...ctx, statusCode: res.status, body: buf };
    return renderIml(apiDef.response.output, outCtx);
  }

  const jsonBody = await res.json();
  const outCtx = { ...ctx, statusCode: res.status, body: jsonBody };
  return renderIml(apiDef.response.output, outCtx);
}

export function runWebhook({ parameters, headers = {}, body, appDir = APP_DIR }) {
  const whDef = JSON.parse(readFileSync(join(appDir, "webhooks/parcelStatusWebhook/webhook.imljson"), "utf8"));
  const ctx = { parameters, headers, body };

  const expectedSecret = renderIml(whDef.verify?.secret, ctx);
  if (expectedSecret) {
    const headerName = whDef.verify.header;
    const provided = headers[headerName] ?? headers[headerName.toLowerCase()];
    if (provided !== expectedSecret) {
      return { accepted: false, reason: "INVALID_WEBHOOK_SECRET", output: null };
    }
  }

  const shouldEmit = Boolean(renderIml(whDef.condition, ctx));
  if (!shouldEmit) {
    return { accepted: false, reason: "FILTERED_BY_STATUS", output: null };
  }

  return {
    accepted: true,
    reason: null,
    output: renderIml(whDef.output, ctx),
  };
}
