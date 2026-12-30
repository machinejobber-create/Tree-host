// Web search (Tavily) for general questions no document covers.
export interface WebSearchResult {
  title: string;
  link: string;
  snippet: string;
  source: string;
  score: number;
}

export interface SearchResponse {
  results: WebSearchResult[];
  searchQuery: string;
  totalResults: number;
}

class SimpleWebSearchAgent {
  /** `apiKey` is the customer's Tavily key from Settings; without one there is no web search. */
  async searchWeb(query: string, numResults: number = 5, apiKey?: string): Promise<SearchResponse> {
    const empty = { results: [], searchQuery: query, totalResults: 0 };
    // Never return placeholder "results": the model would treat them as real sources.
    if (!apiKey) return empty;
    try {
      const { tavily } = await import('@tavily/core');
      const response = await tavily({ apiKey }).search(query, {
        searchDepth: 'basic',
        includeAnswer: false,
        includeImages: false,
        includeRawContent: false,
        maxResults: numResults,
      });
      const results: WebSearchResult[] = (response?.results ?? [])
        .filter((result: any) => result.url && (result.content || result.snippet))
        .map((result: any, index: number) => ({
          title: result.title || `Result ${index + 1}`,
          link: result.url,
          snippet: result.content || result.snippet,
          source: `Web: ${new URL(result.url).hostname}`,
          score: typeof result.score === 'number' ? result.score : 0.5,
        }));
      return { results, searchQuery: query, totalResults: results.length };
    } catch (error) {
      console.error('Web search failed:', error instanceof Error ? error.message.split(apiKey).join('[redacted]') : error);
      return empty;
    }
  }
}

export const webSearchAgent = new SimpleWebSearchAgent();
