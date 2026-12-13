import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'crypto';

const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS_DIR = path.join(__dirname, '..', 'screenshots');
const BASELINES_DIR = path.join(__dirname, '..', 'visual-baselines');

const VIEWPORTS = [
  { name: 'desktop', width: 1920, height: 1080 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 375, height: 667 }
];

const PAGES = [
  { name: 'home', path: '' },
  { name: 'about', path: '/about' },
  { name: 'programs', path: '/programs' }
];

function computeImageHash(buffer) {
  return createHash('md5').update(buffer).digest('hex');
}

async function takeScreenshot(page, viewport, pageName) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000); // Let animations settle
  
  const screenshot = await page.screenshot({ 
    fullPage: true,
    animations: 'disabled'
  });
  
  return screenshot;
}

async function compareImages(baselineBuffer, currentBuffer, threshold = 0.01) {
  // Simple pixel comparison using hash for now
  // For production, use pixelmatch or similar
  const baselineHash = computeImageHash(baselineBuffer);
  const currentHash = computeImageHash(currentBuffer);
  
  if (baselineHash === currentHash) {
    return { changed: false, diffPercent: 0 };
  }
  
  // Rough size-based difference estimate
  const sizeDiff = Math.abs(baselineBuffer.length - currentBuffer.length) / baselineBuffer.length;
  return { 
    changed: sizeDiff > threshold, 
    diffPercent: (sizeDiff * 100).toFixed(2) 
  };
}

async function runVisualRegression() {
  console.log(`📸 Running visual regression for ${SITE_URL}...`);
  
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  if (!fs.existsSync(BASELINES_DIR)) fs.mkdirSync(BASELINES_DIR, { recursive: true });
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  
  const results = {
    url: SITE_URL,
    timestamp: new Date().toISOString(),
    comparisons: [],
    hasChanges: false,
    errors: []
  };
  
  for (const pageInfo of PAGES) {
    for (const viewport of VIEWPORTS) {
      const key = `${pageInfo.name}-${viewport.name}`;
      const baselinePath = path.join(BASELINES_DIR, `${key}.png`);
      const currentPath = path.join(SCREENSHOTS_DIR, `${key}-current.png`);
      const diffPath = path.join(SCREENSHOTS_DIR, `${key}-diff.png`);
      
      try {
        const pageUrl = new URL(pageInfo.path, SITE_URL).href;
        console.log(`  Capturing ${key}...`);
        
        await page.goto(pageUrl, { waitUntil: 'networkidle', timeout: 30000 });
        const screenshot = await takeScreenshot(page, viewport, pageInfo.name);
        
        // Save current
        fs.writeFileSync(currentPath, screenshot);
        
        let comparison = {
          page: pageInfo.name,
          viewport: viewport.name,
          baselineExists: fs.existsSync(baselinePath),
          changed: false,
          diffPercent: 0,
          currentPath,
          baselinePath
        };
        
        if (fs.existsSync(baselinePath)) {
          const baselineBuffer = fs.readFileSync(baselinePath);
          const result = await compareImages(baselineBuffer, screenshot);
          comparison.changed = result.changed;
          comparison.diffPercent = result.diffPercent;
          
          if (result.changed) {
            results.hasChanges = true;
            console.log(`    🔄 CHANGED (${result.diffPercent}% diff)`);
          } else {
            console.log(`    ✅ Match`);
          }
        } else {
          // First run - save as baseline
          fs.writeFileSync(baselinePath, screenshot);
          comparison.changed = true;
          comparison.firstRun = true;
          console.log(`    📸 Baseline created`);
        }
        
        results.comparisons.push(comparison);
        
      } catch (error) {
        console.error(`    ❌ Error: ${error.message}`);
        results.errors.push({ page: pageInfo.name, viewport: viewport.name, error: error.message });
        results.hasChanges = true;
      }
    }
  }
  
  await browser.close();
  
  await sendDiscordAlert(results);
  
  if (results.hasChanges && !results.comparisons.some(c => c.firstRun)) {
    console.log('🔄 Visual changes detected');
    process.exit(1);
  } else {
    console.log('✅ Visual regression complete');
  }
}

function formatDiscordEmbed(results) {
  const changed = results.comparisons.filter(c => c.changed && !c.firstRun);
  const firstRun = results.comparisons.filter(c => c.firstRun);
  const errors = results.errors;
  
  const color = errors.length > 0 ? 0xFF0000 : changed.length > 0 ? 0xFFAA00 : 0x00FF00;
  const emoji = errors.length > 0 ? '🔴' : changed.length > 0 ? '🔄' : '🟢';
  
  const fields = [
    {
      name: 'Status',
      value: `${emoji} ${errors.length > 0 ? 'ERRORS' : changed.length > 0 ? 'VISUAL CHANGES' : firstRun.length > 0 ? 'BASELINES CREATED' : 'NO CHANGES'}`,
      inline: true
    },
    {
      name: 'Comparisons',
      value: results.comparisons.length.toString(),
      inline: true
    },
    {
      name: 'Changed',
      value: changed.length.toString(),
      inline: true
    }
  ];
  
  if (changed.length > 0) {
    fields.push({
      name: 'Changed Views',
      value: changed.map(c => `• ${c.page} (${c.viewport}) - ${c.diffPercent}%`).join('\n'),
      inline: false
    });
  }
  
  if (firstRun.length > 0) {
    fields.push({
      name: 'New Baselines',
      value: firstRun.map(c => `• ${c.page} (${c.viewport})`).join('\n'),
      inline: false
    });
  }
  
  if (errors.length > 0) {
    fields.push({
      name: 'Errors',
      value: errors.map(e => `• ${e.page} (${e.viewport}): ${e.error}`).join('\n'),
      inline: false
    });
  }
  
  return {
    embeds: [{
      title: `${emoji} Visual Regression: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color,
      fields,
      timestamp: results.timestamp,
      footer: { text: 'Website Monitor • Visual Regression' }
    }]
  };
}

async function sendDiscordAlert(results) {
  const payload = formatDiscordEmbed(results);
  
  try {
    const response = await fetch(DISCORD_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    
    if (!response.ok) {
      console.error('Discord webhook failed:', response.status, await response.text());
    } else {
      console.log('📬 Visual regression notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

runVisualRegression().catch(console.error);