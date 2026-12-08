const s = require("@iconify-json/solar/icons.json");
const fs = require("fs");
// "Gerar documentos": stars (o magic-stick da Solar não usa o mesmo invólucro de traço).
const MAP = {
  "users-group-rounded": "users-group-rounded",
  "microphone": "microphone",
  "document-text": "document-text",
  "clock-circle": "clock-circle",
  "check-circle": "check-circle",
  "magic-stick": "stars",
  "copy": "copy",
  "download": "download-minimalistic",
  "refresh": "refresh",
  "alt-arrow-left": "alt-arrow-left",
  "danger-triangle": "danger-triangle",
};
const out = {};
for (const [key, solar] of Object.entries(MAP)) {
  const icon = s.icons[solar + "-line-duotone"];
  if (!icon) throw new Error("missing " + solar);
  let body = icon.body.trim();
  const m = /^<g fill="none" stroke="currentColor"[^>]*>([\s\S]*)<\/g>$/.exec(body);
  if (!m) throw new Error("unexpected wrapper in " + solar + ": " + body.slice(0, 80));
  let inner = m[1];
  // <g opacity=".5"> aninhado: passa a opacidade para cada filho
  inner = inner.replace(/<g opacity="\.5">([\s\S]*?)<\/g>/g, (_, kids) => kids.replace(/<(path|circle|ellipse|line|rect)\b/g, '<$1 opacity=".5"'));
  if (/<g\b/.test(inner)) throw new Error("nested g left in " + solar);
  out[key] = inner;
}
const src = fs.readFileSync(process.argv[2], "utf8");
const start = src.indexOf("const ICON_BODIES = {");
const end = src.indexOf("};", start) + 2;
const gen = "// Gerado de @iconify-json/solar (Solar Line Duotone, 480 Design, CC BY 4.0) por scripts/gen-icons.cjs.\nconst ICON_BODIES = " + JSON.stringify(out, null, 2) + ";";
fs.writeFileSync(process.argv[2], src.slice(0, start) + gen + src.slice(end));
console.log("magic:", MAP["magic-stick"], "icons:", Object.keys(out).length);
