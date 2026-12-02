# Countrees

**Geography game platform. Live at [countrees.org](https://countrees.org)**

Country Knockout. Lost Signal. Shape Match. Flag Finder. Population Rank. Globe Run ×100.

A subscription geography game platform built solo — from game engine to content pipeline to growth infrastructure. $4.99/month. Every layer automated.

---

## What's shipped

**6 game modes** — drag-to-map, bracket tournaments, flag recognition, population ranking, mystery reveals, animated country expansion videos. Each mode has free tier gating and subscriber unlimited access, enforced server-side via Supabase.

**TikTok content machine** — 5 posts/day, fully automated. Node.js slide generators + Playwright + ffmpeg animated video renderer. Upload-Post API handles scheduling. Zero manual posting. Formats reverse-engineered from competitor analysis (104 videos watched frame-by-frame via Whisper transcript).

**Globe Run ×100 generator** — custom animated video pipeline. Playwright renders a 456-line scene.html frame-by-frame, pipes to ffmpeg, muxes Kokoro 82M TTS audio (word-level caption sync via Whisper align). ~7 min render per video. Brazil ×100: 3,746 views.

**Programmatic SEO pipeline** — GitHub Actions cron fires 09:00 UTC daily. Node generator reads a CSV, writes static HTML to `/geo/[slug]`, updates sitemap.xml, commits and pushes. Vercel auto-deploys on push. Anti-penalty throttle (3→10→20 pages/day auto-ramp). 20 pages live, 500+ target. Sitemap submitted to Google Search Console.

**Analytics** — PostHog (EU-hosted, typed event schemas). Full funnel: `$pageview → game_started → paywall_hit → payment_confirmed`. Test accounts excluded via cohort. Consent-gated.

**Payments** — Stripe Checkout, guest checkout enabled, monthly subscription. Webhook handler deduplicates `checkout.session.completed` and `customer.subscription.created` by subscription ID.

---

## Stack

| Layer | Tech |
|---|---|
| Frontend / Game | Vanilla JS, Vercel |
| Auth / DB | Supabase (RLS) |
| Payments | Stripe Checkout |
| Analytics | PostHog (eu.posthog.com) |
| TikTok scheduling | Upload-Post API |
| Slide generators | Node.js |
| Animated generator | Node.js + Playwright + ffmpeg |
| TTS | Voicebox (Kokoro 82M, local, free) |
| SEO pipeline | Node.js + GitHub Actions + Vercel |

---

## Content pipeline

```
Slide generators → output/queue.json → schedule-daily.js → Upload-Post API → TikTok
Globe Run renderer → globerun-[country]-x100.mp4 → one-off upload script → TikTok
GitHub Actions cron → generator.js → /geo/[slug].html → sitemap.xml → Vercel deploy → live
```

Competitor: @mapdrama (14.9K followers, 18.1M views, no product). We have the live game. He has the audience. Strategy: out-post him 5:1, intercept his viewers, send them somewhere.

---

## SEO

Targeting geography game long-tail queries across 195 countries × multiple query variants = 500+ pages. Each page has a live embedded game (dwell time signal), unique `map_difficulty_reason` and `common_confusion` data per country (thin content guard), FAQPage + VideoGame schema markup. Auto-ramp cadence avoids Google's Scaled Content Abuse enforcement.

Benchmark: world-geography-games.com pulls 756K organic visits/month from 246 pages. We're building 500+ with better per-page data quality and an actual playable game on every page.

---

## Self-funded. No investors. Built alone.
