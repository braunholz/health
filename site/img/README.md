# Screenshots for the website

The landing pages (`site/index.html`, `site/de/index.html`) open with the hero artwork `hero-ride-run.svg` (B109: original illustration created with AI, credited in the figcaption on both pages; keep that note if you replace it) and show three placeholder device frames (inline SVG) under "How it looks". To use real screenshots:

1. Take them from the staging / synthetic athlete only (never real health data or real GPS tracks, CLAUDE.md rule 8).
2. Drop the files here as `coach-today.webp`, `coach-plan.webp`, `coach-chat.webp` (or `.png`), about 780 x 1688 px, light mode, under 150 KB each. Add `-dark` variants if you want a dark/light switch with `<picture>` and `prefers-color-scheme`.
3. In both landing pages replace the matching `<svg class="phone" ...>` inside the `<figure>` with `<img src="/img/coach-today.webp" width="390" height="844" alt="..." loading="lazy">` (keep a meaningful alt text).
4. Run `python3 cloud/scripts/sync_assets.py .` (bundles `site/img/*.png|jpg|webp|svg`; this README is not served) and commit `cloud/assets/site_bundle.txt`.

Served paths: `/img/<name>` only (file names `[A-Za-z0-9_.-]`, no sub-folders).
