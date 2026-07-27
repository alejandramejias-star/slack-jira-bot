#!/usr/bin/env node
import "dotenv/config";
import { procesarReporte } from "./lib/ticket-processor.js";

const args = process.argv.slice(2);
const getArg = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : null;
};

const texto = getArg("--text") || process.env.SLACK_MESSAGE_TEXT || "";
const channel = getArg("--channel") || process.env.SLACK_CHANNEL_ID || "";
const messageTs = getArg("--ts") || process.env.SLACK_MESSAGE_TS || "";
const threadTs = getArg("--thread-ts") || process.env.SLACK_THREAD_TS || messageTs;
const imagen = getArg("--imagen") || "";
const forzar = args.includes("--forzar");
const dryRun = args.includes("--dry-run");

if (!texto || !channel || !messageTs) {
  console.error("Uso: node process-report.js --text '...' --channel Cxxx --ts 123.456 [--thread-ts] [--imagen '...'] [--forzar] [--dry-run]");
  process.exit(1);
}

if (dryRun) {
  const { clasificarReporte, armarDescripcion } = await import("./lib/ticket-processor.js");
  const clasificacion = clasificarReporte({ texto, imagenDescripcion: imagen });
  const description = armarDescripcion({
    slackPermalink: `https://slack.com/archives/${channel}/p${messageTs.replace(".", "")}`,
    imagenDescripcion: imagen,
    texto,
  });
  console.log(JSON.stringify({ clasificacion, description }, null, 2));
  process.exit(0);
}

try {
  const result = await procesarReporte({
    texto,
    channel,
    messageTs,
    threadTs,
    imagenDescripcion: imagen,
    forzarCreacion: forzar,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
