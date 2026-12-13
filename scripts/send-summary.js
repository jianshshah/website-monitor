const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

const results = {
  uptime: process.env.UPTIME_RESULT,
  performance: process.env.PERF_RESULT,
  content: process.env.CONTENT_RESULT,
  visual: process.env.VISUAL_RESULT,
  seo: process.env.SEO_RESULT
};

const statusEmoji = {
  success: '✅',
  failure: '❌',
  cancelled: '⚪',
  skipped: '⏭️'
};

const statusLabel = {
  success: 'PASSED',
  failure: 'FAILED',
  cancelled: 'CANCELLED',
  skipped: 'SKIPPED'
};

function formatSummary() {
  const checks = [
    { name: 'Uptime & SSL', key: 'uptime' },
    { name: 'Performance', key: 'performance' },
    { name: 'Content Changes', key: 'content' },
    { name: 'Visual Regression', key: 'visual' },
    { name: 'SEO Audit', key: 'seo' }
  ];
  
  let allPassed = true;
  const fields = checks.map(check => {
    const result = results[check.key] || 'unknown';
    const emoji = statusEmoji[result] || '❓';
    const label = statusLabel[result] || 'UNKNOWN';
    
    if (result === 'failure') allPassed = false;
    
    return {
      name: check.name,
      value: `${emoji} ${label}`,
      inline: true
    };
  });
  
  const overallEmoji = allPassed ? '🟢' : '🔴';
  const overallLabel = allPassed ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED';
  
  return {
    embeds: [{
      title: `${overallEmoji} Monitoring Summary: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color: allPassed ? 0x00FF00 : 0xFF0000,
      fields: [
        { name: 'Overall', value: `${overallEmoji} ${overallLabel}`, inline: false },
        ...fields
      ],
      timestamp: new Date().toISOString(),
      footer: { text: 'Website Monitor • Hourly Run Complete' }
    }]
  };
}

async function sendSummary() {
  const payload = formatSummary();
  
  try {
    const response = await fetch(DISCORD_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    
    if (!response.ok) {
      console.error('Discord webhook failed:', response.status, await response.text());
    } else {
      console.log('📬 Summary notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

sendSummary().catch(console.error);