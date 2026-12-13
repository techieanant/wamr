/**
 * Media Search Service
 *
 * Orchestrates parallel searches across Radarr, Sonarr, and Overseerr.
 * Implements timeout handling, result normalization, deduplication, and caching.
 */

import { logger } from '../../config/logger';
import type {
  MediaType,
  NormalizedResult,
  RadarrMovieResult,
  SonarrSeriesResult,
  OverseerrSearchResult,
  SortMode,
} from '../../types/media-result.types';
import {
  generateFuzzyCandidates,
  fuzzyMatchScore,
  FUZZY_CORRECTION_THRESHOLD,
  FUZZY_SUGGESTION_THRESHOLD,
  MAX_FUZZY_CANDIDATES,
} from '../../types/media-result.types';
import { mediaServiceConfigRepository } from '../../repositories/media-service-config.repository';
import { encryptionService } from '../encryption/encryption.service';
import { RadarrClient } from '../integrations/radarr.client';
import { SonarrClient } from '../integrations/sonarr.client';
import { OverseerrClient } from '../integrations/overseerr.client';
import { resultNormalizerService } from './result-normalizer';
import { cacheService, type CacheStats } from './cache.service';
import { settingRepository } from '../../repositories/setting.repository';

/**
 * Search result with service information
 */
export interface MediaSearchResult {
  results: NormalizedResult[];
  searchedServices: string[];
  failedServices: string[];
  fromCache: boolean;
  searchDuration: number;
  /** Set when the original query returned nothing but a fuzzy variant matched. */
  correctedQuery?: string;
  /** Candidate query variants that looked similar (shown as "did you mean"). */
  suggestions?: string[];
}

/**
 * Service for searching media across multiple sources
 */
class MediaSearchService {
  private readonly searchTimeout = 8000; // 8 seconds per service (axios has 9s timeout)

  /**
   * Search for media across all enabled services
   * When mediaType is 'movie' but query is ambiguous (no explicit keywords),
   * search both movies AND TV series
   */
  async search(
    mediaType: MediaType,
    query: string,
    searchBoth: boolean = true
  ): Promise<MediaSearchResult> {
    const startTime = Date.now();

    // Check cache first (try both movie and series cache for comprehensive search)
    if (searchBoth) {
      const movieCache = cacheService.get('movie', query);
      const seriesCache = cacheService.get('series', query);

      if (movieCache && seriesCache) {
        const combined = [...movieCache, ...seriesCache];
        logger.info('Returning cached search results (both types)', {
          query,
          resultCount: combined.length,
        });

        return {
          results: combined,
          searchedServices: [],
          failedServices: [],
          fromCache: true,
          searchDuration: Date.now() - startTime,
        };
      }
    } else {
      const cachedResults = cacheService.get(mediaType, query);
      if (cachedResults) {
        logger.info('Returning cached search results', {
          mediaType,
          query,
          resultCount: cachedResults.length,
        });

        return {
          results: cachedResults,
          searchedServices: [],
          failedServices: [],
          fromCache: true,
          searchDuration: Date.now() - startTime,
        };
      }
    }

    // Determine which services to search
    let servicesToSearch: string[];
    if (searchBoth) {
      // Search all services when ambiguous
      servicesToSearch = ['radarr', 'sonarr', 'seerr'];
      logger.info('Starting comprehensive media search (movies + series)', {
        query,
        services: servicesToSearch,
      });
    } else {
      // Search specific services based on media type
      servicesToSearch = mediaType === 'movie' ? ['radarr', 'seerr'] : ['sonarr', 'seerr'];
      logger.info('Starting media search', {
        mediaType,
        query,
        services: servicesToSearch,
      });
    }

    // Read sort mode from settings (default to 'relevance')
    const sortModeSetting = await settingRepository.findByKey('search.sortMode');
    const sortMode: SortMode = sortModeSetting?.value === 'year-desc' ? 'year-desc' : 'relevance';

    // Get maxResults from service configs (use the maximum across all enabled services)
    const allConfigs = await mediaServiceConfigRepository.findAll();
    const enabledConfigs = allConfigs.filter((c) => c.enabled);
    const maxResults =
      enabledConfigs.length > 0 ? Math.max(...enabledConfigs.map((c) => c.maxResults)) : 5;

    // When searching both types, always use 'both' as the effective media type for filtering
    const effectiveMediaType = searchBoth ? 'both' : mediaType;

    logger.debug('Search parameters', {
      query,
      originalMediaType: mediaType,
      searchBoth,
      effectiveMediaType,
      servicesToSearch,
    });

    // Search all services in parallel with timeout
    const searchPromises = servicesToSearch.map((serviceType) =>
      this.searchService(serviceType as 'radarr' | 'sonarr' | 'seerr', query, effectiveMediaType)
    );

    const results = await Promise.allSettled(searchPromises);

    // Process results
    const searchedServices: string[] = [];
    const failedServices: string[] = [];
    let radarrResults: any[] = [];
    let sonarrResults: any[] = [];
    let overseerrResults: any[] = [];

    results.forEach((result, index) => {
      const serviceType = servicesToSearch[index];

      if (result.status === 'fulfilled' && result.value !== null) {
        searchedServices.push(serviceType);

        if (serviceType === 'radarr') {
          radarrResults = result.value;
        } else if (serviceType === 'sonarr') {
          sonarrResults = result.value;
        } else if (serviceType === 'seerr') {
          // Merge seerr results (same shape as Overseerr API)
          overseerrResults = [...overseerrResults, ...result.value];
        }
      } else if (result.status === 'rejected') {
        failedServices.push(serviceType);
        logger.warn('Service search failed', {
          service: serviceType,
          error: result.reason,
        });
      }
      // result.value === null means service not configured — skip silently
    });

    // Normalize and combine results
    const normalizedResults = resultNormalizerService.combineAndProcess(
      radarrResults,
      sonarrResults,
      overseerrResults,
      maxResults, // Use dynamic limit from service config
      query,
      sortMode
    );

    // Cache results for 5 minutes
    if (normalizedResults.length > 0) {
      cacheService.set(mediaType, query, normalizedResults);
    }

    let searchDuration = Date.now() - startTime;

    // Original query found nothing → try fuzzy variants (typos, year hints,
    // over-specified titles). Skipped when results came from cache.
    if (normalizedResults.length === 0) {
      const fuzzy = await this.retryWithFuzzyQueries(
        query,
        effectiveMediaType,
        servicesToSearch,
        maxResults,
        sortMode,
        mediaType
      );

      if (fuzzy.results.length > 0 || fuzzy.suggestions.length > 0) {
        searchDuration = Date.now() - startTime;
        logger.info('Fuzzy retry produced matches', {
          mediaType,
          query,
          correctedQuery: fuzzy.correctedQuery,
          suggestions: fuzzy.suggestions,
        });

        return {
          results: fuzzy.results,
          searchedServices,
          failedServices,
          fromCache: false,
          searchDuration,
          ...(fuzzy.correctedQuery ? { correctedQuery: fuzzy.correctedQuery } : {}),
          ...(fuzzy.suggestions.length > 0 ? { suggestions: fuzzy.suggestions } : {}),
        };
      }
    }

    logger.info('Media search completed', {
      mediaType,
      query,
      resultCount: normalizedResults.length,
      searchedServices,
      failedServices,
      duration: searchDuration,
    });

    return {
      results: normalizedResults,
      searchedServices,
      failedServices,
      fromCache: false,
      searchDuration,
    };
  }

  /**
   * Retry a zero-result search with candidate query variants (typo tolerance).
   * Candidates that produce matching results are returned as the search
   * result (with the best one flagged as `correctedQuery`); candidates that
   * look similar but do not cross the correction threshold become
   * `suggestions` for a "did you mean" prompt.
   */
  private async retryWithFuzzyQueries(
    query: string,
    effectiveMediaType: MediaType,
    servicesToSearch: string[],
    maxResults: number,
    sortMode: SortMode,
    mediaType: MediaType
  ): Promise<{
    results: NormalizedResult[];
    correctedQuery?: string;
    suggestions: string[];
  }> {
    const candidates = generateFuzzyCandidates(query).slice(0, MAX_FUZZY_CANDIDATES * 3);
    if (candidates.length === 0) {
      return { results: [], suggestions: [] };
    }

    const results: NormalizedResult[] = [];
    let correctedQuery: string | undefined;
    const suggestionKeys = new Set<string>();
    let attempts = 0;

    // Candidates that were tried but returned nothing. Used by the prefix
    // fallback to try each candidate's truncated prefix: a truncation may
    // substring-match the real title even when the full candidate doesn't.
    // Example: "inseptin" → candidate "inceptin" (no substring match) →
    // prefix "incept" (DOES substring-match "Inception").
    // Similarity-to-original ranking is NOT used to pick one: insertions
    // always score higher there, which would hide the substitution that
    // actually matches.
    const emptyCandidates: string[] = [];

    // Suggestions are REAL titles the user could search for directly — the
    // searches that produced them already happened, so a suggestion costs
    // nothing extra when the user replies with it. Collect candidates, keep
    // the titles scoring best against the original query.
    const titleCandidates: string[] = [];
    const recordTitleCandidates = (list: NormalizedResult[]) => {
      for (const r of list) {
        if (r.title) titleCandidates.push(r.title);
      }
    };
    const pickSuggestions = (): string[] => {
      const scored = titleCandidates
        .map((title) => ({ title, score: fuzzyMatchScore(query, title) }))
        .filter((t) => t.score >= FUZZY_SUGGESTION_THRESHOLD)
        .sort((a, b) => b.score - a.score);
      const picked: string[] = [];
      for (const { title } of scored) {
        const key = title.toLowerCase();
        if (suggestionKeys.has(key)) continue;
        suggestionKeys.add(key);
        picked.push(title);
        if (picked.length >= 3) break;
      }
      return picked;
    };

    for (const candidate of candidates) {
      if (attempts >= MAX_FUZZY_CANDIDATES) break;
      attempts++;

      logger.debug({ query, candidate }, 'Fuzzy retry: trying candidate query');

      const searchPromises = servicesToSearch.map((serviceType) =>
        this.searchService(
          serviceType as 'radarr' | 'sonarr' | 'seerr',
          candidate,
          effectiveMediaType
        )
      );
      const settled = await Promise.allSettled(searchPromises);

      let radarrResults: RadarrMovieResult[] = [];
      let sonarrResults: SonarrSeriesResult[] = [];
      let overseerrResults: OverseerrSearchResult[] = [];

      settled.forEach((result, index) => {
        const serviceType = servicesToSearch[index];
        if (result.status === 'fulfilled' && result.value !== null) {
          if (serviceType === 'radarr') {
            radarrResults = result.value;
          } else if (serviceType === 'sonarr') {
            sonarrResults = result.value;
          } else if (serviceType === 'seerr') {
            overseerrResults = [...overseerrResults, ...result.value];
          }
        }
      });

      const candidateResults = resultNormalizerService.combineAndProcess(
        radarrResults,
        sonarrResults,
        overseerrResults,
        maxResults,
        query,
        sortMode
      );

      if (candidateResults.length === 0) {
        // Track this candidate for the prefix fallback: a truncated version
        // may substring-match the real title even when the full candidate
        // doesn't (e.g. "inceptin" → "incept" ⊂ "Inception").
        emptyCandidates.push(candidate);
        continue;
      }

      // Qualify the candidate against the ORIGINAL query, not the variant:
      // results must actually resemble what the user typed.
      const score = fuzzyMatchScore(query, candidateResults[0].title);

      if (score >= FUZZY_CORRECTION_THRESHOLD) {
        correctedQuery = candidate;
        results.length = 0;
        results.push(...candidateResults);
        break;
      }
      // Not a correction: offer the titles this candidate found as suggestions.
      recordTitleCandidates(candidateResults);
    }

    // Prefix fallback: a typo that drops or garbles characters (e.g.
    // "incepton" ⊂ "inception") may not be one edit away from any searchable
    // form within the candidate budget. Media services (TMDB-backed Radarr /
    // Overseerr) do substring matching, so searching a truncated prefix of the
    // last word usually surfaces the real title. Skipped for pure-digit words
    // (years are handled by the year-strip candidate) and when the prefix
    // equals the original query.
    const runPrefixSearch = async (prefix: string): Promise<NormalizedResult[]> => {
      logger.debug({ query, candidate: prefix }, 'Fuzzy retry: prefix fallback');
      const searchPromises = servicesToSearch.map((serviceType) =>
        this.searchService(serviceType as 'radarr' | 'sonarr' | 'seerr', prefix, effectiveMediaType)
      );
      const settled = await Promise.allSettled(searchPromises);

      let radarrResults: RadarrMovieResult[] = [];
      let sonarrResults: SonarrSeriesResult[] = [];
      let overseerrResults: OverseerrSearchResult[] = [];
      settled.forEach((result, index) => {
        const serviceType = servicesToSearch[index];
        if (result.status === 'fulfilled' && result.value !== null) {
          if (serviceType === 'radarr') {
            radarrResults = result.value;
          } else if (serviceType === 'sonarr') {
            sonarrResults = result.value;
          } else if (serviceType === 'seerr') {
            overseerrResults = [...overseerrResults, ...result.value];
          }
        }
      });

      return resultNormalizerService.combineAndProcess(
        radarrResults,
        sonarrResults,
        overseerrResults,
        maxResults,
        query,
        sortMode
      );
    };

    if (results.length === 0) {
      const words = query.trim().split(/\s+/);
      const lastWord = words[words.length - 1];
      const isDigits = /^\d+$/.test(lastWord);
      const queryLower = query.trim().toLowerCase();

      // First: try the truncated prefix of each candidate that returned
      // nothing. A truncation may substring-match the real title even when
      // the full candidate doesn't (e.g. "inceptin" → "incept" ⊂ "Inception").
      for (const candidate of emptyCandidates) {
        const candidateWords = candidate.trim().split(/\s+/);
        const candidateLastWord = candidateWords[candidateWords.length - 1];
        const candidatePrefix = candidateLastWord.slice(
          0,
          Math.max(4, Math.ceil(candidateLastWord.length * 0.7))
        );
        if (candidatePrefix.length < 4 || candidatePrefix === queryLower) continue;
        const candidatePrefixResults = await runPrefixSearch(candidatePrefix);
        const top = candidatePrefixResults[0];
        const score = top ? fuzzyMatchScore(query, top.title) : 0;
        if (top && score >= FUZZY_CORRECTION_THRESHOLD) {
          correctedQuery = top.title;
          results.length = 0;
          results.push(...candidatePrefixResults);
          break;
        }
        recordTitleCandidates(candidatePrefixResults);
      }

      if (results.length > 0) {
        // Candidate prefix found a correction; skip the original-query prefix.
        return { results, correctedQuery, suggestions: pickSuggestions() };
      }

      const prefix = isDigits
        ? ''
        : lastWord.slice(0, Math.max(4, Math.ceil(lastWord.length * 0.7)));
      if (prefix.length >= 4 && prefix !== queryLower) {
        const prefixResults = await runPrefixSearch(prefix);
        const top = prefixResults[0];
        const score = top ? fuzzyMatchScore(query, top.title) : 0;
        if (top && score >= FUZZY_CORRECTION_THRESHOLD) {
          // The matched title is more useful to the user than the prefix we searched
          correctedQuery = top.title;
          results.length = 0;
          results.push(...prefixResults);
        } else {
          recordTitleCandidates(prefixResults);
          // A long prefix can return nothing while a shorter one matches
          // (e.g. "inseptin" → "insept" empty, "insep" → "Inseparable"):
          // try the shortest useful prefix too and offer its titles.
          const shortPrefix = isDigits
            ? ''
            : lastWord.slice(0, Math.min(4, Math.ceil(lastWord.length * 0.7)));
          if (
            prefixResults.length === 0 &&
            shortPrefix.length >= 4 &&
            shortPrefix !== prefix &&
            shortPrefix !== queryLower
          ) {
            const shortResults = await runPrefixSearch(shortPrefix);
            const shortTop = shortResults[0];
            const shortScore = shortTop ? fuzzyMatchScore(query, shortTop.title) : 0;
            if (shortTop && shortScore >= FUZZY_CORRECTION_THRESHOLD) {
              correctedQuery = shortTop.title;
              results.length = 0;
              results.push(...shortResults);
            } else {
              recordTitleCandidates(shortResults);
            }
          }
        }
      }
    }

    // Cache the successful variant under the original query so the same typo
    // doesn't pay the fuzzy cost twice.
    if (results.length > 0 && correctedQuery) {
      cacheService.set(mediaType, query, results);
    }

    return {
      results,
      correctedQuery,
      // Always an array (possibly empty): callers destructure this and must
      // not need an undefined guard.
      suggestions: pickSuggestions(),
    };
  }

  /**
   * Search a specific service with timeout
   */
  private async searchService(
    serviceType: 'radarr' | 'sonarr' | 'seerr',
    query: string,
    mediaType: MediaType
  ): Promise<any[] | null> {
    try {
      // Get enabled services of this type, ordered by priority
      const configs = await mediaServiceConfigRepository.findEnabledByType(serviceType);

      if (configs.length === 0) {
        logger.debug('No enabled services found', { serviceType });
        return null;
      }

      // Use highest priority service (first in array)
      const config = configs[0];

      logger.debug('Searching service', {
        serviceType,
        serviceName: config.name,
        serviceId: config.id,
        baseUrl: config.baseUrl,
        query,
        mediaType,
      });

      // Decrypt API key
      const apiKey = encryptionService.decrypt(config.apiKeyEncrypted);

      // Create client and search with timeout
      const searchPromise = this.executeSearch(
        serviceType,
        config.baseUrl,
        apiKey,
        query,
        mediaType
      );

      const timeoutPromise = new Promise<any[]>((_, reject) => {
        setTimeout(() => reject(new Error('Search timeout')), this.searchTimeout);
      });

      const results = await Promise.race([searchPromise, timeoutPromise]);

      logger.debug('Service search completed', {
        serviceType,
        serviceName: config.name,
        resultCount: results.length,
      });

      return results;
    } catch (error) {
      // Determine error type for better debugging
      const isTimeout = error instanceof Error && error.message === 'Search timeout';
      const errorDetails: any = {
        serviceType,
        query,
        mediaType,
        errorType: isTimeout ? 'TIMEOUT' : 'UNKNOWN',
        errorMessage: error instanceof Error ? error.message : 'Unknown error',
      };

      // Add axios-specific error details if available
      if (error && typeof error === 'object' && 'response' in error) {
        const axiosError = error as any;
        errorDetails.errorType = 'API_ERROR';
        errorDetails.httpStatus = axiosError.response?.status;
        errorDetails.httpStatusText = axiosError.response?.statusText;
        errorDetails.responseData = axiosError.response?.data;
        errorDetails.requestUrl = axiosError.config?.url;
        errorDetails.requestMethod = axiosError.config?.method;
      } else if (error && typeof error === 'object' && 'request' in error) {
        errorDetails.errorType = 'NETWORK_ERROR';
        errorDetails.code = (error as any).code;
      }

      logger.error('Service search error', errorDetails);

      // Return empty array instead of throwing to allow other services to provide results
      return [];
    }
  }

  /**
   * Execute search against specific service client
   */
  private async executeSearch(
    serviceType: 'radarr' | 'sonarr' | 'seerr',
    baseUrl: string,
    apiKey: string,
    query: string,
    mediaType: MediaType
  ): Promise<any[]> {
    switch (serviceType) {
      case 'radarr': {
        const client = new RadarrClient(baseUrl, apiKey);
        return await client.searchMovies(query);
      }

      case 'sonarr': {
        const client = new SonarrClient(baseUrl, apiKey);
        return await client.searchSeries(query);
      }

      case 'seerr': {
        const client = new OverseerrClient(baseUrl, apiKey);
        const searchResult = await client.search(query);

        logger.debug('Seerr search results before filtering', {
          query,
          mediaType,
          totalResults: searchResult.results.length,
          resultTypes: searchResult.results.map((r) => r.mediaType),
        });

        // Filter Seerr results by media type
        const filtered = searchResult.results.filter((result) => {
          if (mediaType === 'movie') {
            return result.mediaType === 'movie';
          } else if (mediaType === 'series') {
            return result.mediaType === 'tv';
          } else {
            // mediaType === 'both' - return all results
            return true;
          }
        });

        logger.debug('Seerr search results after filtering', {
          query,
          mediaType,
          filteredCount: filtered.length,
          filteredTypes: filtered.map((r) => r.mediaType),
        });

        return filtered;
      }

      default:
        throw new Error(`Unsupported service type: ${serviceType}`);
    }
  }

  /**
   * Get highest priority enabled service for media type
   */
  async getHighestPriorityService(
    mediaType: MediaType
  ): Promise<{ serviceType: string; serviceConfigId: number } | null> {
    try {
      // For movies: check radarr first, then seerr
      // For series: check sonarr first, then seerr
      const primaryService = mediaType === 'movie' ? 'radarr' : 'sonarr';

      // Check primary service
      const primaryConfigs = await mediaServiceConfigRepository.findEnabledByType(primaryService);
      if (primaryConfigs.length > 0) {
        return {
          serviceType: primaryService,
          serviceConfigId: primaryConfigs[0].id,
        };
      }

      // Fallback to seerr
      const seerrConfigs = await mediaServiceConfigRepository.findEnabledByType('seerr');
      if (seerrConfigs.length > 0) {
        return {
          serviceType: 'seerr',
          serviceConfigId: seerrConfigs[0].id,
        };
      }

      logger.warn('No enabled services found for media type', { mediaType });
      return null;
    } catch (error) {
      logger.error('Failed to get highest priority service', { mediaType, error });
      return null;
    }
  }

  /**
   * Clear search cache
   */
  clearCache(): void {
    cacheService.clear();
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): CacheStats {
    return cacheService.getStats();
  }
}

// Export singleton instance
export const mediaSearchService = new MediaSearchService();
