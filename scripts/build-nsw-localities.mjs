#!/usr/bin/env node
// Builds server/src/geo/nsw-localities.json: the centre of every NSW suburb
// and locality, for "St Leonards, Sydney NSW (12 km)" on the jobs table.
//
// Source: the ABS Australian Statistical Geography Standard (ASGS) Edition 3,
// Suburbs and Localities (SAL) 2021, read from the ABS's own public map
// service. Licensed CC BY 4.0 by the Australian Bureau of Statistics.
//
// The table is committed rather than fetched at run time, so the server
// computes distances offline and the same location always gives the same
// number. Re-run this only to pick up a new ASGS edition:
//
//   node scripts/build-nsw-localities.mjs
//
// A centre is the area-weighted centroid of the polygon, simplified to about
// 50 m first. It is a point to measure a straight line from, not an address:
// a large rural locality's centre can be kilometres from its town.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "server", "src", "geo", "nsw-localities.json");
const LAYER = "https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/SAL/MapServer/0/query";
const PAGE = 1000;

/** Area-weighted centroid of an Esri polygon's rings, holes included by their sign. */
function centroid(rings) {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i += 1) {
      const [x0, y0] = ring[i];
      const [x1, y1] = ring[i + 1];
      const cross = x0 * y1 - x1 * y0;
      area += cross;
      cx += (x0 + x1) * cross;
      cy += (y0 + y1) * cross;
    }
  }
  if (Math.abs(area) < 1e-12) {
    // A degenerate polygon: fall back to the mean of its points.
    const points = rings.flat();
    return [
      points.reduce((s, p) => s + p[0], 0) / points.length,
      points.reduce((s, p) => s + p[1], 0) / points.length,
    ];
  }
  return [cx / (3 * area), cy / (3 * area)];
}

async function page(offset) {
  const params = new URLSearchParams({
    where: "state_code_2021='1'",
    outFields: "sal_name_2021",
    returnGeometry: "true",
    maxAllowableOffset: "0.0005",
    outSR: "4326",
    orderByFields: "objectid",
    resultOffset: String(offset),
    resultRecordCount: String(PAGE),
    f: "json",
  });
  const res = await fetch(`${LAYER}?${params}`);
  if (!res.ok) throw new Error(`ABS map service answered ${res.status} at offset ${offset}`);
  const body = await res.json();
  if (body.error) throw new Error(`ABS map service: ${JSON.stringify(body.error)}`);
  return body.features ?? [];
}

const localities = [];
for (let offset = 0; ; offset += PAGE) {
  const features = await page(offset);
  for (const f of features) {
    const name = f.attributes?.sal_name_2021;
    const rings = f.geometry?.rings;
    if (typeof name !== "string" || !Array.isArray(rings) || rings.length === 0) continue;
    const [lon, lat] = centroid(rings);
    localities.push([name, Math.round(lat * 10000) / 10000, Math.round(lon * 10000) / 10000]);
  }
  console.log(`read ${offset + features.length}`);
  if (features.length < PAGE) break;
}

// Zero would be a table that answers nothing, and every location on the board
// would quietly show no distance.
if (localities.length < 4000) {
  throw new Error(`only ${localities.length} NSW localities came back; expected about 4,500`);
}

localities.sort((a, b) => a[0].localeCompare(b[0]));
await mkdir(dirname(OUT), { recursive: true });
await writeFile(
  OUT,
  `${JSON.stringify({
    source: "ABS ASGS Edition 3, Suburbs and Localities (SAL) 2021, NSW",
    licence: "CC BY 4.0, Australian Bureau of Statistics",
    built: new Date().toISOString().slice(0, 10),
    columns: ["name", "lat", "lon"],
    localities,
  })}\n`,
);
console.log(`wrote ${localities.length} localities to ${OUT}`);
