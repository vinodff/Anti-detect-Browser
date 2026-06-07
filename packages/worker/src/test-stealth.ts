import { launchStealthBrowser, closeStealthSession, gotoYouTube } from './browser/stealthChromium';
async function main() {
  console.log('[Phantom] Launching with all 8 layers active...');
  const session = await launchStealthBrowser({ profileId: 'phantom-test-yt' });
  console.log('[Phantom] Real Chrome:', session.usedRealChrome);
  console.log('[Phantom] Going Google → search → YouTube...');
  await gotoYouTube(session.page, { search: 'youtube trending india' });
  await new Promise((r) => setTimeout(r, 5000));
  const info = await session.page.evaluate(() => {
    const body = document.body?.textContent ?? '';
    return {
      url: location.href,
      title: document.title,
      bot: body.includes("confirm you're not a bot") || body.includes("not a robot"),
      grid: !!document.querySelector('ytd-rich-grid-renderer, #contents'),
      videos: document.querySelectorAll('ytd-rich-item-renderer, ytd-video-renderer').length,
    };
  });
  console.log('[Phantom] Result:', JSON.stringify(info, null, 2));
  await session.page.screenshot({ path: 'C:/TEMP/phantom-yt-final.png', fullPage: false });
  await closeStealthSession(session);
}
main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
