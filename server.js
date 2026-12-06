import express from "express";
import { chromium } from "playwright";

const app = express();
const PORT = process.env.PORT || 10000;
const TOKEN = process.env.FETCH_SERVICE_TOKEN || "";
const ORIGIN = "https://in.bookmyshow.com";
const REGIONS_URL = `${ORIGIN}/api/explore/v1/discover/regions`;

function authorized(req) {
  return !TOKEN || req.get("authorization") === `Bearer ${TOKEN}`;
}

app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/regions", async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
  try {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36",
      locale: "en-IN"
    });
    const page = await context.newPage();
    await page.setExtraHTTPHeaders({
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,text/plain,*/*;q=0.8",
      "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      Origin: ORIGIN,
      Referer: `${ORIGIN}/`,
      Priority: "u=0, i",
      "sec-ch-ua": "\"Not:A-Brand\";v=\"8\", \"Chromium\";v=\"156\", \"Google Chrome\";v=\"156\"",
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": "\"Windows\"",
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "Upgrade-Insecure-Requests": "1"
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    const result = await page.goto(REGIONS_URL, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
      referer: `${ORIGIN}/`
    });
    const text = await result.text();
    await browser.close();
    if (!result.ok()) throw new Error(`Regions API returned ${result.status()}: ${text.slice(0, 300)}`);
    const contentType = result.headers()["content-type"] || "";
    if (!contentType.includes("json")) throw new Error(`Regions API returned ${contentType}: ${text.slice(0, 300)}`);
    const data = JSON.parse(text);
    return res.json({ ok: true, data });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message });
  }
});

app.get("/movies", async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
  const region = String(req.query.region || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (!region) return res.status(400).json({ error: "Missing region" });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36", locale: "en-IN" });
    await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    const regionPageUrl = `${ORIGIN}/explore/home/${region}`;
    await page.goto(regionPageUrl, { waitUntil: "domcontentloaded", timeout: 30000, referer: `${ORIGIN}/` });
    const footerUrl = `${ORIGIN}/api/seo/v1/footer?url=${encodeURIComponent(`/explore/home/${region}`)}`;
    const geo = region === "coimbatore"
      ? { code: "COIM", geohash: "t9y", latitude: "11.0168445", longitude: "76.9558321" }
      : region === "chennai"
        ? { code: "CHEN", geohash: "t3h", latitude: "13.0827", longitude: "80.2707" }
        : { code: region.slice(0, 4).toUpperCase(), geohash: "t9y", latitude: "11.0168445", longitude: "76.9558321" };
    await page.setExtraHTTPHeaders({
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        Priority: "u=1, i",
        Referer: `${ORIGIN}/explore/home/${region}`,
        "sec-ch-ua": "\"Chromium\";v=\"158\", \"Not.A/Brand\";v=\"24\", \"Google Chrome\";v=\"158\"",
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": "\"Windows\"",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
        "x-app-code": "WEB",
        "x-bms-id": `1.${Date.now()}.${Date.now()}`,
        "x-geohash": geo.geohash,
        "x-latitude": geo.latitude,
        "x-location-selection": "manual",
        "x-longitude": geo.longitude,
        "x-platform": "WEB",
        "x-platform-code": "WEB",
        "x-region-code": geo.code,
        "x-region-slug": region
    });
    const apiResponse = await page.goto(footerUrl, { waitUntil: "domcontentloaded", timeout: 30000, referer: regionPageUrl });
    const body = await apiResponse.text();
    if (!apiResponse.ok()) throw new Error(`Footer API returned ${apiResponse.status()}: ${body.slice(0, 300)}`);
    let payload;
    try { payload = JSON.parse(body); } catch { throw new Error(`Footer API returned non-JSON: ${body.slice(0, 300)}`); }
    const movies = extractMoviesFromFooter(payload, region);
    return res.json({ ok: true, region, movies });
  } catch (error) {
    return res.status(502).json({ ok: false, region, error: error.message });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
});

function extractMoviesFromFooter(payload, region) {
  const out = new Map();
  const pattern = /(?:https?:\/\/in\.bookmyshow\.com)?\/movies\/([^/?#]+)\/((?:ET|EV)\d+)/ig;
  let section = null;
  const findSection = value => {
    if (section || !value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(findSection);
    if (typeof value.heading === "string" && /movies\s+now\s+showing\s+in/i.test(value.heading)) {
      section = value;
      return;
    }
    Object.values(value).forEach(findSection);
  };
  findSection(payload);

  const visit = value => {
    if (typeof value === "string") {
      let match;
      while ((match = pattern.exec(value)) !== null) {
        const movieSlug = match[1];
        const eventCode = match[2].toUpperCase();
        out.set(eventCode, { eventCode, movieSlug, title: movieSlug.replace(/[-_]+/g, " "), url: `${ORIGIN}/movies/${movieSlug}/${eventCode}` });
      }
      pattern.lastIndex = 0;
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  // Use only the matching "Movies Now Showing in ..." section.
  // If the API shape changes and no heading is found, return an empty list
  // rather than mixing unrelated footer sections.
  visit(section || {});
  return [...out.values()];
}

app.listen(PORT, () => console.log(`fetch service listening on ${PORT}`));
