import https from 'https';
import http from 'http';
import { URL } from 'url';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASELINES_DIR = path.join(__dirname, '..', 'baselines');

async function fetchHtml(url) {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const client = isHttps ? https : http;
  
  return new Promise((resolve, reject) => {
    client.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchHtml(new URL(res.headers.location, url).href).then(resolve).catch(reject);
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ html: data, statusCode: res.statusCode }));
    }).on('error', reject).on('timeout', () => reject(new Error('Timeout')));
  });
}

function normalizeHtml(html) {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<\!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTextContent(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeHash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

function simpleDiff(oldText, newText) {
  const oldWords = oldText.split(/\s+/);
  const newWords = newText.split(/\s+/);
  const changes = [];
  let i = 0, j = 0;
  while (i < oldWords.length || j < newWords.length) {
    if (i < oldWords.length && j < newWords.length && oldWords[i] === newWords[j]) {
      i++; j++;
    } else if (j < newWords.length && (i >= oldWords.length || !oldWords.slice(i).includes(newWords[j]))) {
      changes.push(`+${newWords[j]}`);
      j++;
    } else if (i < oldWords.length) {
      changes.push(`-${oldWords[i]}`);
      i++;
    } else {
      break;
    }
  }
  return changes.slice(0, 20).join('\n');
}

async function checkPage(url, pageName) {
  const baselineFile = path.join(BASELINES_DIR, `${pageName}.json`);
  let baseline = null;
  
  if (fs.existsSync(baselineFile)) {
    baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf-8'));
  }
  
  const { html, statusCode } = await fetchHtml(url);
  const normalized = normalizeHtml(html);
  const textContent = getTextContent(html);
  const hash = computeHash(normalized);
  
  const result = {
    url,
    pageName,
    statusCode,
    hash,
    timestamp: new Date().toISOString(),
    changed: false,
    diff: null
  };
  
  if (baseline) {
    if (baseline.hash !== hash) {
      result.changed = true;
      result.diff = simpleDiff(baseline.textContent, textContent);
    }
  } else {
    result.changed = true;
    result.diff = 'Initial baseline created';
  }
  
  fs.writeFileSync(baselineFile, JSON.stringify({
    hash,
    textContent,
    timestamp: result.timestamp
  }, null, 2));
  
  return result;
}

async function runContentCheck() {
  console.log(`📝 Checking content changes for ${SITE_URL}...`);
  
  if (!fs.existsSync(BASELINES_DIR)) {
    fs.mkdirSync(BASELINES_DIR, { recursive: true });
  }
  
  const pages = [
    { name: 'home', path: '' },
    { name: 'about', path: '/about' },
    { name: 'contact', path: '/contact' },
    { name: 'programs', path: '/programs' }
  ];
  
  const results = {
    url: SITE_URL,
    timestamp: new Date().toISOString(),
    pages: [],
    hasChanges: false
  };
  
  for (const page of pages) {
    try {
      const pageUrl = new URL(page.path, SITE_URL).href;
      const result = await checkPage(pageUrl, page.name);
      results.pages.push(result);
      if (result.changed) results.hasChanges = true;
      console.log(`  ${page.name}: ${result.changed ? '🔄 CHANGED' : '✅ Same'}`);
    } catch (error) {
      results.pages.push({
        url: new URL(page.path, SITE_URL).href,
        pageName: page.name,
        error: error.message,
        changed: false
      });
      console.error(`  ${page.name}: ❌ Error - ${error.message}`);
    }
  }
  
  await sendDiscordAlert(results);
  
  if (results.hasChanges) {
    console.log('📝 Content changes detected');
  } else {
    console.log('✅ No content changes');
  }
}

function formatDiscordEmbed(results) {
  const changedPages = results.pages.filter(p => p.changed && !p.error);
  const errorPages = results.pages.filter(p => p.error);
  
  const color = changedPages.length > 0 ? 0xFFAA00 : errorPages.length > 0 ? 0xFF0000 : 0x00FF00;
  const emoji = changedPages.length > 0 ? '🔄' : errorPages.length > 0 ? '🔴' : '🟢';
  
  const fields = [
    {
      name: 'Status',
      value: `${emoji} ${changedPages.length > 0 ? 'CHANGES DETECTED' : errorPages.length > 0 ? 'ERRORS' : 'NO CHANGES'}`,
      inline: true
    },
    {
      name: 'Pages Checked',
      value: results.pages.length.toString(),
      inline: true
    },
    {
      name: 'Changed',
      value: changedPages.length.toString(),
      inline: true
    }
  ];
  
  if (changedPages.length > 0) {
    fields.push({
      name: 'Changed Pages',
      value: changedPages.map(p => `• ${p.pageName} (${p.statusCode})`).join('\n'),
      inline: false
    });
    
    const firstDiff = changedPages.find(p => p.diff);
    if (firstDiff) {
      fields.push({
        name: `Sample Diff: ${firstDiff.pageName}`,
        value: `\`\`\`diff\n${firstDiff.diff.slice(0, 1000)}\n\`\`\``,
        inline: false
      });
    }
  }
  
  if (errorPages.length > 0) {
    fields.push({
      name: 'Errors',
      value: errorPages.map(p => `• ${p.pageName}: ${p.error}`).join('\n'),
      inline: false
    });
  }
  
  return {
    embeds: [{
      title: `${emoji} Content Check: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color,
      fields,
      timestamp: results.timestamp,
      footer: { text: 'Website Monitor • Content Detection' }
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
      console.log('📬 Content notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

runContentCheck().catch(console.error);