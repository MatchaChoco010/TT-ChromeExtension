/**
 * タブIDとURLの対応をメモリキャッシュ＋即時永続化するサービス
 * ブラウザ再起動時のURL+相対順序照合によるツリー復元に使用する
 */
import type { IStorageService, TabUrlsMap } from '@/types';
import { STORAGE_KEYS } from '@/storage/StorageService';

export class TabUrlPersistenceService {
  private urls: TabUrlsMap = {};

  constructor(private storageService: IStorageService) {}

  saveUrl(tabId: number, url: string): void {
    if (!url || this.urls[tabId] === url) {
      return;
    }
    this.urls[tabId] = url;
    void this.saveToStorage();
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
    void this.saveToStorage();
  }

  replaceTabId(oldTabId: number, newTabId: number): void {
    const existing = this.urls[oldTabId];
    if (existing === undefined) {
      return;
    }
    delete this.urls[oldTabId];
    this.urls[newTabId] = existing;
    void this.saveToStorage();
  }

  /**
   * 現在開いているChromeタブ一覧と同期し、存在しないtabIdのエントリを削除して即時永続化する
   */
  async syncFromChromeTabs(tabs: chrome.tabs.Tab[]): Promise<void> {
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

  private async saveToStorage(): Promise<void> {
    try {
      await this.storageService.set(STORAGE_KEYS.TAB_URLS, { ...this.urls });
    } catch (error) {
      console.error('[TabUrlPersistenceService] Failed to save tab URLs:', error);
    }
  }
}
