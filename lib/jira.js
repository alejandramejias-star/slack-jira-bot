import fetch from "node-fetch";

const {
  JIRA_URL,
  JIRA_EMAIL,
  JIRA_API_TOKEN,
  JIRA_PROJECT_KEY = "EX",
  JIRA_EPIC_KEY = "EX-9742",
  JIRA_QA_ASSIGNEE_NAME = "Alejandra Mejias",
} = process.env;

function authHeader() {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");
  return { Authorization: `Basic ${auth}`, Accept: "application/json" };
}

async function jiraRequest(path, options = {}) {
  const res = await fetch(`${JIRA_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeader(),
      ...options.headers,
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Jira ${options.method || "GET"} ${path} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

export function parsearDescripcionADF(texto) {
  const lineas = texto.split("\n").map((l) => l.trim()).filter(Boolean);
  const adfContent = [];

  for (const linea of lineas) {
    if (/^##/.test(linea)) {
      adfContent.push({
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: linea.replace(/^##\s*/, "") }],
      });
    } else {
      adfContent.push({
        type: "paragraph",
        content: [{ type: "text", text: linea }],
      });
    }
  }

  return { type: "doc", version: 1, content: adfContent };
}

export async function buscarDuplicados(modulo, palabrasClave) {
  const keyword = palabrasClave[0] || "icono";
  const jql = `project = ${JIRA_PROJECT_KEY} AND parent = ${JIRA_EPIC_KEY} AND summary ~ "${modulo}" AND text ~ "${keyword}" ORDER BY created DESC`;
  const data = await jiraRequest("/rest/api/3/search", {
    method: "POST",
    body: JSON.stringify({
      jql,
      maxResults: 10,
      fields: ["summary", "status"],
    }),
  });
  return (data.issues || []).map((issue) => ({
    key: issue.key,
    summary: issue.fields.summary,
    status: issue.fields.status?.name || "Desconocido",
  }));
}

async function obtenerAccountId(nombre) {
  const data = await jiraRequest(`/rest/api/3/user/search?query=${encodeURIComponent(nombre)}`);
  const match = data.find((u) => u.displayName?.toLowerCase().includes(nombre.split(" ")[0].toLowerCase()));
  return match?.accountId || null;
}

async function obtenerSprintActivo() {
  const boards = await jiraRequest(`/rest/agile/1.0/board?projectKeyOrId=${JIRA_PROJECT_KEY}`);
  const board = boards.values?.[0];
  if (!board) return null;

  const sprints = await jiraRequest(`/rest/agile/1.0/board/${board.id}/sprint?state=active`);
  return sprints.values?.[0] || null;
}

async function obtenerCamposPersonalizados() {
  const fields = await jiraRequest("/rest/api/3/field");
  const byName = (name) => fields.find((f) => f.name?.toLowerCase() === name.toLowerCase());

  return {
    epicLink: byName("Epic Link")?.id,
    qaAssigned: byName("QA Assigned")?.id || fields.find((f) => /qa assigned/i.test(f.name || ""))?.id,
    dispositivo: byName("Dispositivo")?.id || fields.find((f) => /dispositivo/i.test(f.name || ""))?.id,
    sprint: fields.find((f) => f.name === "Sprint")?.id,
  };
}

export async function crearTicketJira({ summary, description, issuetype = "Bug", labels = ["Exty-tester"], dispositivo, area }) {
  const [customFields, qaAccountId, sprint] = await Promise.all([
    obtenerCamposPersonalizados(),
    obtenerAccountId(JIRA_QA_ASSIGNEE_NAME),
    obtenerSprintActivo(),
  ]);

  const fields = {
    project: { key: JIRA_PROJECT_KEY },
    summary,
    description: parsearDescripcionADF(description),
    issuetype: { name: issuetype },
    labels,
  };

  if (customFields.epicLink) {
    fields[customFields.epicLink] = JIRA_EPIC_KEY;
  }

  if (customFields.qaAssigned && qaAccountId) {
    fields[customFields.qaAssigned] = { accountId: qaAccountId };
  }

  if (customFields.dispositivo && dispositivo) {
    fields[customFields.dispositivo] = { value: dispositivo };
  }

  if (customFields.sprint && sprint?.id) {
    fields[customFields.sprint] = sprint.id;
  }

  if (area === "UIUX") {
    const uiuxAccountId = "5c54ab96e7315c40d5f9af22";
    fields.assignee = { accountId: uiuxAccountId };
  }

  return jiraRequest("/rest/api/3/issue", {
    method: "POST",
    body: JSON.stringify({ fields }),
  });
}

export function validarCredenciales() {
  if (!JIRA_URL || !JIRA_EMAIL || !JIRA_API_TOKEN) {
    throw new Error("Faltan credenciales de Jira (JIRA_URL, JIRA_EMAIL, JIRA_API_TOKEN)");
  }
}
