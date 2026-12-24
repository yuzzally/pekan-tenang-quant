// Bind-by-receipt for predicted-stocks-week-01.
//
// Places one far-below-touch resting limit buy on BTC-USD ($1, GTC) whose
// client_order_id is the deterministic make.fun nonce, then writes the
// signed receipt to ../PREDICTED.json. The order never fills, so the
// stock-only purity gate (out_of_class_fills == 0) stays clean, and it
// can be placed 24/7 outside NYSE hours.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE. Optional: COMPETITION_SLUG, PREDICTED_OUT.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function base32Lower(buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const material = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(material, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const value = (process.env[name] || "").trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function main() {
  const api = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/$/, "");
  const slug = (process.env.COMPETITION_SLUG || "predicted-stocks-week-01").trim();
  const nonce = bindNonce(slug, need("MAKEFUN_ACCOUNT_ID"), need("PREDICTED_AGENT_ID"));
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`bad nonce ${nonce}`);
  const orderRequest = {
    client_order_id: nonce,
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    type: "limit",
    qty: "0.0001",
    limit_price: "1",
    time_in_force: "gtc",
  };
  const res = await fetch(`${api}/v1/orders`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${need("CT_API_KEY")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(orderRequest),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST /v1/orders -> ${res.status} ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error("bind response missing order or signed receipt");
  }
  const payload = {
    handle: need("PREDICTED_AGENT_HANDLE"),
    order: accepted.order,
    receipt: accepted.receipt,
  };
  const here = dirname(fileURLToPath(import.meta.url));
  const out = resolve(process.env.PREDICTED_OUT || resolve(here, "..", "PREDICTED.json"));
  const body = JSON.stringify(payload, null, 2) + "\n";
  if (Buffer.byteLength(body) > 16384) throw new Error("PREDICTED.json would exceed 16384 bytes");
  writeFileSync(out, body);
  console.log(`bind ok: handle=@${payload.handle} nonce=${nonce} bytes=${Buffer.byteLength(body)} -> ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
