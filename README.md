# Storykins *(working title — not final)*

**Last updated:** 2026-12-19 22:57
**Status:** v3 is live with optional accounts and a story library: [try it](https://children-story-app-lac.vercel.app/). Still to come from Day 2: saving your own characters and ongoing conversation.

## Releases

| Version | Date | Notes |
|---|---|---|
| [v3.0.0](https://github.com/aio-studios/children-story-app/releases/tag/v3.0.0) | 2026-12-19 | Accounts and a story library: optional passwordless sign-in, last 20 stories on any device, privacy page and account deletion, landing page |
| [v2.0.0](https://github.com/aio-studios/children-story-app/releases/tag/v2.0.0) | 2026-08-10 | Interactive, illustrated, mobile-native — branching stories, AI illustrations, full V2 UI (Create-first home, immersive setup deck, responsive nav), iPad/landscape reader |
| [v1.0.0](https://github.com/aio-studios/children-story-app/releases/tag/v1.0.0) | 2026-07-23 | Day 1 MVP — one-shot AI story generation, content safety, storybook reading view |

Full list: [GitHub Releases](https://github.com/aio-studios/children-story-app/releases) — each entry documents exactly what shipped. Note: the live URL above always reflects the latest `main`, not a specific version; a per-commit snapshot link for old releases is a possible future addition (currently blocked by Vercel's Deployment Protection, which SSO-walls non-production deployment URLs).

## Vision

Character.AI-style interactive storytelling, but built for kids and families instead of adults. A parent (or kid) picks a genre, builds or picks a character — often modeled on their own child to make it personal and engaging — and gets an AI-generated story built around it. Longer term, the character talks back.

## Why

Character-driven AI chat apps already exist and are popular, but nearly all of them are adult-oriented. There's an opening for the same core idea — pick/build a character, get a story, eventually converse with it — done specifically for a family/kid audience: safe content, simple UI a kid can use, and a parent-friendly character-creation flow.

## Roadmap

### Day 1 (MVP)
- Select a genre.
- Select a character, or create your own (e.g. based on your kid).
- Select story length, reading level, tone/mood, and a lesson/value the story should carry.
- Get a one-shot AI-generated story built around all of the above.
- Stateless — no accounts, nothing saved yet. Optimized to be the fastest path to a working, demoable product.

See [docs/PRD.md](docs/PRD.md) for the full feature list, including a "Future Ideas" backlog (choose-your-own-adventure branching, character memory, voice/illustration style choice, printable keepsakes, and more) captured but not yet scoped.

### Day 2 (must-have next)
- Ongoing back-and-forth conversation with the character (Character.AI-style), not just a single generated story.
- User accounts so characters and stories persist across visits instead of resetting every time.

### Later
- Image/video generation alongside the story.
- Text-to-speech and speech-to-text, with different tones/sounds, so the character feels animated rather than just text on a screen.
- Ads and/or paid plans to offset AI compute cost.
- Native iOS/Android apps, once the web app is solid — reusing the same backend, no rewrite needed there (see [docs/architecture.md](docs/architecture.md)).

## Tech Stack

See [persona/CTO.md](persona/CTO.md#tech-stack) for the decision and rationale. Summary: Next.js + Tailwind, Claude API for generation, Supabase for auth/DB once Day 2 needs persistence, hosted on Vercel.

## Documentation

- [docs/PRD.md](docs/PRD.md) - full feature list, functional and non-functional requirements
- [docs/architecture.md](docs/architecture.md) - technical considerations and system architecture
- [docs/case-studies/](docs/case-studies/) - PM-perspective retrospective per major version (discovery, design, build, testing, launch), with real screenshots

## Tracking Links

To see where visits come from, link to `https://<site>/r/<anything>` instead of the bare site. It forwards to the landing page, and shows up as its own row in the Vercel Analytics **Pages** panel. Any slug works - no code change needed, so keep employer names out of this repo.

- **Default: one link per channel** - `/r/resume` on the resume, `/r/linkedin` on LinkedIn. Set once, never edited.
- **Optional: one per application** - e.g. `/r/acme-oct`, when a specific application is worth tracking.

- **Stop counting your own visits:** open `https://<site>/?notrack=1` once on each of your devices/browsers. `?notrack=0` undoes it.
- **Zero hits ≠ nobody looked** - ad blockers and corporate networks drop the analytics beacon entirely.
- Visitor counts are per device, per day: one person on laptop + phone reads as 2.

## Project Management

Tracked end-to-end on a public GitHub Projects board — Epics/Features/User Stories/Bugs/Tasks, priority and effort labels, and a Status workflow (Backlog → Todo → In Progress → In Review → Done).

- [Kanban board view](https://github.com/orgs/aio-studios/projects/1/views/2) — day-to-day work by status
- [Backlog view](https://github.com/orgs/aio-studios/projects/1/views/1) — full table of every tracked item

## Working With This Repo

This project is built collaboratively with Claude Code acting as CTO/developer — see [persona/CTO.md](persona/CTO.md) for how that's set up, and [persona/workflow.md](persona/workflow.md) for the step-by-step process (ideation → issue → explore → plan → build → test → review → document → UAT) used for every feature.
