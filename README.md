# Website Monitor

Comprehensive website monitoring running on GitHub Actions with Discord notifications.

## Features

| Check | Description | Frequency |
|-------|-------------|-----------|
| **Uptime & SSL** | HTTP status, response time, SSL expiry, redirect chains | Hourly |
| **Performance** | Lighthouse CI (Core Web Vitals, accessibility, SEO, best practices) | Hourly |
| **Content Changes** | Detects HTML/text changes on key pages | Hourly |
| **Visual Regression** | Playwright screenshots (desktop/tablet/mobile) with diff detection | Hourly |
| **SEO Audit** | Meta tags, Open Graph, structured data, sitemap, robots.txt, security headers | Hourly |

## Quick Start

### 1. Create GitHub Repository
```bash
cd /Users/jianshshah/website-monitor
git init
git add .
git commit -m "Initial monitoring setup"
gh repo create website-monitor --private --source=. --push
```

### 2. Add Discord Webhook Secret
1. Go to your repo → **Settings** → **Secrets and variables** → **Actions**
2. Click **New repository secret**
3. Name: `DISCORD_WEBHOOK`
4. Value: `https://discord.com/api/webhooks/...` (your webhook URL)

### 3. Enable Actions
- Go to **Actions** tab → Enable workflows if prompted
- The workflow runs **hourly at minute 0** (cron: `0 * * * *`)

### 4. Optional: Lighthouse CI GitHub App (for PR comments)
1. Install [Lighthouse CI GitHub App](https://github.com/apps/lhci)
2. Add `LHCI_GITHUB_APP_TOKEN` as a secret (get from LHCI dashboard)

## Customization

### Monitor Different URLs
Edit `.github/workflows/monitor.yml`:
```yaml
env:
  SITE_URL: https://your-site.com
```

### Add/Remove Pages to Monitor
Edit `scripts/content-check.js` and `scripts/visual-regression.js`:
```javascript
const PAGES = [
  { name: 'home', path: '' },
  { name: 'about', path: '/about' },
  { name: 'custom-page', path: '/your-page' }
];
```

### Adjust Performance Budgets
Edit `lighthouserc.json`:
```json
"assertions": {
  "categories:performance": ["error", { "minScore": 0.8 }],
  "largest-contentful-paint": ["warn", { "maxNumericValue": 4000 }]
}
```

### Change Schedule
Edit `.github/workflows/monitor.yml`:
```yaml
on:
  schedule:
    - cron: '0 * * * *'  # Hourly
    # - cron: '*/15 * * * *'  # Every 15 min
    # - cron: '0 9 * * *'  # Daily at 9 AM UTC
```

## Discord Notifications

Each check sends a rich embed with:
- ✅ **Green** = All good
- 🟡 **Yellow** = Warnings (performance budgets, content changes)
- 🔴 **Red** = Critical (downtime, SSL expiry, errors)

Summary notification sent after all checks complete.

## Local Development

```bash
# Install dependencies
npm install

# Run individual checks
npm run uptime
npm run performance
npm run content
npm run visual
npm run seo

# Install Playwright browsers (for visual regression)
npx playwright install --with-deps chromium
```

## File Structure

```
website-monitor/
├── .github/workflows/monitor.yml    # GitHub Actions workflow
├── lighthouserc.json                # Lighthouse CI config
├── package.json                     # Dependencies
├── scripts/
│   ├── uptime-check.js              # Uptime + SSL + redirects
│   ├── performance-check.js         # Lighthouse results parser
│   ├── content-check.js             # HTML diff detection
│   ├── visual-regression.js         # Playwright screenshots
│   ├── seo-check.js                 # SEO + security audit
│   └── send-summary.js              # Combined summary
├── baselines/                       # Content baselines (auto-generated)
├── visual-baselines/                # Screenshot baselines (auto-generated)
└── screenshots/                     # Current run screenshots (on failure)
```

## Costs

- **GitHub Actions**: Free for public repos, 2000 min/month for private
- **Discord Webhooks**: Free
- **Lighthouse CI Storage**: Free (temporary public storage)

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Visual regression fails first run | Creates baselines automatically, re-run passes |
| Lighthouse CI fails | Check if site blocks headless Chrome; add `--no-sandbox` if needed |
| Content check noisy | Adjust `normalizeHtml()` to ignore dynamic content |
| Discord not receiving | Verify webhook URL in secrets; check Actions logs |

## License

MIT