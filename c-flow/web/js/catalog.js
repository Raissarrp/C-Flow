import { mergeCatalogPackage } from './model.js';

// The web app uses a same-origin endpoint. Android packaging can set a remote HTTPS URL.
const catalogUrl = './api/catalog';

export function hasCatalog() {
  return !globalThis.Capacitor?.isNativePlatform?.() || catalogUrl.startsWith('https://');
}

export async function syncCatalog(store) {
  const summary = { questions: 0, updated: 0, conflicts: 0, pending: false };
  let snapshot = await store.read();
  for (let page = 0; page < 25; page += 1) {
    const version = snapshot.catalogVersion ?? 0;
    const url = new URL(catalogUrl, document.baseURI);
    url.searchParams.set('depois', version);
    let response;
    try {
      response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    } catch {
      throw new Error('Não foi possível acessar o catálogo. Tente novamente com internet.');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) throw new Error(payload?.erro || 'Catálogo indisponível.');
    const packet = payload.pacote;
    if (packet === null) return summary;
    if (!Number.isSafeInteger(packet?.versao) || packet.versao <= version) {
      throw new Error('Versão inválida no catálogo.');
    }
    snapshot = await store.change(current => {
      if ((current.catalogVersion ?? 0) >= packet.versao) return current;
      const { bank, report } = mergeCatalogPackage(current.bank, packet.banco, packet.atualizacoes ?? []);
      summary.questions += report.questoes;
      summary.updated += report.updated;
      summary.conflicts += report.conflitos;
      return { ...current, bank, catalogVersion: packet.versao, catalogUpdatedAt: Date.now() };
    });
  }
  return { ...summary, pending: true };
}
