import https from 'https';
import http from 'http';
import { URL } from 'url';
import { JSDOM } from 'jsdom';

const SITE_URL = process.env.SITE_URL;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;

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
      res.on('end', () => resolve({ html: data, statusCode: res.statusCode, headers: res.headers }));
    }).on('error', reject).on('timeout', () => reject(new Error('Timeout')));
  });
}

async function fetchXml(url) {
  try {
    const { html } = await fetchHtml(url);
    return html;
  } catch {
    return null;
  }
}

function analyzeSeo(dom, url) {
  const document = dom.window.document;
  const issues = [];
  const warnings = [];
  const passed = [];
  
  // Title
  const title = document.querySelector('title');
  if (!title) issues.push('Missing <title> tag');
  else if (title.textContent.length < 30) warnings.push('Title too short (<30 chars)');
  else if (title.textContent.length > 60) warnings.push('Title too long (>60 chars)');
  else passed.push('Title length OK');
  
  // Meta description
  const metaDesc = document.querySelector('meta[name="description"]');
  if (!metaDesc) issues.push('Missing meta description');
  else if (metaDesc.content.length < 70) warnings.push('Meta description too short (<70 chars)');
  else if (metaDesc.content.length > 160) warnings.push('Meta description too long (>160 chars)');
  else passed.push('Meta description length OK');
  
  // H1
  const h1s = document.querySelectorAll('h1');
  if (h1s.length === 0) issues.push('Missing H1');
  else if (h1s.length > 1) warnings.push(`Multiple H1s (${h1s.length})`);
  else passed.push('Single H1 present');
  
  // Canonical
  const canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) warnings.push('Missing canonical URL');
  else passed.push('Canonical URL present');
  
  // Open Graph
  const ogTitle = document.querySelector('meta[property="og:title"]');
  const ogDesc = document.querySelector('meta[property="og:description"]');
  const ogImage = document.querySelector('meta[property="og:image"]');
  const ogUrl = document.querySelector('meta[property="og:url"]');
  const ogType = document.querySelector('meta[property="og:type"]');
  
  if (!ogTitle || !ogDesc || !ogImage) warnings.push('Incomplete Open Graph tags');
  else passed.push('Open Graph tags present');
  
  // Twitter Card
  const twitterCard = document.querySelector('meta[name="twitter:card"]');
  if (!twitterCard) warnings.push('Missing Twitter Card');
  else passed.push('Twitter Card present');
  
  // Viewport
  const viewport = document.querySelector('meta[name="viewport"]');
  if (!viewport) issues.push('Missing viewport meta tag');
  else passed.push('Viewport meta present');
  
  // Lang attribute
  const htmlLang = document.documentElement.lang;
  if (!htmlLang) warnings.push('Missing lang attribute on <html>');
  else passed.push('Language declared');
  
  // Images without alt
  const images = document.querySelectorAll('img');
  const missingAlt = Array.from(images).filter(img => !img.alt).length;
  if (missingAlt > 0) warnings.push(`${missingAlt} image(s) missing alt text`);
  else if (images.length > 0) passed.push('All images have alt text');
  
  // Structured data
  const jsonLd = document.querySelectorAll('script[type="application/ld+json"]');
  if (jsonLd.length === 0) warnings.push('No JSON-LD structured data');
  else passed.push(`${jsonLd.length} JSON-LD block(s) found`);
  
  // Robots meta
  const robots = document.querySelector('meta[name="robots"]');
  if (robots && robots.content.includes('noindex')) issues.push('Page has noindex');
  
  return { issues, warnings, passed };
}

async function checkSitemap(baseUrl) {
  const sitemapUrl = new URL('/sitemap.xml', baseUrl).href;
  const xml = await fetchXml(sitemapUrl);
  
  if (!xml) return { exists: false, error: 'Not found' };
  
  try {
    const dom = new JSDOM(xml, { contentType: 'application/xml' });
    const urls = dom.window.document.querySelectorAll('url');
    return { exists: true, urlCount: urls.length, sitemapUrl };
  } catch {
    return { exists: true, error: 'Invalid XML' };
  }
}

async function checkRobotsTxt(baseUrl) {
  const robotsUrl = new URL('/robots.txt', baseUrl).href;
  const content = await fetchXml(robotsUrl);
  
  if (!content) return { exists: false };
  
  const hasSitemap = content.includes('Sitemap:');
  const hasDisallow = content.includes('Disallow:');
  
  return { exists: true, hasSitemap, hasDisallow, content: content.slice(0, 500) };
}

async function checkSecurityHeaders(headers) {
  const checks = {
    hsts: headers['strict-transport-security'] ? 'Present' : 'Missing',
    csp: headers['content-security-policy'] ? 'Present' : 'Missing',
    xFrameOptions: headers['x-frame-options'] ? 'Present' : 'Missing',
    xContentType: headers['x-content-type-options'] ? 'Present' : 'Missing',
    referrerPolicy: headers['referrer-policy'] ? 'Present' : 'Missing',
    permissionsPolicy: headers['permissions-policy'] ? 'Present' : 'Missing'
  };
  
  const missing = Object.entries(checks).filter(([, v]) => v === 'Missing').map(([k]) => k);
  return { checks, missing };
}

async function runSeoCheck() {
  console.log(`🔍 Running SEO audit for ${SITE_URL}...`);
  
  const results = {
    url: SITE_URL,
    timestamp: new Date().toISOString(),
    seo: {},
    sitemap: {},
    robots: {},
    security: {},
    summary: { issues: 0, warnings: 0, passed: 0 }
  };
  
  try {
    // Main page
    const { html, statusCode, headers } = await fetchHtml(SITE_URL);
    results.seo.statusCode = statusCode;
    
    const dom = new JSDOM(html);
    const analysis = analyzeSeo(dom, SITE_URL);
    results.seo = { ...analysis, url: SITE_URL };
    
    // Sitemap
    results.sitemap = await checkSitemap(SITE_URL);
    if (!results.sitemap.exists) analysis.warnings.push('No sitemap.xml found');
    
    // Robots.txt
    results.robots = await checkRobotsTxt(SITE_URL);
    if (!results.robots.exists) analysis.warnings.push('No robots.txt found');
    
    // Security headers
    results.security = await checkSecurityHeaders(headers);
    if (results.security.missing.length > 0) {
      analysis.warnings.push(`Missing security headers: ${results.security.missing.join(', ')}`);
    }
    
    // Summary
    results.summary.issues = analysis.issues.length;
    results.summary.warnings = analysis.warnings.length;
    results.summary.passed = analysis.passed.length;
    
  } catch (error) {
    results.error = error.message;
    results.summary.issues = 1;
  }
  
  await sendDiscordAlert(results);
  
  if (results.summary.issues > 0) {
    process.exit(1);
  }
}

function formatDiscordEmbed(results) {
  const { issues, warnings, passed } = results.seo;
  const hasError = !!results.error;
  
  const color = hasError ? 0xFF0000 : issues > 0 ? 0xFF0000 : warnings > 0 ? 0xFFAA00 : 0x00FF00;
  const emoji = hasError ? '🔴' : issues > 0 ? '🔴' : warnings > 0 ? '🟡' : '🟢';
  
  const fields = [
    {
      name: 'Status',
      value: `${emoji} ${hasError ? 'ERROR' : issues > 0 ? 'ISSUES FOUND' : warnings > 0 ? 'WARNINGS' : 'ALL GOOD'}`,
      inline: true
    },
    {
      name: 'Issues',
      value: issues.toString(),
      inline: true
    },
    {
      name: 'Warnings',
      value: warnings.toString(),
      inline: true
    },
    {
      name: 'Passed',
      value: passed.toString(),
      inline: true
    }
  ];
  
  if (issues.length > 0) {
    fields.push({
      name: '❌ Issues',
      value: issues.map(i => `• ${i}`).join('\n'),
      inline: false
    });
  }
  
  if (warnings.length > 0) {
    fields.push({
      name: '⚠️ Warnings',
      value: warnings.slice(0, 10).map(w => `• ${w}`).join('\n'),
      inline: false
    });
  }
  
  if (results.sitemap.exists) {
    fields.push({
      name: '📄 Sitemap',
      value: `Found (${results.sitemap.urlCount || 0} URLs)`,
      inline: true
    });
  } else {
    fields.push({
      name: '📄 Sitemap',
      value: '❌ Not found',
      inline: true
    });
  }
  
  if (results.robots.exists) {
    fields.push({
      name: '🤖 Robots.txt',
      value: 'Found',
      inline: true
    });
  } else {
    fields.push({
      name: '🤖 Robots.txt',
      value: '❌ Not found',
      inline: true
    });
  }
  
  const missingSecurity = results.security.missing?.length || 0;
  fields.push({
    name: '🔒 Security Headers',
    value: missingSecurity > 0 ? `Missing: ${results.security.missing.join(', ')}` : 'All present',
    inline: true
  });
  
  if (results.error) {
    fields.push({
      name: 'Error',
      value: results.error,
      inline: false
    });
  }
  
  return {
    embeds: [{
      title: `${emoji} SEO Audit: ${new URL(SITE_URL).hostname}`,
      url: SITE_URL,
      color,
      fields,
      timestamp: results.timestamp,
      footer: { text: 'Website Monitor • SEO Audit' }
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
      console.log('📬 SEO notification sent');
    }
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
  }
}

runSeoCheck().catch(console.error);