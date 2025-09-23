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
const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;

// --- Helpers ---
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
        content: [{ type: "text", text: linea.replace(/^##\s*/, ""), marks: [{ type: "strong" }] }]
      });
    } else {
      adfContent.push({ type: "paragraph", content: [{ type: "text", text: linea }] });
    }
  }

  return { type: "doc", version: 1, content: adfContent };
}

// --- Generar ticket con GPT ---
async function generarTicket(prompt) {
  if (yaEstaFormateado(prompt)) {
    const lineas = prompt.split("\n").map(l => l.trim()).filter(Boolean);
    let summaryLinea = lineas.find(l => l.includes("[") && l.includes("]"));
    let summary = summaryLinea ? summaryLinea : lineas[0];
    if (summary.length > 255) summary = summary.slice(0, 252) + "...";

    let description = lineas.filter(l => l !== summaryLinea).join("\n");

    return { summary, description, issuetype: "Bug" };
  } else {
    const response = await openai.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [{
        role: "user",
        content: `
@jira-bot

## Resumen  
[Producto | Pantalla/Módulo/Componente | Área] <descripción breve>

## Descripción detallada  
<explicación con contexto>

## Pasos para reproducir el error  
1. Paso uno  
2. Paso dos  
3. Paso tres  

## Resultado actual vs. resultado esperado  
**Comportamiento actual:** ...  
**Comportamiento esperado:** ...

## Adjuntos  
Si hay imágenes o videos, indicá aquí.

Texto a convertir: "${prompt}"
`
      }]
    });

    const formatted = response.choices[0].message.content;
    let summaryMatch = formatted.match(/\[(.*?)\]/);
    let summary = summaryMatch
      ? summaryMatch[0] + " " + formatted.split("\n")[1].trim()
      : "Ticket generado";
    if (summary.length > 255) summary = summary.slice(0, 252) + "...";

    return { summary, description: formatted, issuetype: "Bug" };
  }
}

// --- Crear ticket en Jira ---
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

  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// --- Subir adjuntos a Jira ---
async function subirAdjunto(issueKey, fileUrl, fileName) {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");

  // Descargar el archivo desde Slack
  const fileRes = await fetch(fileUrl, {
    headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` }
  });

  if (!fileRes.ok) throw new Error("No se pudo descargar el archivo desde Slack");

  const buffer = await fileRes.arrayBuffer();

  // Subir a Jira
  const jiraRes = await fetch(`${JIRA_URL}/rest/api/3/issue/${issueKey}/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "X-Atlassian-Token": "no-check",
    },
    body: buffer,
  });

  if (!jiraRes.ok) throw new Error(await jiraRes.text());
  return jiraRes.json();
}

// --- Endpoint para slash command ---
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

// --- Endpoint para eventos de Slack (con archivos adjuntos) ---
app.post("/slack/events", async (req, res) => {
  const event = req.body.event;

  // Slack challenge (verificación inicial)
  if (req.body.type === "url_verification") {
    return res.send(req.body.challenge);
  }

  if (event && event.files && event.files.length > 0) {
    try {
      const prompt = event.text || "Ticket generado desde Slack con adjunto";
      const ticket = await generarTicket(prompt);
      const jiraResponse = await crearTicket(ticket);

      for (let file of event.files) {
        await subirAdjunto(jiraResponse.key, file.url_private, file.name);
      }

      res.send("✅ Ticket con adjunto creado en Jira: " + jiraResponse.key);
    } catch (err) {
      console.error("Error procesando adjunto:", err.message);
      res.status(200).send("❌ Error procesando adjunto: " + err.message);
    }
  } else {
    res.send("⚠️ No se encontraron adjuntos en el mensaje");
  }
});

// --- Server ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor escuchando en puerto ${PORT}`));

