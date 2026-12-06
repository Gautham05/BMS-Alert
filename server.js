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
    const page = await browser.newPage({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36",
      locale: "en-IN"
    });
    await page.setExtraHTTPHeaders({
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,text/plain,*/*;q=0.8",
      "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      Origin: ORIGIN,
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
    const result = await page.evaluate(async (apiUrl) => {
      const response = await fetch(apiUrl, {
        method: "GET",
        credentials: "include",
        headers: {
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8"
        }
      });
      const text = await response.text();
      return { status: response.status, contentType: response.headers.get("content-type"), text };
    }, REGIONS_URL);
    await browser.close();
    if (result.status < 200 || result.status >= 300) throw new Error(`Regions API returned ${result.status}: ${result.text.slice(0, 300)}`);
    if (!result.contentType?.includes("json")) throw new Error(`Regions API returned ${result.contentType}: ${result.text.slice(0, 300)}`);
    const data = JSON.parse(result.text);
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
    const page = await browser.newPage({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36",
      locale: "en-IN",
      viewport: { width: 1365, height: 900 }
    });
    await page.goto(`${ORIGIN}/explore/movies-${region}`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.evaluate(async () => {
      let previous = -1;
      for (let i = 0; i < 10; i++) {
        const count = document.querySelectorAll('a[href*="/movies/"]').length;
        if (count === previous) break;
        previous = count;
        window.scrollBy(0, Math.max(window.innerHeight * 0.9, 600));
        await new Promise(r => setTimeout(r, 300));
      }
    });
    const movies = await page.evaluate(() => {
      const out = new Map();
      const pattern = /\/movies\/(?:[a-z0-9-]+\/)?([^/?#]+)\/((?:ET|EV)\d+)/i;
      for (const link of document.querySelectorAll("a[href]")) {
        const href = link.getAttribute("href") || "";
        const m = href.match(pattern);
        if (!m || out.has(m[2].toUpperCase())) continue;
        out.set(m[2].toUpperCase(), { eventCode: m[2].toUpperCase(), movieSlug: m[1], title: m[1].replace(/[-_]+/g, " "), url: new URL(href, location.origin).href });
      }
      return [...out.values()];
    });
    return res.json({ ok: true, region, movies });
  } catch (error) {
    return res.status(502).json({ ok: false, region, error: error.message });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
});

app.listen(PORT, () => console.log(`fetch service listening on ${PORT}`));
