// Locale-aware Instagram selector map.
//
// Why this exists:
//   The platform action code used to hardcode English aria-labels and text
//   matches like `aria-label="New post"` and `text=Share`. A profile with
//   geo_country=DE renders IG in German; the selectors miss, and the action
//   fell through to a "URL no longer on /create = success" branch that
//   returned `{ success: true }` — SILENT data loss. The job was marked done
//   and never retried. A 'Hindi' profile would lose 100% of posts.
//
// Strategy:
//   Each action collects all known translations of the same UI string. We
//   build a Playwright `or()` chain so the locator matches whichever language
//   IG happens to render. Adding a new language = adding entries here.
//
// Source: collected from IG's web bundle on de/es/pt-BR/hi/id/fr/it/ja locales
// May 2026. Update if IG re-translates.

import type { Locator, Page } from 'playwright';

// Sourced translations. Order: en, es, pt-BR, de, fr, it, hi, id, ja, ko.
const T = {
  newPost: [
    'New post',           // en
    'Nueva publicación',  // es
    'Nova publicação',    // pt-BR
    'Neuer Beitrag',      // de
    'Nouvelle publication', // fr
    'Nuovo post',         // it
    'नई पोस्ट',           // hi
    'Postingan baru',     // id
    '新しい投稿',          // ja
    '새 게시물',           // ko
  ],
  share: [
    'Share',
    'Compartir',
    'Compartilhar',
    'Teilen',
    'Partager',
    'Condividi',
    'शेयर करें',
    'Bagikan',
    '共有',
    '공유',
  ],
  next: [
    'Next',
    'Siguiente',
    'Avançar',
    'Weiter',
    'Suivant',
    'Avanti',
    'अगला',
    'Berikutnya',
    '次へ',
    '다음',
  ],
  postShared: [
    'Your post has been shared',
    'Tu publicación se ha compartido',
    'Sua publicação foi compartilhada',
    'Dein Beitrag wurde geteilt',
    'Votre publication a été partagée',
    'Il tuo post è stato condiviso',
    'आपकी पोस्ट शेयर हो गई है',
    'Postingan kamu telah dibagikan',
    '投稿が共有されました',
    '게시물이 공유되었습니다',
  ],
  couldNotUpload: [
    'Could not upload photo',
    'No se pudo subir la foto',
    'Não foi possível enviar a foto',
    'Foto konnte nicht hochgeladen werden',
    'Impossible de mettre en ligne la photo',
    'Impossibile caricare la foto',
    'फोटो अपलोड नहीं हो सकी',
    'Tidak dapat mengunggah foto',
    '写真をアップロードできませんでした',
    '사진을 업로드할 수 없습니다',
  ],
  actionBlocked: [
    'Action Blocked',
    'Acción bloqueada',
    'Ação bloqueada',
    'Aktion blockiert',
    'Action bloquée',
    'Azione bloccata',
    'कार्रवाई ब्लॉक है',
    'Tindakan Diblokir',
    'アクションがブロックされました',
    '작업이 차단됨',
  ],
  tryAgainLater: [
    'Try Again Later',
    'Inténtalo de nuevo más tarde',
    'Tente novamente mais tarde',
    'Versuche es später noch einmal',
    'Réessayez plus tard',
    'Riprova più tardi',
    'बाद में पुनः प्रयास करें',
    'Coba lagi nanti',
    '後でもう一度実行してください',
    '나중에 다시 시도하세요',
  ],
} as const;

// Build a Playwright locator that matches any of the translations for a key,
// preferring aria-label match (UI buttons), then visible text. We OR locators
// so the page method finds whichever IG rendered.
export function localized(page: Page, key: keyof typeof T): Locator {
  const labels = T[key];
  let loc = page.locator(`[aria-label="${labels[0]}"]`);
  for (let i = 1; i < labels.length; i++) {
    loc = loc.or(page.locator(`[aria-label="${labels[i]}"]`));
  }
  for (const label of labels) {
    // Buttons sometimes carry the label as text rather than aria-label
    loc = loc.or(page.getByRole('button', { name: label, exact: false }));
  }
  return loc.first();
}

// Return true if ANY translation of `key` is visible on the page right now.
// Used by post-action verifiers (e.g. "did the upload error toast appear?").
export async function anyVisible(page: Page, key: keyof typeof T, timeoutMs = 2000): Promise<boolean> {
  try {
    return await localized(page, key).isVisible({ timeout: timeoutMs }).catch(() => false);
  } catch {
    return false;
  }
}

// Click whichever translation of `key` is visible. Throws if none found.
export async function clickLocalized(page: Page, key: keyof typeof T): Promise<void> {
  await localized(page, key).click();
}

// Source-of-truth strings (exposed so tests / debug logs can stringify them).
export const _IG_LABELS = T;
