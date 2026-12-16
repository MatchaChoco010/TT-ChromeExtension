/**
 * タブIDとURLの対応をメモリキャッシュ＋デバウンス保存で永続化するサービス
 * ブラウザ再起動時のURL+相対順序照合によるツリー復元に使用する
 */
import type { IStorageService, TabUrlsMap } from '@/types';
import { STORAGE_KEYS } from '@/storage/StorageService';

export class TabUrlPersistenceService {
  private urls: TabUrlsMap = {};
  private saveTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private readonly DEBOUNCE_MS = 300;

  constructor(private storageService: IStorageService) {}

  saveUrl(tabId: number, url: string): void {
    if (!url || this.urls[tabId] === url) {
      return;
    }
    this.urls[tabId] = url;
    this.debouncedSave();
  }

  getUrl(tabId: number): string | undefined {
    return this.urls[tabId];
  }

  getAllUrls(): TabUrlsMap {
    return { ...this.urls };
  }

  removeUrl(tabId: number): void {
    if (!(tabId in this.urls)) {
      return;
    }
    delete this.urls[tabId];
    this.debouncedSave();
  }

  replaceTabId(oldTabId: number, newTabId: number): void {
    const existing = this.urls[oldTabId];
    if (existing === undefined) {
      return;
    }
    delete this.urls[oldTabId];
    this.urls[newTabId] = existing;
    this.debouncedSave();
  }

  /**
   * 現在開いているChromeタブ一覧と同期し、存在しないtabIdのエントリを削除して即時永続化する
   */
  async syncFromChromeTabs(tabs: chrome.tabs.Tab[]): Promise<void> {
    if (this.saveTimeoutId !== null) {
      clearTimeout(this.saveTimeoutId);
      this.saveTimeoutId = null;
    }

    const nextUrls: TabUrlsMap = {};
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      const url = tab.url || tab.pendingUrl;
      if (url) {
        nextUrls[tab.id] = url;
      }
    }

    this.urls = nextUrls;
    await this.saveToStorage();
  }

  async loadFromStorage(): Promise<void> {
    const stored = await this.storageService.get(STORAGE_KEYS.TAB_URLS);
    if (stored && typeof stored === 'object') {
      this.urls = { ...stored };
    }
  }

  private debouncedSave(): void {
    if (this.saveTimeoutId !== null) {
      clearTimeout(this.saveTimeoutId);
    }

    this.saveTimeoutId = setTimeout(() => {
      this.saveTimeoutId = null;
      void this.saveToStorage();
    }, this.DEBOUNCE_MS);
  }

  private async saveToStorage(): Promise<void> {
    try {
      await this.storageService.set(STORAGE_KEYS.TAB_URLS, { ...this.urls });
    } catch (error) {
      console.error('[TabUrlPersistenceService] Failed to save tab URLs:', error);
    }
  }
}
