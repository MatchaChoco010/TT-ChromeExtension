import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FaviconPersistenceService } from './FaviconPersistenceService';
import type { IStorageService, StorageSchema } from '@/types';

function createMockStorageService(): IStorageService & {
  mockData: Record<string, unknown>;
} {
  const mockData: Record<string, unknown> = {};
  return {
    mockData,
    get: vi.fn().mockImplementation(async (key: keyof StorageSchema) => {
      return mockData[key] ?? null;
    }),
    set: vi.fn().mockImplementation(async (key: keyof StorageSchema, value: StorageSchema[keyof StorageSchema]) => {
      mockData[key] = value;
    }),
    remove: vi.fn().mockImplementation(async (key: string) => {
      delete mockData[key];
    }),
    onChange: vi.fn(() => () => {}),
  };
}

describe('FaviconPersistenceService', () => {
  let service: FaviconPersistenceService;
  let mockStorage: ReturnType<typeof createMockStorageService>;

  beforeEach(() => {
    vi.useFakeTimers();
    mockStorage = createMockStorageService();
    service = new FaviconPersistenceService(mockStorage);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ファビコンをデバウンスして永続化し、同一値の再保存をスキップする', async () => {
    service.saveFavicon('https://example.com/a', 'https://example.com/favicon.ico');
    service.saveFavicon('https://example.com/b', 'https://example.com/b.ico');
    await vi.runAllTimersAsync();

    expect(mockStorage.set).toHaveBeenCalledTimes(1);
    expect(mockStorage.set).toHaveBeenCalledWith('tab_favicons', {
      'https://example.com/a': 'https://example.com/favicon.ico',
      'https://example.com/b': 'https://example.com/b.ico',
    });

    service.saveFavicon('https://example.com/a', 'https://example.com/favicon.ico');
    await vi.runAllTimersAsync();
    expect(mockStorage.set).toHaveBeenCalledTimes(1);
  });

  it('32KBを超える巨大なdata URIは保存しない', async () => {
    const oversizedDataUri = `data:image/png;base64,${'A'.repeat(40000)}`;
    service.saveFavicon('https://example.com/heavy', oversizedDataUri);
    await vi.runAllTimersAsync();

    expect(service.getFavicon('https://example.com/heavy')).toBeUndefined();
    expect(mockStorage.set).not.toHaveBeenCalled();
  });

  it('cleanupで開いていないURLや既存ストレージ内の巨大data URIを削除して即時保存する', async () => {
    mockStorage.mockData['tab_favicons'] = {
      'https://keep.example/': 'https://keep.example/favicon.ico',
      'https://stale.example/': 'https://stale.example/favicon.ico',
      'https://oversized.example/': `data:image/png;base64,${'B'.repeat(40000)}`,
    };
    await service.loadFromStorage();

    const removed = await service.cleanup(['https://keep.example/', 'https://oversized.example/']);

    expect(removed).toBe(2);
    expect(service.getAllFavicons()).toEqual({
      'https://keep.example/': 'https://keep.example/favicon.ico',
    });
    expect(mockStorage.set).toHaveBeenCalledWith('tab_favicons', {
      'https://keep.example/': 'https://keep.example/favicon.ico',
    });
  });
});
