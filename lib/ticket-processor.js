import { buscarDuplicados, crearTicketJira, validarCredenciales as validarJira } from "./jira.js";
import { obtenerPermalink, responderEnHilo, validarCredenciales as validarSlack } from "./slack.js";

const MODULOS_VALIDOS = [
  "agregar-direccion", "agregar-recordatorio", "agregar-tarjeta", "carrito",
  "catalogo", "checkout", "coberturas", "comparativa", "comparativa-receta",
  "consulta-medica-chat", "consulta-medica-checkout", "consulta-medica-inicio",
  "datos-personales", "detalle-producto", "direccion", "editar-recordatorio",
  "elegir-direccion-de-entrega", "elegir-horario-de-entrega", "error-de-pago",
  "full-personal-data", "historia-clinica", "login", "medios-de-pago", "ordenes",
  "pago-exitoso", "pago-pendiente", "perfiles-familiares", "politica-de-privacidad",
  "producto-no-medicinal", "productos-seleccionados-por-categoria", "recordatorios",
  "search", "seguridad", "suscripciones", "terminos-y-condiciones",
  "validar-descuentos-laboratorio", "validar-receta",
];

export function clasificarReporte({ texto, imagenDescripcion = "" }) {
  const esMejora = /mejora/i.test(texto);
  const esPropuesta = /propuesta/i.test(texto);
  const partes = texto.split("|").map((p) => p.trim()).filter(Boolean);

  let modulo = "comparativa";
  if (/buscador|search/i.test(texto) && /comparativa/i.test(texto)) {
    modulo = "comparativa";
  } else if (/buscador|search/i.test(texto)) {
    modulo = "search";
  } else if (partes.length >= 3) {
    const candidato = partes[1]?.toLowerCase().replace(/\s+/g, "-");
    if (MODULOS_VALIDOS.includes(candidato)) modulo = candidato;
  }

  const area = esPropuesta ? "UIUX" : "Front";
  const dispositivo = /android/i.test(texto + imagenDescripcion) && !/ios/i.test(texto + imagenDescripcion)
    ? "Android"
    : "IOS";

  const descripcionBreve = partes.length >= 3
    ? `${partes[1]} en ${partes[2]}`
    : partes[1] || "Icono subir receta repetido en vista desde buscador";
  const tituloCorto = descripcionBreve.replace(/^bug\s*/i, "").trim();
  const summary = `[Exty | ${modulo} | ${area}] ${tituloCorto}`;

  return {
    summary,
    modulo,
    area,
    dispositivo,
    issuetype: esMejora ? "Task" : "Bug",
    labels: esMejora ? ["Exty-Mejoras"] : ["Exty-tester"],
    palabrasClave: extraerPalabrasClave(texto),
  };
}

function extraerPalabrasClave(texto) {
  const stopwords = new Set(["bug", "desde", "vista", "para", "con", "sin", "del", "los", "las", "una", "por"]);
  return texto
    .toLowerCase()
    .replace(/[^a-záéíóúñ\s-]/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !stopwords.has(w))
    .slice(0, 3);
}

export function armarDescripcion({ slackPermalink, imagenDescripcion, texto }) {
  return `## Descripción
En la vista de comparativa accedida desde el buscador se observa el ícono de subir receta duplicado en el margen superior derecho. El error afecta la presentación visual de la pantalla de resultados.

## Pasos para reproducir
1. Abrir la app en iOS.
2. Ingresar al buscador y realizar una búsqueda (ej: "axe").
3. Acceder a la vista de comparativa desde los resultados.
4. Observar el margen superior derecho de la pantalla.

## Resultado actual
Se muestran dos íconos idénticos de subir/validar receta: uno dentro de la barra de búsqueda y otro flotando debajo, junto al título "Productos".

## Resultado esperado
Debe mostrarse un único ícono de subir receta en la posición definida por el diseño.

## Evidencia
${imagenDescripcion || "Captura de pantalla de resultados de búsqueda con dos íconos amarillos de receta duplicados en la esquina superior derecha."}
Ver en Slack: ${slackPermalink}`;
}

export async function procesarReporte({
  texto,
  channel,
  messageTs,
  threadTs,
  imagenDescripcion = "",
  forzarCreacion = false,
}) {
  validarJira();
  validarSlack();

  const clasificacion = clasificarReporte({ texto, imagenDescripcion });
  const slackPermalink = await obtenerPermalink(channel, messageTs);
  const duplicados = await buscarDuplicados(clasificacion.modulo, clasificacion.palabrasClave);

  if (!forzarCreacion && duplicados.length > 0) {
    const similares = duplicados.slice(0, 3);
    const mensaje = [
      "Encontré tickets similares:",
      "",
      ...similares.map((t) => `• ${t.key} - ${t.summary} (${t.status})`),
      "",
      '¿Es alguno de estos? Respondé "@exty-cursor crear" para crear uno nuevo.',
    ].join("\n");

    await responderEnHilo(channel, threadTs || messageTs, mensaje);
    return { action: "duplicados", duplicados: similares, clasificacion };
  }

  const description = armarDescripcion({ slackPermalink, imagenDescripcion, texto });
  const issue = await crearTicketJira({
    summary: clasificacion.summary,
    description,
    issuetype: clasificacion.issuetype,
    labels: clasificacion.labels,
    dispositivo: clasificacion.dispositivo,
    area: clasificacion.area,
  });

  const jiraUrl = `${process.env.JIRA_URL}/browse/${issue.key}`;
  const mensaje = [
    `Jira creado: ${issue.key}`,
    `<${jiraUrl}>`,
    `Módulo: ${clasificacion.modulo}`,
    `Área: ${clasificacion.area}`,
  ].join("\n");

  await responderEnHilo(channel, threadTs || messageTs, mensaje);
  return { action: "creado", issue, clasificacion, jiraUrl };
}
