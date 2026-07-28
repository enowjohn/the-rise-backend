import express from "express";
import cors from "cors";
import morgan from "morgan";
import { rateLimit } from "express-rate-limit";
import { v4 as uuid } from "uuid";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, "data", "db.json");

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json({ limit: "200kb" }));
app.use(morgan("dev"));

// Basic abuse protection on write endpoints (stories, reports)
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many submissions from this connection. Please try again later." }
});

// ---- tiny JSON "database" helpers ----
async function readDb() {
  const raw = await fs.readFile(DB_PATH, "utf-8");
  return JSON.parse(raw);
}
async function writeDb(data) {
  await fs.writeFile(DB_PATH, JSON.stringify(data, null, 2), "utf-8");
}

// ---- validation helpers ----
function isNonEmptyString(v, max = 4000) {
  return typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
}

// ================= ROUTES =================

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", time: new Date().toISOString() });
});

// ---- Hotlines / crisis resources ----
app.get("/api/hotlines", async (req, res) => {
  const db = await readDb();
  const { region } = req.query;
  const list = region
    ? db.hotlines.filter((h) => h.region.toLowerCase() === String(region).toLowerCase())
    : db.hotlines;
  res.json(list);
});

// ---- Movement / protest events timeline ----
app.get("/api/events", async (req, res) => {
  const db = await readDb();
  const { region } = req.query;
  const list = region
    ? db.events.filter((e) => e.region.toLowerCase() === String(region).toLowerCase())
    : db.events;
  res.json(list.sort((a, b) => a.yearStarted - b.yearStarted));
});

// ---- Awareness stats for the dashboard ----
app.get("/api/stats", async (req, res) => {
  const db = await readDb();
  res.json(db.stats);
});

// ---- Community stories ("voices wall") ----
app.get("/api/stories", async (req, res) => {
  const db = await readDb();
  const approved = db.stories.filter((s) => s.approved);
  res.json(approved.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
});

app.post("/api/stories", writeLimiter, async (req, res) => {
  const { displayName, region, title, body } = req.body || {};

  if (!isNonEmptyString(title, 150) || !isNonEmptyString(body, 4000)) {
    return res.status(400).json({ error: "Title and story text are required." });
  }
  const db = await readDb();

  const story = {
    id: `story-${uuid()}`,
    displayName: isNonEmptyString(displayName, 60) ? displayName.trim() : "Anonymous",
    region: isNonEmptyString(region, 40) ? region.trim() : "Global",
    title: title.trim(),
    body: body.trim(),
    // New submissions are held for review before appearing on the public wall.
    // In production this would route to a human moderator, not auto-publish.
    approved: false,
    createdAt: new Date().toISOString()
  };

  db.stories.push(story);
  await writeDb(db);
  res.status(201).json({
    message: "Thank you for sharing. Your story has been received and will appear after review.",
    id: story.id
  });
});

// ---- Anonymous incident / solidarity reports (aggregate awareness only) ----
// This does NOT dispatch emergency services or crisis responders.
// It logs anonymized, aggregated reports so the dashboard can reflect
// how many people used the platform to speak out. Anyone in danger
// is always shown the real hotline/emergency numbers first.
app.post("/api/reports", writeLimiter, async (req, res) => {
  const { region, category } = req.body || {};
  const allowedCategories = ["domestic_violence", "sexual_assault", "harassment", "other"];

  if (!isNonEmptyString(region, 40) || !allowedCategories.includes(category)) {
    return res.status(400).json({ error: "A valid region and category are required." });
  }

  const db = await readDb();
  if (!db.reports) db.reports = [];

  db.reports.push({
    id: `report-${uuid()}`,
    region: region.trim(),
    category,
    createdAt: new Date().toISOString()
  });

  await writeDb(db);
  res.status(201).json({
    message: "Received. If you are in immediate danger, please use the hotlines on the Get Help page or call your local emergency number.",
    reportsLoggedThisRegion: db.reports.filter((r) => r.region === region.trim()).length
  });
});

app.get("/api/reports/summary", async (req, res) => {
  const db = await readDb();
  const reports = db.reports || [];
  const byRegion = {};
  const byCategory = {};
  for (const r of reports) {
    byRegion[r.region] = (byRegion[r.region] || 0) + 1;
    byCategory[r.category] = (byCategory[r.category] || 0) + 1;
  }
  res.json({ total: reports.length, byRegion, byCategory });
});

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.listen(PORT, () => {
  console.log(`RISE API listening on http://localhost:${PORT}`);
});
