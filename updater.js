// ============================================================
// AUTO‑INSTALL DEPENDENCIES (if missing)
// ============================================================
try {
  require.resolve('dotenv');
  require.resolve('playwright');
} catch (e) {
  const { execSync } = require('child_process');
  console.log('📦 Required dependencies not found. Installing...');
  try {
    execSync('npm.cmd install', { stdio: 'inherit' });
    console.log('✅ Dependencies installed.');
    console.log('🌐 Installing Playwright browsers (this may take a moment)...');
    execSync('npx.cmd playwright install', { stdio: 'inherit' });
    console.log('✅ Browsers installed.');
  } catch (installErr) {
    console.error('❌ Failed to install dependencies. Please run manually:');
    console.error('   npm.cmd install');
    console.error('   npx.cmd playwright install');
    process.exit(1);
  }
}

// Now load environment variables and require modules
require('dotenv').config();
const { chromium, firefox, webkit } = require('playwright');
const fs = require('fs').promises;
const path = require('path');

// ------------------------------------------------------------------
// CONFIGURATION
// ------------------------------------------------------------------
const SITES_FILE = process.env.SITES_FILE || 'sites.txt';
const LOG_FILE = process.env.LOG_FILE || 'update-log.txt';
const HEADLESS = process.env.HEADLESS === 'true';
const BROWSER_TYPE = process.env.BROWSER || 'chromium';

const ADMIN_USER = process.env.WP_ADMIN_USER;
const ADMIN_PASS = process.env.WP_ADMIN_PASS;

if (!ADMIN_USER || !ADMIN_PASS) {
  console.error('❌ Missing admin credentials. Set WP_ADMIN_USER and WP_ADMIN_PASS in .env');
  process.exit(1);
}

const NAVIGATION_TIMEOUT = parseInt(process.env.NAVIGATION_TIMEOUT) || 60000;
const ACTION_TIMEOUT = parseInt(process.env.ACTION_TIMEOUT) || 30000;

// Browser launcher map
const browsers = { chromium, firefox, webkit };
const launchBrowser = browsers[BROWSER_TYPE];
if (!launchBrowser) {
  console.error(`❌ Unsupported browser: ${BROWSER_TYPE}. Use chromium, firefox, or webkit.`);
  process.exit(1);
}

// ------------------------------------------------------------------
// HELPER: Logging
// ------------------------------------------------------------------
async function logMessage(message) {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] ${message}\n`;
  await fs.appendFile(LOG_FILE, entry);
  console.log(entry.trim());
}

// ------------------------------------------------------------------
// HELPER: Safe click with retry
// ------------------------------------------------------------------
async function safeClick(page, selector, timeout = ACTION_TIMEOUT) {
  try {
    await page.waitForSelector(selector, { timeout });
    await page.click(selector);
    return true;
  } catch (error) {
    await logMessage(`  ⚠️ Click failed on "${selector}": ${error.message}`);
    return false;
  }
}

// ------------------------------------------------------------------
// CORE FUNCTION: Process one site
// ------------------------------------------------------------------
async function processSite(siteUrl, browser) {
  const page = await browser.newPage();
  const logPrefix = `[${siteUrl}]`;

  try {
    await logMessage(`${logPrefix} Starting`);

    // 1. Login
    await page.goto(`${siteUrl}/wp-admin`, { timeout: NAVIGATION_TIMEOUT });
    await page.waitForLoadState('networkidle');

    await logMessage(`${logPrefix} Logging in...`);
    await page.fill('#user_login', ADMIN_USER);
    await page.fill('#user_pass', ADMIN_PASS);
    await page.click('#wp-submit');
    await page.waitForNavigation({ timeout: NAVIGATION_TIMEOUT });

    const loggedIn = await page.isVisible('#wpadminbar');
    if (!loggedIn) {
      throw new Error('Login failed – check credentials or site.');
    }
    await logMessage(`${logPrefix} Login successful`);

    // 2. Updates page
    await page.goto(`${siteUrl}/wp-admin/update-core.php`, { timeout: NAVIGATION_TIMEOUT });
    await page.waitForLoadState('networkidle');

    const hasUpdates = await page.isVisible('.update-message:not(.up-to-date)');
    if (!hasUpdates) {
      await logMessage(`${logPrefix} No updates available.`);
    } else {
      await logMessage(`${logPrefix} Updates found – applying...`);

      // Core update
      const coreUpdateBtn = '#upgrade .button-primary';
      if (await page.isVisible(coreUpdateBtn)) {
        await logMessage(`${logPrefix}  Updating WordPress core...`);
        await safeClick(page, coreUpdateBtn);
        await page.waitForNavigation({ timeout: NAVIGATION_TIMEOUT });
        await page.waitForSelector('.updated, .error', { timeout: 10000 });
        const success = await page.isVisible('.updated');
        if (success) {
          await logMessage(`${logPrefix}  Core update completed.`);
        } else {
          await logMessage(`${logPrefix}  ⚠️ Core update may have failed.`);
        }
      }

      // Plugin updates
      const pluginCheckbox = '#plugins-filter [type="checkbox"]';
      if (await page.isVisible(pluginCheckbox)) {
        await page.check(pluginCheckbox);
        await logMessage(`${logPrefix}  Updating selected plugins...`);
        await safeClick(page, '#update-plugins');
        await page.waitForNavigation({ timeout: NAVIGATION_TIMEOUT });
        const pluginSuccess = await page.isVisible('.updated');
        if (pluginSuccess) {
          await logMessage(`${logPrefix}  Plugin updates completed.`);
        } else {
          await logMessage(`${logPrefix}  ⚠️ Plugin updates may have issues.`);
        }
      }

      // Theme updates
      const themeCheckbox = '#themes-filter [type="checkbox"]';
      if (await page.isVisible(themeCheckbox)) {
        await page.check(themeCheckbox);
        await logMessage(`${logPrefix}  Updating selected themes...`);
        await safeClick(page, '#update-themes');
        await page.waitForNavigation({ timeout: NAVIGATION_TIMEOUT });
        const themeSuccess = await page.isVisible('.updated');
        if (themeSuccess) {
          await logMessage(`${logPrefix}  Theme updates completed.`);
        } else {
          await logMessage(`${logPrefix}  ⚠️ Theme updates may have issues.`);
        }
      }

      // Re‑check if any remain
      await page.reload();
      const stillHasUpdates = await page.isVisible('.update-message:not(.up-to-date)');
      if (stillHasUpdates) {
        await logMessage(`${logPrefix}  ⚠️ Some updates still pending.`);
      }
    }

    // 3. Health checks
    await logMessage(`${logPrefix} Running health checks...`);

    // Site Health
    await page.goto(`${siteUrl}/wp-admin/site-health.php`, { timeout: NAVIGATION_TIMEOUT });
    await page.waitForLoadState('networkidle');

    const hasCritical = await page.isVisible('.site-health-issues .health-critical');
    if (hasCritical) {
      const issues = await page.textContent('.site-health-issues .health-critical');
      await logMessage(`${logPrefix}  ⚠️ Critical issues found: ${issues.trim()}`);
    } else {
      await logMessage(`${logPrefix}  ✅ No critical site health issues.`);
    }

    // Front‑end check
    const frontendResponse = await page.goto(siteUrl, { timeout: NAVIGATION_TIMEOUT });
    if (frontendResponse.status() === 200) {
      await logMessage(`${logPrefix}  ✅ Front‑end is reachable (HTTP 200).`);
    } else {
      await logMessage(`${logPrefix}  ⚠️ Front‑end returned status ${frontendResponse.status()}`);
    }

    await logMessage(`${logPrefix} Finished successfully.`);
  } catch (error) {
    await logMessage(`${logPrefix} ❌ ERROR: ${error.message}`);
    await page.screenshot({ path: `error-${siteUrl.replace(/https?:\/\//, '')}-${Date.now()}.png` });
  } finally {
    await page.close();
  }
}

// ------------------------------------------------------------------
// MAIN
// ------------------------------------------------------------------
(async function main() {
  try {
    const sitesContent = await fs.readFile(SITES_FILE, 'utf-8');
    const sites = sitesContent.split('\n')
      .map(s => s.trim())
      .filter(s => s.length > 0 && !s.startsWith('#'));

    if (sites.length === 0) {
      console.log('❌ No sites found in sites.txt');
      return;
    }

    console.log(`Found ${sites.length} site(s) to process.`);

    const browser = await launchBrowser.launch({
      headless: HEADLESS,
      slowMo: 200
    });

    for (const site of sites) {
      await processSite(site, browser);
    }

    await browser.close();
    console.log('✅ All sites processed. Check update-log.txt for details.');
  } catch (error) {
    console.error('Fatal error:', error);
  }
})();