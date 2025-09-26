import 'dotenv/config';
import express from "express";
import bodyParser from "body-parser";
import OpenAI from "openai";
import fetch from "node-fetch";
import FormData from "form-data";
import { Readable } from "stream";

const app = express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

// Healthcheck (Render)
app.get("/healthz", (_, res) => res.status(200).send("ok"));

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const {
  JIRA_URL,
  JIRA_EMAIL,
  JIRA_API_TOKEN,
  JIRA_PROJECT_KEY,
  SLACK_BOT_USER_ID,
  SLACK_BOT_TOKEN,
} = process.env;

// -------- Helpers
function yaEstaFormateado(texto) {
  const patrones = [/Resumen/i, /Descripción/i, /Pasos/i, /Resultado/i];
  return patrones.some(p => p.test(texto));
}

function parsearDescripcionADF(texto) {
  const lineas = texto.split("\n").map(l => l.trim()).filter(Boolean);
  const adfContent = [];

  for (let linea of lineas) {
    if (/^##/.test(linea) || /^(Resumen|Descripción|Pasos|Resultado|Adjuntos)/i.test(linea)) {
      adfContent.push({
        type: "paragraph",
        content: [{ type: "text", text: linea.replace(/^##\s*/, ""), marks: [{ type: "strong" }] }],
      });
    } else {
      adfContent.push({ type: "paragraph", content: [{ type: "text", text: linea }] });
    }
  }

  return { type: "doc", version: 1, content: adfContent };
}

// -------- Core
async function generarTicket(prompt) {
  if (yaEstaFormateado(prompt)) {
    const lineas = prompt.split("\n").map(l => l.trim()).filter(Boolean);
    const summaryLinea = lineas.find(l => l.includes("[") && l.includes("]"));
    let summary = summaryLinea || lineas[0];
    if (summary.length > 255) summary = summary.slice(0, 252) + "...";
    const description = lineas.filter(l => l !== summaryLinea).join("\n");
    return { summary, description, issuetype: "Bug" };
  }

  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [{
      role: "user",
      content: `Eres un analista de control de calidad experimentado con amplios conocimientos sobre seguimiento de errores y documentación de incidencias, especialmente en Jira. Busco tu experiencia para transformar descripciones imprecisas de errores acompañadas de imágenes en tickets de Jira totalmente detallados, precisos y bien estructurados, redactados en un español argentino impecable.

Tu tarea es transformar descripciones imprecisas de errores (acompañadas o no de imágenes) en tickets de Jira completos, claros y estructurados, listos para que los equipos de desarrollo puedan clasificarlos y resolverlos sin ambigüedades.

Aproveche su experiencia avanzada en informes de problemas y matices lingüísticos para generar tickets de Jira completos que faciliten la clasificación y resolución sin problemas por parte de los equipos de desarrollo.

Asegúrate de que el ticket incluya:

1. Resumen (título del error)
Debe seguir el formato:
[Producto | Pantalla/Módulo/Componente | Área] <descripción breve>

Productos válidos:
Pharma (equipo de Tecnología)
Exty (equipo de IA)
Backoffice Exty (equipo de IA)
Vendors (equipo de IA)

Ejemplos de títulos:
[Pharma | Alert banner | UIUX] El banner de alerta no se oculta automáticamente
[Vendors | Mis pedidos] El nuevo usuario no puede ver la pantalla de inicio
[Backoffice Exty | Admin | Sidebar | Frontend] Al colapsar el sidebar, los íconos no se alinean correctamente

Patrones recomendados:
<tipo de usuario> no puede <realizar una acción>
Cuando <se produce alguna acción>, la <función del sistema> no funciona

2. Descripción detallada
Explica qué ocurre, cómo se detectó y por qué es relevante.
Agrega contexto: si afecta un flujo crítico, experiencia de usuario, performance, etc.

3. Pasos para reproducir el error
Secuencia lógica y numerada.
Ejemplo:
Ingresar con usuario nuevo en el sistema.
Acceder a la sección "Mis pedidos".
Observar que la pantalla queda en blanco.

4. Resultado actual vs. resultado esperado
Comportamiento actual: qué sucede hoy con el error.
Comportamiento esperado: cómo debería funcionar.

5. Adjuntos
Capturas de pantalla, videos o referencias a imágenes provistas.

6. Estilo
Redacción clara, profesional y en español argentino.
Terminología consistente con las convenciones de Jira.

⚠️ Devuelve ÚNICAMENTE un JSON válido con este formato:
{"summary":"...","description":"...","issuetype":"Bug"}

Texto a transformar: "${prompt}"
`
    }],
    response_format: { type: "json_object" },
  });

  return JSON.parse(response.choices[0].message.content);
}

async function crearTicket(ticket) {
  const url = `${JIRA_URL}/rest/api/3/issue`;
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");

  const body = {
    fields: {
      project: { key: JIRA_PROJECT_KEY },
      summary: ticket.summary,
      description: parsearDescripcionADF(ticket.description),
      issuetype: { name: ticket.issuetype },
    },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { id, key, ... }
}

async function subirAdjuntos(issueId, files) {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");
  for (const file of files || []) {
    try {
      const slackRes = await fetch(file.url_private, {
        headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` },
      });
      if (!slackRes.ok) {
        console.error("No pude descargar el archivo desde Slack:", await slackRes.text());
        continue;
      }
      const buffer = await slackRes.buffer();

      const form = new FormData();
      form.append("file", Readable.from(buffer), { filename: file.name || "adjunto" });

      const jiraRes = await fetch(`${JIRA_URL}/rest/api/3/issue/${issueId}/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "X-Atlassian-Token": "no-check",
          ...form.getHeaders(),
        },
        body: form,
      });

      if (!jiraRes.ok) {
        console.error("Error subiendo adjunto a Jira:", await jiraRes.text());
      } else {
        console.log(`📎 Adjunto subido a ${issueId}: ${file.name}`);
      }
    } catch (e) {
      console.error("Error procesando adjunto:", e.message);
    }
  }
}

// -------- Slash command (/jira-bug)
app.post("/slack/jira-bug", async (req, res) => {
  const { text, response_url, user_name } = req.body;

  res.status(200).send(`⏳ ${user_name}, creando el ticket…`);

  (async () => {
    try {
      const ticket = await generarTicket(text || "");
      const jira = await crearTicket(ticket);
      await fetch(response_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          response_type: "in_channel",
          text: `✅ Ticket creado: *${jira.key}*`,
        }),
      });
    } catch (err) {
      console.error("Slash error:", err.message);
      await fetch(response_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          response_type: "ephemeral",
          text: `❌ Error al crear el ticket: ${err.message}`,
        }),
      });
    }
  })();
});

// -------- Event Subscriptions (@jira-bot …)
app.post("/slack/events", (req, res) => {
  const { type, challenge, event } = req.body;

  if (type === "url_verification") return res.send({ challenge });

  res.sendStatus(200);

  if (type !== "event_callback" || !event) return;

  if (SLACK_BOT_USER_ID && event.user === SLACK_BOT_USER_ID) return;

  if (event.type === "app_mention" && event.text) {
    (async () => {
      try {
        const prompt = event.text.replace(/<@[^>]+>/, "").trim();
        const ticket = await generarTicket(prompt);
        const jira = await crearTicket(ticket);

        if (event.files?.length) {
          await subirAdjuntos(jira.id, event.files);
        }

        console.log(`✅ Ticket creado por mención: ${jira.key}`);
      } catch (e) {
        console.error("Event error:", e.message);
      }
    })();
  }
});

// -------- Server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor escuchando en puerto ${PORT}`));
