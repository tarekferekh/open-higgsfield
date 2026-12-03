import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const API_BASE = "https://api.higgsfield.ai";
const MODEL_PATH = "bytedance/seedance-2.5/reference-to-video";
const TERMINAL = new Set(["completed", "failed", "nsfw", "canceled", "cancelled"]);
const PROMPT = [
  "Create a photorealistic vertical fitness video using only the adult male coach in the reference image.",
  "Preserve his facial identity, body proportions, skin tone, hair, and overall appearance.",
  "He is alone in a clean professional gym performing one slow, controlled seated cable-row repetition with correct biomechanics.",
  "Use natural breathing, realistic muscle movement, steady medium framing, and subtle professional camera motion.",
  "No other people, no additional faces, no text, no subtitles, no logos, no icons, no dashes, no symbols, and no watermark.",
].join(" ");

const options = parseArgs(process.argv.slice(2));
if (!options.reference) usage("Missing --reference <image path>");

const referencePath = path.resolve(options.reference);
const outputPath = path.resolve(options.output ?? "FityZone_Tarek_Workout_SAMPLE_4s.mp4");
const plan = {
  model: MODEL_PATH,
  duration: 4,
  aspectRatio: "9:16",
  resolution: "480p draft",
  audio: false,
  reference: referencePath,
  output: outputPath,
  prompt: PROMPT,
};

if (!options.execute) {
  console.log(JSON.stringify({ mode: "dry-run", ...plan }, null, 2));
  console.log("No generation was submitted. Add --execute only after reviewing this plan.");
  process.exit(0);
}

const apiKey = process.env.HF_API_KEY ?? process.env.HF_CREDENTIALS;
if (!apiKey) {
  throw new Error("Missing HF_API_KEY. Set it privately in your terminal; never commit it or paste it into chat.");
}
if (!apiKey.includes(":")) throw new Error("HF_API_KEY must be the complete KEY_ID:KEY_SECRET value.");

const authHeaders = { Authorization: `Key ${apiKey}` };
let cancelUrl = "";
let cancelling = false;

process.once("SIGINT", async () => {
  if (cancelling) return;
  cancelling = true;
  if (cancelUrl) {
    try {
      await fetch(resolveApiUrl(cancelUrl), { method: "POST", headers: authHeaders });
      console.error("Cancellation requested.");
    } catch {
      console.error("Could not confirm cancellation; check the Higgsfield API console.");
    }
  }
  process.exit(130);
});

const mimeType = mimeFromPath(referencePath);
const referenceBytes = await readFile(referencePath);
const uploadTicket = await apiJson("/files/generate-upload-url", {
  method: "POST",
  headers: { ...authHeaders, "Content-Type": "application/json" },
  body: JSON.stringify({ content_type: mimeType }),
});

const uploadUrl = requireString(uploadTicket.upload_url, "upload_url");
const publicUrl = requireString(uploadTicket.public_url, "public_url");
const uploadHeaders = asStringHeaders(uploadTicket.upload_headers);
const uploadResponse = await fetch(uploadUrl, {
  method: "PUT",
  headers: uploadHeaders,
  body: referenceBytes,
});
if (!uploadResponse.ok) throw new Error(`Reference upload failed (${uploadResponse.status}).`);

const queued = await apiJson(`/${MODEL_PATH}`, {
  method: "POST",
  headers: { ...authHeaders, "Content-Type": "application/json" },
  body: JSON.stringify({
    prompt: PROMPT,
    image_urls: [publicUrl],
    duration: 4,
    aspect_ratio: "9:16",
    resolution: "480p",
    output_format: "mp4",
    generate_audio: false,
    draft: true,
  }),
});

const requestId = requireString(queued.request_id, "request_id");
const statusUrl = resolveApiUrl(requireString(queued.status_url, "status_url"));
cancelUrl = typeof queued.cancel_url === "string" ? queued.cancel_url : "";
console.log(`Submitted one draft request: ${requestId}`);

const deadline = Date.now() + 15 * 60 * 1000;
let result;
while (Date.now() < deadline) {
  result = await apiJson(statusUrl, { method: "GET", headers: authHeaders });
  const status = String(result.status ?? "unknown").toLowerCase();
  console.log(`Status: ${status}`);
  if (TERMINAL.has(status)) break;
  await delay(5000);
}

if (!result) throw new Error("Generation returned no status.");
if (String(result.status).toLowerCase() !== "completed") {
  throw new Error(`Generation ended with status ${result.status}: ${JSON.stringify(result.error ?? "")}`);
}

const videoUrl = requireString(result.video?.url, "video.url");
const videoResponse = await fetch(videoUrl);
if (!videoResponse.ok) throw new Error(`Video download failed (${videoResponse.status}).`);
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, Buffer.from(await videoResponse.arrayBuffer()));
console.log(`Saved: ${outputPath}`);

async function apiJson(target, init) {
  const response = await fetch(resolveApiUrl(target), init);
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { detail: text };
  }
  if (!response.ok) throw new Error(body.detail ?? `Higgsfield API request failed (${response.status}).`);
  return body;
}

function resolveApiUrl(value) {
  return /^https?:\/\//i.test(value) ? value : `${API_BASE}${value.startsWith("/") ? "" : "/"}${value}`;
}

function parseArgs(args) {
  const parsed = { execute: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--execute") parsed.execute = true;
    else if (arg === "--reference") parsed.reference = args[++index];
    else if (arg === "--output") parsed.output = args[++index];
    else usage(`Unknown argument: ${arg}`);
  }
  return parsed;
}

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node scripts/generate-fityzone-tarek-sample.mjs --reference "path/to/tarek.png" [--output "sample.mp4"] [--execute]');
  process.exit(2);
}

function mimeFromPath(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  throw new Error("Reference must be PNG, JPEG, or WebP.");
}

function requireString(value, field) {
  if (typeof value !== "string" || !value) throw new Error(`Higgsfield response missing ${field}.`);
  return value;
}

function asStringHeaders(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)]));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

