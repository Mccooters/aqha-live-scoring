// Which breed a class belongs to, from its name / program heading — "QH Colt
// 1 year & under", "Paint Bred Mare 4 yrs & over", "APPALOOSA HALTER". A
// breed-specific class only earns points for THAT breed's leaderboard name
// (a dual QH/Paint horse's QH halter wins never count for "(Paint)"); a class
// with no breed in its name (Showmanship, HUS, Trail…) is open to every
// breed and credits each registration, as before. null = breed-neutral.
export const breedOfClass = (cls) => {
  const text = `${cls?.program_category ?? ""} ${cls?.name ?? ""}`;
  if (/\b(paint|phaa|apha)\b/i.test(text)) return "Paint";
  if (/\b(appaloosa|appy|aaa|aphca)\b/i.test(text)) return "Appaloosa";
  if (/\b(qh|quarter\s*horse|aqha)\b/i.test(text)) return "QH";
  if (/\bother\s*breeds?\b/i.test(text)) return "Other Breed";
  return null;
};
