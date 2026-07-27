import fetch from "node-fetch";

const { SLACK_BOT_TOKEN } = process.env;

async function slackRequest(method, body) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Slack ${method} failed: ${data.error}`);
  }
  return data;
}

export function validarCredenciales() {
  if (!SLACK_BOT_TOKEN) {
    throw new Error("Falta SLACK_BOT_TOKEN");
  }
}

export async function obtenerPermalink(channel, messageTs) {
  const data = await slackRequest("chat.getPermalink", { channel, message_ts: messageTs });
  return data.permalink;
}

export async function responderEnHilo(channel, threadTs, text) {
  return slackRequest("chat.postMessage", {
    channel,
    thread_ts: threadTs,
    text,
  });
}
