// AQHA "Approved Show Result Form" — the layout AQHA wants results sent in
// (owner's example, Nov 2026: "AQHA results Spring into the Saddle.xlsx").
// One block per class: "CLASS:" name + number, a three-row heading, the
// placed horses (back number, each judge's placing, horse, rego number,
// name, member number), blank numbered rows up to six placings, then
// "ACTUAL ENTRIES IN CLASS". Everything here is pure — the dashboard's
// AqhaResultForm.js loads the data and hands it in — so it can be tested
// without a browser.
import { isPlacingMode, isDq } from "./showPrint";

export const AQHA_FORM_MIN_ROWS = 7; // six numbered placings + one spare, as on the form

const clubKey = (club) => String(club ?? "").toUpperCase().replace(/[^A-Z]/g, "");
const asNumberIfDigits = (v) => {
  const text = String(v ?? "").trim();
  return /^\d+$/.test(text) && text.length < 12 ? Number(text) : text;
};

// One judge's placings for a class: Map(entry id → place number | "DQ").
// Placing-style classes hold the place itself; scored classes are ranked by
// score (highest first). A judge who gave no result isn't in the map.
export function judgePlacings(cls, key) {
  const placing = isPlacingMode(cls);
  const active = (cls?.entries ?? [])
    .filter((e) => !e.scratched)
    .sort((a, b) => (a.draw_order ?? 0) - (b.draw_order ?? 0));
  const out = new Map();
  active
    .filter((e) => e[key] != null && !isDq(e[key]))
    .sort((a, b) => (placing ? a[key] - b[key] : b[key] - a[key]))
    .forEach((e, i) => out.set(e.id, placing ? Math.round(e[key]) : i + 1));
  active.filter((e) => isDq(e[key])).forEach((e) => out.set(e.id, "DQ"));
  return out;
}

// The registration number for the form's "HORSE REGO NUMBER" column: the
// AQHA number when the horse has one, else its Paint number ("PH 16792", as
// on the club's example), else whatever association it does have.
export function horseRego(regs) {
  const list = (regs ?? [])
    .map((r) => ({ club: clubKey(r.club), label: String(r.club ?? "").trim(), number: String(r.registration_number ?? r.number ?? "").trim() }))
    .filter((r) => r.number);
  const aqha = list.find((r) => r.club === "AQHA");
  if (aqha) return aqha.number;
  const paint = list.find((r) => r.club === "PHAA" || r.club === "APHA");
  if (paint) return /^\d/.test(paint.number) ? `PH ${paint.number}` : paint.number;
  const other = list[0];
  return other ? `${other.label} ${other.number}` : "";
}

// Did any class get a second judge's results?
export const hasSecondJudge = (classes) =>
  (classes ?? []).some((c) => c.judge2 || (c.entries ?? []).some((e) => e.score2 != null));

// The rows of one class block. `lookup` = { horse(back) → {name, owner,
// horse_registrations}, aqhaNumber(name) }. `names` = "exhibitor" (the
// club's example: the person who showed the horse goes in the Owners Name
// column) | "owner" (registered owner there, exhibitor under Youth, A/O).
export function classFormRows(cls, lookup, names = "exhibitor") {
  const p1 = judgePlacings(cls, "score");
  const p2 = judgePlacings(cls, "score2");
  const rank = (v) => (v == null ? 8e9 : v === "DQ" ? 9e9 : v);
  const placed = (cls?.entries ?? [])
    .filter((e) => !e.scratched && (p1.has(e.id) || p2.has(e.id)))
    .sort((a, b) =>
      rank(p1.get(a.id)) - rank(p1.get(b.id))
      || rank(p2.get(a.id)) - rank(p2.get(b.id))
      || (a.draw_order ?? 0) - (b.draw_order ?? 0));
  return placed.map((e) => {
    const h = lookup?.horse?.(e.back_number) ?? null;
    const owner = String(h?.owner ?? "").trim();
    const exhibitor = String(e.exhibitor ?? "").trim();
    const first = names === "owner" ? owner : (exhibitor || owner);
    const second = names === "owner" ? exhibitor : "";
    const numberOf = (person) => (person ? String(lookup?.aqhaNumber?.(person) ?? "").trim() : "");
    return {
      back: e.back_number,
      j1: p1.get(e.id) ?? null,
      j2: p2.get(e.id) ?? null,
      horse: String(e.horse ?? "").trim() || String(h?.name ?? "").trim(),
      rego: horseRego(h?.horse_registrations),
      owner,
      ownerNo: numberOf(owner),
      exhibitor,
      exhibitorNo: numberOf(exhibitor),
      name: first,
      memberNo: numberOf(first),
      aoName: second,
      aoNo: numberOf(second),
    };
  });
}

export const actualEntries = (cls) => (cls?.entries ?? []).filter((e) => !e.scratched).length;

// "Sunday 26 September 2026" (and "… – Monday 27 September 2026").
export function formDate(event) {
  const one = (iso) => {
    if (!iso) return "";
    const d = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(d.getTime())) return String(iso);
    const wd = d.toLocaleDateString("en-AU", { weekday: "long" });
    const rest = d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
    return `${wd} ${rest}`;
  };
  const a = one(event?.starts_on);
  const b = event?.ends_on && event.ends_on !== event.starts_on ? one(event.ends_on) : "";
  return b ? `${a} – ${b}` : a;
}

// ---------------------------------------------------------------- workbook

const COLS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
const THIN = { style: "thin", color: { rgb: "000000" } };
const WHITE = { patternType: "solid", fgColor: { rgb: "FFFFFF" } };
const ARIAL = (sz = 10, bold = false) => ({ name: "Arial", sz, bold });
const TIMES = (sz = 12, bold = true) => ({ name: "Times New Roman", sz, bold });
const box = (sides) => Object.fromEntries([...sides].map((s) => [{ L: "left", R: "right", T: "top", B: "bottom" }[s], THIN]));

// header = { showType, affiliate, judge1, judge2, location, date }
// blocks = [{ num, name, rows: classFormRows(...), entries }]
export function buildAqhaSheet(XLSX, { header, blocks, twoJudges }) {
  const ws = {};
  const heights = [];
  let maxRow = 0;
  const put = (col, row, value, style = {}) => {
    const ref = `${col}${row}`;
    const filled = col <= "H"; // the example fills A–H white; I and J are left plain
    const s = { font: ARIAL(), ...(filled ? { fill: WHITE } : {}), ...style };
    const empty = value == null || value === "";
    ws[ref] = typeof value === "number" ? { t: "n", v: value, s } : { t: "s", v: empty ? "" : String(value), s };
    if (row > maxRow) maxRow = row;
  };
  const blankRow = (row, h = 12.75) => { for (const c of COLS.slice(0, 8)) put(c, row, ""); heights[row] = h; };

  // Title rows (1–6), exactly where the example has them.
  for (let r = 1; r <= 6; r++) blankRow(r, r === 1 ? 18 : r === 2 ? 18.75 : r === 3 ? 12.75 : 15.75);
  const bottom = { vertical: "bottom" };
  put("E", 1, "AUSTRALIAN QUARTER HORSE ASSOCIATION", { font: ARIAL(14, true), alignment: bottom });
  put("F", 2, "APPROVED SHOW RESULT FORM", { font: TIMES(14), alignment: bottom });
  put("F", 4, header.showType ?? "", { font: TIMES(12, false), alignment: { horizontal: "center", vertical: "bottom" } });
  const judges = [header.judge1, twoJudges ? header.judge2 : ""].map((x) => String(x ?? "").trim()).filter(Boolean);
  const left = { horizontal: "left", vertical: "bottom" };
  put("H", 4, `Judges Name: ${judges.join(" and ")}`, { font: TIMES(), alignment: left });
  put("D", 5, "Affiliate: ", { font: TIMES(), alignment: left });
  put("F", 5, header.affiliate ?? "");
  put("H", 5, `Location: ${header.location ?? ""}`, { font: TIMES(), alignment: left });
  put("F", 6, twoJudges ? `Judge 1: ${header.judge1 ?? ""}` : `Judge: ${header.judge1 ?? ""}`);
  put("H", 6, `Date: ${header.date ?? ""}`, { font: TIMES(), alignment: left });

  const centre = { horizontal: "center", vertical: "bottom" };
  const head = (sz) => ({ font: TIMES(sz), alignment: centre });
  const breaks = [];
  let row = 7;
  blocks.forEach((block, index) => {
    // A page holds two class blocks; start a new page before every third.
    if (index > 0 && index % 2 === 0) breaks.push(row - 1);

    // CLASS: name number
    blankRow(row, 15.75);
    put("C", row, "CLASS: ", { font: TIMES(), alignment: centre });
    put("D", row, block.name ?? "");
    put("E", row, block.num == null ? "" : asNumberIfDigits(block.num));
    if (index === 0 && twoJudges) put("F", row, `Judge 2: ${header.judge2 ?? ""}`);
    blankRow(row + 1);

    // Three heading rows.
    const h1 = row + 2, h2 = row + 3, h3 = row + 4;
    [h1, h2, h3].forEach((r) => { heights[r] = 12.75; });
    put("A", h1, ""); put("A", h2, "");
    const top = { ...head(8), border: box("LRT") };
    put("B", h1, twoJudges ? "PLACING" : "", top);
    put("C", h1, "PLACING", top);
    put("D", h1, "HORSES NAME IN FULL", top);
    put("E", h1, "HORSE ", top);
    put("F", h1, "OWNERS NAME", top);
    put("G", h1, "MEMBER", top);
    put("H", h1, "YOUTH, A/O NAME", top);
    put("I", h1, "YOUTH", top);
    put("J", h1, "OFFICE", { ...head(8), border: box("RT") });
    const mid = (sz, bold = true) => ({ font: ARIAL(sz, bold), alignment: centre, border: box("LR") });
    put("B", h2, twoJudges ? "J1" : "", mid(10));
    put("C", h2, twoJudges ? "J2" : "", mid(10));
    put("D", h2, "", mid(10));
    put("E", h2, "REGO", mid(8));
    put("F", h2, "", mid(10));
    put("G", h2, "NUMBER", mid(8));
    put("H", h2, "", mid(10));
    put("I", h2, "A/O NO.", { ...head(8), border: box("LR") });
    put("J", h2, "USE", { ...head(8), border: box("R") });
    put("A", h3, "Back Number", { font: ARIAL(8), alignment: bottom, border: box("LRTB") });
    for (const c of COLS.slice(1, 9)) put(c, h3, c === "E" ? "NUMBER" : "", { font: ARIAL(c === "E" ? 8 : 10, c === "E"), alignment: centre, border: box("LRB") });
    put("J", h3, "", { alignment: centre, border: box("RB") });

    // Placing rows: the placed horses, then the form's numbered blank rows.
    const count = Math.max(AQHA_FORM_MIN_ROWS, block.rows.length);
    const cell = { alignment: bottom, border: box("LRTB") };
    const val = (v) => (v == null ? "" : typeof v === "number" ? v : asNumberIfDigits(v));
    for (let i = 0; i < count; i++) {
      const r = h3 + 1 + i;
      heights[r] = 15;
      const x = block.rows[i];
      if (x) {
        put("A", r, val(x.back), cell);
        // One judge: the placing sits in the form's own PLACING column (C).
        put("B", r, twoJudges ? val(x.j1) : "", cell);
        put("C", r, twoJudges ? val(x.j2) : val(x.j1 ?? x.j2), cell);
        put("D", r, x.horse, cell);
        put("E", r, x.rego, cell);
        put("F", r, x.name, cell);
        put("G", r, val(x.memberNo), cell);
        put("H", r, x.aoName, cell);
        put("I", r, val(x.aoNo), cell);
        put("J", r, "", cell);
      } else {
        // Unused rows keep the form's printed placing number (1–6).
        for (const c of COLS) put(c, r, c === "C" && i < 6 ? i + 1 : "", cell);
      }
    }

    const after = h3 + 1 + count;
    blankRow(after);
    blankRow(after + 1);
    put("H", after + 1, "ACTUAL ENTRIES IN CLASS", { font: ARIAL(10, true), alignment: bottom, border: box("LTB") });
    put("I", after + 1, block.entries ?? 0, { font: ARIAL(10, true), alignment: bottom, border: box("LRTB") });
    blankRow(after + 2);
    row = after + 3;
  });

  ws["!ref"] = `A1:J${Math.max(maxRow, 7)}`;
  ws["!cols"] = [10.38, 8, 8, 27.75, 11, 27.63, 9, 27.88, 8, 8].map((wch) => ({ wch }));
  ws["!rows"] = Array.from({ length: maxRow }, (_, i) => ({ hpt: heights[i + 1] ?? 12.75 }));
  ws["!margins"] = { left: 0.4, right: 0.4, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 };
  return { ws, breaks };
}

// The example's second sheet: one line per horse + exhibitor on the form,
// with the numbers the site holds — a checking list for the secretary.
export function buildLookupSheet(XLSX, blocks) {
  const seen = new Set();
  const rows = [["Back Number", "Horse Name", "Rego Number", "Owners Name", "Memb Number", "Exhibitors Name", "Membership Number"]];
  for (const block of blocks) {
    for (const x of block.rows) {
      const key = `${x.back}|${String(x.exhibitor).toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push([x.back ?? "", x.horse, x.rego, x.owner, asNumberIfDigits(x.ownerNo), x.exhibitor, asNumberIfDigits(x.exhibitorNo)]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [13, 28, 14, 26, 14, 26, 20].map((wch) => ({ wch }));
  for (let c = 0; c < 7; c++) {
    const ref = XLSX.utils.encode_cell({ r: 0, c });
    if (ws[ref]) ws[ref].s = { font: { bold: true } };
  }
  return ws;
}

// The spreadsheet library can't write "print landscape, fit to one page
// wide, new page every two classes", so those few settings are added to the
// finished file. Returns the original bytes untouched if anything about the
// file isn't as expected — a plain workbook beats a broken one.
export function withPrintSetup(XLSX, bytes, breaks = []) {
  try {
    const zip = XLSX.CFB.read(bytes, { type: "array" });
    const entry = zip.FileIndex.find((f, i) => /xl\/worksheets\/sheet1\.xml$/.test(zip.FullPaths[i]));
    if (!entry) return bytes;
    const decode = (content) => new TextDecoder("utf-8").decode(content instanceof Uint8Array ? content : Uint8Array.from(content));
    let xml = decode(entry.content);
    const margins = xml.match(/<pageMargins[^>]*\/>/);
    if (!margins || xml.includes("<pageSetup") || xml.includes("<rowBreaks")) return bytes;
    const rowBreaks = breaks.length
      ? `<rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.map((r) => `<brk id="${r}" max="16383" man="1"/>`).join("")}</rowBreaks>`
      : "";
    xml = xml.replace(margins[0], `${margins[0]}<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>${rowBreaks}`);
    const fit = '<pageSetUpPr fitToPage="1"/>';
    if (/<sheetPr\s*\/>/.test(xml)) xml = xml.replace(/<sheetPr\s*\/>/, `<sheetPr>${fit}</sheetPr>`);
    else if (/<sheetPr[^>]*>/.test(xml)) {
      if (xml.includes("<pageSetUpPr")) return bytes;
      xml = xml.replace("</sheetPr>", `${fit}</sheetPr>`);
    } else {
      xml = xml.replace(/(<worksheet[^>]*>)/, `$1<sheetPr>${fit}</sheetPr>`);
    }
    const encoded = new TextEncoder().encode(xml);
    entry.content = encoded;
    entry.size = encoded.length;
    const out = XLSX.CFB.write(zip, { fileType: "zip", type: "array" });
    return out instanceof Uint8Array ? out : new Uint8Array(out);
  } catch {
    return bytes;
  }
}
