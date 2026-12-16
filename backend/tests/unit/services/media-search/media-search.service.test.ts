import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mediaSearchService } from '../../../../src/services/media-search/media-search.service';
import { cacheService } from '../../../../src/services/media-search/cache.service';
import { resultNormalizerService } from '../../../../src/services/media-search/result-normalizer';
import { RadarrClient } from '../../../../src/services/integrations/radarr.client';
import { SonarrClient } from '../../../../src/services/integrations/sonarr.client';
import { OverseerrClient } from '../../../../src/services/integrations/overseerr.client';
import { mediaServiceConfigRepository } from '../../../../src/repositories/media-service-config.repository';
import { encryptionService } from '../../../../src/services/encryption/encryption.service';
import { settingRepository } from '../../../../src/repositories/setting.repository';
import type { NormalizedResult } from '../../../../src/types/media-result.types';

// Mock all dependencies
vi.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../../../src/repositories/media-service-config.repository', () => ({
  mediaServiceConfigRepository: {
    findAll: vi.fn(),
    findEnabledByType: vi.fn(),
  },
}));

vi.mock('../../../../src/services/encryption/encryption.service', () => ({
  encryptionService: {
    decrypt: vi.fn(),
  },
}));

vi.mock('../../../../src/services/integrations/radarr.client', () => ({
  RadarrClient: vi.fn(function () {}),
}));

vi.mock('../../../../src/services/integrations/sonarr.client', () => ({
  SonarrClient: vi.fn(function () {}),
}));

vi.mock('../../../../src/services/integrations/overseerr.client', () => ({
  OverseerrClient: vi.fn(function () {}),
}));

vi.mock('../../../../src/services/media-search/cache.service', () => ({
  cacheService: {
    get: vi.fn(),
    set: vi.fn(),
    clear: vi.fn(),
    getStats: vi.fn(),
  },
}));

vi.mock('../../../../src/services/media-search/result-normalizer', () => ({
  resultNormalizerService: {
    combineAndProcess: vi.fn(),
  },
}));

vi.mock('../../../../src/repositories/setting.repository', () => ({
  settingRepository: {
    findByKey: vi.fn(),
    upsert: vi.fn(),
  },
}));

describe('MediaSearchService', () => {
  let mockRadarrClient: any;
  let mockSonarrClient: any;
  let mockOverseerrClient: any;

    beforeEach(() => {
      vi.clearAllMocks();
      (settingRepository.findByKey as any).mockResolvedValue(null);

      // Setup mock clients
    mockRadarrClient = {
      searchMovies: vi.fn(),
    };
    mockSonarrClient = {
      searchSeries: vi.fn(),
    };
    mockOverseerrClient = {
      search: vi.fn(),
    };

    vi.mocked(RadarrClient).mockImplementation(function () { return mockRadarrClient as any; });
    vi.mocked(SonarrClient).mockImplementation(function () { return mockSonarrClient as any; });
    vi.mocked(OverseerrClient).mockImplementation(function () { return mockOverseerrClient as any; });
  });

  describe('search', () => {
    const mockResults: NormalizedResult[] = [
      {
        title: 'Test Movie',
        year: 2020,
        mediaType: 'movie',
        tmdbId: 12345,
        overview: 'A test movie',
        posterPath: '/poster.jpg',
        source: 'radarr',
        tvdbId: null,
        imdbId: null,
      },
    ];

    it('should return cached results when available (both types)', async () => {
      const movieCache = [mockResults[0]];
      const seriesCache = [
        {
          ...mockResults[0],
          mediaType: 'series' as const,
          title: 'Test Series',
          tvdbId: 67890,
          tmdbId: null,
        },
      ];

      vi.mocked(cacheService.get).mockReturnValueOnce(movieCache);
      vi.mocked(cacheService.get).mockReturnValueOnce(seriesCache);

      const result = await mediaSearchService.search('movie', 'test query', true);

      expect(result).toEqual({
        results: [...movieCache, ...seriesCache],
        searchedServices: [],
        failedServices: [],
        fromCache: true,
        searchDuration: expect.any(Number),
      });
      expect(cacheService.get).toHaveBeenCalledWith('movie', 'test query');
      expect(cacheService.get).toHaveBeenCalledWith('series', 'test query');
    });

    it('should return cached results for specific media type', async () => {
      vi.mocked(cacheService.get).mockReturnValue(mockResults);

      const result = await mediaSearchService.search('movie', 'test query', false);

      expect(result).toEqual({
        results: mockResults,
        searchedServices: [],
        failedServices: [],
        fromCache: true,
        searchDuration: expect.any(Number),
      });
      expect(cacheService.get).toHaveBeenCalledWith('movie', 'test query');
    });

    it('should perform search when cache miss', async () => {
      // Mock cache miss
      vi.mocked(cacheService.get).mockReturnValue(null);

      // Mock repository calls
      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 2,
          name: 'Test Sonarr',
          serviceType: 'sonarr' as const,
          baseUrl: 'http://sonarr:8989',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 5,
          qualityProfileId: 1,
          rootFolderPath: '/series',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 3,
          name: 'Test Overseerr',
          serviceType: 'seerr' as const,
          baseUrl: 'http://seerr:5055',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 8,
          qualityProfileId: null,
          rootFolderPath: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue(mockConfigs);
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockImplementation(
        (type: string) => {
          switch (type) {
            case 'radarr':
              return Promise.resolve([mockConfigs[0]]);
            case 'sonarr':
              return Promise.resolve([mockConfigs[1]]);
            case 'seerr':
              return Promise.resolve([mockConfigs[2]]);
            default:
              return Promise.resolve([]);
          }
        }
      );

      // Mock encryption
      vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');

      // Mock client responses
      mockRadarrClient.searchMovies.mockResolvedValue([{ title: 'Radarr Movie', year: 2020 }]);
      mockSonarrClient.searchSeries.mockResolvedValue([{ title: 'Sonarr Series', year: 2021 }]);
      mockOverseerrClient.search.mockResolvedValue({
        results: [{ title: 'Overseerr Movie', mediaType: 'movie', id: 12345 }],
      });

      // Mock normalizer
      vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue(mockResults);

      const result = await mediaSearchService.search('movie', 'test query', false);

      expect(result).toEqual({
        results: mockResults,
        searchedServices: ['radarr', 'seerr'],
        failedServices: [],
        fromCache: false,
        searchDuration: expect.any(Number),
      });

      expect(cacheService.set).toHaveBeenCalledWith('movie', 'test query', mockResults);
    });

    it('should handle service failures gracefully', async () => {
      vi.mocked(cacheService.get).mockReturnValue(null);

      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue(mockConfigs);
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([]); // No enabled configs
      vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');

      mockRadarrClient.searchMovies.mockRejectedValue(new Error('Connection failed'));
      vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue([]);

      const result = await mediaSearchService.search('movie', 'test query', false);

      expect(result).toEqual({
        results: [],
        searchedServices: [],
        failedServices: [],
        fromCache: false,
        searchDuration: expect.any(Number),
      });
    });

    it('should handle timeout errors', async () => {
      vi.mocked(cacheService.get).mockReturnValue(null);

      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue(mockConfigs);
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([mockConfigs[0]]);
      vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');

      // Mock timeout: reject immediately. The searchService-level 8s race
      // uses a real timer that would exceed the 5s vitest timeout.
      mockRadarrClient.searchMovies.mockRejectedValue(new Error('Search timeout'));

      vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue([]);

      const result = await mediaSearchService.search('movie', 'test query', false);

      expect(result.failedServices).toEqual([]);
    });

    it('should use maximum maxResults from enabled configs', async () => {
      vi.mocked(cacheService.get).mockReturnValue(null);

      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 5,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 2,
          name: 'Test Sonarr',
          serviceType: 'sonarr' as const,
          baseUrl: 'http://sonarr:8989',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/series',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue(mockConfigs);
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([mockConfigs[1]]);
      vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');

      mockSonarrClient.searchSeries.mockResolvedValue([{ title: 'Test Series', year: 2020 }]);
      vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue(mockResults);

      await mediaSearchService.search('series', 'test query', false);

      expect(resultNormalizerService.combineAndProcess).toHaveBeenCalledWith(
        [],
        [{ title: 'Test Series', year: 2020 }],
        [],
        10, // Should use the maximum maxResults
        'test query',
        'relevance'
      );
    });

    it('should search all services when searchBoth is true', async () => {
      vi.mocked(cacheService.get).mockReturnValue(null);

      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 2,
          name: 'Test Sonarr',
          serviceType: 'sonarr' as const,
          baseUrl: 'http://sonarr:8989',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/series',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 3,
          name: 'Test Overseerr',
          serviceType: 'seerr' as const,
          baseUrl: 'http://seerr:5055',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: null,
          rootFolderPath: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue(mockConfigs);
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([mockConfigs[0]]);
      vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');

      mockRadarrClient.searchMovies.mockResolvedValue([{ title: 'Radarr Movie', year: 2020 }]);
      vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue(mockResults);

      await mediaSearchService.search('movie', 'test query', true);

      expect(resultNormalizerService.combineAndProcess).toHaveBeenCalledWith(
        [{ title: 'Radarr Movie', year: 2020 }],
        [],
        [],
        10,
        'test query',
        'relevance'
      );
    });

    describe('fuzzy retry', () => {
      const mockConfig = {
        id: 1,
        name: 'Test Radarr',
        serviceType: 'radarr' as const,
        baseUrl: 'http://radarr:7878',
        apiKeyEncrypted: 'encrypted-key',
        enabled: true,
        priorityOrder: 1,
        maxResults: 10,
        qualityProfileId: 1,
        rootFolderPath: '/movies',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const typoResult = {
        title: 'Inseptin',
        year: 2010,
        mediaType: 'movie' as const,
        tmdbId: 123,
        tvdbId: null,
        imdbId: null,
        overview: 'A mind-bending thriller',
        posterPath: '/poster.jpg',
        source: 'radarr' as const,
      };

      beforeEach(() => {
        vi.mocked(cacheService.get).mockReturnValue(null);
        vi.mocked(mediaServiceConfigRepository.findAll).mockResolvedValue([mockConfig]);
        vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([mockConfig]);
        vi.mocked(encryptionService.decrypt).mockReturnValue('decrypted-key');
      });

      it('should correct a typo query and return results for the corrected spelling', async () => {
        // First call (original query) returns nothing; fuzzy retry finds
        // results. Candidates are grouped by edit TYPE: substitutions come
        // first, and within a position the near-keyboard pair (s→c) leads.
        // So the first candidate tried is "enseptin" (s→a substitution at
        // position 0), not the position-0 insertion "ainseptin".
        mockRadarrClient.searchMovies
          .mockResolvedValueOnce([])
          .mockResolvedValue([{ title: 'Inseptin', year: 2010 }]);
        vi.mocked(resultNormalizerService.combineAndProcess)
          .mockReturnValueOnce([])
          .mockReturnValue([typoResult]);

        const result = await mediaSearchService.search('movie', 'inseptin', false);

        expect(result.results).toEqual([typoResult]);
        expect(result.correctedQuery).toBe('enseptin');
        expect(result.suggestions).toBeUndefined();
        expect(result.fromCache).toBe(false);
        // Successful variant cached under the original query
        expect(cacheService.set).toHaveBeenCalledWith('movie', 'inseptin', [typoResult]);
      });

      it('should suggest real titles when a fuzzy variant looks similar but stays below the correction threshold', async () => {
        // "inseptin" → substitution candidate "inceptin" (position 2,
        // s→c): the variant finds "Inceptor" (trigram similarity vs the
        // original query 0.25 — above the suggestion threshold 0.20, below
        // the correction threshold 0.35), so the TITLE is offered as a
        // suggestion. Suggestions are real titles: replying with one
        // re-searches the actual movie.
        // NOTE: retryWithFuzzyQueries passes the ORIGINAL query to
        // combineAndProcess, so the mock keys off the radarr input results.
        mockRadarrClient.searchMovies.mockImplementation(async (q: string) =>
          q === 'inceptin' ? [{ title: 'Inceptor', year: 1995, mediaType: 'movie' as const }] : []
        );
        vi.mocked(resultNormalizerService.combineAndProcess).mockImplementation(
          (
            radarrResults: unknown,
            _sonarrResults: unknown,
            _overseerrResults: unknown,
            _maxResults: unknown,
            _query: unknown,
            _sortMode: unknown
          ) =>
            Array.isArray(radarrResults) && radarrResults.length > 0
              ? [
                  {
                    title: 'Inceptor',
                    year: 1995,
                    mediaType: 'movie' as const,
                    tmdbId: 807,
                    tvdbId: null,
                    imdbId: null,
                    overview: null,
                    posterPath: null,
                    source: 'radarr' as const,
                  },
                ]
              : []
        );

        const result = await mediaSearchService.search('movie', 'inseptin', false);

        expect(result.results).toEqual([]);
        expect(result.correctedQuery).toBeUndefined();
        expect(result.suggestions).toEqual(['Inceptor']);
      });

      it('should fall back to a prefix search when the typo is not one edit away', async () => {
        // "incepton" is not one edit away from a searchable form within the
        // candidate budget. The prefix fallback searches "incept" (70% of the
        // word) and accepts the strong match (trigram sim 0.75 ≥ 0.35).
        // Only the prefix search returns results; candidate variants return
        // nothing (original query returns nothing by construction).
        mockRadarrClient.searchMovies.mockImplementation(async (q: string) =>
          q === 'incept' ? [{ title: 'Inception', year: 2010, mediaType: 'movie' as const }] : []
        );
        vi.mocked(resultNormalizerService.combineAndProcess).mockImplementation(
          (
            radarrResults: unknown,
            _sonarrResults: unknown,
            _overseerrResults: unknown,
            _maxResults: unknown,
            _query: unknown,
            _sortMode: unknown
          ) => {
            if (Array.isArray(radarrResults) && radarrResults.length > 0) {
              return [
                {
                  title: 'Inception',
                  year: 2010,
                  mediaType: 'movie' as const,
                  tmdbId: 27205,
                  tvdbId: null,
                  imdbId: null,
                  overview: null,
                  posterPath: null,
                  source: 'radarr' as const,
                },
              ];
            }
            return [];
          }
        );

        const result = await mediaSearchService.search('movie', 'incepton', false);

        expect(result.results).toHaveLength(1);
        // The prefix fallback records the matched title, not the prefix
        expect(result.correctedQuery).toBe('Inception');
        expect(result.suggestions).toBeUndefined();
      });

      it('should suggest titles from a shorter prefix when the 70% prefix returns nothing', async () => {
        // "inseptin" → 70% prefix "insept" matches nothing; the short prefix
        // "inse" finds "Inside" (trigram similarity 0.30 vs the original
        // query — above the suggestion threshold 0.20, below the correction
        // threshold 0.35), so the title is offered as a suggestion.
        mockRadarrClient.searchMovies.mockImplementation(async (q: string) =>
          q === 'inse' ? [{ title: 'Inside', year: 2015, mediaType: 'movie' as const }] : []
        );
        vi.mocked(resultNormalizerService.combineAndProcess).mockImplementation(
          (
            radarrResults: unknown,
            _sonarrResults: unknown,
            _overseerrResults: unknown,
            _maxResults: unknown,
            _query: unknown,
            _sortMode: unknown
          ) =>
            Array.isArray(radarrResults) && radarrResults.length > 0
              ? [
                  {
                    title: 'Inside',
                    year: 2015,
                    mediaType: 'movie' as const,
                    tmdbId: 307081,
                    tvdbId: null,
                    imdbId: null,
                    overview: null,
                    posterPath: null,
                    source: 'radarr' as const,
                  },
                ]
              : []
        );

        const result = await mediaSearchService.search('movie', 'inseptin', false);

        expect(result.results).toEqual([]);
        expect(result.correctedQuery).toBeUndefined();
        expect(result.suggestions).toEqual(['Inside']);
        // The shorter prefix search actually ran with the ORIGINAL client
        expect(mockRadarrClient.searchMovies).toHaveBeenCalledWith('inse');
      });

      it('should not fuzzy retry when the original query already found results', async () => {
        mockRadarrClient.searchMovies.mockResolvedValue([{ title: 'Inception', year: 2010 }]);
        vi.mocked(resultNormalizerService.combineAndProcess).mockReturnValue(mockResults);

        const result = await mediaSearchService.search('movie', 'inception', false);

        expect(result.results).toEqual(mockResults);
        expect(result.correctedQuery).toBeUndefined();
        expect(result.suggestions).toBeUndefined();
        // Only the original search ran — no fuzzy retry
        expect(mockRadarrClient.searchMovies).toHaveBeenCalledTimes(1);
      });

      it('should not fuzzy retry when results came from cache', async () => {
        vi.mocked(cacheService.get).mockReturnValue(mockResults);
        mockRadarrClient.searchMovies.mockResolvedValue([]);

        const result = await mediaSearchService.search('movie', 'inception', false);

        expect(result.results).toEqual(mockResults);
        expect(result.fromCache).toBe(true);
        expect(mockRadarrClient.searchMovies).not.toHaveBeenCalled();
      });
    });
  });

  describe('getHighestPriorityService', () => {
    it('should return highest priority service for movies', async () => {
      const mockConfigs = [
        {
          id: 1,
          name: 'Test Radarr',
          serviceType: 'radarr' as const,
          baseUrl: 'http://radarr:7878',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/movies',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue(mockConfigs);

      const result = await mediaSearchService.getHighestPriorityService('movie');

      expect(result).toEqual({
        serviceType: 'radarr',
        serviceConfigId: 1,
      });
    });

    it('should return highest priority service for series', async () => {
      const mockConfigs = [
        {
          id: 2,
          name: 'Test Sonarr',
          serviceType: 'sonarr' as const,
          baseUrl: 'http://sonarr:8989',
          apiKeyEncrypted: 'encrypted-key',
          enabled: true,
          priorityOrder: 1,
          maxResults: 10,
          qualityProfileId: 1,
          rootFolderPath: '/series',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue(mockConfigs);

      const result = await mediaSearchService.getHighestPriorityService('series');

      expect(result).toEqual({
        serviceType: 'sonarr',
        serviceConfigId: 2,
      });
    });

    it('should fallback to seerr when primary service not available', async () => {
      // No radarr configs, but seerr available
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockImplementation(
        (type: string) => {
          if (type === 'radarr') return Promise.resolve([]);
          if (type === 'seerr')
            return Promise.resolve([
              {
                id: 3,
                name: 'Test Overseerr',
                serviceType: 'seerr' as const,
                baseUrl: 'http://seerr:5055',
                apiKeyEncrypted: 'encrypted-key',
                enabled: true,
                priorityOrder: 1,
                maxResults: 10,
                qualityProfileId: null,
                rootFolderPath: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]);
          return Promise.resolve([]);
        }
      );

      const result = await mediaSearchService.getHighestPriorityService('movie');

      expect(result).toEqual({
        serviceType: 'seerr',
        serviceConfigId: 3,
      });
    });

    it('should return null when no services available', async () => {
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockResolvedValue([]);

      const result = await mediaSearchService.getHighestPriorityService('movie');

      expect(result).toBeNull();
    });

    it('should handle repository errors', async () => {
      vi.mocked(mediaServiceConfigRepository.findEnabledByType).mockRejectedValue(
        new Error('DB error')
      );

      const result = await mediaSearchService.getHighestPriorityService('movie');

      expect(result).toBeNull();
    });
  });

  describe('clearCache', () => {
    it('should clear the cache', () => {
      mediaSearchService.clearCache();
      expect(cacheService.clear).toHaveBeenCalled();
    });
  });

  describe('getCacheStats', () => {
    it('should return cache statistics', () => {
      const mockStats = { hits: 10, misses: 5, entries: 3, hitRate: 0.67 };
      vi.mocked(cacheService.getStats).mockReturnValue(mockStats);

      const result = mediaSearchService.getCacheStats();

      expect(result).toEqual(mockStats);
    });
  });
});
