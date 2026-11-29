// Association member numbers for people (riders / owners), looked up by
// NAME from every place the site holds them. Shared by the Official scoring
// export and the AQHA result form so both read the same sources.
import { supabase } from "../../lib/supabaseClient";

const nameKey = (name) => String(name ?? "").trim().toLowerCase();
export const clubKey = (club) => String(club ?? "").toUpperCase().replace(/[^A-Z]/g, "");

// Returns { numbersFor(name) → [{club, number}], legacyNumber(name) }.
// One club appears once: the registry wins for a club, then membership
// records, then what was typed on the entry — so a number added anywhere
// shows up, and updates in one place aren't hidden by blanks in another.
export async function loadPeopleNumbers(eventId) {
  // Riders with their association numbers (schema-v46); pre-migration
  // databases fall back to the legacy single member number.
  let ridersRes = await supabase.from("riders").select("name, member_number, rider_registrations(club, registration_number)");
  if (ridersRes.error) {
    ridersRes = await supabase.from("riders").select("name, member_number");
  }
  const riders = ridersRes.data ?? [];

  // Second source: what exhibitors typed on their online entries for THIS
  // event (schema-v35) — covers everyone from before the registry started
  // filling itself (schema-v46). Staff-only table; exports run signed in.
  const declaredByName = {};
  try {
    const { data: regEntries } = await supabase
      .from("registration_entries")
      .select("exhibitor, rider_registrations, registrations!inner(event_id, status)")
      .eq("registrations.event_id", eventId)
      .eq("registrations.status", "paid");
    for (const e of regEntries ?? []) {
      const key = nameKey(e.exhibitor);
      if (!key || !Array.isArray(e.rider_registrations) || !e.rider_registrations.length) continue;
      if (!declaredByName[key]) declaredByName[key] = e.rider_registrations;
    }
  } catch {}

  // Third source: club membership records (schema-v42) — staff and members
  // keep association numbers current there, including each FAMILY member's
  // own numbers. Matched by name, approved memberships only.
  const membershipByName = {};
  const addMembershipRows = (name, list, legacyAqha) => {
    const key = nameKey(name);
    if (!key || membershipByName[key]) return;
    const rows = (Array.isArray(list) && list.length
      ? list.map((r) => ({ club: r?.club, number: r?.number }))
      : legacyAqha ? [{ club: "AQHA", number: String(legacyAqha) }] : [])
      .filter((r) => String(r.club ?? "").trim() && String(r.number ?? "").trim());
    if (rows.length) membershipByName[key] = rows;
  };
  try {
    const { data: members } = await supabase
      .from("club_members")
      .select("member_name, status, association_registrations, aqha_member_number")
      .eq("status", "approved");
    (members ?? []).forEach((m) => addMembershipRows(m.member_name, m.association_registrations, m.aqha_member_number));
  } catch {}
  try {
    const { data: people } = await supabase
      .from("club_member_people")
      .select("name, association_registrations, aqha_member_number, club_members!inner(status)")
      .eq("club_members.status", "approved");
    (people ?? []).forEach((p) => addMembershipRows(p.name, p.association_registrations, p.aqha_member_number));
  } catch {}

  const riderRow = (name) => {
    const key = nameKey(name);
    return key ? riders.find((x) => nameKey(x.name) === key) : null;
  };

  const numbersFor = (name) => {
    const key = nameKey(name);
    if (!key) return [];
    const r = riderRow(name);
    const sources = [
      (r?.rider_registrations ?? []).map((x) => ({ club: x.club, number: x.registration_number })),
      membershipByName[key] ?? [],
      (declaredByName[key] ?? []).map((x) => ({ club: x.club, number: x.number })),
    ];
    const byClub = new Map();
    for (const list of sources) {
      for (const x of list) {
        const club = String(x.club ?? "").trim();
        const number = String(x.number ?? "").trim();
        if (!club || !number) continue;
        const ck = club.toUpperCase();
        if (!byClub.has(ck)) byClub.set(ck, { club, number });
      }
    }
    return [...byClub.values()];
  };

  // The old single "member number" on the rider row (kept in step with the
  // rider's AQHA number).
  const legacyNumber = (name) => riderRow(name)?.member_number ?? "";

  // A person's AQHA member number, or "" when the site doesn't hold one.
  const aqhaNumber = (name) => {
    const hit = numbersFor(name).find((x) => clubKey(x.club) === "AQHA");
    return String(hit?.number ?? legacyNumber(name) ?? "").trim();
  };

  return { numbersFor, legacyNumber, aqhaNumber };
}
