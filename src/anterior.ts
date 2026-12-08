/**
 * Consulta anterior do paciente, para continuidade (o que estava prescrito, o que foi combinado).
 * Procura, da consulta mais recente para trás, a nota SOAP do WSM (<consulta>/wsm/nota-soap.md) e,
 * se não houver, os documentos do WTM (<consulta>/wtm/documentos.md). Vai no contexto dos agentes
 * marcada como consulta anterior — não é fato da consulta atual.
 */
const MAX_TEXTO = 15_000;
const FONTES: Array<[string, string]> = [
  ["wsm/nota-soap.md", "nota SOAP do WSM"],
  ["wtm/documentos.md", "documentos do WTM"],
];

export type ConsultaAnterior = { sessao: string; fonte: string; texto: string };

export async function consultaAnterior(bucket: R2Bucket, patientId: string, session: string): Promise<ConsultaAnterior | null> {
  const prefix = `patients/${patientId}/`;
  const sessoes: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, delimiter: "/", cursor, limit: 1000 });
    for (const p of page.delimitedPrefixes) {
      const s = p.slice(prefix.length).replace(/\/$/, "");
      if (/^\d{4}-\d{2}-\d{2}/.test(s) && s < session) sessoes.push(s);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  sessoes.sort().reverse();
  for (const s of sessoes.slice(0, 6)) {
    for (const [rel, fonte] of FONTES) {
      const o = await bucket.get(prefix + s + "/" + rel);
      if (!o) continue;
      const texto = (await o.text()).trim();
      if (texto) return { sessao: s, fonte, texto: texto.slice(0, MAX_TEXTO) };
    }
  }
  return null;
}
