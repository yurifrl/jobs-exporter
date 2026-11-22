import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const rows = await sql`select description from postings`;
const src = await Bun.file("src/readers/eligibility.ts").text();
const mod = await import("./src/readers/eligibility.ts");
const counts: Record<string, string[]> = {};
// re-run patterns individually by monkey: copy patterns via eval of regex in file not exported, so instead show context around 'degree'
let i = 0;
for (const r of rows as any[]) {
  const d = mod.readDegree(r.description);
  const t = r.description.toLowerCase();
  const idx = t.search(/degree|bachelor|equivalent experience|b\.s\.|bs in/);
  if (idx >= 0 && i++ < 400) (counts[d] ??= []).push(t.slice(Math.max(0, idx - 70), idx + 90).replace(/\s+/g, " "));
}
for (const [k, v] of Object.entries(counts)) console.log(k, v.length, "\n  " + v.slice(0, 9).join("\n  "));
await sql.end();
