import { createHash } from "node:crypto";

const TTL_SECONDS = 60 * 60 * 24 * 90;
const RAW_INDEX = "openings:raw:index";
const CANDIDATE_INDEX = "openings:candidates";
const VENUE_INDEX = "openings:index";

function hash(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 32);
}

function asObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : { raw: value };
    } catch {
      return { raw: value };
    }
  }
  return { value };
}

function getArray(payload, paths) {
  for (const path of paths) {
    let value = payload;
    for (const key of path) value = value?.[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export default async function handler(req, res) {
  const secret = process.env.OPENINGS_WEBHOOK_SECRET;
  const supplied = String(req.query?.token || req.headers["x-openings-webhook-secret"] || "");

  if (!secret || supplied !== secret) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const redisUrl = process.env.KV_REST_API_URL;
  const redisToken = process.env.KV_REST_API_TOKEN;

  if (!redisUrl || !redisToken) {
    return res.status(500).json({ success: false, error: "Storage is not configured" });
  }

  async function redis(command) {
    const response = await fetch(redisUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error("Redis request failed");
    return result.result;
  }

  try {
    if (req.method === "GET") {
      const [rawIds, candidateIds, venueIds] = await Promise.all([
        redis(["ZREVRANGE", RAW_INDEX, "0", "19"]),
        redis(["ZREVRANGE", CANDIDATE_INDEX, "0", "99"]),
        redis(["ZREVRANGE", VENUE_INDEX, "0", "499"])
      ]);

      const readMany = async (ids, prefix) => {
        if (!Array.isArray(ids) || ids.length === 0) return [];
        const values = await Promise.all(ids.map(id => redis(["GET", prefix + id])));
        return values.filter(Boolean).map(value => {
          try { return JSON.parse(value); } catch { return null; }
        }).filter(Boolean);
      };

      const [rawEvents, candidates, venues] = await Promise.all([
        readMany(rawIds, "openings:raw:"),
        readMany(candidateIds, "openings:candidate:"),
        readMany(venueIds, "openings:item:")
      ]);

      return res.status(200).json({
        success: true,
        rawEvents,
        candidates,
        venues
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ success: false, error: "Method not allowed" });
    }

    const payload = asObject(req.body);
    const now = Date.now();
    const serialized = JSON.stringify(payload);
    const runId = hash(
      payload.run?.id ||
      payload.run_id ||
      payload.id ||
      payload.request_id ||
      serialized
    );

    await redis(["SET", "openings:raw:" + runId, serialized, "EX", String(TTL_SECONDS)]);
    await redis(["ZADD", RAW_INDEX, String(now), runId]);
    await redis(["ZREMRANGEBYRANK", RAW_INDEX, "0", "-1001"]);

    const venues = getArray(payload, [
      ["venues"],
      ["data", "venues"],
      ["result", "venues"],
      ["data", "result", "venues"]
    ]);

    const searchResults = getArray(payload, [
      ["results"],
      ["run", "results"],
      ["data", "results"],
      ["data", "run", "results"],
      ["result", "results"]
    ]);

    let savedVenues = 0;
    for (const raw of venues) {
      const item = asObject(raw);
      const name = String(item.venue_name || item.name || item.title || "").trim();
      if (!name) continue;
      const city = String(item.city || "").trim();
      const address = String(item.address || "").trim();
      const id = hash([name.toLowerCase(), city.toLowerCase(), address.toLowerCase()].join("|"));
      const previousValue = await redis(["GET", "openings:item:" + id]);
      let previous = {};
      if (previousValue) {
        try { previous = JSON.parse(previousValue); } catch {}
      }
      const record = {
        ...previous,
        ...item,
        id,
        venue_name: name,
        city: city || null,
        address: address || null,
        source_url: safeUrl(item.source_url || item.url) || previous.source_url || null,
        first_seen: previous.first_seen || now,
        last_seen: now,
        verification_status: item.status === "opened" ? "source_confirmed" : "needs_review"
      };
      await redis(["SET", "openings:item:" + id, JSON.stringify(record), "EX", String(TTL_SECONDS)]);
      await redis(["ZADD", VENUE_INDEX, String(now), id]);
      savedVenues++;
    }

    let savedCandidates = 0;
    for (const raw of searchResults) {
      const item = asObject(raw);
      const sourceUrl = safeUrl(item.url || item.source_url || item.link);
      const title = String(item.title || item.name || item.venue_name || "").trim();
      if (!sourceUrl && !title) continue;
      const id = hash(sourceUrl || title);
      const previousValue = await redis(["GET", "openings:candidate:" + id]);
      let previous = {};
      if (previousValue) {
        try { previous = JSON.parse(previousValue); } catch {}
      }
      const record = {
        ...previous,
        id,
        title: title || previous.title || null,
        source_url: sourceUrl || previous.source_url || null,
        publication_date: item.date || item.published_date || previous.publication_date || null,
        evidence: item.snippet || item.description || item.evidence || previous.evidence || "",
        source_platform: (() => {
          try { return new URL(sourceUrl).hostname.replace(/^www\./, ""); } catch { return previous.source_platform || null; }
        })(),
        status: "needs_review",
        first_seen: previous.first_seen || now,
        last_seen: now
      };
      await redis(["SET", "openings:candidate:" + id, JSON.stringify(record), "EX", String(TTL_SECONDS)]);
      await redis(["ZADD", CANDIDATE_INDEX, String(now), id]);
      savedCandidates++;
    }

    return res.status(200).json({
      success: true,
      run_id: runId,
      raw_saved: true,
      venues_saved: savedVenues,
      candidates_saved: savedCandidates
    });
  } catch (error) {
    console.error("Openings webhook error:", error.message);
    return res.status(500).json({ success: false, error: "Unable to save opening-monitor results" });
  }
}
