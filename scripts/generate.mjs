#!/usr/bin/env node
// Generic article-list generator.
// Reads configs/*.json, crawls each config's source, applies its filter,
// and writes data/<id>.json = { generatedAt, items: [{title, url, published, updated}] }.
//
// Supported source types:
//   hatena-sitemap : a Hatena Blog sitemap.xml (index of monthly sitemaps)
//   sitemap        : any sitemap.xml (index or urlset)
//   atom / rss     : a feed; items are taken from the feed itself (no page fetch
//                    unless a filter needs page content)
//
// Supported filters (all optional, combined with AND):
//   includeLinkContains : page HTML must contain this string (e.g. a tool URL)
//   titleContains       : array of strings; title must contain at least one
//   urlContains         : array of strings; URL must contain at least one
//   excludeUrls         : array of exact URLs to drop
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const UA = "article-list-embed/1.0 (+https://github.com/Mozk-Umino/article-list-embed)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url) {
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseSitemap(xml) {
  const entries = [];
  const blocks = xml.split(/<url>|<sitemap>/).slice(1);
  for (const b of blocks) {
    const loc = b.match(/<loc>([^<]+)<\/loc>/)?.[1];
    if (!loc) continue;
    const lastmod = b.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] ?? null;
    entries.push({ loc: decodeEntities(loc.trim()), lastmod });
  }
  return entries;
}

async function collectSitemapUrls(sitemapUrl, depth = 0) {
  if (depth > 3) return [];
  const xml = await fetchText(sitemapUrl);
  if (xml.includes("<sitemapindex")) {
    const children = parseSitemap(xml);
    const all = [];
    for (const child of children) {
      await sleep(200);
      all.push(...(await collectSitemapUrls(child.loc, depth + 1)));
    }
    return all;
  }
  return parseSitemap(xml);
}

function parseFeed(xml) {
  const items = [];
  // Atom
  for (const b of xml.split(/<entry>/).slice(1)) {
    const title = b.match(/<title[^>]*>([^<]+)<\/title>/)?.[1];
    const link = b.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1]
      ?? b.match(/<link[^>]*href="([^"]+)"/)?.[1];
    const published = b.match(/<published>([^<]+)<\/published>/)?.[1]
      ?? b.match(/<updated>([^<]+)<\/updated>/)?.[1] ?? null;
    if (title && link) items.push({ title: decodeEntities(title.trim()), url: link, published, updated: published, html: b });
  }
  if (items.length) return items;
  // RSS
  for (const b of xml.split(/<item>/).slice(1)) {
    const title = b.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/)?.[1];
    const link = b.match(/<link>([^<]+)<\/link>/)?.[1];
    const published = b.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1] ?? null;
    if (title && link) {
      items.push({
        title: decodeEntities(title.trim()),
        url: link.trim(),
        published: published ? new Date(published).toISOString() : null,
        updated: published ? new Date(published).toISOString() : null,
        html: b,
      });
    }
  }
  return items;
}

function extractTitle(html) {
  const h1 = html.match(/<h1[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  if (h1) return decodeEntities(h1.replace(/<[^>]+>/g, "").trim());
  const og = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/)?.[1]
    ?? html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:title"/)?.[1];
  if (og) return decodeEntities(og.replace(/\s+-\s+[^-]+$/, "").trim());
  const t = html.match(/<title>([^<]+)<\/title>/)?.[1];
  return t ? decodeEntities(t.replace(/\s*-\s*[^-]*$/, "").trim()) : null;
}

function toJstDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function extractPublished(html, url) {
  const meta = html.match(/<meta[^>]+property="article:published_time"[^>]+content="([^"]+)"/)?.[1];
  if (meta) return meta;
  const time = html.match(/<time[^>]+datetime="([^"]+)"/)?.[1];
  if (time) return time;
  const m = url.match(/\/entry\/(\d{4})(\d{2})(\d{2})\//);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T00:00:00+09:00`;
  return null;
}

function passesFilter(cfg, { title, url }) {
  const f = cfg.filter ?? {};
  if (f.excludeUrls?.includes(url)) return false;
  if (f.titleContains?.length && !f.titleContains.some((s) => title?.includes(s))) return false;
  if (f.urlContains?.length && !f.urlContains.some((s) => url.includes(s))) return false;
  return true;
}

// A rule is an AND of its conditions. An article passes when ANY rule matches.
// Rule conditions: linkContains (page HTML), titleContainsAny, urlContainsAny.
function matchesRule(rule, { title, url, html }) {
  if (rule.linkContains && !(html ?? "").includes(rule.linkContains)) return false;
  if (rule.titleContainsAny?.length && !rule.titleContainsAny.some((s) => title?.includes(s))) return false;
  if (rule.titleNotContainsAny?.length && rule.titleNotContainsAny.some((s) => title?.includes(s))) return false;
  if (rule.urlContainsAny?.length && !rule.urlContainsAny.some((s) => url.includes(s))) return false;
  return true;
}

function passesRules(cfg, ctx) {
  const rules = cfg.filter?.rules;
  if (!rules?.length) return true;
  if (cfg.filter?.excludeUrls?.includes(ctx.url)) return false;
  return rules.some((r) => matchesRule(r, ctx));
}

async function buildFromPages(cfg) {
  const urls = await collectSitemapUrls(cfg.source.url);
  const entryUrls = urls.filter((u) => u.loc.includes("/entry/"));
  const items = [];
  for (const { loc, lastmod } of entryUrls) {
    await sleep(300);
    let html;
    try {
      html = await fetchText(loc);
    } catch (e) {
      console.warn(`skip ${loc}: ${e.message}`);
      continue;
    }
    const title = extractTitle(html);
    if (cfg.filter?.rules?.length) {
      if (!passesRules(cfg, { title, url: loc, html })) continue;
    } else {
      if (cfg.filter?.includeLinkContains && !html.includes(cfg.filter.includeLinkContains)) continue;
      if (!passesFilter(cfg, { title, url: loc })) continue;
    }
    const published = extractPublished(html, loc);
    items.push({ title, url: loc, published, publishedDate: toJstDate(published), updated: lastmod });
  }
  return items;
}

async function buildFromFeed(cfg) {
  const xml = await fetchText(cfg.source.url);
  let items = parseFeed(xml);
  const out = [];
  for (const it of items) {
    if (!passesFilter(cfg, it)) continue;
    if (cfg.filter?.includeLinkContains) {
      if (!it.html?.includes(cfg.filter.includeLinkContains)) {
        await sleep(300);
        try {
          const html = await fetchText(it.url);
          if (!html.includes(cfg.filter.includeLinkContains)) continue;
        } catch {
          continue;
        }
      }
    }
    out.push({ title: it.title, url: it.url, published: it.published, updated: it.updated });
  }
  return out;
}

async function main() {
  const cfgDir = join(root, "configs");
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const files = (await readdir(cfgDir)).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    const cfg = JSON.parse(await readFile(join(cfgDir, file), "utf8"));
    console.log(`== ${cfg.id} (${cfg.source.type})`);
    let items;
    if (cfg.source.type === "atom" || cfg.source.type === "rss") {
      items = await buildFromFeed(cfg);
    } else {
      items = await buildFromPages(cfg);
    }
    if ((cfg.sort ?? "published-desc") === "published-desc") {
      items.sort((a, b) => String(b.published ?? "").localeCompare(String(a.published ?? "")));
    }
    if (cfg.limit) items = items.slice(0, cfg.limit);
    const out = { id: cfg.id, generatedAt: new Date().toISOString(), items };
    await writeFile(join(dataDir, `${cfg.id}.json`), JSON.stringify(out, null, 2) + "\n");
    console.log(`   ${items.length} items -> data/${cfg.id}.json`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
