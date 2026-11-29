"use client";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabaseClient";
import { breedOfClass } from "../../lib/classBreed";
import { hasResult } from "../../lib/showPrint";
import { loadPeopleNumbers } from "./peopleNumbers";
import {
  actualEntries, buildAqhaSheet, buildLookupSheet, classFormRows, formDate, hasSecondJudge, withPrintSetup,
} from "../../lib/aqhaResultForm";

// Staff: the AQHA "Approved Show Result Form" export (owner's example, Nov
// 2026). Opened from the dashboard's "⇩ AQHA result form" button; rendered
// inside the dashboard's modal sheet. Staff tick the AQHA-approved classes
// (the site can't know which classes the show was approved for), check the
// heading details and download a workbook laid out exactly like the form.
// The ticks and heading are remembered in this browser — per event, plus the
// class NAMES ticked last time as the starting point for the next show.

const EVENT_KEY = (id) => `aqha-result-form:${id}`;
const DEFAULTS_KEY = "aqha-result-form-defaults";
const nameKey = (cls) => String(cls?.name ?? "").trim().toLowerCase();
const readStore = (key) => {
  try { return JSON.parse(window.localStorage.getItem(key) ?? "null") ?? {}; } catch { return {}; }
};
const writeStore = (key, value) => {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch {}
};
const mostCommon = (values) => {
  const counts = new Map();
  values.filter(Boolean).forEach((v) => counts.set(v, (counts.get(v) ?? 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
};
const fmtBack = (n) => (n == null ? "" : String(n).padStart(3, "0"));
const cleanFilename = (value) =>
  (String(value ?? "event").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "event");

// First guess at "is this an AQHA class?": anything that isn't plainly
// another breed's class. Staff correct it and the correction is remembered.
const looksAqha = (cls) => !["Paint", "Appaloosa", "Other Breed"].includes(breedOfClass(cls));

export default function AqhaResultForm({ event, classes, onClose }) {
  // Classes that have results to send: visible, with at least one horse placed.
  const candidates = useMemo(
    () => (classes ?? []).filter((c) => !c.hidden && (c.entries ?? []).some((e) => !e.scratched && hasResult(e))),
    [classes],
  );

  const [header, setHeader] = useState(null);
  const [included, setIncluded] = useState(() => new Set());
  const [names, setNames] = useState("exhibitor");
  const [lookup, setLookup] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Starting values: what was saved for this event, else sensible defaults.
  useEffect(() => {
    const saved = readStore(EVENT_KEY(event.id));
    const defaults = readStore(DEFAULTS_KEY);
    setHeader({
      showType: saved.showType ?? "",
      affiliate: saved.affiliate ?? defaults.affiliate ?? "Hunter Coast Quarter Horse Association",
      judge1: saved.judge1 ?? mostCommon(candidates.map((c) => c.judge)),
      judge2: saved.judge2 ?? mostCommon(candidates.map((c) => c.judge2)),
      location: saved.location ?? event.location ?? "",
      date: saved.date ?? formDate(event),
    });
    setNames(saved.names ?? defaults.names ?? "exhibitor");
    const savedIds = new Set(saved.included ?? []);
    const seenIds = new Set(saved.seen ?? []);
    const remembered = defaults.classNames ?? {};
    setIncluded(new Set(candidates
      .filter((c) => (seenIds.has(c.id) ? savedIds.has(c.id) : (remembered[nameKey(c)] ?? looksAqha(c))))
      .map((c) => c.id)));
    // Only when the pop-up opens — later class changes shouldn't reset ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id]);

  // Registry lookups: each horse's owner + registration numbers by back
  // number, and people's AQHA member numbers by name.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const backs = [...new Set(candidates.flatMap((c) => c.entries.map((e) => e.back_number)).filter((b) => b != null))];
        const horsesPromise = backs.length
          ? supabase.from("horses").select("back_number, name, owner, horse_registrations(club, registration_number)").in("back_number", backs)
          : Promise.resolve({ data: [] });
        const [horsesRes, people] = await Promise.all([horsesPromise, loadPeopleNumbers(event.id)]);
        if (horsesRes.error) throw horsesRes.error;
        const horseMap = Object.fromEntries((horsesRes.data ?? []).map((h) => [h.back_number, h]));
        if (!cancelled) setLookup({ horse: (back) => horseMap[back] ?? null, aqhaNumber: people.aqhaNumber });
      } catch (err) {
        if (!cancelled) setLoadError(err?.message ?? String(err));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id]);

  const chosen = candidates.filter((c) => included.has(c.id));
  const twoJudges = hasSecondJudge(chosen);
  const blocks = useMemo(
    () => (lookup ? chosen.map((c) => ({ id: c.id, num: c.num, name: c.name, rows: classFormRows(c, lookup, names), entries: actualEntries(c) })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lookup, names, included, candidates],
  );

  // What will come out blank, so it can be fixed before the form is sent.
  const missing = useMemo(() => {
    const horses = new Map();
    const people = new Set();
    for (const block of blocks) {
      for (const x of block.rows) {
        if (!x.rego) horses.set(`${x.back}|${x.horse}`, `#${fmtBack(x.back)} ${x.horse}`);
        if (x.name && !x.memberNo) people.add(x.name);
        if (x.aoName && !x.aoNo) people.add(x.aoName);
      }
    }
    return { horses: [...horses.values()], people: [...people].sort((a, b) => a.localeCompare(b)) };
  }, [blocks]);

  const toggle = (id) => setIncluded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const setField = (key) => (e) => setHeader((h) => ({ ...h, [key]: e.target.value }));

  const download = async () => {
    setError("");
    if (!chosen.length) { setError("Tick at least one class to put on the form."); return; }
    setBusy(true);
    try {
      // Remember the heading and ticks for next time.
      writeStore(EVENT_KEY(event.id), { ...header, names, included: [...included], seen: candidates.map((c) => c.id) });
      const defaults = readStore(DEFAULTS_KEY);
      const classNames = { ...(defaults.classNames ?? {}) };
      candidates.forEach((c) => { if (nameKey(c)) classNames[nameKey(c)] = included.has(c.id); });
      writeStore(DEFAULTS_KEY, { ...defaults, affiliate: header.affiliate, names, classNames });

      const mod = await import("../../lib/vendor/xlsx-js-style.min.js");
      const XLSX = mod.default ?? mod;
      const { ws, breaks } = buildAqhaSheet(XLSX, { header, blocks, twoJudges });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
      XLSX.utils.book_append_sheet(wb, buildLookupSheet(XLSX, blocks), "Sheet2");
      const raw = XLSX.write(wb, { type: "array", bookType: "xlsx" });
      const bytes = withPrintSetup(XLSX, raw instanceof Uint8Array ? raw : new Uint8Array(raw), breaks);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `AQHA-results-${cleanFilename(event.name)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError("Export failed: " + (err?.message ?? String(err)));
    } finally {
      setBusy(false);
    }
  };

  if (!header) return null;
  const input = { width: "100%", fontSize: 14, padding: "8px 10px" };
  const small = { fontSize: 13, color: "var(--quiet)" };

  return (
    <>
      <h2 className="display modal-title">AQHA result form</h2>
      <p style={{ ...small, marginTop: 0 }}>
        Downloads the results laid out as AQHA&apos;s <strong>Approved Show Result Form</strong> — one block per class with
        each judge&apos;s placings, the horse&apos;s rego number, the name and member number, and the actual entries in the class.
      </p>

      <label className="modal-label">Type of show (as approved by AQHA)</label>
      <input className="field" style={input} value={header.showType} onChange={setField("showType")}
        placeholder="e.g. ‘2 x Ltd Judge + Trail’ Class Show" />
      <label className="modal-label">Affiliate</label>
      <input className="field" style={input} value={header.affiliate} onChange={setField("affiliate")} />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 200px" }}>
          <label className="modal-label">{twoJudges ? "Judge 1" : "Judge"}</label>
          <input className="field" style={input} value={header.judge1} onChange={setField("judge1")} />
        </div>
        {twoJudges && (
          <div style={{ flex: "1 1 200px" }}>
            <label className="modal-label">Judge 2</label>
            <input className="field" style={input} value={header.judge2} onChange={setField("judge2")} />
          </div>
        )}
      </div>
      <label className="modal-label">Location</label>
      <input className="field" style={input} value={header.location} onChange={setField("location")} />
      <label className="modal-label">Date</label>
      <input className="field" style={input} value={header.date} onChange={setField("date")} />

      <label className="modal-label">Classes to put on the form ({chosen.length} of {candidates.length})</label>
      <p style={{ ...small, margin: "0 0 6px" }}>
        Tick the classes AQHA approved for this show. Paint, Appaloosa and other-breed classes start unticked; your
        choices are remembered for next time.
      </p>
      <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
        <button type="button" className="btn-ghost" onClick={() => setIncluded(new Set(candidates.map((c) => c.id)))}>Tick all</button>
        <button type="button" className="btn-ghost" onClick={() => setIncluded(new Set())}>Untick all</button>
      </div>
      {candidates.length === 0 ? (
        <p className="modal-error">No class in this event has results yet.</p>
      ) : (
        <div style={{ border: "1px solid var(--line)", borderRadius: 8, background: "#fff", padding: "2px 10px", maxHeight: 260, overflowY: "auto" }}>
          {candidates.map((c) => {
            const placed = c.entries.filter((e) => !e.scratched && hasResult(e)).length;
            return (
              <label key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: "1px solid var(--line)", fontSize: 14, cursor: "pointer" }}>
                <input type="checkbox" checked={included.has(c.id)} onChange={() => toggle(c.id)} style={{ width: 18, height: 18, flex: "none" }} />
                <span style={{ flex: 1 }}>
                  <strong>{c.num ? `${c.num} · ` : ""}{c.name}</strong>
                </span>
                <span style={{ ...small, fontSize: 12, whiteSpace: "nowrap" }}>{placed} placed · {actualEntries(c)} entered</span>
              </label>
            );
          })}
        </div>
      )}

      <label className="modal-label">Who goes in the &quot;Owners name&quot; column</label>
      {[
        ["exhibitor", "The person who showed the horse", "As on the club's example form. The Youth, A/O columns are left blank."],
        ["owner", "The horse's registered owner", "From the Registry. The person who showed goes in the Youth, A/O name column."],
      ].map(([value, title, hint]) => (
        <label key={value} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "5px 0", fontSize: 14, cursor: "pointer" }}>
          <input type="radio" name="aqha-names" checked={names === value} onChange={() => setNames(value)} style={{ marginTop: 3 }} />
          <span><strong>{title}</strong><br /><span style={small}>{hint}</span></span>
        </label>
      ))}

      {loadError && <p className="modal-error">Couldn&apos;t load the registry numbers: {loadError}</p>}
      {!lookup && !loadError && <p style={small}>Loading rego and member numbers…</p>}
      {lookup && (missing.horses.length > 0 || missing.people.length > 0) && (
        <div style={{ background: "#FFF6DC", border: "1px solid #E5C76B", borderRadius: 8, padding: "10px 12px", marginTop: 12, fontSize: 13 }}>
          <strong>Some numbers aren&apos;t on file — they will be blank on the form.</strong>
          {missing.horses.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary style={{ cursor: "pointer" }}>{missing.horses.length} horse{missing.horses.length === 1 ? "" : "s"} with no rego number</summary>
              <div style={{ marginTop: 4 }}>{missing.horses.join(", ")}</div>
              <div style={{ ...small, marginTop: 4 }}>Add the number to the horse in the Registry, then export again.</div>
            </details>
          )}
          {missing.people.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary style={{ cursor: "pointer" }}>{missing.people.length} {missing.people.length === 1 ? "person" : "people"} with no AQHA member number</summary>
              <div style={{ marginTop: 4 }}>{missing.people.join(", ")}</div>
              <div style={{ ...small, marginTop: 4 }}>Add it under Registry → Riders (or on their membership), then export again.</div>
            </details>
          )}
        </div>
      )}

      {error && <p className="modal-error">{error}</p>}
      <div style={{ display: "flex", gap: 10, marginTop: 18, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn" onClick={download} disabled={busy || !lookup || chosen.length === 0}>
          {busy ? "Building…" : "⇩ Download the form"}
        </button>
        <button className="btn-ghost" style={{ padding: "10px 18px" }} onClick={onClose}>Close</button>
      </div>
    </>
  );
}
