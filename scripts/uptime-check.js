import https from 'https';
import http from 'http';
import { URL } from 'url';
import { createHash } from 'crypto';

const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

if (!SITE_URL || !DISCORD_WEBHOOK) {
  console.error('Missing SITE_URL or DISCORD_WEBHOOK');
  process.exit(1);
}

const results = {
  url: SITE_URL,
  timestamp: new Date().toISOString(),
  checks: {}
};

async function fetchWithDetails(url, options = {}) {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const client = isHttps ? https : http;
  
  const start = Date.now();
  
  return new Promise((resolve, reject) => {
    const req = client.request(url, { 
      method: 'HEAD',
      timeout: 10000,
      ...options
    }, (res) => {
      const responseTime = Date.now() - start;
      
      // Get SSL certificate info for HTTPS
      let sslInfo = null;
      if (isHttps && res.socket.getPeerCertificate) {
        const cert = res.socket.getPeerCertificate();
        if (cert && cert.valid_to) {
          const expiry = new Date(cert.valid_to);
          const daysUntilExpiry = Math.ceil((expiry - Date.now()) / (1000 * 60 * 60 * 24));
          sslInfo = {
            issuer: cert.issuer?.CN || 'Unknown',
            validFrom: cert.valid_from,
            validTo: cert.valid_to,
            daysUntilExpiry,
            isExpired: daysUntilExpiry < 0,
            expiresSoon: daysUntilExpiry < 30
          };
        }
      }
      
      resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        responseTime,
        ssl: sslInfo,
        redirected: res.headers.location ? true : false
      });
    });
    
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    
    req.end();
  });
}

async function checkRedirectChain(url) {
  const chain = [];
  let currentUrl = url;
  let maxRedirects = 10;
  
  while (maxRedirects-- > 0) {
    try {
      const result = await fetchWithDetails(currentUrl);
      chain.push({
        url: currentUrl,
        status: result.statusCode,
        responseTime: result.responseTime
      });
      
      if (result.redirected && result.headers.location) {
        currentUrl = new URL(result.headers.location, currentUrl).href;
      } else {
        break;
      }
    } catch (e) {
      chain.push({ url: currentUrl, error: e.message });
      break;
    }
  }
  
  return chain;
}

async function runUptimeCheck() {
  console.log(`🔍 Checking uptime for ${SITE_URL}...`);
  
  try {
    // Primary check
    const primary = await fetchWithDetails(SITE_URL);
    results.checks.primary = {
      status: primary.statusCode,
      responseTime: primary.responseTime,
      healthy: primary.statusCode >= 200 && primary.statusCode < 400,
      ssl: primary.ssl
    };
    
    // Redirect chain
    results.checks.redirectChain = await checkRedirectChain(SITE_URL);
    
    // Check www variant
    const wwwUrl = SITE_URL.replace('://', '://www.');
    if (wwwUrl !== SITE_URL) {
      try {
        const www = await fetchWithDetails(wwwUrl);
        results.checks.www = {
          status: www.statusCode,
          responseTime: www.responseTime,
          healthy: www.statusCode >= 200 && www.statusCode < 400
        };
      } catch (e) {
        results.checks.www = { error: e.message };
      }
    }
    
    // Determine overall status
    const isHealthy = results.checks.primary.healthy;
    results.overall = isHealthy ? 'healthy' : 'down';
    
    // Check SSL expiry
    if (results.checks.primary.ssl?.expiresSoon) {
      results.overall = 'warning';
      results.sslWarning = `SSL expires in ${results.checks.primary.ssl.daysUntilExpiry} days`;
    }
    if (results.checks.primary.ssl?.isExpired) {
      results.overall = 'critical';
      results.sslWarning = 'SSL certificate EXPIRED';
    }
    
  } catch (error) {
    results.checks.primary = { error: error.message };
    results.overall = 'down';
    results.error = error.message;
  }
  
  // Send Discord notification
  await sendDiscordAlert(results);
  
  // Exit with error code if down
  if (results.overall === 'down') {
    console.error('❌ Site is DOWN');
    process.exit(1);
  } else if (results.overall === 'warning') {
    console.warn('⚠️ Site has warnings');
  } else {
    console.log('✅ Site is healthy');
  }
}

function formatDiscordEmbed(results) {
  const isDown = results.overall === 'down';
  const isWarning = results.overall === 'warning';
  
  const color = isDown ? 0xFF0000 : isWarning ? 0xFFAA00 : 0x00FF00;
  const statusEmoji = isDown ? '🔴' : isWarning ? '🟡' : '🟢';
  
  const fields = [
    {
      name: 'Status',
      value: `${statusEmoji} ${results.overall.toUpperCase()}`,
      inline: true
    },
    {
      name: 'Response Time',
      value: `${results.checks.primary.responseTime || 'N/A'}ms`,
      inline: true
    },
    {
      name: 'HTTP Status',
      value: results.checks.primary.status?.toString() || 'N/A',
      inline: true
    }
  ];
  
  if (results.checks.primary.ssl) {
    const ssl = results.checks.primary.ssl;
    fields.push({
      name: 'SSL Certificate',
      value: `${ssl.isExpired ? '🔴 EXPIRED' : ssl.expiresSoon ? `🟡 ${ssl.daysUntilExpiry} days left` : '🟢 Valid'}\nIssuer: ${ssl.issuer}\nExpires: ${new Date(ssl.validTo).toLocaleDateString()}`,
      inline: false
    });
  }
  
  if (results.checks.redirectChain.length > 1) {
    fields.push({
      name: 'Redirect Chain',
      value: results.checks.redirectChain.map(r => `${r.status || 'ERR'} ${r.url}`).join('\n'),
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
      title: `${statusEmoji} Uptime Check: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color,
      fields,
      timestamp: results.timestamp,
      footer: { text: 'Website Monitor • GitHub Actions' }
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
      console.log('📬 Discord notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

runUptimeCheck().catch(console.error);