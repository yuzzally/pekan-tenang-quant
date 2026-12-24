// Pekan Tenang Quant sandbox entrypoint (Node 22, no network, no secrets).
// The make.fun grader runs this twice in an isolated container and expects
// /output/PREDICTED.json to be byte-identical to the committed bind file.
// So this program does exactly one job, carefully: validate the bind file
// sitting next to it, then copy its raw bytes to the output directory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BIND_BYTES = 16384;
const NONCE_RE = /^mf1:[a-z2-7]{40}$/;

function fail(message: string): never {
  console.error(`pekan-tenang-quant: ${message}`);
  process.exit(1);
}

function locateBindFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "PREDICTED.json"),
    resolve(process.cwd(), "PREDICTED.json"),
    "/bot/PREDICTED.json",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return fail("PREDICTED.json not found beside main.ts, in cwd, or at /bot");
}

function validateBind(raw: Buffer): void {
  if (raw.length === 0) fail("PREDICTED.json is empty");
  if (raw.length > MAX_BIND_BYTES) {
    fail(`PREDICTED.json is ${raw.length} bytes, limit is ${MAX_BIND_BYTES}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    fail("PREDICTED.json is not valid UTF-8 JSON");
  }
  const bind = parsed as Record<string, unknown>;
  if (!bind || typeof bind !== "object") fail("bind payload is not an object");
  const handle = bind.handle;
  if (typeof handle !== "string" || handle.length === 0) {
    fail("bind payload is missing a non-empty handle");
  }
  const order = bind.order as Record<string, unknown> | undefined;
  if (!order || typeof order !== "object") fail("bind payload is missing order");
  const nonce = order.client_order_id;
  if (typeof nonce !== "string" || !NONCE_RE.test(nonce)) {
    fail("bind order client_order_id is not an mf1:<40-char base32> nonce");
  }
  const receipt = bind.receipt as Record<string, unknown> | undefined;
  if (!receipt || typeof receipt !== "object") {
    fail("bind payload is missing receipt");
  }
  if (typeof receipt.signature !== "string" || receipt.signature.length === 0) {
    fail("bind receipt is missing its signature");
  }
}

function main(): void {
  const source = locateBindFile();
  const raw = readFileSync(source);
  validateBind(raw);
  const outDir = process.env.OUTPUT_DIR?.trim() || "/output";
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, "PREDICTED.json");
  // Raw bytes, never re-serialised: the grader compares byte identity
  // across two runs, and the signed receipt must survive untouched.
  writeFileSync(target, raw);
  console.log(
    `pekan-tenang-quant: copied ${raw.length} bind bytes from ${source} to ${target}`,
  );
}

main();
