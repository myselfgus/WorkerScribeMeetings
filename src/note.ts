/**
 * Acabamento da nota SOAP, igual ao montar_nota do atalho ConsultaSOAP:
 * tira a linha "PACIENTE:", põe a data da consulta no título e preenche o campo "Data:".
 */
export function finalizeNote(text: string, dateLabel: string): { patientName: string; note: string } {
  const lines = text.trim().split(/\r?\n/);
  let patientName = "";
  if (lines.length && lines[0]!.trim().toUpperCase().startsWith("PACIENTE:")) {
    patientName = lines.shift()!.split(":").slice(1).join(":").trim();
  }
  while (lines.length && !lines[0]!.trim()) lines.shift();
  const day = /^\d{2}\/\d{2}\/\d{4}/.exec(dateLabel)?.[0] ?? dateLabel;
  if (lines.length) lines[0] = `${day} — ${lines[0]!.trim()}`;
  let note = lines.join("\n");
  let replaced = false;
  note = note.replace(/^Data:.*$/m, () => {
    replaced = true;
    return "Data: " + day;
  });
  if (!replaced && lines.length > 1) note = note.replace("\n", "\nData: " + day + "\n");
  return { patientName, note: note.trimEnd() };
}
