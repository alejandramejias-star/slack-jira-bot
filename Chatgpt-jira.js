import 'dotenv/config';
import express from "express";
import bodyParser from "body-parser";
import OpenAI from "openai";
import fetch from "node-fetch";

const app = express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const JIRA_URL = process.env.JIRA_URL;
const JIRA_EMAIL = process.env.JIRA_EMAIL;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;
const JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY;
const SLACK_BOT_USER_ID = process.env.SLACK_BOT_USER_ID;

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
    const res = await fetch(`${JIRA_URL}/rest/api/3/issue/${issueId}/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "X-Atlassian-Token": "no-check",
      },
      body: file, // ⚠️ aquí hay que pasar el stream real del archivo
    });

    if (!res.ok) {
      console.error("Error subiendo adjunto:", await res.text());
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
  const body = req.body;

  if (body.type === "url_verification") {
    return res.send({ challenge: body.challenge });
  }

  if (body.event) {
    const event = body.event;

    if (event.user === SLACK_BOT_USER_ID) {
      return res.status(200).send();
    }

    if (event.type === "app_mention" && event.text) {
      try {
        const prompt = event.text.replace(/<@[^>]+>/, "").trim();
        const ticket = await generarTicket(prompt);
        const jiraResponse = await crearTicket(ticket);

        // si vienen archivos, adjuntarlos
        if (event.files && event.files.length > 0) {
          await subirAdjuntos(jiraResponse.id, event.files);
        }

        res.send(`✅ Ticket creado en Jira: ${jiraResponse.key}`);
      } catch (err) {
        console.error("Error procesando evento de Slack:", err.message);
        res.status(200).send("❌ Error: " + err.message);
      }
    } else {
      res.status(200).send();
    }
  } else {
    res.status(200).send();
  }
});

// --- Levantar servidor ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor escuchando en puerto ${PORT}`);
});
