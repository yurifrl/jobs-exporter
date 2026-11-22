import postgres from "postgres";
import { derive, locationScope } from "./src/index.ts";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const rows = await sql`select id, source, title, location_text "locationText", workplace, description, pay_min "payMin", pay_max "payMax", pay_currency "payCurrency" from postings`;
const scope: Record<string, number> = {}, deg: Record<string, number> = {}; let usd = 0;
const samples: Record<string, string[]> = {};
for (const r of rows as any[]) {
  const d = derive(r);
  scope[d.remoteScope] = (scope[d.remoteScope] ?? 0) + 1;
  deg[d.requiresDegree] = (deg[d.requiresDegree] ?? 0) + 1;
  if (d.payYearlyUsd) usd++;
  const k = `${d.remoteScope}|loc=${locationScope(r.locationText)}`;
  (samples[k] ??= []).push(`${r.source}: ${r.locationText} :: ${r.title}`.slice(0, 110));
}
console.log(scope, deg, "usd", usd, "of", rows.length);
for (const [k, v] of Object.entries(samples)) console.log(k, v.length, "\n  " + v.slice(0, Number(process.argv[2] ?? 4)).join("\n  "));
await sql.end();
