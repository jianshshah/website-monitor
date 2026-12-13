import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LHCI_DIR = path.join(__dirname, '..', '.lighthouseci');

async function runPerformanceCheck() {
  console.log(`📊 Checking performance for ${SITE_URL}...`);
  
  const results = {
    url: SITE_URL,
    timestamp: new Date().toISOString(),
    overall: 'unknown',
    metrics: {},
    budgets: {},
    failedAssertions: []
  };
  
  // Find latest Lighthouse CI run
  try {
    if (!fs.existsSync(LHCI_DIR)) {
      throw new Error('Lighthouse CI directory not found');
    }
    
    const runs = fs.readdirSync(LHCI_DIR).filter(d => d.startsWith('run-')).sort().reverse();
    if (runs.length === 0) {
      throw new Error('No Lighthouse CI runs found');
    }
    
    const latestRun = runs[0];
    const runPath = path.join(LHCI_DIR, latestRun);
    const reportFiles = fs.readdirSync(runPath).filter(f => f.endsWith('.report.json'));
    
    if (reportFiles.length === 0) {
      throw new Error('No report files found');
    }
    
    // Use the first (median) run report
    const reportPath = path.join(runPath, reportFiles[0]);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
    
    // Extract key metrics
    const categories = report.categories;
    const audits = report.audits;
    
    results.metrics = {
      performance: categories.performance?.score ?? 0,
      accessibility: categories.accessibility?.score ?? 0,
      'best-practices': categories['best-practices']?.score ?? 0,
      seo: categories.seo?.score ?? 0,
      fcp: audits['first-contentful-paint']?.numericValue ?? 0,
      lcp: audits['largest-contentful-paint']?.numericValue ?? 0,
      cls: audits['cumulative-layout-shift']?.numericValue ?? 0,
      tbt: audits['total-blocking-time']?.numericValue ?? 0,
      tti: audits['interactive']?.numericValue ?? 0
    };
    
    // Check budgets
    const budgets = {
      performance: { min: 0.8, actual: results.metrics.performance },
      accessibility: { min: 0.9, actual: results.metrics.accessibility },
      'best-practices': { min: 0.8, actual: results.metrics['best-practices'] },
      seo: { min: 0.8, actual: results.metrics.seo },
      fcp: { max: 2500, actual: results.metrics.fcp },
      lcp: { max: 4000, actual: results.metrics.lcp },
      cls: { max: 0.1, actual: results.metrics.cls },
      tbt: { max: 300, actual: results.metrics.tbt },
      tti: { max: 3800, actual: results.metrics.tti }
    };
    
    results.budgets = budgets;
    
    // Find failed assertions
    for (const [key, budget] of Object.entries(budgets)) {
      let passed = false;
      if ('min' in budget) passed = budget.actual >= budget.min;
      else if ('max' in budget) passed = budget.actual <= budget.max;
      
      if (!passed) {
        results.failedAssertions.push({
          metric: key,
          expected: budget.min ?? budget.max,
          actual: budget.actual,
          type: 'min' in budget ? 'minimum' : 'maximum'
        });
      }
    }
    
    // Determine overall status
    if (results.failedAssertions.some(a => ['performance', 'accessibility', 'best-practices', 'seo'].includes(a.metric))) {
      results.overall = 'failed';
    } else if (results.failedAssertions.length > 0) {
      results.overall = 'warning';
    } else {
      results.overall = 'passed';
    }
    
  } catch (error) {
    results.overall = 'error';
    results.error = error.message;
    console.error('Performance check error:', error);
  }
  
  await sendDiscordAlert(results);
  
  // Only exit with error if we actually got results but they failed
  if (results.overall === 'failed') {
    process.exit(1);
  } else if (results.overall === 'error' && results.error.includes('Lighthouse CI')) {
    // Don't fail if Lighthouse CI just hasn't run yet
    console.log('Lighthouse CI not available yet, skipping failure');
  } else if (results.overall === 'error') {
    process.exit(1);
  }
}

function formatDiscordEmbed(results) {
  const statusConfig = {
    passed: { emoji: '🟢', color: 0x00FF00, label: 'PASSED' },
    warning: { emoji: '🟡', color: 0xFFAA00, label: 'WARNINGS' },
    failed: { emoji: '🔴', color: 0xFF0000, label: 'FAILED' },
    error: { emoji: '🔴', color: 0xFF0000, label: 'ERROR' },
    unknown: { emoji: '⚪', color: 0x808080, label: 'UNKNOWN' }
  };
  
  const config = statusConfig[results.overall] || statusConfig.unknown;
  
  const fields = [
    {
      name: 'Overall',
      value: `${config.emoji} ${config.label}`,
      inline: true
    },
    {
      name: 'Performance',
      value: `${(results.metrics.performance * 100).toFixed(0)}%`,
      inline: true
    },
    {
      name: 'Accessibility',
      value: `${(results.metrics.accessibility * 100).toFixed(0)}%`,
      inline: true
    },
    {
      name: 'Best Practices',
      value: `${(results.metrics['best-practices'] * 100).toFixed(0)}%`,
      inline: true
    },
    {
      name: 'SEO',
      value: `${(results.metrics.seo * 100).toFixed(0)}%`,
      inline: true
    }
  ];
  
  // Core Web Vitals
  const cwvFields = [];
  if (results.metrics.fcp) cwvFields.push(`FCP: ${(results.metrics.fcp / 1000).toFixed(1)}s`);
  if (results.metrics.lcp) cwvFields.push(`LCP: ${(results.metrics.lcp / 1000).toFixed(1)}s`);
  if (results.metrics.cls !== undefined) cwvFields.push(`CLS: ${results.metrics.cls.toFixed(3)}`);
  if (results.metrics.tbt) cwvFields.push(`TBT: ${(results.metrics.tbt / 1000).toFixed(1)}s`);
  if (results.metrics.tti) cwvFields.push(`TTI: ${(results.metrics.tti / 1000).toFixed(1)}s`);
  
  if (cwvFields.length > 0) {
    fields.push({
      name: 'Core Web Vitals',
      value: cwvFields.join(' | '),
      inline: false
    });
  }
  
  if (results.failedAssertions.length > 0) {
    fields.push({
      name: 'Failed Budgets',
      value: results.failedAssertions.map(a => 
        `🔴 ${a.metric}: ${a.actual.toFixed(2)} (${a.type} ${a.expected})`
      ).join('\n'),
      inline: false
    });
  }
  
  if (results.error) {
    fields.push({
      name: 'Error',
      value: results.error,
      inline: false
    });
  }
  
  return {
    embeds: [{
      title: `${config.emoji} Performance Check: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color: config.color,
      fields,
      timestamp: results.timestamp,
      footer: { text: 'Website Monitor • Lighthouse CI' }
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
      console.log('📬 Performance notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

runPerformanceCheck().catch(console.error);