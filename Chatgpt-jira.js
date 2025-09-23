import 'dotenv/config';
import express from "express";
import bodyParser from "body-parser";
import OpenAI from "openai";
import fetch from "node-fetch";
import FormData from "form-data";

const app = express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const JIRA_URL = process.env.JIRA_URL;
const JIRA_EMAIL = process.env.JIRA_EMAIL;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;
const JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY;
const SLACK_BOT_USER_ID = process.env.SLACK_BOT_USER_ID;
const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;

// --- Helpers ---
function yaEstaFormateado(texto) {
  const patrones = [/Resumen/i, /Descripción/i, /Pasos/i, /Resultado/i];
  return patrones.some(p => p.test(texto));
}

// Parsear la descripción a formato Atlassian (ADF)
function parsearDescripcionADF(texto) {
  const lineas = texto.split("\n").map(l => l.trim()).filter(Boolean);

  const adfContent = [];
  for (let linea of lineas) {
    if (/^##/.test(linea) || /^(Resumen|Descripción|Pasos|Resultado|Adjuntos)/i.test(linea)) {
      adfContent.push({
        type: "paragraph",
        content: [
          {
            type: "text",
            text: linea.replace(/^##\s*/, ""),
            marks: [{ type: "strong" }],
          },
        ],
      });
    } else {
      adfContent.push({
        type: "paragraph",
        content: [{ type: "text", text: linea }],
      });
    }
  }

  return {
    type: "doc",
    version: 1,
    content: adfContent,
  };
}

// --- Generar ticket ---
async function generarTicket(prompt) {
  if (yaEstaFormateado(prompt)) {
    const lineas = prompt.split("\n").map(l => l.trim()).filter(Boolean);
    let summaryLinea = lineas.find(l => l.includes("[") && l.includes("]"));
    let summary = summaryLinea ? summaryLinea : lineas[0];

    if (summary.length > 255) {
      summary = summary.slice(0, 252) + "...";
    }

    let description = lineas.filter(l => l !== summaryLinea).join("\n");

    return {
      summary,
      description,
      issuetype: "Bug",
    };
  } else {
    const response = await openai.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [
        {
          role: "user",
          content: `Eres un analista de control de calidad experto en seguimiento de errores y documentación de incidencias en Jira, con amplios conocimientos en redacción técnica en español argentino.

Tu tarea es transformar descripciones imprecisas de errores (acompañadas o no de imágenes) en tickets de Jira completos, claros y estructurados, listos para que los equipos de desarrollo puedan clasificarlos y resolverlos sin ambigüedades.

1. Resumen (título del error)
Debe seguir el formato:
[Producto | Pantalla/Módulo/Componente | Área] <descripción breve>

Productos válidos:
Pharma (equipo de Tecnología)
Exty (equipo de IA)

Ejemplos de títulos:
[Pharma | Alert banner | Frontend] El banner de alerta no se oculta automáticamente
[Exty | Admin | Sidebar | Frontend] Al colapsar el sidebar, los íconos no se alinean correctamente

2. Descripción detallada
Explica qué ocurre, cómo se detectó y por qué es relevante.
Agrega contexto: si afecta un flujo crítico, experiencia de usuario, performance, etc.

3. Pasos para reproducir el error
Secuencia lógica y numerada.

4. Resultado actual vs. resultado esperado

5. Adjuntos
Capturas de pantalla, videos o referencias a imágenes provistas.

6. Estilo
Redacción clara, profesional y en español argentino.
Terminología consistente con las convenciones de Jira.

Texto a transformar:
"${prompt}"`,
        },
      ],
      response_format: { type: "json_object" },
    });

    return JSON.parse(response.choices[0].message.content);
  }
}

// --- Crear en Jira ---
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
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(await res.text());
  }

  return res.json();
}

// --- Subir adjuntos a Jira ---
async function subirAdjuntos(issueId, files) {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");

  for (const file of files) {
    try {
      // 1. Descargar archivo desde Slack
      const slackRes = await fetch(file.url_private, {
        headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` }
      });

      if (!slackRes.ok) {
        console.error("No pude descargar el archivo desde Slack:", await slackRes.text());
        continue;
      }

      const buffer = await slackRes.buffer();

      // 2. Preparar form-data para Jira
      const form = new FormData();
      form.append("file", buffer, { filename: file.name });

      // 3. Subir a Jira
      const jiraRes = await fetch(`${JIRA_URL}/rest/api/3/issue/${issueId}/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "X-Atlassian-Token": "no-check",
          ...form.getHeaders()
        },
        body: form
      });

      if (!jiraRes.ok) {
        console.error("Error subiendo adjunto a Jira:", await jiraRes.text());
      }
    } catch (err) {
      console.error("Error procesando adjunto:", err.message);
    }
  }
}

// --- Slash Command (/jira-bug) ---
app.post("/slack/jira-bug", async (req, res) => {
  const prompt = req.body.text;

  try {
    const ticket = await generarTicket(prompt);
    const jiraResponse = await crearTicket(ticket);

    res.send(`✅ Ticket creado en Jira: ${jiraResponse.key}`);
  } catch (err) {
    console.error("Error al crear ticket en Jira:", err.message);
    res.status(200).send("❌ Error al crear el ticket: " + err.message);
  }
});

// --- Event Subscriptions (para @jirabot) ---
app.post("/slack/events", async (req, res) => {
  const { type, challenge, event } = req.body;

  if (type === "url_verification") {
    return res.send({ challenge });
  }

  if (type === "event_callback") {
    if (event.type === "app_mention" && event.user !== SLACK_BOT_USER_ID) {
      try {
        const prompt = event.text.replace(/<@[^>]+>/, "").trim();

        const ticket = await generarTicket(prompt);
        const jiraResponse = await crearTicket(ticket);

        if (event.files && event.files.length > 0) {
          await subirAdjuntos(jiraResponse.id, event.files);
        }

        console.log(`✅ Ticket creado: ${jiraResponse.key}`);
      } catch (err) {
        console.error("Error procesando evento:", err.message);
      }
    }
  }

  res.sendStatus(200);
});

// --- Levantar servidor ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});